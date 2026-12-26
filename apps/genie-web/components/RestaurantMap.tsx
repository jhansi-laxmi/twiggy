"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, LocateFixed, MapPin, Minus, Plus } from "lucide-react";
import type { RestaurantLocationData } from "@/lib/types";

const TILE_SIZE = 256;
const MIN_ZOOM = 3;
const MAX_ZOOM = 18;

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function latLngToWorld(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const scale = TILE_SIZE * 2 ** zoom;
  const sinLat = Math.sin((clamp(lat, -85.0511, 85.0511) * Math.PI) / 180);
  const x = ((lng + 180) / 360) * scale;
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return { x, y };
}

function worldToLatLng(x: number, y: number, zoom: number): { lat: number; lng: number } {
  const scale = TILE_SIZE * 2 ** zoom;
  const lng = (x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { lat: clamp(lat, -85.0511, 85.0511), lng: clamp(lng, -180, 180) };
}

function computeInitialView(
  data: RestaurantLocationData,
  width: number,
  height: number
): { lat: number; lng: number; zoom: number } {
  const restLat = data.lat!;
  const restLng = data.lng!;
  const hasUser = typeof data.userLat === "number" && typeof data.userLng === "number";

  if (!hasUser) {
    return { lat: restLat, lng: restLng, zoom: 15 };
  }

  const minLat = Math.min(restLat, data.userLat!);
  const maxLat = Math.max(restLat, data.userLat!);
  const minLng = Math.min(restLng, data.userLng!);
  const maxLng = Math.max(restLng, data.userLng!);
  const centerLat = (minLat + maxLat) / 2;
  const centerLng = (minLng + maxLng) / 2;

  for (let z = 15; z >= MIN_ZOOM; z--) {
    const p1 = latLngToWorld(maxLat, minLng, z);
    const p2 = latLngToWorld(minLat, maxLng, z);
    const spanX = Math.abs(p2.x - p1.x);
    const spanY = Math.abs(p2.y - p1.y);
    if (spanX < width * 0.65 && spanY < height * 0.6) {
      return { lat: centerLat, lng: centerLng, zoom: z };
    }
  }
  return { lat: centerLat, lng: centerLng, zoom: 11 };
}

export default function RestaurantMap({
  location,
}: {
  location: RestaurantLocationData;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 520, height: 280 });
  const initial = useMemo(() => {
    if (!location.hasValidCoords || location.lat === undefined || location.lng === undefined) {
      return { lat: 0, lng: 0, zoom: 14 };
    }
    return computeInitialView(location, size.width, size.height);
    // Re-center only when coordinates change, not on every container resize drag.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.restaurantId, location.lat, location.lng, location.userLat, location.userLng]);

  const locationKey = `${location.restaurantId}:${location.lat}:${location.lng}:${location.userLat ?? ""}:${location.userLng ?? ""}`;
  const [viewState, setViewState] = useState<{
    key: string;
    lat: number;
    lng: number;
    zoom: number;
  }>({ key: locationKey, lat: initial.lat, lng: initial.lng, zoom: initial.zoom });
  const center =
    viewState.key === locationKey
      ? { lat: viewState.lat, lng: viewState.lng }
      : { lat: initial.lat, lng: initial.lng };
  const zoom = viewState.key === locationKey ? viewState.zoom : initial.zoom;
  const setCenter = (next: { lat: number; lng: number }) =>
    setViewState({ key: locationKey, lat: next.lat, lng: next.lng, zoom });
  const setZoom = (updater: (z: number) => number) =>
    setViewState((prev) => {
      const baseZoom = prev.key === locationKey ? prev.zoom : initial.zoom;
      const baseLat = prev.key === locationKey ? prev.lat : initial.lat;
      const baseLng = prev.key === locationKey ? prev.lng : initial.lng;
      return { key: locationKey, lat: baseLat, lng: baseLng, zoom: updater(baseZoom) };
    });

  const [activePin, setActivePin] = useState<"restaurant" | "user" | null>("restaurant");
  const [tileErrors, setTileErrors] = useState(0);
  const dragRef = useRef<{ x: number; y: number; lat: number; lng: number } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize({ width: Math.round(rect.width), height: Math.round(rect.height) });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (!location.hasValidCoords || location.lat === undefined || location.lng === undefined) {
    return (
      <div className="mt-3 rounded-xl border border-[#E7E2D8] bg-[#FAF9F6] p-4 text-xs text-[#78716C]">
        Exact coordinates are unavailable for <strong>{location.restaurantName}</strong> (
        {location.restaurantId}), so a map marker cannot be plotted.
      </div>
    );
  }

  const hasUser = typeof location.userLat === "number" && typeof location.userLng === "number";
  const centerWorld = latLngToWorld(center.lat, center.lng, zoom);
  const restWorld = latLngToWorld(location.lat, location.lng, zoom);
  const userWorld = hasUser ? latLngToWorld(location.userLat!, location.userLng!, zoom) : null;

  const toScreen = (wx: number, wy: number) => ({
    x: wx - centerWorld.x + size.width / 2,
    y: wy - centerWorld.y + size.height / 2,
  });

  const restPos = toScreen(restWorld.x, restWorld.y);
  const userPos = userWorld ? toScreen(userWorld.x, userWorld.y) : null;

  // Compute visible OpenStreetMap raster tiles for the current viewport.
  const minTileX = Math.floor((centerWorld.x - size.width / 2) / TILE_SIZE);
  const maxTileX = Math.floor((centerWorld.x + size.width / 2) / TILE_SIZE);
  const minTileY = Math.floor((centerWorld.y - size.height / 2) / TILE_SIZE);
  const maxTileY = Math.floor((centerWorld.y + size.height / 2) / TILE_SIZE);
  const maxIndex = 2 ** zoom;

  const tiles: Array<{ key: string; url: string; left: number; top: number }> = [];
  for (let ty = minTileY; ty <= maxTileY; ty++) {
    if (ty < 0 || ty >= maxIndex) continue;
    for (let tx = minTileX; tx <= maxTileX; tx++) {
      const wrappedX = ((tx % maxIndex) + maxIndex) % maxIndex;
      tiles.push({
        key: `${zoom}-${tx}-${ty}`,
        url: `https://tile.openstreetmap.org/${zoom}/${wrappedX}/${ty}.png`,
        left: tx * TILE_SIZE - centerWorld.x + size.width / 2,
        top: ty * TILE_SIZE - centerWorld.y + size.height / 2,
      });
    }
  }

  const osmUrl = `https://www.openstreetmap.org/?mlat=${location.lat}&mlon=${location.lng}#map=16/${location.lat}/${location.lng}`;
  const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${location.lat},${location.lng}`;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button, a")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, y: e.clientY, lat: center.lat, lng: center.lng };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = dragRef.current;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const startWorld = latLngToWorld(start.lat, start.lng, zoom);
    setCenter(worldToLatLng(startWorld.x - dx, startWorld.y - dy, zoom));
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const midX = userPos ? (restPos.x + userPos.x) / 2 : 0;
  const midY = userPos ? (restPos.y + userPos.y) / 2 : 0;

  return (
    <div className="mt-3 overflow-hidden rounded-xl border border-[#E7E2D8] bg-[#F3EFE8]">
      <div
        ref={containerRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="relative h-[280px] w-full cursor-grab select-none overflow-hidden active:cursor-grabbing"
        style={{ touchAction: "none" }}
        aria-label={`Interactive map showing ${location.restaurantName}`}
      >
        {/* Subtle grid fallback visible if offline or tiles are blocked */}
        <div
          className="absolute inset-0"
          style={{
            backgroundImage:
              "linear-gradient(to right, rgba(28,25,23,0.06) 1px, transparent 1px), linear-gradient(to bottom, rgba(28,25,23,0.06) 1px, transparent 1px)",
            backgroundSize: "32px 32px",
          }}
        />

        {/* OpenStreetMap raster tiles */}
        {tiles.map((t) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={t.key}
            src={t.url}
            alt=""
            draggable={false}
            onError={() => setTileErrors((c) => c + 1)}
            className="pointer-events-none absolute h-[256px] w-[256px] max-w-none"
            style={{ left: t.left, top: t.top }}
          />
        ))}

        {/* Dashed straight-line Haversine distance connector (NOT a road route) */}
        {userPos && (
          <svg className="pointer-events-none absolute inset-0 h-full w-full">
            <line
              x1={restPos.x}
              y1={restPos.y}
              x2={userPos.x}
              y2={userPos.y}
              stroke="#C84B1F"
              strokeWidth="2.5"
              strokeDasharray="6 5"
              opacity="0.85"
            />
          </svg>
        )}

        {userPos && typeof location.straightLineDistanceKm === "number" && (
          <div
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#C84B1F]/40 bg-white/95 px-2.5 py-0.5 text-[10px] font-semibold text-[#C84B1F] shadow-sm"
            style={{ left: midX, top: midY }}
          >
            {location.straightLineDistanceKm.toFixed(2)} km straight-line
          </div>
        )}

        {/* Restaurant marker */}
        <button
          type="button"
          onClick={() => setActivePin((p) => (p === "restaurant" ? null : "restaurant"))}
          className="absolute -translate-x-1/2 -translate-y-full transition hover:scale-110"
          style={{ left: restPos.x, top: restPos.y }}
          title={`${location.restaurantName} (${location.lat.toFixed(5)}, ${location.lng.toFixed(5)})`}
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-white bg-[#C84B1F] text-white shadow-md">
            <MapPin className="h-4 w-4" />
          </span>
        </button>

        {/* User delivery marker (only when verified coordinates exist) */}
        {userPos && (
          <button
            type="button"
            onClick={() => setActivePin((p) => (p === "user" ? null : "user"))}
            className="absolute -translate-x-1/2 -translate-y-full transition hover:scale-110"
            style={{ left: userPos.x, top: userPos.y }}
            title={`Your delivery location (${location.userLat!.toFixed(5)}, ${location.userLng!.toFixed(5)})`}
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-[#1C1917] text-white shadow-md">
              <LocateFixed className="h-3.5 w-3.5" />
            </span>
          </button>
        )}

        {/* Active marker popup */}
        {activePin === "restaurant" && (
          <div className="pointer-events-auto absolute bottom-3 left-3 max-w-[260px] rounded-lg border border-[#E7E2D8] bg-white/95 px-3 py-2 text-[11px] shadow-md backdrop-blur">
            <p className="font-semibold text-[#1C1917]">
              {location.restaurantName}{" "}
              <span className="font-normal text-[#78716C]">({location.restaurantId})</span>
            </p>
            <p className="text-[#57534E]">
              {location.address ? `${location.address}, ` : ""}
              {location.city}
            </p>
            <p className="mt-0.5 font-mono text-[10px] text-[#78716C]">
              {location.lat.toFixed(5)}, {location.lng.toFixed(5)}
            </p>
          </div>
        )}
        {activePin === "user" && hasUser && (
          <div className="pointer-events-auto absolute bottom-3 left-3 max-w-[260px] rounded-lg border border-[#E7E2D8] bg-white/95 px-3 py-2 text-[11px] shadow-md backdrop-blur">
            <p className="font-semibold text-[#1C1917]">Your Delivery Location</p>
            <p className="mt-0.5 font-mono text-[10px] text-[#78716C]">
              {location.userLat!.toFixed(5)}, {location.userLng!.toFixed(5)}
            </p>
            {typeof location.straightLineDistanceKm === "number" && (
              <p className="mt-0.5 text-[10px] text-[#C84B1F]">
                {location.straightLineDistanceKm.toFixed(2)} km straight-line (not road route)
              </p>
            )}
          </div>
        )}

        {/* Map zoom/reset controls */}
        <div className="absolute right-2.5 top-2.5 flex flex-col gap-1">
          <button
            type="button"
            onClick={() => setZoom((z) => clamp(z + 1, MIN_ZOOM, MAX_ZOOM))}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-[#E7E2D8] bg-white/95 text-[#1C1917] shadow-sm hover:bg-white"
            aria-label="Zoom in"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => clamp(z - 1, MIN_ZOOM, MAX_ZOOM))}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-[#E7E2D8] bg-white/95 text-[#1C1917] shadow-sm hover:bg-white"
            aria-label="Zoom out"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() =>
              setViewState({ key: locationKey, lat: initial.lat, lng: initial.lng, zoom: initial.zoom })
            }
            className="flex h-7 w-7 items-center justify-center rounded-md border border-[#E7E2D8] bg-white/95 text-[#1C1917] shadow-sm hover:bg-white"
            aria-label="Reset map view"
            title="Reset map view"
          >
            <LocateFixed className="h-3.5 w-3.5" />
          </button>
        </div>

        {tileErrors > 2 && (
          <div className="pointer-events-none absolute right-2.5 bottom-2.5 rounded bg-white/90 px-2 py-0.5 text-[10px] text-[#78716C] shadow-sm">
            Map tiles unavailable offline — plotting exact coordinates
          </div>
        )}
      </div>

      {/* Footer legend, attribution & external map links */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E7E2D8] bg-[#FAF9F6] px-3 py-2 text-[11px] text-[#57534E]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-full bg-[#C84B1F]" />
            Restaurant
          </span>
          {hasUser && (
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-full bg-[#1C1917]" />
              Delivery location
            </span>
          )}
          <span className="text-[10px] text-[#78716C]">© OpenStreetMap contributors</span>
        </div>
        <div className="flex items-center gap-3">
          <a
            href={osmUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-[#1C1917] hover:text-[#C84B1F]"
          >
            OpenStreetMap <ExternalLink className="h-3 w-3" />
          </a>
          <a
            href={gmapsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-[#1C1917] hover:text-[#C84B1F]"
          >
            Google Maps <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>
    </div>
  );
}
