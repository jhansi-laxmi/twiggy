import { isValidCoordinates } from "./deliveryEta";

export type CardinalDirection = "north" | "south" | "east" | "west";

export type DeliveryLocationCommandResult =
  | { matched: false }
  | { matched: true; status: "valid"; lat: number; lng: number }
  | {
      matched: true;
      status: "relative";
      distanceKm: number;
      direction: CardinalDirection;
      referenceRestaurantId?: string;
      referenceRestaurantQuery?: string;
      useActiveRestaurant: boolean;
    }
  | { matched: true; status: "invalid"; message: string }
  | { matched: true; status: "missing"; message: string };

const EARTH_RADIUS_KM = 6371;
const MAX_RELATIVE_OFFSET_KM = 500;
const SIGNED_NUM_RX = /[-+]?\d+(?:\.\d+)?/g;
const RELATIVE_DISTANCE_UNIT_RX =
  /([-+]?\d+(?:\.\d+)?)\s*(km|kms|kilometers?|kilometres?|m|meters?|metres?)\b/i;
const CARDINAL_DIRECTION_RX = /\b(north|south|east|west)\b/i;

const BEARING_BY_DIRECTION_RAD: Record<CardinalDirection, number> = {
  north: 0,
  east: Math.PI / 2,
  south: Math.PI,
  west: (3 * Math.PI) / 2,
};

/**
 * Computes destination WGS84 coordinates from an origin point given a distance
 * in kilometers and a cardinal direction using the spherical Earth formula (R = 6371 km).
 * Returns null if inputs or resulting coordinates are invalid.
 */
export function computeOffsetCoordinates(
  originLat: number,
  originLng: number,
  distanceKm: number,
  direction: CardinalDirection
): { lat: number; lng: number } | null {
  if (
    !isValidCoordinates(originLat, originLng) ||
    !Number.isFinite(distanceKm) ||
    distanceKm <= 0 ||
    distanceKm > MAX_RELATIVE_OFFSET_KM
  ) {
    return null;
  }

  const angularDist = distanceKm / EARTH_RADIUS_KM;
  const bearing = BEARING_BY_DIRECTION_RAD[direction];
  const lat1 = (originLat * Math.PI) / 180;
  const lng1 = (originLng * Math.PI) / 180;

  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinAng = Math.sin(angularDist);
  const cosAng = Math.cos(angularDist);

  const sinLat2 = Math.max(-1, Math.min(1, sinLat1 * cosAng + cosLat1 * sinAng * Math.cos(bearing)));
  const lat2 = Math.asin(sinLat2);
  const lng2 =
    lng1 +
    Math.atan2(
      Math.sin(bearing) * sinAng * cosLat1,
      cosAng - sinLat1 * sinLat2
    );

  const destLat = (lat2 * 180) / Math.PI;
  let destLng = (lng2 * 180) / Math.PI;
  // Normalize longitude cleanly into [-180, 180].
  destLng = ((((destLng + 180) % 360) + 360) % 360) - 180;

  if (!isValidCoordinates(destLat, destLng)) {
    return null;
  }
  return {
    lat: Math.round(destLat * 1_000_000) / 1_000_000,
    lng: Math.round(destLng * 1_000_000) / 1_000_000,
  };
}

function validatePair(lat: number, lng: number): DeliveryLocationCommandResult {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return {
      matched: true,
      status: "invalid",
      message:
        "Coordinates must be valid finite numbers (latitude between -90 and 90, longitude between -180 and 180).",
    };
  }
  if (lat < -90 || lat > 90) {
    return {
      matched: true,
      status: "invalid",
      message: `Invalid latitude (${lat}). Latitude must be between -90 and 90.`,
    };
  }
  if (lng < -180 || lng > 180) {
    return {
      matched: true,
      status: "invalid",
      message: `Invalid longitude (${lng}). Longitude must be between -180 and 180.`,
    };
  }
  if (!isValidCoordinates(lat, lng)) {
    return {
      matched: true,
      status: "invalid",
      message:
        "Coordinates must be valid numbers (latitude -90 to 90, longitude -180 to 180).",
    };
  }
  return {
    matched: true,
    status: "valid",
    lat: Math.round(lat * 1_000_000) / 1_000_000,
    lng: Math.round(lng * 1_000_000) / 1_000_000,
  };
}

/**
 * Detects natural-language commands to set or update the authenticated user's
 * delivery coordinates (English + Telugu-English), extracting latitude and
 * longitude separately and validating strict WGS84 bounds.
 *
 * Intentionally avoids hijacking restaurant-location lookup queries such as
 * "Show exact location of Biryani Express 31" or "Give me latitude and longitude".
 */
export function parseSetDeliveryLocationCommand(
  rawText: string
): DeliveryLocationCommandResult {
  const trimmed = rawText.trim();
  const lower = trimmed.toLowerCase();
  if (!lower) return { matched: false };

  // Never hijack restaurant coordinate lookup, cart, filter, or order-tracking commands.
  const hasExplicitRestId = /\b(R\d{3,4})\b/i.test(trimmed);
  const looksLikeRelativeDistanceUpdate =
    RELATIVE_DISTANCE_UNIT_RX.test(trimmed) &&
    /\b(?:set|update|change|save|move|shift|use|put)\b.*\b(?:delivery\s+(?:address|location|coords?|coordinates?)|my\s+location|address)\b/i.test(
      lower
    );
  if (
    /\b(?:location\s+of|map\s+of|on\s+(?:the\s+)?map|how\s+far|distance\s+(?:from|to)|restaurant\s+location|exact\s+location|give\s+me\s+latitude|ekkada\s+undhi|ekkada\s+undi|track|where(?:'s| is)\s+my\s+order|cart|bag|filters?|preview\s+order|place\s+order)\b/i.test(
      lower
    ) ||
    (hasExplicitRestId && !looksLikeRelativeDistanceUpdate)
  ) {
    return { matched: false };
  }

  // Must express intent to set/update/use delivery address, location, or coordinates.
  const isDeliveryUpdatePhrase =
    /\b(?:set|update|change|save|use|put|add|store)\b.*\b(?:delivery\s+(?:address|location|coords?|coordinates?)|coordinates?|coords?|my\s+location|address)\b/i.test(
      lower
    ) ||
    /\b(?:my\s+)?(?:delivery\s+)?(?:coordinates?|coords?)\s+(?:are|is|:)\b/i.test(lower) ||
    /\buse\s+(?:these|those|this)\s+(?:coordinates?|coords?)\s+for\s+delivery\b/i.test(
      lower
    ) ||
    /\b(?:set|update|change|save)\s+(?:my\s+)?delivery\b/i.test(lower) ||
    // Telugu-English: "na delivery location change cheyyi", "na delivery location 13.01, 77.59 pettu"
    /\b(?:na|naa|my)\s+delivery\s+(?:location|address|coords?|coordinates?)\b.*\b(?:change|update|set|pettu|pettandi|cheyyi|chey|cheyi|cheyyandi|marchu|marchandi)\b/i.test(
      lower
    ) ||
    /\bdelivery\s+(?:location|address)\s+(?:change|update|set|marchu|pettu)\b/i.test(
      lower
    ) ||
    /\b(?:latitude|lat)\s*[:=]?\s*[-+]?\d/i.test(lower);

  if (!isDeliveryUpdatePhrase) {
    return { matched: false };
  }

  // 1. Check explicitly labeled latitude/longitude (supports either order and negative values).
  const latLabel = trimmed.match(/\b(?:latitude|lat)\s*[:=]?\s*([-+]?\d+(?:\.\d+)?)/i);
  const lngLabel = trimmed.match(
    /\b(?:longitude|lng|lon|long)\s*[:=]?\s*([-+]?\d+(?:\.\d+)?)/i
  );
  if (latLabel || lngLabel) {
    if (!latLabel || !lngLabel) {
      return {
        matched: true,
        status: "missing",
        message:
          "Please provide both **latitude** (-90 to 90) and **longitude** (-180 to 180) to update your delivery location.",
      };
    }
    return validatePair(Number(latLabel[1]), Number(lngLabel[1]));
  }

  // 1b. Natural-language relative distance + cardinal direction offset from a reference restaurant
  // (e.g., "Update my delivery address 2 km north of this restaurant", "500 m east of R031").
  const distMatch = trimmed.match(RELATIVE_DISTANCE_UNIT_RX);
  if (distMatch) {
    const rawVal = Number(distMatch[1]);
    const unit = distMatch[2].toLowerCase();
    const distanceKm = unit === "m" || unit.startsWith("meter") || unit.startsWith("metre")
      ? rawVal / 1000
      : rawVal;

    if (!Number.isFinite(distanceKm) || distanceKm <= 0) {
      return {
        matched: true,
        status: "invalid",
        message:
          "Please provide a positive distance (for example, **\"Update my delivery address 2 km north of this restaurant\"**).",
      };
    }
    if (distanceKm > MAX_RELATIVE_OFFSET_KM) {
      return {
        matched: true,
        status: "invalid",
        message: `Distance (${distanceKm} km) is too large. Please specify a distance up to ${MAX_RELATIVE_OFFSET_KM} km.`,
      };
    }

    const dirMatch = trimmed.match(CARDINAL_DIRECTION_RX);
    if (!dirMatch) {
      return {
        matched: true,
        status: "missing",
        message:
          "Please specify a direction (**north**, **south**, **east**, or **west**) along with the distance — for example, **\"Update my delivery address 2 km north of this restaurant\"**.",
      };
    }
    const direction = dirMatch[1].toLowerCase() as CardinalDirection;

    const restIdMatch = trimmed.match(/\b(R\d{3,4})\b/i);
    if (restIdMatch) {
      return {
        matched: true,
        status: "relative",
        distanceKm,
        direction,
        referenceRestaurantId: restIdMatch[1].toUpperCase(),
        useActiveRestaurant: false,
      };
    }

    const isActiveRef =
      /\b(?:of|from)\s+(?:this|that|the|same|current)\s+(?:restaurant|place|hotel|spot|kitchen)\b/i.test(
        lower
      ) || /\b(?:from|of)\s+here\b/i.test(lower);
    if (isActiveRef) {
      return {
        matched: true,
        status: "relative",
        distanceKm,
        direction,
        useActiveRestaurant: true,
      };
    }

    const namedRefMatch = trimmed.match(
      /\b(?:of|from)\s+([a-z0-9][a-z0-9\s&'.-]{1,60}?)(?:\s*[.,!?]|$)/i
    );
    const refName = namedRefMatch?.[1]?.trim();
    if (refName && !/^(?:here|this|that|the|same|current)$/i.test(refName)) {
      return {
        matched: true,
        status: "relative",
        distanceKm,
        direction,
        referenceRestaurantQuery: refName,
        useActiveRestaurant: false,
      };
    }

    return {
      matched: true,
      status: "relative",
      distanceKm,
      direction,
      useActiveRestaurant: true,
    };
  }

  // 2. Check unlabeled coordinate pairs (e.g., "13.018698 and 77.598410", "13.018698, 77.598410").
  const numericMatches = trimmed.match(SIGNED_NUM_RX) || [];
  if (numericMatches.length >= 2) {
    const lat = Number(numericMatches[0]);
    const lng = Number(numericMatches[1]);
    return validatePair(lat, lng);
  }

  if (numericMatches.length === 1) {
    return {
      matched: true,
      status: "missing",
      message:
        "I only received one coordinate value. Please provide both **latitude** (-90 to 90) and **longitude** (-180 to 180) — for example, **\"Set my delivery location to 13.018698, 77.598410\"**.",
    };
  }

  return {
    matched: true,
    status: "missing",
    message:
      "Sure! Please share your delivery **latitude** (-90 to 90) and **longitude** (-180 to 180) — for example, **\"Set my delivery location to 13.018698, 77.598410\"** — or use the **Delivery location** bar above.",
  };
}
