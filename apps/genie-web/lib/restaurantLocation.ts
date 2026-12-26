import {
  haversineDistanceKm,
  isValidCoordinates,
  type CustomerCoordinates,
} from "./deliveryEta";
import type { Restaurant, RestaurantLocationData } from "./types";

/**
 * Detects explicit requests for a restaurant's exact location, coordinates,
 * straight-line distance, or map view (English + Telugu-English).
 * Intentionally avoids hijacking food searches ("biryani ekkada dorukuthundhi"),
 * order tracking ("where is my order"), or cart/filter commands.
 */
export function isRestaurantLocationIntent(rawText: string): boolean {
  const lower = rawText
    .toLowerCase()
    .replace(/[.,!?'"`]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!lower) return false;

  // Never hijack order tracking, cart actions, filter resets, or dish availability ("dorukuthundhi")
  if (
    /\b(?:where(?:'s| is)\s+my\s+(?:order|food)|track\s+(?:my\s+)?order|order\s+status|cart|bag|filters?|dorukuthundhi|dorukutundi|dorukuthunda|dorukutundha)\b/.test(
      lower
    )
  ) {
    return false;
  }

  // Exact location / coordinates / latitude & longitude
  if (
    /\b(?:exact\s+location|latitude|longitude|lat\s*(?:and|&|,|\/)\s*lng|lng\s*(?:and|&|,|\/)\s*lat|coordinates?|geo\s*location|gps\s+coords?)\b/.test(
      lower
    )
  ) {
    return true;
  }

  // "location of ...", "where is <restaurant> located"
  if (
    /\b(?:location\s+(?:of|for)|where\s+is\s+.+?\s+located|address\s+(?:of|for)|restaurant\s+location)\b/.test(
      lower
    )
  ) {
    return true;
  }

  // "show ... on map", "show this restaurant on the map", "map of ..."
  if (/\b(?:on\s+(?:the\s+)?map|show\s+(?:me\s+)?(?:the\s+)?map|map\s+(?:of|for|view))\b/.test(lower)) {
    return true;
  }

  // "how far is ...", "distance from my address/location"
  if (
    /\b(?:how\s+far\s+(?:is|are)|distance\s+(?:from|to|between)|distance\s+entha|entha\s+dooram|dooram\s+entha)\b/.test(
      lower
    )
  ) {
    return true;
  }

  // Telugu-English: "Biryani Express 31 ekkada undhi?", "location ekkada undi?"
  if (/\bekkada\s+(?:undhi|undi|vundhi|vundi|untundhi|untundi)\b/.test(lower)) {
    return true;
  }

  return false;
}

/**
 * Extracts verified restaurant coordinates and optional Haversine straight-line
 * distance from confirmed user delivery coordinates. Never fabricates coordinates.
 */
export function buildRestaurantLocationData(
  restaurant: Pick<Restaurant, "id" | "name" | "city" | "address" | "lat" | "lng">,
  customerCoords?: CustomerCoordinates | null
): RestaurantLocationData {
  const hasRestCoords =
    typeof restaurant.lat === "number" &&
    typeof restaurant.lng === "number" &&
    isValidCoordinates(restaurant.lat, restaurant.lng);

  const hasUserCoords =
    Boolean(customerCoords) &&
    typeof customerCoords!.lat === "number" &&
    typeof customerCoords!.lng === "number" &&
    isValidCoordinates(customerCoords!.lat, customerCoords!.lng);

  const address =
    typeof restaurant.address === "string" && restaurant.address.trim().length > 0
      ? restaurant.address.trim()
      : undefined;

  if (!hasRestCoords) {
    return {
      restaurantId: restaurant.id,
      restaurantName: restaurant.name,
      city: restaurant.city,
      address,
      hasValidCoords: false,
      ...(hasUserCoords
        ? { userLat: customerCoords!.lat, userLng: customerCoords!.lng }
        : {}),
    };
  }

  const straightLineDistanceKm = hasUserCoords
    ? haversineDistanceKm(customerCoords!, {
        lat: restaurant.lat,
        lng: restaurant.lng,
      })
    : undefined;

  return {
    restaurantId: restaurant.id,
    restaurantName: restaurant.name,
    city: restaurant.city,
    address,
    hasValidCoords: true,
    lat: restaurant.lat,
    lng: restaurant.lng,
    ...(hasUserCoords
      ? {
          userLat: customerCoords!.lat,
          userLng: customerCoords!.lng,
          straightLineDistanceKm,
        }
      : {}),
  };
}

/**
 * Formats an honest Markdown summary of verified restaurant coordinates and
 * straight-line Haversine distance (explicitly distinct from road distance & ETA).
 */
export function formatRestaurantLocationMarkdown(
  info: RestaurantLocationData,
  userDeliveryAddress?: string
): string {
  const lines: string[] = [
    `**${info.restaurantName}** (${info.restaurantId})`,
    `- **Address:** ${info.address || "Not stored in dataset (city-level record only)"}`,
    `- **City:** ${info.city}`,
  ];

  if (info.hasValidCoords && info.lat !== undefined && info.lng !== undefined) {
    lines.push(`- **Latitude:** \`${info.lat.toFixed(5)}\``);
    lines.push(`- **Longitude:** \`${info.lng.toFixed(5)}\``);
  } else {
    lines.push(
      `- **Coordinates:** Exact coordinates are unavailable for this restaurant.`
    );
  }

  if (!info.hasValidCoords) {
    lines.push(
      `- **Distance:** Cannot calculate because exact restaurant coordinates are unavailable.`
    );
  } else if (
    typeof info.straightLineDistanceKm === "number" &&
    info.userLat !== undefined &&
    info.userLng !== undefined
  ) {
    const addrLabel = userDeliveryAddress?.trim()
      ? ` (${userDeliveryAddress.trim()})`
      : "";
    lines.push(
      `- **Straight-line distance from your delivery location${addrLabel}:** **${info.straightLineDistanceKm.toFixed(2)} km** *(straight-line Haversine distance, not road distance or delivery ETA)*`
    );
  } else {
    lines.push(
      `- **Distance:** Unavailable — please enter or confirm your delivery location in the **Delivery location** bar above to compute straight-line distance. I never use your browser location without your explicit permission.`
    );
  }

  return lines.join("\n");
}
