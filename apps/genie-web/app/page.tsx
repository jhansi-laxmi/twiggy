"use client";

import { Suspense, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Clock, MapPin, Plus, Search, Sparkles } from "lucide-react";
import { fetchRestaurantMenu, fetchRestaurants } from "@/lib/commerceApi";
import { formatDistanceKm } from "@/lib/deliveryEta";
import {
  CITIES,
  CUISINES,
  FALLBACK_DISH_IMAGE,
  HERO_IMAGE,
  estimateDeliveryMinutes,
  getCuisineImage,
  getDishImage,
} from "@/lib/media";
import type { Dish, Restaurant } from "@/lib/types";
import { useTwiggy } from "@/components/TwiggyContext";
import { DietIndicator, PriceBand, RatingBadge } from "@/components/EditorialBadges";

const GENIE_PROMPTS = [
  "Order something spicy under ₹300, no peanuts, I am vegetarian",
  "Show me a light Jain lunch",
  "Something nice",
  "Preview order",
];

function HomeContent() {
  const router = useRouter();
  const { city, setCity, addToCart, customerCoords } = useTwiggy();

  const [searchQuery, setSearchQuery] = useState("");
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [popularDishes, setPopularDishes] = useState<Dish[]>([]);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function loadHome() {
      setLoading(true);
      setApiError(null);
      try {
        const coordParams = customerCoords
          ? { lat: customerCoords.lat, lng: customerCoords.lng }
          : undefined;
        const res = await fetchRestaurants({ city, ...coordParams });
        if (!active) return;
        const sorted = (res.restaurants || [])
          .slice()
          .sort(
            (a, b) =>
              Number(b.is_open) - Number(a.is_open) || (b.rating ?? 0) - (a.rating ?? 0)
          );
        setRestaurants(sorted.slice(0, 6));

        const sample = sorted.filter((r) => r.is_open).slice(0, 3);
        const menuResults = await Promise.allSettled(
          sample.map((r) => fetchRestaurantMenu(r.id, coordParams))
        );
        if (!active) return;
        const dishes: Dish[] = [];
        menuResults.forEach((result, idx) => {
          if (result.status === "fulfilled") {
            const rest = sample[idx];
            const top = (result.value.dishes || [])
              .slice()
              .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))
              .slice(0, 3);
            for (const d of top) {
              dishes.push({ ...d, restaurantName: rest.name, cuisine: rest.cuisine });
            }
          }
        });
        setPopularDishes(dishes.slice(0, 8));
      } catch (err) {
        if (!active) return;
        setApiError(
          err instanceof Error
            ? err.message
            : "Twiggy Commerce API is temporarily unavailable or waking up. Please try again in a few seconds."
        );
        setRestaurants([]);
        setPopularDishes([]);
      } finally {
        if (active) setLoading(false);
      }
    }
    const timer = setTimeout(() => {
      void loadHome();
    }, 0);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [city, customerCoords]);

  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    const qs = new URLSearchParams();
    qs.set("city", city);
    if (searchQuery.trim()) qs.set("q", searchQuery.trim());
    router.push(`/restaurants?${qs.toString()}`);
  };

  const lead = restaurants[0];
  const side = restaurants.slice(1, 3);
  const grid = restaurants.slice(3, 6);

  return (
    <div className="animate-fade-in">
      {/* 1. Editorial Hero */}
      <section className="relative overflow-hidden border-b border-[#E7E2D8] bg-[#1C1917]">
        <img
          src={HERO_IMAGE}
          alt="Curated Indian feast spread on a warm ivory linen table"
          className="h-[520px] w-full object-cover object-center opacity-75 sm:h-[580px]"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#1C1917]/85 via-[#1C1917]/35 to-[#1C1917]/20" />

        <div className="absolute inset-0 mx-auto flex max-w-7xl flex-col justify-end px-4 pb-12 sm:px-6 sm:pb-16 lg:px-8">
          <p className="text-xs font-medium uppercase tracking-[0.22em] text-[#F3ECE2]/90">
            Curated dining in {city}
          </p>
          <h1 className="font-editorial mt-3 max-w-2xl text-4xl font-medium leading-[1.06] text-white sm:text-6xl">
            Good food finds you.
          </h1>
          <p className="mt-4 max-w-lg text-sm leading-relaxed text-[#E7E2D8] sm:text-base">
            Thoughtful restaurants, authentic kitchens, and Genie AI — shaped around your tastes,
            diet, and delivery time.
          </p>

          <form
            onSubmit={handleSearch}
            className="mt-7 flex w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-white/20 bg-[#FAF9F6] shadow-lg sm:flex-row sm:items-center"
          >
            <label className="flex items-center gap-2 border-b border-[#E7E2D8] px-4 py-3 text-sm text-[#1C1917] sm:border-b-0 sm:border-r">
              <MapPin className="h-4 w-4 shrink-0 text-[#C84B1F]" strokeWidth={1.75} />
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                aria-label="Delivery city"
                className="cursor-pointer bg-transparent font-medium focus:outline-none"
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>

            <div className="flex flex-1 items-center gap-2 px-4 py-3">
              <Search className="h-4 w-4 shrink-0 text-[#78716C]" strokeWidth={1.75} />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search restaurants or cuisines..."
                className="w-full bg-transparent text-sm text-[#1C1917] placeholder:text-[#78716C] focus:outline-none"
              />
            </div>

            <button
              type="submit"
              className="m-1.5 inline-flex items-center justify-center gap-2 rounded-lg bg-[#C84B1F] px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-[#A93C16]"
            >
              Explore
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>
        </div>
      </section>

      {/* 2. Horizontal Cuisine Categories */}
      <section className="mx-auto max-w-7xl px-4 pt-14 sm:px-6 lg:px-8">
        <div className="flex items-baseline justify-between border-b border-[#E7E2D8] pb-4">
          <h2 className="font-editorial text-2xl font-medium text-[#1C1917] sm:text-3xl">
            Browse by cuisine
          </h2>
          <Link
            href="/restaurants"
            className="text-xs font-semibold uppercase tracking-wider text-[#C84B1F] transition hover:text-[#1C1917]"
          >
            View all
          </Link>
        </div>

        <div className="no-scrollbar mt-6 flex gap-5 overflow-x-auto pb-2">
          {CUISINES.map((cuisine) => (
            <Link
              key={cuisine}
              href={`/restaurants?city=${encodeURIComponent(city)}&cuisine=${encodeURIComponent(cuisine)}`}
              className="group w-36 shrink-0 text-left sm:w-40"
            >
              <div className="aspect-[4/3] overflow-hidden rounded-lg border border-[#E7E2D8] bg-[#F3F0EA]">
                <img
                  src={getCuisineImage(cuisine)}
                  alt={cuisine}
                  className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
                />
              </div>
              <p className="mt-2.5 text-sm font-medium text-[#1C1917] transition group-hover:text-[#C84B1F]">
                {cuisine}
              </p>
            </Link>
          ))}
        </div>
      </section>

      {/* 3. Featured Restaurants */}
      <section className="mx-auto max-w-7xl px-4 pt-16 sm:px-6 lg:px-8">
        <div className="flex items-baseline justify-between border-b border-[#E7E2D8] pb-4">
          <div>
            <p className="text-xs font-medium uppercase tracking-[0.18em] text-[#78716C]">
              Selected in {city}
            </p>
            <h2 className="font-editorial mt-1 text-2xl font-medium text-[#1C1917] sm:text-3xl">
              Featured restaurants
            </h2>
          </div>
          <Link
            href={`/restaurants?city=${encodeURIComponent(city)}`}
            className="text-xs font-semibold uppercase tracking-wider text-[#C84B1F] transition hover:text-[#1C1917]"
          >
            See all in {city}
          </Link>
        </div>

        {apiError && (
          <div className="mt-6 rounded-lg border border-[#9F1239]/25 bg-[#FEF2F2] p-4 text-sm text-[#9F1239]">
            {apiError} Start <code className="font-mono">apps/commerce-api</code> on port{" "}
            <code className="font-mono">5000</code> to load live restaurants and menus.
          </div>
        )}

        {loading ? (
          <div className="mt-8 grid gap-6 md:grid-cols-3">
            {[1, 2, 3].map((k) => (
              <div key={k} className="h-72 animate-pulse rounded-lg bg-[#F3F0EA]" />
            ))}
          </div>
        ) : restaurants.length === 0 && !apiError ? (
          <p className="mt-8 text-sm text-[#78716C]">
            No restaurants returned for {city}. Try selecting another city.
          </p>
        ) : (
          lead && (
            <div className="mt-8 space-y-10">
              <div className="grid gap-8 lg:grid-cols-[1.45fr_1fr]">
                <Link
                  href={`/restaurants/${lead.id}`}
                  className="group overflow-hidden rounded-lg border border-[#E7E2D8] bg-white shadow-sm transition hover:border-[#CFC8BA]"
                >
                  <div className="aspect-[16/10] overflow-hidden bg-[#F3F0EA]">
                    <img
                      src={getCuisineImage(lead.cuisine)}
                      alt={lead.name}
                      className="h-full w-full object-cover transition duration-700 group-hover:scale-[1.03]"
                    />
                  </div>
                  <div className="p-6">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium uppercase tracking-wider text-[#C84B1F]">
                        {lead.cuisine} · {lead.city}
                      </span>
                      <div className="flex items-center gap-3">
                        <RatingBadge rating={lead.rating} />
                        <PriceBand band={lead.price_band} />
                      </div>
                    </div>
                    <h3 className="font-editorial mt-2 text-2xl font-medium text-[#1C1917] transition group-hover:text-[#C84B1F]">
                      {lead.name}
                    </h3>
                    <div className="mt-3 flex items-center gap-4 text-xs text-[#78716C]">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5" />
                        {estimateDeliveryMinutes(
                          lead.prep_minutes,
                          lead.distance_km,
                          lead.estimated_eta_minutes,
                          lead.delivery_available
                        )}
                        {formatDistanceKm(lead.distance_km)
                          ? ` · ${formatDistanceKm(lead.distance_km)}`
                          : ""}
                      </span>
                      {lead.open_hours && <span>{lead.open_hours}</span>}
                      <span
                        className={`font-medium ${
                          lead.is_open ? "text-[#2E6A4E]" : "text-[#9F1239]"
                        }`}
                      >
                        {lead.is_open ? "Open now" : "Closed"}
                      </span>
                    </div>
                  </div>
                </Link>

                <div className="flex flex-col gap-6">
                  {side.map((r) => (
                    <Link
                      key={r.id}
                      href={`/restaurants/${r.id}`}
                      className="group flex flex-1 flex-col overflow-hidden rounded-lg border border-[#E7E2D8] bg-white shadow-sm transition hover:border-[#CFC8BA] sm:flex-row lg:flex-col"
                    >
                      <div className="aspect-[16/9] overflow-hidden bg-[#F3F0EA] sm:w-44 lg:w-full">
                        <img
                          src={getCuisineImage(r.cuisine)}
                          alt={r.name}
                          className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
                        />
                      </div>
                      <div className="flex flex-1 flex-col justify-between p-4">
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium uppercase tracking-wider text-[#78716C]">
                              {r.cuisine}
                            </span>
                            <RatingBadge rating={r.rating} />
                          </div>
                          <h3 className="font-editorial mt-1 text-lg font-medium text-[#1C1917] transition group-hover:text-[#C84B1F]">
                            {r.name}
                          </h3>
                        </div>
                        <div className="mt-2 flex items-center justify-between text-xs text-[#78716C]">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3" /> {estimateDeliveryMinutes()}
                          </span>
                          <PriceBand band={r.price_band} />
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              </div>

              {grid.length > 0 && (
                <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                  {grid.map((r) => (
                    <Link
                      key={r.id}
                      href={`/restaurants/${r.id}`}
                      className="group overflow-hidden rounded-lg border border-[#E7E2D8] bg-white shadow-sm transition hover:border-[#CFC8BA]"
                    >
                      <div className="aspect-[4/3] overflow-hidden bg-[#F3F0EA]">
                        <img
                          src={getCuisineImage(r.cuisine)}
                          alt={r.name}
                          className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
                        />
                      </div>
                      <div className="p-4">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="font-editorial truncate text-lg font-medium text-[#1C1917] transition group-hover:text-[#C84B1F]">
                            {r.name}
                          </h3>
                          <RatingBadge rating={r.rating} />
                        </div>
                        <p className="mt-0.5 text-xs text-[#78716C]">{r.cuisine}</p>
                        <div className="mt-3 flex items-center justify-between border-t border-[#F0ECE4] pt-2.5 text-xs text-[#78716C]">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3.5 w-3.5" /> {estimateDeliveryMinutes()}
                          </span>
                          <PriceBand band={r.price_band} />
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </div>
          )
        )}
      </section>

      {/* 4. Popular Dishes */}
      {popularDishes.length > 0 && (
        <section className="mx-auto max-w-7xl px-4 pt-16 sm:px-6 lg:px-8">
          <div className="flex items-baseline justify-between border-b border-[#E7E2D8] pb-4">
            <div>
              <p className="text-xs font-medium uppercase tracking-[0.18em] text-[#78716C]">
                From open kitchens
              </p>
              <h2 className="font-editorial mt-1 text-2xl font-medium text-[#1C1917] sm:text-3xl">
                Popular dishes
              </h2>
            </div>
            <Link
              href="/genie"
              className="text-xs font-semibold uppercase tracking-wider text-[#C84B1F] transition hover:text-[#1C1917]"
            >
              Ask Genie
            </Link>
          </div>

          <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {popularDishes.map((dish) => (
              <article
                key={dish.id}
                className="group flex flex-col overflow-hidden rounded-lg border border-[#E7E2D8] bg-white shadow-sm"
              >
                <div className="aspect-[4/3] overflow-hidden bg-[#F3F0EA]">
                  <img
                    src={getDishImage(dish.name, dish.cuisine)}
                    alt={dish.name}
                    onError={(e) => {
                      e.currentTarget.onerror = null;
                      e.currentTarget.src = FALLBACK_DISH_IMAGE;
                    }}
                    className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
                  />
                </div>
                <div className="flex flex-1 flex-col justify-between p-4">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <DietIndicator type={dish.veg_type} showLabel />
                      <RatingBadge rating={dish.rating} />
                    </div>
                    <h3 className="mt-2 text-sm font-semibold text-[#1C1917]">{dish.name}</h3>
                    <p className="mt-0.5 truncate text-xs text-[#78716C]">{dish.restaurantName}</p>
                  </div>
                  <div className="mt-4 flex items-center justify-between border-t border-[#F0ECE4] pt-3">
                    <div>
                      <p className="text-sm font-semibold text-[#1C1917]">₹{dish.price}</p>
                      <p className="text-[11px] text-[#78716C]">
                        {estimateDeliveryMinutes(
                          dish.prep_minutes,
                          dish.distance_km,
                          dish.estimated_eta_minutes,
                          dish.delivery_available
                        )}
                        {formatDistanceKm(dish.distance_km)
                          ? ` · ${formatDistanceKm(dish.distance_km)}`
                          : ""}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void addToCart(dish.id, 1, true)}
                      className="inline-flex items-center gap-1 rounded-full border border-[#1C1917] px-3 py-1.5 text-xs font-semibold text-[#1C1917] transition hover:bg-[#1C1917] hover:text-white"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {/* 5. Distinctive Genie AI Section */}
      <section className="mx-auto max-w-7xl px-4 pt-20 sm:px-6 lg:px-8">
        <div className="grid overflow-hidden rounded-xl border border-[#2E2925] bg-[#1C1917] text-[#FAF9F6] lg:grid-cols-[1.1fr_1fr]">
          <div className="flex flex-col justify-center p-8 sm:p-12 lg:p-14">
            <p className="inline-flex items-center gap-2 text-xs font-medium uppercase tracking-[0.2em] text-[#E07A52]">
              <Sparkles className="h-3.5 w-3.5" />
              Meet Genie
            </p>
            <h2 className="font-editorial mt-4 text-3xl font-medium leading-[1.12] sm:text-4xl">
              Order the way you actually talk.
            </h2>
            <p className="mt-4 max-w-md text-sm leading-relaxed text-[#C7C0B6]">
              Connected directly to Twiggy&apos;s MCP tools. Tell Genie your cuisine, budget, spice
              level, or allergens — it searches menus, shows tool activity, and waits for your
              confirmation before placing any order.
            </p>
            <div className="mt-8">
              <Link
                href="/genie"
                className="inline-flex items-center gap-2 rounded-full bg-[#C84B1F] px-6 py-3 text-sm font-semibold text-white transition hover:bg-[#A93C16]"
              >
                Open Genie AI
                <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>

          <div className="flex flex-col justify-center gap-3 border-t border-white/10 bg-[#24201D] p-8 sm:p-10 lg:border-l lg:border-t-0">
            <p className="mb-1 text-[11px] font-medium uppercase tracking-[0.18em] text-[#A8A095]">
              Try asking
            </p>
            {GENIE_PROMPTS.map((prompt) => (
              <Link
                key={prompt}
                href={`/genie?prompt=${encodeURIComponent(prompt)}`}
                className="group flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-white/[0.03] px-4 py-3.5 text-left text-sm text-[#EDE8DF] transition hover:border-[#C84B1F]/70 hover:bg-white/[0.06]"
              >
                <span>“{prompt}”</span>
                <ArrowRight className="h-4 w-4 shrink-0 text-[#A8A095] transition group-hover:translate-x-0.5 group-hover:text-[#E07A52]" />
              </Link>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense fallback={<div className="p-16 text-center text-sm text-[#78716C]">Loading…</div>}>
      <HomeContent />
    </Suspense>
  );
}
