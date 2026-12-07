import type { Request } from "express";

import { AUDIT_ACTIONS } from "../constants/auth";
import prisma from "../database/prisma";
import { auditService } from "./audit.service";
import { notificationService } from "./notification.service";
import { vendorService } from "./vendor.service";
import { paymentService } from "./payment.service";
import { realtime } from "../realtime/realtime";
import {
  assertOrderTransition,
  cancelOrderLifecycle,
  refundOrderLifecycle,
} from "./order-lifecycle.service";
import * as orderRepo from "../repositories/order.repository";
import * as inventoryRepo from "../repositories/inventory.repository";
import { completeDelivery, VENDOR_DELIVERY_STATES, verifyDeliveryOtp } from "./order-delivery.service";
import { trackingService } from "../modules/tracking/tracking.service";
import { trackingCreditService, isNonDeliveryOrder } from "./tracking-credit.service";
import { ApiError, ForbiddenError, NotFoundError } from "../utils/ApiError";
import { HttpStatus } from "../utils/httpStatus";
import { generateInvoiceNumber } from "../utils/order";

export interface OrderListQuery {
  page?: number;
  per_page?: number;
  status?: string;
}

const CUSTOMER_CANCELABLE = new Set(["PENDING"]);

export const orderService = {
  async listMyOrders(userId: string, query: OrderListQuery) {
    const page = Math.max(1, query.page ?? 1);
    const perPage = Math.min(100, Math.max(1, query.per_page ?? 20));
    const skip = (page - 1) * perPage;
    
    const where: any = { user_id: userId };
    if (query.status) {
      if (query.status.includes(",")) {
        where.status = { in: query.status.split(",") };
      } else {
        where.status = query.status;
      }
    }

    const rows = await prisma.masterOrder.findMany({
      where,
      orderBy: { created_at: "desc" },
      skip,
      take: perPage,
      include: {
        delivery_partner: {
          select: { id: true, user: { select: { name: true, phone: true } } },
        },
        orders: {
          include: {
            vendor: { select: { id: true, business_name: true, phone: true } },
            items: {
              include: {
                product: {
                  select: {
                    images: {
                      select: { url: true },
                      take: 1,
                      orderBy: { sort_order: "asc" },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    const total = await prisma.masterOrder.count({ where });

    const mappedRows = rows.map((m: any) => {
      const allItems = m.orders.flatMap((o: any) =>
        o.items.map((item: any) => ({
          ...item,
          image_url: item.image_url || item.product?.images?.[0]?.url || null,
          status: o.status === "CANCELLED" ? "rejected" : item.status,
        }))
      );
      const vendors = m.orders.map((o: any) => o.vendor);
      const firstOrder = m.orders[0];
      const activeOtp = m.orders.find((o: any) => Boolean(o.otp_code))?.otp_code || firstOrder?.otp_code;
      const activeDeliveryNote = firstOrder?.delivery_note || m.orders.find((o: any) => Boolean(o.delivery_note))?.delivery_note || null;

      const itemsSubtotal = allItems
        .filter((i: any) => i.status !== "rejected")
        .reduce((sum: number, i: any) => sum + Number(i.unit_price) * Number(i.quantity), 0);

      return {
        id: m.id,
        order_number: m.order_number,
        status: m.status,
        total_amount: m.total_amount,
        items_subtotal: itemsSubtotal,
        delivery_fee: m.delivery_fee,
        tax: m.tax,
        platform_fee: Number(m.platform_fee || 0),
        additional_charges: m.additional_charges || [],
        payment_method: m.payment_method,
        payment_status: m.payment_status,
        delivery_note: activeDeliveryNote,
        delivery_slot: activeDeliveryNote,
        delivery_option: activeDeliveryNote,
        created_at: m.created_at,
        delivery_partner_id: m.delivery_partner_id,
        delivery_partner: m.delivery_partner,
        items: allItems,
        vendors: vendors,
        sub_orders: m.orders.map((o: any) => ({
          id: o.id,
          order_number: o.order_number,
          status: o.status,
          delivery_partner_id: o.delivery_partner_id,
          total: Number(o.total),
          vendor: o.vendor,
          delivery_note: o.delivery_note,
          delivery_slot: o.delivery_note,
          delivery_option: o.delivery_note,
          items: o.items.map((i: any) => ({
            ...i,
            image_url: i.image_url || i.product?.images?.[0]?.url || null,
            status: o.status === "CANCELLED" ? "rejected" : i.status,
          })),
        })),
        total: m.total_amount,
        vendor: vendors.length === 1 ? vendors[0] : { business_name: `${vendors.length} Stores` },
        otp_code: activeOtp,
      };
    });

    return { rows: mappedRows, total, page, perPage };
  },

  async listVendorOrders(userId: string, query: OrderListQuery) {
    const vendor = await vendorService.getMyVendor(userId);
    const page = Math.max(1, query.page ?? 1);
    const perPage = Math.min(100, Math.max(1, query.per_page ?? 20));
    const { rows, total } = await orderRepo.listOrders(
      { vendorId: vendor.id, status: query.status },
      (page - 1) * perPage,
      perPage
    );
    const sanitizedRows = rows.map((r: any) => {
      const { otp_code: _otp_code, otp_expires_at: _otp_expires_at, otp_attempts: _otp_attempts, ...rest } = r;
      return rest;
    });
    return { rows: sanitizedRows, total, page, perPage };
  },

  async getOrderForUser(userId: string, orderId: string): Promise<any> {
    const orderInclude = {
      customer: { select: { id: true, name: true, phone: true, email: true } },
      address: true,
      delivery_partner: {
        select: {
          id: true,
          vehicle_type: true,
          vehicle_number: true,
          user: { select: { name: true, phone: true } },
        },
      },
      payment: true,
      orders: {
        include: {
          vendor: true,
          payment: true,
          coupon: true,
          items: {
            include: {
              product: {
                select: {
                  id: true,
                  name: true,
                  unit: true,
                  images: {
                    select: { url: true },
                    take: 1,
                    orderBy: { sort_order: "asc" },
                  },
                },
              },
            },
          },
          events: { orderBy: { created_at: "desc" } },
          transactions: true,
        },
      },
    } as const;

    let m: any = null;
    try {
      m = await prisma.masterOrder.findUnique({
        where: { id: orderId },
        include: orderInclude,
      });
    } catch {
      m = null;
    }
    if (!m) {
      try {
        m = await prisma.masterOrder.findFirst({
          where: { order_number: orderId },
          include: orderInclude,
        });
      } catch {
        m = null;
      }
    }

    const singleOrderInclude = {
      customer: { select: { id: true, name: true, phone: true, email: true } },
      address: true,
      vendor: true,
      payment: true,
      coupon: true,
      delivery_partner: {
        select: {
          id: true,
          vehicle_type: true,
          vehicle_number: true,
          user: { select: { name: true, phone: true } },
        },
      },
      items: {
        include: {
          product: {
            select: {
              id: true,
              name: true,
              unit: true,
              images: {
                select: { url: true },
                take: 1,
                orderBy: { sort_order: "asc" },
              },
            },
          },
        },
      },
      events: { orderBy: { created_at: "desc" } },
      transactions: true,
    } as const;

    let subOrder: any = null;
    if (!m) {
      try {
        subOrder = await prisma.order.findUnique({
          where: { id: orderId },
          include: singleOrderInclude,
        });
      } catch {
        subOrder = null;
      }
      if (!subOrder) {
        try {
          subOrder = await prisma.order.findFirst({
            where: { order_number: orderId },
            include: singleOrderInclude,
          });
        } catch {
          subOrder = null;
        }
      }

      if (subOrder && subOrder.master_order_id) {
        try {
          m = await prisma.masterOrder.findUnique({
            where: { id: subOrder.master_order_id },
            include: orderInclude,
          });
        } catch {
          m = null;
        }
      }
    }

    if (!m && subOrder) {
      if (subOrder.user_id !== userId) {
        throw new ForbiddenError("You do not own this order.");
      }
      const allItems = (subOrder.items || []).map((item: any) => ({
        ...item,
        image_url: item.image_url || item.product?.images?.[0]?.url || null,
        vendor_id: subOrder.vendor?.id,
        vendor_name: subOrder.vendor?.business_name,
        vendor_slug: subOrder.vendor?.slug,
        vendor_phone: subOrder.vendor?.phone,
        status: subOrder.status === "CANCELLED" ? "rejected" : item.status,
      }));
      const vendor = subOrder.vendor;
      const vendors = vendor ? [vendor] : [];
      const invoiceNumber = subOrder.invoice_number || generateInvoiceNumber(subOrder.order_number);
      const itemsSubtotal = allItems
        .filter((i: any) => i.status !== "rejected")
        .reduce((sum: number, i: any) => sum + Number(i.unit_price) * Number(i.quantity), 0);

      const subOrderPickupPoint = (subOrder.vendor as any)?.delivery_configs?.pickup_point || null;
      const subOrderTracking = await prisma.deliveryTracking.findFirst({
        where: { order_id: subOrder.id },
      }).catch(() => null);
      const subOrderRider = (subOrderTracking?.history as any)?.in_house_rider || null;

      return {
        id: subOrder.id,
        order_number: subOrder.order_number,
        invoice_number: invoiceNumber,
        status: subOrder.status,
        total_amount: Number(subOrder.total),
        items_subtotal: itemsSubtotal,
        delivery_fee: Number(subOrder.delivery_fee || 0),
        tax: Number(subOrder.tax || 0),
        platform_fee: Number(subOrder.platform_fee || 0),
        additional_charges: subOrder.additional_charges || [],
        discount: Number(subOrder.discount || 0),
        coupon_code: (subOrder as any).coupon?.code || null,
        payment_method: subOrder.payment_method,
        payment_status: subOrder.payment_status,
        customer: subOrder.customer || {
          id: subOrder.user_id,
          name: subOrder.address?.label || "Customer",
          phone: subOrder.address?.phone || null,
          email: null,
        },
        delivery_note: subOrder.delivery_note,
        delivery_slot: subOrder.delivery_note,
        delivery_option: subOrder.delivery_note,
        created_at: subOrder.created_at,
        delivery_partner_id: subOrder.delivery_partner_id,
        items: allItems,
        vendors: vendors,
        sub_orders: [
          {
            id: subOrder.id,
            order_number: subOrder.order_number,
            invoice_number: invoiceNumber,
            status: subOrder.status,
            delivery_partner_id: subOrder.delivery_partner_id,
            total: Number(subOrder.total),
            items_subtotal: itemsSubtotal,
            delivery_fee: Number(subOrder.delivery_fee || 0),
            tax: Number(subOrder.tax || 0),
            discount: Number(subOrder.discount || 0),
            vendor: subOrder.vendor ? {
              ...subOrder.vendor,
              pickup_point: subOrderPickupPoint,
            } : null,
            otp_code: subOrder.otp_code,
            delivery_note: subOrder.delivery_note,
            eta_minutes: subOrder.eta_minutes ?? null,
            items: allItems,
          },
        ],
        address: subOrder.address,
        delivery_partner: subOrder.delivery_partner,
        total: Number(subOrder.total),
        vendor: vendor ? {
          ...vendor,
          pickup_point: subOrderPickupPoint,
        } : { business_name: "Store", phone: null },
        in_house_rider: subOrderRider,
        otp_code: subOrder.otp_code,
        eta_minutes: subOrder.eta_minutes ?? null,
      };
    }

    if (!m) {
      throw new NotFoundError("Order not found.");
    }
    if (m.user_id !== userId) {
      throw new ForbiddenError("You do not own this order.");
    }

    const allItems = m.orders.flatMap((o: any) =>
      o.items.map((item: any) => ({
        ...item,
        image_url: item.image_url || item.product?.images?.[0]?.url || null,
        vendor_id: o.vendor?.id,
        vendor_name: o.vendor?.business_name,
        vendor_slug: o.vendor?.slug,
        vendor_phone: o.vendor?.phone,
        status: o.status === "CANCELLED" ? "rejected" : item.status,
      }))
    );
    const vendors = m.orders.map((o: any) => o.vendor);
    const firstOrder = m.orders[0];
    const payment = m.payment || firstOrder?.payment || firstOrder?.transactions?.find((t: any) => t.status === "COMPLETED");
    const activeOtp = m.orders.find((o: any) => Boolean(o.otp_code))?.otp_code || firstOrder?.otp_code;
    const activeEtaMinutes = m.orders.find((o: any) => o.eta_minutes != null)?.eta_minutes || firstOrder?.eta_minutes || null;
    const invoiceNumber = firstOrder?.invoice_number || generateInvoiceNumber(m.order_number);
    const masterDiscount = m.orders.reduce((sum: number, o: any) => sum + Number(o.discount || 0), 0);
    const activeCouponCode = (firstOrder as any)?.coupon?.code || (firstOrder as any)?.coupon_id || (m as any).coupon_code || null;

    const subOrders = m.orders.map((o: any) => ({
      id: o.id,
      order_number: o.order_number,
      invoice_number: o.invoice_number || generateInvoiceNumber(o.order_number),
      status: o.status,
      delivery_partner_id: o.delivery_partner_id,
      total: Number(o.total),
      items_subtotal: Number(o.items_subtotal || 0),
      delivery_fee: Number(o.delivery_fee || 0),
      tax: Number(o.tax || 0),
      discount: Number(o.discount || 0),
      vendor: o.vendor,
      otp_code: o.otp_code,
      delivery_note: o.delivery_note,
      eta_minutes: o.eta_minutes ?? null,
      items: o.items.map((i: any) => ({
        ...i,
        image_url: i.image_url || i.product?.images?.[0]?.url || null,
        status: o.status === "CANCELLED" ? "rejected" : i.status,
      })),
    }));

    const activeDeliveryNote = firstOrder?.delivery_note || m.orders.find((o: any) => Boolean(o.delivery_note))?.delivery_note || null;
    const itemsSubtotal = allItems
      .filter((i: any) => i.status !== "rejected")
      .reduce((sum: number, i: any) => sum + Number(i.unit_price) * Number(i.quantity), 0);

    const masterTracking = prisma.deliveryTracking
      ? await prisma.deliveryTracking
          .findFirst({
            where: {
              OR: [
                { order_id: m.id },
                ...m.orders.map((o: any) => ({ order_id: o.id })),
              ],
            },
          })
          .catch(() => null)
      : null;
    const masterRider = (masterTracking?.history as any)?.in_house_rider || null;
    const singleVendorPickupPoint = (vendors[0] as any)?.delivery_configs?.pickup_point || null;

    return {
      id: m.id,
      order_number: m.order_number,
      invoice_number: invoiceNumber,
      status: m.status,
      total_amount: Number(m.total_amount),
      items_subtotal: itemsSubtotal,
      delivery_fee: Number(m.delivery_fee),
      tax: Number(m.tax),
      platform_fee: Number(m.platform_fee || 0),
      additional_charges: m.additional_charges || [],
      discount: masterDiscount,
      coupon_code: activeCouponCode,
      payment_method: m.payment_method,
      payment_status: m.payment_status,
      customer: m.customer || {
        id: m.user_id,
        name: m.address?.label || "Customer",
        phone: m.address?.phone || null,
        email: null,
      },
      delivery_note: activeDeliveryNote,
      delivery_slot: activeDeliveryNote,
      delivery_option: activeDeliveryNote,
      created_at: m.created_at,
      delivery_partner_id: m.delivery_partner_id,
      items: allItems,
      vendors: vendors,
      sub_orders: subOrders,
      address: m.address,
      delivery_partner: m.delivery_partner,
      total: Number(m.total_amount),
      vendor: vendors.length === 1 && vendors[0] ? {
        ...vendors[0],
        pickup_point: singleVendorPickupPoint,
      } : { business_name: `${vendors.length} Stores`, phone: null },
      in_house_rider: masterRider,
      otp_code: activeOtp,
      eta_minutes: activeEtaMinutes,
      payment: payment ? {
        id: (payment as any).id,
        method: (payment as any).method || "ONLINE",
        amount: Number((payment as any).amount),
        status: (payment as any).status,
        razorpay_order_id: (payment as any).razorpay_order_id || null,
        razorpay_payment_id: (payment as any).razorpay_payment_id || (payment as any).payment_id || null,
        refund_amount: (payment as any).refund_amount ? Number((payment as any).refund_amount) : null,
        refund_status: (payment as any).refund_status || null,
      } : null,
      events: firstOrder?.events || [],
      orders: m.orders,
    };
  },

  async getOrderForVendor(userId: string, orderId: string): Promise<orderRepo.OrderDetail> {
    const vendor = await vendorService.getMyVendor(userId);
    const order = await orderRepo.findById(orderId);
    if (!order) {
      throw new NotFoundError("Order not found.");
    }
    if (order.vendor_id !== vendor.id) {
      throw new ForbiddenError("You do not own this order.");
    }
    const { otp_code: _otp_code, otp_expires_at: _otp_expires_at, otp_attempts: _otp_attempts, ...sanitized } = order as any;
    return sanitized as orderRepo.OrderDetail;
  },

  async cancelOrder(userId: string, orderId: string, input: { reason?: string }, req: Request): Promise<any> {
    let m = await prisma.masterOrder.findUnique({
      where: { id: orderId },
      include: { orders: true }
    });

    if (!m) {
      const child = await prisma.order.findUnique({
        where: { id: orderId },
        select: { master_order_id: true },
      });
      if (child?.master_order_id) {
        m = await prisma.masterOrder.findUnique({
          where: { id: child.master_order_id },
          include: { orders: true },
        });
      }
    }

    if (m) {
      if (m.user_id !== userId) throw new ForbiddenError("You do not own this order.");
      if (m.status === "CANCELLED") return m;

      // Cannot cancel once a delivery partner has been assigned
      if (m.delivery_partner_id) {
        throw new ApiError(
          HttpStatus.BAD_REQUEST,
          "Order cannot be cancelled after a delivery partner has been assigned.",
          { code: "ORDER_ALREADY_ACCEPTED" }
        );
      }

      // Cannot cancel if master order status has moved past PENDING
      if (m.status !== "PENDING") {
        throw new ApiError(
          HttpStatus.BAD_REQUEST,
          `Order cannot be cancelled after it has been accepted (current status: ${m.status}).`,
          { code: "ORDER_ALREADY_ACCEPTED" }
        );
      }

      // Cannot cancel if any vendor has already accepted/confirmed the order
      const acceptedSub = m.orders.find(
        (o) => o.status !== "PENDING" && o.status !== "CANCELLED"
      );
      if (acceptedSub) {
        throw new ApiError(
          HttpStatus.BAD_REQUEST,
          `Order cannot be cancelled because it has already been accepted by store (${acceptedSub.status.toLowerCase()}).`,
          { code: "ORDER_ALREADY_ACCEPTED" }
        );
      }
      
      for (const order of m.orders) {
        if (order.status === "CANCELLED") continue;
        await cancelOrderLifecycle({
          order: order as any,
          reason: input.reason || "Order cancelled by customer.",
          actorType: "customer",
          actorId: userId,
          req,
        });
        realtime.publishOrderStatus(order.id, "CANCELLED");
      }
      
      await prisma.$transaction(async (tx) => {
        await tx.masterOrder.update({ where: { id: m.id }, data: { status: "CANCELLED" } });
      });

      realtime.publishOrderStatus(m.id, "CANCELLED");
      trackingService.onOrderDeliveredOrCancelled(m.id, "CANCELLED").catch(() => {});

      await notificationService.orderStatus(
        userId,
        m.order_number,
        "Order cancelled",
        `Your order #${m.order_number} has been cancelled.`,
        { order_id: m.id }
      );

      await auditService.record(
        { userId, action: AUDIT_ACTIONS.ORDER_CANCELLED, entityType: "master_order", entityId: m.id, newValues: { reason: input.reason ?? null } },
        req
      );

      return m;
    }

    const order = await orderRepo.findById(orderId);
    if (!order) {
      throw new NotFoundError("Order not found.");
    }
    if (order.user_id !== userId) {
      throw new ForbiddenError("You do not own this order.");
    }
    if (order.status === "CANCELLED") {
      return order as unknown as orderRepo.OrderRow;
    }
    if (order.delivery_partner_id) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        "Order cannot be cancelled after a delivery partner has been assigned.",
        { code: "ORDER_ALREADY_ACCEPTED" }
      );
    }
    if (!CUSTOMER_CANCELABLE.has(order.status)) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        `Order cannot be cancelled after it has been accepted (current status: ${order.status}).`,
        { code: "ORDER_ALREADY_ACCEPTED" }
      );
    }

    // Refund-first lifecycle: a failed refund leaves the order in its prior
    // state (payment still PAID, inventory still reserved) so cancellation can
    // be retried. The CANCELLED claim + inventory release are atomic.
    const updated = await cancelOrderLifecycle({
      order,
      reason: input.reason ?? null,
      actorType: "customer",
      actorId: userId,
      req,
    });

    await notificationService.orderStatus(userId, order.order_number, "Order cancelled", `Your order ${order.order_number} has been cancelled.`, {
      order_id: order.id,
    });

    await auditService.record(
      { userId, action: AUDIT_ACTIONS.ORDER_CANCELLED, entityType: "order", entityId: order.id, newValues: { reason: input.reason ?? null } },
      req
    );

    return updated;
  },

  async transitionStatus(userId: string, orderId: string, input: { status: string; note?: string; otp_code?: string }, req: Request): Promise<orderRepo.OrderRow> {
    const vendor = await vendorService.getMyVendor(userId);
    const order = await orderRepo.findById(orderId);
    if (!order) {
      throw new NotFoundError("Order not found.");
    }
    if (order.vendor_id !== vendor.id) {
      throw new ForbiddenError("You do not own this order.");
    }

    // Restrict vendor from completing delivery for multi-store routes or if a delivery partner is assigned
    if (["OUT_FOR_DELIVERY", "DELIVERED"].includes(input.status)) {
      if (order.master_order?._count?.orders && order.master_order._count.orders > 1) {
        throw new ForbiddenError("Delivery partner handles final delivery for multi-store routes.");
      }
      if (order.delivery_partner_id || (order as any).master_order?.delivery_partner_id) {
        throw new ForbiddenError("A delivery partner is assigned to deliver this order.");
      }
    }

    // Reject arbitrary/backwards transitions before any side effects run.
    assertOrderTransition(order.status, input.status);

    if (input.status === "CANCELLED") {
      const updated = await cancelOrderLifecycle({
        order,
        reason: input.note ?? null,
        actorType: "vendor",
        actorId: userId,
        req,
      });
      await notificationService.orderStatus(order.user_id, order.order_number, "Order update", `Your order ${order.order_number} is now cancelled.`, {
        order_id: order.id,
      });
      await auditService.record(
        { userId, action: AUDIT_ACTIONS.ORDER_STATUS_CHANGED, entityType: "order", entityId: order.id, oldValues: { status: order.status }, newValues: { status: "CANCELLED" } },
        req
      );
      return updated;
    }

    const timestamps: Record<string, Date> = {};
    switch (input.status) {
      case "CONFIRMED":
        timestamps.accepted_at = new Date();
        break;
      case "PREPARING":
        timestamps.prepared_at = new Date();
        break;
      case "PACKED":
        timestamps.packed_at = new Date();
        break;
      case "READY_FOR_PICKUP":
        break;
      case "OUT_FOR_DELIVERY":
        timestamps.started_at = new Date();
        break;
      case "DELIVERED":
        timestamps.delivered_at = new Date();
        break;
      default:
        throw new ApiError(HttpStatus.BAD_REQUEST, `Unsupported status transition: ${input.status}.`, {
          code: "INVALID_STATUS",
        });
    }

    let updated: orderRepo.OrderRow;
    if (input.status === "DELIVERED") {
      const otp = (input.otp_code ?? "").trim();
      if (!otp || !/^\d{6}$/.test(otp)) {
        throw new ApiError(HttpStatus.BAD_REQUEST, "Delivery OTP must be exactly 6 digits.", { code: "INVALID_OTP" });
      }

      await verifyDeliveryOtp(order, otp, VENDOR_DELIVERY_STATES);

      updated = await completeDelivery({
        orderId: order.id,
        otp,
        skipOtp: false,
        allowedStates: VENDOR_DELIVERY_STATES,
        note: input.note ?? "Order delivered by vendor.",
        actorType: "vendor",
        actorId: userId,
      });

      if (order.master_order_id) {
        const remainingActive = await prisma.order.count({
          where: {
            master_order_id: order.master_order_id,
            status: { notIn: ["DELIVERED", "CANCELLED", "FAILED"] },
          },
        }).catch(() => 0);
        if (remainingActive === 0) {
          await prisma.masterOrder.update({
            where: { id: order.master_order_id },
            data: { status: "DELIVERED", payment_status: "PAID" },
          }).catch(() => {});
          await prisma.payment.updateMany({
            where: { master_order_id: order.master_order_id, status: "PENDING" },
            data: { status: "PAID" },
          }).catch(() => {});
        }
      }
    } else {
      updated = await orderRepo.updateOrderStatus(order.id, {
        status: input.status,
        note: input.note ?? `Status changed to ${input.status}.`,
        actorType: "vendor",
        actorId: userId,
        timestamps,
      });
    }

    if (
      (input.status === "OUT_FOR_DELIVERY" || input.status === "DELIVERED") &&
      !isNonDeliveryOrder([order.delivery_note])
    ) {
      trackingCreditService.deductCreditForOrder(order.master_order_id || order.id).catch(() => {});
    }

    // Descriptive notifications for each status transition
    const vendorStatusMessages: Record<string, { title: string; body: string }> = {
      CONFIRMED: {
        title: "Order confirmed ✅",
        body: `Your order #${order.order_number} has been confirmed by the vendor!`,
      },
      PREPARING: {
        title: "Order being prepared 🍳",
        body: `The vendor is now preparing your order #${order.order_number}.`,
      },
      PACKED: {
        title: "Order packed 📦",
        body: `Your order #${order.order_number} has been packed and is ready!`,
      },
      READY_FOR_PICKUP: {
        title: "Ready for pickup 🏪",
        body: `Your order #${order.order_number} is ready for pickup!`,
      },
      OUT_FOR_DELIVERY: {
        title: "Out for delivery 🛵",
        body: `Your order #${order.order_number} is on its way!`,
      },
      DELIVERED: {
        title: "Order delivered 🎉",
        body: `Your order #${order.order_number} has been delivered. Enjoy!`,
      },
    };

    const statusMsg = vendorStatusMessages[input.status] ?? {
      title: "Order update",
      body: `Your order #${order.order_number} is now ${input.status.replace(/_/g, " ").toLowerCase()}.`,
    };

    await notificationService.orderStatus(order.user_id, order.order_number, statusMsg.title, statusMsg.body, {
      order_id: order.id,
    });

    // Push real-time update to customer's tracking page
    realtime.publishOrderStatus(order.id, input.status);
    // Also push to master order if applicable
    if (order.master_order_id) {
      realtime.publishOrderStatus(order.master_order_id, input.status);
    }

    await auditService.record(
      { userId, action: AUDIT_ACTIONS.ORDER_STATUS_CHANGED, entityType: "order", entityId: order.id, oldValues: { status: order.status }, newValues: { status: input.status } },
      req
    );

    return updated;
  },

  async getTimeline(orderId: string): Promise<any[]> {
    const m = await prisma.masterOrder.findUnique({
      where: { id: orderId },
      include: {
        orders: { include: { events: true } }
      }
    });

    if (m) {
      const events = m.orders.flatMap((o: any) => o.events);
      events.sort((a: any, b: any) => b.created_at.getTime() - a.created_at.getTime());
      return events;
    }

    const order = await orderRepo.findById(orderId);
    if (!order) {
      throw new NotFoundError("Order not found.");
    }
    return order.events;
  },

  async getInvoice(orderId: string): Promise<any> {
    // 1. Try master order first
    let m = await prisma.masterOrder.findUnique({
      where: { id: orderId },
      include: {
        customer: { select: { id: true, name: true, phone: true, email: true } },
        address: true,
        delivery_partner: {
          select: {
            id: true,
            vehicle_type: true,
            vehicle_number: true,
            user: { select: { name: true, phone: true } },
          },
        },
        payment: true,
        orders: {
          include: {
            vendor: true,
            payment: true,
            coupon: true,
            items: {
              include: {
                product: { select: { id: true, name: true, unit: true, images: { select: { url: true }, take: 1 } } },
              },
            },
          },
        },
      },
    });

    // 2. If not found as master order, try finding by suborder ID
    if (!m) {
      const subOrder = await prisma.order.findUnique({
        where: { id: orderId },
        select: { master_order_id: true },
      });
      if (subOrder?.master_order_id) {
        m = await prisma.masterOrder.findUnique({
          where: { id: subOrder.master_order_id },
          include: {
            customer: { select: { id: true, name: true, phone: true, email: true } },
            address: true,
            delivery_partner: {
              select: {
                id: true,
                vehicle_type: true,
                vehicle_number: true,
                user: { select: { name: true, phone: true } },
              },
            },
            payment: true,
            orders: {
              include: {
                vendor: true,
                payment: true,
                coupon: true,
                items: {
                  include: {
                    product: { select: { id: true, name: true, unit: true, images: { select: { url: true }, take: 1 } } },
                  },
                },
              },
            },
          },
        });
      }
    }

    // 3. If still not found, try standalone order from orderRepo
    if (!m) {
      const standalone = await orderRepo.findById(orderId);
      if (!standalone) {
        throw new NotFoundError("Order not found.");
      }
      return {
        ...standalone,
        invoice_number: standalone.invoice_number || generateInvoiceNumber(standalone.order_number),
      };
    }

    const firstOrder = m.orders[0];
    const invoiceNumber = firstOrder?.invoice_number || generateInvoiceNumber(m.order_number);
    const masterDiscount = m.orders.reduce((sum, o) => sum + Number(o.discount || 0), 0);
    const allItems = m.orders.flatMap((o) =>
      o.items.map((item) => ({
        ...item,
        unit_price: Number(item.unit_price),
        total_price: Number(item.total_price),
        image_url: item.image_url || item.product?.images?.[0]?.url || null,
        vendor: o.vendor,
      }))
    );
    const itemsSubtotal = allItems
      .filter((i) => i.status !== "rejected")
      .reduce((sum, i) => sum + Number(i.unit_price) * Number(i.quantity), 0);

    return {
      id: m.id,
      order_number: m.order_number,
      invoice_number: invoiceNumber,
      invoice_date: m.created_at,
      status: m.status,
      total: Number(m.total_amount),
      total_amount: Number(m.total_amount),
      items_subtotal: itemsSubtotal,
      delivery_fee: Number(m.delivery_fee),
      tax: Number(m.tax),
      platform_fee: Number(m.platform_fee || 0),
      additional_charges: m.additional_charges || [],
      discount: masterDiscount,
      coupon_code: (firstOrder as any)?.coupon?.code || null,
      payment_method: m.payment_method,
      payment_status: m.payment_status,
      customer: m.customer,
      address: m.address,
      delivery_partner: m.delivery_partner,
      payment: m.payment || firstOrder?.payment || null,
      vendor: m.orders.length === 1 ? m.orders[0]?.vendor : null,
      vendors: m.orders.map((o) => o.vendor).filter(Boolean),
      items: allItems,
      sub_orders: m.orders.map((o) => ({
        id: o.id,
        order_number: o.order_number,
        invoice_number: o.invoice_number || generateInvoiceNumber(o.order_number),
        total: Number(o.total),
        items_subtotal: Number(o.items_subtotal),
        delivery_fee: Number(o.delivery_fee),
        tax: Number(o.tax),
        discount: Number(o.discount),
        vendor: o.vendor,
        status: o.status,
        items: o.items,
      })),
      created_at: m.created_at,
    };
  },

  async requestRefund(userId: string, orderId: string, reason: string, req: Request): Promise<any> {
    const m = await prisma.masterOrder.findUnique({
      where: { id: orderId },
      include: { orders: true }
    });

    if (m) {
      if (m.user_id !== userId) throw new ForbiddenError("You are not authorized to request a refund for this order.");
      
      const updatedOrders = [];
      for (const o of m.orders) {
        if (o.status !== "DELIVERED") continue;
        const fullOrder = await orderRepo.findById(o.id);
        if (fullOrder) {
            const updated = await refundOrderLifecycle({
              order: fullOrder,
              reason,
              actorType: "customer",
              actorId: userId,
              req,
            });
            updatedOrders.push(updated);
        }
      }
      return m;
    }

    const order = await orderRepo.findById(orderId);
    if (!order) {
      throw new NotFoundError("Order not found.");
    }
    if (order.user_id !== userId) {
      throw new ForbiddenError("You are not authorized to request a refund for this order.");
    }
    if (order.status !== "DELIVERED") {
      throw new ApiError(HttpStatus.BAD_REQUEST, "Refunds can only be requested for delivered orders.", { code: "INVALID_STATUS" });
    }

    // Refund-first lifecycle: the order is only claimed REFUNDED after the money
    // has moved, so a failed refund leaves the delivered order recoverable.
    const updated = await refundOrderLifecycle({
      order,
      reason,
      actorType: "customer",
      actorId: userId,
      req,
    });

    await auditService.record(
      { userId, action: AUDIT_ACTIONS.ORDER_STATUS_CHANGED, entityType: "order", entityId: order.id, oldValues: { status: order.status }, newValues: { status: "REFUNDED", reason } },
      req
    );

    await notificationService.orderStatus(order.user_id, order.order_number, "Refund Requested", `Your refund request for order ${order.order_number} is being processed.`, {
      order_id: order.id,
    });

    return updated;
  },

  async rejectOrderItem(userId: string, orderId: string, itemId: string, req: Request) {
    const vendor = await vendorService.getMyVendor(userId);
    const order = await orderRepo.findById(orderId);
    if (!order) throw new NotFoundError("Order not found");
    if (order.vendor_id !== vendor.id) throw new ForbiddenError("Not your order");

    if (!CUSTOMER_CANCELABLE.has(order.status)) {
      throw new ApiError(HttpStatus.BAD_REQUEST, `Cannot modify order in status ${order.status}`);
    }

    const item = order.items?.find((i: any) => i.id === itemId);
    if (!item) throw new NotFoundError("Item not found in order");
    if (item.status === "rejected") throw new ApiError(HttpStatus.BAD_REQUEST, "Item is already rejected");

    // Atomic claim: only the first rejector flips the item to rejected, so a
    // replayed/concurrent call can never release the reservation twice.
    const claimed = await prisma.orderItem.updateMany({
      where: { id: itemId, status: "active" },
      data: { status: "rejected" },
    });
    if (claimed.count === 0) throw new ApiError(HttpStatus.BAD_REQUEST, "Item is already rejected");

    // Release the rejected item's reservation (made at checkout) so its stock
    // becomes available again.
    await inventoryRepo.releaseReserved(item.product_id, item.quantity);

    const toNum = (val: any) => (typeof val === "number" ? val : typeof val?.toNumber === "function" ? val.toNumber() : Number(val || 0));

    // Recompute the bill from the remaining accepted items. Discount and tax are
    // applied proportionally to the item subtotal at checkout, so the same ratio
    // carries over when an item is removed. The delivery fee is held constant.
    const oldSubtotal = toNum(order.items_subtotal);
    const oldDiscount = toNum(order.discount);
    const oldTax = toNum(order.tax);
    const oldTotal = toNum(order.total);
    const deliveryFee = toNum(order.delivery_fee);

    const rejectedPrice = toNum(item.total_price);
    const newSubtotal = Math.max(0, Math.round((oldSubtotal - rejectedPrice) * 100) / 100);
    const subtotalRatio = oldSubtotal > 0 ? newSubtotal / oldSubtotal : 0;
    const newDiscount = Math.round(oldDiscount * subtotalRatio * 100) / 100;
    const newTax = Math.round(oldTax * subtotalRatio * 100) / 100;
    const newTotal = Math.max(0, Math.round((newSubtotal + deliveryFee - newDiscount + newTax) * 100) / 100);

    // If every item was rejected the order has nothing left to fulfil — cancel it.
    if (newSubtotal <= 0) {
      let finalPaymentStatus: string | undefined;
      if (order.payment_status === "PAID" || order.payment_status === "PARTIALLY_REFUNDED") {
        const refundResult = (await paymentService.refund(
          userId,
          order.id,
          { 
            amount: Number(oldTotal),
            reason: `All items rejected by vendor: ${item.product_name}` 
          },
          req
        )) as { payment?: { status?: string } };
        finalPaymentStatus = refundResult?.payment?.status;
      }

      await orderRepo.updateOrder(order.id, {
        status: "CANCELLED",
        items_subtotal: 0,
        discount: 0,
        tax: 0,
        total: 0,
        cancelled_at: new Date(),
        cancel_reason: "All items were rejected by the vendor",
        ...(finalPaymentStatus ? { payment_status: finalPaymentStatus as never } : {}),
      });

      if (order.master_order_id && oldTotal > 0) {
        await prisma.masterOrder.update({
          where: { id: order.master_order_id },
          data: {
            total_amount: { decrement: oldTotal },
          }
        });
      }

      await prisma.orderEvent.create({
        data: {
          order: { connect: { id: order.id } },
          status: "CANCELLED" as never,
          note: "Order cancelled - all items were rejected by the vendor.",
          actor_type: "vendor",
          actor_id: userId,
        },
      });

      await notificationService.orderStatus(
        order.user_id,
        order.order_number,
        "Order Cancelled - Items Unavailable",
        `The vendor could not fulfil any items from your order.${finalPaymentStatus === "REFUNDED" ? " Your full payment has been refunded." : ""}`,
        { order_id: order.id, updated_total: 0, status: "CANCELLED" }
      );

      realtime.publishOrderStatus(order.id, "CANCELLED");

      await auditService.record(
        { userId, action: AUDIT_ACTIONS.ORDER_STATUS_CHANGED, entityType: "order", entityId: order.id, oldValues: { status: order.status }, newValues: { status: "CANCELLED", reason: "All items rejected" } },
        req
      );

      return { success: true, item_id: itemId, order_status: "CANCELLED", updated_total: 0 };
    }

    // Refund the difference between the old and the new bill, scaled to the share
    // the customer actually prepaid. Because both `remaining` and `oldTotal` fall
    // by the same delta on earlier rejections, the ratio stays correct across
    // multiple rejections and never exceeds the gateway's remaining balance.
    let refundAmount = 0;
    let refundedStatus: string | undefined;
    const payment = await prisma.payment.findFirst({
      where: {
        OR: [
          { order_id: order.id },
          ...(order.master_order_id ? [{ master_order_id: order.master_order_id }] : [])
        ]
      }
    });
    const paidAmount = payment ? Number(payment.amount) : 0;
    const refundedSoFar = payment ? Number(payment.refund_amount ?? 0) : 0;
    const remaining = Math.max(0, paidAmount - refundedSoFar);
    const delta = Math.max(0, oldTotal - newTotal);
    if ((order.payment_status === "PAID" || order.payment_status === "PARTIALLY_REFUNDED") && delta > 0 && oldTotal > 0 && remaining > 0) {
      refundAmount = Math.min(Math.round((delta * (remaining / oldTotal)) * 100) / 100, remaining);
      const refundResult = (await paymentService.refund(
        userId,
        order.id,
        { reason: `Item rejected by vendor: ${item.product_name}`, amount: refundAmount },
        req
      )) as { payment?: { status?: string } };
      refundedStatus = refundResult?.payment?.status;
    }

    await orderRepo.updateOrder(order.id, {
      items_subtotal: newSubtotal,
      discount: newDiscount,
      tax: newTax,
      total: newTotal,
      ...(refundedStatus ? { payment_status: refundedStatus as never } : {}),
    });

    if (order.master_order_id && delta > 0) {
      await prisma.masterOrder.update({
        where: { id: order.master_order_id },
        data: {
          total_amount: { decrement: delta },
        }
      });
    }

    await prisma.orderEvent.create({
      data: {
        order: { connect: { id: order.id } },
        status: order.status as never,
        note: `Item rejected by vendor: ${item.product_name}. Order total updated to Rs ${newTotal}.`,
        actor_type: "vendor",
        actor_id: userId,
      },
    });

    await notificationService.orderStatus(
      order.user_id,
      order.order_number,
      "Order Updated - Item Rejected",
      `The vendor could not fulfil ${item.product_name} (Qty ${item.quantity}). Your updated order total is Rs ${newTotal}.${refundAmount > 0 ? ` A refund of Rs ${refundAmount} has been initiated.` : ""}`,
      { order_id: order.id, rejected_item: item.product_name, updated_total: newTotal, refund_amount: refundAmount }
    );

    realtime.publishOrderStatus(order.id, order.status);

    await auditService.record(
      { userId, action: AUDIT_ACTIONS.ORDER_STATUS_CHANGED, entityType: "order", entityId: order.id, oldValues: { total: oldTotal }, newValues: { rejected_item: item.product_name, updated_total: newTotal, refund_amount: refundAmount } },
      req
    );

    return {
      success: true,
      item_id: itemId,
      updated_total: newTotal,
      refund_amount: refundAmount,
    };
  },

  async updateDeliveryInstructions(userId: string, orderId: string, instructions: string[]) {
    const formattedNote = instructions.join(" • ");
    let masterOrder = await prisma.masterOrder.findUnique({
      where: { id: orderId },
      include: { orders: true },
    });
    if (!masterOrder) {
      const child = await prisma.order.findUnique({
        where: { id: orderId },
        include: { master_order: { include: { orders: true } } },
      });
      if (child?.master_order) {
        masterOrder = child.master_order;
      } else if (child) {
        if (child.user_id !== userId) {
          throw new ForbiddenError("You can only update instructions for your own order.");
        }
        await prisma.order.update({
          where: { id: child.id },
          data: { delivery_note: formattedNote },
        });
        return {
          success: true,
          delivery_note: formattedNote,
          instructions,
        };
      }
    }
    if (!masterOrder) {
      throw new NotFoundError("Order not found.");
    }
    if (masterOrder.user_id !== userId) {
      throw new ForbiddenError("You can only update instructions for your own order.");
    }

    for (const sub of masterOrder.orders) {
      await prisma.order.update({
        where: { id: sub.id },
        data: { delivery_note: formattedNote },
      });
    }

    if (masterOrder.delivery_partner_id) {
      realtime.publishOrderStatus(masterOrder.id, masterOrder.status);
    }

    return {
      success: true,
      delivery_note: formattedNote,
      instructions,
    };
  },

  async assignShopRider(
    vendorUserId: string,
    orderId: string,
    input: {
      rider_name: string;
      rider_phone: string;
      vehicle_number?: string | null;
      estimated_minutes?: number | null;
      notes?: string | null;
    }
  ) {
    const vendor = await prisma.vendorProfile.findFirst({
      where: { user_id: vendorUserId },
    });
    if (!vendor) {
      throw new ForbiddenError("Vendor profile not found.");
    }

    let order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { address: true, master_order: true },
    });
    if (!order) {
      order = await prisma.order.findFirst({
        where: { order_number: orderId },
        include: { address: true, master_order: true },
      });
    }
    if (!order) {
      throw new NotFoundError("Order not found.");
    }
    if (order.vendor_id !== vendor.id) {
      throw new ForbiddenError("You do not own this order.");
    }
    if (order.status === "CANCELLED" || order.status === "DELIVERED") {
      throw new ApiError(HttpStatus.BAD_REQUEST, `Cannot assign rider to ${order.status} order.`);
    }

    const etaMin = input.estimated_minutes || 20;

    // 1. Update order status to OUT_FOR_DELIVERY
    await prisma.order.update({
      where: { id: order.id },
      data: {
        status: "OUT_FOR_DELIVERY",
        started_at: new Date(),
        eta_minutes: etaMin,
        delivery_note: input.notes
          ? `${order.delivery_note ? order.delivery_note + " • " : ""}${input.notes}`
          : order.delivery_note,
      },
    });

    if (order.master_order_id) {
      const remainingUnprepared = await prisma.order
        .count({
          where: {
            master_order_id: order.master_order_id,
            id: { not: order.id },
            status: { in: ["PENDING", "CONFIRMED", "PREPARING", "PACKED"] },
          },
        })
        .catch(() => 0);

      if (remainingUnprepared === 0) {
        await prisma.masterOrder
          .update({
            where: { id: order.master_order_id },
            data: { status: "OUT_FOR_DELIVERY" },
          })
          .catch(() => {});
      }
    }

    // 2. Create or update DeliveryTracking record
    const pickupLat = vendor.latitude || 21.9588;
    const pickupLng = vendor.longitude || 82.9588;
    const dropoffLat = order.address?.latitude || pickupLat;
    const dropoffLng = order.address?.longitude || pickupLng;

    const inHouseRiderData = {
      name: input.rider_name,
      phone: input.rider_phone,
      vehicle_number: input.vehicle_number || "Shop Delivery",
      assigned_at: new Date().toISOString(),
      vendor_name: vendor.business_name,
      vendor_phone: vendor.phone,
    };

    await prisma.deliveryTracking.upsert({
      where: { order_id: order.id },
      update: {
        status: "OUT_FOR_DELIVERY",
        driver_lat: pickupLat,
        driver_lng: pickupLng,
        pickup_lat: pickupLat,
        pickup_lng: pickupLng,
        dropoff_lat: dropoffLat,
        dropoff_lng: dropoffLng,
        eta_minutes: etaMin,
        history: {
          rider_type: "in_house",
          in_house_rider: inHouseRiderData,
        },
      },
      create: {
        order_id: order.id,
        status: "OUT_FOR_DELIVERY",
        driver_lat: pickupLat,
        driver_lng: pickupLng,
        pickup_lat: pickupLat,
        pickup_lng: pickupLng,
        dropoff_lat: dropoffLat,
        dropoff_lng: dropoffLng,
        eta_minutes: etaMin,
        history: {
          rider_type: "in_house",
          in_house_rider: inHouseRiderData,
        },
      },
    });

    // 3. Save rider to vendor's in_house_riders list in delivery_configs if not present
    try {
      const currentConfigs: any = vendor.delivery_configs || {};
      const savedRiders: any[] = Array.isArray(currentConfigs.in_house_riders)
        ? currentConfigs.in_house_riders
        : [];
      const exists = savedRiders.some((r: any) => r.phone === input.rider_phone);
      if (!exists) {
        const newRider = {
          id: `rider_${Date.now()}`,
          name: input.rider_name,
          phone: input.rider_phone,
          vehicle_number: input.vehicle_number || "",
          created_at: new Date().toISOString(),
        };
        await prisma.vendorProfile.update({
          where: { id: vendor.id },
          data: {
            delivery_configs: {
              ...currentConfigs,
              in_house_riders: [...savedRiders, newRider],
            },
          },
        });
      }
    } catch {
      // Non-critical
    }

    // 4. Record order event
    await prisma.orderEvent
      .create({
        data: {
          order_id: order.id,
          status: "OUT_FOR_DELIVERY",
          note: `Assigned to shop rider: ${input.rider_name} (${input.rider_phone})`,
        },
      })
      .catch(() => {});

    // 5. Warm road route & deduct tracking credit (idempotent)
    trackingCreditService.deductCreditForOrder(order.master_order_id || order.id).catch(() => {});
    try {
      await trackingService.getOrCalculateRoadRoute(
        order.master_order_id || order.id,
        { lat: pickupLat, lng: pickupLng },
        true
      );
    } catch {}

    // 6. Realtime publish
    try {
      realtime.publishOrderStatus(order.master_order_id || order.id, "OUT_FOR_DELIVERY");
    } catch {}

    return {
      success: true,
      order_id: order.id,
      status: "OUT_FOR_DELIVERY",
      rider: inHouseRiderData,
      rider_task_url: `/rider/${order.id}`,
    };
  },

  async getVendorRiders(vendorUserId: string) {
    const vendor = await prisma.vendorProfile.findFirst({
      where: { user_id: vendorUserId },
      select: { id: true, delivery_configs: true },
    });
    if (!vendor) throw new ForbiddenError("Vendor profile not found.");
    const configs: any = vendor.delivery_configs || {};
    const riders: any[] = Array.isArray(configs.in_house_riders) ? configs.in_house_riders : [];
    const pickupPoint: any = configs.pickup_point || null;
    return { riders, pickup_point: pickupPoint };
  },

  async addVendorRider(
    vendorUserId: string,
    input: { name: string; phone: string; vehicle_number?: string | null }
  ) {
    const vendor = await prisma.vendorProfile.findFirst({
      where: { user_id: vendorUserId },
    });
    if (!vendor) throw new ForbiddenError("Vendor profile not found.");
    const configs: any = vendor.delivery_configs || {};
    const savedRiders: any[] = Array.isArray(configs.in_house_riders) ? [...configs.in_house_riders] : [];
    const existingIndex = savedRiders.findIndex((r: any) => r.phone === input.phone);
    const newRider = {
      id: existingIndex >= 0 ? savedRiders[existingIndex].id : `rider_${Date.now()}`,
      name: input.name,
      phone: input.phone,
      vehicle_number: input.vehicle_number || "",
      updated_at: new Date().toISOString(),
    };
    if (existingIndex >= 0) {
      savedRiders[existingIndex] = newRider;
    } else {
      savedRiders.push(newRider);
    }

    await prisma.vendorProfile.update({
      where: { id: vendor.id },
      data: {
        delivery_configs: {
          ...configs,
          in_house_riders: savedRiders,
        },
      },
    });

    return { success: true, rider: newRider, riders: savedRiders };
  },

  async deleteVendorRider(vendorUserId: string, riderId: string) {
    const vendor = await prisma.vendorProfile.findFirst({
      where: { user_id: vendorUserId },
    });
    if (!vendor) throw new ForbiddenError("Vendor profile not found.");
    const configs: any = vendor.delivery_configs || {};
    const savedRiders: any[] = Array.isArray(configs.in_house_riders) ? configs.in_house_riders : [];
    const filtered = savedRiders.filter((r: any) => r.id !== riderId && r.phone !== riderId);

    await prisma.vendorProfile.update({
      where: { id: vendor.id },
      data: {
        delivery_configs: {
          ...configs,
          in_house_riders: filtered,
        },
      },
    });

    return { success: true, riders: filtered };
  },

  async updatePickupPoint(
    vendorUserId: string,
    input: {
      pickup_point_name: string;
      pickup_latitude: number;
      pickup_longitude: number;
      instructions?: string | null;
    }
  ) {
    const vendor = await prisma.vendorProfile.findFirst({
      where: { user_id: vendorUserId },
    });
    if (!vendor) throw new ForbiddenError("Vendor profile not found.");
    const configs: any = vendor.delivery_configs || {};
    const pickupPoint = {
      name: input.pickup_point_name,
      latitude: Number(input.pickup_latitude),
      longitude: Number(input.pickup_longitude),
      instructions: input.instructions?.trim() || null,
      updated_at: new Date().toISOString(),
    };

    await prisma.vendorProfile.update({
      where: { id: vendor.id },
      data: {
        delivery_configs: {
          ...configs,
          pickup_point: pickupPoint,
        },
      },
    });

    return { success: true, pickup_point: pickupPoint };
  },
};
