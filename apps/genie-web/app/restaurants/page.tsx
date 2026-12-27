"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Clock, Search, SlidersHorizontal, X } from "lucide-react";
import { fetchRestaurants } from "@/lib/commerceApi";
import { formatDistanceKm } from "@/lib/deliveryEta";
import { CITIES, CUISINES, estimateDeliveryMinutes, getCuisineImage } from "@/lib/media";
import type { Restaurant } from "@/lib/types";
import { useTwiggy } from "@/components/TwiggyContext";
import { PriceBand, RatingBadge } from "@/components/EditorialBadges";

function RestaurantsContent() {
  const searchParams = useSearchParams();
  const { city: ctxCity, setCity: setCtxCity, customerCoords } = useTwiggy();

  const [city, setCity] = useState(searchParams.get("city") || ctxCity || "Bengaluru");
  const [cuisine, setCuisine] = useState(searchParams.get("cuisine") || "");
  const [query, setQuery] = useState(searchParams.get("q") || "");
  const [openOnly, setOpenOnly] = useState(false);
  const [minRating, setMinRating] = useState("");
  const [maxDistance, setMaxDistance] = useState("");
  const [maxEta, setMaxEta] = useState("");
  const [sortBy, setSortBy] = useState<"rating" | "distance" | "name" | "price_band">("rating");

  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const pCity = searchParams.get("city");
    const pCuisine = searchParams.get("cuisine");
    const pQuery = searchParams.get("q");
    const timer = setTimeout(() => {
      if (pCity) setCity(pCity);
      if (pCuisine !== null) setCuisine(pCuisine);
      if (pQuery !== null) setQuery(pQuery);
    }, 0);
    return () => clearTimeout(timer);
  }, [searchParams]);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      if (!active) return;
      setLoading(true);
      setError(null);
      fetchRestaurants({
        city: city === "All" ? undefined : city,
        cuisine: cuisine || undefined,
        ...(customerCoords
          ? {
              lat: customerCoords.lat,
              lng: customerCoords.lng,
              ...(maxDistance ? { max_distance_km: Number(maxDistance) } : {}),
              ...(maxEta ? { max_eta_minutes: Number(maxEta) } : {}),
            }
          : {}),
      })
        .then((res) => {
          if (active) setRestaurants(res.restaurants || []);
        })
        .catch((err) => {
          if (active) {
            setError(
              err instanceof Error
                ? err.message
                : "Twiggy Commerce API is temporarily unavailable or waking up. Please try again in a few seconds."
            );
            setRestaurants([]);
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
  }, [city, cuisine, customerCoords, maxDistance, maxEta]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const minR = minRating ? Number(minRating) : 0;
    const list = restaurants.filter((r) => {
      if (openOnly && !r.is_open) return false;
      if (minR && (r.rating ?? 0) < minR) return false;
      if (
        q &&
        !`${r.name} ${r.cuisine} ${r.city}`.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === "distance") {
        return (a.distance_km ?? Number.POSITIVE_INFINITY) - (b.distance_km ?? Number.POSITIVE_INFINITY);
      }
      if (sortBy === "name") return a.name.localeCompare(b.name);
      if (sortBy === "price_band") return (a.price_band ?? 2) - (b.price_band ?? 2);
      return (b.rating ?? 0) - (a.rating ?? 0);
    });
    return list;
  }, [restaurants, query, openOnly, minRating, sortBy]);

  const hasFilters = Boolean(
    query || cuisine || openOnly || minRating || maxDistance || maxEta || city !== ctxCity
  );

  const clearFilters = () => {
    setQuery("");
    setCuisine("");
    setOpenOnly(false);
    setMinRating("");
    setMaxDistance("");
    setMaxEta("");
    setSortBy("rating");
  };

  return (
    <div className="mx-auto max-w-7xl animate-fade-in px-4 py-10 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E7E2D8] pb-6">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.2em] text-[#78716C]">
            Directory
          </p>
          <h1 className="font-editorial mt-1 text-3xl font-medium text-[#1C1917] sm:text-4xl">
            Restaurants{city !== "All" ? ` in ${city}` : ""}
          </h1>
        </div>
        <p className="text-sm text-[#78716C]">
          {loading ? "Loading…" : `${filtered.length} restaurant${filtered.length === 1 ? "" : "s"}`}
        </p>
      </div>

      {/* Filters */}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-lg border border-[#E7E2D8] bg-white px-3.5 py-2">
          <Search className="h-4 w-4 text-[#78716C]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search restaurants or cuisines…"
            className="w-full bg-transparent text-sm text-[#1C1917] placeholder:text-[#78716C] focus:outline-none"
          />
        </div>

        <select
          value={city}
          onChange={(e) => {
            setCity(e.target.value);
            if (e.target.value !== "All") setCtxCity(e.target.value);
          }}
          aria-label="Filter by city"
          className="rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
        >
          <option value="All">All cities</option>
          {CITIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>

        <select
          value={cuisine}
          onChange={(e) => setCuisine(e.target.value)}
          aria-label="Filter by cuisine"
          className="rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
        >
          <option value="">All cuisines</option>
          {CUISINES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>

        <select
          value={minRating}
          onChange={(e) => setMinRating(e.target.value)}
          aria-label="Minimum rating"
          className="rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
        >
          <option value="">Any rating</option>
          <option value="4.5">4.5+ Rating</option>
          <option value="4.0">4.0+ Rating</option>
          <option value="3.5">3.5+ Rating</option>
        </select>

        <select
          value={maxDistance}
          onChange={(e) => setMaxDistance(e.target.value)}
          disabled={!customerCoords}
          title={
            customerCoords
              ? "Filter restaurants by distance"
              : "Set delivery coordinates in Cart or Genie to filter by distance"
          }
          aria-label="Maximum distance"
          className="rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#1C1917] focus:outline-none disabled:opacity-50"
        >
          <option value="">{customerCoords ? "Any distance" : "Distance (set location)"}</option>
          <option value="5">Within 5 km</option>
          <option value="10">Within 10 km</option>
          <option value="15">Within 15 km</option>
        </select>

        <select
          value={maxEta}
          onChange={(e) => setMaxEta(e.target.value)}
          disabled={!customerCoords}
          title={
            customerCoords
              ? "Filter restaurants by delivery ETA"
              : "Set delivery coordinates in Cart or Genie to filter by ETA"
          }
          aria-label="Maximum delivery ETA"
          className="rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#1C1917] focus:outline-none disabled:opacity-50"
        >
          <option value="">{customerCoords ? "Any ETA" : "ETA (set location)"}</option>
          <option value="15">Within 15 min</option>
          <option value="30">Within 30 min</option>
          <option value="45">Within 45 min</option>
        </select>

        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
          aria-label="Sort restaurants"
          className="rounded-lg border border-[#E7E2D8] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
        >
          <option value="rating">Sort: Highest rated</option>
          {customerCoords && <option value="distance">Sort: Nearest</option>}
          <option value="price_band">Sort: Price band</option>
          <option value="name">Sort: Name</option>
        </select>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="mr-1 inline-flex items-center gap-1 text-xs text-[#78716C]">
          <SlidersHorizontal className="h-3.5 w-3.5" /> Filter:
        </span>
        <button
          type="button"
          onClick={() => setOpenOnly((p) => !p)}
          className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
            openOnly
              ? "border-[#1C1917] bg-[#1C1917] text-white"
              : "border-[#E7E2D8] bg-white text-[#292524] hover:border-[#1C1917]"
          }`}
        >
          Open now
        </button>
        {hasFilters && (
          <button
            type="button"
            onClick={clearFilters}
            className="inline-flex items-center gap-1 px-2 text-xs font-medium text-[#C84B1F] hover:underline"
          >
            <X className="h-3.5 w-3.5" /> Clear filters
          </button>
        )}
      </div>

      {error && (
        <div className="mt-8 rounded-lg border border-[#9F1239]/25 bg-[#FEF2F2] p-4 text-sm text-[#9F1239]">
          {error}
        </div>
      )}

      {loading ? (
        <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3, 4, 5, 6].map((k) => (
            <div key={k} className="overflow-hidden rounded-lg border border-[#E7E2D8] bg-white">
              <div className="aspect-[4/3] animate-pulse bg-[#F3F0EA]" />
              <div className="space-y-2 p-4">
                <div className="h-4 w-2/3 animate-pulse rounded bg-[#F3F0EA]" />
                <div className="h-3 w-1/3 animate-pulse rounded bg-[#F3F0EA]" />
              </div>
            </div>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="mt-12 rounded-lg border border-[#E7E2D8] bg-white px-6 py-16 text-center">
          <h2 className="font-editorial text-xl font-medium text-[#1C1917]">
            No restaurants matched
          </h2>
          <p className="mt-2 text-sm text-[#78716C]">
            Try clearing a filter or exploring another city.
          </p>
          <button
            type="button"
            onClick={clearFilters}
            className="mt-5 rounded-full bg-[#1C1917] px-5 py-2 text-xs font-semibold text-white transition hover:bg-[#C84B1F]"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div className="mt-8 grid gap-7 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((r) => (
            <Link
              key={r.id}
              href={`/restaurants/${r.id}`}
              className="group overflow-hidden rounded-lg border border-[#E7E2D8] bg-white shadow-sm transition hover:border-[#CFC8BA]"
            >
              <div className="relative aspect-[4/3] overflow-hidden bg-[#F3F0EA]">
                <img
                  src={getCuisineImage(r.cuisine)}
                  alt={r.name}
                  className={`h-full w-full object-cover transition duration-500 group-hover:scale-[1.03] ${
                    !r.is_open ? "grayscale-[55%] opacity-80" : ""
                  }`}
                />
                {!r.is_open && (
                  <span className="absolute left-3 top-3 rounded bg-[#1C1917]/85 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-white">
                    Closed
                  </span>
                )}
              </div>

              <div className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="font-editorial truncate text-lg font-medium text-[#1C1917] transition group-hover:text-[#C84B1F]">
                      {r.name}
                    </h2>
                    <p className="mt-0.5 text-xs text-[#78716C]">
                      {r.cuisine} · {r.city}
                    </p>
                  </div>
                  <RatingBadge rating={r.rating} />
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-[#F0ECE4] pt-3 text-xs text-[#78716C]">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" />{" "}
                    {estimateDeliveryMinutes(
                      r.prep_minutes,
                      r.distance_km,
                      r.estimated_eta_minutes,
                      r.delivery_available
                    )}
                    {formatDistanceKm(r.distance_km) ? ` · ${formatDistanceKm(r.distance_km)}` : ""}
                  </span>
                  {r.open_hours && <span>{r.open_hours}</span>}
                  <PriceBand band={r.price_band} />
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export default function RestaurantsPage() {
  return (
    <Suspense fallback={<div className="p-16 text-center text-sm text-[#78716C]">Loading…</div>}>
      <RestaurantsContent />
    </Suspense>
  );
}
