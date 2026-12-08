import { useState, useEffect, useMemo } from "react";
import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import {
  CreditCard,
  Smartphone,
  Banknote,
  ShieldCheck,
  ArrowRight,
  Home,
  MapPin,
  Loader2,
  Tag,
  CheckCircle2,
  X,
  User,
  Store,
  Clock,
  ShoppingBag,
  Plus,
  Percent,
  AlertTriangle,
  ChevronDown,
  Trash2,
} from "lucide-react";
import { AppHeader } from "@/components/layout/app-header";
import { useCart } from "@/context/cart-context";
import { AddressModal, AddressData } from "@/components/marketplace/address-modal";
import { PaymentFailureModal } from "@/components/checkout/PaymentFailureModal";
import { MultiStoreLiveBadge } from "@/components/marketplace/MultiStoreLiveBadge";
import { formatAmount } from "@/lib/format";
import { Label } from "@/components/ui/label";

import { toast } from "sonner";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useAuth } from "@/context/auth-context";
import { useLocation } from "@/hooks/use-location";
import { checkProductDeliverability, citiesMatch } from "@/lib/deliverability";

export const Route = createFileRoute("/checkout")({
  head: () => ({ meta: [{ title: "Checkout — Vegamart" }] }),
  component: Checkout,
});

const PAYMENTS = [
  { v: "upi", icon: Smartphone, label: "UPI", desc: "PhonePe, GPay, Paytm" },
  { v: "card", icon: CreditCard, label: "Card", desc: "Visa, Mastercard, RuPay" },
  { v: "cod", icon: Banknote, label: "Cash on delivery", desc: "Pay the delivery partner" },
];

function Checkout() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const {
    items,
    subtotal,
    deliveryFee,
    tax,
    taxRatePercent,
    discount,
    total,
    clearCart,
    appliedCoupon,
    appliedCouponData,
    isFreeDelivery: isFreeDeliveryFromCart,
    applyCoupon,
    removeCoupon,
    summary,
  } = useCart();

  const [payment, setPayment] = useState("upi");
  const [paymentType, setPaymentType] = useState<"FULL" | "ADVANCE">("FULL");
  const [showChargesDropdown, setShowChargesDropdown] = useState(false);
  const [selectedOptionId, setSelectedOptionId] = useState<string>("delivery_partner");
  const [addressModalOpen, setAddressModalOpen] = useState(false);
  const [editingAddress, setEditingAddress] = useState<any | null>(null);
  const [couponInput, setCouponInput] = useState("");
  const [isApplyingCoupon, setIsApplyingCoupon] = useState(false);
  const [failureModalOpen, setFailureModalOpen] = useState(false);
  const [pendingFailedOrders, setPendingFailedOrders] = useState<any[]>([]);
  const [paymentFailureReason, setPaymentFailureReason] = useState<string>("");
  const [isProcessingPayment, setIsProcessingPayment] = useState(false);

  const { data: publicSettingsRes } = useQuery({
    queryKey: ["publicSettings"],
    queryFn: () => api.get<any>("/settings/public"),
  });
  const publicSettings = publicSettingsRes?.data || {};
  const isVegaMartFleetEnabled = publicSettings?.["platform.vegamart_delivery_enabled"] !== false;
  const hasActiveDeliveryPartners =
    !!publicSettings.has_active_delivery_partners && isVegaMartFleetEnabled;
  const platformDeliveryEta = publicSettings?.["platform.default_delivery_eta"] || "20-30 mins";

  // Extract vendor delivery configurations from checkout summary or first item's vendor
  const vendorGroup = summary?.groups?.[0];
  const firstVendor = (items[0]?.product?.vendor as any) || {};
  const vendorId = items[0]?.product?.vendor_id || (items[0]?.product as any)?.vendorId || null;

  const { data: vendorDetailRes } = useQuery({
    queryKey: ["checkoutVendor", vendorId],
    queryFn: () => api.get<any>(`/vendors/${vendorId}`),
    enabled: !!vendorId,
  });

  const vendorData = vendorDetailRes?.data || firstVendor;
  const vendorName =
    vendorGroup?.vendor_name || vendorData?.business_name || vendorData?.name || "Local Store";
  const vendorEta =
    vendorData?.estimated_delivery_time || vendorGroup?.estimated_delivery_time || "20-30 mins";
  const vendorAddress = vendorData?.address || vendorGroup?.vendor_address || "";
  const isStoreOpen = vendorData?.is_open !== false;

  const rawConfigs = vendorGroup?.delivery_configs || vendorData?.delivery_configs;

  const bookingConfig = rawConfigs?.booking ?? {
    enabled: false,
    advance_percentage: 20,
    min_order: 0,
    estimated_time: "1-2 days",
    online_payment_enabled: true,
    cod_enabled: false,
    full_payment_enabled: true,
    advance_payment_enabled: true,
  };
  const selfPickupConfig = rawConfigs?.self_pickup ?? {
    enabled: true,
    advance_percentage: vendorGroup?.advance_payment_percentage ?? 10,
    min_order: 0,
    estimated_time: "15 mins",
    online_payment_enabled: true,
    cod_enabled: true,
    full_payment_enabled: true,
    advance_payment_enabled: true,
  };
  const shopDeliveryConfig = rawConfigs?.shop_delivery ?? {
    enabled: !!items.some(
      (i) =>
        !!(i.product?.vendor?.provides_delivery || (i.product as any)?.vendor_provides_delivery),
    ),
    delivery_fee: vendorGroup?.delivery_fee ?? 30,
    min_order: 0,
    estimated_time: "30-45 mins",
    online_payment_enabled: true,
    cod_enabled: true,
    full_payment_enabled: true,
    advance_payment_enabled: false,
    advance_percentage: 20,
  };
  const deliveryPartnerConfig = rawConfigs?.delivery_partner ?? {
    enabled: true,
    online_payment_enabled: true,
    cod_enabled: true,
    full_payment_enabled: true,
    advance_payment_enabled: false,
    advance_percentage: 20,
  };

  const adminDeliveryFee = vendorGroup?.admin_delivery_fee ?? publicSettings.delivery_fee ?? 30;
  const adminMinOrder = vendorGroup?.admin_min_order ?? publicSettings.min_order_value ?? 0;
  const adminFreeDeliveryThreshold =
    vendorGroup?.admin_free_delivery_threshold ?? publicSettings.free_delivery_threshold ?? 0;

  const isRoamingVendor = items.some(
    (i) =>
      (i.product?.vendor as any)?.vendor_type === "roaming" ||
      !!(i.product?.vendor as any)?.provides_vendor_comes_to_me,
  );

  // Multi-vendor consolidated delivery detection
  const uniqueVendorIds = new Set(
    items.map((i) => i.product?.vendor_id || (i.product as any)?.vendorId).filter(Boolean),
  );
  const isMultiVendorCart = uniqueVendorIds.size > 1;
  const isConsolidatedDelivery =
    summary?.is_consolidated_delivery || (isMultiVendorCart && hasActiveDeliveryPartners);
  const consolidatedDeliveryFee = isConsolidatedDelivery
    ? (summary?.delivery_fee ?? adminDeliveryFee)
    : 0;

  interface CheckoutDeliveryOption {
    id: string;
    label: string;
    desc: string;
    icon: string;
    eta: string;
    advancePct: number;
    minOrder: number;
    fee: number;
    onlinePaymentEnabled: boolean;
    codEnabled: boolean;
    fullPaymentEnabled: boolean;
    advancePaymentEnabled: boolean;
  }

  const DELIVERY_OPTIONS: CheckoutDeliveryOption[] = [
    ...(isRoamingVendor
      ? [
        {
          id: "vendor_comes_to_me",
          label: "Vendor comes to me",
          desc: "Moving street cart arrives at your door",
          icon: "🛒",
          eta: `~${vendorEta || "15-20 mins"}`,
          advancePct: 0,
          minOrder: 0,
          fee: 0,
          onlinePaymentEnabled: true,
          codEnabled: true,
          fullPaymentEnabled: true,
          advancePaymentEnabled: false,
        },
      ]
      : []),
    ...(bookingConfig.enabled
      ? [
        {
          id: "booking",
          label: "Advance Booking",
          desc: `Advance scheduled booking${bookingConfig.advance_payment_enabled ? ` (${bookingConfig.advance_percentage}% upfront)` : ""}`,
          icon: "📅",
          eta: `~${bookingConfig.estimated_time || "1-2 days"}`,
          advancePct: Number(bookingConfig.advance_percentage) || 20,
          minOrder: Number(bookingConfig.min_order) || 0,
          fee: 0,
          onlinePaymentEnabled: bookingConfig.online_payment_enabled !== false,
          codEnabled: Boolean(bookingConfig.cod_enabled),
          fullPaymentEnabled: bookingConfig.full_payment_enabled !== false,
          advancePaymentEnabled: Boolean(bookingConfig.advance_payment_enabled),
        },
      ]
      : []),
    ...(selfPickupConfig.enabled
      ? [
        {
          id: "self_pickup",
          label: "Self Pickup",
          desc: `Collect at store counter${selfPickupConfig.advance_payment_enabled ? ` (${selfPickupConfig.advance_percentage}% upfront)` : ""}`,
          icon: "🚶",
          eta: `Ready in ~${selfPickupConfig.estimated_time || "15 mins"}`,
          advancePct: Number(selfPickupConfig.advance_percentage) || 10,
          minOrder: Number(selfPickupConfig.min_order) || 0,
          fee: 0,
          onlinePaymentEnabled: selfPickupConfig.online_payment_enabled !== false,
          codEnabled: selfPickupConfig.cod_enabled !== false,
          fullPaymentEnabled: selfPickupConfig.full_payment_enabled !== false,
          advancePaymentEnabled: Boolean(selfPickupConfig.advance_payment_enabled),
        },
      ]
      : []),
    ...(shopDeliveryConfig.enabled
      ? [
        {
          id: "shop_delivery",
          label: "Shop Direct Delivery",
          desc: `Delivered by store staff (₹${shopDeliveryConfig.delivery_fee})`,
          icon: "🏪",
          eta: `~${shopDeliveryConfig.estimated_time || vendorEta}`,
          advancePct: Number(shopDeliveryConfig.advance_percentage) || 20,
          minOrder: Number(shopDeliveryConfig.min_order) || 0,
          fee: Number(shopDeliveryConfig.delivery_fee) || 0,
          onlinePaymentEnabled: shopDeliveryConfig.online_payment_enabled !== false,
          codEnabled: shopDeliveryConfig.cod_enabled !== false,
          fullPaymentEnabled: shopDeliveryConfig.full_payment_enabled !== false,
          advancePaymentEnabled: Boolean(shopDeliveryConfig.advance_payment_enabled),
        },
      ]
      : []),
    ...(isVegaMartFleetEnabled && hasActiveDeliveryPartners && deliveryPartnerConfig.enabled !== false
      ? [
        {
          id: "delivery_partner",
          label: "VegaMart Home Delivery",
          desc: `Express rider delivery (₹${adminDeliveryFee})`,
          icon: "🏍️",
          eta: `~${platformDeliveryEta || vendorEta}`,
          advancePct: Number(deliveryPartnerConfig.advance_percentage) || 20,
          minOrder: Number(adminMinOrder) || 0,
          fee:
            adminFreeDeliveryThreshold > 0 && subtotal >= adminFreeDeliveryThreshold
              ? 0
              : Number(adminDeliveryFee) || 30,
          onlinePaymentEnabled: deliveryPartnerConfig.online_payment_enabled !== false,
          codEnabled: deliveryPartnerConfig.cod_enabled !== false,
          fullPaymentEnabled: deliveryPartnerConfig.full_payment_enabled !== false,
          advancePaymentEnabled: Boolean(deliveryPartnerConfig.advance_payment_enabled),
        },
      ]
      : []),
  ];

  // When multi-vendor cart with consolidated VegaMart delivery, show only delivery_partner option
  const consolidatedOptions: CheckoutDeliveryOption[] = isConsolidatedDelivery
    ? [
      {
        id: "delivery_partner",
        label: "VegaMart Home Delivery",
        desc: `All stores picked up by VegaMart rider (₹${consolidatedDeliveryFee === 0 ? "Free" : consolidatedDeliveryFee})`,
        icon: "🏍️",
        eta: `~${platformDeliveryEta || vendorEta}`,
        advancePct: Number(deliveryPartnerConfig.advance_percentage) || 20,
        minOrder: Number(adminMinOrder) || 0,
        fee: consolidatedDeliveryFee,
        onlinePaymentEnabled: deliveryPartnerConfig.online_payment_enabled !== false,
        codEnabled: deliveryPartnerConfig.cod_enabled !== false,
        fullPaymentEnabled: deliveryPartnerConfig.full_payment_enabled !== false,
        advancePaymentEnabled: Boolean(deliveryPartnerConfig.advance_payment_enabled),
      },
    ]
    : DELIVERY_OPTIONS;

  const effectiveOptions: CheckoutDeliveryOption[] =
    (isConsolidatedDelivery ? consolidatedOptions : DELIVERY_OPTIONS).length > 0
      ? isConsolidatedDelivery
        ? consolidatedOptions
        : DELIVERY_OPTIONS
      : [
        {
          id: "self_pickup",
          label: "Self Pickup",
          desc: "Store pickup",
          icon: "🚶",
          eta: `Ready in ~${selfPickupConfig.estimated_time || "15 mins"}`,
          advancePct: 10,
          minOrder: 0,
          fee: 0,
          onlinePaymentEnabled: true,
          codEnabled: true,
          fullPaymentEnabled: true,
          advancePaymentEnabled: true,
        },
      ];

  useEffect(() => {
    if (effectiveOptions.length > 0) {
      const exists = effectiveOptions.some((o) => o.id === selectedOptionId);
      if (!exists) {
        setSelectedOptionId(effectiveOptions[0].id);
      }
    }
  }, [effectiveOptions, selectedOptionId]);

  const selectedOptionObj =
    effectiveOptions.find((o) => o.id === selectedOptionId) ||
    effectiveOptions[0] || {
      id: "self_pickup",
      label: "Self Pickup",
      desc: "Store pickup",
      icon: "🚶",
      eta: "15 mins",
      advancePct: 0,
      minOrder: 0,
      fee: 0,
      onlinePaymentEnabled: true,
      codEnabled: true,
      fullPaymentEnabled: true,
      advancePaymentEnabled: true,
    };

  // Auto-synchronize Payment Type (Full vs Advance) & Payment Method (Online vs COD)
  useEffect(() => {
    if (!selectedOptionObj) return;

    // 1. Sync Payment Type
    if (!selectedOptionObj.fullPaymentEnabled && selectedOptionObj.advancePaymentEnabled) {
      setPaymentType("ADVANCE");
    } else if (selectedOptionObj.fullPaymentEnabled && !selectedOptionObj.advancePaymentEnabled) {
      setPaymentType("FULL");
    }

    // 2. Sync Payment Method
    if (!selectedOptionObj.onlinePaymentEnabled && selectedOptionObj.codEnabled) {
      setPayment("cod");
    } else if (
      selectedOptionObj.onlinePaymentEnabled &&
      !selectedOptionObj.codEnabled &&
      payment === "cod"
    ) {
      setPayment("upi");
    }
  }, [selectedOptionObj]);

  const { data: offersRes } = useQuery({
    queryKey: ["availableOffers"],
    queryFn: () => api.get<any>("/coupons/available"),
  });
  const AVAILABLE_OFFERS = offersRes?.data || [];

  const loadRazorpayScript = () => {
    return new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = "https://checkout.razorpay.com/v1/checkout.js";
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.body.appendChild(script);
    });
  };

  const { user, isAuthenticated, isGuest, isLoading: authLoading } = useAuth();
  const { selectedAddressId: navSelectedAddressId, selectedCity, deleteAddress } = useLocation();
  const [deletingAddrId, setDeletingAddrId] = useState<string | null>(null);
  const { data: addrRes, isLoading: loadingAddr } = useQuery({
    queryKey: ["addresses"],
    queryFn: () => api.get<AddressData[]>("/users/me/addresses"),
    enabled: !!user,
  });

  const addresses = addrRes?.data || [];
  const [selectedAddressId, setSelectedAddressId] = useState<string>("");

  useEffect(() => {
    if (addresses.length > 0 && !selectedAddressId) {
      const fromNav = navSelectedAddressId && addresses.find((a: any) => a.id === navSelectedAddressId);
      const matchingCity = selectedCity
        ? addresses.find((a: any) => a.city && citiesMatch(a.city, selectedCity))
        : null;
      const def = addresses.find((a: any) => a.is_default);
      const chosen = fromNav || matchingCity || def || addresses[0];
      setSelectedAddressId(chosen?.id ?? "");
    }
  }, [addresses, selectedAddressId, navSelectedAddressId, selectedCity]);

  function calculateDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round(R * c * 10) / 10;
  }

  const selectedAddress = addresses.find((a: any) => a.id === selectedAddressId) || addresses[0];

  // Geofence & Delivery Radius calculation
  const vendorLat = vendorData?.latitude || vendorGroup?.latitude;
  const vendorLng = vendorData?.longitude || vendorGroup?.longitude;
  const vendorDeliveryRadius = Number(vendorData?.delivery_radius_km || 10);

  const addressLat = selectedAddress?.latitude ? Number(selectedAddress.latitude) : null;
  const addressLng = selectedAddress?.longitude ? Number(selectedAddress.longitude) : null;

  let deliveryDistanceKm: number | null = null;
  if (vendorLat && vendorLng && addressLat && addressLng) {
    deliveryDistanceKm = calculateDistanceKm(
      addressLat,
      addressLng,
      Number(vendorLat),
      Number(vendorLng),
    );
  }

  const isSelfPickup = selectedOptionObj?.id === "self_pickup";
  const vendorCityName = vendorData?.city || vendorGroup?.vendor_city || "local area";
  const isCityMismatch =
    !isSelfPickup &&
    Boolean(selectedAddress?.city) &&
    Boolean(vendorData?.city) &&
    !citiesMatch(vendorData.city, selectedAddress.city);

  const undeliverableItems = useMemo(() => {
    if (isSelfPickup) return [];
    return items.filter((i) => {
      const freshProduct =
        vendorData && (i.product.vendor_id === vendorData.id || i.product.vendor?.id === vendorData.id)
          ? { ...i.product, vendor: vendorData }
          : i.product;
      const d = checkProductDeliverability(freshProduct, selectedAddress);
      return !d.isDeliverable && (d.reason === "DIFFERENT_CITY" || d.reason === "OUT_OF_RADIUS");
    });
  }, [items, selectedAddress, isSelfPickup, vendorData]);

  const isOutOfDeliveryRadius =
    !isSelfPickup &&
    ((deliveryDistanceKm !== null && deliveryDistanceKm > vendorDeliveryRadius) ||
      Boolean(isCityMismatch) ||
      undeliverableItems.length > 0);

  const createAddressMutation = useMutation({
    mutationFn: async (data: any) => {
      const res =
        data.id && !data.id.startsWith("addr_")
          ? await api.put<any>(`/users/me/addresses/${data.id}`, data)
          : await api.post<any>("/users/me/addresses", data);
      if (!res.success) {
        throw new Error(res.error?.message || "Failed to save address");
      }
      return res.data;
    },
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ["addresses"] });
      setAddressModalOpen(false);
      setEditingAddress(null);
      const addrId = res?.id || res?.data?.id;
      if (addrId) {
        setSelectedAddressId(addrId);
      }
    },
    onError: (err: any) => {
      toast.error(err?.message || "Failed to save address");
    },
  });

  const verifyMutation = useMutation({
    mutationFn: (data: any) => api.post<any>("/payments/verify", data),
  });

  // Opens the Razorpay modal for every online order and resolves ONLY when the
  // backend has confirmed the payment (signature + amount + order mapping). Modal
  // dismissal and verification failures reject, so the caller never clears the
  // cart, never shows success, and never navigates to the success page unless the
  // payment was genuinely captured.
  const runRazorpayFlow = async (orders: any[]) => {
    const scriptLoaded = await loadRazorpayScript();
    if (!scriptLoaded) {
      throw new Error("Razorpay SDK failed to load. Are you online?");
    }
    const RazorpayCtor = (window as any).Razorpay;
    for (const entry of orders) {
      const order = entry?.order;
      const pay = entry?.payment;
      if (!order || !pay?.razorpay_order_id) continue;
      await new Promise<void>((resolve, reject) => {
        // Once Razorpay has returned a payment response, the modal auto-closes and
        // some SDK builds fire `ondismiss` alongside `handler`. Track that a payment
        // was received so an auto-close is never misreported as a user cancellation.
        let paymentReceived = false;
        const options = {
          key: import.meta.env.VITE_RAZORPAY_KEY_ID || "rzp_test_xxxxxxxxxxxx",
          amount: Math.round((pay?.amount ?? order.total ?? total) * 100), // use backend-computed payment amount (paise)
          currency: "INR",
          name: "Vegamart",
          description: `Order ${order.order_number}`,
          order_id: pay.razorpay_order_id,
          handler: async (response: any) => {
            paymentReceived = true;
            try {
              const res = await verifyMutation.mutateAsync({
                razorpay_order_id: pay.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
              });
              if (res?.success) {
                resolve();
              } else {
                reject(
                  new Error(
                    res?.error?.message || "Payment verification failed. Please contact support.",
                  ),
                );
              }
            } catch {
              reject(new Error("Payment verification failed. Please contact support."));
            }
          },
          modal: {
            ondismiss: () => {
              if (paymentReceived) return;
              reject(new Error("Payment was cancelled. Your order has not been charged."));
            },
          },
          prefill: {
            name: user?.name || "Customer",
            email: user?.email || "",
            contact: selectedAddress?.phone || "9999999999",
          },
          theme: {
            color: "#10b981",
          },
        };
        const paymentObject = new RazorpayCtor(options);
        paymentObject.open();
      });
    }
  };

  const handleRetryRazorpayFlow = async (ordersList: any[]) => {
    if (!ordersList || ordersList.length === 0) {
      await handlePlaceOrder();
      return;
    }
    const scriptLoaded = await loadRazorpayScript();
    if (!scriptLoaded) {
      throw new Error("Razorpay SDK failed to load. Are you online?");
    }
    const RazorpayCtor = (window as any).Razorpay;
    for (const entry of ordersList) {
      const orderId = entry?.order?.id || entry?.id;
      if (!orderId) continue;

      const retryRes = await api.post<any>(`/payments/${orderId}/retry`, {});
      if (!retryRes.success || !retryRes.data) {
        throw new Error(retryRes.error?.message || "Failed to initialize payment retry.");
      }
      const retryData = retryRes.data;

      await new Promise<void>((resolve, reject) => {
        let paymentReceived = false;
        const options = {
          key: retryData.key || import.meta.env.VITE_RAZORPAY_KEY_ID || "rzp_test_xxxxxxxxxxxx",
          amount: Math.round((retryData.amount || total) * 100),
          currency: retryData.currency || "INR",
          name: "Vegamart",
          description: `Order ${retryData.order_number}`,
          order_id: retryData.razorpay_order_id,
          handler: async (response: any) => {
            paymentReceived = true;
            try {
              const res = await verifyMutation.mutateAsync({
                razorpay_order_id: retryData.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
              });
              if (res?.success) {
                clearCart();
                toast.success("Payment successful!");
                navigate({ to: "/order-success", search: { orderId } });
                resolve();
              } else {
                reject(new Error(res?.error?.message || "Payment verification failed."));
              }
            } catch {
              reject(new Error("Payment verification failed."));
            }
          },
          modal: {
            ondismiss: () => {
              if (paymentReceived) return;
              reject(new Error("Payment was cancelled. Your order has not been charged."));
            },
          },
          prefill: {
            name: user?.name || "Customer",
            email: user?.email || "",
            contact: selectedAddress?.phone || "9999999999",
          },
          theme: {
            color: "#10b981",
          },
        };
        const paymentObject = new RazorpayCtor(options);
        paymentObject.open();
      });
    }
  };

  const createOrderMutation = useMutation({
    mutationFn: async (data: any) => {
      const res = await api.post<any>("/orders", data);
      if (!res.success || !res.data) {
        throw new Error(res.error?.message || "Failed to place order");
      }
      return res.data;
    },
    onSuccess: async (res) => {
      const orders: any[] = res?.orders ?? [];
      const firstOrder = orders[0]?.order ?? null;
      clearCart();
      toast.success("Order placed successfully via Cash on Delivery!");
      const masterOrderId = res?.master_order_id || res?.masterOrderId || firstOrder?.id || orders[0]?.id || "";
      navigate({ to: "/order-success", search: { orderId: masterOrderId } });
    },
    onError: (err: unknown) => {
      toast.error(err instanceof Error ? err.message : "Failed to place order");
    },
  });

  const handlePlaceOrder = async () => {
    if (!isStoreOpen) {
      const availability = (vendorData as any)?.store_availability;
      const msg =
        availability?.displayMessage ||
        (availability?.nextOpenTime
          ? `This store is currently closed. Opens at ${availability.nextOpenTime}.`
          : "This store is currently closed. Cannot place order.");
      toast.error(msg);
      return;
    }
    if (items.length === 0) {
      toast.error("Your cart is empty!");
      return;
    }
    if (!selectedAddress || !selectedAddress.id) {
      toast.error("Please add and select a valid delivery address.");
      return;
    }
    const isDeliveryOrder = !isSelfPickup;
    const hasAddressCoordinates = Boolean(
      selectedAddress.latitude &&
      selectedAddress.longitude &&
      Number(selectedAddress.latitude) > 5 &&
      Number(selectedAddress.longitude) > 60
    );
    if (isDeliveryOrder && !hasAddressCoordinates) {
      toast.error("Exact GPS pin is compulsory for delivery! Please pin your location so the rider can navigate to your door.");
      setEditingAddress(selectedAddress);
      setAddressModalOpen(true);
      return;
    }
    if (isCityMismatch) {
      toast.error(
        `${vendorName} is located in ${vendorCityName} and does not deliver to ${selectedAddress.city}. Please choose an address in ${vendorCityName} or select Self Pickup.`,
      );
      return;
    }
    if (isOutOfDeliveryRadius) {
      toast.error(
        `Selected address (${deliveryDistanceKm} km away) is outside ${vendorName}'s delivery limit of ${vendorDeliveryRadius} km (${vendorCityName}). Please select a closer address or choose Self Pickup.`,
      );
      return;
    }
    if (!selectedOptionObj.onlinePaymentEnabled && !selectedOptionObj.codEnabled) {
      toast.error(
        `No payment methods are available for ${selectedOptionObj.label}. Please choose another delivery option.`,
      );
      return;
    }
    if (!isMinOrderMet) {
      toast.error(
        `Minimum order of ₹${optionMinOrder} is required for ${selectedOptionObj.label}. Please add ₹${deficitAmount.toFixed(2)} more to proceed.`,
      );
      return;
    }

    const payload = {
      address_id: selectedAddress.id,
      payment_method: payment,
      payment_type: paymentType,
      coupon_code: appliedCoupon || undefined,
      delivery_slot: selectedOptionObj.label,
      delivery_option: selectedOptionObj.id,
      items: items.map((item) => ({
        product_id: item.product.id,
        quantity: item.quantity,
        selected_unit: item.selectedVariant || item.product.unit,
      })),
    };

    // 1. COD Orders are created immediately as CONFIRMED / UNPAID
    if (payment === "cod") {
      createOrderMutation.mutate(payload);
      return;
    }

    // 2. Online Payment (UPI / Card): Orders are ONLY created after verified payment
    setIsProcessingPayment(true);
    try {
      // Step A: Initiate payment session without writing order to DB
      const initRes = await api.post<any>("/payments/initiate-checkout", payload);
      if (!initRes.success || !initRes.data) {
        throw new Error(initRes.error?.message || "Failed to initiate online payment session.");
      }
      const sessionData = initRes.data;

      // Step B: Load Razorpay SDK and open payment modal
      const scriptLoaded = await loadRazorpayScript();
      if (!scriptLoaded) {
        throw new Error(
          "Payment gateway SDK failed to load. Please check your internet connection.",
        );
      }

      const RazorpayCtor = (window as any).Razorpay;
      await new Promise<void>((resolve, reject) => {
        let paymentReceived = false;
        const options = {
          key:
            sessionData.key_id || import.meta.env.VITE_RAZORPAY_KEY_ID || "rzp_test_xxxxxxxxxxxx",
          amount: Math.round(sessionData.amount),
          currency: sessionData.currency || "INR",
          name: "Vegamart",
          description: `Checkout (${items.length} items)`,
          order_id: sessionData.razorpay_order_id,
          handler: async (response: any) => {
            paymentReceived = true;
            try {
              // Step C: Server-side cryptographic verification and atomic order creation
              const verifyRes = await api.post<any>("/payments/verify-and-create-order", {
                razorpay_order_id: sessionData.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
                checkout_payload: sessionData.checkout_payload || payload,
              });

              if (verifyRes.success && verifyRes.data) {
                clearCart();
                toast.success("Payment successful! Your order has been placed.");
                const firstOrder = verifyRes.data?.orders?.[0]?.order;
                const masterId =
                  verifyRes?.data?.master_order_id ||
                  verifyRes?.data?.masterOrderId ||
                  firstOrder?.id ||
                  "";
                navigate({
                  to: "/order-success",
                  search: { orderId: masterId },
                });
                resolve();
              } else {
                reject(
                  new Error(verifyRes.error?.message || "Payment verification failed on server."),
                );
              }
            } catch (err: any) {
              reject(
                err instanceof Error ? err : new Error("Payment verification failed on server."),
              );
            }
          },
          modal: {
            ondismiss: () => {
              if (paymentReceived) return;
              reject(
                new Error(
                  "Payment was cancelled. Your order was not placed and your cart is saved.",
                ),
              );
            },
          },
          prefill: {
            name: user?.name || "Customer",
            email: user?.email || "",
            contact: selectedAddress?.phone || "9999999999",
          },
          theme: {
            color: "#10b981",
          },
        };
        const paymentObject = new RazorpayCtor(options);
        paymentObject.open();
      });
    } catch (err: any) {
      const reason = err?.message || "Payment was not completed.";
      toast.info(reason);
      setPaymentFailureReason(reason);
      setFailureModalOpen(true);
    } finally {
      setIsProcessingPayment(false);
    }
  };

  if (!authLoading && !isAuthenticated) {
    return (
      <div className="min-h-screen bg-background text-foreground flex flex-col">
        <AppHeader title="Checkout" subtitle="Login Required" />
        <main className="flex-1 max-w-md w-full mx-auto px-6 py-16 text-center flex flex-col justify-center items-center">
          <div className="mx-auto grid h-20 w-20 place-items-center rounded-full bg-emerald-50 text-emerald-600 border border-emerald-200 shadow-soft">
            <User className="h-10 w-10" />
          </div>
          <h2 className="mt-6 font-display text-2xl font-bold">Login Required to Checkout</h2>
          <p className="mt-2 text-xs text-muted-foreground leading-relaxed max-w-xs">
            Please log in to your account to select your delivery address and place your order.
          </p>
          <div className="mt-6 w-full space-y-3">
            <Link
              to="/login"
              className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-primary text-primary-foreground font-bold text-sm h-12 shadow-md hover:bg-primary/90"
            >
              Log In to Continue <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </main>
      </div>
    );
  }

  const isFreeDelivery =
    Boolean(isFreeDeliveryFromCart) ||
    appliedCouponData?.type === "FREE_DELIVERY" ||
    (summary as any)?.coupon?.type === "FREE_DELIVERY";
  const originalDeliveryFee = selectedOptionObj.fee;
  const displayDeliveryFee = isFreeDelivery ? 0 : originalDeliveryFee;

  const displayTax = Math.round((tax || 0) * 100) / 100;

  const isAdvanceBooking = selectedOptionObj.id === "booking";
  const isCod = payment === "cod";
  const isOnline = !isCod;

  const configuredFees: any[] = useMemo(() => {
    const raw = publicSettings?.["platform.customer_fees_config"];
    if (!raw) return [];
    try {
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }, [publicSettings]);

  const computedCharges = useMemo<Array<{ id: string; key: string; name: string; amount: number }>>(() => {
    const storeCount = uniqueVendorIds.size || 1;

    if (configuredFees.length > 0) {
      const activeList: { id: string; key: string; name: string; amount: number }[] = [];
      for (const fee of configuredFees) {
        const isEnabled =
          (fee.enabled === true || fee.is_active === true) &&
          Number(fee.amount || 0) > 0;
        if (!isEnabled) continue;

        const feeName = fee.name || fee.title || "Extra Charge";
        const feeType = String(fee.type || "FIXED").toUpperCase();
        const feeAmount = Number(fee.amount || 0);

        if (fee.min_order_amount && subtotal < fee.min_order_amount) {
          if (fee.key !== "SMALL_ORDER_FEE") continue;
        } else if (fee.key === "SMALL_ORDER_FEE" && subtotal >= fee.min_order_amount) {
          continue;
        }

        let calculatedAmount =
          feeType === "PERCENTAGE" ? (subtotal * feeAmount) / 100 : feeAmount;
        if (
          feeType === "PERCENTAGE" &&
          fee.max_cap &&
          fee.max_cap > 0 &&
          calculatedAmount > fee.max_cap
        ) {
          calculatedAmount = fee.max_cap;
        }

        let finalAmount = 0;
        switch (fee.key) {
          case "SELF_PICKUP_FEE":
            if (isSelfPickup) finalAmount = calculatedAmount;
            break;
          case "ADVANCE_BOOKING_FEE":
            if (isAdvanceBooking) finalAmount = calculatedAmount;
            break;
          case "COD_FEE":
            if (isCod) finalAmount = calculatedAmount;
            break;
          case "PAYMENT_PROCESSING_FEE":
            if (isOnline) finalAmount = calculatedAmount;
            break;
          case "MULTI_STORE_PURCHASE_FEE":
            if (storeCount > 1) finalAmount = calculatedAmount * (storeCount - 1);
            break;
          case "DISTANCE_DELIVERY_FEE":
          case "EXTRA_DISTANCE_FEE":
            if (!isSelfPickup && typeof deliveryDistanceKm === "number" && deliveryDistanceKm > 0) {
              const freeKm = fee.conditions?.free_radius_km || 0;
              const extraKm = Math.max(0, deliveryDistanceKm - freeKm);
              if (extraKm > 0) finalAmount = extraKm * calculatedAmount;
            }
            break;
          case "SCHEDULED_DELIVERY_FEE":
            if (isAdvanceBooking) finalAmount = calculatedAmount;
            break;
          case "CANCELLATION_FEE":
          case "RE_DELIVERY_FEE":
            finalAmount = 0;
            break;
          default:
            finalAmount = calculatedAmount;
            break;
        }

        finalAmount = Math.round(finalAmount * 100) / 100;
        if (finalAmount > 0) {
          activeList.push({
            id: fee.key,
            key: fee.key,
            name: feeName,
            amount: finalAmount,
          });
        }
      }
      return activeList;
    }

    if (summary?.additional_charges && summary.additional_charges.length > 0) {
      return summary.additional_charges
        .filter((c: any) => {
          const key = String(c.key || "").toUpperCase();
          const name = String(c.name || "").toLowerCase();
          if (key === "SELF_PICKUP_FEE" || name.includes("self pickup")) {
            return isSelfPickup;
          }
          if (key === "ADVANCE_BOOKING_FEE" || name.includes("advance booking")) {
            return isAdvanceBooking;
          }
          if (key === "COD_FEE" || name.includes("cash on delivery") || name.includes("cod")) {
            return isCod;
          }
          return true;
        })
        .map((c: any) => ({
          id: String(c.id || c.name || Math.random()),
          key: String(c.key || ""),
          name: String(c.name || "Fee"),
          amount: Number(c.amount || 0),
        }));
    }

    return [];
  }, [
    configuredFees,
    summary?.additional_charges,
    isSelfPickup,
    isAdvanceBooking,
    isCod,
    isOnline,
    subtotal,
    uniqueVendorIds.size,
    deliveryDistanceKm,
  ]);

  const additionalChargesTotal = computedCharges.reduce(
    (sum: number, c: any) => sum + Number(c.amount),
    0,
  );
  const totalExtraCharges = displayDeliveryFee + displayTax + additionalChargesTotal;
  const calculatedTotal = Math.max(
    0,
    subtotal + displayDeliveryFee + displayTax + additionalChargesTotal - discount,
  );
  // Authoritative server-calculated total ensures zero discrepancy between Checkout UI and Razorpay Gateway
  const finalOrderTotal =
    summary?.total && displayDeliveryFee === Number(summary.delivery_fee ?? 0)
      ? Number(summary.total)
      : Math.round(calculatedTotal * 100) / 100;
  const isAdvanceSelected =
    paymentType === "ADVANCE" && selectedOptionObj.advancePaymentEnabled && payment !== "cod";
  const advancePct = selectedOptionObj.advancePct || 20;
  const upfrontPaymentAmount = isAdvanceSelected
    ? advancePct <= 0 || advancePct >= 100
      ? finalOrderTotal
      : Math.max(1, Math.round(finalOrderTotal * (advancePct / 100) * 100) / 100)
    : payment === "cod"
      ? 0
      : finalOrderTotal;
  const balanceDue = Math.max(0, finalOrderTotal - (payment === "cod" ? 0 : upfrontPaymentAmount));

  const optionMinOrder = selectedOptionObj.minOrder || 0;
  const isMinOrderMet = optionMinOrder <= 0 || subtotal >= optionMinOrder;
  const deficitAmount = Math.max(0, optionMinOrder - subtotal);

  // Filter available payment methods based on selected delivery option
  const availablePayments = PAYMENTS.filter((p) => {
    if (p.v === "cod") {
      return selectedOptionObj.codEnabled;
    } else {
      return selectedOptionObj.onlinePaymentEnabled;
    }
  });

  return (
    <div className="min-h-screen bg-background pb-32 md:pb-16">
      <AppHeader title="Checkout" subtitle="Confirm your order" />

      <main className="mx-auto max-w-6xl px-4 md:px-6 lg:px-8 pt-4 md:pt-8 space-y-6">
        <div className="md:grid md:grid-cols-[1fr_380px] md:gap-6 lg:gap-8">
          <div className="space-y-4">
            {/* Store & Estimated Delivery Time Header */}
            <section className="rounded-3xl bg-card border p-5 shadow-soft">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3.5">
                <div className="flex items-center gap-3">
                  <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-bold border border-emerald-500/20">
                    <Store className="h-6 w-6" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="font-display text-base font-bold text-foreground truncate">
                        {isConsolidatedDelivery ? `${uniqueVendorIds.size} Stores` : vendorName}
                      </h2>
                      {isConsolidatedDelivery ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wider text-blue-800 bg-blue-100 dark:bg-blue-950 dark:text-blue-300 px-2 py-0.5 rounded-full border border-blue-300 dark:border-blue-800">
                          📦 Combined Order
                        </span>
                      ) : (
                        <span
                          className={`inline-flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full border ${
                            isStoreOpen
                              ? "text-emerald-800 bg-emerald-100 dark:bg-emerald-950 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800"
                              : "text-rose-800 bg-rose-100 dark:bg-rose-950 dark:text-rose-300 border-rose-300 dark:border-rose-800"
                          }`}
                        >
                          {isStoreOpen ? "🟢 Open" : "🔴 Closed"}
                        </span>
                      )}
                    </div>
                    {isConsolidatedDelivery ? (
                      <p className="text-xs text-muted-foreground truncate mt-0.5">
                        {summary?.groups?.map((g: any) => g.vendor_name).join(", ") ||
                          "Multiple vendors"}
                      </p>
                    ) : vendorAddress ? (
                      <p className="text-xs text-muted-foreground truncate mt-0.5">
                        {vendorAddress}
                      </p>
                    ) : null}
                  </div>
                </div>

                <div className="flex items-center gap-2 rounded-2xl bg-muted/60 p-2.5 px-3.5 border border-border/50 text-xs self-start sm:self-auto">
                  <Clock className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <div>
                    <span className="text-[10px] text-muted-foreground uppercase font-bold block leading-none">
                      Option Time
                    </span>
                    <span className="font-bold text-foreground">
                      {selectedOptionObj.eta || vendorEta}
                    </span>
                  </div>
                </div>
              </div>

              {!isConsolidatedDelivery && !isStoreOpen && (
                <div className="mt-4 p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-800 dark:text-rose-200 text-xs font-semibold flex items-center gap-2.5">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
                  <span>
                    {(vendorData as any)?.store_availability?.displayMessage ||
                      ((vendorData as any)?.store_availability?.nextOpenTime
                        ? `This store is currently closed. Opens at ${(vendorData as any).store_availability.nextOpenTime}.`
                        : "This store is currently closed and not accepting orders right now.")}
                  </span>
                </div>
              )}
            </section>

            {/* Delivery Address */}
            <section className="rounded-3xl bg-card border p-5 shadow-soft">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-base font-bold">Delivery Address</h2>
                <button
                  onClick={() => setAddressModalOpen(true)}
                  className="inline-flex items-center gap-1 text-xs font-bold text-primary hover:underline"
                >
                  <Plus className="h-3.5 w-3.5" /> Add New
                </button>
              </div>

              <div className="mt-3 space-y-2">
                {addresses.length === 0 ? (
                  <div className="text-center py-6 border border-dashed rounded-2xl p-4 bg-muted/30">
                    <p className="text-xs text-muted-foreground">No saved addresses found.</p>
                    <button
                      onClick={() => setAddressModalOpen(true)}
                      className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-primary px-3 py-1.5 rounded-xl bg-primary/10 hover:bg-primary/20 transition-colors"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add Address
                    </button>
                  </div>
                ) : (
                  addresses.map((a: any) => {
                    const active = selectedAddress?.id === a.id;
                    return (
                      <div
                        key={a.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => setSelectedAddressId(a.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelectedAddressId(a.id);
                          }
                        }}
                        className={`w-full flex items-start gap-3 rounded-2xl border p-3.5 text-left transition-all cursor-pointer ${active
                            ? "border-primary bg-emerald-50/50 dark:bg-emerald-950/20 shadow-xs"
                            : "border-border hover:border-primary/40 bg-card"
                          }`}
                      >
                        <span
                          className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-xl ${active
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-foreground"
                            }`}
                        >
                          <MapPin className="h-3.5 w-3.5" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold capitalize text-foreground">
                              {a.type || "Home"}
                            </span>
                            {a.is_default && (
                              <span className="text-[9.5px] font-extrabold uppercase px-1.5 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300">
                                Default
                              </span>
                            )}
                            {a.latitude && a.longitude && Number(a.latitude) > 5 && Number(a.longitude) > 60 ? (
                              <span className="text-[9.5px] font-extrabold px-1.5 py-0.5 rounded-md bg-emerald-500/20 text-emerald-800 dark:text-emerald-300 flex items-center gap-0.5">
                                <MapPin className="h-2.5 w-2.5" /> GPS Pinned
                              </span>
                            ) : (
                              <span className="text-[9.5px] font-extrabold px-1.5 py-0.5 rounded-md bg-amber-500/20 text-amber-800 dark:text-amber-300 flex items-center gap-0.5">
                                <AlertTriangle className="h-2.5 w-2.5 text-amber-600" /> Pin Required
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                            {a.line1}, {a.city}, {a.pincode}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0 mt-0.5">
                          <button
                            type="button"
                            aria-label="Delete address"
                            title="Delete address"
                            disabled={deletingAddrId === a.id}
                            onClick={async (e) => {
                              e.stopPropagation();
                              if (deletingAddrId) return;
                              setDeletingAddrId(a.id);
                              try {
                                await deleteAddress(a.id);
                                if (selectedAddressId === a.id) {
                                  const remaining = addresses.find((x: any) => x.id !== a.id);
                                  setSelectedAddressId(remaining?.id ?? "");
                                }
                                toast.success("Address deleted");
                              } catch (err: any) {
                                toast.error(err?.message || "Failed to delete address");
                              } finally {
                                setDeletingAddrId(null);
                              }
                            }}
                            className="h-7 w-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-rose-600 hover:bg-rose-500/10 transition-colors disabled:opacity-50"
                          >
                            {deletingAddrId === a.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                          </button>
                          <span
                            className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border ${active ? "border-primary bg-primary" : "border-border"
                              }`}
                          >
                            {active && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}

                {/* 📍 Compulsory Location Pin Warning */}
                {!isSelfPickup && selectedAddress && !(selectedAddress.latitude && selectedAddress.longitude && Number(selectedAddress.latitude) > 5 && Number(selectedAddress.longitude) > 60) && (
                  <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-950 dark:text-amber-200 space-y-2 mt-2 animate-in fade-in">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-bold text-xs">
                        <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                        <span>GPS Pin Required for Delivery</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingAddress(selectedAddress);
                          setAddressModalOpen(true);
                        }}
                        className="text-xs font-bold text-primary underline hover:text-primary/80"
                      >
                        Pin Location Now
                      </button>
                    </div>
                    <p className="text-[11px] text-muted-foreground leading-normal">
                      Your selected delivery address does not have GPS coordinates. Pinning your exact location is mandatory so the delivery rider can navigate straight to your doorstep.
                    </p>
                  </div>
                )}

                {/* 📍 Out of Delivery Radius Geo-Fence Warning */}
                {isOutOfDeliveryRadius && selectedAddress && (
                  <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-950 dark:text-amber-200 space-y-2.5 mt-2 animate-in fade-in">
                    <div className="flex items-center gap-2 font-bold text-xs">
                      <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                      <span>
                        {isCityMismatch
                          ? `Different City: Store is in ${vendorCityName}`
                          : deliveryDistanceKm !== null
                            ? `Address Out of Delivery Zone (${deliveryDistanceKm} km away)`
                            : "Address Out of Delivery Zone"}
                      </span>
                    </div>
                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                      {vendorName} currently delivers within a maximum of{" "}
                      <strong className="text-foreground">{vendorDeliveryRadius} km</strong> in{" "}
                      <strong className="text-foreground">{vendorCityName}</strong>. Your selected address in{" "}
                      <strong className="text-foreground">
                        {selectedAddress.city || selectedAddress.area || "selected location"}
                      </strong>{" "}
                      is outside the store&apos;s service area.
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setAddressModalOpen(true)}
                        className="text-xs font-bold px-3 py-1 rounded-xl bg-card border border-border hover:bg-muted text-foreground transition-colors"
                      >
                        Change Delivery Address
                      </button>
                      {selfPickupConfig.enabled && (
                        <button
                          type="button"
                          onClick={() => setSelectedOptionId("self_pickup")}
                          className="text-xs font-bold px-3 py-1 rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 transition-colors"
                        >
                          Switch to Self Pickup
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* Multi-Store Live Network Status Badge */}
            <MultiStoreLiveBadge />

            {/* Delivery Options */}
            <section className="rounded-3xl bg-card border p-5 shadow-soft">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h2 className="font-display text-base font-bold">
                    Delivery &amp; Pickup Options
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    {isConsolidatedDelivery
                      ? "VegaMart handles all store pickups for you"
                      : "Select how you want to receive your order"}
                  </p>
                </div>
                <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-950 px-2.5 py-1 rounded-full border border-emerald-200 dark:border-emerald-800">
                  {effectiveOptions.length} available
                </span>
              </div>

              {/* Multi-store consolidated delivery info banner */}
              {isConsolidatedDelivery && (
                <div className="mb-3 flex items-start gap-2.5 p-3.5 rounded-2xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/50 text-xs text-blue-900 dark:text-blue-200 animate-in fade-in">
                  <span className="text-lg shrink-0 mt-[-1px]">📦</span>
                  <div>
                    <strong>Multi-store order — Single delivery charge!</strong>
                    <p className="mt-0.5 text-[11px] text-blue-700 dark:text-blue-300 leading-relaxed">
                      Your cart has items from {uniqueVendorIds.size} different stores. A VegaMart
                      rider will pick up from all stores and deliver everything together with just
                      one delivery fee
                      {consolidatedDeliveryFee === 0
                        ? " (Free!)"
                        : ` of ₹${consolidatedDeliveryFee}`}
                      .
                    </p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {effectiveOptions.map((opt) => {
                  const active = selectedOptionObj.id === opt.id;
                  const meetsMin = opt.minOrder <= 0 || subtotal >= opt.minOrder;

                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setSelectedOptionId(opt.id)}
                      className={`relative flex flex-col justify-between rounded-2xl border p-3.5 text-left transition-all ${active
                          ? "border-primary bg-emerald-50/50 dark:bg-emerald-950/20 shadow-xs ring-2 ring-primary/20"
                          : "border-border hover:border-primary/40 bg-card"
                        } ${!meetsMin ? "opacity-90" : ""}`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span className="text-xl shrink-0">{opt.icon}</span>
                        <div className="flex items-center gap-1 flex-wrap justify-end">
                          {opt.eta && (
                            <span className="text-[9.5px] font-extrabold px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 flex items-center gap-1">
                              <Clock className="h-2.5 w-2.5" /> {opt.eta}
                            </span>
                          )}
                          {opt.minOrder > 0 && (
                            <span
                              className={`text-[9.5px] font-bold px-1.5 py-0.5 rounded-md ${meetsMin
                                  ? "bg-muted text-muted-foreground"
                                  : "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
                                }`}
                            >
                              Min ₹{opt.minOrder}
                            </span>
                          )}
                          {opt.fee === 0 && (
                            <span className="text-[9.5px] font-bold px-1.5 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                              Free Delivery
                            </span>
                          )}
                        </div>
                      </div>

                      <div>
                        <div className="text-xs font-bold leading-tight text-foreground">
                          {opt.label}
                        </div>
                        <div className="text-[10.5px] text-muted-foreground leading-tight mt-0.5">
                          {opt.desc}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Payment Method & Type Controls */}
            <section className="rounded-3xl bg-card border p-5 shadow-soft space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-display text-base font-bold">Payment Method &amp; Type</h2>
                  <p className="text-xs text-muted-foreground">
                    Configured independently for {selectedOptionObj.label}
                  </p>
                </div>
              </div>

              {/* 1. Payment Type Selector: Full Payment vs Advance Payment */}
              {selectedOptionObj.fullPaymentEnabled && selectedOptionObj.advancePaymentEnabled ? (
                <div className="rounded-2xl bg-muted/40 border p-3.5 space-y-2.5">
                  <Label className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <CreditCard className="h-3.5 w-3.5 text-primary" /> Choose Payment Type
                  </Label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {/* Full Payment Option */}
                    <button
                      type="button"
                      onClick={() => setPaymentType("FULL")}
                      className={`flex flex-col rounded-xl border p-3 text-left transition-all ${paymentType === "FULL"
                          ? "border-primary bg-primary/10 shadow-xs ring-2 ring-primary/20"
                          : "border-border hover:border-primary/40 bg-card"
                        }`}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-xs font-bold text-foreground">
                          💯 Full Payment (100%)
                        </span>
                        <span
                          className={`grid h-4 w-4 place-items-center rounded-full border ${paymentType === "FULL" ? "border-primary bg-primary" : "border-border"}`}
                        >
                          {paymentType === "FULL" && (
                            <span className="h-1.5 w-1.5 rounded-full bg-white" />
                          )}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Pay total ₹{finalOrderTotal.toFixed(2)} right now.
                      </p>
                    </button>

                    {/* Advance Payment Option */}
                    <button
                      type="button"
                      onClick={() => setPaymentType("ADVANCE")}
                      className={`flex flex-col rounded-xl border p-3 text-left transition-all ${paymentType === "ADVANCE"
                          ? "border-purple-600 bg-purple-500/10 shadow-xs ring-2 ring-purple-500/20"
                          : "border-border hover:border-purple-500/40 bg-card"
                        }`}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-xs font-bold text-foreground">
                          ⏳ Advance ({advancePct}%)
                        </span>
                        <span
                          className={`grid h-4 w-4 place-items-center rounded-full border ${paymentType === "ADVANCE" ? "border-purple-600 bg-purple-600" : "border-border"}`}
                        >
                          {paymentType === "ADVANCE" && (
                            <span className="h-1.5 w-1.5 rounded-full bg-white" />
                          )}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Pay ₹{(finalOrderTotal * (advancePct / 100)).toFixed(2)} now, ₹
                        {(finalOrderTotal - finalOrderTotal * (advancePct / 100)).toFixed(2)} on
                        arrival.
                      </p>
                    </button>
                  </div>
                </div>
              ) : selectedOptionObj.advancePaymentEnabled ? (
                <div className="flex items-center gap-2.5 p-3 rounded-2xl bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-900/50 text-xs text-purple-900 dark:text-purple-200">
                  <Percent className="h-4 w-4 text-purple-600 shrink-0" />
                  <div>
                    <strong>Advance Payment Required ({advancePct}%):</strong> Store requires an
                    upfront token payment of {advancePct}% for {selectedOptionObj.label}.
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2.5 p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/50 text-xs text-emerald-900 dark:text-emerald-200">
                  <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
                  <div>
                    <strong>Full Payment (100%):</strong> Total order value is paid upfront or via
                    cash on delivery.
                  </div>
                </div>
              )}

              {/* 2. Payment Method Selector */}
              {availablePayments.length === 0 ? (
                <div className="p-4 rounded-2xl bg-destructive/10 border border-destructive/20 text-xs text-destructive flex items-center gap-2">
                  <span>⚠️</span>
                  <span>
                    No payment methods are enabled by the vendor for {selectedOptionObj.label}.
                    Please select another delivery option.
                  </span>
                </div>
              ) : (
                <div className="space-y-2">
                  {availablePayments.map((p) => {
                    const active = payment === p.v;
                    const Icon = p.icon;
                    return (
                      <button
                        key={p.v}
                        type="button"
                        onClick={() => setPayment(p.v)}
                        className={`w-full flex items-center gap-3 rounded-2xl border p-3 text-left transition-all ${active
                            ? "border-primary bg-emerald-50/50 dark:bg-emerald-950/20 shadow-xs"
                            : "border-border hover:border-primary/40 bg-card"
                          }`}
                      >
                        <span
                          className={`grid h-9 w-9 place-items-center rounded-xl ${active
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-foreground"
                            }`}
                        >
                          <Icon className="h-4 w-4" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-bold text-foreground">{p.label}</div>
                          <div className="text-[11px] text-muted-foreground">{p.desc}</div>
                        </div>
                        <span
                          className={`grid h-5 w-5 place-items-center rounded-full border ${active ? "border-primary bg-primary" : "border-border"
                            }`}
                        >
                          {active && <span className="h-2 w-2 rounded-full bg-white" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Offers For You */}
            <section className="rounded-3xl bg-card border p-5 shadow-soft">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <Tag className="h-5 w-5 text-emerald-600" />
                  <h2 className="font-display text-base font-bold">Offers &amp; Benefits</h2>
                </div>
                {appliedCoupon && (
                  <span className="text-[11px] font-bold text-emerald-700 bg-emerald-100/70 dark:bg-emerald-950 dark:text-emerald-300 px-2 py-0.5 rounded-full">
                    1 Active Offer
                  </span>
                )}
              </div>

              {!appliedCoupon ? (
                <>
                  <div className="flex gap-2 mb-4">
                    <input
                      type="text"
                      placeholder="Enter coupon code"
                      value={couponInput}
                      onChange={(e) => setCouponInput(e.target.value.toUpperCase().trim())}
                      onKeyDown={async (e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          if (!couponInput.trim() || isApplyingCoupon) return;
                          setIsApplyingCoupon(true);
                          try {
                            const res = await applyCoupon(couponInput);
                            if (res.success) {
                              toast.success(res.message);
                              setCouponInput("");
                            } else {
                              toast.error(res.message);
                            }
                          } finally {
                            setIsApplyingCoupon(false);
                          }
                        }
                      }}
                      className="flex-1 rounded-2xl border bg-muted/40 px-3.5 py-2.5 text-sm uppercase focus:outline-none focus:ring-2 focus:ring-emerald-500/50 font-bold tracking-wider"
                    />
                    <button
                      type="button"
                      disabled={!couponInput.trim() || isApplyingCoupon}
                      onClick={async () => {
                        if (!couponInput.trim()) return;
                        setIsApplyingCoupon(true);
                        try {
                          const res = await applyCoupon(couponInput);
                          if (res.success) {
                            toast.success(res.message);
                            setCouponInput("");
                          } else {
                            toast.error(res.message);
                          }
                        } finally {
                          setIsApplyingCoupon(false);
                        }
                      }}
                      className="rounded-2xl bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50 transition-all active:scale-95 shrink-0"
                    >
                      {isApplyingCoupon ? "Applying..." : "Apply"}
                    </button>
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2">
                      Available Offers
                    </div>
                    <div className="flex gap-2.5 overflow-x-auto pb-2 hide-scrollbar">
                      {AVAILABLE_OFFERS.length === 0 && (
                        <div className="text-[11px] text-muted-foreground py-2">
                          No promotional offers available right now.
                        </div>
                      )}
                      {AVAILABLE_OFFERS.map((offer: any) => {
                        const minOrder = Number(offer.min_order_value || 0);
                        const isEligible = minOrder === 0 || subtotal >= minOrder;
                        const shortfall = minOrder - subtotal;
                        const offerType = String(offer.type || "").toUpperCase();
                        const offerVal = Number(offer.value || 0);
                        const offerMaxDisc = offer.max_discount ? Number(offer.max_discount) : null;

                        const displayDesc = offer.desc || (
                          offerType === "PERCENTAGE"
                            ? `${offerVal}% OFF${offerMaxDisc ? ` (up to ₹${offerMaxDisc})` : ""}`
                            : offerType === "FIXED"
                              ? `Flat ₹${offerVal} OFF`
                              : "Free Delivery"
                        );

                        return (
                          <div
                            key={offer.code}
                            className={`shrink-0 flex flex-col justify-between rounded-2xl border border-dashed p-3 text-left transition-all w-36 ${
                              isEligible
                                ? "border-emerald-500/60 bg-emerald-50/60 dark:bg-emerald-950/30"
                                : "border-border bg-muted/30 opacity-75"
                            }`}
                          >
                            <div className="space-y-1">
                              <div className="font-mono font-black text-emerald-700 dark:text-emerald-300 text-xs bg-emerald-100 dark:bg-emerald-900/60 px-2 py-0.5 rounded-lg inline-block">
                                {offer.code}
                              </div>
                              <div className="text-[11px] font-bold text-foreground leading-tight">
                                {displayDesc}
                              </div>
                              {minOrder > 0 && (
                                <div
                                  className={`text-[9.5px] font-medium leading-tight ${
                                    isEligible
                                      ? "text-emerald-600 dark:text-emerald-400"
                                      : "text-amber-600 dark:text-amber-400"
                                  }`}
                                >
                                  {isEligible
                                    ? `On orders > ₹${minOrder}`
                                    : `Add ₹${shortfall.toFixed(0)} more`}
                                </div>
                              )}
                            </div>

                            <button
                              type="button"
                              disabled={isApplyingCoupon}
                              onClick={async () => {
                                if (!isEligible) {
                                  toast.warning(
                                    `Add ₹${shortfall.toFixed(0)} more to your cart to use ${offer.code}.`
                                  );
                                  return;
                                }
                                setIsApplyingCoupon(true);
                                try {
                                  const res = await applyCoupon(offer.code);
                                  if (res.success) toast.success(res.message);
                                  else toast.error(res.message);
                                } finally {
                                  setIsApplyingCoupon(false);
                                }
                              }}
                              className={`mt-2.5 w-full py-1 px-2 rounded-xl text-[10.5px] font-bold transition-all text-center ${
                                isEligible
                                  ? "bg-emerald-600 text-white hover:bg-emerald-700 active:scale-95 shadow-sm"
                                  : "bg-muted text-muted-foreground hover:bg-muted/80"
                              }`}
                            >
                              {isApplyingCoupon ? "..." : isEligible ? "Apply" : `Min ₹${minOrder}`}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </>
              ) : (
                <div className="flex items-center justify-between rounded-2xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/40 p-3.5 shadow-sm">
                  <div className="flex items-center gap-2.5">
                    <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-emerald-600 text-white shadow-sm">
                      <CheckCircle2 className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-black text-emerald-800 dark:text-emerald-200 uppercase tracking-wider">
                          {appliedCoupon} APPLIED
                        </span>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-200/70 dark:bg-emerald-900 text-emerald-800 dark:text-emerald-200">
                          {isFreeDelivery ? "FREE DELIVERY" : "DISCOUNT"}
                        </span>
                      </div>
                      <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 mt-0.5">
                        {isFreeDelivery
                          ? `Free delivery unlocked!${originalDeliveryFee > 0 ? ` (Saved ₹${originalDeliveryFee.toFixed(2)})` : ""}`
                          : `You saved ₹${discount.toFixed(2)} on this order`}
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      removeCoupon();
                      toast.info("Coupon removed");
                    }}
                    className="text-xs font-bold text-rose-600 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40 px-3 py-1.5 rounded-xl border border-rose-200 dark:border-rose-900 transition-colors"
                    aria-label="Remove coupon"
                  >
                    Remove
                  </button>
                </div>
              )}
            </section>
          </div>

          {/* Bill Summary */}
          <aside>
            <section className="rounded-3xl bg-card border p-5 shadow-soft md:sticky md:top-24 space-y-3">
              <h2 className="font-display text-base font-bold">Bill Summary</h2>

              <div className="flex items-center justify-between text-xs bg-emerald-500/10 border border-emerald-500/20 p-2.5 rounded-2xl">
                <span className="flex items-center gap-1.5 font-bold text-emerald-900 dark:text-emerald-200">
                  <Clock className="h-3.5 w-3.5 text-emerald-600" /> Estimated Time:
                </span>
                <span className="font-extrabold text-emerald-700 dark:text-emerald-300 text-xs">
                  {selectedOptionObj.eta || vendorEta}
                </span>
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-muted-foreground">Item Subtotal</span>
                  <span className="font-semibold tabular-nums">₹{formatAmount(subtotal, 2)}</span>
                </div>

                {/* Collapsible Dropdown for Taxes, Delivery & Extra Charges */}
                <div className="rounded-2xl border border-border/70 bg-muted/20 overflow-hidden transition-all duration-200">
                  <button
                    type="button"
                    onClick={() => setShowChargesDropdown((prev) => !prev)}
                    className="w-full flex items-center justify-between p-2.5 text-left text-xs hover:bg-muted/40 transition-colors focus:outline-none"
                    aria-expanded={showChargesDropdown}
                  >
                    <div className="flex items-center gap-1.5 font-medium">
                      <span>Taxes &amp; Other Charges</span>
                      <span className="text-[10px] text-muted-foreground font-normal">
                        ({1 + (displayDeliveryFee > 0 ? 1 : 0) + computedCharges.length} items)
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 font-semibold tabular-nums">
                      {showChargesDropdown ? (
                        <span>
                          {totalExtraCharges === 0 ? "FREE" : `₹${formatAmount(totalExtraCharges, 2)}`}
                        </span>
                      ) : (
                        <span className="text-[11px] font-normal text-muted-foreground">
                          View details
                        </span>
                      )}
                      <ChevronDown
                        className={`h-3.5 w-3.5 text-muted-foreground transition-transform duration-200 ${
                          showChargesDropdown ? "rotate-180 text-foreground" : ""
                        }`}
                      />
                    </div>
                  </button>

                  {showChargesDropdown && (
                    <div className="px-3 pb-3 pt-1 border-t border-border/40 space-y-2 text-xs animate-in fade-in-50 duration-150">
                      <div className="flex justify-between text-muted-foreground">
                        <span>Delivery Fee</span>
                        <span className="font-medium text-foreground tabular-nums">
                          {isFreeDelivery && originalDeliveryFee > 0 ? (
                            <>
                              <span className="line-through text-muted-foreground mr-1.5">
                                ₹{originalDeliveryFee.toFixed(2)}
                              </span>
                              <span className="text-emerald-600 font-bold">FREE</span>
                            </>
                          ) : displayDeliveryFee === 0 ? (
                            <span className="text-emerald-600 font-bold">FREE</span>
                          ) : (
                            `₹${displayDeliveryFee.toFixed(2)}`
                          )}
                        </span>
                      </div>
                      <div className="flex justify-between text-muted-foreground">
                        <span>Taxes &amp; Charges (GST)</span>
                        <span className="font-medium text-foreground tabular-nums">
                          ₹{displayTax.toFixed(2)}
                        </span>
                      </div>
                      {computedCharges.map((charge: { id: string; name: string; amount: number }) => (
                        <div key={charge.id} className="flex justify-between text-muted-foreground">
                          <span>{charge.name}</span>
                          <span className="font-medium text-foreground tabular-nums">
                            ₹{Number(charge.amount).toFixed(2)}
                          </span>
                        </div>
                      ))}
                      <div className="pt-2 border-t border-border/40 flex justify-between font-semibold text-foreground">
                        <span>Total Taxes &amp; Other Charges</span>
                        <span className="tabular-nums">
                          {totalExtraCharges === 0 ? "FREE" : `₹${formatAmount(totalExtraCharges, 2)}`}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {isFreeDelivery && originalDeliveryFee > 0 && (
                  <div className="flex justify-between items-center text-emerald-700 dark:text-emerald-300 font-semibold py-0.5">
                    <span className="flex items-center gap-1">
                      <Tag className="h-3 w-3" /> Delivery Waived ({appliedCoupon})
                    </span>
                    <span className="font-bold">-₹{originalDeliveryFee.toFixed(2)}</span>
                  </div>
                )}
                {discount > 0 && (
                  <div className="flex justify-between items-center text-emerald-700 dark:text-emerald-300 font-semibold py-0.5">
                    <span className="flex items-center gap-1">
                      <Tag className="h-3 w-3" /> Coupon Discount ({appliedCoupon})
                    </span>
                    <span className="font-bold">-₹{formatAmount(discount, 2)}</span>
                  </div>
                )}
              </div>

              <div className="pt-3 border-t space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-display text-sm font-bold">Total Order Value</span>
                  <span className="font-display text-sm font-bold tabular-nums">
                    ₹{formatAmount(finalOrderTotal, 2)}
                  </span>
                </div>

                {/* Advance vs Remaining Breakdown */}
                {isAdvanceSelected && (
                  <>
                    <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400">
                      <span className="text-xs font-semibold">{advancePct}% Advance (Online)</span>
                      <span className="text-xs font-bold tabular-nums">
                        ₹{upfrontPaymentAmount.toFixed(2)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-muted-foreground">
                      <span className="text-xs font-medium">Balance due on delivery/pickup</span>
                      <span className="text-xs font-medium tabular-nums">
                        ₹{balanceDue.toFixed(2)}
                      </span>
                    </div>
                  </>
                )}

                <div className="flex items-center justify-between pt-1">
                  <span className="font-display text-sm font-bold">
                    {isAdvanceSelected
                      ? "To Pay Now"
                      : payment === "cod"
                        ? "Pay on Delivery/Pickup"
                        : "Total Payable"}
                  </span>
                  <span className="font-display text-xl font-bold tabular-nums text-primary">
                    ₹{(payment === "cod" ? finalOrderTotal : upfrontPaymentAmount).toFixed(2)}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 text-[10.5px] text-muted-foreground bg-muted p-2.5 rounded-2xl">
                <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
                Verified &amp; Protected by Razorpay 256-bit SSL
              </div>

              {!isStoreOpen ? (
                <div className="hidden md:block text-center p-3 rounded-2xl bg-destructive/10 text-destructive text-xs font-bold border border-destructive/20">
                  Store is currently closed — ordering disabled
                </div>
              ) : !isMinOrderMet ? (
                <div className="hidden md:block text-center p-3 rounded-2xl bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 text-xs font-bold border border-amber-300 dark:border-amber-800">
                  Add ₹{deficitAmount.toFixed(2)} more for {selectedOptionObj.label}
                </div>
              ) : isOutOfDeliveryRadius ? (
                <div className="hidden md:block text-center p-3 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-950 dark:text-amber-200 text-xs font-bold space-y-1">
                  <div>Out of Delivery Range ({deliveryDistanceKm} km)</div>
                  <div className="text-[10px] font-normal text-muted-foreground">
                    Store limit: {vendorDeliveryRadius} km ({vendorCityName})
                  </div>
                </div>
              ) : availablePayments.length === 0 ? (
                <div className="hidden md:block text-center p-3 rounded-2xl bg-destructive/10 text-destructive text-xs font-bold border border-destructive/20">
                  Payment unavailable for this delivery option
                </div>
              ) : (
                <button
                  onClick={handlePlaceOrder}
                  disabled={
                    createOrderMutation.isPending ||
                    isProcessingPayment ||
                    items.length === 0 ||
                    isOutOfDeliveryRadius ||
                    !isStoreOpen
                  }
                  className="hidden md:flex w-full items-center justify-center gap-2 rounded-2xl bg-primary text-primary-foreground font-bold text-sm h-12 shadow-md hover:bg-primary/90 transition-colors disabled:opacity-50"
                >
                  {createOrderMutation.isPending || isProcessingPayment ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <>
                      {isAdvanceSelected
                        ? `Pay ₹${upfrontPaymentAmount.toFixed(2)} Advance & Place Order`
                        : payment === "cod"
                          ? "Place Order (Cash on Delivery)"
                          : `Pay ₹${finalOrderTotal.toFixed(2)} & Place Order`}{" "}
                      <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </button>
              )}
            </section>
          </aside>
        </div>
      </main>

      {/* Sticky Mobile Checkout Bar */}
      <div
        className="md:hidden fixed inset-x-0 z-40 pointer-events-none"
        style={{ bottom: "calc(80px + env(safe-area-inset-bottom))" }}
      >
        <div className="mx-auto max-w-md px-4">
          <div className="pointer-events-auto flex items-center gap-3 rounded-3xl bg-primary text-primary-foreground p-2 pl-5 shadow-glow">
            <div className="flex-1 min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-wider opacity-80">
                {isAdvanceSelected
                  ? `Pay Now (${advancePct}%)`
                  : payment === "cod"
                    ? "Due on Delivery"
                    : "Total Payable"}
              </div>
              <div className="font-display text-lg font-bold leading-none tabular-nums">
                ₹{(payment === "cod" ? finalOrderTotal : upfrontPaymentAmount).toFixed(2)}
              </div>
            </div>
            {!isStoreOpen ? (
              <div className="text-center bg-rose-600 text-white font-bold text-[11px] px-3.5 py-2.5 rounded-2xl shadow-xs">
                Store Closed
              </div>
            ) : !isMinOrderMet ? (
              <div className="text-center bg-amber-400 text-amber-950 font-bold text-[11px] px-3 py-2 rounded-2xl shadow-xs">
                Min ₹{optionMinOrder} Req.
              </div>
            ) : isOutOfDeliveryRadius ? (
              <div className="text-center bg-amber-400 text-amber-950 font-bold text-[11px] px-3 py-2 rounded-2xl shadow-xs">
                Out of Range ({deliveryDistanceKm}km)
              </div>
            ) : availablePayments.length === 0 ? (
              <div className="text-center bg-destructive text-destructive-foreground font-bold text-[11px] px-3 py-2 rounded-2xl">
                Unavailable
              </div>
            ) : (
              <button
                onClick={handlePlaceOrder}
                disabled={
                  createOrderMutation.isPending ||
                  isProcessingPayment ||
                  items.length === 0 ||
                  isOutOfDeliveryRadius ||
                  !isStoreOpen
                }
                className="inline-flex items-center gap-2 rounded-2xl bg-white text-emerald-900 font-bold text-xs h-11 px-4 shadow-xs hover:bg-emerald-50 disabled:opacity-50"
              >
                {createOrderMutation.isPending || isProcessingPayment ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <>
                    {isAdvanceSelected
                      ? `Pay ₹${upfrontPaymentAmount.toFixed(2)} Advance`
                      : payment === "cod"
                        ? "Place Order (COD)"
                        : "Place Order"}{" "}
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>

      <AddressModal
        open={addressModalOpen}
        onClose={() => {
          setAddressModalOpen(false);
          setEditingAddress(null);
        }}
        onSave={(data) => createAddressMutation.mutateAsync(data)}
        initialData={editingAddress}
      />

      <PaymentFailureModal
        isOpen={failureModalOpen}
        onClose={() => setFailureModalOpen(false)}
        orders={pendingFailedOrders}
        totalAmount={finalOrderTotal}
        errorMessage={paymentFailureReason}
        onRetryRazorpay={handleRetryRazorpayFlow}
        onSwitchToCod={() => {
          setFailureModalOpen(false);
          setPayment("cod");
          toast.info("Switched to Cash on Delivery. Placing order...");
          const payload = {
            address_id: selectedAddress?.id || "",
            payment_method: "cod",
            delivery_slot: selectedOptionId,
            payment_type: paymentType,
            coupon_code: appliedCoupon || undefined,
            items: items.map((i) => ({
              product_id: i.product.id,
              quantity: i.quantity,
              selected_unit: i.selectedVariant || i.product.unit || "unit",
            })),
          };
          createOrderMutation.mutate(payload);
        }}
      />
    </div>
  );
}
