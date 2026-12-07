import * as roleRepo from "../repositories/role.repository";
import * as userRepo from "../repositories/user.repository";
import { notificationService } from "./notification.service";
import { realtime } from "../realtime/realtime";
import { ROLES } from "../constants/roles";
import { ConflictError, ForbiddenError } from "../utils/ApiError";
import { completeDelivery, verifyDeliveryOtp, DELIVERY_PARTNER_DELIVERY_STATES } from "./order-delivery.service";
import type {
  DeliveryRegisterBody,
  DeliveryApplyBody,
  DeliveryOrderStatusBody,
  DeliveryLocationBody,
  DeliveredOtpBody,
  DeliveryKycBody,
} from "../validators/integration.validators";

async function upgradeRole(userId: string, slug: string): Promise<void> {
  const role = await roleRepo.findBySlug(slug);
  if (!role) {
    throw new ApiError(HttpStatus.INTERNAL_SERVER_ERROR, "Role not found.", {
      code: "ROLE_NOT_FOUND",
    });
  }
  await userRepo.changeRole(userId, role.id);
}

async function getKyc(userId: string, type: string) {
  return prisma.kycRecord.findUnique({
    where: { user_id_type: { user_id: userId, type } },
  });
}

// If a soft-deleted profile already exists for this user (deleted account re-registered),
// restore it instead of failing on the unique user_id. Otherwise create a fresh one.
async function restoreOrCreateProfile(
  userId: string,
  input: {
    vehicle_type: string;
    vehicle_number?: string;
    license_number?: string;
  },
) {
  const previous = await prisma.deliveryProfile.findFirst({
    where: { user_id: userId },
    orderBy: { created_at: "asc" },
  });
  if (previous && previous.deleted_at) {
    return prisma.deliveryProfile.update({
      where: { id: previous.id },
      data: {
        deleted_at: null,
        vehicle_type: input.vehicle_type,
        vehicle_number:
          input.vehicle_number && input.vehicle_number.trim()
            ? input.vehicle_number
            : "NA",
        license_number: input.license_number ?? "",
        status: "PENDING",
        is_verified: false,
        is_available: false,
        availability_status: "OFFLINE",
      },
    });
  }
  return prisma.deliveryProfile.create({
    data: {
      user_id: userId,
      vehicle_type: input.vehicle_type,
      vehicle_number:
        input.vehicle_number && input.vehicle_number.trim()
          ? input.vehicle_number
          : "NA",
      license_number: input.license_number ?? "",
      status: "PENDING",
      is_verified: false,
      is_available: false,
      availability_status: "OFFLINE",
    },
  });
}

import type { Request } from "express";
import { Prisma } from "@prisma/client";
import * as addressRepo from "../repositories/address.repository";
import * as vendorRepo from "../repositories/vendor.repository";
import * as orderRepo from "../repositories/order.repository";
import { trackingService } from "../modules/tracking/tracking.service";
import { trackingCreditService } from "./tracking-credit.service";
import { loadEnv } from "../config/env";

// States from which a delivery partner may claim an order.
export const ACCEPTABLE_DELIVERY_ASSIGNMENT_STATUSES = [
  "PENDING",
  "CONFIRMED",
  "PREPARING",
  "PACKED",
  "READY_FOR_PICKUP",
] as const;

export const ACCEPTABLE_DELIVERY_ASSIGNMENT_FILTER: Prisma.OrderWhereInput["status"] =
  {
    in: [...ACCEPTABLE_DELIVERY_ASSIGNMENT_STATUSES],
  };

// States surfaced in the unassigned requests queue and therefore "explicitly
// available" to any approved partner.
export const AVAILABLE_DELIVERY_REQUEST_STATUSES = [
  "PENDING",
  "CONFIRMED",
  "PREPARING",
  "PACKED",
  "READY_FOR_PICKUP",
] as const;

export const AVAILABLE_DELIVERY_REQUEST_FILTER: Prisma.OrderWhereInput["status"] = {
  in: [...AVAILABLE_DELIVERY_REQUEST_STATUSES],
};

/**
 * Returns true if the order is designated for a VegaMart Delivery Partner.
 * Returns false for Self Pickup / Takeaway / Booking, Shop Direct Delivery, or Vendor Comes to Me.
 */
export function isVegaMartDeliveryPartnerOrder(deliveryNote?: string | null): boolean {
  if (!deliveryNote) return true;
  const raw = deliveryNote.trim().toLowerCase();
  if (
    raw.startsWith("self pickup") ||
    raw.startsWith("self-pickup") ||
    raw.startsWith("takeaway") ||
    raw.startsWith("advance booking") ||
    raw.startsWith("booking") ||
    raw.startsWith("shop direct delivery") ||
    raw.startsWith("shop delivery") ||
    raw.startsWith("vendor comes to me") ||
    raw.startsWith("vendor comes") ||
    raw.startsWith("street cart") ||
    raw.includes("self pickup") ||
    raw.includes("takeaway") ||
    raw.includes("advance booking") ||
    raw.includes("shop direct delivery") ||
    raw.includes("shop delivery") ||
    raw.includes("vendor comes to me")
  ) {
    return false;
  }
  return true;
}

// Cash-on-delivery orders are collected at the door; every other payment method
// must be settled before a delivery partner can be assigned.
function requiresUpfrontPayment(paymentMethod: string): boolean {
  return paymentMethod !== "COD";
}

import prisma from "../database/prisma";
import { AUDIT_ACTIONS } from "../constants/auth";
import { auditService } from "./audit.service";
import * as deliveryRepo from "../repositories/delivery.repository";
import { cacheService } from "../database/cache";
import { ApiError, NotFoundError } from "../utils/ApiError";
import { HttpStatus } from "../utils/httpStatus";

interface TrackingRequester {
  id: string;
  role: string;
}

export const deliveryService = {
  async getMyStats(userId: string) {
    const partner = await deliveryRepo.findByUserId(userId);
    if (!partner) {
      throw new NotFoundError("Delivery partner profile not found.");
    }

    const now = new Date();
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);
    const startOfWeek = new Date(now);
    startOfWeek.setDate(now.getDate() - now.getDay());
    startOfWeek.setHours(0, 0, 0, 0);
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [
      totalDeliveries,
      todayDeliveries,
      activeDeliveries,
      totalEarningsAgg,
      todayEarningsAgg,
      weeklyEarningsAgg,
      monthlyEarningsAgg,
      pendingEarningsAgg,
      recentDeliveries,
    ] = await Promise.all([
      prisma.order.count({
        where: {
          OR: [
            { delivery_partner_id: partner.id },
            { master_order: { delivery_partner_id: partner.id } },
          ],
          status: "DELIVERED",
          deleted_at: null,
        },
      }),
      prisma.order.count({
        where: {
          OR: [
            { delivery_partner_id: partner.id },
            { master_order: { delivery_partner_id: partner.id } },
          ],
          status: "DELIVERED",
          updated_at: { gte: startOfDay },
          deleted_at: null,
        },
      }),
      prisma.order.count({
        where: {
          OR: [
            { delivery_partner_id: partner.id },
            { master_order: { delivery_partner_id: partner.id } },
          ],
          status: { in: ["PICKED_UP", "OUT_FOR_DELIVERY"] },
          deleted_at: null,
        },
      }),
      prisma.deliveryEarning.aggregate({
        where: { delivery_partner_id: partner.id },
        _sum: { amount: true },
      }),
      prisma.deliveryEarning.aggregate({
        where: {
          delivery_partner_id: partner.id,
          created_at: { gte: startOfDay },
        },
        _sum: { amount: true },
      }),
      prisma.deliveryEarning.aggregate({
        where: {
          delivery_partner_id: partner.id,
          created_at: { gte: startOfWeek },
        },
        _sum: { amount: true },
      }),
      prisma.deliveryEarning.aggregate({
        where: {
          delivery_partner_id: partner.id,
          created_at: { gte: startOfMonth },
        },
        _sum: { amount: true },
      }),
      prisma.deliveryEarning.aggregate({
        where: { delivery_partner_id: partner.id, status: "PENDING" },
        _sum: { amount: true },
      }),
      prisma.order.findMany({
        where: {
          OR: [
            { delivery_partner_id: partner.id },
            { master_order: { delivery_partner_id: partner.id } },
          ],
          deleted_at: null,
        },
        orderBy: { updated_at: "desc" },
        take: 20,
        select: {
          id: true,
          order_number: true,
          status: true,
          total: true,
          delivery_fee: true,
          updated_at: true,
          vendor: { select: { business_name: true } },
          customer: { select: { name: true, phone: true } },
          address: { select: { full_address: true, city: true } },
        },
      }),
    ]);

    return {
      partner: {
        id: partner.id,
        rating: partner.rating,
        review_count: partner.review_count,
        is_available: partner.is_available,
        availability_status: partner.availability_status,
      },
      stats: {
        total_deliveries: totalDeliveries,
        today_deliveries: todayDeliveries,
        active_deliveries: activeDeliveries,
        total_earnings: Number(totalEarningsAgg._sum?.amount ?? 0),
        today_earnings: Number(todayEarningsAgg._sum?.amount ?? 0),
        weekly_earnings: Number(weeklyEarningsAgg._sum?.amount ?? 0),
        monthly_earnings: Number(monthlyEarningsAgg._sum?.amount ?? 0),
        pending_earnings: Number(pendingEarningsAgg._sum?.amount ?? 0),
      },
      recent_deliveries: recentDeliveries.map((d) => ({
        id: d.id,
        order_number: d.order_number,
        status: d.status.toLowerCase(),
        total: Number(d.total),
        delivery_fee: Number(d.delivery_fee),
        vendor_name: d.vendor?.business_name ?? "Vendor",
        customer_name: d.customer?.name ?? "Customer",
        customer_address: d.address?.full_address || d.address?.city || null,
        updated_at: d.updated_at,
      })),
    };
  },

  async notifyVendor(userId: string, masterOrderId: string, subOrderId: string) {
    const partner = await deliveryRepo.findByUserId(userId);
    if (!partner) throw new NotFoundError("Delivery partner not found.");
    
    let masterOrder = await prisma.masterOrder.findUnique({
      where: { id: masterOrderId, delivery_partner_id: partner.id },
      include: { orders: true }
    });
    if (!masterOrder) {
      const child = await prisma.order.findUnique({
        where: { id: masterOrderId },
        include: { master_order: { include: { orders: true } } },
      });
      if (child?.master_order && child.master_order.delivery_partner_id === partner.id) {
        masterOrder = child.master_order;
      }
    }
    if (!masterOrder) throw new NotFoundError("Order not found or not assigned to you.");
    
    const subOrder = masterOrder.orders.find((o) => o.id === subOrderId);
    if (!subOrder) throw new NotFoundError("Sub-order not found.");
    
    // Notify vendor
    await notificationService.orderStatus(
      subOrder.vendor_id,
      subOrder.order_number,
      "Delivery Partner Arriving",
      "The delivery partner is arriving soon. Please keep the order ready.",
      { order_id: subOrder.id }
    );
    
    return { success: true };
  },

  async reportIssue(userId: string, masterOrderId: string, subOrderId: string) {
    const partner = await deliveryRepo.findByUserId(userId);
    if (!partner) throw new NotFoundError("Delivery partner not found.");
    
    let masterOrder = await prisma.masterOrder.findUnique({
      where: { id: masterOrderId, delivery_partner_id: partner.id },
      include: { orders: true }
    });
    if (!masterOrder) {
      const child = await prisma.order.findUnique({
        where: { id: masterOrderId },
        include: { master_order: { include: { orders: true } } },
      });
      if (child?.master_order && child.master_order.delivery_partner_id === partner.id) {
        masterOrder = child.master_order;
      }
    }
    if (!masterOrder) throw new NotFoundError("Order not found or not assigned to you.");
    
    const subOrder = masterOrder.orders.find((o) => o.id === subOrderId);
    if (!subOrder) throw new NotFoundError("Sub-order not found.");
    
    // Notify Admin about the issue
    await prisma.orderEvent.create({
      data: {
        order: { connect: { id: subOrder.id } },
        status: subOrder.status as never,
        note: `Delivery Partner reported an issue (Vendor Unreachable / Closed).`,
        actor_type: "delivery_partner",
        actor_id: userId,
      },
    });

    return { success: true };
  },

  async confirmPickup(userId: string, masterOrderId: string, subOrderId: string) {
    const partner = await deliveryRepo.findByUserId(userId);
    if (!partner) throw new NotFoundError("Delivery partner not found.");
    
    let masterOrder = await prisma.masterOrder.findUnique({
      where: { id: masterOrderId, delivery_partner_id: partner.id },
      include: { orders: true }
    });
    if (!masterOrder) {
      const child = await prisma.order.findUnique({
        where: { id: masterOrderId },
        include: { master_order: { include: { orders: true } } },
      });
      if (child?.master_order && child.master_order.delivery_partner_id === partner.id) {
        masterOrder = child.master_order;
      }
    }
    if (!masterOrder) throw new NotFoundError("Order not found or not assigned to you.");
    
    const subOrder = masterOrder.orders.find((o) => o.id === subOrderId);
    if (!subOrder) throw new NotFoundError("Sub-order not found.");
    
    const acceptablePickupStatuses = ["READY_FOR_PICKUP", "PREPARING", "PACKED", "CONFIRMED", "ACCEPTED"];
    if (!acceptablePickupStatuses.includes(subOrder.status)) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        `Cannot confirm pickup. Current status is ${subOrder.status}.`,
        { code: "INVALID_STATUS" }
      );
    }
    
    await prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id: subOrderId },
        data: { status: "PICKED_UP" },
      });
      await tx.orderEvent.create({
        data: {
          order_id: subOrderId,
          status: "PICKED_UP",
          note: "Delivery partner confirmed pickup.",
          actor_type: "delivery",
          actor_id: userId,
        },
      });
    });

    // Fetch vendor name for a better customer notification
    const vendor = await prisma.vendorProfile.findUnique({
      where: { id: subOrder.vendor_id },
      select: { business_name: true },
    });
    const storeName = vendor?.business_name ?? "a store";
    const updatedSubOrders = await prisma.order.findMany({
      where: { master_order_id: masterOrder.id },
      select: { id: true, status: true },
    });
    const activeSubOrders = updatedSubOrders.filter(
      (o) => o.status !== "CANCELLED" && o.status !== "FAILED"
    );
    const totalStores = activeSubOrders.length || masterOrder.orders.length;
    const pickedUpCount = activeSubOrders.filter(
      (o) => o.status === "PICKED_UP" || o.status === "OUT_FOR_DELIVERY" || o.status === "DELIVERED"
    ).length;

    const targetMasterStatus =
      pickedUpCount >= totalStores && totalStores > 0 ? "OUT_FOR_DELIVERY" : "PICKUP_IN_PROGRESS";

    if (masterOrder.status !== "DELIVERED" && masterOrder.status !== "CANCELLED") {
      await prisma.masterOrder.update({
        where: { id: masterOrder.id },
        data: { status: targetMasterStatus },
      });
    }

    // Notify customer about the pickup progress
    await notificationService.orderStatus(
      masterOrder.user_id,
      masterOrder.order_number,
      "Order picked up",
      `Your items from ${storeName} have been picked up (${pickedUpCount}/${totalStores} stores done).`,
      { order_id: masterOrder.id, sub_order_id: subOrderId },
    );

    // Push real-time update to customer's tracking page
    realtime.publishOrderStatus(masterOrder.id, "PICKED_UP");

    // Deduct tracking credit on pickup/dispatch (idempotent, exact-once)
    trackingCreditService.deductCreditForOrder(masterOrder.id).catch(() => {});

    if (targetMasterStatus === "OUT_FOR_DELIVERY" && loadEnv().LIVE_TRACKING_ENABLED) {
      trackingService.refreshRouteOnPickupComplete(masterOrder.id).catch(() => {});
    }

    return { success: true };
  },

  async getMyEarnings(
    userId: string,
    query: { period?: string; page?: number; per_page?: number },
  ) {
    const partner = await deliveryRepo.findByUserId(userId);
    if (!partner) {
      throw new NotFoundError("Delivery partner profile not found.");
    }

    const page = Math.max(1, query.page ?? 1);
    const perPage = Math.min(100, Math.max(1, query.per_page ?? 20));

    let dateFilter: Date | undefined;
    const now = new Date();
    if (query.period === "today") {
      dateFilter = new Date(now);
      dateFilter.setHours(0, 0, 0, 0);
    } else if (query.period === "week") {
      dateFilter = new Date(now);
      dateFilter.setDate(now.getDate() - 7);
    } else if (query.period === "month") {
      dateFilter = new Date(now.getFullYear(), now.getMonth(), 1);
    }

    const where: Prisma.DeliveryEarningWhereInput = {
      delivery_partner_id: partner.id,
    };
    if (dateFilter) {
      where.created_at = { gte: dateFilter };
    }

    const [earnings, total, totalAgg] = await Promise.all([
      prisma.deliveryEarning.findMany({
        where,
        orderBy: { created_at: "desc" },
        skip: (page - 1) * perPage,
        take: perPage,
        select: {
          id: true,
          amount: true,
          status: true,
          type: true,
          created_at: true,
          order: {
            select: {
              id: true,
              order_number: true,
              total: true,
              vendor: { select: { business_name: true } },
            },
          },
        },
      }),
      prisma.deliveryEarning.count({ where }),
      prisma.deliveryEarning.aggregate({ where, _sum: { amount: true } }),
    ]);

    return {
      earnings: earnings.map((e) => ({
        id: e.id,
        amount: Number(e.amount),
        status: e.status.toLowerCase(),
        type: e.type.toLowerCase(),
        order_number: e.order?.order_number ?? null,
        order_total: e.order ? Number(e.order.total) : null,
        vendor_name: e.order?.vendor?.business_name ?? null,
        created_at: e.created_at,
      })),
      summary: {
        total_earnings: Number(totalAgg._sum?.amount ?? 0),
        period: query.period ?? "all",
      },
      pagination: {
        page,
        per_page: perPage,
        total,
        total_pages: Math.ceil(total / perPage),
      },
    };
  },

  async setAvailability(userId: string, isAvailable: boolean, req: Request) {
    const partner = await deliveryRepo.findByUserId(userId);
    if (!partner) {
      throw new NotFoundError("Delivery partner profile not found.");
    }
    if (partner.status !== "APPROVED") {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        "Delivery partner must be approved.",
        {
          code: "DELIVERY_NOT_APPROVED",
        },
      );
    }

    const availabilityStatus = isAvailable ? "ONLINE" : "OFFLINE";
    const updated = await deliveryRepo.updateDelivery(partner.id, {
      is_available: isAvailable,
      availability_status: availabilityStatus,
    });

    await cacheService.invalidateNamespace("delivery");
    await auditService.record(
      {
        userId,
        action: AUDIT_ACTIONS.DELIVERY_REGISTERED,
        entityType: "delivery",
        entityId: partner.id,
        newValues: {
          is_available: isAvailable,
          availability_status: availabilityStatus,
        },
      },
      req,
    );

    return {
      id: updated.id,
      is_available: updated.is_available,
      availability_status: updated.availability_status,
    };
  },

  async updateProfile(
    userId: string,
    input: Record<string, unknown>,
    req: Request,
  ) {
    const partner = await deliveryRepo.findByUserId(userId);
    if (!partner) {
      throw new NotFoundError("Delivery partner profile not found.");
    }

    const allowed = [
      "vehicle_type",
      "vehicle_number",
      "license_number",
      "base_delivery_fee",
      "fee_per_km",
    ];
    const data: Record<string, unknown> = {};
    for (const key of allowed) {
      if (key in input && input[key] !== undefined) {
        data[key] = input[key];
      }
    }

    if (Object.keys(data).length === 0) {
      return partner;
    }

    const updated = await deliveryRepo.updateDelivery(
      partner.id,
      data as never,
    );
    await cacheService.invalidateNamespace("delivery");
    await auditService.record(
      {
        userId,
        action: AUDIT_ACTIONS.DELIVERY_REGISTERED,
        entityType: "delivery",
        entityId: partner.id,
        newValues: data,
      },
      req,
    );

    return updated;
  },
  // ---------------------------------------------------------------------------
  // Delivery partner module
  // ---------------------------------------------------------------------------
  async registerDelivery(
    userId: string,
    input: DeliveryRegisterBody,
    req: Request,
  ) {
    const existing = await deliveryRepo.findByUserId(userId);
    if (existing) {
      return existing;
    }
    const user = await userRepo.findById(userId, { role: true });
    if (user?.role.slug !== ROLES.DELIVERY_PARTNER) {
      await upgradeRole(userId, ROLES.DELIVERY_PARTNER);
    }
    const partner = await restoreOrCreateProfile(userId, input);
    await auditService.record(
      {
        userId,
        action: AUDIT_ACTIONS.DELIVERY_REGISTERED,
        entityType: "delivery",
        entityId: partner.id,
        newValues: { vehicle_type: input.vehicle_type },
      },
      req,
    );
    return partner;
  },

  async applyDelivery(userId: string, input: DeliveryApplyBody, req: Request) {
    const existing = await deliveryRepo.findByUserId(userId);
    if (existing) {
      return existing;
    }

    const userUpdates: Record<string, string> = {};
    if (
      typeof input.full_name === "string" &&
      input.full_name.trim().length > 0
    ) {
      userUpdates.name = input.full_name.trim();
    }
    if (typeof input.phone === "string" && input.phone.trim().length > 0) {
      userUpdates.phone = input.phone.trim();
    }
    if (Object.keys(userUpdates).length > 0) {
      await userRepo.update(userId, userUpdates as never);
    }

    const user = await userRepo.findById(userId, { role: true });
    if (user?.role.slug !== ROLES.DELIVERY_PARTNER) {
      await upgradeRole(userId, ROLES.DELIVERY_PARTNER);
    }

    const partner = await restoreOrCreateProfile(userId, input);
    await auditService.record(
      {
        userId,
        action: AUDIT_ACTIONS.DELIVERY_REGISTERED,
        entityType: "delivery",
        entityId: partner.id,
        newValues: { vehicle_type: input.vehicle_type },
      },
      req,
    );
    return partner;
  },

  async getDeliveryMe(userId: string) {
    const partner = await deliveryRepo.findByUserId(userId);
    if (!partner) {
      throw new NotFoundError("Delivery partner profile not found.");
    }
    const [detail, kyc] = await Promise.all([
      deliveryRepo.getDetail(partner.id),
      getKyc(userId, "delivery"),
    ]);
    const user = await userRepo.findById(userId, {});
    return {
      id: partner.id,
      user_id: partner.user_id,
      full_name: user?.name ?? "",
      phone: user?.phone ?? null,
      avatar_url: user?.avatar_url ?? null,
      vehicle_type: partner.vehicle_type,
      vehicle_number: partner.vehicle_number,
      license_number: partner.license_number,
      base_delivery_fee: Number(partner.base_delivery_fee ?? 0),
      fee_per_km: Number(partner.fee_per_km ?? 0),
      status: partner.status.toLowerCase(),
      is_verified: partner.is_verified,
      is_available: partner.is_available,
      availability_status: partner.availability_status.toLowerCase(),
      current_lat: partner.current_lat,
      current_lng: partner.current_lng,
      rating: partner.rating,
      review_count: partner.review_count,
      rejection_reason: partner.rejection_reason,
      kyc: kyc
        ? {
            status: kyc.status.toLowerCase(),
            rejection_reason: kyc.rejection_reason,
            ...(kyc.documents as Record<string, unknown> | null),
          }
        : null,
      stats: detail?.stats ?? null,
      created_at: partner.created_at,
      updated_at: partner.updated_at,
    };
  },

  async listDeliveryRequests() {
    let rows = prisma.masterOrder?.findMany ? await prisma.masterOrder.findMany({
      where: {
        delivery_partner_id: null,
        orders: {
          some: {
            status: AVAILABLE_DELIVERY_REQUEST_FILTER,
            vendor: { is: { status: "APPROVED" } },
            OR: [
              { delivery_note: null },
              {
                AND: [
                  { NOT: { delivery_note: { contains: "self", mode: "insensitive" } } },
                  { NOT: { delivery_note: { contains: "pickup", mode: "insensitive" } } },
                  { NOT: { delivery_note: { contains: "takeaway", mode: "insensitive" } } },
                  { NOT: { delivery_note: { contains: "booking", mode: "insensitive" } } },
                  { NOT: { delivery_note: { contains: "shop", mode: "insensitive" } } },
                  { NOT: { delivery_note: { contains: "comes", mode: "insensitive" } } },
                ]
              }
            ]
          }
        }
      },
      orderBy: { created_at: "asc" },
      take: 50,
      include: {
        customer: { select: { id: true, name: true, phone: true, avatar_url: true } },
        address: true,
        orders: {
          include: {
            vendor: {
              select: {
                id: true,
                business_name: true,
                owner_name: true,
                phone: true,
                address: true,
                landmark: true,
                city: true,
                state: true,
                pincode: true,
                latitude: true,
                longitude: true,
                category: true,
                logo_url: true,
                business_hours: true,
                is_open: true,
              },
            },
            items: {
              include: {
                product: {
                  select: {
                    images: {
                      select: { url: true, is_primary: true },
                      orderBy: { sort_order: "asc" },
                    },
                  },
                },
              },
            },
          }
        },
      }
    }) : [];

    if ((!rows || rows.length === 0) && prisma.order?.findMany) {
      const legacyOrders = await prisma.order.findMany();
      if (legacyOrders?.length) {
        rows = legacyOrders.map((o: any) => ({
          ...o,
          orders: [o],
          customer: o.user,
        }));
      }
    }

    const mapItemWithImage = (it: any) => ({
      ...it,
      image_url:
        it.image_url ||
        it.product?.images?.find((img: any) => img.is_primary)?.url ||
        it.product?.images?.[0]?.url ||
        null,
    });

    // ── MULTI-VENDOR OR VEGAMART DELIVERY ────────────────────────────
    // Show orders that span multiple vendors OR single-vendor orders where
    // customer chose VegaMart Delivery fleet.
    const eligibleRows = (rows || []).filter((m: any) => {
      const orders = m.orders || [];
      const uniqueVendorIds = new Set(orders.map((o: any) => o.vendor_id));
      if (uniqueVendorIds.size > 1) return true;
      return orders.some((o: any) => isVegaMartDeliveryPartnerOrder(o.delivery_note));
    });

    return eligibleRows.map((m: any) => {
      const items = m.orders.flatMap((o: any) => (o.items || []).map(mapItemWithImage));
      const vendors = m.orders.map((o: any) => o.vendor);
      const validVendors = vendors.filter(Boolean);
      
      return {
        id: m.id,
        order_number: m.order_number,
        product_image: items[0]?.image_url || null,
        status: m.status,
        delivery_fee: m.delivery_fee,
        items_subtotal: m.total_amount,
        tax: m.tax,
        discount: 0,
        total: m.total_amount,
        delivery_note: m.orders[0]?.delivery_note,
        payment_method: m.payment_method,
        payment_status: m.payment_status,
        created_at: m.created_at,
        payment: m.orders[0]?.payment,
        items: items,
        vendor: validVendors.length === 1 ? validVendors[0] : validVendors.length > 1 ? { business_name: `${validVendors.length} Stores`, address: "Multiple Pickup Locations", phone: validVendors.find((v: any) => v?.phone)?.phone || null } : null,
        vendors: vendors,
        sub_orders: m.orders.map((o: any) => ({
           id: o.id,
           order_number: o.order_number,
           status: o.status,
           vendor: o.vendor,
           total: o.total,
           delivery_note: o.delivery_note,
           items: (o.items || []).map(mapItemWithImage),
        })),
        customer: m.customer,
        user: m.customer,
        address: m.address,
      };
    });
  },

  async listMyDeliveries(userId: string) {
    const partner = await deliveryRepo.findByUserId(userId);
    if (!partner) {
      throw new NotFoundError("Delivery partner profile not found.");
    }
    const rows = await prisma.masterOrder.findMany({
      where: { delivery_partner_id: partner.id },
      orderBy: { created_at: "desc" },
      include: {
        customer: { select: { id: true, name: true, phone: true, avatar_url: true } },
        address: true,
        orders: {
          include: {
            vendor: {
              select: {
                id: true,
                business_name: true,
                owner_name: true,
                phone: true,
                address: true,
                landmark: true,
                city: true,
                state: true,
                pincode: true,
                latitude: true,
                longitude: true,
                category: true,
                logo_url: true,
                business_hours: true,
                is_open: true,
              },
            },
            items: {
              include: {
                product: {
                  select: {
                    images: {
                      select: { url: true, is_primary: true },
                      orderBy: { sort_order: "asc" },
                    },
                  },
                },
              },
            },
            payment: { select: { amount: true, method: true, status: true, gateway_response: true } },
          }
        },
      }
    });

    const mapItemWithImage = (it: any) => ({
      ...it,
      image_url:
        it.image_url ||
        it.product?.images?.find((img: any) => img.is_primary)?.url ||
        it.product?.images?.[0]?.url ||
        null,
    });

    return rows.map((m: any) => {
      const items = m.orders.flatMap((o: any) => (o.items || []).map(mapItemWithImage));
      const vendors = m.orders.map((o: any) => o.vendor);
      const itemsSubtotal = m.orders.reduce((sum: number, o: any) => sum + Number(o.items_subtotal ?? 0), 0);
      const itemDiscount = m.orders.reduce((sum: number, o: any) => sum + Number(o.discount ?? 0), 0);
      const itemTax = m.orders.reduce((sum: number, o: any) => sum + Number(o.tax ?? 0), 0);
      
      return {
        id: m.id,
        order_number: m.order_number,
        product_image: items[0]?.image_url || null,
        status: m.status,
        delivery_fee: m.delivery_fee,
        items_subtotal: itemsSubtotal,
        tax: Number(m.tax ?? itemTax ?? 0),
        discount: itemDiscount,
        platform_fee: m.platform_fee,
        total: m.total_amount,
        delivery_note: m.orders[0]?.delivery_note,
        payment_method: m.payment_method,
        payment_status: m.payment_status,
        created_at: m.created_at,
        payment: m.orders[0]?.payment,
        items: items,
        vendor: vendors.length === 1 ? vendors[0] : { business_name: `${vendors.length} Stores`, address: "Multiple Pickup Locations", phone: vendors.find((v: any) => v?.phone)?.phone || null },
        vendors: vendors,
        sub_orders: m.orders.map((o: any) => ({
           id: o.id,
           order_number: o.order_number,
           status: o.status,
           vendor: o.vendor,
           items_subtotal: Number(o.items_subtotal ?? 0),
           delivery_fee: Number(o.delivery_fee ?? 0),
           discount: Number(o.discount ?? 0),
           tax: Number(o.tax ?? 0),
           total: o.total,
           delivery_note: o.delivery_note,
           items: (o.items || []).map(mapItemWithImage),
        })),
        customer: m.customer,
        user: m.customer,
        address: m.address,
      };
    });
  },

  async acceptDelivery(
    userId: string,
    orderId: string,
    etaMinutes: number,
    req: Request,
  ) {
    const partner = await deliveryRepo.findByUserId(userId);
    if (!partner) {
      throw new NotFoundError("Delivery partner profile not found.");
    }
    if (partner.status !== "APPROVED") {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        "Delivery partner must be approved.",
        { code: "DELIVERY_NOT_APPROVED" },
      );
    }
    
    let masterOrder = await prisma.masterOrder.findUnique({
      where: { id: orderId },
      include: {
        orders: true,
        customer: true
      }
    });
    if (!masterOrder) {
      const child = await prisma.order.findUnique({
        where: { id: orderId },
        include: {
          master_order: {
            include: {
              orders: true,
              customer: true,
            }
          }
        }
      });
      if (child?.master_order) {
        masterOrder = child.master_order;
      }
    }
    
    if (!masterOrder) {
      const legacyOrder = await orderRepo.findById(orderId);
      if (legacyOrder) {
        masterOrder = {
          ...legacyOrder,
          orders: [legacyOrder],
          customer: (legacyOrder as any).user,
        } as any;
      }
    }
    
    if (!masterOrder) {
      throw new NotFoundError("Order not found.");
    }
    if (masterOrder.delivery_partner_id) {
      throw new ConflictError(
        "This order already has a delivery partner assigned.",
      );
    }
    
    // allow picking up unless order specifies self-pickup etc (if needed)
    
    if (
      requiresUpfrontPayment(masterOrder.payment_method) &&
      masterOrder.payment_status !== "PAID"
    ) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        "Order payment is not complete.",
        { code: "ORDER_PAYMENT_REQUIRED" },
      );
    }

    // Cash-In-Hand limit enforcement for COD orders
    if (masterOrder.payment_method === "COD") {
      const cashSummary = await this.getCashInHandSummary(partner.id);
      const orderAmount = Number(masterOrder.total_amount ?? 0);
      if (cashSummary.current_cash_in_hand + orderAmount > cashSummary.max_cash_in_hand) {
        throw new ApiError(
          HttpStatus.BAD_REQUEST,
          `Cannot accept COD order. Your current unremitted cash-in-hand (₹${cashSummary.current_cash_in_hand.toFixed(2)}) plus this order (₹${orderAmount.toFixed(2)}) exceeds your cash limit (₹${cashSummary.max_cash_in_hand.toFixed(2)}). Please deposit collected cash to accept more COD orders.`,
          {
            code: "CASH_LIMIT_EXCEEDED",
            details: {
              current_cash_in_hand: String(cashSummary.current_cash_in_hand),
              max_cash_in_hand: String(cashSummary.max_cash_in_hand),
              order_amount: String(orderAmount),
            },
          }
        );
      }
    }

    const claimWhere: Prisma.MasterOrderWhereInput = {
      id: masterOrder.id,
      delivery_partner_id: null,
      orders: {
        some: {
          status: ACCEPTABLE_DELIVERY_ASSIGNMENT_FILTER,
        }
      }
    };
    if (requiresUpfrontPayment(masterOrder.payment_method)) {
      claimWhere.payment_status = "PAID";
    }

    const updated = await prisma.$transaction(async (tx: any) => {
      const claimed = await tx.masterOrder.updateMany({
        where: claimWhere,
        data: { delivery_partner_id: partner.id },
      });
      if (claimed.count === 0) {
        throw new ConflictError(
          "This order already has a delivery partner assigned.",
        );
      }
      
      for (const order of masterOrder.orders) {
          if (ACCEPTABLE_DELIVERY_ASSIGNMENT_STATUSES.includes(order.status as any)) {
             await tx.order.update({
               where: { id: order.id },
               data: { delivery_partner_id: partner.id, eta_minutes: etaMinutes }
             });
             await tx.orderEvent.create({
                data: {
                  order_id: order.id,
                  status: order.status,
                  note: `Delivery partner accepted the order. ETA: ${etaMinutes} mins.`,
                  actor_type: "delivery",
                  actor_id: userId,
                },
             });
          }
      }
      return masterOrder;
    });

    if (!updated) {
      throw new NotFoundError("Order not found.");
    }
    
    for (const order of masterOrder.orders) {
       await prisma.deliveryTracking.upsert({
         where: { order_id: order.id },
         update: {},
         create: { order_id: order.id, status: "CONFIRMED" },
       });
    }

    const partnerProfileWithUser = await prisma.deliveryProfile.findUnique({
      where: { id: partner.id },
      include: { user: { select: { name: true, phone: true } } }
    });
    const partnerName = partnerProfileWithUser?.user?.name || "Delivery Partner";
    const partnerPhone = partnerProfileWithUser?.user?.phone || null;

    // Notify Customer
    await notificationService.orderStatus(
      masterOrder.user_id,
      masterOrder.order_number,
      "Delivery partner assigned 🚴",
      `${partnerName} is on the way to pick up your order! Estimated arrival: ${etaMinutes} mins.`,
      { order_id: masterOrder.id, eta_minutes: etaMinutes },
    );

    // Push real-time update to customer's tracking page
    realtime.publishOrderStatus(masterOrder.id, "PARTNER_ASSIGNED");

    // Pre-warm road route in background if live tracking enabled
    if (loadEnv().LIVE_TRACKING_ENABLED) {
      trackingService.warmRouteOnOrderAccepted(masterOrder.id).catch(() => {});
    }

    // Notify each vendor store in the order & broadcast realtime WebSocket alert
    for (const order of masterOrder.orders) {
      if (order.vendor_id) {
        await notificationService.orderStatus(
          order.vendor_id,
          order.order_number,
          "Delivery Partner Assigned",
          `Rider ${partnerName} accepted order #${order.order_number}. Arriving for pickup in ~${etaMinutes} mins.`,
          { order_id: order.id, eta_minutes: etaMinutes }
        ).catch(() => {});

        realtime.publishDeliveryAssigned(order.vendor_id, {
          order_id: order.id,
          order_number: order.order_number,
          eta_minutes: etaMinutes,
          delivery_partner: {
            id: partner.id,
            name: partnerName,
            phone: partnerPhone,
            vehicle_type: partner.vehicle_type,
            vehicle_number: partner.vehicle_number,
          },
        });
      }
    }
    
    await auditService.record(
      {
        userId,
        action: "ORDER_PLACED" as any, // fallback to a known audit action
        entityType: "masterOrder",
        entityId: orderId,
        newValues: { delivery_partner_id: partner.id },
      },
      req,
    );

    await this.updateDeliveryLocation(userId, {
      lat: partner.current_lat ?? 0,
      lng: partner.current_lng ?? 0,
      orderId: orderId,
    } as any);
  },

  async updateDeliveryStatus(
    userId: string,
    orderId: string,
    input: DeliveryOrderStatusBody,
  ) {
    const partner = await deliveryRepo.findByUserId(userId);
    const statusInput = input.status;
    const note = (input as any).note;
    
    const status = statusInput.toUpperCase();

    if (status === "DELIVERED") {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        "Cannot mark delivered directly. Use OTP verification endpoint.",
        { code: "INVALID_STATUS" },
      );
    }

    if (!partner) {
      throw new NotFoundError("Delivery partner profile not found.");
    }
    let masterOrder = prisma.masterOrder ? await prisma.masterOrder.findUnique({
      where: { id: orderId },
      include: { orders: true }
    }) : null;
    if (!masterOrder && prisma.order) {
      const child = await prisma.order.findUnique({
        where: { id: orderId },
        include: { master_order: { include: { orders: true } } },
      });
      if (child?.master_order) {
        masterOrder = child.master_order;
      }
    }
    if (!masterOrder) {
      const legacyOrder = await orderRepo.findById(orderId);
      if (legacyOrder) {
        masterOrder = {
          ...legacyOrder,
          orders: [legacyOrder],
        } as any;
      }
    }
    if (!masterOrder) {
      const legacyOrder = await orderRepo.findById(orderId);
      if (legacyOrder) {
        masterOrder = {
          ...legacyOrder,
          orders: [legacyOrder],
          customer: (legacyOrder as any).user,
        } as any;
      }
    }
    
    if (!masterOrder) {
      throw new NotFoundError("Order not found.");
    }
    if (masterOrder.delivery_partner_id !== partner.id) {
      throw new ForbiddenError("You are not assigned to this order.");
    }

    if (masterOrder.status === "DELIVERED" || masterOrder.status === "CANCELLED") {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        `Cannot update status of an already ${masterOrder.status} order.`,
        { code: "INVALID_STATUS" },
      );
    }

    if (status === "OUT_FOR_DELIVERY" && masterOrder.orders.some((o: any) => o.status !== "PICKED_UP" && o.status !== "OUT_FOR_DELIVERY" && o.status !== "CANCELLED" && o.status !== "DELIVERED")) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        "Cannot start delivery. You must confirm pickup from all active stores first.",
        { code: "INVALID_STATUS" },
      );
    }

    await prisma.$transaction(async (tx: any) => {
      await tx.masterOrder.update({
        where: { id: masterOrder.id },
        data: { status: status as any },
      });
      
      for (const order of masterOrder.orders) {
         await tx.order.update({
           where: { id: order.id },
           data: { status: status as any },
         });
         await tx.orderEvent.create({
           data: {
             order_id: order.id,
             status: status as any,
             note: note || `Status updated to ${status}`,
             actor_type: "delivery",
             actor_id: userId,
           },
         });
         await tx.deliveryTracking.upsert({
           where: { order_id: order.id },
           update: { status: status as any },
           create: { order_id: order.id, status: status as any },
         });
      }
    });

    if (status === "PICKED_UP" || status === "OUT_FOR_DELIVERY") {
      trackingCreditService.deductCreditForOrder(masterOrder.id).catch(() => {});
    }

    if (status === "OUT_FOR_DELIVERY" && loadEnv().LIVE_TRACKING_ENABLED) {
      trackingService.refreshRouteOnPickupComplete(masterOrder.id).catch(() => {});
    }

    // Build a friendly, descriptive customer notification for each status
    const statusMessages: Record<string, { title: string; body: string }> = {
      CONFIRMED: {
        title: "Order confirmed ✅",
        body: `Your order #${masterOrder.order_number} has been confirmed by the vendor.`,
      },
      PREPARING: {
        title: "Order being prepared 🍳",
        body: `The vendor is preparing your order #${masterOrder.order_number}. Sit tight!`,
      },
      PACKED: {
        title: "Order packed 📦",
        body: `Your order #${masterOrder.order_number} is packed and waiting for pickup.`,
      },
      READY_FOR_PICKUP: {
        title: "Ready for pickup 🏪",
        body: `Your order #${masterOrder.order_number} is ready! The delivery partner will pick it up soon.`,
      },
      PICKED_UP: {
        title: "Order picked up 🚴",
        body: `Your items from order #${masterOrder.order_number} have been picked up!`,
      },
      OUT_FOR_DELIVERY: {
        title: "Out for delivery 🛵",
        body: `Your order #${masterOrder.order_number} is on its way to you!`,
      },
    };

    const msg = statusMessages[status] ?? {
      title: "Order update",
      body: `Your order #${masterOrder.order_number} is now ${status.replace(/_/g, " ").toLowerCase()}.`,
    };

    await notificationService.orderStatus(
      masterOrder.user_id,
      masterOrder.order_number,
      msg.title,
      msg.body,
      { order_id: orderId },
    );

    // Push real-time update to customer's tracking page
    realtime.publishOrderStatus(orderId, status);
  },

  async updateDeliveryLocation(userId: string, input: DeliveryLocationBody & { orderId?: string }) {
    const env = loadEnv();
    if (env.LIVE_TRACKING_ENABLED) {
      await trackingService.ingestLocation(userId, input);
      return { success: true };
    }

    const partner = await deliveryRepo.findByUserId(userId);
    if (!partner) {
      throw new NotFoundError("Delivery partner profile not found.");
    }
    await deliveryRepo.updateDelivery(partner.id, {
      current_lat: input.lat,
      current_lng: input.lng,
    });
    
    // We will find the active master orders if no explicit orderId
    const activeOrders = await prisma.order.findMany({
      where: {
        delivery_partner_id: partner.id,
        status: { in: ["PICKED_UP", "OUT_FOR_DELIVERY"] },
      },
      select: { id: true, master_order_id: true },
    });
    
    for (const order of activeOrders) {
      await prisma.deliveryTracking.upsert({
        where: { order_id: order.id },
        update: { driver_lat: input.lat, driver_lng: input.lng },
        create: {
          order_id: order.id,
          status: "CONFIRMED",
          driver_lat: input.lat,
          driver_lng: input.lng,
        },
      });
      realtime.publishOrderLocation(order.id, input.lat, input.lng);
      if (order.master_order_id) {
        realtime.publishOrderLocation(order.master_order_id, input.lat, input.lng);
      }
    }
    return { success: true };
  },

  async markDelivered(
    userId: string,
    orderId: string,
    input: DeliveredOtpBody,
  ) {
    const partner = await deliveryRepo.findByUserId(userId);
    if (!partner) {
      throw new NotFoundError("Delivery partner profile not found.");
    }
    let masterOrder = await prisma.masterOrder.findUnique({
      where: { id: orderId },
      include: { orders: { include: { vendor: true, items: true } } }
    });
    if (!masterOrder) {
      const child = await prisma.order.findUnique({
        where: { id: orderId },
        include: { master_order: { include: { orders: { include: { vendor: true, items: true } } } } },
      });
      if (child?.master_order) {
        masterOrder = child.master_order;
      }
    }
    if (!masterOrder) {
      const legacyOrder = await orderRepo.findById(orderId);
      if (legacyOrder) {
        masterOrder = {
          ...legacyOrder,
          orders: [legacyOrder],
        } as any;
      }
    }
    if (!masterOrder) {
      const legacyOrder = await orderRepo.findById(orderId);
      if (legacyOrder) {
        masterOrder = {
          ...legacyOrder,
          orders: [legacyOrder],
          customer: (legacyOrder as any).user,
        } as any;
      }
    }
    
    if (!masterOrder) {
      throw new NotFoundError("Order not found.");
    }
    if (masterOrder.delivery_partner_id !== partner.id) {
      throw new ForbiddenError("You are not assigned to this order.");
    }
    
    const firstOrder = masterOrder.orders[0];
    if (!firstOrder) throw new NotFoundError("Order has no sub-orders.");
    
    // Find the sub-order that contains the shared customer delivery OTP
    const orderWithOtp = masterOrder.orders.find((o: any) => Boolean(o.otp_code)) || firstOrder;

    // Validate OTP with timing-safe comparison, attempt rate-limiting, and expiry
    await verifyDeliveryOtp(
      {
        id: orderWithOtp.id,
        status: (orderWithOtp.status === "OUT_FOR_DELIVERY" || orderWithOtp.status === "PICKED_UP")
          ? orderWithOtp.status
          : (masterOrder.status as string),
        otp_code: orderWithOtp.otp_code,
        otp_expires_at: orderWithOtp.otp_expires_at,
        otp_attempts: orderWithOtp.otp_attempts,
      },
      input.otp,
      DELIVERY_PARTNER_DELIVERY_STATES
    );

    const activeOrders = masterOrder.orders.filter(o => o.status !== "CANCELLED" && o.status !== "FAILED");
    
    for (const order of activeOrders) {
      await completeDelivery({
        orderId: order.id,
        otp: input.otp,
        skipOtp: true,
        allowedStates: DELIVERY_PARTNER_DELIVERY_STATES,
        note: "Delivered by partner.",
        actorType: "delivery",
        actorId: userId,
        partnerId: partner.id,
      });
    }

    await prisma.masterOrder.update({
      where: { id: masterOrder.id },
      data: {
        status: "DELIVERED",
        payment_status: "PAID",
      },
    });

    for (const order of activeOrders) {
      if (typeof prisma.order?.update === "function") {
        await prisma.order.update({
          where: { id: order.id },
          data: { payment_status: "PAID", otp_code: null },
        });
      }
    }

    await prisma.payment.updateMany({
      where: { master_order_id: masterOrder.id, status: "PENDING" },
      data: { status: "PAID" },
    });

    const uniqueVendors = new Set(activeOrders.map(o => o.vendor_id)).size;
    const bonus = uniqueVendors > 1 ? (uniqueVendors - 1) * 10 : 0;
    
    const firstActive = activeOrders[0];
    if (bonus > 0 && firstActive) {
      await prisma.deliveryEarning.create({
        data: {
          delivery_partner_id: partner.id,
          order_id: firstActive.id,
          amount: bonus,
          type: "BONUS",
          reference_id: `earning-BONUS-${masterOrder.order_number}`,
        },
      });
    }

    await notificationService.orderStatus(
      masterOrder.user_id,
      masterOrder.order_number,
      "Order delivered 🎉",
      `Your order #${masterOrder.order_number} has been delivered successfully. Enjoy!`,
      { order_id: masterOrder.id },
    );

    // Push real-time update to customer's tracking page
    realtime.publishOrderStatus(masterOrder.id, "DELIVERED");
    if (orderId !== masterOrder.id) {
      realtime.publishOrderStatus(orderId, "DELIVERED");
    }

    // Ensure tracking credit was deducted for completed delivery (idempotent fallback)
    trackingCreditService.deductCreditForOrder(masterOrder.id).catch(() => {});

    if (loadEnv().LIVE_TRACKING_ENABLED) {
      trackingService.onOrderDeliveredOrCancelled(masterOrder.id, "DELIVERED").catch(() => {});
    }

    return {
      ...masterOrder,
      status: "DELIVERED",
      payment_status: "PAID",
    };
  },

  async confirmCashPayment(userId: string, orderId: string, req: Request) {
    const partner = await deliveryRepo.findByUserId(userId);
    if (!partner) {
      throw new NotFoundError("Delivery partner profile not found.");
    }
    let masterOrder = await prisma.masterOrder.findUnique({
      where: { id: orderId },
      include: { orders: { include: { vendor: true } } }
    });
    if (!masterOrder) {
      const subOrder = await prisma.order.findUnique({
        where: { id: orderId },
        select: { master_order_id: true }
      });
      if (subOrder?.master_order_id) {
        masterOrder = await prisma.masterOrder.findUnique({
          where: { id: subOrder.master_order_id },
          include: { orders: { include: { vendor: true } } }
        });
      }
    }
    if (!masterOrder) {
      const legacyOrder = await orderRepo.findById(orderId);
      if (legacyOrder) {
        masterOrder = {
          ...legacyOrder,
          orders: [legacyOrder],
          customer: (legacyOrder as any).user,
        } as any;
      }
    }
    
    if (!masterOrder) {
      throw new NotFoundError("Order not found.");
    }
    if (masterOrder.delivery_partner_id !== partner.id) {
      throw new ForbiddenError("You are not assigned to this order.");
    }
    if (masterOrder.payment_status === "PAID") {
      return { success: true, message: "Order is already paid.", order_id: masterOrder.id };
    }

    const activeOrders = masterOrder.orders.filter((o: any) => o.status !== "CANCELLED" && o.status !== "FAILED");

    await prisma.$transaction(async (tx: any) => {
      await tx.masterOrder.update({
        where: { id: masterOrder.id },
        data: {
          payment_status: "PAID",
          payment_method: "COD",
        },
      });

      for (const order of activeOrders) {
        await tx.order.update({
          where: { id: order.id },
          data: {
            payment_status: "PAID",
            payment_method: "COD",
          },
        });
      }

      await tx.payment.updateMany({
        where: { master_order_id: masterOrder.id, status: "PENDING" },
        data: {
          status: "PAID",
          method: "COD",
        },
      });

      const firstOrder = activeOrders[0];
      const existingPayment = await tx.payment.findFirst({
        where: { master_order_id: masterOrder.id },
        orderBy: { created_at: "desc" },
      });

      if (firstOrder && existingPayment) {
        await tx.transaction.create({
          data: {
            order_id: firstOrder.id,
            payment_id: existingPayment.id,
            user_id: masterOrder.user_id,
            type: "DEBIT",
            amount: masterOrder.total_amount,
            status: "success",
            reference: `CASH_COLLECTED_${partner.id}`,
            metadata: {
              collected_by_partner_id: partner.id,
              collected_at: new Date().toISOString(),
              method: "COD",
            },
          },
        });
      }
    });

    await auditService.record(
      {
        userId,
        actorType: "delivery",
        action: AUDIT_ACTIONS.PAYMENT_VERIFIED,
        entityType: "order",
        entityId: masterOrder.id,
        newValues: { payment_method: "COD", payment_status: "PAID", collected_by: partner.id },
      },
      req
    );

    await notificationService.orderStatus(
      masterOrder.user_id,
      masterOrder.order_number,
      "Cash Payment Confirmed 💵",
      `Cash payment of ₹${Number(masterOrder.total_amount).toFixed(2)} received by your delivery partner.`,
      { order_id: masterOrder.id },
    );

    return {
      success: true,
      message: "Cash payment confirmed successfully!",
      order_id: masterOrder.id,
    };
  },

  async submitDeliveryKyc(
    userId: string,
    input: DeliveryKycBody,
    req: Request,
  ) {
    const partner = await deliveryRepo.findByUserId(userId);
    if (!partner) {
      throw new NotFoundError("Delivery partner profile not found.");
    }
    const kyc = await prisma.kycRecord.upsert({
      where: { user_id_type: { user_id: userId, type: "delivery" } },
      update: {
        documents: input as unknown as Prisma.InputJsonValue,
        status: "PENDING",
        rejection_reason: null,
      },
      create: {
        user_id: userId,
        type: "delivery",
        documents: input as unknown as Prisma.InputJsonValue,
        status: "PENDING",
      },
    });
    await auditService.record(
      {
        userId,
        action: AUDIT_ACTIONS.KYC_SUBMITTED,
        entityType: "kyc",
        entityId: kyc.id,
        newValues: { type: "delivery", status: kyc.status },
      },
      req,
    );
    return kyc;
  },

  async getDeliveryTracking(user: TrackingRequester, orderId: string) {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orderId);
    let masterOrder = null;
    if (isUuid) {
      masterOrder = await prisma.masterOrder.findUnique({
        where: { id: orderId },
        include: {
          orders: {
            include: { vendor: true }
          }
        }
      });
    }
    if (!masterOrder) {
      masterOrder = await prisma.masterOrder.findFirst({
        where: { order_number: orderId },
        include: {
          orders: {
            include: { vendor: true }
          }
        }
      });
    }

    if (!masterOrder) {
      const child = isUuid
        ? await prisma.order.findUnique({
            where: { id: orderId },
            include: { master_order: { include: { orders: { include: { vendor: true } } } } },
          })
        : await prisma.order.findFirst({
            where: { order_number: orderId },
            include: { master_order: { include: { orders: { include: { vendor: true } } } } },
          });
      if (child?.master_order) {
        masterOrder = child.master_order;
      }
    }
    if (!masterOrder) {
      const legacyOrder = await orderRepo.findById(orderId);
      if (legacyOrder) {
        masterOrder = {
          ...legacyOrder,
          orders: [legacyOrder],
        } as any;
      }
    }

    if (!masterOrder) {
      const legacyOrder = await orderRepo.findById(orderId);
      if (legacyOrder) {
        masterOrder = {
          ...legacyOrder,
          orders: [legacyOrder],
          customer: (legacyOrder as any).user,
        } as any;
      }
    }
    
    if (!masterOrder) {
      throw new NotFoundError("Order not found.");
    }
    
    const userRole = (user?.role || "CUSTOMER").toUpperCase();
    let canSeeDriverInfo = false;
    if (userRole === "ADMIN" || userRole === "SUPER_ADMIN") {
       canSeeDriverInfo = true;
    } else if (userRole === "CUSTOMER") {
       if (user?.id && user.id !== "guest" && masterOrder.user_id !== user.id) {
         throw new ForbiddenError("You can only track your own orders.");
       }
       canSeeDriverInfo = false;
    } else if (userRole === "DELIVERY") {
       const partner = await deliveryRepo.findByUserId(user.id);
       if (partner && masterOrder.delivery_partner_id === partner.id) {
         canSeeDriverInfo = true;
       } else if (partner && !masterOrder.delivery_partner_id && ACCEPTABLE_DELIVERY_ASSIGNMENT_STATUSES.includes(masterOrder.status as any)) {
         canSeeDriverInfo = false;
       } else {
         throw new ForbiddenError("You are not assigned to this delivery.");
       }
    } else if (userRole === "VENDOR") {
       const vendor = await vendorRepo.findByUserId(user.id);
       if (!masterOrder.orders.some((o: any) => o.vendor_id === vendor?.id)) throw new ForbiddenError("You do not have access to this delivery.");
       canSeeDriverInfo = true;
    } else {
       throw new ForbiddenError("You do not have permission to track this delivery.");
    }

    const address = await addressRepo.findById(masterOrder.address_id);
    const customer = masterOrder.user_id
      ? await prisma.user.findUnique({
          where: { id: masterOrder.user_id },
          select: { name: true, phone: true },
        }).catch(() => null)
      : null;
    const customerPhone = address?.phone || customer?.phone || null;
    const customerName = customer?.name || "Customer";
    
    const firstOrder = masterOrder.orders[0];
    const tracking = firstOrder ? await prisma.deliveryTracking.findUnique({ where: { order_id: firstOrder.id } }) : null;
    
    let driverInfo = null;
    let partner = null;
    if (masterOrder.delivery_partner_id && canSeeDriverInfo) {
      partner = await prisma.deliveryProfile.findUnique({
        where: { id: masterOrder.delivery_partner_id },
      });
      if (partner) {
        const driverUser = await userRepo.findById(partner.user_id, {});
        driverInfo = {
          name: driverUser?.name ?? "Delivery Partner",
          phone: driverUser?.phone ?? null,
          rating: partner.rating,
          review_count: partner.review_count,
          vehicle_type: partner.vehicle_type,
          vehicle_number: partner.vehicle_number,
        };
      }
    }
    
    const vendors = masterOrder.orders.map((o: any) => o.vendor).filter(Boolean);
    const pickupLocations = vendors.map((v: any) => ({
      id: v.id,
      name: v.business_name,
      address: v.full_address || v.address,
      lat: v.latitude,
      lng: v.longitude,
      phone: v.phone,
    }));

    const currentLat = tracking?.driver_lat ?? partner?.current_lat ?? null;
    const currentLng = tracking?.driver_lng ?? partner?.current_lng ?? null;

    let liveSnapshot = null;
    if (loadEnv().LIVE_TRACKING_ENABLED) {
      liveSnapshot = await trackingService.getTrackingSnapshot(orderId, user.id, user.role);
    }

    return {
      order_id: orderId,
      master_order_id: masterOrder.id,
      masterOrderId: masterOrder.id,
      status: liveSnapshot?.status ?? tracking?.status ?? masterOrder.status,
      current_lat: liveSnapshot?.current_lat ?? currentLat,
      current_lng: liveSnapshot?.current_lng ?? currentLng,
      snapped_lat: liveSnapshot?.snapped_lat ?? currentLat,
      snapped_lng: liveSnapshot?.snapped_lng ?? currentLng,
      heading: liveSnapshot?.heading ?? (tracking as any)?.heading ?? null,
      speed: liveSnapshot?.speed_kmh ?? (tracking as any)?.speed ?? null,
      speed_kmh: liveSnapshot?.speed_kmh ?? (tracking as any)?.speed ?? null,
      eta_minutes: liveSnapshot?.eta_minutes ?? (tracking as any)?.eta_minutes ?? null,
      eta_seconds: liveSnapshot?.eta_seconds ?? null,
      distance_km: liveSnapshot?.distance_km ?? (tracking as any)?.distance_km ?? null,
      remaining_meters: liveSnapshot?.remaining_meters ?? null,
      route_index: liveSnapshot?.route_index ?? 0,
      route: liveSnapshot?.route ?? null,
      is_live: liveSnapshot?.is_live ?? false,
      isLive: liveSnapshot?.isLive ?? false,
      isStale: liveSnapshot?.isStale ?? false,
      last_updated_at: liveSnapshot?.last_updated_at ?? tracking?.updated_at ?? null,
      lastUpdatedAt: liveSnapshot?.lastUpdatedAt ?? tracking?.updated_at ?? null,
      pickup_location: {
        lat: vendors[0]?.latitude ?? null,
        lng: vendors[0]?.longitude ?? null,
        address: vendors.length === 1 ? vendors[0]?.full_address : "Multiple Stores",
        name: vendors.length === 1 ? vendors[0]?.business_name : `${vendors.length} Stores`,
      },
      pickup_locations: liveSnapshot?.pickup_locations?.length ? liveSnapshot.pickup_locations : pickupLocations,
      customer: {
        name: customerName,
        phone: customerPhone,
      },
      customer_phone: customerPhone,
      customer_name: customerName,
      delivery_location: {
        lat: address?.latitude ?? null,
        lng: address?.longitude ?? null,
        address: address?.full_address ?? [address?.landmark, address?.city, address?.pincode].filter(Boolean).join(", "),
        landmark: address?.landmark ?? null,
        exact_location: address?.exact_location ?? null,
        city: address?.city ?? null,
        state: address?.state ?? null,
        pincode: address?.pincode ?? null,
        map_url: address?.map_url || (address?.latitude && address?.longitude ? `https://www.google.com/maps?q=${address.latitude},${address.longitude}` : null),
        phone: customerPhone,
        name: customerName,
      },
      dropoff_lat: address?.latitude ?? null,
      dropoff_lng: address?.longitude ?? null,
      dropoff_address: address?.full_address ?? [address?.landmark, address?.city, address?.pincode].filter(Boolean).join(", "),
      dropoff_landmark: address?.landmark ?? null,
      dropoff_exact_location: address?.exact_location ?? null,
      dropoff_city: address?.city ?? null,
      driver: driverInfo,
      driver_info: driverInfo,
    };
  },

  async getDeliveryWalletOverview(deliveryPartnerId: string) {
    const partner = await prisma.deliveryProfile.findUnique({
      where: { id: deliveryPartnerId },
      include: { user: true },
    });

    if (!partner) throw new Error("Delivery partner profile not found");

    // 1. Settled Earnings
    const settledAgg = await prisma.deliveryEarning.aggregate({
      where: { delivery_partner_id: deliveryPartnerId, status: "SETTLED" },
      _sum: { amount: true },
    });

    // 2. Pending Escrow
    const pendingAgg = await prisma.deliveryEarning.aggregate({
      where: { delivery_partner_id: deliveryPartnerId, status: "PENDING" },
      _sum: { amount: true },
    });

    // 3. Completed Withdrawals
    const completedWithdrawalsAgg = await (prisma as any).payoutRequest.aggregate({
      where: { delivery_partner_id: deliveryPartnerId, status: "COMPLETED" },
      _sum: { amount: true },
    });

    // 4. In-flight Withdrawals
    const inFlightWithdrawalsAgg = await (prisma as any).payoutRequest.aggregate({
      where: {
        delivery_partner_id: deliveryPartnerId,
        status: { in: ["PENDING", "PROCESSING"] },
      },
      _sum: { amount: true },
    });

    const totalSettledEarnings = Number(settledAgg._sum.amount ?? 0);
    const totalPendingEscrow = Number(pendingAgg._sum.amount ?? 0);
    const totalWithdrawn = Number(completedWithdrawalsAgg._sum.amount ?? 0);
    const inFlightWithdrawing = Number(inFlightWithdrawalsAgg._sum.amount ?? 0);

    const netBalance = Math.round((totalSettledEarnings - totalWithdrawn - inFlightWithdrawing) * 100) / 100;
    const availableBalance = Math.max(0, netBalance);
    const deficitBalance = netBalance < 0 ? Math.abs(netBalance) : 0;

    // Completed Trips Count (exclude REFUND rows — FLAW 12 FIX)
    const completedTripsCount = await prisma.deliveryEarning.count({
      where: { delivery_partner_id: deliveryPartnerId, type: { not: "REFUND" } },
    });

    // Recent Withdrawals
    const recentWithdrawals = await (prisma as any).payoutRequest.findMany({
      where: { delivery_partner_id: deliveryPartnerId },
      orderBy: { created_at: "desc" },
      take: 10,
    });

    // Recent Earnings Ledger
    const recentEarnings = await prisma.deliveryEarning.findMany({
      where: { delivery_partner_id: deliveryPartnerId },
      include: {
        order: {
          select: { order_number: true, total: true, delivery_fee: true, created_at: true },
        },
      },
      orderBy: { created_at: "desc" },
      take: 25,
    });

    const partnerData = partner as any;

    return {
      available_balance: availableBalance,
      deficit_balance: deficitBalance,
      net_balance: netBalance,
      pending_escrow: totalPendingEscrow,
      total_withdrawn: totalWithdrawn,
      in_flight_withdrawing: inFlightWithdrawing,
      lifetime_settled: totalSettledEarnings,
      completed_trips_count: completedTripsCount,
      bank_configured: Boolean(partnerData.bank_account_number && partnerData.bank_ifsc),
      bank_details: {
        bank_account_number: partnerData.bank_account_number || null,
        bank_ifsc: partnerData.bank_ifsc || null,
        bank_account_holder_name: partnerData.bank_account_holder_name || null,
        bank_name: partnerData.bank_name || null,
        upi_id: partnerData.upi_id || null,
        payout_enabled: partnerData.payout_enabled !== false,
      },
      recent_withdrawals: recentWithdrawals.map((w: any) => ({
        id: w.id,
        amount: Number(w.amount),
        payout_mode: w.payout_mode,
        account_number: w.account_number,
        ifsc_code: w.ifsc_code,
        upi_id: w.upi_id,
        status: w.status,
        utr_reference: w.utr_reference,
        notes: w.notes,
        created_at: w.created_at,
        processed_at: w.processed_at,
      })),
      wallet_ledger: recentEarnings.map((e) => ({
        id: e.id,
        type: e.type,
        status: e.status,
        amount: Number(e.amount),
        order_number: e.order?.order_number || null,
        order_total: e.order ? Number(e.order.total) : null,
        reference_id: e.reference_id,
        created_at: e.created_at,
      })),
      cash_in_hand: await this.getCashInHandSummary(deliveryPartnerId),
    };
  },

  /**
   * Submits an on-demand withdrawal request for a delivery partner.
   *
   * FLAW 1 FIX: Uses Prisma interactive transaction with `SELECT ... FOR UPDATE`
   * on the delivery partner row to prevent concurrent double-spend.
   */
  async requestDeliveryWithdrawal(
    deliveryPartnerId: string,
    input: { amount: number; payout_mode?: "BANK_TRANSFER" | "UPI"; notes?: string }
  ) {
    const partner = await prisma.deliveryProfile.findUnique({
      where: { id: deliveryPartnerId },
      include: { user: true },
    });

    if (!partner) throw new Error("Delivery partner profile not found");
    const partnerData = partner as any;
    if (partnerData.payout_enabled === false) {
      throw new Error("Payouts are disabled for this delivery account. Please contact support.");
    }

    const requestedAmount = Math.round(Number(input.amount) * 100) / 100;
    if (isNaN(requestedAmount) || requestedAmount < 50) {
      throw new Error("Minimum withdrawal amount for delivery partners is ₹50.");
    }

    const mode = input.payout_mode || (partnerData.upi_id ? "UPI" : "BANK_TRANSFER");
    if (mode === "BANK_TRANSFER" && (!partnerData.bank_account_number || !partnerData.bank_ifsc)) {
      throw new Error("Please configure your Bank Account Number and IFSC Code before requesting a bank payout.");
    }
    if (mode === "UPI" && !partnerData.upi_id) {
      throw new Error("Please configure your UPI ID before requesting a UPI payout.");
    }

    // FLAW 1 FIX: Atomic balance check + withdrawal creation with row-level lock
    const request = await prisma.$transaction(async (tx) => {
      // Acquire advisory lock on the delivery partner row
      await tx.$queryRawUnsafe(
        `SELECT id FROM delivery_profiles WHERE id = $1 FOR UPDATE`,
        deliveryPartnerId
      );

      // Compute available balance within the transaction
      const settledAgg = await tx.deliveryEarning.aggregate({
        where: { delivery_partner_id: deliveryPartnerId, status: "SETTLED" },
        _sum: { amount: true },
      });
      const completedWithdrawalsAgg = await (tx as any).payoutRequest.aggregate({
        where: { delivery_partner_id: deliveryPartnerId, status: "COMPLETED" },
        _sum: { amount: true },
      });
      const inFlightWithdrawalsAgg = await (tx as any).payoutRequest.aggregate({
        where: {
          delivery_partner_id: deliveryPartnerId,
          status: { in: ["PENDING", "PROCESSING"] },
        },
        _sum: { amount: true },
      });

      const totalSettled = Number(settledAgg._sum.amount ?? 0);
      const totalWithdrawn = Number(completedWithdrawalsAgg._sum.amount ?? 0);
      const inFlight = Number(inFlightWithdrawalsAgg._sum.amount ?? 0);
      const netBalance = Math.round((totalSettled - totalWithdrawn - inFlight) * 100) / 100;
      const availableBalance = Math.max(0, netBalance);

      if (requestedAmount > availableBalance) {
        throw new Error(`Insufficient available balance. Maximum withdrawable: ₹${availableBalance.toFixed(2)}`);
      }

      return (tx as any).payoutRequest.create({
        data: {
          delivery_partner_id: deliveryPartnerId,
          amount: requestedAmount,
          payout_mode: mode,
          account_number: partnerData.bank_account_number,
          ifsc_code: partnerData.bank_ifsc,
          account_holder: partnerData.bank_account_holder_name || partner.user?.name,
          bank_name: partnerData.bank_name,
          upi_id: partnerData.upi_id,
          status: "PENDING",
          notes: input.notes || null,
        },
      });
    });

    // Notify outside the transaction (non-critical)
    if (partner.user_id) {
      await notificationService.payment(
        partner.user_id,
        "Withdrawal Request Submitted 🏍️💸",
        `Your payout request for ₹${requestedAmount.toFixed(2)} via ${mode === "UPI" ? "UPI" : "Bank Transfer"} has been received. Funds will be transferred to your account shortly.`
      );
    }

    return {
      success: true,
      request_id: request.id,
      amount: requestedAmount,
      status: "PENDING",
      message: `Withdrawal request for ₹${requestedAmount.toFixed(2)} submitted successfully.`,
    };
  },

  /**
   * Updates bank and UPI credentials for a delivery partner.
   */
  async updateDeliveryBankDetails(
    deliveryPartnerId: string,
    input: {
      bank_account_number?: string | null;
      bank_ifsc?: string | null;
      bank_account_holder_name?: string | null;
      bank_name?: string | null;
      upi_id?: string | null;
    }
  ) {
    const updated = await (prisma as any).deliveryProfile.update({
      where: { id: deliveryPartnerId },
      data: {
        bank_account_number: input.bank_account_number ?? undefined,
        bank_ifsc: input.bank_ifsc ? input.bank_ifsc.toUpperCase().trim() : undefined,
        bank_account_holder_name: input.bank_account_holder_name ?? undefined,
        bank_name: input.bank_name ?? undefined,
        upi_id: input.upi_id ? input.upi_id.toLowerCase().trim() : undefined,
      },
    });

    return updated;
  },

  /**
   * Exports rider earnings ledger as CSV.
   */
  async exportDeliveryWalletStatementCsv(deliveryPartnerId: string): Promise<string> {
    const earnings = await prisma.deliveryEarning.findMany({
      where: { delivery_partner_id: deliveryPartnerId },
      include: {
        order: { select: { order_number: true, total: true, delivery_fee: true } },
      },
      orderBy: { created_at: "desc" },
    });

    const headers = ["Date", "Order Number", "Transaction Type", "Delivery Fee (INR)", "Status", "Reference"];
    const rows = earnings.map((e) => [
      `"${new Date(e.created_at).toISOString()}"`,
      `"${e.order?.order_number || ""}"`,
      `"${e.type}"`,
      Number(e.amount).toFixed(2),
      `"${e.status}"`,
      `"${e.reference_id || ""}"`,
    ]);

    return [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
  },

  /**
   * Cash-in-hand ledger summary for delivery partners collecting COD.
   */
  async getCashInHandSummary(deliveryPartnerId: string) {
    const db = prisma as any;
    const partner = await db.deliveryProfile.findUnique({
      where: { id: deliveryPartnerId },
      select: { id: true, max_cash_in_hand: true },
    });
    if (!partner) throw new NotFoundError("Delivery partner profile not found.");

    // 1. Total COD collected by this partner
    const codMasterOrders = await prisma.masterOrder.aggregate({
      where: {
        delivery_partner_id: deliveryPartnerId,
        payment_method: "COD",
        payment_status: "PAID",
        status: { notIn: ["CANCELLED", "FAILED"] },
      },
      _sum: { total_amount: true },
      _count: { id: true },
    });

    const codChildOrders = await prisma.order.aggregate({
      where: {
        delivery_partner_id: deliveryPartnerId,
        master_order_id: null,
        payment_method: "COD",
        payment_status: "PAID",
        status: { notIn: ["CANCELLED", "FAILED"] },
      },
      _sum: { total: true },
      _count: { id: true },
    });

    const totalCodCollected =
      Number(codMasterOrders._sum.total_amount ?? 0) +
      Number(codChildOrders._sum.total ?? 0);

    // 2. Approved cash settlements (remitted back to platform)
    const approvedSettlements = await db.deliveryCashSettlement.aggregate({
      where: {
        delivery_partner_id: deliveryPartnerId,
        status: "APPROVED",
      },
      _sum: { amount: true },
    });
    const totalCashSettled = Number(approvedSettlements._sum.amount ?? 0);

    // 3. Pending cash settlements (under review)
    const pendingSettlements = await db.deliveryCashSettlement.aggregate({
      where: {
        delivery_partner_id: deliveryPartnerId,
        status: "PENDING",
      },
      _sum: { amount: true },
    });
    const totalPendingSettlement = Number(pendingSettlements._sum.amount ?? 0);

    const currentCashInHand = Math.max(0, Math.round((totalCodCollected - totalCashSettled) * 100) / 100);
    const maxLimit = Number(partner.max_cash_in_hand ?? 3000);
    const remainingLimit = Math.max(0, Math.round((maxLimit - currentCashInHand) * 100) / 100);
    const isBlockedForCod = currentCashInHand >= maxLimit;

    return {
      current_cash_in_hand: currentCashInHand,
      max_cash_in_hand: maxLimit,
      remaining_limit: remainingLimit,
      is_blocked_for_cod: isBlockedForCod,
      total_cod_collected: totalCodCollected,
      total_cash_settled: totalCashSettled,
      total_pending_settlement: totalPendingSettlement,
      cod_orders_delivered_count: (codMasterOrders._count.id ?? 0) + (codChildOrders._count.id ?? 0),
    };
  },

  /**
   * Submits a cash deposit / settlement request from a rider.
   */
  async submitCashSettlement(
    deliveryPartnerId: string,
    input: {
      amount: number;
      mode: "UPI" | "BANK_TRANSFER" | "HUB_CASH_DROP";
      reference_id?: string;
      proof_url?: string;
      notes?: string;
    }
  ) {
    const db = prisma as any;
    if (input.amount <= 0) {
      throw new ApiError(HttpStatus.BAD_REQUEST, "Settlement amount must be greater than 0");
    }

    const cashSummary = await this.getCashInHandSummary(deliveryPartnerId);
    if (input.amount > cashSummary.current_cash_in_hand) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        `Settlement amount (₹${input.amount.toFixed(2)}) cannot exceed current cash-in-hand balance (₹${cashSummary.current_cash_in_hand.toFixed(2)})`
      );
    }

    const settlement = await db.deliveryCashSettlement.create({
      data: {
        delivery_partner_id: deliveryPartnerId,
        amount: new Prisma.Decimal(input.amount),
        mode: input.mode,
        reference_id: input.reference_id?.trim() || null,
        proof_url: input.proof_url?.trim() || null,
        notes: input.notes?.trim() || null,
        status: "PENDING",
      },
    });

    return settlement;
  },

  /**
   * Rider's own cash settlements list.
   */
  async listMyCashSettlements(deliveryPartnerId: string) {
    const db = prisma as any;
    return db.deliveryCashSettlement.findMany({
      where: { delivery_partner_id: deliveryPartnerId },
      orderBy: { created_at: "desc" },
      take: 50,
    });
  },

  /**
   * Admin cash settlements review queue.
   */
  async listAdminCashSettlements(query: {
    status?: "PENDING" | "APPROVED" | "REJECTED";
    partner_id?: string;
    page?: number;
    per_page?: number;
  }) {
    const db = prisma as any;
    const page = Math.max(1, Number(query.page || 1));
    const perPage = Math.min(100, Math.max(1, Number(query.per_page || 25)));
    const skip = (page - 1) * perPage;

    const where: any = {};
    if (query.status) where.status = query.status;
    if (query.partner_id) where.delivery_partner_id = query.partner_id;

    const [records, total, pendingAgg, approvedAgg] = await Promise.all([
      db.deliveryCashSettlement.findMany({
        where,
        include: {
          delivery_partner: {
            include: {
              user: {
                select: {
                  id: true,
                  name: true,
                  phone: true,
                  email: true,
                },
              },
            },
          },
        },
        orderBy: { created_at: "desc" },
        skip,
        take: perPage,
      }),
      db.deliveryCashSettlement.count({ where }),
      db.deliveryCashSettlement.aggregate({
        where: { status: "PENDING" },
        _sum: { amount: true },
        _count: { id: true },
      }),
      db.deliveryCashSettlement.aggregate({
        where: { status: "APPROVED" },
        _sum: { amount: true },
        _count: { id: true },
      }),
    ]);

    return {
      records: records.map((r: any) => ({
        id: r.id,
        delivery_partner_id: r.delivery_partner_id,
        amount: Number(r.amount),
        mode: r.mode,
        reference_id: r.reference_id,
        proof_url: r.proof_url,
        notes: r.notes,
        status: r.status,
        admin_notes: r.admin_notes,
        reviewed_by: r.reviewed_by,
        reviewed_at: r.reviewed_at,
        created_at: r.created_at,
        updated_at: r.updated_at,
        delivery_partner: {
          id: r.delivery_partner.id,
          vehicle_type: r.delivery_partner.vehicle_type,
          vehicle_number: r.delivery_partner.vehicle_number,
          user: r.delivery_partner.user,
        },
      })),
      pagination: {
        page,
        per_page: perPage,
        total,
        total_pages: Math.ceil(total / perPage),
      },
      summary: {
        pending_amount: Number(pendingAgg._sum.amount ?? 0),
        pending_count: pendingAgg._count.id ?? 0,
        approved_amount: Number(approvedAgg._sum.amount ?? 0),
        approved_count: approvedAgg._count.id ?? 0,
      },
    };
  },

  /**
   * Admin approves or rejects a rider cash deposit.
   */
  async reviewCashSettlement(
    settlementId: string,
    adminUserId: string,
    input: { action: "APPROVE" | "REJECT"; admin_notes?: string }
  ) {
    const db = prisma as any;
    const settlement = await db.deliveryCashSettlement.findUnique({
      where: { id: settlementId },
      include: {
        delivery_partner: {
          include: { user: true },
        },
      },
    });

    if (!settlement) {
      throw new NotFoundError("Cash settlement record not found");
    }

    if (settlement.status !== "PENDING") {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        `Cannot review settlement with status '${settlement.status}'. Only PENDING settlements can be reviewed.`
      );
    }

    const updatedStatus = input.action === "APPROVE" ? "APPROVED" : "REJECTED";

    const updated = await db.deliveryCashSettlement.update({
      where: { id: settlementId },
      data: {
        status: updatedStatus,
        admin_notes: input.admin_notes?.trim() || null,
        reviewed_by: adminUserId,
        reviewed_at: new Date(),
      },
    });

    // Notify delivery partner
    if (settlement.delivery_partner?.user?.id) {
      const isApproved = updatedStatus === "APPROVED";
      try {
        await prisma.notification.create({
          data: {
            user_id: settlement.delivery_partner.user.id,
            type: "SYSTEM",
            title: isApproved ? "Cash Settlement Approved ✅" : "Cash Settlement Rejected ❌",
            body: isApproved
              ? `Your cash deposit of ₹${Number(settlement.amount).toFixed(2)} has been approved. Your unremitted cash-in-hand balance has been reduced.`
              : `Your cash deposit of ₹${Number(settlement.amount).toFixed(2)} was rejected. Reason: ${input.admin_notes || "Please check with management."}`,
            data: { settlement_id: settlement.id, amount: Number(settlement.amount), status: updatedStatus },
          },
        });
      } catch {
        // Notification failure is non-fatal
      }
    }

    return updated;
  },

  async updateOrderRiderLocation(
    orderId: string,
    location: { latitude: number; longitude: number; heading?: number; speed?: number }
  ) {
    let order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { master_order: true },
    });
    if (!order) {
      order = await prisma.order.findFirst({
        where: { order_number: orderId },
        include: { master_order: true },
      });
    }
    if (!order) {
      const master = await prisma.masterOrder.findUnique({
        where: { id: orderId },
        include: { orders: true },
      });
      if (master && master.orders.length > 0) {
        order = master.orders[0] as any;
      }
    }
    if (!order) throw new NotFoundError("Order not found.");

    if (order.status === "DELIVERED" || order.status === "CANCELLED") {
      return { success: false, message: "Order is already completed or cancelled." };
    }

    const targetOrderId = order.id;

    // Update deliveryTracking
    await prisma.deliveryTracking.upsert({
      where: { order_id: targetOrderId },
      update: {
        driver_lat: location.latitude,
        driver_lng: location.longitude,
      },
      create: {
        order_id: targetOrderId,
        status: "OUT_FOR_DELIVERY",
        driver_lat: location.latitude,
        driver_lng: location.longitude,
      },
    });

    // Deduct credit for in-house rider tracking (idempotent)
    trackingCreditService.deductCreditForOrder(order.master_order_id || targetOrderId).catch(() => {});

    // Record location in tracking service & realtime
    try {
      realtime.publishOrderLocation(order.master_order_id || targetOrderId, location.latitude, location.longitude);
      realtime.publishTrackingUpdate(order.master_order_id || targetOrderId, {
        current_lat: location.latitude,
        current_lng: location.longitude,
        snapped_lat: location.latitude,
        snapped_lng: location.longitude,
        heading: location.heading ?? null,
        speed_kmh: location.speed ?? null,
        is_live: true,
        isLive: true,
      });
    } catch {}

    return { success: true };
  },

  async completeRiderOrderWithOtp(orderId: string, otp: string) {
    let order = await prisma.order.findUnique({
      where: { id: orderId },
    });
    if (!order) {
      order = await prisma.order.findFirst({
        where: { order_number: orderId },
      });
    }
    if (!order) throw new NotFoundError("Order not found.");

    await verifyDeliveryOtp(order as any, otp, [
      "OUT_FOR_DELIVERY",
      "READY_FOR_PICKUP",
      "PACKED",
      "PREPARING",
      "CONFIRMED",
    ]);

    await completeDelivery({
      orderId: order.id,
      otp,
      allowedStates: [
        "OUT_FOR_DELIVERY",
        "READY_FOR_PICKUP",
        "PACKED",
        "PREPARING",
        "CONFIRMED",
      ],
      actorType: "delivery",
      actorId: "rider",
    });

    await prisma.deliveryTracking
      .updateMany({
        where: { order_id: order.id },
        data: { status: "DELIVERED" },
      })
      .catch(() => {});

    trackingCreditService.deductCreditForOrder(order.master_order_id || order.id).catch(() => {});

    try {
      realtime.publishOrderStatus(order.master_order_id || order.id, "DELIVERED");
    } catch {}

    return { success: true, order_id: order.id, status: "DELIVERED" };
  },
};
