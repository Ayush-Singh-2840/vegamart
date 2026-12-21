import React, { useState, useEffect, useRef, useMemo } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import {
  MapPin,
  ChevronDown,
  ChevronUp,
  Search,
  ShoppingCart,
  ArrowRight,
  Star,
  Clock,
  Plus,
  Radio,
  Carrot,
  Apple,
  Milk,
  ShoppingBasket,
  Drumstick,
  Fish,
  Egg,
  Croissant,
  Wrench,
  Plug,
  Coffee,
  Heart,
  Download,
  Play,
  Sparkles,
  Volume2,
  Loader2,
  VolumeX,
  Store,
  ChevronRight,
  ShieldCheck,
} from "lucide-react";
import { ProductCard } from "@/components/marketplace/product-card";
import type { Product } from "@/types";
import { PullToRefresh } from "@/components/system/pull-to-refresh";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/system/logo";
import { VideoAdModal, type VideoAdData } from "@/components/system/VideoAdModal";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, getFeaturedProducts } from "@/lib/api";
import { homePathForRole } from "@/lib/utils";
import { useAuth } from "@/context/auth-context";
import { useCart } from "@/context/cart-context";
import { useWishlist } from "@/context/wishlist-context";
import { useLocation } from "@/hooks/use-location";
import { checkProductDeliverability, citiesMatch } from "@/lib/deliverability";
import { formatAmount } from "@/lib/format";
import { CitySelectorModal } from "@/components/layout/CitySelectorModal";
import { usePwaInstall } from "@/hooks/use-pwa-install";
import { toast } from "sonner";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "@/components/ui/carousel";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "ShoppingDestination — India's First Live Vendor Network" },
      {
        name: "description",
        content:
          "Har Gali Banegi Live Market. See moving vendors on the map and order from the nearest one — fresh vegetables, fruits, dairy, bakery and more.",
      },
      { property: "og:title", content: "ShoppingDestination — Har Gali Banegi Live Market" },
      {
        property: "og:description",
        content:
          "India's first live local vendor network. Order groceries, fruits, dairy, chai and more from vendors moving near you.",
      },
    ],
  }),
  component: Home,
});

type Cat = { id: string; name: string; Icon: LucideIcon; bg: string; fg: string; to: string };

const CATS: Cat[] = [
  {
    id: "live",
    name: "Live Vendor",
    Icon: MapPin,
    bg: "bg-emerald-700",
    fg: "text-white",
    to: "/street-vendors",
  },
  {
    id: "veg",
    name: "Vegetables",
    Icon: Carrot,
    bg: "bg-emerald-100",
    fg: "text-emerald-700",
    to: "/products?category=Fruits%20%26%20Vegetables",
  },
  {
    id: "fruits",
    name: "Fruits",
    Icon: Apple,
    bg: "bg-rose-100",
    fg: "text-rose-700",
    to: "/products?category=Fruits%20%26%20Vegetables",
  },
  {
    id: "dairy",
    name: "Dairy",
    Icon: Milk,
    bg: "bg-sky-100",
    fg: "text-sky-700",
    to: "/products?category=Dairy%20%26%20Eggs",
  },
  {
    id: "grocery",
    name: "Grocery",
    Icon: ShoppingBasket,
    bg: "bg-amber-100",
    fg: "text-amber-700",
    to: "/products",
  },
  {
    id: "meat",
    name: "Meat",
    Icon: Drumstick,
    bg: "bg-orange-100",
    fg: "text-orange-700",
    to: "/products",
  },
  {
    id: "fish",
    name: "Fish",
    Icon: Fish,
    bg: "bg-cyan-100",
    fg: "text-cyan-700",
    to: "/products",
  },
  {
    id: "eggs",
    name: "Eggs",
    Icon: Egg,
    bg: "bg-yellow-100",
    fg: "text-yellow-700",
    to: "/products?category=Dairy%20%26%20Eggs",
  },
  {
    id: "bakery",
    name: "Bakery",
    Icon: Croissant,
    bg: "bg-amber-100",
    fg: "text-amber-700",
    to: "/products?category=Bakery%20%26%20Snacks",
  },
  {
    id: "chai",
    name: "Chai & Snacks",
    Icon: Coffee,
    bg: "bg-orange-100",
    fg: "text-orange-700",
    to: "/products",
  },
  {
    id: "hardware",
    name: "Hardware",
    Icon: Wrench,
    bg: "bg-slate-200",
    fg: "text-slate-700",
    to: "/products",
  },
  {
    id: "electronics",
    name: "Electronics",
    Icon: Plug,
    bg: "bg-violet-100",
    fg: "text-violet-700",
    to: "/products",
  },
];

const DEFAULT_HOMEPAGE_SECTIONS = [
  { id: "hero", label: "Hero Banner & Promotions", enabled: true },
  { id: "categories", label: "Categories Grid", enabled: true },
  { id: "sponsored_vendors", label: "Sponsored Vendors & Premium Stores", enabled: true },
  { id: "live_banner", label: "Live Network Alert Banner", enabled: true },
  { id: "live_vendors", label: "Nearby Live Street Vendors", enabled: true },
  { id: "shops_near_you", label: "Fixed Shops & Kirana Stores", enabled: true },
  { id: "offers", label: "Discounts & Bank Offers", enabled: true },
  { id: "shopwise_products", label: "Shop-wise Fresh Produce", enabled: true },
  { id: "trending", label: "Trending & Best Sellers", enabled: true },
  { id: "featured_products", label: "Featured Deals & Essentials", enabled: true },
  { id: "recommended", label: "Recommended For You", enabled: true },
  { id: "recently_viewed", label: "Recently Viewed Items", enabled: true },
  { id: "brand_footer", label: "Why ShoppingDestination & Trust Badges", enabled: true },
];

function getDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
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

function renderSectionById(id: string, activeAddress: any) {
  switch (id) {
    case "hero":
    case "banners":
      return <Hero key={id} />;
    case "categories":
      return <Categories key={id} />;
    case "sponsored_vendors":
    case "featured_vendors":
      return <SponsoredVendors key={id} defaultAddress={activeAddress} />;
    case "live_banner":
    case "nearby_radar":
      return <LiveBanner key={id} />;
    case "live_vendors":
    case "street_vendors":
      return <LiveVendors key={id} defaultAddress={activeAddress} />;
    case "shops_near_you":
      return <ShopsNearYou key={id} defaultAddress={activeAddress} />;
    case "offers":
    case "offers_coupons":
    case "deals_of_day":
      return <Offers key={id} />;
    case "shopwise_products":
    case "vegetables_fruits":
      return <ShopWiseProducts key={id} defaultAddress={activeAddress} />;
    case "trending":
    case "best_sellers":
      return <Trending key={id} defaultAddress={activeAddress} />;
    case "featured_products":
      return <FeaturedProducts key={id} defaultAddress={activeAddress} />;
    case "recommended":
      return <Recommended key={id} defaultAddress={activeAddress} />;
    case "recently_viewed":
      return <RecentlyViewed key={id} defaultAddress={activeAddress} />;
    case "brand_footer":
    case "trust_badges":
    case "app_download":
      return <BrandFooter key={id} />;
    default:
      return null;
  }
}

function Home() {
  const { activeAddress, displayLocation, isCityModalOpen, setIsCityModalOpen } = useLocation();
  const queryClient = useQueryClient();
  const { user, isLoading: authLoading } = useAuth();
  const navigate = useNavigate();

  const { data: publicSettings } = useQuery({
    queryKey: ["publicSettings"],
    queryFn: () => api.get<Record<string, any>>("/settings/public"),
    staleTime: 60_000,
  });

  const orderedSections = useMemo(() => {
    const settingsData = publicSettings?.data?.data ?? publicSettings?.data;
    const raw = settingsData?.["platform.homepage_sections"];
    if (raw) {
      try {
        const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.filter((s: any) => s && s.enabled !== false);
        }
      } catch (err) {
        console.error("Failed to parse platform.homepage_sections on home page", err);
      }
    }
    return DEFAULT_HOMEPAGE_SECTIONS.filter((s) => s.enabled);
  }, [publicSettings]);

  // Non-customer roles must never see the marketplace — send them to their portal.
  useEffect(() => {
    if (!authLoading && user && user.role !== "customer") {
      navigate({ to: homePathForRole(user.role) });
    }
  }, [user, authLoading, navigate]);

  const refresh = async () => {
    await queryClient.invalidateQueries();
  };
  return (
    <div className="min-h-screen bg-background text-foreground">
      <PullToRefresh onRefresh={refresh}>
        <main className="px-4 pb-28 md:pb-16 md:mx-auto md:max-w-7xl md:px-6 lg:px-8">
          <div className="md:hidden">
            <Header displayLocation={displayLocation} onOpenCitySelector={() => setIsCityModalOpen(true)} />
            <SearchBar />
          </div>
          {orderedSections.map((sec: any) => renderSectionById(sec.id, activeAddress))}
        </main>
        <CitySelectorModal open={isCityModalOpen} onOpenChange={setIsCityModalOpen} />
      </PullToRefresh>
    </div>
  );
}

function Header({
  displayLocation,
  onOpenCitySelector,
}: {
  displayLocation: string;
  onOpenCitySelector: () => void;
}) {
  const { itemCount } = useCart();
  const { showInstallOption, isDismissed, install } = usePwaInstall();

  return (
    <div className="pt-4 pb-3 flex items-center gap-3">
      <Link to="/" aria-label="ShoppingDestination home" className="shrink-0">
        <Logo className="h-11 w-11" />
      </Link>
      <button
        type="button"
        onClick={onOpenCitySelector}
        className="flex-1 min-w-0 text-left tap-highlight-none cursor-pointer"
      >
        <div className="flex items-center gap-1 text-[11px] font-semibold text-primary">
          <MapPin className="h-3 w-3" /> Deliver to <ChevronDown className="h-3 w-3" />
        </div>
        <div className="mt-0.5 text-[15px] font-bold truncate">{displayLocation}</div>
      </button>
      {showInstallOption && isDismissed ? (
        <button
          onClick={install}
          aria-label="Install App"
          className="relative grid h-11 w-11 shrink-0 place-items-center rounded-full bg-brand text-primary-foreground shadow-glow tap-highlight-none transition active:scale-95"
        >
          <Download className="h-5 w-5" />
        </button>
      ) : (
        <Link
          to="/cart"
          aria-label="Cart"
          className="relative grid h-11 w-11 shrink-0 place-items-center rounded-full bg-emerald-50 text-primary tap-highlight-none"
        >
          <ShoppingCart className="h-5 w-5" />
          {itemCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 grid h-[18px] min-w-[18px] px-1 place-items-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground ring-2 ring-background">
              {itemCount > 99 ? "99+" : itemCount}
            </span>
          )}
        </Link>
      )}
    </div>
  );
}

function SearchBar() {
  return (
    <div>
      <Link
        to="/search"
        className="flex items-center gap-3 rounded-full bg-card border h-12 px-4 shadow-sm hover:border-primary/40 transition-colors"
      >
        <Search className="h-4 w-4 text-muted-foreground" />
        <span className="flex-1 truncate text-sm text-muted-foreground">
          Search for tomatoes, vendors, shops…
        </span>
      </Link>
    </div>
  );
}

import { type CarouselApi } from "@/components/ui/carousel";

function Hero() {
  const [isVideoModalOpen, setIsVideoModalOpen] = useState(false);
  const [isBackgroundMuted, setIsBackgroundMuted] = useState(true);
  const backgroundVideoRef = useRef<HTMLVideoElement>(null);

  const { data: slidesResponse, isLoading: slidesLoading } = useQuery({
    queryKey: ["hero-slides"],
    queryFn: async () => {
      const res = await api.get<
        Array<{
          id: string;
          title: string;
          subtitle: string | null;
          body: string | null;
          image_url: string | null;
          link_url: string | null;
          link_text: string | null;
          is_active: boolean;
        }>
      >("/hero-slides/public");
      if (!res.success) {
        throw new Error(res.error?.message || "Failed to load hero slides");
      }
      return res.data;
    },
    staleTime: 60 * 1000,
    retry: 3,
  });

  const { data: videoAdsResponse } = useQuery({
    queryKey: ["publicVideoAds"],
    queryFn: () => api.get<VideoAdData[]>("/video-ads/public").then((r) => r.data),
    staleTime: 2 * 60 * 1000,
  });

  const activeVideoAd = videoAdsResponse?.[0] || null;
  const slides = slidesResponse?.filter((s) => s.is_active !== false) ?? [];

  const [apiCarousel, setApiCarousel] = useState<CarouselApi>();
  const [current, setCurrent] = useState(0);

  const isFixedVideo = activeVideoAd?.display_mode === "fixed_video";

  useEffect(() => {
    if (!apiCarousel) {
      return;
    }

    setCurrent(apiCarousel.selectedScrollSnap());

    apiCarousel.on("select", () => {
      setCurrent(apiCarousel.selectedScrollSnap());
    });

    const intervalId = setInterval(() => {
      if (apiCarousel.canScrollNext()) {
        apiCarousel.scrollNext();
      } else {
        apiCarousel.scrollTo(0);
      }
    }, 4000);

    return () => clearInterval(intervalId);
  }, [apiCarousel]);

  const toggleBackgroundSound = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!backgroundVideoRef.current) return;
    backgroundVideoRef.current.muted = !isBackgroundMuted;
    setIsBackgroundMuted(!isBackgroundMuted);
  };

  const isBehindHeroVideo = activeVideoAd?.display_mode === "behind_hero";

  // Fixed-size inline video ad (no modal, no hero background) — "show only video in a fixed size".
  if (isFixedVideo && activeVideoAd) {
    return (
      <section className="pt-4 md:pt-8">
        <div className="relative overflow-hidden rounded-3xl md:rounded-[32px] border border-border bg-black shadow-lg">
          <div className="aspect-video w-full">
            <video
              ref={backgroundVideoRef}
              src={activeVideoAd.video_url}
              poster={activeVideoAd.thumbnail_url || undefined}
              autoPlay
              loop
              muted={isBackgroundMuted}
              playsInline
              className="absolute inset-0 w-full h-full object-contain"
            />
          </div>

          {activeVideoAd.cta_link && (
            <div className="absolute bottom-3 left-3 right-3 z-20">
              <a
                href={activeVideoAd.cta_link}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm px-5 py-2.5 shadow-lg transition-all active:scale-95"
              >
                {activeVideoAd.cta_text || "Claim Offer Now"} <ArrowRight className="h-4 w-4" />
              </a>
            </div>
          )}

          <button
            onClick={toggleBackgroundSound}
            className="absolute bottom-3 right-3 z-20 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-black/60 hover:bg-black/80 backdrop-blur-md border border-white/20 text-white text-xs font-semibold shadow-lg transition-all active:scale-95"
            title={isBackgroundMuted ? "Unmute Background Audio" : "Mute Background Audio"}
          >
            {isBackgroundMuted ? (
              <>
                <VolumeX className="h-3.5 w-3.5 text-amber-400" />
                <span>Tap for Sound</span>
              </>
            ) : (
              <>
                <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
                <span>Mute</span>
              </>
            )}
          </button>
        </div>
      </section>
    );
  }

  if (slidesLoading || slides.length === 0) {
    return (
      <section className="pt-4 md:pt-8">
        <div className="relative overflow-hidden rounded-3xl md:rounded-[32px] bg-emerald-800 text-white h-[260px] md:h-[320px] p-6 md:p-10 shadow-lg flex flex-col justify-center">
          {isBehindHeroVideo && activeVideoAd ? (
            <>
              <video
                ref={backgroundVideoRef}
                src={activeVideoAd.video_url}
                poster={activeVideoAd.thumbnail_url || undefined}
                autoPlay
                loop
                muted={isBackgroundMuted}
                playsInline
                className="absolute inset-0 w-full h-full object-cover opacity-50 z-0 pointer-events-none"
              />
              {/* Dual Linear-Radial Gradient Mask */}
              <div className="absolute inset-0 bg-gradient-to-r from-emerald-950/90 via-black/60 to-transparent z-0 pointer-events-none" />
              <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,_var(--tw-gradient-stops))] from-white/10 via-transparent to-black/70 mix-blend-overlay z-0 pointer-events-none" />
            </>
          ) : (
            <div
              className="absolute inset-0 opacity-30 mix-blend-overlay"
              style={{
                backgroundImage:
                  "radial-gradient(ellipse at 100% 0%, rgba(255,255,255,0.25), transparent 55%), radial-gradient(ellipse at 0% 100%, rgba(0,0,0,0.35), transparent 60%)",
              }}
            />
          )}
          <div className="relative md:max-w-2xl z-10">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 backdrop-blur px-3 py-1 text-[10.5px] md:text-xs font-semibold uppercase tracking-wide">
                <Radio className="h-3 w-3" /> India's First Live Vendor Network
              </span>
              {activeVideoAd && activeVideoAd.display_mode === "watch_cta" && (
                <button
                  onClick={() => setIsVideoModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-amber-400 text-emerald-950 px-3 py-1 text-[10.5px] md:text-xs font-black uppercase tracking-wide shadow-md hover:bg-amber-300 transition-all animate-pulse"
                >
                  <Play className="h-3 w-3 fill-emerald-950" />{" "}
                  {activeVideoAd.cta_text || "Watch 30s Ad"}
                </button>
              )}
            </div>
            <h1 className="mt-3 md:mt-4 font-display text-3xl md:text-4xl lg:text-5xl leading-[1.1] font-bold tracking-tight drop-shadow-md">
              Har Gali Banegi
              <br />
              Live Market.
            </h1>
            <p className="mt-2 md:mt-3 text-[13.5px] md:text-base leading-snug text-white/90 max-w-[22ch] md:max-w-[42ch] drop-shadow-sm">
              See moving vendors on the map. Buy from the nearest one, right now.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Link
                to="/street-vendors"
                className="inline-flex items-center gap-2 rounded-full bg-white text-emerald-900 font-semibold text-sm px-5 py-2.5 shadow-sm hover:bg-emerald-50 transition-colors"
              >
                <MapPin className="h-4 w-4" /> Open Live Map <ArrowRight className="h-4 w-4" />
              </Link>

              {activeVideoAd && (
                <button
                  onClick={() => setIsVideoModalOpen(true)}
                  className="inline-flex items-center gap-2 rounded-full bg-emerald-700/80 hover:bg-emerald-600/90 text-white font-bold text-sm px-5 py-2.5 backdrop-blur-md border border-white/20 transition-all shadow-md"
                >
                  <Play className="h-4 w-4 fill-white" /> Watch Ad Video
                </button>
              )}
            </div>
          </div>

          {/* Floating Sound Control Glass Pill */}
          {isBehindHeroVideo && activeVideoAd && (
            <button
              onClick={toggleBackgroundSound}
              className="absolute bottom-4 right-4 z-20 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-black/60 hover:bg-black/80 backdrop-blur-md border border-white/20 text-white text-xs font-semibold shadow-lg transition-all active:scale-95"
              title={isBackgroundMuted ? "Unmute Background Audio" : "Mute Background Audio"}
            >
              {isBackgroundMuted ? (
                <>
                  <VolumeX className="h-3.5 w-3.5 text-amber-400" />
                  <span>Tap for Sound</span>
                </>
              ) : (
                <>
                  <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="flex items-end gap-0.5 h-3">
                    <span className="w-0.5 bg-emerald-400 animate-[bounce_0.8s_infinite_100ms] h-full" />
                    <span className="w-0.5 bg-emerald-400 animate-[bounce_0.8s_infinite_200ms] h-2/3" />
                    <span className="w-0.5 bg-emerald-400 animate-[bounce_0.8s_infinite_300ms] h-full" />
                    <span className="w-0.5 bg-emerald-400 animate-[bounce_0.8s_infinite_400ms] h-1/2" />
                  </span>
                </>
              )}
            </button>
          )}
        </div>

        <VideoAdModal
          isOpen={isVideoModalOpen}
          onClose={() => setIsVideoModalOpen(false)}
          videoAd={activeVideoAd}
        />
      </section>
    );
  }

  return (
    <section className="pt-4 md:pt-8">
      <Carousel className="relative group" setApi={setApiCarousel}>
        <CarouselContent>
          {slides.map((slide) => {
            const hasText = Boolean(
              (slide.title && slide.title.trim().length > 0) ||
              (slide.subtitle && slide.subtitle.trim().length > 0) ||
              (slide.body && slide.body.trim().length > 0),
            );

            return (
              <CarouselItem key={slide.id}>
                {hasText || (activeVideoAd && activeVideoAd.display_mode === "watch_cta") ? (
                  <div className="relative overflow-hidden rounded-2xl sm:rounded-3xl md:rounded-[32px] bg-emerald-950 text-white min-h-[180px] sm:min-h-[220px] md:min-h-[280px] p-5 sm:p-7 md:p-10 shadow-md flex flex-col justify-center">
                    {isBehindHeroVideo && activeVideoAd ? (
                      <>
                        <video
                          ref={backgroundVideoRef}
                          src={activeVideoAd.video_url}
                          poster={activeVideoAd.thumbnail_url || undefined}
                          autoPlay
                          loop
                          muted={isBackgroundMuted}
                          playsInline
                          className="absolute inset-0 w-full h-full object-cover opacity-50 z-0 pointer-events-none"
                        />
                        {/* Dual Linear-Radial Gradient Mask */}
                        <div className="absolute inset-0 bg-gradient-to-r from-emerald-950/90 via-black/60 to-transparent z-0 pointer-events-none" />
                        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,_var(--tw-gradient-stops))] from-white/10 via-transparent to-black/70 mix-blend-overlay z-0 pointer-events-none" />
                      </>
                    ) : (
                      <>
                        {slide.image_url ? (
                          <>
                            <img
                              src={slide.image_url}
                              alt={slide.title || "ShoppingDestination banner"}
                              className="absolute inset-0 w-full h-full object-cover z-0 opacity-70"
                            />
                            <div className="absolute inset-0 bg-gradient-to-r from-emerald-950/90 via-black/50 to-transparent z-0 pointer-events-none" />
                          </>
                        ) : (
                          <div
                            className="absolute inset-0 opacity-40 mix-blend-overlay z-0"
                            style={{
                              backgroundImage:
                                "radial-gradient(ellipse at 100% 0%, rgba(255,255,255,0.25), transparent 55%), radial-gradient(ellipse at 0% 100%, rgba(0,0,0,0.35), transparent 60%)",
                            }}
                          />
                        )}
                      </>
                    )}

                    {/* Text & Action Overlay */}
                    <div className="relative md:max-w-2xl z-10">
                      <div className="flex items-center gap-2 flex-wrap">
                        {slide.title && slide.title.trim().length > 0 && (
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 backdrop-blur px-3 py-1 text-[10.5px] md:text-xs font-semibold uppercase tracking-wide">
                            <Radio className="h-3 w-3" /> {slide.title}
                          </span>
                        )}
                        {activeVideoAd && activeVideoAd.display_mode === "watch_cta" && (
                          <button
                            onClick={() => setIsVideoModalOpen(true)}
                            className="inline-flex items-center gap-1.5 rounded-full bg-amber-400 text-emerald-950 px-3 py-1 text-[10.5px] md:text-xs font-black uppercase tracking-wide shadow-md hover:bg-amber-300 transition-all animate-pulse"
                          >
                            <Play className="h-3 w-3 fill-emerald-950" />{" "}
                            {activeVideoAd.cta_text || "Watch 30s Ad"}
                          </button>
                        )}
                      </div>
                      {(slide.subtitle?.trim() || slide.title?.trim()) && (
                        <h1 className="mt-3 md:mt-4 font-display text-3xl md:text-4xl lg:text-5xl leading-[1.1] font-bold tracking-tight drop-shadow-md">
                          {slide.subtitle || slide.title}
                        </h1>
                      )}
                      {slide.body && slide.body.trim().length > 0 && (
                        <p className="mt-2 md:mt-3 text-[13.5px] md:text-base leading-snug text-white/90 max-w-[22ch] md:max-w-[42ch] drop-shadow-sm">
                          {slide.body}
                        </p>
                      )}
                      <div className="mt-4 flex flex-wrap items-center gap-3">
                        {slide.link_url && (
                          <Link
                            to={slide.link_url}
                            className="inline-flex items-center gap-2 rounded-full bg-white text-emerald-900 font-semibold text-sm px-5 py-2.5 shadow-sm hover:bg-emerald-50 transition-colors"
                          >
                            {slide.link_text || "Explore"} <ArrowRight className="h-4 w-4" />
                          </Link>
                        )}
                        {activeVideoAd && (
                          <button
                            onClick={() => setIsVideoModalOpen(true)}
                            className="inline-flex items-center gap-2 rounded-full bg-white/20 hover:bg-white/30 text-white font-bold text-sm px-5 py-2.5 backdrop-blur-md border border-white/30 transition-all shadow-md"
                          >
                            <Play className="h-4 w-4 fill-white" /> Watch 30s Ad
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  /* Pure Graphic Promotional Banner — 100% full image centered in the box with zero cropping */
                  <div className="relative w-full overflow-hidden rounded-2xl sm:rounded-3xl bg-[#082a1d] text-white shadow-md border border-emerald-900/30 flex items-center justify-center">
                    {slide.image_url ? (
                      <div className="relative w-full flex items-center justify-center overflow-hidden">
                        {/* Ambient subtle glow backdrop */}
                        <img
                          src={slide.image_url}
                          alt=""
                          aria-hidden="true"
                          className="absolute inset-0 w-full h-full object-cover blur-2xl scale-125 opacity-25 pointer-events-none"
                        />
                        {/* The Main Banner: 100% full image visible, centered in middle, fitting the box */}
                        <img
                          src={slide.image_url}
                          alt={slide.title || "ShoppingDestination promotional banner"}
                          className="relative w-full h-auto max-h-[190px] sm:max-h-[250px] md:max-h-[320px] object-contain object-center z-0 block mx-auto transition-transform duration-300"
                          loading="eager"
                        />
                      </div>
                    ) : (
                      <div className="h-36 sm:h-44 w-full bg-emerald-950 flex items-center justify-center text-white/60 text-sm font-semibold">
                        ShoppingDestination
                      </div>
                    )}

                    {slide.link_url && (
                      <Link
                        to={slide.link_url}
                        className="absolute inset-0 z-10 cursor-pointer"
                        aria-label="Promotional banner link"
                      />
                    )}
                  </div>
                )}

                {/* Floating Sound Control Glass Pill */}
                {isBehindHeroVideo && activeVideoAd && (
                  <button
                    onClick={toggleBackgroundSound}
                    className="absolute bottom-4 right-4 z-20 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-black/60 hover:bg-black/80 backdrop-blur-md border border-white/20 text-white text-xs font-semibold shadow-lg transition-all active:scale-95"
                    title={isBackgroundMuted ? "Unmute Background Audio" : "Mute Background Audio"}
                  >
                    {isBackgroundMuted ? (
                      <>
                        <VolumeX className="h-3.5 w-3.5 text-amber-400" />
                        <span>Tap for Sound</span>
                      </>
                    ) : (
                      <>
                        <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
                        <span className="flex items-end gap-0.5 h-3">
                          <span className="w-0.5 bg-emerald-400 animate-[bounce_0.8s_infinite_100ms] h-full" />
                          <span className="w-0.5 bg-emerald-400 animate-[bounce_0.8s_infinite_200ms] h-2/3" />
                          <span className="w-0.5 bg-emerald-400 animate-[bounce_0.8s_infinite_300ms] h-full" />
                          <span className="w-0.5 bg-emerald-400 animate-[bounce_0.8s_infinite_400ms] h-1/2" />
                        </span>
                      </>
                    )}
                  </button>
                )}
              </CarouselItem>
            );
          })}
        </CarouselContent>
        {slides.length > 1 && (
          <div className="absolute bottom-2.5 sm:bottom-3 md:bottom-4 left-0 right-0 flex justify-center pointer-events-none z-20">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/40 backdrop-blur-md border border-white/10 shadow-sm pointer-events-auto">
              {slides.map((_, index) => (
                <button
                  key={index}
                  className={`h-1.5 transition-all duration-300 rounded-full cursor-pointer ${
                    current === index ? "w-5 bg-white" : "w-1.5 bg-white/45 hover:bg-white/70"
                  }`}
                  onClick={() => apiCarousel?.scrollTo(index)}
                  aria-label={`Go to slide ${index + 1}`}
                />
              ))}
            </div>
          </div>
        )}
      </Carousel>

      <VideoAdModal
        isOpen={isVideoModalOpen}
        onClose={() => setIsVideoModalOpen(false)}
        videoAd={activeVideoAd}
      />
    </section>
  );
}

function FeaturedProducts({ defaultAddress }: { defaultAddress?: any }) {
  const city = defaultAddress?.city;
  const { data: featuredResponse, isLoading } = useQuery({
    queryKey: ["featured-products", city],
    queryFn: () => getFeaturedProducts(city).then((r) => r.data),
    staleTime: 5 * 60 * 1000,
  });

  const rawProducts = featuredResponse?.rows ?? [];
  const products = useMemo(() => {
    return rawProducts.filter((p: any) => {
      const d = checkProductDeliverability(p, defaultAddress);
      return d.isDeliverable;
    });
  }, [rawProducts, defaultAddress]);

  if (isLoading || products.length === 0) return null;

  return (
    <section className="pt-6 md:pt-10">
      <h2 className="font-display text-[22px] md:text-3xl font-bold tracking-tight">
        Featured Products
      </h2>
      <p className="text-[13px] md:text-sm text-muted-foreground">
        Hand-picked picks from our vendors
      </p>
      <div className="mt-4 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 md:gap-4">
        {products.map((product) => {
          const image = product.images?.[0]?.url;
          const isStoreClosed = (product as any).vendor?.is_open === false || (product as any).vendor?.store_availability?.isOpen === false;
          return (
            <Link
              key={product.id}
              to="/vendors/$vendorId"
              params={{ vendorId: product.vendor_id }}
              search={{ product: product.id }}
              className={`group rounded-2xl bg-card border hover:border-primary/40 transition-colors overflow-hidden ${isStoreClosed ? "opacity-75 grayscale-[25%]" : ""}`}
            >
              <div className="aspect-square bg-muted relative">
                {image ? (
                  <img src={image} alt={product.name} className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-muted-foreground">
                    <Heart className="h-8 w-8" />
                  </div>
                )}
                {isStoreClosed && (
                  <div className="absolute inset-x-0 bottom-0 z-[3] bg-zinc-950/85 px-2 py-1 text-center text-[10px] font-black uppercase tracking-wider text-white backdrop-blur-xs border-t border-white/10">
                    Store Closed
                  </div>
                )}
              </div>
              <div className="p-3">
                <h3 className="text-[13px] font-medium truncate group-hover:text-primary transition-colors">
                  {product.name}
                </h3>
                <div className="mt-1 flex items-center gap-1">
                  <Star className="h-3 w-3 text-amber-500 fill-amber-500" />
                  <span className="text-[11px] text-muted-foreground">
                    {product.rating.toFixed(1)} ({product.review_count})
                  </span>
                </div>
                <div className="mt-1 flex items-baseline gap-1">
                  <span className="text-sm font-bold">₹{formatAmount(product.price)}</span>
                  {product.mrp > product.price && (
                    <span className="text-[11px] text-muted-foreground line-through">
                      ₹{formatAmount(product.mrp)}
                    </span>
                  )}
                </div>
              </div>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

function ShopWiseProducts({ defaultAddress }: { defaultAddress?: any }) {
  type StoreVendor = {
    id: string;
    business_name: string;
    logo_url?: string | null;
    is_sponsored?: boolean;
    is_verified?: boolean;
    is_open?: boolean;
    status?: string;
    rating?: number;
    review_count?: number;
    profile?: { logo_url?: string | null };
    latitude?: number | string | null;
    longitude?: number | string | null;
    delivery_radius_km?: number | string | null;
  };
  type ShopProduct = Product & { vendor?: StoreVendor };
  const { data: res, isLoading } = useQuery({
    queryKey: ["products", "shopwise", defaultAddress?.city],
    queryFn: () => {
      const cityParam = defaultAddress?.city ? `&city=${encodeURIComponent(defaultAddress.city)}` : "";
      return api.get<ShopProduct[]>(`/products/homepage?per_page=100&products_per_vendor=10&vendor_is_open=true${cityParam}`);
    },
    staleTime: 30 * 1000,
  });

  const groups = useMemo(() => {
    const rawData: any = res?.data;
    const products: ShopProduct[] = Array.isArray(rawData)
      ? rawData
      : Array.isArray(rawData?.rows)
        ? rawData.rows
        : Array.isArray(rawData?.data)
          ? rawData.data
          : [];
    const map = new Map<string, { vendor: StoreVendor; products: ShopProduct[] }>();
    for (const p of products) {
      const vid = p.vendor_id || p.vendor?.id;
      if (!vid) continue;
      const v: StoreVendor = p.vendor || { id: vid, business_name: "Store" };

      // 1. FILTER OUT REJECTED / SUSPENDED SHOPS
      if (v.status === "rejected" || v.status === "suspended") continue;

      // 2. FILTER OUT OUT-OF-RANGE SHOPS: only show vendors within customer delivery radius
      if (defaultAddress?.latitude && defaultAddress?.longitude && v.latitude && v.longitude) {
        const custLat = Number(defaultAddress.latitude);
        const custLng = Number(defaultAddress.longitude);
        const vLat = Number(v.latitude);
        const vLng = Number(v.longitude);
        if (custLat > 5 && custLng > 60 && vLat > 5 && vLng > 60) {
          const distKm = getDistanceKm(custLat, custLng, vLat, vLng);
          const maxRadius = Number(v.delivery_radius_km || 10);
          if (distKm > maxRadius) continue;
        }
      }

      // 3. FILTER BY CITY: ensure data from different cities is properly separated
      if (defaultAddress?.city && (v as any).city) {
        if (!citiesMatch(defaultAddress.city, (v as any).city)) continue;
      }

      if (!map.has(vid)) {
        map.set(vid, { vendor: v, products: [] });
      }
      map.get(vid)!.products.push(p);
    }
    return Array.from(map.values()).sort((a, b) => {
      const aOpen = a.vendor?.is_open !== false && (a.vendor as any)?.store_availability?.isOpen !== false;
      const bOpen = b.vendor?.is_open !== false && (b.vendor as any)?.store_availability?.isOpen !== false;
      if (aOpen !== bOpen) return bOpen ? 1 : -1;
      return (
        Number(b.vendor?.is_sponsored) - Number(a.vendor?.is_sponsored) ||
        a.vendor?.business_name?.localeCompare(b.vendor?.business_name || "")
      );
    });
  }, [res?.data, defaultAddress?.latitude, defaultAddress?.longitude, defaultAddress?.city]);

  const totalShops = groups.length;

  if (isLoading) {
    return (
      <section className="pt-6 md:pt-10">
        <h2 className="font-display text-[22px] md:text-3xl font-bold tracking-tight">
          All Products by Shop
        </h2>
        <p className="text-[13px] md:text-sm text-muted-foreground">Loading shops & products…</p>
        <div className="mt-4 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 md:gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="rounded-2xl border bg-card p-3 animate-pulse">
              <div className="aspect-square rounded-xl bg-muted" />
              <div className="mt-3 h-3.5 w-3/4 rounded-full bg-muted" />
              <div className="mt-2 h-3 w-1/2 rounded-full bg-muted" />
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (groups.length === 0) return null;

  return (
    <section className="pt-6 md:pt-10">
      <div className="flex items-end justify-between">
        <div>
          <h2 className="font-display text-[22px] md:text-3xl font-bold tracking-tight">
            All Products by Shop
          </h2>
          <p className="text-[13px] md:text-sm text-muted-foreground">
            {totalShops} shop{totalShops === 1 ? "" : "s"} · Buy from one store per order
          </p>
        </div>
        <Link to="/vendors" className="text-sm md:text-base font-semibold text-primary">
          All shops →
        </Link>
      </div>

      <div className="mt-4 space-y-8 md:space-y-10">
        {groups.map((group) => {
          const v = group.vendor;
          const logo = v.logo_url || v.profile?.logo_url;
          const hasRating = typeof v.rating === "number" && v.rating > 0;
          const isOpen =
            v.is_open !== false &&
            (v as any).store_availability?.isOpen !== false &&
            v.status !== "rejected" &&
            v.status !== "suspended";

          return (
            <div key={v.id} className="rounded-3xl border bg-card p-4 md:p-6 shadow-sm">
              <div className="flex items-center gap-3 md:gap-4">
                <Link
                  to="/vendors/$vendorId"
                  params={{ vendorId: v.id }}
                  className="relative h-14 w-14 md:h-16 md:w-16 shrink-0 overflow-hidden rounded-2xl bg-muted border"
                >
                  {logo ? (
                    <img src={logo} alt={v.business_name} className="h-full w-full object-cover" />
                  ) : (
                    <span className="grid h-full w-full place-items-center text-muted-foreground">
                      <Store className="h-6 w-6" />
                    </span>
                  )}
                  {v.is_sponsored && (
                    <span className="absolute -bottom-0.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-amber-500 px-2 py-0.5 text-[8.5px] font-black uppercase tracking-wider text-white shadow-sm">
                      Promoted
                    </span>
                  )}
                </Link>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <Link
                      to="/vendors/$vendorId"
                      params={{ vendorId: v.id }}
                      className="truncate font-display text-[16px] md:text-lg font-bold hover:text-primary transition-colors"
                    >
                      {v.business_name || "Store"}
                    </Link>
                    {v.is_verified && (
                      <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground text-[9px]">
                        ✓
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[11.5px] md:text-xs text-muted-foreground">
                    {hasRating && v.rating != null && (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100/80 px-1.5 py-0.5 text-[10px] font-black text-amber-700">
                        <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />
                        {v.rating.toFixed(1)}
                        {typeof v.review_count === "number" && v.review_count > 0 && (
                          <span className="font-semibold text-amber-600 ml-0.5">
                            ({v.review_count})
                          </span>
                        )}
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1 font-semibold ${
                        isOpen ? "text-emerald-600" : "text-rose-600 dark:text-rose-400"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          isOpen ? "bg-emerald-500" : "bg-rose-500"
                        }`}
                      />
                      {isOpen
                        ? "Open now"
                        : (v as any).store_availability?.nextOpenTime
                          ? `Closed · Opens ${(v as any).store_availability.nextOpenTime}`
                          : "Closed"}
                    </span>
                    <span>{group.products.length} products</span>
                  </div>
                </div>

                <Link
                  to="/vendors/$vendorId"
                  params={{ vendorId: v.id }}
                  className="hidden sm:inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-background px-3 py-1.5 text-xs font-semibold text-foreground hover:border-primary/40 hover:text-primary transition-colors"
                >
                  Visit shop <ChevronRight className="h-3.5 w-3.5" />
                </Link>
              </div>

              <div className="mt-4 flex overflow-x-auto gap-3 md:gap-4 pb-4 snap-x hide-scrollbar">
                {group.products.map((p) => (
                  <div key={p.id} className="shrink-0 snap-start w-[140px] md:w-[180px]">
                    <ProductCard
                      product={{
                        ...p,
                        vendor: {
                          ...(p.vendor || v),
                          is_open: isOpen,
                          store_availability:
                            (p.vendor as any)?.store_availability ||
                            (v as any).store_availability,
                        } as any,
                      }}
                      linkTo="/vendors/$vendorId"
                      linkParams={{ vendorId: v.id }}
                      linkSearch={{ product: p.id }}
                    />
                  </div>
                ))}
              </div>

              <Link
                to="/vendors/$vendorId"
                params={{ vendorId: v.id }}
                className="mt-4 inline-flex sm:hidden items-center gap-1 text-[13px] font-semibold text-primary"
              >
                Visit shop <ChevronRight className="h-4 w-4" />
              </Link>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Categories() {
  const { data: res, isLoading } = useQuery({
    queryKey: ["publicCategories"],
    queryFn: async () => {
      const r = await api.get<any[]>("/categories");
      if (!r.success) {
        throw new Error(r.error?.message || "Failed to load categories");
      }
      return r;
    },
    staleTime: 5 * 60 * 1000,
    retry: 3,
  });

  const dbCats = res?.data || [];
  const activeCats = dbCats.filter((c: any) => c.is_active !== false);
  const VISIBLE_COUNT = 6;
  const [showAll, setShowAll] = useState(false);
  const hasMore = activeCats.length > VISIBLE_COUNT;
  const visibleCats = !showAll && hasMore ? activeCats.slice(0, VISIBLE_COUNT) : activeCats;

  return (
    <section className="px-4 md:px-0 pt-6 md:pt-10">
      <h2 className="font-display text-[22px] md:text-3xl font-bold tracking-tight">
        Shop by category
      </h2>
      <p className="text-[13px] md:text-sm text-muted-foreground">Everything your gali offers</p>
      <div className="mt-4 grid grid-cols-4 md:grid-cols-8 gap-4 md:gap-6 px-1">
        <Link
          to="/street-vendors"
          className="flex flex-col items-center gap-1.5 md:gap-2 tap-highlight-none"
        >
          <div className="grid aspect-square w-full place-items-center rounded-2xl bg-emerald-700 text-white shadow-sm">
            <MapPin className="h-7 w-7 md:h-8 md:w-8" strokeWidth={1.75} />
          </div>
          <span className="text-[11.5px] md:text-[13px] font-medium text-center leading-tight">
            Live Vendor
          </span>
        </Link>
        {isLoading && activeCats.length === 0 && (
          <>
            {[1, 2, 3, 4, 5, 6, 7].map((i) => (
              <div key={i} className="flex flex-col items-center gap-1.5 md:gap-2 animate-pulse">
                <div className="grid aspect-square w-full place-items-center rounded-2xl bg-muted" />
                <div className="h-3 w-12 rounded bg-muted/60" />
              </div>
            ))}
          </>
        )}
        {visibleCats.map((c: any) => (
          <Link
            key={c.id}
            to="/categories/$categorySlug"
            params={{ categorySlug: c.slug }}
            className="flex flex-col items-center gap-1.5 md:gap-2 tap-highlight-none"
          >
            <div className="grid aspect-square w-full place-items-center rounded-2xl bg-muted text-muted-foreground overflow-hidden shadow-sm">
              {c.image_url ? (
                <img src={c.image_url} alt={c.name} className="w-full h-full object-cover" />
              ) : c.icon ? (
                <span className="text-3xl md:text-4xl">{c.icon}</span>
              ) : (
                <ShoppingBasket className="h-7 w-7 md:h-8 md:w-8" strokeWidth={1.75} />
              )}
            </div>
            <span className="text-[11.5px] md:text-[13px] font-medium text-center leading-tight">
              {c.name}
            </span>
          </Link>
        ))}
        {hasMore && (
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="flex flex-col items-center gap-1.5 md:gap-2 tap-highlight-none"
          >
            <div className="grid aspect-square w-full place-items-center rounded-2xl bg-emerald-50 text-primary shadow-sm">
              {showAll ? (
                <ChevronUp className="h-7 w-7 md:h-8 md:w-8" strokeWidth={2} />
              ) : (
                <Plus className="h-7 w-7 md:h-8 md:w-8" strokeWidth={2} />
              )}
            </div>
            <span className="text-[11.5px] md:text-[13px] font-medium text-center leading-tight">
              {showAll ? "Show less" : "Show more"}
            </span>
          </button>
        )}
      </div>
    </section>
  );
}

function LiveBanner() {
  return (
    <section className="px-4 md:px-0 pt-6 md:pt-10">
      <Link
        to="/street-vendors"
        className="flex items-center gap-3 md:gap-4 rounded-2xl md:rounded-3xl bg-emerald-700 text-white px-4 md:px-6 py-4 md:py-5 shadow-[0_12px_30px_-16px_rgba(16,80,50,0.6)]"
      >
        <span className="grid h-10 w-10 md:h-12 md:w-12 place-items-center rounded-full bg-white/15">
          <MapPin className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[10.5px] md:text-xs font-semibold uppercase tracking-wide text-white/85">
            <span className="h-1.5 w-1.5 rounded-full bg-red-400 animate-pulse" /> Live now
          </div>
          <div className="mt-0.5 font-semibold text-[15px] md:text-lg">
            🔥 Live vendors near you - Order fresh now!
          </div>
        </div>
        <ArrowRight className="h-5 w-5" />
      </Link>
    </section>
  );
}

function isRoamingVendor(v: any): boolean {
  return (
    v.roaming === true ||
    v.vendor?.roaming === true ||
    v.profile?.roaming === true ||
    v.vendor_type === "roaming"
  );
}

function SponsoredVendors({ defaultAddress }: { defaultAddress?: any }) {
  const { data: res, isLoading } = useQuery({
    queryKey: ["vendors", "sponsored", defaultAddress?.city],
    queryFn: () => {
      const cityParam = defaultAddress?.city ? `?city=${encodeURIComponent(defaultAddress.city)}` : "";
      return api.get<any[]>(`/vendors${cityParam}`);
    },
  });

  const rawData: any = res?.data;
  const rawList: any[] = Array.isArray(rawData)
    ? rawData
    : Array.isArray(rawData?.data)
      ? rawData.data
      : Array.isArray(rawData?.vendors)
        ? rawData.vendors
        : Array.isArray(res)
          ? (res as any)
          : [];
  const sponsoredList = rawList.filter((v: any) => {
    if (v.is_sponsored !== true) return false;
    // 1. FILTER OUT CLOSED SHOPS: only show opened stores
    if (v.is_open === false || v.status === "rejected" || v.status === "suspended") return false;
    // 2. FILTER OUT OUT-OF-RANGE SHOPS: only show vendors within customer delivery radius
    if (defaultAddress?.latitude && defaultAddress?.longitude && v.latitude && v.longitude) {
      const custLat = Number(defaultAddress.latitude);
      const custLng = Number(defaultAddress.longitude);
      const vLat = Number(v.latitude);
      const vLng = Number(v.longitude);
      if (custLat > 5 && custLng > 60 && vLat > 5 && vLng > 60) {
        const distKm = getDistanceKm(custLat, custLng, vLat, vLng);
        const maxRadius = Number(v.delivery_radius_km || 10);
        if (distKm > maxRadius) return false;
      }
    }
    // 3. FILTER BY CITY
    if (defaultAddress?.city && v.city) {
      if (!citiesMatch(defaultAddress.city, v.city)) return false;
    }
    return true;
  });

  if (isLoading || sponsoredList.length === 0) return null;

  return (
    <section className="pt-6 md:pt-10">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-amber-500/10 text-amber-600 border border-amber-500/20">
            <Star className="h-4 w-4 fill-amber-500 text-amber-500" />
          </div>
          <div>
            <h2 className="font-display text-lg md:text-2xl font-bold tracking-tight">
              Featured & Promoted Vendors
            </h2>
            <p className="text-xs text-muted-foreground">Top recommended stores & partners</p>
          </div>
        </div>
        <span className="px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider bg-amber-500/15 text-amber-700 border border-amber-500/30 rounded-full">
          Sponsored
        </span>
      </div>

      <div className="flex gap-4 overflow-x-auto pb-4 pt-1 snap-x no-scrollbar">
        {sponsoredList.map((v) => {
          const logo = v.logo_url || v.profile?.logo_url;
          return (
            <Link
              key={v.id}
              to="/vendors/$vendorId"
              params={{ vendorId: v.id }}
              className="snap-start shrink-0 w-[240px] md:w-[280px] rounded-3xl bg-gradient-to-b from-amber-500/5 via-card to-card border border-amber-500/30 p-4 shadow-md hover:shadow-lg hover:border-amber-500/60 transition-all group relative overflow-hidden"
            >
              <div className="absolute top-2.5 right-2.5 z-10 px-2 py-0.5 text-[9px] font-black uppercase tracking-wider bg-amber-500 text-white rounded-full shadow-xs">
                Promoted
              </div>

              <div className="flex items-center gap-3">
                <div className="h-14 w-14 rounded-2xl bg-muted overflow-hidden border border-border shrink-0 group-hover:scale-105 transition-transform">
                  {logo ? (
                    <img src={logo} alt={v.business_name} className="h-full w-full object-cover" />
                  ) : (
                    <div className="h-full w-full grid place-items-center bg-muted p-2">
                      <Logo className="h-full w-full object-contain" />
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="font-bold text-sm truncate text-foreground group-hover:text-amber-600 transition-colors">
                    {v.business_name}
                  </h3>
                  <p className="text-xs text-muted-foreground truncate">
                    {v.profile?.description || v.category || "Featured Partner"}
                  </p>
                  <div className="mt-1 flex items-center gap-1 text-[11px] font-bold text-amber-700">
                    <Star className="h-3 w-3 fill-amber-500 text-amber-500" />
                    {typeof v.rating === "number" && v.rating > 0 ? v.rating.toFixed(1) : "4.9"}
                    <span className="text-muted-foreground font-normal ml-1">
                      ({v.review_count || 12}+ reviews)
                    </span>
                  </div>
                </div>
              </div>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

function LiveVendors({ defaultAddress }: { defaultAddress?: any }) {
  const { data: res, isLoading } = useQuery({
    queryKey: ["vendors", "live", defaultAddress?.latitude, defaultAddress?.longitude, defaultAddress?.city],
    queryFn: async () => {
      const cityParam = defaultAddress?.city ? `&city=${encodeURIComponent(defaultAddress.city)}` : "";
      if (defaultAddress?.latitude && defaultAddress?.longitude) {
        const nearbyRes = await api.get<any[]>(
          `/vendors/nearby?lat=${defaultAddress.latitude}&lng=${defaultAddress.longitude}&radius=25${cityParam}`
        );
        const rawData: any = nearbyRes?.data;
        const items = Array.isArray(rawData)
          ? rawData
          : Array.isArray(rawData?.data)
            ? rawData.data
            : Array.isArray(rawData?.vendors)
              ? rawData.vendors
              : [];
        if (items.length > 0) {
          return nearbyRes;
        }
      }
      return api.get<any[]>(`/vendors?${cityParam.replace('&', '')}`);
    },
  });

  const rawData: any = res?.data;
  const rawList: any[] = Array.isArray(rawData)
    ? rawData
    : Array.isArray(rawData?.data)
      ? rawData.data
      : Array.isArray(rawData?.vendors)
        ? rawData.vendors
        : Array.isArray(res)
          ? (res as any)
          : [];

  const normalizedList = rawList.map((item: any) =>
    item.vendor
      ? {
          ...item.vendor,
          distance_km: item.distance_km ?? item.distance,
          eta_min: item.eta_min ?? item.eta,
        }
      : item,
  );

  const roamingOnly = normalizedList.filter((v: any) => {
    if (!isRoamingVendor(v)) return false;
    const isVendorOpen =
      v.is_open !== false &&
      (v as any).store_availability?.isOpen !== false &&
      v.status !== "rejected" &&
      v.status !== "suspended";
    if (!isVendorOpen) return false;
    if (defaultAddress?.latitude && defaultAddress?.longitude && v.latitude && v.longitude) {
      const custLat = Number(defaultAddress.latitude);
      const custLng = Number(defaultAddress.longitude);
      const vLat = Number(v.latitude);
      const vLng = Number(v.longitude);
      if (custLat > 5 && custLng > 60 && vLat > 5 && vLng > 60) {
        const distKm = getDistanceKm(custLat, custLng, vLat, vLng);
        const maxRadius = Number(v.delivery_radius_km || 10);
        if (distKm > maxRadius) return false;
      }
    }
    if (defaultAddress?.city && v.city) {
      if (!citiesMatch(defaultAddress.city, v.city)) return false;
    }
    return true;
  });
  const list = roamingOnly.slice(0, 6);

  return (
    <section className="pt-6 md:pt-10">
      <div className="flex items-end justify-between">
        <div>
          <h2 className="font-display text-[22px] md:text-3xl font-bold tracking-tight flex items-center gap-2">
            <span className="relative flex h-3 w-3">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500" />
            </span>
            Live street vendors near you
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Moving street vendors & carts in your neighborhood
          </p>
        </div>
        <Link to="/street-vendors" className="text-sm md:text-base font-semibold text-primary">
          See map →
        </Link>
      </div>

      {isLoading && list.length === 0 ? (
        <div className="mt-5 text-muted-foreground text-sm flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-500" /> Loading live vendors...
        </div>
      ) : list.length === 0 ? (
        <div className="mt-5 text-muted-foreground text-sm">
          No live street vendors found nearby.
        </div>
      ) : (
        <div className="mt-4 md:mt-6 flex md:grid md:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-6 overflow-x-auto md:overflow-visible no-scrollbar pb-2 md:pb-0 snap-x snap-mandatory">
          {list.map((v) => {
            const coverUrl =
              v.banner_url ||
              (Array.isArray(v.banner_urls) && v.banner_urls[0]) ||
              v.logo_url ||
              "https://images.unsplash.com/photo-1542838132-92c53300491e?w=800&h=600&fit=crop";
            const logoUrl = v.logo_url || null;
            let tags = ["Live Vendor"];
            const rawTags = v.tags;
            if (Array.isArray(rawTags) && rawTags.length > 0) {
              tags = rawTags;
            } else if (typeof rawTags === "string" && rawTags.trim()) {
              try {
                const parsed = JSON.parse(rawTags);
                if (Array.isArray(parsed) && parsed.length > 0) tags = parsed;
                else tags = [];
              } catch (e) {}
              if (tags.length === 0) {
                tags = rawTags
                  .split(",")
                  .map((t) => t.trim())
                  .filter(Boolean);
              }
            }
            const deliveryTime =
              v.estimated_delivery_time ||
              v.delivery_configs?.estimated_delivery_time ||
              (typeof v.eta_min === "number" ? `${v.eta_min} mins` : "20-30 mins");
            const hasDistance = typeof v.distance_km === "number";
            const distance = hasDistance ? v.distance_km.toFixed(1) : "0.8";

            return (
              <Link
                key={v.id}
                to="/vendors/$vendorId"
                params={{ vendorId: v.id }}
                className="group snap-start shrink-0 md:shrink w-[84%] sm:w-[320px] md:w-auto rounded-3xl bg-card border overflow-hidden shadow-soft hover:shadow-glow hover:border-emerald-500/50 transition-all duration-300 flex flex-col"
              >
                {/* Large Cover */}
                <div className="relative h-36 sm:h-44 w-full bg-muted overflow-hidden">
                  <img
                    src={coverUrl}
                    alt={v.business_name}
                    className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                    loading="lazy"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent" />

                  {/* Top Badges */}
                  <div className="absolute top-3 left-3 right-3 flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600/90 backdrop-blur-md px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider text-white shadow-md">
                      <span className="h-1.5 w-1.5 rounded-full bg-red-400 animate-ping" /> LIVE
                      CART
                    </span>

                    <span className="inline-flex items-center gap-1 rounded-full bg-black/60 backdrop-blur-md px-2.5 py-0.5 text-[10.5px] font-bold text-amber-400">
                      <Star className="h-3 w-3 fill-amber-400" />
                      {typeof v.rating === "number" && v.rating > 0 ? v.rating.toFixed(1) : "4.9"}
                      {typeof v.review_count === "number" && v.review_count > 0 && (
                        <span className="text-white/80 font-normal ml-0.5">({v.review_count})</span>
                      )}
                    </span>
                  </div>

                  {/* Logo overlay on bottom left */}
                  <div className="absolute bottom-2.5 left-3 flex items-center gap-2.5">
                    {logoUrl ? (
                      <img
                        src={logoUrl}
                        alt={v.business_name}
                        className="h-11 w-11 rounded-2xl object-cover ring-2 ring-background shadow-md bg-card"
                      />
                    ) : (
                      <div className="h-11 w-11 rounded-2xl bg-emerald-100 text-emerald-700 ring-2 ring-background shadow-md flex items-center justify-center font-black text-sm">
                        {v.business_name?.substring(0, 1) || "V"}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1">
                        <h3 className="font-bold text-base text-white truncate drop-shadow-sm">
                          {v.business_name}
                        </h3>
                        {v.is_verified && (
                          <span className="grid h-4 w-4 place-items-center rounded-full bg-emerald-500 text-white text-[9px] font-black shrink-0">
                            ✓
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Card Content */}
                <div className="p-4 flex-1 flex flex-col justify-between space-y-3">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1 text-emerald-600 font-bold">
                      <Clock className="h-3.5 w-3.5" /> ~{deliveryTime}
                    </span>
                    <span className="inline-flex items-center gap-1 font-medium text-foreground">
                      <MapPin className="h-3.5 w-3.5 text-primary" /> {distance} km away
                    </span>
                  </div>

                  <div className="pt-2 border-t border-border/60 flex items-center justify-between text-xs">
                    <span className="text-muted-foreground truncate font-medium">
                      {v.address || v.city || "Nearby Street / Colony"}
                    </span>
                    <span className="text-primary font-bold inline-flex items-center gap-0.5 shrink-0 group-hover:translate-x-0.5 transition-transform">
                      View Cart →
                    </span>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}

function ShopsNearYou({ defaultAddress }: { defaultAddress?: any }) {
  const { data: res, isLoading } = useQuery({
    queryKey: ["vendors", "shops", defaultAddress?.latitude, defaultAddress?.longitude, defaultAddress?.city],
    queryFn: async () => {
      const cityParam = defaultAddress?.city ? `&city=${encodeURIComponent(defaultAddress.city)}` : "";
      if (defaultAddress?.latitude && defaultAddress?.longitude) {
        const nearbyRes = await api.get<any[]>(
          `/vendors/nearby?lat=${defaultAddress.latitude}&lng=${defaultAddress.longitude}&radius=25${cityParam}`
        );
        const rawData: any = nearbyRes?.data;
        const items = Array.isArray(rawData)
          ? rawData
          : Array.isArray(rawData?.data)
            ? rawData.data
            : Array.isArray(rawData?.vendors)
              ? rawData.vendors
              : [];
        if (items.length > 0) {
          return nearbyRes;
        }
      }
      return api.get<any[]>(`/vendors?${cityParam.replace('&', '')}`);
    },
  });

  const rawData: any = res?.data;
  const rawList: any[] = Array.isArray(rawData)
    ? rawData
    : Array.isArray(rawData?.data)
      ? rawData.data
      : Array.isArray(rawData?.vendors)
        ? rawData.vendors
        : Array.isArray(res)
          ? (res as any)
          : [];

  const normalizedList = rawList.map((item: any) =>
    item.vendor
      ? {
          ...item.vendor,
          distance_km: item.distance_km ?? item.distance,
          eta_min: item.eta_min ?? item.eta,
        }
      : item,
  );

  const nearbyNonRoaming = normalizedList.filter((v) => {
    if (isRoamingVendor(v)) return false;
    if (v.status === "rejected" || v.status === "suspended") return false;
    // 2. FILTER OUT OUT-OF-RANGE SHOPS: only show vendors within customer delivery radius
    if (defaultAddress?.latitude && defaultAddress?.longitude && v.latitude && v.longitude) {
      const custLat = Number(defaultAddress.latitude);
      const custLng = Number(defaultAddress.longitude);
      const vLat = Number(v.latitude);
      const vLng = Number(v.longitude);
      if (custLat > 5 && custLng > 60 && vLat > 5 && vLng > 60) {
        const distKm = getDistanceKm(custLat, custLng, vLat, vLng);
        const maxRadius = Number(v.delivery_radius_km || 10);
        if (distKm > maxRadius) return false;
      }
    }
    // 3. FILTER BY CITY
    if (defaultAddress?.city && v.city) {
      if (!citiesMatch(defaultAddress.city, v.city)) return false;
    }
    return true;
  });

  // Sort open stores first, then sponsored, then closest
  const sortedShops = [...nearbyNonRoaming].sort((a, b) => {
    const aOpen = a.is_open !== false && (a as any).store_availability?.isOpen !== false;
    const bOpen = b.is_open !== false && (b as any).store_availability?.isOpen !== false;
    if (aOpen !== bOpen) return bOpen ? 1 : -1;
    return (
      Number(b.is_sponsored) - Number(a.is_sponsored) ||
      (a.distance_km ?? 999) - (b.distance_km ?? 999)
    );
  });
  const list = sortedShops.slice(0, 6);

  return (
    <section className="pt-6 md:pt-10">
      <div className="flex items-end justify-between">
        <div>
          <h2 className="font-display text-[22px] md:text-3xl font-bold tracking-tight">
            Local shops near you
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Kirana, organic stores & neighborhood markets
          </p>
        </div>
        <Link to="/vendors" className="text-sm md:text-base font-semibold text-primary">
          See all →
        </Link>
      </div>

      {isLoading && list.length === 0 ? (
        <div className="mt-5 text-muted-foreground text-sm flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin text-primary" /> Loading shops...
        </div>
      ) : list.length === 0 ? (
        <div className="mt-5 text-muted-foreground text-sm">No local shops found nearby.</div>
      ) : (
        <div className="mt-4 md:mt-6 flex md:grid md:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-6 overflow-x-auto md:overflow-visible no-scrollbar pb-2 md:pb-0 snap-x snap-mandatory">
          {list.map((v) => {
            const coverUrl =
              v.banner_url ||
              (Array.isArray(v.banner_urls) && v.banner_urls[0]) ||
              v.logo_url ||
              "https://images.unsplash.com/photo-1542838132-92c53300491e?w=800&h=600&fit=crop";
            const logoUrl = v.logo_url || null;
            let tags = ["Local vendor"];
            const rawTags = v.tags;
            if (Array.isArray(rawTags) && rawTags.length > 0) {
              tags = rawTags;
            } else if (typeof rawTags === "string" && rawTags.trim()) {
              try {
                const parsed = JSON.parse(rawTags);
                if (Array.isArray(parsed) && parsed.length > 0) tags = parsed;
                else tags = [];
              } catch (e) {}
              if (tags.length === 0) {
                tags = rawTags
                  .split(",")
                  .map((t) => t.trim())
                  .filter(Boolean);
              }
            }
            const deliveryTime =
              v.estimated_delivery_time ||
              v.delivery_configs?.estimated_delivery_time ||
              (typeof v.eta_min === "number" ? `${v.eta_min} mins` : "20-30 mins");

            const isShopOpen = v.is_open !== false && (v as any).store_availability?.isOpen !== false;

            return (
              <Link
                key={v.id}
                to="/vendors/$vendorId"
                params={{ vendorId: v.id }}
                className={`group snap-start shrink-0 md:shrink w-[84%] sm:w-[320px] md:w-auto rounded-3xl bg-card border overflow-hidden shadow-soft hover:shadow-glow hover:border-primary/50 transition-all duration-300 flex flex-col ${!isShopOpen ? "opacity-80 grayscale-[20%]" : ""}`}
              >
                {/* Large Store Banner Cover */}
                <div className="relative h-36 sm:h-44 w-full bg-muted overflow-hidden">
                  <img
                    src={coverUrl}
                    alt={v.business_name}
                    className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                    loading="lazy"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent" />

                  {/* Badges Overlay */}
                  <div className="absolute top-3 left-3 right-3 flex items-center justify-between">
                    {!isShopOpen ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-rose-600 text-white px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider shadow-md">
                        Closed
                      </span>
                    ) : v.is_sponsored ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500 text-slate-950 px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider shadow-md">
                        <Sparkles className="h-3 w-3 fill-slate-950" /> Featured
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-black/50 backdrop-blur-md text-white px-2.5 py-0.5 text-[10px] font-bold">
                        <Store className="h-3 w-3 text-emerald-400" /> {v.category || tags[0]}
                      </span>
                    )}

                    <span className="inline-flex items-center gap-1 rounded-full bg-black/60 backdrop-blur-md px-2.5 py-0.5 text-[10.5px] font-bold text-amber-400">
                      <Star className="h-3 w-3 fill-amber-400" />
                      {typeof v.rating === "number" && v.rating > 0 ? v.rating.toFixed(1) : "4.8"}
                      {typeof v.review_count === "number" && v.review_count > 0 && (
                        <span className="text-white/80 font-normal ml-0.5">({v.review_count})</span>
                      )}
                    </span>
                  </div>

                  {/* Logo overlay on bottom left */}
                  <div className="absolute bottom-2.5 left-3 flex items-center gap-2.5">
                    {logoUrl ? (
                      <img
                        src={logoUrl}
                        alt={v.business_name}
                        className="h-11 w-11 rounded-2xl object-cover ring-2 ring-background shadow-md bg-card"
                      />
                    ) : (
                      <div className="h-11 w-11 rounded-2xl bg-emerald-100 text-emerald-700 ring-2 ring-background shadow-md flex items-center justify-center font-black text-sm">
                        {v.business_name?.substring(0, 1) || "S"}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1">
                        <h3 className="font-bold text-base text-white truncate drop-shadow-sm">
                          {v.business_name}
                        </h3>
                        {v.is_verified && (
                          <span className="grid h-4 w-4 place-items-center rounded-full bg-emerald-500 text-white text-[9px] font-black shrink-0">
                            ✓
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Card Content */}
                <div className="p-4 flex-1 flex flex-col justify-between space-y-3">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    {isShopOpen ? (
                      <span className="inline-flex items-center gap-1 text-emerald-600 font-bold">
                        <Clock className="h-3.5 w-3.5" /> {deliveryTime}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 font-bold">
                        <Clock className="h-3.5 w-3.5" /> {(v as any).store_availability?.nextOpenTime ? `Opens ${(v as any).store_availability.nextOpenTime}` : "Store Closed"}
                      </span>
                    )}
                    {typeof v.distance_km === "number" ? (
                      <span className="inline-flex items-center gap-1 font-medium text-foreground">
                        <MapPin className="h-3.5 w-3.5 text-primary" /> {v.distance_km.toFixed(1)}{" "}
                        km away
                      </span>
                    ) : (
                      <span className="text-muted-foreground">{v.city || "Neighborhood"}</span>
                    )}
                  </div>

                  <div className="pt-2 border-t border-border/60 flex items-center justify-between text-xs">
                    <span className="text-muted-foreground truncate font-medium">
                      {v.address || `${v.city || "Local Store"}`}
                    </span>
                    <span className="text-primary font-bold inline-flex items-center gap-0.5 shrink-0 group-hover:translate-x-0.5 transition-transform">
                      Visit Store →
                    </span>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}

function RecentlyViewed({ defaultAddress }: { defaultAddress?: any }) {
  const { user } = useAuth();
  const { addToCart } = useCart();
  const city = defaultAddress?.city;

  const { data: res, isLoading } = useQuery({
    queryKey: ["recently_viewed", city],
    queryFn: () => {
      const cityParam = city ? `?city=${encodeURIComponent(city)}` : "";
      return api.get<any[]>(`/users/me/recently-viewed${cityParam}`);
    },
    enabled: !!user,
  });

  const rawList = res?.data || [];
  const list = useMemo(() => {
    return rawList.filter((entry) => {
      const p = entry?.product ?? entry;
      const d = checkProductDeliverability(p, defaultAddress);
      return d.reason !== "DIFFERENT_CITY" && d.reason !== "OUT_OF_RADIUS";
    });
  }, [rawList, defaultAddress]);

  if (!user || list.length === 0) return null;

  return (
    <section className="pt-6 md:pt-10">
      <h2 className="font-display text-[22px] md:text-3xl font-bold tracking-tight">
        Recently Viewed
      </h2>

      {isLoading ? (
        <div className="mt-5">Loading...</div>
      ) : (
        <div className="mt-3 md:mt-5 flex md:grid md:grid-cols-4 lg:grid-cols-6 gap-3 md:gap-4 overflow-x-auto md:overflow-visible no-scrollbar pb-1 md:pb-0 snap-x snap-mandatory">
          {list.map((entry) => {
            const p = entry?.product ?? entry;
            const disc = p.mrp > p.price ? Math.round(((p.mrp - p.price) / p.mrp) * 100) : 0;
            const imageUrl =
              p.image ||
              p.images?.[0]?.url ||
              "https://images.unsplash.com/photo-1512621776951-a57141f2eefd?w=800&h=600&fit=crop";
            const cartProduct = {
              id: p.id,
              name: p.name,
              slug: p.slug || p.name,
              price: Number(p.price),
              mrp: Number(p.mrp ?? p.price ?? 0),
              unit: p.unit || "",
              vendor_id: p.vendor_id,
              category_id: p.category_id || "",
              rating: p.rating || 0,
              review_count: p.review_count || 0,
              is_active: true,
              is_featured: false,
              images: p.image ? [{ url: p.image }] : [],
            };

            return (
              <Link
                key={p.id}
                to="/vendors/$vendorId"
                params={{ vendorId: p.vendor_id }}
                search={{ product: p.id }}
                className="snap-start shrink-0 md:shrink w-[46%] md:w-auto rounded-2xl bg-card border overflow-hidden shadow-sm hover:border-primary/40 transition-colors"
              >
                <div className="relative aspect-square bg-muted">
                  <img
                    src={imageUrl}
                    alt={p.name}
                    className="h-full w-full object-cover"
                    loading="lazy"
                  />
                  {disc > 0 && (
                    <span className="absolute top-2 left-2 rounded-full bg-emerald-700 px-2 py-0.5 text-[10px] font-bold text-white">
                      {disc}% OFF
                    </span>
                  )}
                </div>
                <div className="p-3">
                  <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary">
                    <Star className="h-3 w-3 fill-primary text-primary" /> {p.rating || "0.0"}
                  </div>
                  <h3 className="mt-0.5 font-semibold text-[14px] truncate">{p.name}</h3>
                  <p className="text-[11.5px] text-muted-foreground">{p.unit}</p>
                  <div className="mt-2 flex items-center justify-between">
                    <div>
                      <span className="font-bold text-[15px]">₹{formatAmount(p.price)}</span>
                    </div>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}

function Trending({ defaultAddress }: { defaultAddress?: any }) {
  const { addToCart } = useCart();
  const { isWishlisted, toggleWishlist } = useWishlist();
  const city = defaultAddress?.city;
  const { data: res, isLoading } = useQuery({
    queryKey: ["products", "trending", city],
    queryFn: () => {
      const cityParam = city ? `?city=${encodeURIComponent(city)}` : "";
      return api.get<any[]>(`/products/trending${cityParam}`);
    },
  });
  const rawList = res?.data || [];
  const list = useMemo(() => {
    return rawList
      .filter((p: any) => {
        const d = checkProductDeliverability(p, defaultAddress);
        return d.isDeliverable;
      })
      .slice(0, 6);
  }, [rawList, defaultAddress]);

  return (
    <section className="pt-6 md:pt-10">
      <h2 className="font-display text-[22px] md:text-3xl font-bold tracking-tight">
        Trending in your gali
      </h2>

      {isLoading ? (
        <div className="mt-5">Loading trending products...</div>
      ) : list.length === 0 ? (
        <div className="mt-5 text-muted-foreground text-sm">No trending products found.</div>
      ) : (
        <div className="mt-3 md:mt-5 flex md:grid md:grid-cols-4 lg:grid-cols-6 gap-3 md:gap-4 overflow-x-auto md:overflow-visible no-scrollbar pb-1 md:pb-0 snap-x snap-mandatory">
          {list.map((p) => {
            const disc = p.mrp > p.price ? Math.round(((p.mrp - p.price) / p.mrp) * 100) : 0;
            const imageUrl =
              p.images?.[0]?.url ||
              "https://images.unsplash.com/photo-1512621776951-a57141f2eefd?w=800&h=600&fit=crop";
            const wishlisted = isWishlisted(p.id);
            const isStoreClosed = p.vendor?.is_open === false || (p.vendor as any)?.store_availability?.isOpen === false;

            return (
              <Link
                key={p.id}
                to="/vendors/$vendorId"
                params={{ vendorId: p.vendor_id }}
                search={{ product: p.id }}
                className={`snap-start shrink-0 md:shrink w-[46%] md:w-auto rounded-2xl bg-card border overflow-hidden shadow-sm hover:border-primary/40 transition-colors ${isStoreClosed ? "opacity-75 grayscale-[25%]" : ""}`}
              >
                <div className="relative aspect-square bg-muted">
                  <img
                    src={imageUrl}
                    alt={p.name}
                    className="h-full w-full object-cover"
                    loading="lazy"
                  />
                  {isStoreClosed ? (
                    <div className="absolute inset-x-0 bottom-0 z-[3] bg-zinc-950/85 px-2 py-1 text-center text-[10px] font-black uppercase tracking-wider text-white backdrop-blur-xs border-t border-white/10">
                      Store Closed
                    </div>
                  ) : disc > 0 ? (
                    <span className="absolute top-2 left-2 rounded-full bg-emerald-700 px-2 py-0.5 text-[10px] font-bold text-white">
                      {disc}% OFF
                    </span>
                  ) : null}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      toggleWishlist(p);
                      if (wishlisted) {
                        toast.info(`Removed ${p.name} from wishlist`);
                      } else {
                        toast.success(`Added ${p.name} to wishlist ❤️`);
                      }
                    }}
                    aria-label={wishlisted ? "Remove from wishlist" : "Add to wishlist"}
                    className="absolute right-2 top-2 grid h-7 w-7 place-items-center rounded-full bg-background/80 backdrop-blur-xs shadow-sm border border-border/50 hover:bg-background transition-colors z-10"
                  >
                    <Heart
                      className={`h-4 w-4 transition-colors ${
                        wishlisted
                          ? "fill-rose-500 text-rose-500"
                          : "text-muted-foreground hover:text-rose-500"
                      }`}
                    />
                  </button>
                </div>
                <div className="p-3">
                  <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary">
                    <Star className="h-3 w-3 fill-primary text-primary" /> {p.rating || "0.0"}
                    <span className="text-muted-foreground font-normal">
                      ({p.review_count || 0})
                    </span>
                  </div>
                  <h3 className="mt-0.5 font-semibold text-[14px] truncate">{p.name}</h3>
                  <p className="text-[11.5px] text-muted-foreground">{p.unit}</p>
                  <div className="mt-2 flex items-center justify-between">
                    <div>
                      <span className="font-bold text-[15px]">₹{formatAmount(p.price)}</span>
                      {p.mrp > p.price && (
                        <span className="ml-1 text-[11px] text-muted-foreground line-through">
                          ₹{formatAmount(p.mrp)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}

function Offers() {
  const { data: res, isLoading } = useQuery({
    queryKey: ["offers"],
    queryFn: () => api.get<any[]>("/offers"),
  });
  const offersList = res?.data || [];

  if (isLoading) {
    return <div className="px-4 mt-5 text-muted-foreground text-sm">Loading offers...</div>;
  }

  if (offersList.length === 0) {
    return null; // Don't show the section if no active offers
  }

  return (
    <section id="offers-section" className="pt-6 md:pt-10">
      <h2 className="px-4 md:px-0 font-display text-[22px] md:text-3xl font-bold tracking-tight">
        Offers for you
      </h2>
      <div className="mt-3 md:mt-5 flex md:grid md:grid-cols-3 gap-3 md:gap-4 overflow-x-auto md:overflow-visible no-scrollbar px-4 md:px-0 pb-1 md:pb-0 snap-x snap-mandatory">
        {offersList.map((o: any) => {
          const tone =
            o.tone === "green"
              ? "bg-emerald-700 text-white"
              : o.tone === "amber"
                ? "bg-amber-500 text-amber-950"
                : "bg-rose-500 text-white";
          return (
            <Link
              key={o.id}
              to="/vendors"
              search={{ q: o.tag }}
              className={`snap-start shrink-0 md:shrink w-[72%] md:w-auto rounded-2xl md:rounded-3xl p-4 md:p-6 ${tone} shadow-sm`}
            >
              <div className="text-[10px] md:text-[11px] font-bold uppercase tracking-wider opacity-80">
                {o.tag}
              </div>
              <div className="mt-1.5 md:mt-2 font-display text-[19px] md:text-2xl font-bold leading-tight">
                {o.title}
              </div>
              <div className="mt-1 md:mt-2 text-[12.5px] md:text-sm opacity-90">{o.sub}</div>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

function LeafBranch({ className = "", flip = false }: { className?: string; flip?: boolean }) {
  return (
    <svg
      className={`${className} ${flip ? "-scale-x-100" : ""}`}
      viewBox="0 0 44 44"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      {/* Curved Stem */}
      <path
        d="M10 36 C14 26, 22 18, 36 8"
        stroke="#15803d"
        strokeWidth="1.75"
        strokeLinecap="round"
        className="stroke-emerald-600 dark:stroke-emerald-400"
      />
      {/* Leaf Pairs along stem */}
      <path
        d="M15 28 C12 27, 10 23, 13 20 C16 21, 17 25, 15 28 Z"
        fill="#16a34a"
        className="fill-emerald-600 dark:fill-emerald-400"
      />
      <path
        d="M18 31 C20 33, 24 34, 25 31 C24 28, 20 28, 18 31 Z"
        fill="#15803d"
        className="fill-emerald-700 dark:fill-emerald-500"
      />
      <path
        d="M21 21 C18 20, 16 16, 19 13 C22 14, 23 18, 21 21 Z"
        fill="#16a34a"
        className="fill-emerald-600 dark:fill-emerald-400"
      />
      <path
        d="M25 24 C27 26, 31 27, 32 24 C31 21, 27 21, 25 24 Z"
        fill="#15803d"
        className="fill-emerald-700 dark:fill-emerald-500"
      />
      <path
        d="M28 14 C25 13, 24 9, 27 6 C30 7, 31 11, 28 14 Z"
        fill="#16a34a"
        className="fill-emerald-600 dark:fill-emerald-400"
      />
      <path
        d="M32 17 C34 19, 38 20, 39 17 C38 14, 34 14, 32 17 Z"
        fill="#15803d"
        className="fill-emerald-700 dark:fill-emerald-500"
      />
      {/* Terminal Leaf */}
      <path
        d="M36 8 C36 4, 40 3, 41 6 C41 9, 38 10, 36 8 Z"
        fill="#16a34a"
        className="fill-emerald-600 dark:fill-emerald-400"
      />
    </svg>
  );
}

function BrandFooter() {
  return (
    <section className="w-full pt-8 pb-10 md:pt-14 md:pb-20">
      <div className="w-full rounded-[32px] sm:rounded-[36px] md:rounded-[44px] border border-border/80 bg-card p-6 sm:p-8 md:p-12 lg:p-16 text-center shadow-soft space-y-4 md:space-y-6 bg-gradient-to-b from-card via-card to-emerald-50/20 dark:to-emerald-950/10">
        {/* Brand Logo with Sprouting Leaves */}
        <div className="flex flex-col items-center justify-center">
          {/* Leaves SVG */}
          <div className="flex items-center justify-center mb-1 md:mb-2">
            <svg
              className="h-8 w-12 md:h-12 md:w-16 transition-transform hover:scale-105"
              viewBox="0 0 48 32"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              {/* Left Leaf */}
              <path
                d="M23 28 C22 18, 12 10, 4 12 C2 18, 7 28, 23 28 Z"
                fill="#15803d"
                className="fill-emerald-700 dark:fill-emerald-500"
              />
              <path
                d="M8 20 C13 21, 18 24, 23 28"
                stroke="#bbf7d0"
                strokeWidth="1.25"
                strokeLinecap="round"
                opacity="0.7"
              />
              {/* Right Leaf */}
              <path
                d="M25 28 C26 16, 36 8, 44 10 C46 16, 41 27, 25 28 Z"
                fill="#22c55e"
                className="fill-emerald-500 dark:fill-emerald-400"
              />
              <path
                d="M39 18 C34 20, 29 23, 25 28"
                stroke="#bbf7d0"
                strokeWidth="1.25"
                strokeLinecap="round"
                opacity="0.7"
              />
            </svg>
          </div>

          {/* ShoppingDestination Wordmark */}
          <h2 className="font-display text-xl sm:text-3xl md:text-4xl lg:text-5xl font-extrabold tracking-tight text-[#166534] dark:text-emerald-400 leading-none break-words">
            ShoppingDestination
          </h2>
        </div>

        {/* Taglines */}
        <div className="space-y-1 md:space-y-1.5">
          <p className="text-[13.5px] sm:text-base md:text-lg lg:text-xl text-foreground/90 font-medium leading-snug">
            India's first live local vendor network.
          </p>
          <p className="text-[13.5px] sm:text-base md:text-lg lg:text-xl font-bold text-[#15803d] dark:text-emerald-400 leading-snug">
            Har gali banegi live market.
          </p>
        </div>

        {/* Divider with Heart */}
        <div className="flex items-center justify-center gap-3 md:gap-4 w-4/5 sm:w-2/3 md:w-1/2 lg:w-2/5 mx-auto py-1 md:py-2">
          <div className="h-[1px] flex-1 bg-emerald-200 dark:bg-emerald-800/60" />
          <span className="text-emerald-600 dark:text-emerald-400 text-sm md:text-base leading-none">
            💚
          </span>
          <div className="h-[1px] flex-1 bg-emerald-200 dark:bg-emerald-800/60" />
        </div>

        {/* Founded By Section */}
        <div className="flex items-center justify-center gap-2 sm:gap-4 md:gap-6 py-1 md:py-2">
          <LeafBranch
            className="h-9 w-9 sm:h-11 sm:w-11 md:h-14 md:w-14 lg:h-16 lg:w-16 shrink-0"
            flip={true}
          />

          <div className="flex flex-col items-center">
            <span className="font-serif italic text-base sm:text-lg md:text-xl lg:text-2xl text-emerald-900 dark:text-emerald-300 font-medium tracking-wide">
              Founded by
            </span>
            <div className="mt-1 md:mt-2 px-5 sm:px-7 md:px-10 py-2 sm:py-2.5 md:py-3.5 rounded-full bg-[#0d4a25] dark:bg-emerald-950 border border-emerald-500/30 shadow-xs hover:scale-105 transition-transform">
              <span className="text-white font-bold text-sm sm:text-base md:text-lg lg:text-xl tracking-wide font-sans whitespace-nowrap">
                Ketan Prasad Dewangan
              </span>
            </div>
          </div>

          <LeafBranch className="h-9 w-9 sm:h-11 sm:w-11 md:h-14 md:w-14 lg:h-16 lg:w-16 shrink-0" />
        </div>

        {/* Mission Statement with Shield */}
        <div className="flex items-center justify-center gap-2 text-center text-xs sm:text-[13px] md:text-base text-foreground/90 font-medium max-w-sm sm:max-w-md md:max-w-2xl mx-auto leading-relaxed pt-1 md:pt-2">
          <ShieldCheck className="h-4 w-4 md:h-5 md:w-5 text-emerald-700 dark:text-emerald-400 shrink-0" />
          <span>Proudly built with passion for local vendors and our community.</span>
        </div>

        {/* Subtle Dots Divider */}
        <div className="flex items-center justify-center gap-1.5 md:gap-2.5 py-1 md:py-2">
          <span className="h-1 w-1 md:h-1.5 md:w-1.5 rounded-full bg-emerald-200 dark:bg-emerald-800" />
          <span className="h-1 w-1 md:h-1.5 md:w-1.5 rounded-full bg-emerald-300 dark:bg-emerald-700" />
          <span className="h-1 w-1 md:h-1.5 md:w-1.5 rounded-full bg-emerald-400 dark:bg-emerald-600" />
          <span className="h-1.5 w-1.5 md:h-2 md:w-2 rounded-full bg-emerald-600 dark:bg-emerald-400" />
          <span className="h-1 w-1 md:h-1.5 md:w-1.5 rounded-full bg-emerald-400 dark:bg-emerald-600" />
          <span className="h-1 w-1 md:h-1.5 md:w-1.5 rounded-full bg-emerald-300 dark:bg-emerald-700" />
          <span className="h-1 w-1 md:h-1.5 md:w-1.5 rounded-full bg-emerald-200 dark:bg-emerald-800" />
        </div>

        {/* Copyright & Sakti, Chhattisgarh */}
        <p className="text-[11.5px] sm:text-xs md:text-sm text-muted-foreground font-medium leading-relaxed">
          © 2026 ShoppingDestination • Made with 💚 in Sakti, Chhattisgarh.
        </p>
      </div>
    </section>
  );
}

function Recommended({ defaultAddress }: { defaultAddress?: any }) {
  const { user } = useAuth();
  const { addToCart } = useCart();
  const city = defaultAddress?.city;

  const { data: res, isLoading } = useQuery({
    queryKey: ["recommended_products", city],
    queryFn: () => {
      const cityParam = city ? `?city=${encodeURIComponent(city)}` : "";
      return api.get<any[]>(`/users/me/recommended${cityParam}`);
    },
    enabled: !!user,
  });

  const rawList = res?.data || [];
  const list = useMemo(() => {
    return rawList.filter((p) => {
      const d = checkProductDeliverability(p, defaultAddress);
      return d.reason !== "DIFFERENT_CITY" && d.reason !== "OUT_OF_RADIUS";
    });
  }, [rawList, defaultAddress]);

  if (!user || list.length === 0) return null;

  return (
    <section className="pt-6 md:pt-10">
      <h2 className="px-4 md:px-0 font-display text-[22px] md:text-3xl font-bold tracking-tight">
        Recommended For You
      </h2>

      {isLoading ? (
        <div className="px-4 mt-5">Loading...</div>
      ) : (
        <div className="mt-3 md:mt-5 flex md:grid md:grid-cols-4 lg:grid-cols-6 gap-3 md:gap-4 overflow-x-auto md:overflow-visible no-scrollbar px-4 md:px-0 pb-1 md:pb-0 snap-x snap-mandatory">
          {list.map((p) => {
            const disc = p.mrp > p.price ? Math.round(((p.mrp - p.price) / p.mrp) * 100) : 0;
            const imageUrl =
              p.image ||
              p.images?.[0]?.url ||
              "https://images.unsplash.com/photo-1512621776951-a57141f2eefd?w=800&h=600&fit=crop";

            return (
              <Link
                key={p.id}
                to="/vendors/$vendorId"
                params={{ vendorId: p.vendor_id }}
                search={{ product: p.id }}
                className="snap-start shrink-0 md:shrink w-[46%] md:w-auto rounded-2xl bg-card border overflow-hidden shadow-sm hover:border-primary/40 transition-colors"
              >
                <div className="relative aspect-square bg-muted">
                  <img
                    src={imageUrl}
                    alt={p.name}
                    className="h-full w-full object-cover"
                    loading="lazy"
                  />
                  {disc > 0 && (
                    <span className="absolute top-2 left-2 rounded-full bg-emerald-700 px-2 py-0.5 text-[10px] font-bold text-white">
                      {disc}% OFF
                    </span>
                  )}
                </div>
                <div className="p-3">
                  <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary">
                    <Star className="h-3 w-3 fill-primary text-primary" /> {p.rating || "0.0"}
                  </div>
                  <h3 className="mt-0.5 font-semibold text-[14px] truncate">{p.name}</h3>
                  <p className="text-[11.5px] text-muted-foreground">{p.unit}</p>
                  <div className="mt-2 flex items-center justify-between">
                    <div>
                      <span className="font-bold text-[15px]">₹{formatAmount(p.price)}</span>
                      {p.mrp > p.price && (
                        <span className="ml-1 text-[11px] text-muted-foreground line-through">
                          ₹{formatAmount(p.mrp)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}
