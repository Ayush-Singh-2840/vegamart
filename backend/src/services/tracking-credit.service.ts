import prisma from "../database/prisma";
import { Prisma } from "@prisma/client";

export interface AddCreditsOptions {
  amount: number;
  reason?: string;
  actorId?: string;
}

export interface ListUsageLogsOptions {
  page?: number;
  per_page?: number;
  search?: string;
}

export interface DeductCreditOptions {
  timestamp?: Date;
}

// In-memory locks, cache & sequential queue to guarantee exact-once deduction and race-free balance math
const inFlightDeductions = new Set<string>();
const deductedOrderCache = new Set<string>();
let walletMutationQueue: Promise<unknown> = Promise.resolve();
let lastSyncAt = 0;
let activeSyncPromise: Promise<{ syncedCount: number; creditsDeducted: number }> | null = null;

function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = walletMutationQueue.then(fn, fn);
  walletMutationQueue = next.catch(() => {});
  return next;
}

export function isNonDeliveryOrder(notes: Array<string | null | undefined>): boolean {
  const valid = notes.filter((n): n is string => Boolean(n && n.trim()));
  if (valid.length === 0) return false;
  return valid.every((n) => {
    const lower = n.toLowerCase();
    return (
      lower.includes("self pickup") ||
      lower.includes("self_pickup") ||
      lower.includes("self-pickup") ||
      lower.includes("takeaway") ||
      lower.includes("booking") ||
      lower.includes("advance order")
    );
  });
}

export const trackingCreditService = {
  /**
   * Retrieves or initializes the singleton credit wallet.
   * Default starting balance is 1200 credits with 0 dues.
   */
  async getWallet() {
    let wallet = await prisma.trackingCreditWallet.findFirst();
    if (!wallet) {
      wallet = await prisma.trackingCreditWallet.create({
        data: {
          balance: 1200,
          total_recharged: 1200,
          total_used: 0,
          dues_amount: new Prisma.Decimal(0),
          cost_per_track: new Prisma.Decimal(1.0),
        },
      });

      // Record initial seed log
      await prisma.trackingUsageLog.create({
        data: {
          wallet_id: wallet.id,
          type: "RECHARGE",
          credits: 1200,
          balance_after: 1200,
          dues_after: new Prisma.Decimal(0),
          description: "Initial platform allocation (+1,200 Credits)",
        },
      });
    }

    return wallet;
  },

  /**
   * Add / recharge or adjust credits to the wallet (e.g. from CLI `npm run credits:add 1200` or `npm run credits:add -- -1200`).
   * Automatically clears or reduces dues if the balance was negative.
   */
  async addCredits(amount: number, reason = "Manual Credit Recharge") {
    if (!amount || isNaN(amount)) {
      throw new Error("Credit amount must be a non-zero number.");
    }

    return runSerialized(async () => {
      const wallet = await this.getWallet();
      const newBalance = wallet.balance + amount;
      const costPerTrack = Number(wallet.cost_per_track ?? 1.0);
      const newDues = newBalance < 0 ? Math.abs(newBalance) * costPerTrack : 0;
      const isRecharge = amount > 0;

      const [updatedWallet, log] = await prisma.$transaction([
        prisma.trackingCreditWallet.update({
          where: { id: wallet.id },
          data: {
            balance: newBalance,
            total_recharged: isRecharge ? wallet.total_recharged + amount : wallet.total_recharged,
            dues_amount: new Prisma.Decimal(newDues),
          },
        }),
        prisma.trackingUsageLog.create({
          data: {
            wallet_id: wallet.id,
            type: isRecharge ? "RECHARGE" : "ADJUSTMENT",
            credits: amount,
            balance_after: newBalance,
            dues_after: new Prisma.Decimal(newDues),
            description: `${reason} (${amount > 0 ? `+${amount.toLocaleString()}` : amount.toLocaleString()} Credits)`,
          },
        }),
      ]);

      return {
        wallet: updatedWallet,
        log,
        amountAdded: amount,
        previousBalance: wallet.balance,
        newBalance,
        duesAmount: newDues,
      };
    });
  },

  /**
   * Set wallet balance to an exact target number (e.g. `npm run credits:set 1200`).
   */
  async setBalance(targetBalance: number, reason = "Balance Correction") {
    if (isNaN(targetBalance) || targetBalance < 0) {
      throw new Error("Target balance must be a non-negative number.");
    }

    return runSerialized(async () => {
      const wallet = await this.getWallet();
      const diff = targetBalance - wallet.balance;
      const costPerTrack = Number(wallet.cost_per_track ?? 1.0);
      const newDues = targetBalance < 0 ? Math.abs(targetBalance) * costPerTrack : 0;

      const [updatedWallet, log] = await prisma.$transaction([
        prisma.trackingCreditWallet.update({
          where: { id: wallet.id },
          data: {
            balance: targetBalance,
            dues_amount: new Prisma.Decimal(newDues),
          },
        }),
        prisma.trackingUsageLog.create({
          data: {
            wallet_id: wallet.id,
            type: "ADJUSTMENT",
            credits: diff,
            balance_after: targetBalance,
            dues_after: new Prisma.Decimal(newDues),
            description: `${reason} (Reset balance from ${wallet.balance.toLocaleString()} to ${targetBalance.toLocaleString()} Credits)`,
          },
        }),
      ]);

      return {
        wallet: updatedWallet,
        log,
        previousBalance: wallet.balance,
        newBalance: targetBalance,
        diff,
        duesAmount: newDues,
      };
    });
  },

  /**
   * Deduct credits for a tracked/delivered home-delivery order.
   * Multi-store aware: deducts 1 credit per active vendor shop stop (1 store = 1, 2 stores = 2, etc.).
   * Completely non-blocking: if balance <= 0, tracking still functions and dues_amount increases accordingly.
   * Strictly idempotent and exact-once per master order.
   */
  async deductCreditForOrder(orderId: string, options: DeductCreditOptions = {}) {
    if (!orderId) return null;
    if (deductedOrderCache.has(orderId)) {
      return { alreadyDeducted: true };
    }
    if (inFlightDeductions.has(orderId)) {
      return { inFlight: true };
    }

    inFlightDeductions.add(orderId);

    try {
      return await runSerialized(async () => {
        // 1. Fetch order metadata to populate full usage history
        let masterOrder = await prisma.masterOrder.findUnique({
          where: { id: orderId },
          include: {
            customer: true,
            address: true,
            delivery_partner: { include: { user: true } },
            orders: { include: { vendor: true } },
          },
        });

        if (!masterOrder) {
          const child = await prisma.order.findUnique({
            where: { id: orderId },
            include: {
              master_order: {
                include: {
                  customer: true,
                  address: true,
                  delivery_partner: { include: { user: true } },
                  orders: { include: { vendor: true } },
                },
              },
            },
          });
          if (child?.master_order) {
            masterOrder = child.master_order;
          }
        }

        if (!masterOrder) {
          return null;
        }

        // Skip cancelled/failed/refunded orders or non-delivery (self pickup / booking) orders
        if (["CANCELLED", "FAILED", "REFUNDED"].includes(masterOrder.status)) {
          return { skipped: true, reason: `Status is ${masterOrder.status}` };
        }

        const activeOrders = masterOrder.orders.filter(
          (o) => o.status !== "CANCELLED" && o.status !== "FAILED"
        );
        if (activeOrders.length === 0) {
          return { skipped: true, reason: "No active sub-orders" };
        }

        if (isNonDeliveryOrder(activeOrders.map((o) => o.delivery_note))) {
          return { skipped: true, reason: "Non-delivery order (Self Pickup / Booking)" };
        }

        const targetOrderId = masterOrder.id;
        const subOrderIds = masterOrder.orders.map((o) => o.id);
        const orderNumber = masterOrder.order_number || targetOrderId.slice(0, 8);

        if (deductedOrderCache.has(targetOrderId)) {
          deductedOrderCache.add(orderId);
          return { alreadyDeducted: true };
        }

        // 2. Idempotency check across master order ID, sub-order IDs, and order number
        const existingLog = await prisma.trackingUsageLog.findFirst({
          where: {
            type: "USAGE",
            OR: [
              { order_id: { in: [targetOrderId, orderId, ...subOrderIds] } },
              { order_number: orderNumber },
            ],
          },
        });
        if (existingLog) {
          deductedOrderCache.add(targetOrderId);
          deductedOrderCache.add(orderId);
          return { alreadyDeducted: true, log: existingLog };
        }

        const uniqueVendors = new Set(activeOrders.map((o) => o.vendor_id).filter(Boolean));
        const storeCount = Math.max(1, uniqueVendors.size || activeOrders.length);
        const creditsToDeduct = storeCount;

        const wallet = await this.getWallet();
        const newBalance = wallet.balance - creditsToDeduct;
        const costPerTrack = Number(wallet.cost_per_track ?? 1.0);
        const newDues = newBalance < 0 ? Math.abs(newBalance) * costPerTrack : 0;

        const customerName = masterOrder.customer?.name || "Customer";
        const customerPhone = masterOrder.customer?.phone || masterOrder.address?.phone || null;
        const customerAddress =
          masterOrder.address?.full_address ||
          [masterOrder.address?.landmark, masterOrder.address?.city, masterOrder.address?.pincode]
            .filter(Boolean)
            .join(", ") ||
          "Delivery Destination";

        let riderName =
          masterOrder.delivery_partner?.user?.name ||
          masterOrder.delivery_partner?.vehicle_number ||
          "";

        if (!riderName) {
          const inHouseTracking = await prisma.deliveryTracking
            .findFirst({
              where: { order_id: { in: [targetOrderId, ...subOrderIds] } },
              select: { history: true },
            })
            .catch(() => null);
          const h: any = inHouseTracking?.history;
          if (h?.in_house_rider?.name) {
            riderName = `Shop Rider (${h.in_house_rider.name})`;
          } else {
            const firstNote = activeOrders[0]?.delivery_note?.toLowerCase() || "";
            riderName = firstNote.includes("shop") ? "Shop Direct Delivery" : "Home Delivery";
          }
        }

        const vendorNames =
          Array.from(
            new Set(activeOrders.map((o) => o.vendor?.business_name).filter(Boolean))
          ).join(", ") || "VegaMart Store";

        const storeSuffix =
          storeCount > 1
            ? ` (${storeCount} Stores: ${vendorNames}) [${creditsToDeduct} Credits]`
            : ` (${vendorNames}) [1 Credit]`;

        const [updatedWallet, log] = await prisma.$transaction([
          prisma.trackingCreditWallet.update({
            where: { id: wallet.id },
            data: {
              balance: newBalance,
              total_used: wallet.total_used + creditsToDeduct,
              dues_amount: new Prisma.Decimal(newDues),
            },
          }),
          prisma.trackingUsageLog.create({
            data: {
              wallet_id: wallet.id,
              type: "USAGE",
              credits: -creditsToDeduct,
              balance_after: newBalance,
              dues_after: new Prisma.Decimal(newDues),
              order_id: targetOrderId,
              order_number: orderNumber,
              customer_name: customerName,
              customer_phone: customerPhone,
              customer_address: customerAddress,
              rider_name: riderName,
              vendor_names: vendorNames,
              description: `Live Delivery Tracking for Order #${orderNumber}${storeSuffix}`,
              ...(options.timestamp ? { created_at: options.timestamp } : {}),
            },
          }),
        ]);

        deductedOrderCache.add(targetOrderId);
        deductedOrderCache.add(orderId);

        return {
          success: true,
          creditsDeducted: creditsToDeduct,
          wallet: updatedWallet,
          log,
        };
      });
    } catch (err) {
      console.error("[TrackingCreditService] Deduct error:", err);
      return null;
    } finally {
      inFlightDeductions.delete(orderId);
    }
  },

  /**
   * Reconciles all delivered/tracked delivery orders created on or after the day
   * tracking credits were first added that do not yet have a USAGE ledger entry.
   */
  async syncMissedOrders(force = false): Promise<{ syncedCount: number; creditsDeducted: number }> {
    const now = Date.now();
    if (!force && now - lastSyncAt < 15_000) {
      return { syncedCount: 0, creditsDeducted: 0 };
    }
    if (activeSyncPromise) {
      return activeSyncPromise;
    }

    activeSyncPromise = (async () => {
      try {
        const wallet = await this.getWallet();
        const earliestLog = await prisma.trackingUsageLog.findFirst({
          orderBy: { created_at: "asc" },
          select: { created_at: true },
        });

        const anchor =
          earliestLog && earliestLog.created_at < wallet.created_at
            ? earliestLog.created_at
            : wallet.created_at;

        // Start of the day credit tracking was first added/implemented
        const creditStartDay = new Date(
          anchor.getFullYear(),
          anchor.getMonth(),
          anchor.getDate(),
          0,
          0,
          0,
          0
        );

        const [existingUsageLogs, candidateOrders] = await Promise.all([
          prisma.trackingUsageLog.findMany({
            where: { type: "USAGE" },
            select: { order_id: true, order_number: true },
          }),
          prisma.masterOrder.findMany({
            where: {
              created_at: { gte: creditStartDay },
              status: { in: ["PICKUP_IN_PROGRESS", "OUT_FOR_DELIVERY", "DELIVERED"] },
            },
            include: {
              orders: {
                select: {
                  id: true,
                  vendor_id: true,
                  status: true,
                  delivery_note: true,
                },
              },
            },
            orderBy: [{ updated_at: "asc" }, { created_at: "asc" }],
          }),
        ]);

        const loggedIds = new Set(existingUsageLogs.map((l) => l.order_id).filter(Boolean));
        const loggedNumbers = new Set(existingUsageLogs.map((l) => l.order_number).filter(Boolean));

        let syncedCount = 0;
        let creditsDeducted = 0;

        for (const mo of candidateOrders) {
          if (loggedIds.has(mo.id) || (mo.order_number && loggedNumbers.has(mo.order_number))) {
            continue;
          }
          if (mo.orders.some((sub) => loggedIds.has(sub.id))) {
            continue;
          }
          const activeSubs = mo.orders.filter(
            (o) => o.status !== "CANCELLED" && o.status !== "FAILED"
          );
          if (activeSubs.length === 0) continue;
          if (isNonDeliveryOrder(activeSubs.map((o) => o.delivery_note))) continue;

          const res = await this.deductCreditForOrder(mo.id, {
            timestamp: mo.updated_at || mo.created_at,
          });
          if (res && (res as any).success) {
            syncedCount += 1;
            creditsDeducted += Number((res as any).creditsDeducted || 1);
          }
        }

        lastSyncAt = Date.now();
        return { syncedCount, creditsDeducted };
      } catch (err) {
        console.error("[TrackingCreditService] Sync error:", err);
        return { syncedCount: 0, creditsDeducted: 0 };
      } finally {
        activeSyncPromise = null;
      }
    })();

    return activeSyncPromise;
  },

  /**
   * List paginated credit usage logs with search filtering.
   * Automatically reconciles any missed orders since credit implementation day.
   */
  async listUsageLogs(options: ListUsageLogsOptions = {}) {
    await this.syncMissedOrders();

    const page = Math.max(1, Number(options.page) || 1);
    const perPage = Math.min(100, Math.max(1, Number(options.per_page) || 20));
    const skip = (page - 1) * perPage;
    const search = options.search?.trim();

    const wallet = await this.getWallet();

    const where: Prisma.TrackingUsageLogWhereInput = {
      // Exclude negative recharge or manual adjustment entries from the audit ledger
      NOT: {
        OR: [
          { type: { not: "USAGE" }, credits: { lt: 0 } },
          { credits: -1200 },
        ],
      },
      ...(search
        ? {
            OR: [
              { order_number: { contains: search, mode: "insensitive" } },
              { customer_name: { contains: search, mode: "insensitive" } },
              { customer_phone: { contains: search, mode: "insensitive" } },
              { customer_address: { contains: search, mode: "insensitive" } },
              { rider_name: { contains: search, mode: "insensitive" } },
              { vendor_names: { contains: search, mode: "insensitive" } },
              { description: { contains: search, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    const [total, logs] = await Promise.all([
      prisma.trackingUsageLog.count({ where }),
      prisma.trackingUsageLog.findMany({
        where,
        orderBy: { created_at: "desc" },
        skip,
        take: perPage,
      }),
    ]);

    return {
      wallet: {
        id: wallet.id,
        balance: wallet.balance,
        available_credits: Math.max(0, wallet.balance),
        dues_amount: Number(wallet.dues_amount),
        total_used: wallet.total_used,
        total_recharged: wallet.total_recharged,
        cost_per_track: Number(wallet.cost_per_track),
        is_overdrawn: wallet.balance < 0,
      },
      pagination: {
        page,
        per_page: perPage,
        total,
        total_pages: Math.ceil(total / perPage),
      },
      logs: logs.map((l) => ({
        id: l.id,
        type: l.type,
        credits: l.credits,
        balance_after: l.balance_after,
        dues_after: Number(l.dues_after),
        order_id: l.order_id,
        order_number: l.order_number,
        customer_name: l.customer_name,
        customer_phone: l.customer_phone,
        customer_address: l.customer_address,
        rider_name: l.rider_name,
        vendor_names: l.vendor_names,
        description: l.description,
        created_at: l.created_at,
      })),
    };
  },
};
