import { isValidCoordinates } from "./deliveryEta";

export interface GeocodedAddress {
  query: string;
  display_name: string;
  lat: number;
  lng: number;
  city?: string;
  state?: string;
  country?: string;
  provider: string;
}

export type GeocodeResult =
  | { ok: true; results: GeocodedAddress[] }
  | { ok: false; status: number; message: string };

const NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search";
const USER_AGENT =
  "TwiggyFoodApp/1.0 (https://localhost; educational-hackathon-project)";
const CACHE_TTL_MS = 10 * 60 * 1000;

const cache = new Map<string, { expiresAt: number; results: GeocodedAddress[] }>();

interface NominatimHit {
  display_name?: string;
  lat?: string;
  lon?: string;
  address?: {
    city?: string;
    town?: string;
    village?: string;
    suburb?: string;
    state_district?: string;
    state?: string;
    country?: string;
  };
}

/**
 * Geocodes a typed delivery address using OpenStreetMap Nominatim.
 * Free, no API key required, server-side only with polite User-Agent and caching.
 * Never fabricates coordinates on error or empty result.
 */
export async function geocodeAddress(
  rawQuery: string,
  fetchImpl: typeof fetch = fetch
): Promise<GeocodeResult> {
  const query = String(rawQuery || "").trim();
  if (query.length < 3) {
    return {
      ok: false,
      status: 400,
      message: "Please enter a more specific delivery address (at least 3 characters).",
    };
  }

  const cacheKey = query.toLowerCase();
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { ok: true, results: cached.results };
  }

  const params = new URLSearchParams({
    q: query,
    format: "jsonv2",
    addressdetails: "1",
    limit: "3",
  });

  let response: Response;
  try {
    response = await fetchImpl(`${NOMINATIM_SEARCH_URL}?${params.toString()}`, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === "TimeoutError";
    return {
      ok: false,
      status: 502,
      message: isTimeout
        ? "Address lookup timed out. Please try again or enter coordinates manually."
        : "Unable to reach the geocoding service right now. Please try again or enter coordinates manually.",
    };
  }

  if (response.status === 429) {
    return {
      ok: false,
      status: 429,
      message: "Too many address lookup requests. Please wait a moment and try again.",
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      status: 502,
      message: `Geocoding service returned HTTP ${response.status}. Please try again.`,
    };
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return {
      ok: false,
      status: 502,
      message: "Geocoding service returned an invalid response.",
    };
  }

  if (!Array.isArray(data) || data.length === 0) {
    return {
      ok: false,
      status: 404,
      message:
        "No matching location was found for that address. Try adding a landmark, area, and city.",
    };
  }

  const results: GeocodedAddress[] = [];
  for (const raw of data as NominatimHit[]) {
    const lat = Number(raw.lat);
    const lng = Number(raw.lon);
    if (!raw.display_name || !isValidCoordinates(lat, lng)) continue;
    const addr = raw.address || {};
    results.push({
      query,
      display_name: raw.display_name,
      lat: Math.round(lat * 100000) / 100000,
      lng: Math.round(lng * 100000) / 100000,
      city: addr.city || addr.town || addr.village || addr.state_district,
      state: addr.state,
      country: addr.country,
      provider: "OpenStreetMap Nominatim",
    });
  }

  if (!results.length) {
    return {
      ok: false,
      status: 502,
      message: "Geocoding service returned invalid coordinates for that address.",
    };
  }

  cache.set(cacheKey, {
    expiresAt: Date.now() + CACHE_TTL_MS,
    results,
  });

  return { ok: true, results };
}
