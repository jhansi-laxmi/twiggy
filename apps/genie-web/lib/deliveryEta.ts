export interface CustomerCoordinates {
  lat: number;
  lng: number;
}

export interface DeliveryEstimate {
  distance_km: number;
  prep_minutes: number;
  travel_minutes: number | null;
  estimated_eta_minutes: number | null;
  delivery_speed_kmh: number;
  delivery_available: boolean;
  eta_unavailable_reason?: string;
}

// Documented urban delivery rider speed assumption (must match commerce-api/src/utils/deliveryEta.ts).
export const AVERAGE_DELIVERY_SPEED_KMH = 25;
// Maximum realistic local food-delivery radius from a restaurant.
// Distances beyond this indicate mismatched/cross-city coordinates; never show a misleading ETA.
export const MAX_DELIVERABLE_DISTANCE_KM = 50;
// Used only for restaurant-level previews when a specific dish prep_minutes is unavailable.
export const DEFAULT_PREP_MINUTES = 18;

const EARTH_RADIUS_KM = 6371;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

function parseFiniteNumber(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "string" && raw.trim() === "") return null;
  const num = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(num) ? num : null;
}

export function isValidCoordinates(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Strictly validates optional customer coordinates.
 * Never fabricates fallback coordinates when missing or invalid.
 */
export function parseCustomerCoordinates(
  rawLat: unknown,
  rawLng: unknown
):
  | { status: "missing" }
  | { status: "invalid"; message: string }
  | { status: "valid"; coords: CustomerCoordinates } {
  const latProvided = rawLat !== undefined && rawLat !== null && String(rawLat).trim() !== "";
  const lngProvided = rawLng !== undefined && rawLng !== null && String(rawLng).trim() !== "";

  if (!latProvided && !lngProvided) return { status: "missing" };
  if (!latProvided || !lngProvided) {
    return {
      status: "invalid",
      message: "Enter both latitude and longitude for accurate distance and delivery ETA.",
    };
  }

  const lat = parseFiniteNumber(rawLat);
  const lng = parseFiniteNumber(rawLng);
  if (lat === null || lng === null || !isValidCoordinates(lat, lng)) {
    return {
      status: "invalid",
      message: "Coordinates must be valid numbers (lat -90..90, lng -180..180).",
    };
  }

  return { status: "valid", coords: { lat, lng } };
}

export function haversineDistanceKm(
  from: CustomerCoordinates,
  to: CustomerCoordinates
): number {
  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_KM * c * 100) / 100;
}

export function estimateTravelMinutes(
  distanceKm: number,
  speedKmh: number = AVERAGE_DELIVERY_SPEED_KMH
): number {
  if (!Number.isFinite(distanceKm) || distanceKm < 0 || !Number.isFinite(speedKmh) || speedKmh <= 0) {
    throw new Error("Invalid distance or speed for travel time calculation.");
  }
  if (distanceKm === 0) return 0;
  return Math.max(1, Math.ceil((distanceKm / speedKmh) * 60));
}

export function computeDeliveryEstimate(params: {
  restaurantLat?: number | null;
  restaurantLng?: number | null;
  customerCoords?: CustomerCoordinates | null;
  prepMinutes?: number | null;
  speedKmh?: number;
}): DeliveryEstimate | null {
  const { restaurantLat, restaurantLng, customerCoords } = params;
  if (!customerCoords) return null;
  if (
    typeof restaurantLat !== "number" ||
    typeof restaurantLng !== "number" ||
    !isValidCoordinates(restaurantLat, restaurantLng) ||
    !isValidCoordinates(customerCoords.lat, customerCoords.lng)
  ) {
    return null;
  }

  const speedKmh = params.speedKmh ?? AVERAGE_DELIVERY_SPEED_KMH;
  const prepMinutes =
    typeof params.prepMinutes === "number" &&
    Number.isFinite(params.prepMinutes) &&
    params.prepMinutes >= 0
      ? Math.round(params.prepMinutes)
      : DEFAULT_PREP_MINUTES;

  const distanceKm = haversineDistanceKm(customerCoords, {
    lat: restaurantLat,
    lng: restaurantLng,
  });

  if (distanceKm > MAX_DELIVERABLE_DISTANCE_KM) {
    return {
      distance_km: distanceKm,
      prep_minutes: prepMinutes,
      travel_minutes: null,
      estimated_eta_minutes: null,
      delivery_speed_kmh: speedKmh,
      delivery_available: false,
      eta_unavailable_reason: `Delivery unavailable: ${distanceKm.toFixed(1)} km exceeds the ${MAX_DELIVERABLE_DISTANCE_KM} km local delivery range. Customer coordinates appear to be in a different city from this restaurant.`,
    };
  }

  const travelMinutes = estimateTravelMinutes(distanceKm, speedKmh);

  return {
    distance_km: distanceKm,
    prep_minutes: prepMinutes,
    travel_minutes: travelMinutes,
    estimated_eta_minutes: prepMinutes + travelMinutes,
    delivery_speed_kmh: speedKmh,
    delivery_available: true,
  };
}

export function formatDistanceKm(distanceKm?: number | null): string | null {
  if (typeof distanceKm !== "number" || !Number.isFinite(distanceKm)) return null;
  return `${distanceKm.toFixed(distanceKm < 10 ? 1 : 0)} km`;
}

export function formatEtaLabel(params: {
  estimatedEtaMinutes?: number | null;
  prepMinutes?: number | null;
  distanceKm?: number | null;
  deliveryAvailable?: boolean;
}): string {
  if (
    params.deliveryAvailable === false ||
    (typeof params.distanceKm === "number" &&
      Number.isFinite(params.distanceKm) &&
      params.distanceKm > MAX_DELIVERABLE_DISTANCE_KM)
  ) {
    return "Out of delivery range";
  }
  if (
    typeof params.estimatedEtaMinutes === "number" &&
    Number.isFinite(params.estimatedEtaMinutes)
  ) {
    return `${params.estimatedEtaMinutes} min`;
  }
  if (typeof params.distanceKm === "number" && Number.isFinite(params.distanceKm)) {
    const prep =
      typeof params.prepMinutes === "number" && Number.isFinite(params.prepMinutes)
        ? Math.round(params.prepMinutes)
        : DEFAULT_PREP_MINUTES;
    return `${prep + estimateTravelMinutes(params.distanceKm)} min`;
  }
  if (typeof params.prepMinutes === "number" && Number.isFinite(params.prepMinutes)) {
    return `Prep ~${Math.round(params.prepMinutes)} min`;
  }
  return "Set location for ETA";
}
