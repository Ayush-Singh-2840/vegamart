import { z } from "zod";

import { MAX_PAGE_SIZE } from "../constants";

export const vendorIdParamsSchema = z.object({
  vendor_id: z.string().uuid("vendor_id must be a valid UUID."),
}).strict();

export const vendorSlugParamsSchema = z.object({
  slug: z.string().min(1).max(180),
}).strict();

export const createVendorSchema = z.object({
  business_name: z.string().trim().min(2, "Business name must be at least 2 characters.").max(160),
  description: z.string().max(5000).optional().nullable(),
  category: z.string().trim().max(120).optional().nullable(),
  tags: z.string().trim().max(300).optional().nullable(),
  logo_url: z.string().url().max(500).optional().nullable(),
  banner_url: z.string().url().max(500).optional().nullable(),
  banner_urls: z.array(z.string().url().max(500)).optional(),
  address: z.string().trim().min(2).max(300),
  landmark: z.string().trim().max(200).optional().nullable(),
  city: z.string().trim().max(100).optional().default("City"),
  state: z.string().trim().max(100).optional().default("State"),
  country: z.string().trim().min(1).max(60).optional(),
  pincode: z.string().min(3).max(10),
  latitude: z.coerce.number().min(-90).max(90).optional().nullable(),
  longitude: z.coerce.number().min(-180).max(180).optional().nullable(),
  lat: z.coerce.number().min(-90).max(90).optional().nullable(),
  lng: z.coerce.number().min(-180).max(180).optional().nullable(),
  delivery_radius_km: z.coerce.number().min(0.5).max(10000).optional(),
  business_hours: z.string().max(500).optional().nullable(),
  min_order: z.coerce.number().min(0).optional(),
  delivery_fee: z.coerce.number().min(0).optional(),
  advance_payment_percentage: z.coerce.number().min(0).max(100).optional(),
  free_delivery_min_order: z.coerce.number().min(0).optional().nullable(),
  provides_delivery: z.boolean().optional(),
  delivery_options: z.array(z.string().max(50)).optional(),
  delivery_configs: z.object({
    estimated_delivery_time: z.string().trim().max(50).optional().nullable(),
    booking: z.object({
      enabled: z.boolean(),
      advance_percentage: z.coerce.number().min(0).max(100).optional(),
      min_order: z.coerce.number().min(0).optional(),
      estimated_time: z.string().trim().max(50).optional().nullable(),
      online_payment_enabled: z.boolean().optional(),
      cod_enabled: z.boolean().optional(),
      full_payment_enabled: z.boolean().optional(),
      advance_payment_enabled: z.boolean().optional(),
    }).optional(),
    self_pickup: z.object({
      enabled: z.boolean(),
      advance_percentage: z.coerce.number().min(0).max(100).optional(),
      min_order: z.coerce.number().min(0).optional(),
      estimated_time: z.string().trim().max(50).optional().nullable(),
      online_payment_enabled: z.boolean().optional(),
      cod_enabled: z.boolean().optional(),
      full_payment_enabled: z.boolean().optional(),
      advance_payment_enabled: z.boolean().optional(),
    }).optional(),
    shop_delivery: z.object({
      enabled: z.boolean(),
      delivery_fee: z.coerce.number().min(0).optional(),
      min_order: z.coerce.number().min(0).optional(),
      estimated_time: z.string().trim().max(50).optional().nullable(),
      online_payment_enabled: z.boolean().optional(),
      cod_enabled: z.boolean().optional(),
      full_payment_enabled: z.boolean().optional(),
      advance_payment_enabled: z.boolean().optional(),
      advance_percentage: z.coerce.number().min(0).max(100).optional(),
    }).optional(),
    delivery_partner: z.object({
      enabled: z.boolean(),
      delivery_fee: z.coerce.number().min(0).optional(),
      min_order: z.coerce.number().min(0).optional(),
      estimated_time: z.string().trim().max(50).optional().nullable(),
      online_payment_enabled: z.boolean().optional(),
      cod_enabled: z.boolean().optional(),
      full_payment_enabled: z.boolean().optional(),
      advance_payment_enabled: z.boolean().optional(),
      advance_percentage: z.coerce.number().min(0).max(100).optional(),
    }).optional(),
  }).optional().nullable(),
  tax_rate: z.coerce.number().min(0).max(100).optional().nullable(),
  estimated_delivery_time: z.string().trim().max(50).optional().nullable(),
  owner_name: z.string().trim().max(120).optional().nullable(),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9]{10,15}$/, "Phone must be 10-15 digits, optionally prefixed with +.")
    .optional()
    .nullable(),
  available_from: z.string().max(20).optional().nullable(),
  available_to: z.string().max(20).optional().nullable(),
  roaming: z.boolean().optional(),
  bank_account_number: z.string().trim().max(50).optional().nullable(),
  bank_ifsc: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "Invalid Indian IFSC code format (e.g. HDFC0001234)")
    .optional()
    .nullable()
    .or(z.literal("")),
  bank_account_holder_name: z.string().trim().max(160).optional().nullable(),
  bank_name: z.string().trim().max(100).optional().nullable(),
  upi_id: z
    .string()
    .trim()
    .regex(/^[\w.\-_]{2,256}@[a-zA-Z]{2,64}$/, "Invalid UPI ID format (e.g. name@okhdfcbank)")
    .optional()
    .nullable()
    .or(z.literal("")),
}).strict();

export const updateVendorSchema = createVendorSchema.partial().extend({
  subscription_plan: z.string().trim().max(100).optional(),
  gstin: z.string().trim().max(20).optional().nullable(),
  payout_enabled: z.boolean().optional(),
  auto_schedule_enabled: z.boolean().optional(),
  store_schedule: z.any().optional(),
  manual_override_status: z.enum(["NONE", "FORCE_OPEN", "FORCE_CLOSE", "TEMPORARY_CLOSE"]).optional().nullable(),
  manual_override_until: z.preprocess((val) => (val === "" || val === null ? null : val), z.coerce.date().optional().nullable()),
}).passthrough();

export const vendorAvailabilitySchema = z.object({
  is_open: z.boolean().optional(),
  auto_schedule_enabled: z.boolean().optional(),
  store_schedule: z.any().optional(),
  manual_override_status: z.enum(["NONE", "FORCE_OPEN", "FORCE_CLOSE", "TEMPORARY_CLOSE"]).optional().nullable(),
  manual_override_minutes: z.coerce.number().int().min(1).max(10080).optional(),
  manual_override_until: z.preprocess((val) => (val === "" || val === null ? null : val), z.coerce.date().optional().nullable()),
});

export const purchaseMembershipSchema = z.object({
  plan_id: z.string().uuid("plan_id must be a valid UUID."),
}).strict();

export const verifyMembershipPaymentSchema = z.object({
  razorpay_subscription_id: z.string().min(1, "razorpay_subscription_id is required.").max(64),
  razorpay_payment_id: z.string().min(1, "razorpay_payment_id is required.").max(64),
  razorpay_signature: z.string().min(1, "razorpay_signature is required.").max(255),
}).strict();

export const vendorLocationSchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
}).strict();

export const vendorLocationUpdateSchema = z.object({
  latitude: z.coerce.number().min(-90).max(90).optional().nullable(),
  longitude: z.coerce.number().min(-180).max(180).optional().nullable(),
  lat: z.coerce.number().min(-90).max(90).optional().nullable(),
  lng: z.coerce.number().min(-180).max(180).optional().nullable(),
  address: z.string().trim().min(2).max(300).optional(),
  landmark: z.string().trim().max(200).optional().nullable(),
  city: z.string().trim().max(100).optional(),
  state: z.string().trim().max(100).optional(),
  country: z.string().trim().max(60).optional(),
  pincode: z.string().optional(),
  delivery_radius_km: z.coerce.number().min(0.5).max(10000).optional(),
}).passthrough();

export const vendorHoursSchema = z.object({
  business_hours: z.string().max(500),
  available_from: z.string().max(20).optional().nullable(),
  available_to: z.string().max(20).optional().nullable(),
}).strict();

export const vendorReviewSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  reason: z.string().max(1000).optional().nullable(),
}).strict();

export const listVendorsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  per_page: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).optional(),
  q: z.string().trim().max(160).optional(),
  city: z.string().trim().max(100).optional(),
  category: z.string().trim().max(120).optional(),
  category_id: z.string().uuid().optional(),
  is_open: z.enum(["true", "false"]).optional(),
  sort: z.enum(["relevance", "rating", "name", "distance", "newest"]).optional(),
  order: z.enum(["asc", "desc"]).optional(),
}).strict();

export const nearbyVendorsQuerySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  radius: z.coerce.number().min(0.5).max(10000).optional(),
  city: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).optional(),
  per_page: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).optional(),
  category: z.string().trim().max(120).optional(),
  is_open: z.enum(["true", "false"]).optional(),
}).strict();

export const upsertDailyLocationSchema = z.object({
  area: z.string().trim().max(200).optional().default("Current Location"),
  landmark: z.string().trim().max(200).optional().nullable(),
  address: z.string().trim().max(400).optional().default("Current Location"),
  latitude: z.coerce.number().min(-90, "Invalid latitude.").max(90, "Invalid latitude.").optional(),
  longitude: z.coerce.number().min(-180, "Invalid longitude.").max(180, "Invalid longitude.").optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  start_time: z
    .string()
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must be in HH:MM (24h) format.")
    .optional()
    .nullable(),
  end_time: z
    .string()
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must be in HH:MM (24h) format.")
    .optional()
    .nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  is_active: z.boolean().optional().default(true),
}).passthrough();

export type CreateVendorBody = z.infer<typeof createVendorSchema>;
export type UpdateVendorBody = z.infer<typeof updateVendorSchema>;
export type VendorLocationBody = z.infer<typeof vendorLocationUpdateSchema>;
export type UpsertDailyLocationBody = z.infer<typeof upsertDailyLocationSchema>;
