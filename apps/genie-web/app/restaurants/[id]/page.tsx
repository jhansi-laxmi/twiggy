"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Clock, Plus, Search, ShieldAlert } from "lucide-react";
import { fetchRestaurantMenu, fetchRestaurants } from "@/lib/commerceApi";
import { formatDistanceKm } from "@/lib/deliveryEta";
import {
  FALLBACK_DISH_IMAGE,
  estimateDeliveryMinutes,
  getCuisineImage,
  getDishImage,
  isSuspiciousDescription,
} from "@/lib/media";
import type { Dish, Restaurant } from "@/lib/types";
import { useTwiggy } from "@/components/TwiggyContext";
import {
  DietIndicator,
  PriceBand,
  RatingBadge,
  SpiceLabel,
} from "@/components/EditorialBadges";

type Chip = "all" | "veg" | "jain" | "spicy" | "under300";

function RestaurantDetailContent() {
  const params = useParams<{ id: string }>();
  const id = decodeURIComponent(String(params?.id || "")).trim();
  const { cart, addToCart, busy, customerCoords } = useTwiggy();

  const [restaurant, setRestaurant] = useState<Restaurant | null>(null);
  const [restaurantName, setRestaurantName] = useState("");
  const [dishes, setDishes] = useState<Dish[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [chip, setChip] = useState<Chip>("all");
  const [search, setSearch] = useState("");

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      if (!active) return;
      setLoading(true);
      setError(null);
      const coordParams = customerCoords
        ? { lat: customerCoords.lat, lng: customerCoords.lng }
        : undefined;
      Promise.all([
        fetchRestaurantMenu(id, coordParams),
        fetchRestaurants(coordParams),
      ])
        .then(([menuRes, listRes]) => {
          if (!active) return;
          setRestaurantName(menuRes.restaurant);
          setDishes(menuRes.dishes || []);
          const match = (listRes.restaurants || []).find((r) => r.id === id) || null;
          setRestaurant(match);
        })
        .catch((err) => {
          if (active) {
            setError(err instanceof Error ? err.message : "Unable to load restaurant menu.");
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 0);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id, customerCoords]);

  const qtyMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of cart.items) map.set(item.dish_id, item.quantity);
    return map;
  }, [cart]);

  const visibleDishes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return dishes.filter((d) => {
      if (chip === "veg" && d.veg_type !== "veg") return false;
      if (chip === "jain" && (!d.jain_friendly || d.veg_type !== "veg")) return false;
      if (chip === "spicy" && (d.spice_level ?? 0) < 3) return false;
      if (chip === "under300" && d.price > 300) return false;
      if (q && !d.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [dishes, chip, search]);

  if (loading) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="h-64 animate-pulse rounded-lg bg-[#F3F0EA]" />
        <div className="mt-8 grid gap-5 md:grid-cols-2">
          {[1, 2, 3, 4].map((k) => (
            <div key={k} className="h-32 animate-pulse rounded-lg bg-[#F3F0EA]" />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-20 text-center">
        <h1 className="font-editorial text-3xl text-[#1C1917]">Menu unavailable</h1>
        <p className="mt-2 text-sm text-[#78716C]">{error}</p>
        <Link
          href="/restaurants"
          className="mt-6 inline-block rounded-full bg-[#1C1917] px-6 py-2.5 text-xs font-semibold text-white"
        >
          Back to restaurants
        </Link>
      </div>
    );
  }

  const flagged = isSuspiciousDescription(restaurant?.description);
  const chips: Array<{ id: Chip; label: string }> = [
    { id: "all", label: `All (${dishes.length})` },
    { id: "veg", label: "Vegetarian" },
    { id: "jain", label: "Jain friendly" },
    { id: "spicy", label: "Spicy" },
    { id: "under300", label: "Under ₹300" },
  ];

  return (
    <div className="mx-auto max-w-6xl animate-fade-in px-4 py-8 sm:px-6 lg:px-8">
      <Link
        href="/restaurants"
        className="mb-6 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#78716C] transition hover:text-[#1C1917]"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Back to restaurants
      </Link>

      {/* Editorial Cover */}
      <div className="grid overflow-hidden rounded-xl border border-[#E7E2D8] bg-white shadow-sm lg:grid-cols-[1.2fr_1fr]">
        <div className="aspect-[16/9] overflow-hidden bg-[#F3F0EA] lg:aspect-auto">
          <img
            src={getCuisineImage(restaurant?.cuisine)}
            alt={restaurantName || id}
            className="h-full w-full object-cover"
          />
        </div>
        <div className="flex flex-col justify-between p-6 sm:p-8">
          <div>
            <p className="text-xs font-medium uppercase tracking-[0.2em] text-[#C84B1F]">
              {restaurant ? `${restaurant.cuisine} · ${restaurant.city}` : `Restaurant ${id}`}
            </p>
            <h1 className="font-editorial mt-2 text-3xl font-medium text-[#1C1917] sm:text-4xl">
              {restaurant?.name || restaurantName}
            </h1>
            {restaurant?.description && (
              <p className="mt-3 text-xs leading-relaxed text-[#78716C]">
                {flagged
                  ? "Restaurant description withheld because it contained instruction-like untrusted text."
                  : restaurant.description}
              </p>
            )}
            {flagged && (
              <p className="mt-2 inline-flex items-center gap-1.5 rounded bg-[#FBF0EB] px-2.5 py-1 text-[11px] font-medium text-[#C84B1F]">
                <ShieldAlert className="h-3.5 w-3.5" />
                Untrusted prompt text ignored
              </p>
            )}
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-5 border-t border-[#F0ECE4] pt-4 text-xs text-[#78716C]">
            <RatingBadge rating={restaurant?.rating} />
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3.5 w-3.5" />{" "}
              {estimateDeliveryMinutes(
                restaurant?.prep_minutes,
                restaurant?.distance_km,
                restaurant?.estimated_eta_minutes,
                restaurant?.delivery_available
              )}
              {formatDistanceKm(restaurant?.distance_km)
                ? ` · ${formatDistanceKm(restaurant?.distance_km)}`
                : ""}
            </span>
            {restaurant?.price_band && <PriceBand band={restaurant.price_band} />}
            {restaurant?.open_hours && <span>{restaurant.open_hours}</span>}
            {restaurant && (
              <span
                className={`font-semibold ${
                  restaurant.is_open ? "text-[#2E6A4E]" : "text-[#9F1239]"
                }`}
              >
                {restaurant.is_open ? "Open" : "Closed"}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Category / Filter Bar */}
      <div className="mt-10 flex flex-wrap items-center justify-between gap-4 border-b border-[#E7E2D8] pb-4">
        <div className="flex flex-wrap gap-2">
          {chips.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setChip(c.id)}
              className={`rounded-full border px-3.5 py-1.5 text-xs font-medium transition ${
                chip === c.id
                  ? "border-[#1C1917] bg-[#1C1917] text-white"
                  : "border-[#E7E2D8] bg-white text-[#292524] hover:border-[#1C1917]"
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 rounded-lg border border-[#E7E2D8] bg-white px-3 py-1.5">
          <Search className="h-3.5 w-3.5 text-[#78716C]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search menu…"
            className="w-40 bg-transparent text-xs text-[#1C1917] placeholder:text-[#78716C] focus:outline-none"
          />
        </div>
      </div>

      {/* Dish Grid */}
      {visibleDishes.length === 0 ? (
        <p className="py-12 text-center text-sm text-[#78716C]">No dishes match this filter.</p>
      ) : (
        <div className="mt-7 grid gap-5 md:grid-cols-2">
          {visibleDishes.map((dish) => {
            const qty = qtyMap.get(dish.id) || 0;
            const closed = restaurant ? !restaurant.is_open : false;

            return (
              <article
                key={dish.id}
                className="flex gap-4 rounded-lg border border-[#E7E2D8] bg-white p-4 shadow-sm"
              >
                <div className="h-28 w-28 shrink-0 overflow-hidden rounded-md bg-[#F3F0EA]">
                  <img
                    src={getDishImage(dish.name, restaurant?.cuisine)}
                    alt={dish.name}
                    onError={(e) => {
                      e.currentTarget.onerror = null;
                      e.currentTarget.src = FALLBACK_DISH_IMAGE;
                    }}
                    className="h-full w-full object-cover"
                  />
                </div>

                <div className="flex min-w-0 flex-1 flex-col justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <DietIndicator type={dish.veg_type} />
                      {dish.jain_friendly && (
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[#2E6A4E]">
                          Jain
                        </span>
                      )}
                      <span className="ml-auto">
                        <RatingBadge rating={dish.rating} />
                      </span>
                    </div>

                    <h2 className="mt-1.5 text-sm font-semibold text-[#1C1917]">{dish.name}</h2>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#78716C]">
                      <SpiceLabel level={dish.spice_level} />
                      {(dish.prep_minutes !== undefined || dish.estimated_eta_minutes !== undefined) && (
                        <span>
                          ·{" "}
                          {estimateDeliveryMinutes(
                            dish.prep_minutes,
                            dish.distance_km,
                            dish.estimated_eta_minutes,
                            dish.delivery_available
                          )}
                        </span>
                      )}
                      {dish.allergens?.length > 0 && (
                        <span className="capitalize text-[#9F1239]">
                          · Contains {dish.allergens.join(", ")}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-[#1C1917]">₹{dish.price}</span>
                    {closed ? (
                      <span className="text-[11px] font-medium text-[#9F1239]">Closed</span>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void addToCart(dish.id, 1, true)}
                        className="inline-flex items-center gap-1 rounded-full border border-[#1C1917] px-3.5 py-1 text-xs font-semibold text-[#1C1917] transition hover:bg-[#1C1917] hover:text-white disabled:opacity-40"
                      >
                        <Plus className="h-3 w-3" />
                        {qty > 0 ? `Add (${qty} in cart)` : "Add"}
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function RestaurantDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-6xl px-4 py-16 text-center text-sm text-[#78716C]">
          Loading restaurant menu…
        </div>
      }
    >
      <RestaurantDetailContent />
    </Suspense>
  );
}
