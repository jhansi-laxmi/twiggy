import { isValidCoordinates } from "./deliveryEta";

export type DeliveryLocationCommandResult =
  | { matched: false }
  | { matched: true; status: "valid"; lat: number; lng: number }
  | { matched: true; status: "invalid"; message: string }
  | { matched: true; status: "missing"; message: string };

const SIGNED_NUM_RX = /[-+]?\d+(?:\.\d+)?/g;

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
  if (
    /\b(?:location\s+of|map\s+of|on\s+(?:the\s+)?map|how\s+far|distance\s+(?:from|to)|restaurant\s+location|exact\s+location|give\s+me\s+latitude|ekkada\s+undhi|ekkada\s+undi|track|where(?:'s| is)\s+my\s+order|cart|bag|filters?|preview\s+order|place\s+order|R\d{3,4})\b/i.test(
      lower
    )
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
