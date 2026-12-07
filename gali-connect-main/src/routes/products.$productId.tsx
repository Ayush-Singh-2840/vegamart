import { createFileRoute, Link, notFound, useNavigate } from "@tanstack/react-router";
import { useMemo, useState, useEffect } from "react";
import {
  Heart,
  Share2,
  Star,
  Minus,
  Plus,
  ShieldCheck,
  Truck,
  MapPin,
  ArrowLeft,
  ArrowRight,
  MessageSquare,
  PlayCircle,
  AlertTriangle,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, WS_BASE_URL } from "@/lib/api";
import { toast } from "sonner";
import type { Product, Vendor } from "@/types";
import { useCart } from "@/context/cart-context";
import { useAuth } from "@/context/auth-context";
import { useWishlist } from "@/context/wishlist-context";
import { useLocation } from "@/hooks/use-location";
import { checkProductDeliverability } from "@/lib/deliverability";
import { formatAmount } from "@/lib/format";
import { ReviewModal } from "@/components/marketplace/review-modal";

export const Route = createFileRoute("/products/$productId")({
  loader: async ({ params }) => {
    console.log('Loading product:', params.productId);
    const res = await api.get<Product>(`/products/${params.productId}`);
    console.log('Product API response:', res);
    if (!res.success || !res.data) {
      console.log('Product not found or API failed');
      throw notFound();
    }
    return { product: res.data };
  },
  head: ({ loaderData }) => {
    const p = loaderData?.product;
    return {
      meta: [
        { title: p ? `${p.name} — Vegamart` : "Product" },
        {
          name: "description",
          content: p ? `${p.name} · ${p.unit} at ₹${p.price}. Fresh from your local vendor.` : "",
        },
        { property: "og:image", content: p?.images?.[0]?.url ?? "" },
      ],
    };
  },
  component: ProductDetail,
  notFoundComponent: () => (
    <div className="min-h-screen grid place-items-center bg-background">
      <div className="text-center">
        <h1 className="font-display text-2xl font-bold">Product not found</h1>
        <Link
          to="/vendors"
          className="mt-4 inline-flex rounded-full bg-primary text-primary-foreground font-semibold text-sm h-11 px-5 items-center"
        >
          Browse vendors
        </Link>
      </div>
    </div>
  ),
});


function ProductDetail() {
  const { product: initialProduct } = Route.useLoaderData();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { addToCart } = useCart();
  const { isAuthenticated } = useAuth();
  const { displayLocation, activeAddress } = useLocation();

  const { data: liveProductRes } = useQuery({
    queryKey: ["product", initialProduct.id],
    queryFn: () => api.get<Product>(`/products/${initialProduct.id}`),
    initialData: { success: true, data: initialProduct },
  });

  const product = liveProductRes?.data || initialProduct;
  const deliverability = checkProductDeliverability(product, activeAddress);
  const isNotDeliverable =
    !deliverability.isDeliverable &&
    (deliverability.reason === "DIFFERENT_CITY" || deliverability.reason === "OUT_OF_RADIUS");

  // Real-time stock subscription for this product
  useEffect(() => {
    if (!product.vendor_id || typeof window === "undefined") return;
    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(`${WS_BASE_URL}/shop/${product.vendor_id}/stream`);
      ws.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          if (payload.type === "product_stock_update" && payload.data?.product_id === product.id) {
            const { stock, is_available } = payload.data;
            queryClient.setQueryData<any>(["product", product.id], (old: any) => {
              if (!old?.data) return old;
              return { ...old, data: { ...old.data, stock, is_available } };
            });
            queryClient.invalidateQueries({ queryKey: ["products"] });
          }
        } catch {}
      };
    } catch {}

    return () => {
      if (ws) ws.close();
    };
  }, [product.vendor_id, product.id, queryClient]);

  useEffect(() => {
    if (isAuthenticated && product?.id) {
      api.post("/users/me/recently-viewed", { product_id: product.id }).catch(() => {});
    }
  }, [isAuthenticated, product?.id]);

  const { data: vendorRes } = useQuery({
    queryKey: ["vendor", product.vendor_id],
    queryFn: () => api.get<Vendor>(`/vendors/${product.vendor_id}`),
    enabled: !!product.vendor_id && !product.vendor,
  });

  const { data: categoryRes } = useQuery({
    queryKey: ["category", product.category_id],
    queryFn: () => api.get<{id: string; name: string; slug: string}>(`/categories/${product.category_id}`),
    enabled: !!product.category_id,
  });

  const vendor = product.vendor || vendorRes?.data;
  const category = categoryRes?.data;

  const { data: relatedRes } = useQuery({
    queryKey: ["products", { category_id: product.category_id }],
    queryFn: () => api.get<Product[]>(`/products?category_id=${product.category_id}`),
    enabled: !!product.category_id,
  });

  const { data: settingsRes } = useQuery({
    queryKey: ["publicSettings"],
    queryFn: () => api.get<any>("/settings/public"),
  });
  const settings = settingsRes?.data || {};
  const globalThreshold = settings["platform.free_delivery_threshold"] ?? 199;
  const vendorThreshold = vendor?.free_delivery_min_order;
  const freeDeliveryThreshold = vendorThreshold != null ? Number(vendorThreshold) : globalThreshold;

  const [qty, setQty] = useState(1);
  const [imageIdx, setImageIdx] = useState(0);
  const [reviewOpen, setReviewOpen] = useState(false);

  const { isWishlisted, toggleWishlist } = useWishlist();
  const wishlisted = isWishlisted(product.id);

  const gallery = useMemo(() => {
    if (product.images && product.images.length > 0) {
      return product.images.sort((a, b) => a.sort_order - b.sort_order).map((img) => img.url);
    }
    return ["https://images.unsplash.com/photo-1512621776951-a57141f2eefd?w=800&h=600&fit=crop"];
  }, [product.images]);

  // Build variant list — base product is always included as the first option
  const allVariants = useMemo(() => {
    const base = { unit: product.unit, price: Number(product.price), mrp: Number(product.mrp || product.price) };
    if (product.variants && Array.isArray(product.variants) && product.variants.length > 0) {
      return [base, ...product.variants.filter((v: any) => v.unit !== product.unit)];
    }
    return [base];
  }, [product]);

  const [selectedVariantIdx, setSelectedVariantIdx] = useState(0);
  const selectedVariant = allVariants[selectedVariantIdx] || allVariants[0];

  const unitPrice = selectedVariant.price;
  const unitMrp = selectedVariant.mrp;
  const total = unitPrice * qty;
  const discount = unitMrp > unitPrice ? Math.round(((unitMrp - unitPrice) / unitMrp) * 100) : 0;

  const related = (relatedRes?.data || []).filter((p) => p.id !== product.id).slice(0, 4);
  const reviewCount = product.review_count || 0;

  const availability = (vendor as any)?.store_availability;
  const vendorOffline = availability ? !availability.isOpen : vendor?.is_open === false;
  const closedMessage = availability?.displayMessage || (
    availability?.nextOpenTime
      ? `This store is currently closed. Opens at ${availability.nextOpenTime}.`
      : "This store is currently closed."
  );
  const isOutOfStock =
    product.is_available === false ||
    product.is_active === false ||
    (typeof product.stock === "number" && product.stock <= 0) ||
    vendorOffline;
  const lowStock =
    !isOutOfStock && typeof product.stock === "number" && product.stock > 0 && product.stock <= 5;

  const handleAdd = () => {
    if (isNotDeliverable) {
      toast.error(deliverability.message || "This product cannot be delivered to your selected location.");
      return;
    }
    if (vendorOffline) {
      toast.error(closedMessage);
      return;
    }
    if (isOutOfStock) {
      toast.error("Product is out of stock");
      return;
    }
    addToCart({ ...product, price: unitPrice, mrp: unitMrp }, qty, selectedVariant.unit);
    toast.success(`Added ${qty} × ${product.name} (${selectedVariant.unit}) to cart`);
  };

  const handleBuyNow = () => {
    if (isNotDeliverable) {
      toast.error(deliverability.message || "This product cannot be delivered to your selected location.");
      return;
    }
    if (vendorOffline) {
      toast.error(closedMessage);
      return;
    }
    if (isOutOfStock) {
      toast.error("Product is out of stock");
      return;
    }
    addToCart({ ...product, price: unitPrice, mrp: unitMrp }, qty, selectedVariant.unit);
    navigate({ to: "/checkout" });
  };

  const handleShare = async () => {
    const url = `${window.location.origin}/products/${product.id}`;
    const data = { title: product.name, text: `Check out ${product.name} on Vegamart`, url };
    try {
      if (navigator.share) {
        await navigator.share(data);
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(url);
        toast.success("Link copied to clipboard");
      }
    } catch (err) {
      // User cancelled native share sheet — ignore
      void err;
    }
  };

  return (
    <div className="min-h-screen bg-background pb-32 lg:pb-16">
      <div className="lg:mx-auto lg:max-w-6xl lg:px-6 lg:pt-8 lg:grid lg:grid-cols-2 lg:gap-8">
        {/* Gallery */}
        <div className="relative bg-emerald-50 lg:rounded-3xl lg:overflow-hidden lg:sticky lg:top-24 lg:self-start">
          <div className="absolute top-4 left-4 right-4 z-10 flex justify-between lg:hidden">
            <Link
              to="/"
              aria-label="Back"
              className="grid h-10 w-10 place-items-center rounded-full bg-white/95 backdrop-blur shadow"
            >
              <ArrowLeft className="h-5 w-5" />
            </Link>
            <div className="flex gap-2">
              <button
                aria-label="Share"
                onClick={handleShare}
                className="grid h-10 w-10 place-items-center rounded-full bg-white/95 backdrop-blur shadow"
              >
                <Share2 className="h-5 w-5" />
              </button>
              <button
                onClick={() => {
                  toggleWishlist(product);
                  if (wishlisted) {
                    toast.info(`Removed ${product.name} from wishlist`);
                  } else {
                    toast.success(`Added ${product.name} to wishlist ❤️`);
                  }
                }}
                aria-label="Save"
                aria-pressed={wishlisted}
                className="grid h-10 w-10 place-items-center rounded-full bg-white/95 backdrop-blur shadow hover:scale-105 transition-transform"
              >
                <Heart
                  className={`h-5 w-5 transition-colors ${wishlisted ? "fill-rose-500 text-rose-500" : "text-zinc-600"}`}
                />
              </button>
            </div>
          </div>
          <div className="aspect-square w-full overflow-hidden bg-white flex items-center justify-center relative">
            {gallery[imageIdx]?.match(/\.(mp4|webm|ogg)$/i) ? (
              <video
                src={gallery[imageIdx]}
                autoPlay
                controls
                loop
                muted
                playsInline
                className={`h-full w-full object-contain bg-black ${isOutOfStock ? "grayscale contrast-75 brightness-90" : ""}`}
              />
            ) : (
              <img
                src={gallery[imageIdx]}
                alt={product.name}
                className={`h-full w-full object-contain ${isOutOfStock ? "grayscale contrast-75 brightness-90" : ""}`}
              />
            )}
            {isOutOfStock && (
              <div className="absolute inset-x-0 bottom-0 z-[5] bg-zinc-950/85 px-3 py-2 text-center text-xs font-black uppercase tracking-wider text-white backdrop-blur-xs border-t border-white/10">
                {vendorOffline ? "Store Closed" : "Out of Stock"}
              </div>
            )}
          </div>
          {discount > 0 && !isOutOfStock && (
            <span className="absolute left-4 bottom-4 rounded-full bg-emerald-700 px-3 py-1 text-[11px] font-bold text-white">
              {discount}% OFF
            </span>
          )}

          {/* Mobile Thumbnails Overlaid */}
          {gallery.length > 1 && (
            <div className="absolute bottom-10 left-0 right-0 z-20 flex justify-center lg:hidden">
              <div className="flex gap-2 overflow-x-auto no-scrollbar px-4 max-w-full">
                {gallery.map((src, i) => {
                  const isVideo = src.match(/\.(mp4|webm|ogg)$/i);
                  return (
                    <button
                      key={i}
                      onClick={() => setImageIdx(i)}
                      className={`relative h-14 w-14 shrink-0 overflow-hidden rounded-xl border-2 transition bg-muted flex items-center justify-center shadow-md ${
                        imageIdx === i ? "border-primary" : "border-white/60 opacity-80"
                      } ${isOutOfStock ? "grayscale" : ""}`}
                      aria-label={`View media ${i + 1}`}
                    >
                      {isVideo ? (
                        <>
                          <video
                            src={src}
                            className="absolute inset-0 h-full w-full object-cover opacity-50"
                          />
                          <PlayCircle className="h-5 w-5 text-white drop-shadow-md relative z-10" />
                        </>
                      ) : (
                        <img src={src} alt="" className="h-full w-full object-cover" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <main className="mx-auto max-w-3xl px-4 -mt-6 relative z-30 lg:mx-0 lg:max-w-none lg:px-0 lg:mt-0 lg:z-auto">
          {/* Info card */}
          <section className={`rounded-t-[32px] rounded-b-[24px] lg:rounded-2xl border p-5 shadow-[0_-8px_30px_-15px_rgba(0,0,0,0.1)] lg:shadow-sm ${
            isOutOfStock ? "bg-card/90" : "bg-card"
          }`}>
            <div className="flex items-center gap-2">
              <span className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10.5px] font-black ${
                isOutOfStock ? "bg-muted text-muted-foreground" : "bg-amber-100/80 text-amber-700"
              }`}>
                <Star className={`h-2.5 w-2.5 ${isOutOfStock ? "fill-muted-foreground text-muted-foreground" : "fill-amber-400 text-amber-400"}`} />
                {typeof product.rating === "number" && product.rating > 0 ? product.rating.toFixed(1) : "New"}
                {reviewCount > 0 && (
                  <span className="font-semibold ml-1">
                    ({reviewCount.toLocaleString("en-IN")})
                  </span>
                )}
              </span>
              <button
                onClick={() => setReviewOpen(true)}
                className="inline-flex items-center gap-1 rounded-full border bg-card text-[10.5px] font-semibold px-2.5 py-1 text-muted-foreground hover:text-foreground hover:border-primary/40 transition-colors"
              >
                <MessageSquare className="h-3 w-3" /> Rate this product
              </button>
            </div>
            
            {category && (
              <div className="mt-4 inline-flex items-center rounded-full bg-primary/10 px-2.5 py-0.5 text-[11px] font-bold text-primary tracking-wide">
                {category.name}
              </div>
            )}
            
            <h1 className={`mt-2 font-display text-2xl font-bold leading-tight ${isOutOfStock ? "text-muted-foreground" : "text-foreground"}`}>{product.name}</h1>
            {vendor && (
              <p className="mt-1 text-[13px] text-muted-foreground">
                by{" "}
                <Link
                  to="/vendors/$vendorId"
                  params={{ vendorId: vendor.id }}
                  className="text-primary font-semibold"
                >
                  {vendor.business_name}
                </Link>{" "}
                · {selectedVariant.unit}
              </p>
            )}

            {/* Price */}
            <div className="mt-4 flex items-baseline gap-3">
              <span className={`font-display text-3xl font-bold tabular-nums ${isOutOfStock ? "text-muted-foreground line-through" : "text-foreground"}`}>₹{formatAmount(unitPrice)}</span>
              {unitMrp > unitPrice && (
                <span className="text-sm text-muted-foreground line-through tabular-nums">
                  ₹{formatAmount(unitMrp)}
                </span>
              )}
              {discount > 0 && !isOutOfStock && (
                <span className="text-[12px] font-bold text-primary">
                  You save ₹{formatAmount(unitMrp - unitPrice)}
                </span>
              )}
            </div>
            <p className="text-[11.5px] text-muted-foreground">Inclusive of all taxes</p>

            {/* Dynamic Variants / Pack size */}
            {allVariants.length > 0 && (
              <div className="mt-5">
                <div className="text-[12px] font-semibold text-foreground/80">Pack size</div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {allVariants.map((v, idx) => (
                    <button
                      key={v.unit}
                      onClick={() => setSelectedVariantIdx(idx)}
                      className={`rounded-xl border p-2.5 text-center transition min-w-[80px] ${
                        selectedVariantIdx === idx
                          ? "border-primary bg-emerald-50 ring-1 ring-primary/30"
                          : "border-border hover:border-emerald-300"
                      }`}
                    >
                      <div className={`text-[13px] font-semibold ${selectedVariantIdx === idx ? "text-primary" : "text-foreground"}`}>
                        {v.unit}
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
                        ₹{formatAmount(v.price)}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Out of stock Alert */}
            {isOutOfStock && (
              <div className="mt-4 rounded-2xl bg-zinc-100 dark:bg-zinc-800/80 border border-zinc-300 dark:border-zinc-700 p-3.5 flex items-center gap-2.5 text-zinc-800 dark:text-zinc-200 text-sm font-bold">
                <span className="h-2.5 w-2.5 rounded-full bg-zinc-500 shrink-0" />
                <span>{vendorOffline ? "Store is currently closed · Not accepting orders" : "Out of Stock · Currently Unavailable"}</span>
              </div>
            )}

            {lowStock && (
              <div className="mt-4 rounded-2xl bg-amber-50 border border-amber-200 p-2.5 flex items-center gap-2 text-amber-800 text-xs font-bold">
                <span>⚠️ Limited Stock: Only {product.stock} units left!</span>
              </div>
            )}

            {/* Qty */}
            <div className="mt-5 flex items-center justify-between">
              <span className="text-[13px] font-semibold">Quantity</span>
              <div className="inline-flex items-center rounded-full bg-emerald-50 text-primary">
                <button
                  disabled={isOutOfStock}
                  onClick={() => setQty((q) => Math.max(1, q - 1))}
                  className="grid h-10 w-10 place-items-center disabled:opacity-40 disabled:cursor-not-allowed"
                  aria-label="Decrease"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <span className="w-8 text-center font-semibold tabular-nums">{qty}</span>
                <button
                  disabled={isOutOfStock}
                  onClick={() => setQty((q) => Math.min(typeof product.stock === "number" && product.stock > 0 ? product.stock : 20, q + 1))}
                  className="grid h-10 w-10 place-items-center disabled:opacity-40 disabled:cursor-not-allowed"
                  aria-label="Increase"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Inline desktop action bar — visible above the fold */}
            <div className="hidden lg:flex items-center gap-3 mt-6 pt-5 border-t border-border">
              <div className="mr-auto">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Total
                </div>
                <div className="font-display text-2xl font-bold tabular-nums">₹{total}</div>
              </div>
              <button
                onClick={() => {
                  toggleWishlist(product);
                  if (wishlisted) {
                    toast.info(`Removed ${product.name} from wishlist`);
                  } else {
                    toast.success(`Added ${product.name} to wishlist ❤️`);
                  }
                }}
                className={`inline-flex items-center gap-2 rounded-full border px-5 text-sm font-bold h-12 transition-all ${
                  wishlisted
                    ? "bg-rose-50 border-rose-200 text-rose-600"
                    : "bg-card hover:bg-muted text-foreground"
                }`}
              >
                <Heart className={`h-4 w-4 ${wishlisted ? "fill-rose-500" : ""}`} />
                {wishlisted ? "Saved" : "Save"}
              </button>
              <button
                disabled={isOutOfStock || isNotDeliverable}
                onClick={handleAdd}
                className="inline-flex items-center gap-2 rounded-full border bg-card hover:bg-muted text-foreground text-sm font-bold h-12 px-6 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Plus className="h-4 w-4" /> {isNotDeliverable ? "Not Deliverable" : vendorOffline ? "Store Closed" : isOutOfStock ? "Out of Stock" : "Add to cart"}
              </button>
              <button
                disabled={isOutOfStock || isNotDeliverable}
                onClick={handleBuyNow}
                className="inline-flex items-center gap-2 rounded-full bg-primary text-primary-foreground text-sm font-bold h-12 px-7 shadow-md hover:bg-primary/90 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isNotDeliverable ? "Not Deliverable" : vendorOffline ? "Store Closed" : isOutOfStock ? "Out of Stock" : "Buy now"} {!isOutOfStock && !isNotDeliverable && <ArrowRight className="h-4 w-4" />}
              </button>
            </div>

            {isNotDeliverable && (
              <div className="mt-4 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-amber-900 dark:text-amber-200 flex items-start gap-2.5 text-xs font-semibold">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
                <div>
                  <span className="font-bold block">Delivery not available to {displayLocation}</span>
                  <span className="text-[11px] text-muted-foreground">{deliverability.message}</span>
                </div>
              </div>
            )}

            {vendorOffline && (
              <div className="mt-4 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-rose-800 dark:text-rose-200 flex items-center gap-2.5 text-xs font-semibold">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
                <span>{closedMessage}</span>
              </div>
            )}
          </section>

          {/* Delivery promises */}
          <section className="mt-4 rounded-2xl bg-card border p-4 shadow-sm">
            <div className="flex items-center gap-2 text-sm">
              <MapPin className="h-4 w-4 text-primary" />
              <span className="font-semibold">Delivering to {displayLocation}</span>
              <Link to="/addresses" className="ml-auto text-[12px] font-semibold text-primary">
                Change
              </Link>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Fact icon={<Truck className="h-4 w-4" />} label="Delivery" value={`Free ₹${freeDeliveryThreshold}+`} />
              <Fact
                icon={<ShieldCheck className="h-4 w-4" />}
                label="Promise"
                value="Fresh or refund"
              />
            </div>
          </section>

        </main>
      </div>

      {/* Full-width bottom sections (About & Related) */}
      <div className="lg:mx-auto lg:max-w-6xl lg:px-6">
        {/* About */}
        {product.description && (
          <section className="mt-4 lg:mt-8 mx-4 lg:mx-0 rounded-2xl bg-card border p-5 shadow-sm">
            <h2 className="font-display text-[16px] lg:text-xl font-bold">About this product</h2>
            <p className="mt-2 text-[13.5px] lg:text-[15px] text-muted-foreground leading-relaxed max-w-4xl">
              {product.description}
            </p>
          </section>
        )}

        {/* Related */}
        {related.length > 0 && (
          <section className="mt-6 lg:mt-10 mx-4 lg:mx-0">
            <h2 className="font-display text-[16px] lg:text-xl font-bold mb-3 lg:mb-5">You may also like</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 md:gap-4">
              {related.map((p) => {
                const disc = p.mrp > p.price ? Math.round(((p.mrp - p.price) / p.mrp) * 100) : 0;
                const imageUrl =
                  p.images?.[0]?.url ||
                  "https://images.unsplash.com/photo-1512621776951-a57141f2eefd?w=800&h=600&fit=crop";
                const pOutOfStock =
                  p.is_available === false ||
                  p.is_active === false ||
                  (typeof p.stock === "number" && p.stock <= 0);
                return (
                  <Link
                    key={p.id}
                    to="/products/$productId"
                    params={{ productId: p.id }}
                    className={`rounded-2xl border overflow-hidden shadow-sm transition-all ${
                      pOutOfStock
                        ? "bg-muted/40 grayscale contrast-90 brightness-95 opacity-85"
                        : "bg-card hover:border-primary/40"
                    }`}
                  >
                    <div className="relative aspect-square bg-white border-b overflow-hidden flex items-center justify-center p-2">
                      <img src={imageUrl} alt={p.name} className={`max-h-full max-w-full object-contain ${pOutOfStock ? "grayscale" : ""}`} />
                      {disc > 0 && !pOutOfStock && (
                        <span className="absolute top-2 left-2 rounded-full bg-emerald-700 px-2 py-0.5 text-[10px] font-bold text-white shadow-sm">
                          {disc}% OFF
                        </span>
                      )}
                      {pOutOfStock && (
                        <span className="absolute inset-x-0 bottom-0 bg-zinc-950/80 text-white text-[9px] font-black uppercase text-center py-1 tracking-wider">
                          Out of stock
                        </span>
                      )}
                    </div>
                    <div className="p-3 pt-2">
                      <div className={`inline-flex items-center gap-1 text-[11px] font-bold mb-1 ${pOutOfStock ? "text-muted-foreground" : "text-amber-600"}`}>
                        <Star className={`h-3 w-3 ${pOutOfStock ? "fill-muted-foreground text-muted-foreground" : "fill-amber-400 text-amber-400"}`} /> {p.rating || "0.0"}
                      </div>
                      <h3 className="font-semibold text-[13.5px] leading-tight line-clamp-2 text-foreground/90">{p.name}</h3>
                      <p className="mt-1 text-[11.5px] text-muted-foreground">{p.unit}</p>
                      <div className="mt-3 flex items-center justify-between">
                        <div className="flex flex-col">
                          <span className={`font-bold text-sm leading-none ${pOutOfStock ? "line-through text-muted-foreground" : ""}`}>₹{formatAmount(p.price)}</span>
                          {p.mrp > p.price && (
                            <span className="mt-1 text-[10.5px] text-muted-foreground line-through leading-none">
                              ₹{formatAmount(p.mrp)}
                            </span>
                          )}
                        </div>
                        {pOutOfStock ? (
                          <span className="text-[10px] font-bold text-muted-foreground bg-muted px-2 py-1 rounded-md">
                            Sold
                          </span>
                        ) : (
                          <button
                            aria-label={`Add ${p.name}`}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              addToCart(p, 1);
                              toast.success(`Added ${p.name} to cart`);
                            }}
                            className="grid h-8 w-8 place-items-center rounded-full bg-primary text-primary-foreground shadow-sm hover:scale-105 transition-transform"
                          >
                            <Plus className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          </section>
        )}
      </div>


      {/* Sticky action bar (mobile) */}
      <div
        className="lg:hidden fixed inset-x-0 z-40 pointer-events-none"
        style={{ bottom: "calc(88px + env(safe-area-inset-bottom))" }}
      >
        <div className="mx-auto max-w-md px-4">
          <div className="pointer-events-auto flex items-center gap-2 rounded-full bg-white/95 backdrop-blur border p-1.5 pl-4 shadow-[0_12px_30px_-10px_rgba(0,0,0,0.15)]">
            <div className="flex-1 min-w-0">
              <div className="text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">
                Total
              </div>
              <div className="font-display text-lg font-bold leading-none tabular-nums">
                ₹{formatAmount(total)}
              </div>
            </div>
            <button
              disabled={isOutOfStock || isNotDeliverable}
              onClick={handleAdd}
              className="inline-flex items-center gap-1 rounded-full bg-emerald-50 text-primary font-semibold text-[13px] h-11 px-4 disabled:opacity-50"
            >
              {isNotDeliverable ? "Not Deliverable" : vendorOffline ? "Store Closed" : isOutOfStock ? "Out of Stock" : "Add"}
            </button>
            <button
              disabled={isOutOfStock || isNotDeliverable}
              onClick={handleBuyNow}
              className="inline-flex items-center gap-1 rounded-full bg-primary text-primary-foreground font-semibold text-[13px] h-11 px-4 disabled:opacity-50"
            >
              {isNotDeliverable ? "Not Deliverable" : vendorOffline ? "Store Closed" : isOutOfStock ? "Sold Out" : "Buy now"} {!isOutOfStock && !isNotDeliverable && <ArrowRight className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>

      <ReviewModal
        open={reviewOpen}
        onClose={() => setReviewOpen(false)}
        targetId={product.id}
        targetName={product.name}
        targetType="product"
        onSuccess={() => setReviewOpen(false)}
      />
    </div>
  );
}

function Fact({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-xl bg-emerald-50/60 p-2.5 text-center">
      <span className="inline-grid h-7 w-7 place-items-center rounded-full bg-primary text-primary-foreground mx-auto">
        {icon}
      </span>
      <div className="mt-1 text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="text-[12px] font-semibold">{value}</div>
    </div>
  );
}
