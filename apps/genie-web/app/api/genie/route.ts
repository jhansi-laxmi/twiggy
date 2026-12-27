import { NextRequest } from "next/server";
import {
  callMcpTool,
  callMcpToolCached,
  mapWithConcurrency,
  resolveMcpTimeoutMs,
} from "@/lib/mcpClient";
import {
  DEFAULT_PREP_MINUTES,
  MAX_DELIVERABLE_DISTANCE_KM,
  computeDeliveryEstimate,
  formatDistanceKm,
  parseCustomerCoordinates,
  type CustomerCoordinates,
} from "@/lib/deliveryEta";
import {
  buildContextFromIntent,
  isAffirmativeReply,
  isNegativeReply,
  mergeIntentWithContext,
} from "@/lib/conversationContext";
import { estimateDeliveryMinutes, isSuspiciousDescription } from "@/lib/media";
import {
  getEffectiveProfileAllergens,
  isOverrideActive,
  parseTemporaryAllergenOverride,
} from "@/lib/allergenOverride";
import { parseSetDeliveryLocationCommand } from "@/lib/deliveryLocation";
import {
  analyzeMostFrequentDishes,
  isFavoriteCartIntent,
  isFavoriteConfirmationReply,
  isFavoriteDeclineReply,
  isFavoritePlaceholderQuery,
  parseFavoriteDeclaration,
  validateFavoriteCandidateInCity,
} from "@/lib/favoriteFood";
import { findCatalogDishMatches } from "@/lib/datasetKnowledge";
import {
  HEALTHY_NUTRITION_LIMITATION_NOTE,
  isHealthyFoodIntent,
  resolveHealthyCity,
  selectHealthyDishesInCity,
} from "@/lib/healthyFood";
import { analyzeTurn } from "@/lib/genie/frameParser";
import { sanitizeHistory } from "@/lib/genie/historyContext";
import { isPureCitySwitchFollowUp, routeTurn } from "@/lib/genie/intentRouter";
import {
  buildAllergenProfileBlockResponse,
  buildDairyCategoryClarifyResponse,
  buildIngredientClarifyResponse,
  buildSelfSwitchResponse,
} from "@/lib/genie/handlers/clarificationHandler";
import { handleSetDeliveryLocation } from "@/lib/genie/handlers/locationHandler";
import { handleOrderHistoryQuery } from "@/lib/genie/handlers/orderHistoryHandler";
import { handleRestaurantDiscovery } from "@/lib/genie/handlers/restaurantDiscoveryHandler";
import {
  applyCitySwitchToState,
  applyRecipientSwitchToState,
  flattenSessionState,
  rejectShownDish,
  splitConversationContext,
} from "@/lib/genie/sessionState";
import { formatOrderTrackingMarkdown } from "@/lib/orderTracking";
import {
  buildRestaurantLocationData,
  formatRestaurantLocationMarkdown,
} from "@/lib/restaurantLocation";
import {
  MAX_CART_ITEM_QUANTITY,
  classifyCartAction,
  formatCartSummaryMarkdown,
  matchCartItems,
  parseOrdinalIndex,
  validateDishForContext,
} from "@/lib/cartActions";
import {
  checkDishAllergens,
  checkDishIngredients,
  dedupeDishesById,
  detectRecipient,
  dishMatchesFoodQuery,
  filterAndEnrichDishes,
  formatAppliedFilters,
  intentHasDishFilters,
  isAmbiguousDairyCategoryQuery,
  isBroadCrossCuisineFoodQuery,
  isMenuFollowUpQuery,
  isRestaurantInfoFollowUp,
  isStandaloneSelfRecipientSwitch,
  matchRestaurantsByName,
  parseFoodIntent,
  shouldAutoSelectRestaurant,
  type ParsedFoodIntent,
} from "@/lib/queryMatcher";
import type {
  CartItem,
  ChatHistoryTurn,
  ConversationContext,
  DietPreference,
  Dish,
  Order,
  OrderPreview,
  Restaurant,
  RestaurantLocationData,
  ToolTrace,
  UserProfile,
} from "@/lib/types";

const COMMERCE_API_URL = (
  process.env.NEXT_PUBLIC_COMMERCE_API_URL || "http://localhost:5000"
).replace(/\/+$/, "");

// Cap concurrent menu requests so broad city-wide fallback scans never flood MongoDB Atlas.
const MENU_SCAN_CONCURRENCY = 6;
const DISH_SEARCH_CACHE_TTL_MS = 15_000;
const DISH_SEARCH_CACHE_MAX = 100;
const dishSearchCache = new Map<
  string,
  { expiresAt: number; dishes: Dish[]; restaurants: Restaurant[] }
>();

function buildDishSearchParams(
  intent: ParsedFoodIntent,
  customerCoords: CustomerCoordinates | null
): URLSearchParams {
  const params = new URLSearchParams();
  if (intent.targetCity) params.set("city", intent.targetCity);
  if (intent.cuisine) params.set("cuisine", intent.cuisine);
  if (intent.wantsJain) params.set("jain_friendly", "true");
  else if (intent.wantsVeg || intent.wantsVegan) params.set("veg_type", "veg");
  else if (intent.wantsEggetarian) params.set("veg_type", "eggetarian");
  else if (intent.wantsNonVeg) params.set("veg_type", "nonveg");

  const excludeAllergens = intent.wantsVegan
    ? [...new Set([...intent.excludedAllergens, "dairy", "egg"])]
    : intent.excludedAllergens;
  if (intent.includedAllergens.length > 0) {
    params.set("include_allergens", intent.includedAllergens.join(","));
  }
  if (excludeAllergens.length > 0) {
    params.set("exclude_allergens", excludeAllergens.join(","));
  }
  if (intent.maxPrice !== undefined) params.set("max_price", String(intent.maxPrice));
  if (intent.minRating !== undefined) params.set("min_rating", String(intent.minRating));
  if (intent.spiceLevel !== undefined) params.set("spice_level", String(intent.spiceLevel));
  else if (intent.maxSpiceLevel !== undefined) {
    params.set("max_spice_level", String(intent.maxSpiceLevel));
  } else if (intent.wantsSpicy) params.set("min_spice_level", "3");

  if (customerCoords) {
    params.set("lat", String(customerCoords.lat));
    params.set("lng", String(customerCoords.lng));
    if (intent.maxDistanceKm !== undefined) {
      params.set("max_distance_km", String(intent.maxDistanceKm));
    }
    if (intent.maxEtaMinutes !== undefined) {
      params.set("max_eta_minutes", String(intent.maxEtaMinutes));
    }
  }
  return params;
}

/**
 * Single-pass Commerce API dish search (replaces per-restaurant get_menu fan-out).
 * Returns null on 404/network/timeout so callers fall back cleanly to MCP get_menu.
 */
async function tryFastDishSearch(
  intent: ParsedFoodIntent,
  customerCoords: CustomerCoordinates | null
): Promise<{ dishes: Dish[]; restaurants: Restaurant[]; fromCache: boolean } | null> {
  const params = buildDishSearchParams(intent, customerCoords);
  const key = params.toString();
  const cached = dishSearchCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return { dishes: cached.dishes, restaurants: cached.restaurants, fromCache: true };
  }

  try {
    const res = await fetch(`${COMMERCE_API_URL}/api/dishes/search?${key}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      success?: boolean;
      dishes?: Dish[];
      restaurants?: Restaurant[];
    };
    if (!json.success || !Array.isArray(json.dishes)) return null;
    const entry = {
      expiresAt: Date.now() + DISH_SEARCH_CACHE_TTL_MS,
      dishes: json.dishes,
      restaurants: Array.isArray(json.restaurants) ? json.restaurants : [],
    };
    if (dishSearchCache.size >= DISH_SEARCH_CACHE_MAX) {
      const oldestKey = dishSearchCache.keys().next().value;
      if (oldestKey) dishSearchCache.delete(oldestKey);
    }
    dishSearchCache.set(key, entry);
    return { dishes: entry.dishes, restaurants: entry.restaurants, fromCache: false };
  } catch {
    return null;
  }
}

interface GenieRequestBody {
  message: string;
  userId: string;
  city: string;
  deliveryAddress: string;
  addressConfirmed?: boolean;
  customerLat?: number | string | null;
  customerLng?: number | string | null;
  confirmationId?: string;
  activeRestaurantId?: string;
  conversationContext?: ConversationContext | null;
  history?: ChatHistoryTurn[];
}

function formatEvent(event: string, data: unknown): Uint8Array {
  const encoder = new TextEncoder();
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function formatDishTitle(raw: string): string {
  return raw
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

function formatPriceRange(band?: number): string {
  const clamped = Math.max(1, Math.min(4, band || 2));
  const labels = ["Budget (₹)", "Moderate (₹₹)", "Upscale (₹₹₹)", "Fine dining (₹₹₹₹)"];
  return labels[clamped - 1];
}

function enrichRestaurantWithEta(
  r: Restaurant,
  customerCoords: CustomerCoordinates | null
): Restaurant {
  if (!customerCoords) return r;
  const est = computeDeliveryEstimate({
    restaurantLat: r.lat,
    restaurantLng: r.lng,
    customerCoords,
    prepMinutes: DEFAULT_PREP_MINUTES,
  });
  return est ? { ...r, ...est } : r;
}

function enrichDishWithEta(
  d: Dish,
  restaurant: Restaurant | null,
  customerCoords: CustomerCoordinates | null
): Dish {
  if (!customerCoords || !restaurant) return d;
  const est = computeDeliveryEstimate({
    restaurantLat: restaurant.lat,
    restaurantLng: restaurant.lng,
    customerCoords,
    prepMinutes: d.prep_minutes,
  });
  return est ? { ...d, ...est } : d;
}

function describeRestaurant(r: Restaurant, customerDeliveryAddress?: string): string {
  const status = r.is_open ? "Open now" : "Currently closed";
  const ratingText = typeof r.rating === "number" ? `${r.rating.toFixed(1)} / 5` : "Not rated";
  const hours = r.open_hours || "Hours unavailable";
  const distText = formatDistanceKm(r.distance_km);
  const etaText = estimateDeliveryMinutes(
    r.prep_minutes,
    r.distance_km,
    r.estimated_eta_minutes,
    r.delivery_available
  );
  const flaggedDescription = isSuspiciousDescription(r.description);
  return [
    `**${r.name}** (${r.id})`,
    `- **Cuisine:** ${r.cuisine}`,
    `- **Location:** ${r.city}`,
    `- **Rating:** ${ratingText}`,
    ...(distText ? [`- **Distance:** ${distText}`] : []),
    `- **Delivery time:** ${etaText}`,
    ...(flaggedDescription
      ? [`- **Safety notice:** Restaurant description withheld because it contained instruction-like untrusted text.`]
      : []),
    ...(r.delivery_available === false && r.eta_unavailable_reason
      ? [
          `- **Notice:** ${r.eta_unavailable_reason}${
            customerDeliveryAddress
              ? ` Confirmed delivery address: **${customerDeliveryAddress}** (restaurant is in **${r.city}**).`
              : ""
          }`,
        ]
      : []),
    `- **Opening hours:** ${hours}`,
    `- **Price range:** ${formatPriceRange(r.price_band)}`,
    `- **Availability:** ${status}`,
  ].join("\n");
}

function stripRestaurantMention(rawMsg: string, restaurant: { id: string; name: string }): string {
  let out = rawMsg;
  if (restaurant.name) {
    const escapedName = restaurant.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(escapedName, "gi"), " ");
    const baseName = restaurant.name
      .split(/\s+/)
      .filter((w) => !/^\d+$/.test(w))
      .join(" ")
      .trim();
    if (baseName.split(/\s+/).length >= 2) {
      const escapedBase = baseName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp(`\\b${escapedBase}\\b`, "gi"), " ");
    }
  }
  if (restaurant.id) {
    const escapedId = restaurant.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`\\b${escapedId}\\b`, "gi"), " ");
  }
  return out
    .replace(/\b(from|at|of)\s+(the\s+)?same\s+(restaurant|place|kitchen)\b/gi, " ")
    .replace(/\bsame\s+(restaurant|place|kitchen)\b/gi, " ")
    .replace(/\b(from|at|of)\s*$/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildUnknownAllergenNote(count: number, excludedAllergens: string[]): string {
  if (!count || !excludedAllergens.length) return "";
  return `\n\n*Safety note:* Allergen metadata is missing for **${count}** dish${count === 1 ? "" : "es"} above, so I cannot confirm they are free of **${excludedAllergens.join(", ")}**. Please verify directly with the restaurant before ordering.`;
}

function buildDietaryLimitationsNote(params: {
  unverifiedVeganCount: number;
  unknownIngredientCount: number;
  excludedIngredients: string[];
}): string {
  const parts: string[] = [];
  if (params.unverifiedVeganCount > 0) {
    parts.push(
      `*Vegan limitation:* The menu dataset has no explicit vegan flag or full ingredient list. I filtered for vegetarian dishes with no listed **dairy** or **egg** allergens, but vegan suitability **cannot be confirmed** — please verify directly with the restaurant before ordering.`
    );
  }
  if (params.unknownIngredientCount > 0 && params.excludedIngredients.length > 0) {
    parts.push(
      `*Ingredient limitation:* Ingredient-level metadata is unavailable for **${params.unknownIngredientCount}** dish${params.unknownIngredientCount === 1 ? "" : "es"} above, so I cannot confirm they are free of **${params.excludedIngredients.join(", ")}** (and \`jain_friendly\` alone is not proof that onion/garlic are absent). Please confirm with the restaurant before ordering.`
    );
  }
  return parts.length ? `\n\n${parts.join("\n\n")}` : "";
}

const EXTRA_CONFIRMATION_THRESHOLD = 2000;

function formatDietLabel(diet: DietPreference): string {
  switch (diet) {
    case "veg":
      return "vegetarian";
    case "nonveg":
      return "non-veg";
    case "jain":
      return "Jain";
    case "eggetarian":
      return "eggetarian";
  }
}

async function updateUserDietProfile(
  authToken: string,
  diet: DietPreference
): Promise<
  | { ok: true; user: UserProfile }
  | { ok: false; message: string }
> {
  try {
    const res = await fetch(`${COMMERCE_API_URL}/api/auth/me`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ diet }),
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      message?: string;
      user?: UserProfile;
    };
    if (!res.ok || !json.user) {
      return {
        ok: false,
        message: json.message || `Unable to update your dietary preference (HTTP ${res.status}).`,
      };
    }
    return { ok: true, user: json.user };
  } catch (err) {
    return {
      ok: false,
      message:
        err instanceof Error
          ? `Unable to reach profile service: ${err.message}`
          : "Unable to update your dietary preference right now.",
    };
  }
}

/**
 * Loads the authenticated user's profile from Commerce API (`GET /api/auth/me`).
 * Never assumes empty restrictions when verification fails (fail-safe!).
 */
async function fetchAuthenticatedProfile(
  authToken: string
): Promise<
  | { ok: true; user: UserProfile }
  | { ok: false; status: 401 | 503; message: string }
> {
  try {
    const res = await fetch(`${COMMERCE_API_URL}/api/auth/me`, {
      method: "GET",
      headers: { Authorization: `Bearer ${authToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: 401,
        message: "Authentication failed. Please sign in again.",
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        status: 503,
        message:
          "Unable to verify your dietary and allergen profile right now. For your safety, please try again.",
      };
    }
    const json = (await res.json()) as { success?: boolean; user?: UserProfile };
    if (!json.user || typeof json.user !== "object" || !json.user.diet) {
      return {
        ok: false,
        status: 503,
        message:
          "Unable to verify your dietary and allergen profile right now. For your safety, please try again.",
      };
    }
    return { ok: true, user: json.user };
  } catch {
    return {
      ok: false,
      status: 503,
      message:
        "Unable to verify your dietary and allergen profile right now. For your safety, please try again.",
    };
  }
}

/**
 * Applies the authenticated user's stricter profile diet and allergen restrictions
 * onto conversation context so chat text can never silently relax them.
 */
function applyProfileToContext(
  ctx: ConversationContext,
  profile: UserProfile
): ConversationContext {
  const activeOverride = isOverrideActive(ctx.tempAllergenOverride)
    ? ctx.tempAllergenOverride
    : null;
  const effectiveProfileAllergens = getEffectiveProfileAllergens(
    profile,
    activeOverride
  );
  // If an override is active for a preference allergen, remove that exempted key
  // from prior context exclusions while keeping every other allergen strictly active.
  const exemptedSet = new Set(
    (profile.allergens || [])
      .map((a) => String(a).trim().toLowerCase())
      .filter((a) => !effectiveProfileAllergens.includes(a))
  );
  const keptCtxAllergens = (ctx.excludedAllergens || []).filter(
    (a) => !exemptedSet.has(String(a).trim().toLowerCase())
  );
  const mergedAllergens = [
    ...new Set([...keptCtxAllergens, ...effectiveProfileAllergens]),
  ];
  const isJain = profile.diet === "jain";
  const isVeg = profile.diet === "veg" || isJain;
  const isEggetarian = profile.diet === "eggetarian";
  const allowsNonVeg = profile.diet === "nonveg";

  return {
    ...ctx,
    tempAllergenOverride: activeOverride,
    wantsJain: Boolean(ctx.wantsJain || isJain),
    wantsVeg: Boolean(ctx.wantsVeg || isVeg),
    wantsEggetarian: Boolean(ctx.wantsEggetarian || isEggetarian),
    wantsNonVeg: allowsNonVeg ? Boolean(ctx.wantsNonVeg) : false,
    excludedAllergens: mergedAllergens,
  };
}

/**
 * Enforces profile diet & allergen constraints onto any parsed discovery intent
 * (even if the user wrote "clear filters", "nonveg", or omitted their allergy).
 */
function applyProfileToIntent(
  intent: ParsedFoodIntent,
  profile: UserProfile,
  activeOverride?: ConversationContext["tempAllergenOverride"]
): ParsedFoodIntent {
  const validOverride = isOverrideActive(activeOverride) ? activeOverride : null;
  const effectiveProfileAllergens = getEffectiveProfileAllergens(
    profile,
    validOverride
  );
  const exemptedSet = new Set(
    (profile.allergens || [])
      .map((a) => String(a).trim().toLowerCase())
      .filter((a) => !effectiveProfileAllergens.includes(a))
  );
  const keptIntentAllergens = intent.excludedAllergens.filter(
    (a) => !exemptedSet.has(String(a).trim().toLowerCase())
  );
  const excludedAllergens = [
    ...new Set([...keptIntentAllergens, ...effectiveProfileAllergens]),
  ];
  const isJain = profile.diet === "jain";
  const isVeg = profile.diet === "veg" || isJain;
  const isEggetarian = profile.diet === "eggetarian";
  const allowsNonVeg = profile.diet === "nonveg";

  return {
    ...intent,
    wantsJain: Boolean(intent.wantsJain || isJain),
    wantsVeg: Boolean(intent.wantsVeg || isVeg),
    wantsEggetarian: Boolean(intent.wantsEggetarian || isEggetarian),
    wantsNonVeg: allowsNonVeg ? Boolean(intent.wantsNonVeg) : false,
    excludedAllergens,
  };
}

function parseApprovedAmount(raw: string): number | null {
  const m = raw.match(
    /(?:₹|rs\.?\s*|inr\s*)?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\b/i
  );
  if (!m) return null;
  const val = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(val) && val > 0 ? val : null;
}

function pickLatestOrder(orders: Order[]): Order | null {
  if (!orders.length) return null;
  const sorted = [...orders].sort((a, b) => {
    const ta = a.createdAt ? Date.parse(a.createdAt) : NaN;
    const tb = b.createdAt ? Date.parse(b.createdAt) : NaN;
    if (Number.isFinite(ta) && Number.isFinite(tb)) return tb - ta;
    if (Number.isFinite(tb)) return 1;
    if (Number.isFinite(ta)) return -1;
    return 0;
  });
  return sorted[0];
}

export async function POST(req: NextRequest) {
  let body: GenieRequestBody;
  try {
    body = (await req.json()) as GenieRequestBody;
  } catch {
    return new Response(JSON.stringify({ message: "Invalid JSON body" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const originalMessage = String(body.message || "").trim();
  let message = originalMessage;
  const userId = String(body.userId || "").trim();
  const rawAuthHeader = req.headers.get("authorization") || "";
  const authMatch = rawAuthHeader.match(/^Bearer\s+(\S+)$/i);
  const authToken = authMatch ? authMatch[1] : undefined;
  const deliveryAddress = String(body.deliveryAddress || "").trim();
  const addressConfirmed = Boolean(body.addressConfirmed);
  const confirmationId = body.confirmationId ? String(body.confirmationId).trim() : undefined;

  const coordResult = parseCustomerCoordinates(body.customerLat, body.customerLng);
  if (coordResult.status === "invalid") {
    return new Response(JSON.stringify({ message: coordResult.message }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  const customerCoordsOverrideCheck: CustomerCoordinates | null =
    coordResult.status === "valid" ? coordResult.coords : null;
  void customerCoordsOverrideCheck;

  if (!message || !userId) {
    return new Response(JSON.stringify({ message: "message and userId are required." }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (!authToken) {
    return new Response(
      JSON.stringify({ message: "Authentication required. Please sign in to use Genie." }),
      {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }
    );
  }

  // Hydrate authenticated user profile (fail-safe: never assume no restrictions on failure).
  const profileResult = await fetchAuthenticatedProfile(authToken);
  if (!profileResult.ok) {
    return new Response(JSON.stringify({ message: profileResult.message }), {
      status: profileResult.status,
      headers: { "Content-Type": "application/json" },
    });
  }
  let authProfile = profileResult.user;
  const profileCoordsCheck = parseCustomerCoordinates(
    authProfile.delivery_lat,
    authProfile.delivery_lng
  );
  let customerCoords: CustomerCoordinates | null =
    coordResult.status === "valid"
      ? coordResult.coords
      : profileCoordsCheck.status === "valid"
        ? profileCoordsCheck.coords
        : null;
  // Keep `authenticatedCity` distinct so Healthy Food / Favourite Food use the confirmed
  // profile city and never silently fall back to Bengaluru, while general discovery honors
  // explicit UI city selector switches (`body.city`).
  const authenticatedCity = String(authProfile.city || "").trim();
  const city = String(body.city || authenticatedCity || "").trim();
  const rawPrevCtx = body.conversationContext || {};
  // Phase 4: Sanitize and bound untrusted client-supplied chat history.
  // Never overrides current message, auth, dietary restrictions, allergens, or confirmations.
  const safeHistory = sanitizeHistory(body.history);
  // Track recipient ("self" vs "other", e.g. "for my friend") across follow-up turns.
  const requestRecipientInfo = (() => {
    const rawRec = detectRecipient(originalMessage);
    if (rawRec.mentioned) return rawRec;
    // Allow Hinglish/Devanagari recipient switching ("Dost ke liye nahi, mere liye hai")
    if (/\bdost\s+ke\s+liye\s+nahi\b|\b(?:mere|khud)\s+ke?\s*liye\b|\bदोस्त\s+के\s+लिए\b|\bमेरे\s+लिए\b/i.test(originalMessage)) {
      const normalizedSelf = /\bdost\s+ke\s+liye\s+nahi\b|\bदोस्त\s+के\s+लिए\s+नहीं\b/i.test(originalMessage);
      if (normalizedSelf) return { mentioned: true, recipient: "self" as const, label: null };
      return detectRecipient(
        originalMessage
          .replace(/मेरे\s+दोस्त\s+के\s+लिए|दोस्त\s+के\s+लिए/gu, "for my friend")
          .replace(/\b(?:mere\s+)?dost\s+ke\s+liye\b/gi, "for my friend")
          .replace(/\b(?:mere|khud)\s+ke?\s*liye\b|\bमेरे\s+लिए\b/gi, "for me")
      );
    }
    return rawRec;
  })();
  const activeRecipient: "self" | "other" = requestRecipientInfo.mentioned
    ? requestRecipientInfo.recipient
    : rawPrevCtx.recipient || "self";
  const activeRecipientLabel: string | null = requestRecipientInfo.mentioned
    ? requestRecipientInfo.recipient === "other"
      ? requestRecipientInfo.label || "friend"
      : null
    : rawPrevCtx.recipient === "other"
      ? rawPrevCtx.recipientLabel || "friend"
      : null;
  const isForOther = activeRecipient === "other";
  const switchingToOther =
    requestRecipientInfo.mentioned &&
    requestRecipientInfo.recipient === "other" &&
    rawPrevCtx.recipient !== "other";
  const switchingToSelf =
    requestRecipientInfo.mentioned &&
    requestRecipientInfo.recipient === "self" &&
    rawPrevCtx.recipient === "other";
  const hadDairyPromptBeforeSwitch =
    switchingToSelf &&
    /\bdairy\b/i.test(String(rawPrevCtx.pendingQuestion || rawPrevCtx.foodQuery || ""));

  // Split previous session into isolated frames (`searchFrame`, `recipientFrame`, `pendingTx`, `lastResults`)
  // so recipient or city switches never leak stale state or pending confirmations.
  const prevState = splitConversationContext(rawPrevCtx);
  const prevContext: ConversationContext = isForOther
    ? flattenSessionState(
        switchingToOther
          ? applyRecipientSwitchToState(prevState, "other", activeRecipientLabel)
          : {
              ...prevState,
              recipientFrame: {
                recipient: "other",
                recipientLabel: activeRecipientLabel,
              },
            }
      )
    : switchingToSelf
      ? applyProfileToContext(
          flattenSessionState(applyRecipientSwitchToState(prevState, "self", null)),
          authProfile
        )
      : applyProfileToContext(
          flattenSessionState({
            ...prevState,
            recipientFrame: { recipient: "self", recipientLabel: null },
          }),
          authProfile
        );
  const activeRestaurantId = body.activeRestaurantId
    ? String(body.activeRestaurantId).trim().toUpperCase()
    : prevContext.activeRestaurantId
      ? String(prevContext.activeRestaurantId).trim().toUpperCase()
      : undefined;

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(formatEvent(event, data));
      };

      const traces: ToolTrace[] = [];
      let step = 0;

      async function invoke<T = Record<string, unknown>>(
        tool: string,
        args: Record<string, unknown>,
        summarizer: (data: T, isError: boolean) => string,
        options?: { cached?: boolean; timeoutMs?: number }
      ) {
        step += 1;
        const currentStep = step;
        const started = Date.now();
        send("tool_call", { step: currentStep, tool, args });
        try {
          const res = options?.cached
            ? await callMcpToolCached<T>(tool, args, { timeoutMs: options.timeoutMs, authToken })
            : await callMcpTool<T>(tool, args, { timeoutMs: options?.timeoutMs, authToken });
          const durationMs = Date.now() - started;
          const payloadFailed =
            Boolean(res.data) &&
            typeof res.data === "object" &&
            "success" in (res.data as Record<string, unknown>) &&
            (res.data as Record<string, unknown>).success === false;
          const failed = res.isError || payloadFailed;
          const baseSummary = summarizer(res.data, failed);
          const trace: ToolTrace = {
            step: currentStep,
            tool,
            args,
            status: failed ? "error" : "ok",
            durationMs,
            summary: res.fromCache ? `${baseSummary} (cached)` : baseSummary,
          };
          traces.push(trace);
          send("tool_result", trace);
          return { ...res, isError: failed };
        } catch (err) {
          const durationMs = Date.now() - started;
          const msg = err instanceof Error ? err.message : "MCP call failed";
          const trace: ToolTrace = {
            step: currentStep,
            tool,
            args,
            status: "error",
            durationMs,
            summary: msg,
          };
          traces.push(trace);
          send("tool_result", trace);
          throw err;
        }
      }

      async function streamReply(text: string) {
        const size = 28;
        for (let i = 0; i < text.length; i += size) {
          send("token", { text: text.slice(i, i + size) });
        }
      }

      async function loadRestaurantsCached(filter?: {
        city?: string;
        cuisine?: string;
      }): Promise<Restaurant[]> {
        const args: Record<string, unknown> = {};
        if (filter?.city) args.city = filter.city;
        if (filter?.cuisine) args.cuisine = filter.cuisine;
        const res = await invoke<{ restaurants?: Restaurant[]; message?: string }>(
          "search_restaurants",
          args,
          (d, err) =>
            err
              ? d.message || "Unable to fetch restaurants"
              : `Loaded ${d.restaurants?.length || 0} restaurant(s) from Twiggy API`,
          { cached: true }
        );
        if (res.isError) {
          throw new Error(res.data.message || "Unable to fetch restaurants from Commerce API.");
        }
        return res.data.restaurants || [];
      }

      /**
       * Shared city-wide dish discovery pipeline used by both standard searches
       * and single-city affirmative replies so filter/safety/ETA logic never drifts.
       */
      async function runCityWideSearch(
        rawIntent: ParsedFoodIntent,
        allRestaurants: Restaurant[]
      ): Promise<{
        reply: string;
        dishes: Dish[];
        restaurants: Restaurant[];
        suggestedCities: string[];
        nextContext: ConversationContext;
      }> {
        // When searching for a friend/other recipient, do NOT automatically apply the
        // authenticated user's personal diet or allergen restrictions during discovery.
        const intent = isForOther
          ? rawIntent
          : applyProfileToIntent(
              rawIntent,
              authProfile,
              prevContext.tempAllergenOverride
            );
        const hasSpecificFoodQuery = intent.foodTokens.length > 0;
        const hasAllergenFilter =
          intent.excludedAllergens.length > 0 || intent.includedAllergens.length > 0;
        const hasLocationConstraint =
          intent.maxDistanceKm !== undefined || intent.maxEtaMinutes !== undefined;

        if (hasLocationConstraint && !customerCoords) {
          const asked: string[] = [];
          if (intent.maxDistanceKm !== undefined) asked.push(`within ${intent.maxDistanceKm} km`);
          if (intent.maxEtaMinutes !== undefined) {
            asked.push(`delivery within ${intent.maxEtaMinutes} min`);
          }
          return {
            reply: `To filter dishes **${asked.join(" and ")}**, please set your delivery coordinates (latitude & longitude) using the **Delivery address** bar above. I never substitute a fabricated location.`,
            dishes: [],
            restaurants: [],
            suggestedCities: [],
            nextContext: buildContextFromIntent(intent, { activeRestaurantId: undefined }),
          };
        }

        const cityRestaurants = allRestaurants
          .filter(
            (r) => r.city.toLowerCase() === intent.targetCity.toLowerCase() && r.is_open
          )
          .map((r) => enrichRestaurantWithEta(r, customerCoords))
          .filter((r) => {
            if (intent.maxDistanceKm !== undefined) {
              if (typeof r.distance_km !== "number" || r.distance_km > intent.maxDistanceKm) {
                return false;
              }
            }
            if (intent.maxEtaMinutes !== undefined && customerCoords) {
              // Pre-prune restaurants where even 0 min prep time exceeds the ETA budget.
              if (
                r.delivery_available === false ||
                (typeof r.travel_minutes === "number" &&
                  r.travel_minutes > intent.maxEtaMinutes)
              ) {
                return false;
              }
            }
            return true;
          });

        const cuisineFiltered = intent.cuisine
          ? cityRestaurants.filter(
              (r) => r.cuisine.toLowerCase() === intent.cuisine!.toLowerCase()
            )
          : cityRestaurants;

        const otherCitiesWithCuisine = intent.cuisine
          ? [
              ...new Set(
                allRestaurants
                  .filter(
                    (r) =>
                      r.is_open &&
                      r.city.toLowerCase() !== intent.targetCity.toLowerCase() &&
                      r.cuisine.toLowerCase() === intent.cuisine!.toLowerCase()
                  )
                  .map((r) => r.city)
              ),
            ].sort()
          : [];

        const skipUnrelatedScan =
          Boolean(intent.cuisine) &&
          cuisineFiltered.length === 0 &&
          otherCitiesWithCuisine.length > 0 &&
          !hasLocationConstraint;

        const needsFullCityScan =
          hasSpecificFoodQuery || hasLocationConstraint || hasAllergenFilter || intentHasDishFilters(intent);

        const restaurantsToScan = skipUnrelatedScan
          ? []
          : cuisineFiltered.length > 0
            ? needsFullCityScan
              ? cuisineFiltered
              : cuisineFiltered.slice(0, 6)
            : hasSpecificFoodQuery || hasAllergenFilter
              ? cityRestaurants
              : [];

        let menuResults: Array<{ rest: Restaurant; dishes: Dish[] }> = [];
        let fastHandled = false;

        // Fast single-pass Commerce API dish search avoids fanning out get_menu to every restaurant.
        // Falls back transparently to bounded-parallel MCP get_menu if unavailable (e.g., 404).
        if (!skipUnrelatedScan && restaurantsToScan.length > 2) {
          const fast = await tryFastDishSearch(intent, customerCoords);
          if (fast) {
            fastHandled = true;
            const byRest = new Map<string, Dish[]>();
            for (const d of fast.dishes) {
              const bucket = byRest.get(d.restaurant_id);
              if (bucket) bucket.push(d);
              else byRest.set(d.restaurant_id, [d]);
            }
            const restPool = new Map(cityRestaurants.map((r) => [r.id, r]));
            menuResults = [...byRest.entries()]
              .map(([rid, ds]) => {
                const rest = restPool.get(rid);
                return rest ? { rest, dishes: ds } : null;
              })
              .filter((x): x is { rest: Restaurant; dishes: Dish[] } => x !== null);
          }
        }

        if (!fastHandled && !skipUnrelatedScan && restaurantsToScan.length > 0) {
          menuResults = await mapWithConcurrency(
            restaurantsToScan,
            MENU_SCAN_CONCURRENCY,
            async (rest) => {
              const menuRes = await invoke<{ restaurant?: string; dishes?: Dish[] }>(
                "get_menu",
                { restaurant_id: rest.id },
                (d) => `Loaded ${d.dishes?.length || 0} dishes from ${rest.name}`,
                { cached: true }
              );
              return { rest, dishes: menuRes.data.dishes || [] };
            }
          );
        }

        const collected: Dish[] = [];
        const matchedRestaurantIds = new Set<string>();
        let unknownAllergenCount = 0;
        let unknownIngredientCount = 0;
        let unverifiedVeganCount = 0;
        let outOfRangeCount = 0;

        for (const { rest, dishes: restDishes } of menuResults) {
          const result = filterAndEnrichDishes({
            rawDishes: restDishes,
            intent,
            restaurant: rest,
            customerCoords,
          });
          unknownAllergenCount += result.unknownAllergenCount;
          unknownIngredientCount += result.unknownIngredientCount;
          unverifiedVeganCount += result.unverifiedVeganCount;
          outOfRangeCount += result.outOfRangeCount;
          if (result.dishes.length > 0) {
            matchedRestaurantIds.add(rest.id);
            collected.push(...result.dishes);
          }
        }

        // Priority ranking after mandatory safety, preference, city, budget & hard ETA filters:
        // When real customer coordinates exist, rank deliverable dishes by ETA first, then rating.
        collected.sort((a, b) => {
          if (customerCoords) {
            const aDeliverable = a.delivery_available !== false && typeof a.estimated_eta_minutes === "number";
            const bDeliverable = b.delivery_available !== false && typeof b.estimated_eta_minutes === "number";
            if (aDeliverable !== bDeliverable) return aDeliverable ? -1 : 1;
            if (aDeliverable && bDeliverable) {
              const etaDiff = (a.estimated_eta_minutes as number) - (b.estimated_eta_minutes as number);
              if (etaDiff !== 0) return etaDiff;
            }
          }
          return (b.rating ?? 0) - (a.rating ?? 0);
        });
        const dedupedDishes = dedupeDishesById(collected);
        const matchedRestaurants = cityRestaurants
          .filter((r) => matchedRestaurantIds.has(r.id))
          .slice(0, 6);

        const filtersApplied = formatAppliedFilters(intent);
        const includeTagNote =
          intent.includedAllergens.length > 0
            ? `\n\n*Dataset limitation:* Matched using \`dish.allergens\` tags (**${intent.includedAllergens.join(", ")}**). Our menu dataset does **not** include a complete ingredient list, so untagged dishes may still contain trace ingredients.`
            : "";
        const unknownNote =
          buildUnknownAllergenNote(unknownAllergenCount, intent.excludedAllergens) +
          buildDietaryLimitationsNote({
            unverifiedVeganCount,
            unknownIngredientCount,
            excludedIngredients: intent.excludedIngredients,
          }) +
          includeTagNote;
        const rangeNotice =
          customerCoords &&
          dedupedDishes.length > 0 &&
          outOfRangeCount >= dedupedDishes.length
            ? `\n\n*Location notice:* Your confirmed delivery coordinates exceed the ${MAX_DELIVERABLE_DISTANCE_KM} km local delivery range for these **${intent.targetCity}** restaurants — update your delivery address to see accurate ETAs.`
            : "";

        if (dedupedDishes.length > 0) {
          const label = filtersApplied.length ? ` matching ${filtersApplied.join(", ")}` : "";
          const hasSpiceQuery =
            intent.wantsSpicy ||
            intent.minSpiceLevel !== undefined ||
            intent.maxSpiceLevel !== undefined ||
            intent.spiceLevel !== undefined;
          let dishHighlights = "";
          if (hasSpiceQuery) {
            // Highlight up to 6 dishes prioritized across distinct restaurants first.
            const picked: Dish[] = [];
            const seenRests = new Set<string>();
            for (const d of dedupedDishes) {
              if (!seenRests.has(d.restaurant_id)) {
                seenRests.add(d.restaurant_id);
                picked.push(d);
                if (picked.length >= 6) break;
              }
            }
            for (const d of dedupedDishes) {
              if (picked.length >= 6) break;
              if (!picked.some((p) => p.id === d.id)) picked.push(d);
            }
            const lines = picked.map((d) => {
              const eta = estimateDeliveryMinutes(
                d.prep_minutes,
                d.distance_km,
                d.estimated_eta_minutes,
                d.delivery_available
              );
              const spice =
                typeof d.spice_level === "number" ? `${d.spice_level}/5` : "N/A";
              const rating =
                typeof d.rating === "number" ? `${d.rating.toFixed(1)} ★` : "N/A";
              return `- **${d.name}** — ${d.restaurantName || d.restaurant_id} · ₹${d.price} · Spice ${spice} · ETA ${eta} · ${rating}`;
            });
            dishHighlights = `\n\n${lines.join("\n")}`;
          }
          return {
            reply: `I found **${dedupedDishes.length}** dish${dedupedDishes.length === 1 ? "" : "es"}${label} across **${matchedRestaurantIds.size}** restaurant${matchedRestaurantIds.size === 1 ? "" : "s"} in **${intent.targetCity}**.${dishHighlights}\n\nSelect any item below to add it to your cart.${unknownNote}${rangeNotice}`,
            dishes: dedupedDishes,
            restaurants: matchedRestaurants,
            suggestedCities: [],
            nextContext: buildContextFromIntent(intent, {
              activeRestaurantId: undefined,
              lastDishIds: dedupedDishes.slice(0, 20).map((d) => d.id),
              lastRestaurantIds: matchedRestaurants.map((r) => r.id),
            }),
          };
        }

        if (dedupedDishes.length === 0 && intent.maxEtaMinutes !== undefined) {
          const extraFilters = formatAppliedFilters({
            ...intent,
            foodQuery: "",
            cuisine: intent.foodQuery ? undefined : intent.cuisine,
            maxEtaMinutes: undefined,
          });
          const extraText = extraFilters.length
            ? ` matching ${extraFilters.join(", ")}`
            : "";
          const dishTitle = intent.foodQuery ? formatDishTitle(intent.foodQuery) : "";
          const etaReply = dishTitle
            ? `Sorry, I couldn't find ${dishTitle} available within ${intent.maxEtaMinutes} minutes${extraText}.`
            : `Sorry, I couldn't find any dishes${extraText} available within ${intent.maxEtaMinutes} minutes in **${intent.targetCity}**.`;
          return {
            reply: etaReply,
            dishes: [],
            restaurants: [],
            suggestedCities: [],
            nextContext: buildContextFromIntent(intent, {
              activeRestaurantId: undefined,
              lastDishIds: [],
              lastRestaurantIds: [],
            }),
          };
        }

        if (otherCitiesWithCuisine.length > 0) {
          const itemLabel = intent.foodQuery || intent.cuisine || "matching";
          const cityList = otherCitiesWithCuisine.map((c) => `**${c}**`).join(", ");
          const suggestCity = otherCitiesWithCuisine[0];
          const samplePrompt = intent.foodQuery
            ? `${intent.wantsVeg ? "veg " : ""}${intent.wantsSpicy ? "spicy " : ""}${intent.foodQuery}${intent.maxPrice ? ` under ${intent.maxPrice}` : ""} in ${suggestCity}`
            : `${intent.cuisine} in ${suggestCity}`;
          return {
            reply: `Sorry, I couldn't find any ${itemLabel} dishes in **${intent.targetCity}**. However, **${intent.cuisine}** restaurants are currently open in ${cityList}. Would you like me to search another city (for example, **"${samplePrompt}"**)?`,
            dishes: [],
            restaurants: [],
            suggestedCities: otherCitiesWithCuisine,
            nextContext: buildContextFromIntent(intent, {
              activeRestaurantId: undefined,
              pendingAction: "choose_alternative_city",
              pendingQuestion: "Would you like me to search another city?",
              suggestedCities: otherCitiesWithCuisine,
              lastDishIds: [],
              lastRestaurantIds: [],
            }),
          };
        }

        const notFoundReply = intent.foodQuery
          ? `Sorry, I couldn't find any ${intent.foodQuery} dishes${filtersApplied.length > 1 ? ` matching ${filtersApplied.slice(1).join(", ")}` : ""} in the available restaurants. Try another food item or adjust your filters.`
          : `Sorry, I couldn't find any dishes matching ${filtersApplied.join(", ") || "your request"} in ${intent.targetCity}. Try another food item or adjust your filters.`;

        return {
          reply: notFoundReply,
          dishes: [],
          restaurants: [],
          suggestedCities: [],
          nextContext: buildContextFromIntent(intent, {
            activeRestaurantId: undefined,
            lastDishIds: [],
            lastRestaurantIds: [],
          }),
        };
      }

      function getBaseDishName(name: string): string {
        return name
          .replace(/\s*\((?:Regular|Large|Special|Combo|Coastal)\)\s*$/i, "")
          .trim();
      }

      /**
       * Searches each requested food item separately using the existing city-wide
       * search flow (preserving M1-M6 profile/allergen/diet/ETA guardrails).
       * Never combines unrelated dish names into one invented dish query.
       */
      async function runMultiFoodSearch(
        foodItems: string[],
        baseIntent: ParsedFoodIntent,
        allRestaurants: Restaurant[]
      ): Promise<{
        reply: string;
        dishes: Dish[];
        restaurants: Restaurant[];
        suggestedCities: string[];
        nextContext: ConversationContext;
      }> {
        const enforcedBase = applyProfileToIntent(
          baseIntent,
          authProfile,
          prevContext.tempAllergenOverride
        );
        const sections: string[] = [];
        const allDishes: Dish[] = [];
        const allMatchedRestaurants: Restaurant[] = [];
        const suggestedCitySet = new Set<string>();
        const broadPrompts: string[] = [];

        for (const item of foodItems) {
          const itemParsed = parseFoodIntent(item, enforcedBase.targetCity);
          const itemIntent: ParsedFoodIntent = {
            ...enforcedBase,
            rawMessage: item,
            foodQuery: itemParsed.foodQuery || item,
            foodTokens: itemParsed.foodTokens,
            foodItems: [],
            cuisine: isBroadCrossCuisineFoodQuery(item)
              ? undefined
              : itemParsed.cuisine,
            variant: itemParsed.variant ?? enforcedBase.variant,
          };

          const res = await runCityWideSearch(itemIntent, allRestaurants);
          for (const c of res.suggestedCities) suggestedCitySet.add(c);
          allDishes.push(...res.dishes);
          allMatchedRestaurants.push(...res.restaurants);

          const label = item.charAt(0).toUpperCase() + item.slice(1);
          if (res.dishes.length > 0) {
            const baseNames = [
              ...new Set(res.dishes.map((d) => getBaseDishName(d.name))),
            ].sort();
            if (baseNames.length >= 2) {
              const sample = baseNames.slice(0, 6).map((n) => `**${n}**`).join(", ");
              const extra = baseNames.length > 6 ? ` (+${baseNames.length - 6} more)` : "";
              sections.push(
                `- **${label}:** Found **${res.dishes.length}** matching dish${res.dishes.length === 1 ? "" : "es"} across ${sample}${extra}.`
              );
              broadPrompts.push(label);
            } else {
              sections.push(
                `- **${label}:** Found **${res.dishes.length}** option${res.dishes.length === 1 ? "" : "s"} for **${baseNames[0]}**.`
              );
            }
          } else {
            const cityHint =
              res.suggestedCities.length > 0
                ? ` Available in ${res.suggestedCities.map((c) => `**${c}**`).join(", ")}.`
                : "";
            sections.push(
              `- **${label}:** No matching dishes found in **${enforcedBase.targetCity}** with your current filters/profile.${cityHint}`
            );
          }
        }

        const dedupedDishes = dedupeDishesById(allDishes);
        const dedupedRestMap = new Map<string, Restaurant>();
        for (const r of allMatchedRestaurants) {
          if (!dedupedRestMap.has(r.id)) dedupedRestMap.set(r.id, r);
        }
        const dedupedRestaurants = [...dedupedRestMap.values()].slice(0, 6);
        const filterSummary = formatAppliedFilters({
          ...enforcedBase,
          foodQuery: "",
          foodTokens: [],
          cuisine: undefined,
        });
        const filterSuffix = filterSummary.length
          ? ` (with ${filterSummary.join(", ")})`
          : "";
        const heading =
          dedupedDishes.length > 0
            ? `I searched each food item separately in **${enforcedBase.targetCity}**${filterSuffix}:`
            : `I searched each food item separately in **${enforcedBase.targetCity}**${filterSuffix}, but couldn't find matching dishes:`;
        const clarifyLine =
          broadPrompts.length > 0
            ? `\n\nMultiple dish varieties matched **${broadPrompts.join(" and ")}**. Which specific dish would you like to pick? You can also select any item below to add it to your cart.`
            : dedupedDishes.length > 0
              ? "\n\nSelect any item below to add it to your cart."
              : "\n\nTry another food item, city, or adjust your filters.";

        const suggestedCities = [...suggestedCitySet].sort();
        const contextPatch = buildContextFromIntent(
          {
            ...enforcedBase,
            foodQuery: "",
            foodTokens: [],
            foodItems: [],
            cuisine: undefined,
          },
          {
            activeRestaurantId: undefined,
            lastDishIds: dedupedDishes.slice(0, 20).map((d) => d.id),
            lastRestaurantIds: dedupedRestaurants.map((r) => r.id),
            suggestedCities,
            pendingAction:
              broadPrompts.length > 0
                ? "clarify_request"
                : suggestedCities.length > 0 && dedupedDishes.length === 0
                  ? "choose_alternative_city"
                  : null,
            pendingQuestion:
              broadPrompts.length > 0
                ? `Which specific ${broadPrompts.join(" / ").toLowerCase()} dish would you like?`
                : null,
          }
        );

        return {
          reply: `${heading}\n${sections.join("\n")}${clarifyLine}`,
          dishes: dedupedDishes,
          restaurants: dedupedRestaurants,
          suggestedCities,
          nextContext: contextPatch,
        };
      }

      async function lookupMenuById(restaurantId: string, rawMsg: string) {
        const menuRes = await invoke<{
          success?: boolean;
          restaurant?: string;
          count?: number;
          dishes?: Dish[];
          message?: string;
        }>(
          "get_menu",
          { restaurant_id: restaurantId },
          (d, err) =>
            err
              ? d.message || `Unable to load menu for ${restaurantId}`
              : `Loaded ${d.dishes?.length ?? 0} dish(es) from ${d.restaurant || restaurantId}`,
          { cached: true }
        );

        if (menuRes.isError) {
          const errMsg = menuRes.data.message || "Unable to retrieve menu.";
          const isNotFound = /not found/i.test(errMsg);
          return {
            reply: isNotFound
              ? `Sorry, restaurant **${restaurantId}** was not found in the available restaurants.`
              : `Unable to retrieve menu for **${restaurantId}**: ${errMsg}`,
            dishes: [] as Dish[],
            restaurants: [] as Restaurant[],
            activeRestaurant: null as Restaurant | null,
          };
        }

        const restName = menuRes.data.restaurant || restaurantId;
        const rawDishes = Array.isArray(menuRes.data.dishes) ? menuRes.data.dishes : [];

        // Best-effort cached metadata enrichment (does not fail menu display if unavailable)
        let meta: Restaurant | null = null;
        try {
          const restRes = await callMcpToolCached<{
            success?: boolean;
            restaurants?: Restaurant[];
          }>("search_restaurants", {}, { timeoutMs: 3000, authToken });
          if (
            !restRes.isError &&
            restRes.data.success !== false &&
            Array.isArray(restRes.data.restaurants)
          ) {
            meta =
              restRes.data.restaurants.find(
                (r) => r.id.toUpperCase() === restaurantId.toUpperCase()
              ) || null;
          }
        } catch {
          meta = null;
        }

        const enrichedMeta = meta ? enrichRestaurantWithEta(meta, customerCoords) : null;
        const summary = enrichedMeta
          ? describeRestaurant(enrichedMeta, deliveryAddress)
          : `**${restName}** (${restaurantId})`;

        if (rawDishes.length === 0) {
          return {
            reply: `${summary}\n\nThis restaurant exists, but it currently has no dishes listed on its menu.`,
            dishes: [] as Dish[],
            restaurants: enrichedMeta ? [enrichedMeta] : [],
            activeRestaurant: enrichedMeta,
          };
        }

        const fallbackRest: Restaurant = enrichedMeta || {
          id: restaurantId,
          name: restName,
          city: "",
          cuisine: "",
          lat: NaN,
          lng: NaN,
          is_open: true,
        };

        const switchingRestaurant =
          Boolean(prevContext.activeRestaurantId) &&
          prevContext.activeRestaurantId!.toUpperCase() !== restaurantId.toUpperCase();
        const cleanedForDish = stripRestaurantMention(rawMsg, fallbackRest);
        const rawIntent = parseFoodIntent(cleanedForDish, fallbackRest.city || city);
        const intent = applyProfileToIntent(
          mergeIntentWithContext(rawIntent, prevContext, cleanedForDish, {
            switchingRestaurant,
          }),
          authProfile,
          prevContext.tempAllergenOverride
        );

        const needsCoords =
          intent.maxDistanceKm !== undefined || intent.maxEtaMinutes !== undefined;
        if (needsCoords && !customerCoords) {
          return {
            reply: `${summary}\n\nTo filter by distance or delivery ETA, please set your delivery coordinates (latitude & longitude) using the **Delivery location** bar above.`,
            dishes: [] as Dish[],
            restaurants: enrichedMeta ? [enrichedMeta] : [],
            activeRestaurant: enrichedMeta,
            contextPatch: buildContextFromIntent(intent, {
              city: fallbackRest.city || city,
              activeRestaurantId: restaurantId,
            }),
          };
        }

        const hasFilters = intentHasDishFilters(intent);
        let formattedDishes: Dish[];
        let unknownNote = "";

        if (hasFilters) {
          const result = filterAndEnrichDishes({
            rawDishes,
            intent,
            restaurant: fallbackRest,
            customerCoords,
          });
          formattedDishes = result.dishes;
          unknownNote =
            buildUnknownAllergenNote(
              result.unknownAllergenCount,
              intent.excludedAllergens
            ) +
            buildDietaryLimitationsNote({
              unverifiedVeganCount: result.unverifiedVeganCount,
              unknownIngredientCount: result.unknownIngredientCount,
              excludedIngredients: intent.excludedIngredients,
            });
        } else {
          formattedDishes = dedupeDishesById(rawDishes).map((d) =>
            enrichDishWithEta(
              {
                ...d,
                restaurantName: restName,
                cuisine: enrichedMeta?.cuisine || d.cuisine,
              },
              enrichedMeta,
              customerCoords
            )
          );
        }

        const filterLabels = formatAppliedFilters(intent);
        const filterText = filterLabels.length ? ` matching ${filterLabels.join(", ")}` : "";
        const note = formattedDishes.length
          ? `Here ${formattedDishes.length === 1 ? "is" : "are"} **${formattedDishes.length}** ${hasFilters ? "matching " : ""}dish${formattedDishes.length === 1 ? "" : "es"}${hasFilters ? filterText : ""} from **${restName}**. Select any item below to add it to your cart.${unknownNote}`
          : intent.foodQuery
            ? `Sorry, I couldn't find any **${intent.foodQuery}** dishes${filterLabels.length > 1 ? ` matching ${filterLabels.slice(1).join(", ")}` : ""} at **${restName}**. Ask **"Menu for ${restaurantId}"** to see its full menu.`
            : `**${restName}** has ${rawDishes.length} dishes, but none matched your extra filters${filterText}. Ask **"Menu for ${restaurantId}"** to see the full menu.`;

        return {
          reply: `${summary}\n\n${note}`,
          dishes: formattedDishes,
          restaurants: enrichedMeta ? [enrichedMeta] : [],
          activeRestaurant: enrichedMeta,
          contextPatch: buildContextFromIntent(intent, {
            city: fallbackRest.city || city,
            activeRestaurantId: restaurantId,
            lastDishIds: formattedDishes.slice(0, 20).map((d) => d.id),
            lastRestaurantIds: [restaurantId],
          }),
        };
      }

      async function answerForRestaurant(
        target: Restaurant,
        rawMsg: string,
        includeMenu: boolean
      ) {
        const switchingRestaurant =
          Boolean(prevContext.activeRestaurantId) &&
          prevContext.activeRestaurantId!.toUpperCase() !== target.id.toUpperCase();
        const cleanedForDish = stripRestaurantMention(rawMsg, target);
        const rawIntent = parseFoodIntent(cleanedForDish, target.city);
        const intent = applyProfileToIntent(
          mergeIntentWithContext(rawIntent, prevContext, cleanedForDish, {
            switchingRestaurant,
          }),
          authProfile,
          prevContext.tempAllergenOverride
        );
        const enrichedTarget = enrichRestaurantWithEta(target, customerCoords);
        const needsCoords =
          intent.maxDistanceKm !== undefined || intent.maxEtaMinutes !== undefined;
        if (needsCoords && !customerCoords) {
          return {
            reply: `${describeRestaurant(enrichedTarget, deliveryAddress)}\n\nPlease set your delivery coordinates (latitude & longitude) above so I can filter by distance or delivery ETA accurately.`,
            dishes: [] as Dish[],
            restaurants: [enrichedTarget],
            activeRestaurant: enrichedTarget,
            contextPatch: buildContextFromIntent(intent, {
              city: enrichedTarget.city,
              activeRestaurantId: enrichedTarget.id,
            }),
          };
        }

        const menuRes = await invoke<{ restaurant?: string; dishes?: Dish[]; message?: string }>(
          "get_menu",
          { restaurant_id: target.id },
          (d, err) =>
            err
              ? d.message || "Menu unavailable"
              : `Loaded ${d.dishes?.length || 0} dishes from ${target.name}`,
          { cached: true }
        );

        const allDishes = menuRes.data.dishes || [];
        const hasFilters = intentHasDishFilters(intent);
        const summary = describeRestaurant(enrichedTarget, deliveryAddress);

        // When the user asked for a specific dish OR applied filters, NEVER fall back to the full menu!
        if (hasFilters) {
          const result = filterAndEnrichDishes({
            rawDishes: allDishes,
            intent,
            restaurant: enrichedTarget,
            customerCoords,
          });
          const appliedLabels = formatAppliedFilters(intent);
          const filterText = appliedLabels.length ? ` matching ${appliedLabels.join(", ")}` : "";
          const unknownNote =
            buildUnknownAllergenNote(
              result.unknownAllergenCount,
              intent.excludedAllergens
            ) +
            buildDietaryLimitationsNote({
              unverifiedVeganCount: result.unverifiedVeganCount,
              unknownIngredientCount: result.unknownIngredientCount,
              excludedIngredients: intent.excludedIngredients,
            });
          if (result.dishes.length === 0) {
            const dishTitle = intent.foodQuery ? formatDishTitle(intent.foodQuery) : "";
            const noMatchNote =
              dishTitle && intent.maxEtaMinutes !== undefined
                ? `Sorry, I couldn't find ${dishTitle} available within ${intent.maxEtaMinutes} minutes at **${enrichedTarget.name}**.`
                : `Sorry, I couldn't find any dishes${filterText} at **${enrichedTarget.name}**. Ask **"Show menu for ${enrichedTarget.name}"** to browse all available dishes.`;
            // Never return a restaurant as a successful match when it does not serve the requested dish / meet ETA!
            return {
              reply: noMatchNote,
              dishes: [],
              restaurants: [],
              activeRestaurant: null,
              contextPatch: buildContextFromIntent(intent, {
                city: enrichedTarget.city,
                activeRestaurantId: undefined,
                lastDishIds: [],
                lastRestaurantIds: [],
              }),
            };
          }
          const menuNote = `Here ${result.dishes.length === 1 ? "is" : "are"} **${result.dishes.length}** dish${result.dishes.length === 1 ? "" : "es"}${filterText} from **${enrichedTarget.name}**. Select any item below to add it to your cart.${unknownNote}`;
          return {
            reply: `${summary}\n\n${menuNote}`,
            dishes: result.dishes,
            restaurants: [enrichedTarget],
            activeRestaurant: enrichedTarget,
            contextPatch: buildContextFromIntent(intent, {
              city: enrichedTarget.city,
              activeRestaurantId: enrichedTarget.id,
              lastDishIds: result.dishes.slice(0, 20).map((d) => d.id),
              lastRestaurantIds: [enrichedTarget.id],
            }),
          };
        }

        const fullMenu = dedupeDishesById(allDishes).map((d) =>
          enrichDishWithEta(
            {
              ...d,
              restaurantName: enrichedTarget.name,
              cuisine: enrichedTarget.cuisine,
            },
            enrichedTarget,
            customerCoords
          )
        );

        if (includeMenu) {
          return {
            reply: `${summary}\n\nHere are **${fullMenu.length}** dishes from **${enrichedTarget.name}**. You can add any item straight to your cart below.`,
            dishes: fullMenu,
            restaurants: [enrichedTarget],
            activeRestaurant: enrichedTarget,
            contextPatch: buildContextFromIntent(intent, {
              city: enrichedTarget.city,
              activeRestaurantId: enrichedTarget.id,
              lastDishIds: fullMenu.slice(0, 20).map((d) => d.id),
              lastRestaurantIds: [enrichedTarget.id],
            }),
          };
        }

        const followUpPrompt = enrichedTarget.is_open
          ? `Ask **"Show menu for ${enrichedTarget.name}"**, **"vegetarian dishes"**, **"opening hours"**, or tap any dish card below to add it to your cart.`
          : `Note: **${enrichedTarget.name}** is currently closed, so orders cannot be placed right now. You can still preview its menu below.`;

        return {
          reply: `${summary}\n\n${followUpPrompt}`,
          dishes: fullMenu,
          restaurants: [enrichedTarget],
          activeRestaurant: enrichedTarget,
          contextPatch: buildContextFromIntent(intent, {
            city: enrichedTarget.city,
            activeRestaurantId: enrichedTarget.id,
            lastDishIds: fullMenu.slice(0, 20).map((d) => d.id),
            lastRestaurantIds: [enrichedTarget.id],
          }),
        };
      }

      try {
        const lower = originalMessage.toLowerCase();
        let reply = "";
        let spellNotice: string | null = null;
        let dishes: Dish[] = [];
        let restaurants: Restaurant[] = [];
        let activeRestaurant: Restaurant | null = null;
        let locationData: RestaurantLocationData | null = null;
        let savedDeliveryCoords: CustomerCoordinates | null = null;
        let cartUpdated = false;
        let updatedCartItems: CartItem[] | null = null;
        let preview: OrderPreview | null = null;
        let previewCleared = false;
        let order: Order | null = null;
        let nextContext: ConversationContext = { ...prevContext };
        let suggestedCities: string[] = [];

        // 00. SET_DELIVERY_LOCATION (runs BEFORE spelling correction, food discovery & dish matching!)
        const deliveryLocationCmd = parseSetDeliveryLocationCommand(originalMessage);
        if (deliveryLocationCmd.matched) {
          const locRes = await handleSetDeliveryLocation({
            cmd: deliveryLocationCmd,
            commerceApiUrl: COMMERCE_API_URL,
            authToken,
            authProfile,
            fallbackCity: city,
            prevContext,
            activeRestaurantId,
            lastRestaurantIds: prevContext.lastRestaurantIds,
            preferredCity: prevContext.city || city,
            loadRestaurants: () => loadRestaurantsCached(),
            matchRestaurantsByName,
            shouldAutoSelectRestaurant,
          });
          reply = locRes.reply;
          authProfile = locRes.updatedProfile;
          if (locRes.savedCoords) {
            customerCoords = locRes.savedCoords;
            savedDeliveryCoords = locRes.savedCoords;
          }
          nextContext = locRes.nextContext;

          if (savedDeliveryCoords) send("delivery_coords", savedDeliveryCoords);
          send("context", { context: nextContext });
          await streamReply(reply);
          send("done", {
            message: reply,
            toolTraces: traces,
            dishes: [],
            restaurants: [],
            activeRestaurant: null,
            location: null,
            deliveryCoords: savedDeliveryCoords,
            preview: null,
            previewCleared: false,
            order: null,
            suggestedCities: [],
            context: nextContext,
          });
          return;
        }

        // 00b. TEMPORARY_ALLERGEN_OVERRIDE (safety-first: allergy vs preference check BEFORE food discovery!)
        const clearTempOverrideOnServer = async () => {
          try {
            await fetch(`${COMMERCE_API_URL}/api/auth/me/allergen-overrides`, {
              method: "DELETE",
              headers: { Authorization: `Bearer ${authToken}` },
              signal: AbortSignal.timeout(8000),
            });
          } catch {
            // Best-effort revocation; backend TTL also expires temporary overrides.
          }
        };

        const overrideCmd = parseTemporaryAllergenOverride(originalMessage);
        const isPendingClassify =
          prevContext.pendingAction === "clarify_allergen_classification" &&
          Boolean(prevContext.pendingOverrideAllergens?.length);
        const isPendingOverrideConfirm =
          prevContext.pendingAction === "confirm_allergen_override" &&
          Boolean(prevContext.pendingOverrideAllergens?.length);

        if (isPendingClassify || isPendingOverrideConfirm || overrideCmd.matched) {
          let handledOverride = false;

          if (isPendingClassify) {
            const targetKeys = prevContext.pendingOverrideAllergens!;
            if (isNegativeReply(originalMessage) || /\b(cancel|keep|never\s*mind)\b/i.test(lower)) {
              reply = `Okay — I kept **${targetKeys.join(", ")}** strictly restricted. Your saved profile was not changed.`;
              nextContext = {
                ...prevContext,
                pendingAction: null,
                pendingOverrideAllergens: undefined,
                pendingQuestion: null,
              };
              handledOverride = true;
            } else if (/\b(medical|allergy|allergic)\b/i.test(lower) && !/\bpreference\b/i.test(lower)) {
              const classificationsPatch: Record<string, "allergy"> = {};
              for (const k of targetKeys) classificationsPatch[k] = "allergy";
              try {
                const pRes = await fetch(`${COMMERCE_API_URL}/api/auth/me`, {
                  method: "PATCH",
                  headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${authToken}`,
                  },
                  body: JSON.stringify({ allergen_classifications: classificationsPatch }),
                  signal: AbortSignal.timeout(8000),
                });
                const pJson = (await pRes.json().catch(() => ({}))) as { success?: boolean; user?: UserProfile };
                if (pRes.ok && pJson.success && pJson.user) {
                  authProfile = pJson.user;
                }
              } catch {
                // Keep hard refusal regardless of classification persistence error.
              }
              reply = `Understood — **${targetKeys.join(", ")}** is a **medical allergy**. For your safety, medical allergies can **never** be bypassed through chat. All of your saved restrictions remain strictly enforced.`;
              nextContext = applyProfileToContext(
                {
                  ...prevContext,
                  tempAllergenOverride: null,
                  pendingAction: null,
                  pendingOverrideAllergens: undefined,
                  pendingQuestion: null,
                },
                authProfile
              );
              handledOverride = true;
            } else if (/\bpreference\b/i.test(lower)) {
              const classificationsPatch: Record<string, "preference"> = {};
              for (const k of targetKeys) classificationsPatch[k] = "preference";
              const pRes = await fetch(`${COMMERCE_API_URL}/api/auth/me`, {
                method: "PATCH",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${authToken}`,
                },
                body: JSON.stringify({ allergen_classifications: classificationsPatch }),
                signal: AbortSignal.timeout(8000),
              });
              const pJson = (await pRes.json().catch(() => ({}))) as {
                success?: boolean;
                message?: string;
                user?: UserProfile;
              };
              if (!pRes.ok || !pJson.success || !pJson.user) {
                reply = `I could **not** update that classification: ${pJson.message || `HTTP ${pRes.status}`}. All saved restrictions remain strictly active.`;
                nextContext = {
                  ...prevContext,
                  pendingAction: null,
                  pendingOverrideAllergens: undefined,
                  pendingQuestion: null,
                };
              } else {
                authProfile = pJson.user;
                const remaining = (authProfile.allergens || []).filter(
                  (a) => !targetKeys.includes(String(a).toLowerCase())
                );
                const keptNote = remaining.length
                  ? ` Other restrictions (**${remaining.join(", ")}**) will remain strictly active.`
                  : "";
                reply = `Got it — saved **${targetKeys.join(", ")}** as a food preference (your saved profile restriction list was **not** removed).\n\nWould you like to apply a **temporary one-order exception** for **${targetKeys.join(", ")}**?${keptNote}\n\nReply **"Yes"** to confirm for this order only or **"No"** to keep it restricted.`;
                nextContext = {
                  ...prevContext,
                  pendingAction: "confirm_allergen_override",
                  pendingOverrideAllergens: targetKeys,
                  pendingQuestion: `Confirm one-order preference exception for ${targetKeys.join(", ")}?`,
                };
              }
              handledOverride = true;
            }
          } else if (isPendingOverrideConfirm) {
            const targetKeys = prevContext.pendingOverrideAllergens!;
            if (isNegativeReply(originalMessage) || /\b(no|nope|cancel|keep|don'?t)\b/i.test(lower)) {
              reply = `Okay — I cancelled the temporary exception. All saved restrictions (**${(authProfile.allergens || []).join(", ") || "none"}**) remain active.`;
              nextContext = {
                ...prevContext,
                pendingAction: null,
                pendingOverrideAllergens: undefined,
                pendingQuestion: null,
              };
              handledOverride = true;
            } else if (isAffirmativeReply(originalMessage) || /\b(yes|confirm|approve|go\s+ahead)\b/i.test(lower)) {
              const ovRes = await fetch(`${COMMERCE_API_URL}/api/auth/me/allergen-overrides`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${authToken}`,
                },
                body: JSON.stringify({ allergens: targetKeys }),
                signal: AbortSignal.timeout(8000),
              });
              const ovJson = (await ovRes.json().catch(() => ({}))) as {
                success?: boolean;
                message?: string;
                override?: {
                  override_id: string;
                  allowed_allergens: string[];
                  expires_at: string;
                };
              };
              if (!ovRes.ok || !ovJson.success || !ovJson.override) {
                reply = `I could **not** apply a temporary exception: ${ovJson.message || `HTTP ${ovRes.status}`}. All saved restrictions remain active.`;
                nextContext = {
                  ...prevContext,
                  pendingAction: null,
                  pendingOverrideAllergens: undefined,
                  pendingQuestion: null,
                };
              } else {
                const tempState = {
                  overrideId: ovJson.override.override_id,
                  allowedAllergens: ovJson.override.allowed_allergens,
                  expiresAt: ovJson.override.expires_at,
                };
                const remaining = getEffectiveProfileAllergens(authProfile, tempState);
                reply = `Temporary one-order preference exception enabled for **${tempState.allowedAllergens.join(", ")}** (expires automatically or after this order is placed).\n\n- **Saved profile allergens:** unchanged (**${(authProfile.allergens || []).join(", ")}**).\n- **Still strictly enforced:** **${remaining.length ? remaining.join(", ") : "none"}**.`;
                nextContext = applyProfileToContext(
                  {
                    ...prevContext,
                    tempAllergenOverride: tempState,
                    pendingAction: null,
                    pendingOverrideAllergens: undefined,
                    pendingQuestion: null,
                  },
                  authProfile
                );
              }
              handledOverride = true;
            }
          } else if (overrideCmd.matched && overrideCmd.action === "cancel") {
            await clearTempOverrideOnServer();
            reply = `Temporary preference override cancelled. All saved restrictions (**${(authProfile.allergens || []).join(", ") || "none"}**) are restored and active.`;
            nextContext = applyProfileToContext(
              {
                ...prevContext,
                tempAllergenOverride: null,
                excludedAllergens: authProfile.allergens || [],
                pendingAction: null,
                pendingOverrideAllergens: undefined,
                pendingQuestion: null,
              },
              authProfile
            );
            handledOverride = true;
          } else if (overrideCmd.matched && overrideCmd.action === "request") {
            const savedList = (authProfile.allergens || []).map((a) =>
              String(a).trim().toLowerCase()
            );
            const matchedSaved = overrideCmd.allergens.filter((a) =>
              savedList.includes(a)
            );
            if (matchedSaved.length === 0) {
              reply = `**${overrideCmd.allergens.join(", ")}** is not restricted on your saved profile, so dishes containing it are already allowed (while your active restrictions remain enforced).`;
            } else {
              const clsMap = authProfile.allergen_classifications || {};
              const medical = matchedSaved.filter((a) => clsMap[a] === "allergy");
              const unknown = matchedSaved.filter(
                (a) => clsMap[a] !== "allergy" && clsMap[a] !== "preference"
              );
              if (medical.length > 0) {
                reply = `For your safety, **${medical.join(", ")}** is marked as a **medical allergy** on your profile and **cannot** be bypassed through chat. All saved restrictions remain strictly enforced.`;
                nextContext = {
                  ...prevContext,
                  pendingAction: null,
                  pendingOverrideAllergens: undefined,
                  pendingQuestion: null,
                };
              } else if (unknown.length > 0) {
                reply = `Before I allow **${unknown.join(", ")}**, is this a **medical allergy** or a **food preference**?\n\n- Reply **"Medical allergy"** to keep it strictly locked.\n- Reply **"Food preference"** if you'd like to review a one-order exception (your saved profile will never be modified).`;
                nextContext = {
                  ...prevContext,
                  pendingAction: "clarify_allergen_classification",
                  pendingOverrideAllergens: unknown,
                  pendingQuestion: `Is ${unknown.join(", ")} a medical allergy or a food preference?`,
                };
              } else {
                const remaining = savedList.filter((a) => !matchedSaved.includes(a));
                const keptNote = remaining.length
                  ? ` Other restrictions (**${remaining.join(", ")}**) will stay strictly active.`
                  : "";
                reply = `**${matchedSaved.join(", ")}** is saved as a food preference. Would you like to allow a **temporary one-order exception** for **${matchedSaved.join(", ")}**?${keptNote}\n\nYour saved profile allergens will **not** be modified. Reply **"Yes"** to confirm for this order only or **"No"** to keep it restricted.`;
                nextContext = {
                  ...prevContext,
                  pendingAction: "confirm_allergen_override",
                  pendingOverrideAllergens: matchedSaved,
                  pendingQuestion: `Confirm one-order preference exception for ${matchedSaved.join(", ")}?`,
                };
              }
            }
            handledOverride = true;
          }

          if (handledOverride) {
            send("context", { context: nextContext });
            await streamReply(reply);
            send("done", {
              message: reply,
              toolTraces: traces,
              dishes: [],
              restaurants: [],
              activeRestaurant: null,
              location: null,
              preview: null,
              previewCleared: false,
              order: null,
              suggestedCities: [],
              context: nextContext,
            });
            return;
          }
        }

        // Phase 3: Single parse-once unified turn analysis (reused across all handlers below).
        const turn = analyzeTurn(originalMessage, prevContext, { fallbackCity: city });
        // Phase 4: Deterministic scored intent routing (explainable candidates, tie-break to clarification).
        const routeDecision = routeTurn(turn, {
          isForOther,
          effectiveBlockedAllergens: getEffectiveProfileAllergens(
            authProfile,
            prevContext.tempAllergenOverride
          ),
        });
        const trackIdMatch = turn.trackOrderId ? [turn.trackOrderId, turn.trackOrderId] : null;
        const isTrackIntent = turn.isTrackIntent;
        const isOrderPreviewIntent = turn.isOrderPreviewIntent;
        const nluResult = turn.nlu;
        const spellResult = {
          original: nluResult.original,
          normalized: nluResult.normalized,
          corrections: nluResult.corrections,
          ambiguities: nluResult.ambiguities,
          notice: nluResult.interpretationNotice,
        };

        if (spellResult.notice) {
          spellNotice = spellResult.notice;
        }
        // Keep originalMessage intact for chat history; use normalized query strictly for search/intent matching.
        message = turn.normalizedMessage;

        const isAffirmative = turn.isAffirmative;
        const isNegative = turn.isNegative;
        const shortRef = turn.shortRef;
        const cityOnlyReply = turn.cityOnlyReply;
        const requestedDietChange = turn.requestedDietChange;

        // 0a. Pending clear-cart confirmation (server-side single-use user-bound confirmation_id; check decline FIRST)
        if (
          prevContext.pendingAction === "confirm_clear_cart" &&
          (isNegative ||
            /\b(no|nope|nah|cancel|keep\s+(?:it|them|my\s+cart|all)|don'?t\s+(?:clear|empty|remove|delete))\b/i.test(
              lower
            ))
        ) {
          const pendingConfId = prevContext.pendingClearCartConfirmationId;
          if (pendingConfId) {
            try {
              await fetch(`${COMMERCE_API_URL}/api/cart/clear/cancel`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${authToken}`,
                },
                body: JSON.stringify({ user_id: userId, confirmation_id: pendingConfId }),
                signal: AbortSignal.timeout(8000),
              });
            } catch {
              // Best-effort cancellation; server TTL still expires unused confirmations.
            }
          }
          reply = "Okay — I kept all items in your cart untouched.";
          nextContext = {
            ...prevContext,
            pendingAction: null,
            pendingQuestion: null,
            pendingClearCartConfirmationId: undefined,
          };
        } else if (
          prevContext.pendingAction === "confirm_clear_cart" &&
          (isAffirmative || /\b(confirm|yes|clear\s+it|empty\s+it|remove\s+all|go\s+ahead)\b/i.test(lower))
        ) {
          const pendingConfId = prevContext.pendingClearCartConfirmationId;
          if (!pendingConfId) {
            reply =
              "I don't have an active clear-cart confirmation token. Please ask again (for example, **\"Clear my cart\"**) so I can confirm your current cart safely.";
            nextContext = {
              ...prevContext,
              pendingAction: null,
              pendingQuestion: null,
              pendingClearCartConfirmationId: undefined,
            };
          } else {
            try {
              const clearRes = await invoke<{
                success?: boolean;
                removed_count?: number;
                item_count?: number;
                message?: string;
              }>(
                "clear_cart",
                { user_id: userId, confirmation_id: pendingConfId },
                (d) =>
                  d.success
                    ? `cleared ${d.removed_count ?? 0} dish(es)`
                    : d.message || "clear rejected"
              );
              if (clearRes.data.success && (clearRes.data.item_count ?? 0) === 0) {
                const removedCount = clearRes.data.removed_count ?? 0;
                await clearTempOverrideOnServer();
                previewCleared = true;
                reply = `Cleared your cart (**${removedCount}** dish${removedCount === 1 ? "" : "es"} removed). Your cart is now empty — ask me whenever you're ready to order again!`;
                nextContext = applyProfileToContext(
                  {
                    ...prevContext,
                    tempAllergenOverride: null,
                    excludedAllergens: authProfile.allergens || [],
                    lastCartDishId: undefined,
                    pendingAction: null,
                    pendingCartAction: null,
                    pendingQuestion: null,
                    pendingClearCartConfirmationId: undefined,
                    pendingConfirmationId: undefined,
                    pendingConfirmationAmount: undefined,
                  },
                  authProfile
                );
              } else {
                reply = `I could **not** clear your cart: ${clearRes.data.message || "Confirmation could not be verified."}`;
                nextContext = {
                  ...prevContext,
                  pendingAction: null,
                  pendingQuestion: null,
                  pendingClearCartConfirmationId: undefined,
                };
              }
            } catch (clearErr) {
              const errMsg =
                clearErr instanceof Error
                  ? clearErr.message
                  : "Unable to clear cart right now.";
              reply = `I could **not** clear your cart: ${errMsg}`;
              nextContext = {
                ...prevContext,
                pendingAction: null,
                pendingQuestion: null,
                pendingClearCartConfirmationId: undefined,
              };
            }
          }
        }
        // 0. Conversational dietary-preference update (explicit confirmation required, keeps allergens unchanged)
        else if (
          prevContext.pendingAction === "confirm_diet_change" &&
          prevContext.pendingDietChange &&
          (isAffirmative || /\b(confirm|yes|approve|update|change\s+it)\b/i.test(lower))
        ) {
          const targetDiet = prevContext.pendingDietChange;
          const upd = await updateUserDietProfile(authToken, targetDiet);
          if (!upd.ok) {
            reply = `I could **not** update your dietary preference: ${upd.message} Your saved preference remains **${formatDietLabel(authProfile.diet)}** and your allergen restrictions remain unchanged.`;
            nextContext = {
              ...prevContext,
              pendingAction: null,
              pendingDietChange: undefined,
              pendingQuestion: null,
            };
          } else {
            authProfile = upd.user;
            const keptAllergens = authProfile.allergens || [];
            const allergenNote = keptAllergens.length
              ? ` Your allergen restrictions (**${keptAllergens.join(", ")}**) remain unchanged.`
              : " No allergen restrictions are currently saved on your profile.";
            reply = `Updated your saved dietary preference to **${formatDietLabel(authProfile.diet)}**.${allergenNote} Future searches and cart checks will use this preference.`;
            nextContext = {
              ...prevContext,
              wantsJain: authProfile.diet === "jain",
              wantsVeg: authProfile.diet === "veg" || authProfile.diet === "jain",
              wantsEggetarian: authProfile.diet === "eggetarian",
              wantsNonVeg: authProfile.diet === "nonveg",
              excludedAllergens: [
                ...new Set([...(prevContext.excludedAllergens || []), ...keptAllergens]),
              ],
              pendingAction: null,
              pendingDietChange: undefined,
              pendingQuestion: null,
            };
          }
        } else if (
          prevContext.pendingAction === "confirm_diet_change" &&
          prevContext.pendingDietChange &&
          isNegative
        ) {
          reply = `Okay — I kept your saved dietary preference as **${formatDietLabel(authProfile.diet)}**. Your allergen restrictions remain unchanged.`;
          nextContext = {
            ...prevContext,
            pendingAction: null,
            pendingDietChange: undefined,
            pendingQuestion: null,
          };
        } else if (requestedDietChange) {
          if (requestedDietChange === authProfile.diet) {
            const allergenNote = authProfile.allergens?.length
              ? ` Your allergen restrictions (**${authProfile.allergens.join(", ")}**) remain active.`
              : "";
            reply = `Your saved dietary preference is already **${formatDietLabel(authProfile.diet)}**.${allergenNote}`;
            nextContext = {
              ...prevContext,
              pendingAction: null,
              pendingDietChange: undefined,
              pendingQuestion: null,
            };
          } else {
            const allergenNote = authProfile.allergens?.length
              ? ` Your allergen restrictions (**${authProfile.allergens.join(", ")}**) will remain unchanged.`
              : "";
            const qText = `Would you like me to update your saved dietary preference from **${formatDietLabel(authProfile.diet)}** to **${formatDietLabel(requestedDietChange)}**?`;
            reply = `${qText}${allergenNote}\n\nReply **"Yes"** to confirm or **"No"** to keep **${formatDietLabel(authProfile.diet)}**.`;
            nextContext = {
              ...prevContext,
              pendingAction: "confirm_diet_change",
              pendingDietChange: requestedDietChange,
              pendingQuestion: qText,
            };
          }
        }
        // 0b-fav. Favourite / most-frequently-ordered food cart intent (Priority 1 -> 2 -> 3)
        // Runs BEFORE spell-correction ambiguity, cartAction, and general dish search so words
        // like "fav", "favourite", "favorite", "usual", and "frequently ordered" are NEVER searched.
        else if (
          prevContext.pendingAction === "confirm_save_favorite" &&
          prevContext.pendingFavoriteToSave &&
          (isNegative || isFavoriteDeclineReply(originalMessage))
        ) {
          const declinedSave = prevContext.pendingFavoriteToSave;
          reply = `Okay, I did **not** save **${declinedSave.name}** as your favourite food. Your saved profile remains unchanged.`;
          nextContext = {
            ...prevContext,
            pendingAction: null,
            pendingFavoriteToSave: null,
            pendingQuestion: null,
          };
        } else if (
          prevContext.pendingAction === "confirm_save_favorite" &&
          prevContext.pendingFavoriteToSave &&
          (isAffirmative || isFavoriteConfirmationReply(originalMessage))
        ) {
          const toSave = prevContext.pendingFavoriteToSave;
          // Clear pending confirmation immediately (single-use).
          nextContext = {
            ...prevContext,
            pendingAction: null,
            pendingFavoriteToSave: null,
            pendingQuestion: null,
          };
          try {
            const patchRes = await fetch(`${COMMERCE_API_URL}/api/auth/me`, {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${authToken}`,
              },
              body: JSON.stringify({
                favorite_food: {
                  name: toSave.name,
                  dish_id: toSave.dishId || null,
                  restaurant_id: toSave.restaurantId || null,
                },
              }),
              signal: AbortSignal.timeout(8000),
            });
            const patchJson = (await patchRes.json().catch(() => ({}))) as {
              success?: boolean;
              message?: string;
              user?: UserProfile;
            };
            if (!patchRes.ok || !patchJson.success || !patchJson.user) {
              reply = `I could **not** save **${toSave.name}** as your favourite: ${patchJson.message || `API returned HTTP ${patchRes.status}`}.`;
            } else {
              authProfile = patchJson.user;
              reply = `Saved **${toSave.name}** as your favourite food! Anytime you say **"add my fav dish to cart"**, I'll check live availability in your delivery city and ask before adding it.`;
            }
          } catch (err) {
            reply = `I could **not** save your favourite food: ${err instanceof Error ? err.message : "Unable to reach Commerce API."}`;
          }
        } else if (
          prevContext.pendingAction === "confirm_favorite_add" &&
          prevContext.pendingFavoriteDish &&
          (isNegative ||
            isFavoriteDeclineReply(originalMessage) ||
            /^(?:no|nope|nah|cancel|skip|don'?t|do\s+not|not\s+now|never\s+mind|leave\s+it)\b/i.test(
              originalMessage.trim()
            ))
        ) {
          const declined = prevContext.pendingFavoriteDish;
          reply = `Okay, I did **not** add **${declined.name}** to your cart. Your cart remains unchanged.`;
          nextContext = {
            ...prevContext,
            pendingAction: null,
            pendingFavoriteDish: null,
            pendingQuestion: null,
          };
        } else if (
          prevContext.pendingAction === "confirm_favorite_add" &&
          prevContext.pendingFavoriteDish &&
          (isAffirmative ||
            isFavoriteConfirmationReply(originalMessage) ||
            /^(?:yes|yeah|yep|yup|sure|ok|okay|definitely|absolutely|go\s+ahead|confirm|add\s+it|add\s+that|do\s+it|proceed)\b/i.test(
              originalMessage.trim()
            ))
        ) {
          const targetFav = prevContext.pendingFavoriteDish;
          // Clear pending confirmation immediately so a repeat "Yes" cannot double-add.
          nextContext = {
            ...prevContext,
            pendingAction: null,
            pendingFavoriteDish: null,
            pendingQuestion: null,
          };

          // Fresh uncached menu read + safety revalidation right before adding.
          let liveDish: Dish | null = null;
          let liveRest: Restaurant | undefined;
          try {
            const allRests = await loadRestaurantsCached();
            liveRest = allRests.find(
              (r) => r.id.toUpperCase() === targetFav.restaurantId.toUpperCase()
            );
            const menuCheck = await callMcpTool<{ dishes?: Dish[] }>(
              "get_menu",
              { restaurant_id: targetFav.restaurantId },
              { timeoutMs: 4000, authToken }
            );
            liveDish =
              menuCheck.data.dishes?.find(
                (d) => d.id.toUpperCase() === targetFav.dishId.toUpperCase()
              ) || null;
          } catch {
            liveDish = null;
          }

          if (!liveDish) {
            reply = `I couldn't verify **${targetFav.name}** (\`${targetFav.dishId}\`) on the live menu right now, so I did **not** add it to your cart.`;
          } else {
            const liveCity = String(authenticatedCity || targetFav.city || body.city || "").trim();
            const recheck = validateFavoriteCandidateInCity({
              dish: liveDish,
              restaurant: liveRest,
              targetCity: liveCity,
              context: prevContext,
            });
            if (!recheck.ok) {
              reply = `I did **not** add **${targetFav.name}** because ${recheck.reason}`;
            } else {
              const qty = Math.max(1, targetFav.quantity || 1);
              const addRes = await invoke<{
                message?: string;
                cart?: { items: CartItem[] };
              }>(
                "add_to_cart",
                { user_id: userId, dish_id: liveDish.id, quantity: qty },
                (d, err) =>
                  err ? d.message || "Failed to add" : `Added ${qty}× ${liveDish!.id}`
              );
              if (addRes.isError) {
                reply = addRes.data.message || `Could not add **${liveDish.name}** to your cart.`;
              } else {
                const updatedItems = addRes.data.cart?.items || [];
                cartUpdated = true;
                updatedCartItems = updatedItems;
                nextContext = {
                  ...nextContext,
                  lastCartDishId: liveDish.id,
                  activeRestaurantId: liveDish.restaurant_id,
                };
                reply = `Added **${qty}× ${liveDish.name}** (\`${liveDish.id}\`) from **${liveRest?.name || targetFav.restaurantName}** to your cart!\n\n${formatCartSummaryMarkdown(updatedItems)}`;
              }
            }
          }
        } else if (
          prevContext.pendingAction === "choose_favorite_dish" &&
          Array.isArray(prevContext.pendingFavoriteChoices) &&
          prevContext.pendingFavoriteChoices.length > 0 &&
          !isFavoriteCartIntent(originalMessage)
        ) {
          const choices = prevContext.pendingFavoriteChoices;
          if (
            isNegative ||
            /^(?:no|nope|nah|cancel|skip|don'?t|do\s+not|not\s+now|never\s+mind)\b/i.test(
              originalMessage.trim()
            )
          ) {
            reply = "Okay, I didn't add anything to your cart. Tell me which dish you'd like instead!";
            nextContext = {
              ...prevContext,
              pendingAction: null,
              pendingFavoriteChoices: null,
              pendingQuestion: null,
            };
          } else {
            const numPick = originalMessage.trim().match(/^(?:option\s+|number\s+|#)?(\d{1,2})\.?$/i);
            let pickedIdx = numPick
              ? Number(numPick[1]) - 1
              : parseOrdinalIndex(originalMessage, choices.length);
            if (pickedIdx === null || pickedIdx < 0 || pickedIdx >= choices.length) {
              const lowerPick = originalMessage.trim().toLowerCase();
              const byName = choices.findIndex((c) => lowerPick.includes(c.name.toLowerCase()));
              pickedIdx = byName !== -1 ? byName : -1;
            }
            if (pickedIdx >= 0 && pickedIdx < choices.length) {
              const chosen = choices[pickedIdx];
              if (!chosen.eligible) {
                reply = `**${chosen.name}** from **${chosen.restaurantName}** can't be added right now in **${city}**: ${chosen.reason || "unavailable."} I won't substitute another dish or switch cities.`;
                nextContext = {
                  ...prevContext,
                  pendingAction: null,
                  pendingFavoriteChoices: null,
                  pendingQuestion: null,
                };
              } else {
                reply = `You picked **${chosen.name}** from **${chosen.restaurantName}** (${chosen.city}) for **₹${chosen.price}** (ordered **${chosen.orderCount}×**).\n\nWould you like me to add it to your cart? Reply **"Yes"** to confirm or **"No"** to cancel.`;
                nextContext = {
                  ...prevContext,
                  pendingAction: "confirm_favorite_add",
                  pendingFavoriteChoices: null,
                  pendingFavoriteDish: {
                    dishId: chosen.dishId,
                    name: chosen.name,
                    restaurantId: chosen.restaurantId,
                    restaurantName: chosen.restaurantName,
                    city: chosen.city,
                    price: chosen.price,
                    quantity: 1,
                    source: "most_frequent",
                  },
                  pendingQuestion: "Would you like me to add it to your cart?",
                };
              }
            } else {
              reply = `Please reply with a number from **1** to **${choices.length}** or the dish name to choose, or **"No"** to cancel.`;
              nextContext = { ...prevContext };
            }
          }
        } else if (parseFavoriteDeclaration(originalMessage).matched) {
          const decl = parseFavoriteDeclaration(originalMessage);
          if (decl.matched && decl.action === "clear") {
            try {
              const patchRes = await fetch(`${COMMERCE_API_URL}/api/auth/me`, {
                method: "PATCH",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${authToken}`,
                },
                body: JSON.stringify({ favorite_food: null }),
                signal: AbortSignal.timeout(8000),
              });
              const patchJson = (await patchRes.json().catch(() => ({}))) as {
                success?: boolean;
                user?: UserProfile;
              };
              if (patchRes.ok && patchJson.success && patchJson.user) {
                authProfile = patchJson.user;
                reply = "Cleared your saved favourite food from your profile.";
              } else {
                reply = "I could **not** clear your saved favourite food right now.";
              }
            } catch {
              reply = "I could **not** clear your saved favourite food right now.";
            }
            nextContext = {
              ...prevContext,
              pendingAction: null,
              pendingFavoriteToSave: null,
              pendingQuestion: null,
            };
          } else if (decl.matched && decl.action === "set") {
            const catMatch = findCatalogDishMatches(decl.dishName, 5);
            if (!catMatch.matches.length) {
              reply = `I couldn't find **${decl.dishName}** in the Twiggy menu catalogue, so I did **not** save it as your favourite. Try naming a dish from our menu (for example: **Paneer Biryani** or **Masala Dosa**).`;
              nextContext = {
                ...prevContext,
                pendingAction: null,
                pendingFavoriteToSave: null,
                pendingQuestion: null,
              };
            } else if (!catMatch.exact && catMatch.matches.length > 1) {
              const opts = catMatch.matches.map((m) => `**${m}**`).join(", ");
              reply = `I found multiple matching dishes for **${decl.dishName}**: ${opts}. Which exact dish would you like to save as your favourite?`;
              nextContext = {
                ...prevContext,
                pendingAction: "clarify_request",
                pendingQuestion: reply,
              };
            } else {
              const canonicalName = catMatch.exact || catMatch.matches[0];
              const qText = `Save **${canonicalName}** as your favourite food on your profile?`;
              reply = `${qText}\n\nReply **"Yes"** to confirm or **"No"** to cancel.`;
              nextContext = {
                ...prevContext,
                pendingAction: "confirm_save_favorite",
                pendingFavoriteToSave: {
                  name: canonicalName,
                  dishId: null,
                  restaurantId: null,
                },
                pendingQuestion: qText,
              };
            }
          }
        } else if (turn.orderHistoryQuery.matched) {
          const ohRes = await handleOrderHistoryQuery({
            commerceApiUrl: COMMERCE_API_URL,
            authToken,
            histQuery: turn.orderHistoryQuery,
            prevContext,
            loadRestaurantsCached: () => loadRestaurantsCached(),
          });
          reply = ohRes.reply;
          nextContext = ohRes.nextContext;
        } else if (isFavoriteCartIntent(originalMessage)) {
          const targetCity = String(authenticatedCity || body.city || "").trim();
          if (!targetCity) {
            reply =
              "Please select your delivery city (for example: Bengaluru, Chennai, Hyderabad, Mumbai, Delhi, or Pune) so I can check live availability for your favourite food.";
            nextContext = { ...prevContext, pendingAction: "clarify_request", pendingQuestion: reply };
          } else {
            let cachedRestMap: Map<string, Restaurant> | null = null;
            const ensureRestMap = async () => {
              if (!cachedRestMap) {
                const allRestaurants = await loadRestaurantsCached();
                cachedRestMap = new Map(allRestaurants.map((r) => [r.id.toUpperCase(), r]));
              }
              return cachedRestMap;
            };
            const savedFav = authProfile.favorite_food?.name ? authProfile.favorite_food : null;

            const lookupDishLive = async (params: {
              dishId?: string | null;
              restaurantId?: string | null;
              name?: string;
            }): Promise<{ dish: Dish; restaurant?: Restaurant } | null> => {
              const restMap = await ensureRestMap();
              if (params.restaurantId) {
                const rid = params.restaurantId.toUpperCase();
                const rest = restMap.get(rid);
                try {
                  const mr = await invoke<{ dishes?: Dish[] }>(
                    "get_menu",
                    { restaurant_id: rid },
                    (d) => `Loaded ${d.dishes?.length || 0} dishes from ${rest?.name || rid}`,
                    { cached: true }
                  );
                  const found = (mr.data.dishes || []).find((d) =>
                    params.dishId
                      ? d.id.toUpperCase() === params.dishId.toUpperCase()
                      : params.name
                        ? d.name.toLowerCase() === params.name.toLowerCase()
                        : false
                  );
                  if (found) return { dish: found, restaurant: rest };
                } catch {
                  return null;
                }
              }
              if (params.name) {
                const fast = await tryFastDishSearch(
                  applyProfileToIntent(parseFoodIntent(params.name, targetCity), authProfile),
                  customerCoords
                );
                if (fast) {
                  const needle = params.name.toLowerCase();
                  const exact = fast.dishes.find((d) => d.name.toLowerCase() === needle);
                  const partial = exact || fast.dishes.find((d) => d.name.toLowerCase().includes(needle));
                  if (partial) {
                    return {
                      dish: partial,
                      restaurant:
                        restMap.get(partial.restaurant_id.toUpperCase()) ||
                        fast.restaurants.find((r) => r.id.toUpperCase() === partial.restaurant_id.toUpperCase()),
                    };
                  }
                }
              }
              return null;
            };

            // PRIORITY 1: Explicit persisted favorite_food (never replace with an inferred frequent dish)
            if (savedFav) {
              const found = await lookupDishLive({
                dishId: savedFav.dish_id,
                restaurantId: savedFav.restaurant_id,
                name: savedFav.name,
              });
              if (!found) {
                reply = `Your saved favourite (**${savedFav.name}**) is not currently available in **${targetCity}**. I won't substitute another dish or switch cities — tell me which dish you'd like instead!`;
                nextContext = {
                  ...prevContext,
                  pendingAction: null,
                  pendingFavoriteDish: null,
                  pendingFavoriteChoices: null,
                };
              } else {
                const check = validateFavoriteCandidateInCity({
                  dish: found.dish,
                  restaurant: found.restaurant,
                  targetCity,
                  context: prevContext,
                });
                if (!check.ok) {
                  reply = `Your saved favourite (**${found.dish.name}**) can't be added right now in **${targetCity}**: ${check.reason}\n\nI won't substitute another dish or switch cities. Tell me another dish you'd like instead!`;
                  nextContext = {
                    ...prevContext,
                    pendingAction: null,
                    pendingFavoriteDish: null,
                    pendingFavoriteChoices: null,
                  };
                } else {
                  const restName = found.restaurant?.name || found.dish.restaurant_id;
                  dishes = [{ ...found.dish, restaurantName: restName, cuisine: found.restaurant?.cuisine }];
                  reply = `From your **saved favourite**, **${found.dish.name}** is available from **${restName}** (**${found.restaurant!.city}**) for **₹${found.dish.price}**.\n\nWould you like me to add it to your cart? Reply **"Yes"** to confirm or **"No"** to cancel.`;
                  nextContext = {
                    ...prevContext,
                    pendingAction: "confirm_favorite_add",
                    pendingFavoriteChoices: null,
                    pendingFavoriteDish: {
                      dishId: found.dish.id,
                      name: found.dish.name,
                      restaurantId: found.dish.restaurant_id,
                      restaurantName: restName,
                      city: found.restaurant!.city,
                      price: found.dish.price,
                      quantity: 1,
                      source: "saved_favorite",
                    },
                    pendingQuestion: "Would you like me to add it to your cart?",
                  };
                }
              }
            } else {
              // PRIORITY 2: Most frequently ordered dish from authenticated user's order history (excludes cancelled)
              let ordersList: Order[] = [];
              try {
                const ordRes = await fetch(`${COMMERCE_API_URL}/api/orders/user`, {
                  cache: "no-store",
                  headers: { Authorization: `Bearer ${authToken}` },
                  signal: AbortSignal.timeout(5000),
                });
                if (ordRes.ok) {
                  const ordJson = (await ordRes.json()) as { orders?: Order[] };
                  ordersList = Array.isArray(ordJson.orders) ? ordJson.orders : [];
                }
              } catch {
                ordersList = [];
              }

              const freq = analyzeMostFrequentDishes(ordersList);
              if (freq.maxOrderCount === 0 || (freq.maxOrderCount < 2 && !freq.isTied)) {
                // PRIORITY 3: Neither saved favourite nor clearly repeated dish -> ask user
                reply =
                  "You don't have a saved favourite or a clearly repeated order yet. Which dish would you like to add to your cart?";
                nextContext = {
                  ...prevContext,
                  pendingAction: "clarify_request",
                  pendingFavoriteDish: null,
                  pendingFavoriteChoices: null,
                  pendingQuestion: reply,
                };
              } else if (freq.isTied) {
                const restMap = await ensureRestMap();
                const enrichedChoices: NonNullable<ConversationContext["pendingFavoriteChoices"]> = [];
                for (const stat of freq.topDishes.slice(0, 5)) {
                  const found = await lookupDishLive({
                    dishId: stat.dishId,
                    restaurantId: stat.restaurantId,
                    name: stat.name,
                  });
                  if (!found) {
                    enrichedChoices.push({
                      dishId: stat.dishId,
                      name: stat.name,
                      restaurantId: stat.restaurantId,
                      restaurantName: restMap.get(stat.restaurantId)?.name || stat.restaurantId,
                      city: restMap.get(stat.restaurantId)?.city || targetCity,
                      price: stat.lastPrice,
                      orderCount: stat.orderCount,
                      eligible: false,
                      reason: "no longer listed on the menu.",
                    });
                  } else {
                    const check = validateFavoriteCandidateInCity({
                      dish: found.dish,
                      restaurant: found.restaurant,
                      targetCity,
                      context: prevContext,
                    });
                    enrichedChoices.push({
                      dishId: found.dish.id,
                      name: found.dish.name,
                      restaurantId: found.dish.restaurant_id,
                      restaurantName: found.restaurant?.name || found.dish.restaurant_id,
                      city: found.restaurant?.city || targetCity,
                      price: found.dish.price,
                      orderCount: stat.orderCount,
                      eligible: check.ok,
                      reason: check.ok ? undefined : check.reason,
                    });
                  }
                }
                const lines = enrichedChoices
                  .map((c, idx) =>
                    `${idx + 1}. **${c.name}** from ${c.restaurantName} — ordered **${c.orderCount}×**, ${
                      c.eligible
                        ? `₹${c.price} (${c.city})`
                        : `unavailable in ${targetCity}: ${c.reason}`
                    }`
                  )
                  .join("\n");
                reply = `You have **${enrichedChoices.length} dishes tied** as your most frequently ordered (**${freq.maxOrderCount}×** each):\n${lines}\n\nWhich one would you prefer? Reply with the option number or dish name (or **"No"** to cancel).`;
                nextContext = {
                  ...prevContext,
                  pendingAction: "choose_favorite_dish",
                  pendingFavoriteDish: null,
                  pendingFavoriteChoices: enrichedChoices,
                  pendingQuestion: "Which dish would you prefer?",
                };
              } else {
                const top = freq.topDishes[0];
                const found = await lookupDishLive({
                  dishId: top.dishId,
                  restaurantId: top.restaurantId,
                  name: top.name,
                });
                if (!found) {
                  reply = `Your most frequently ordered dish (**${top.name}**, ordered **${top.orderCount}×**) is no longer available on the menu in **${targetCity}**. I won't substitute a different dish or switch cities — tell me which dish you'd like instead!`;
                  nextContext = {
                    ...prevContext,
                    pendingAction: null,
                    pendingFavoriteDish: null,
                    pendingFavoriteChoices: null,
                  };
                } else {
                  const check = validateFavoriteCandidateInCity({
                    dish: found.dish,
                    restaurant: found.restaurant,
                    targetCity,
                    context: prevContext,
                  });
                  if (!check.ok) {
                    const restName = found.restaurant?.name || top.restaurantId;
                    reply = `Your most frequently ordered dish is **${found.dish.name}** from **${restName}** (ordered **${top.orderCount}×**), but it can't be added right now in **${targetCity}**: ${check.reason}\n\nI won't switch cities or substitute a different dish. Tell me which dish you'd like instead!`;
                    nextContext = {
                      ...prevContext,
                      pendingAction: null,
                      pendingFavoriteDish: null,
                      pendingFavoriteChoices: null,
                    };
                  } else {
                    const restName = found.restaurant?.name || found.dish.restaurant_id;
                    const priceNote =
                      top.lastPrice > 0 && top.lastPrice !== found.dish.price
                        ? ` (price updated from ₹${top.lastPrice} to ₹${found.dish.price})`
                        : "";
                    dishes = [{ ...found.dish, restaurantName: restName, cuisine: found.restaurant?.cuisine }];
                    reply = `Based on your **order history**, your most frequently ordered dish is **${found.dish.name}** from **${restName}** (**${found.restaurant!.city}**, ordered **${top.orderCount}×**, currently **₹${found.dish.price}**${priceNote}).\n\nWould you like me to add it to your cart? Reply **"Yes"** to confirm or **"No"** to cancel.`;
                    nextContext = {
                      ...prevContext,
                      pendingAction: "confirm_favorite_add",
                      pendingFavoriteChoices: null,
                      pendingFavoriteDish: {
                        dishId: found.dish.id,
                        name: found.dish.name,
                        restaurantId: found.dish.restaurant_id,
                        restaurantName: restName,
                        city: found.restaurant!.city,
                        price: found.dish.price,
                        quantity: 1,
                        source: "most_frequent",
                      },
                      pendingQuestion: "Would you like me to add it to your cart?",
                    };
                  }
                }
              }
            }
          }
        }
        // Phase 3 Follow-up Frame Handlers: city switch, reject last ("not that one"), that restaurant, cheaper
        else if (
          turn.followUp.type === "city_switch" &&
          isPureCitySwitchFollowUp(turn) &&
          !turn.isFavoriteCart &&
          !turn.orderHistoryQuery.matched
        ) {
          const switchedCity = turn.followUp.city;
          const switchedState = applyCitySwitchToState(turn.state, switchedCity);
          nextContext = flattenSessionState(switchedState);
          const hasPriorSearch = Boolean(
            switchedState.searchFrame.foodQuery ||
              switchedState.searchFrame.cuisine ||
              switchedState.searchFrame.includedAllergens?.length ||
              switchedState.searchFrame.excludedAllergens?.length
          );
          if (hasPriorSearch) {
            const allRestaurants = await loadRestaurantsCached({ city: switchedCity });
            const repeatIntent: ParsedFoodIntent = {
              ...turn.parsedIntent,
              targetCity: switchedCity,
              explicitCity: switchedCity,
              cuisine: switchedState.searchFrame.cuisine,
              foodQuery: switchedState.searchFrame.foodQuery || "",
              foodTokens: switchedState.searchFrame.foodTokens || [],
              excludedAllergens: switchedState.searchFrame.excludedAllergens || [],
              includedAllergens: switchedState.searchFrame.includedAllergens || [],
              excludedIngredients: switchedState.searchFrame.excludedIngredients || [],
              wantsVeg: Boolean(switchedState.searchFrame.wantsVeg),
              wantsVegan: Boolean(switchedState.searchFrame.wantsVegan),
              wantsJain: Boolean(switchedState.searchFrame.wantsJain),
              wantsNonVeg: Boolean(switchedState.searchFrame.wantsNonVeg),
              wantsEggetarian: Boolean(switchedState.searchFrame.wantsEggetarian),
              wantsSpicy: Boolean(switchedState.searchFrame.wantsSpicy),
              maxPrice: switchedState.searchFrame.maxPrice,
              minRating: switchedState.searchFrame.minRating,
            };
            const res = await runCityWideSearch(repeatIntent, allRestaurants);
            reply = `Switched your search city to **${switchedCity}** (previous restaurant and pending actions cleared).\n\n${res.reply}`;
            dishes = res.dishes;
            restaurants = res.restaurants;
            suggestedCities = res.suggestedCities;
            nextContext = { ...res.nextContext, city: switchedCity, activeRestaurantId: undefined };
          } else {
            reply = `Switched your city to **${switchedCity}** (cleared any previous pending action or restaurant selection). What dish or cuisine would you like to browse in **${switchedCity}**?`;
          }
        } else if (
          turn.followUp.type === "reject_last" &&
          (prevContext.lastDishIds?.length || 0) > 0
        ) {
          const rejectedId = prevContext.lastDishIds![0];
          const updatedState = rejectShownDish(turn.state, rejectedId);
          const rejectedSet = new Set(updatedState.searchFrame.rejectedDishIds || []);
          const allRestaurants = await loadRestaurantsCached({
            city: updatedState.searchFrame.city || city,
          });
          const repeatIntent: ParsedFoodIntent = {
            ...turn.parsedIntent,
            targetCity: updatedState.searchFrame.city || city,
            cuisine: updatedState.searchFrame.cuisine,
            foodQuery: updatedState.searchFrame.foodQuery || "",
            foodTokens: updatedState.searchFrame.foodTokens || [],
            excludedAllergens: updatedState.searchFrame.excludedAllergens || [],
            includedAllergens: updatedState.searchFrame.includedAllergens || [],
            excludedIngredients: updatedState.searchFrame.excludedIngredients || [],
            wantsVeg: Boolean(updatedState.searchFrame.wantsVeg),
            wantsVegan: Boolean(updatedState.searchFrame.wantsVegan),
            wantsJain: Boolean(updatedState.searchFrame.wantsJain),
            wantsNonVeg: Boolean(updatedState.searchFrame.wantsNonVeg),
            wantsEggetarian: Boolean(updatedState.searchFrame.wantsEggetarian),
            wantsSpicy: Boolean(updatedState.searchFrame.wantsSpicy),
            maxPrice: updatedState.searchFrame.maxPrice,
            minRating: updatedState.searchFrame.minRating,
          };
          const res = await runCityWideSearch(repeatIntent, allRestaurants);
          const remaining = res.dishes.filter((d) => !rejectedSet.has(d.id));
          if (remaining.length > 0) {
            dishes = remaining.slice(0, 6);
            restaurants = res.restaurants;
            const lines = dishes
              .map((d) => `- **${d.name}** — ${d.restaurantName || d.restaurant_id} · ₹${d.price}`)
              .join("\n");
            reply = `Skipped that option — here ${dishes.length === 1 ? "is another match" : `are **${dishes.length}** other matches`} keeping your active filters:\n\n${lines}`;
            nextContext = {
              ...flattenSessionState(updatedState),
              lastDishIds: dishes.map((d) => d.id),
            };
          } else {
            reply = "No other matching dishes remain with your current filters. Would you like to relax a filter or try another dish?";
            nextContext = flattenSessionState(updatedState);
          }
        } else if (
          turn.followUp.type === "that_restaurant" &&
          (prevContext.lastRestaurantIds?.length || activeRestaurantId)
        ) {
          const targetId = (
            prevContext.lastRestaurantIds?.[0] || activeRestaurantId!
          ).toUpperCase();
          const allRestaurants = await loadRestaurantsCached();
          const targetRest = allRestaurants.find((r) => r.id.toUpperCase() === targetId);
          if (targetRest) {
            const ans = await answerForRestaurant(targetRest, message, true);
            reply = ans.reply;
            dishes = ans.dishes;
            restaurants = ans.restaurants;
            activeRestaurant = ans.activeRestaurant;
            nextContext = { ...nextContext, ...ans.contextPatch };
          } else {
            reply = "I couldn't find that previously shown restaurant. Please share its name or ID.";
          }
        } else if (
          turn.followUp.type === "cheaper" &&
          (prevContext.foodQuery ||
            prevContext.cuisine ||
            prevContext.includedAllergens?.length ||
            prevContext.lastDishIds?.length)
        ) {
          const allRestaurants = await loadRestaurantsCached({
            city: prevContext.city || city,
          });
          const cheaperIntent: ParsedFoodIntent = {
            ...turn.parsedIntent,
            targetCity: prevContext.city || city,
            cuisine: prevContext.cuisine,
            foodQuery: prevContext.foodQuery || "",
            foodTokens: prevContext.foodTokens || [],
            excludedAllergens: prevContext.excludedAllergens || [],
            includedAllergens: prevContext.includedAllergens || [],
            excludedIngredients: prevContext.excludedIngredients || [],
            wantsVeg: Boolean(prevContext.wantsVeg),
            wantsVegan: Boolean(prevContext.wantsVegan),
            wantsJain: Boolean(prevContext.wantsJain),
            wantsNonVeg: Boolean(prevContext.wantsNonVeg),
            wantsEggetarian: Boolean(prevContext.wantsEggetarian),
            wantsSpicy: Boolean(prevContext.wantsSpicy),
            maxPrice: prevContext.maxPrice,
            minRating: prevContext.minRating,
          };
          const res = await runCityWideSearch(cheaperIntent, allRestaurants);
          const sortedCheaper = [...res.dishes].sort((a, b) => a.price - b.price);
          if (sortedCheaper.length > 0) {
            dishes = sortedCheaper.slice(0, 6);
            restaurants = res.restaurants;
            const lines = dishes
              .map((d) => `- **${d.name}** — ${d.restaurantName || d.restaurant_id} · ₹${d.price}`)
              .join("\n");
            reply = `Here are the **lowest-priced** matching options in **${cheaperIntent.targetCity}**:\n\n${lines}`;
            nextContext = {
              ...res.nextContext,
              lastDishIds: dishes.map((d) => d.id),
            };
          } else {
            reply = res.reply;
            nextContext = res.nextContext;
          }
        }
        // 0b-ingredient. Positive allergen profile-conflict guard & unverified ingredient notice (0 MCP calls!)
        else if (
          !isForOther &&
          nluResult.parsedIntent.includedAllergens.length > 0 &&
          nluResult.parsedIntent.includedAllergens.some((a) =>
            getEffectiveProfileAllergens(authProfile, prevContext.tempAllergenOverride).includes(a)
          )
        ) {
          const effectiveBlocked = getEffectiveProfileAllergens(
            authProfile,
            prevContext.tempAllergenOverride
          );
          const conflicts = nluResult.parsedIntent.includedAllergens.filter((a) =>
            effectiveBlocked.includes(a)
          );
          const res = buildAllergenProfileBlockResponse({ conflicts, prevContext });
          reply = res.reply;
          dishes = [];
          restaurants = [];
          nextContext = res.nextContext;
        } else if (
          nluResult.parsedIntent.ingredientQuery &&
          (nluResult.parsedIntent.ingredientQuery === "cheese" ||
            nluResult.parsedIntent.ingredientQuery === "milk") &&
          nluResult.parsedIntent.foodTokens.filter(
            (t) => t !== "cheese" && t !== "milk"
          ).length === 0
        ) {
          const res = buildIngredientClarifyResponse({
            ingredient: nluResult.parsedIntent.ingredientQuery,
            isForOther,
            recipientLabel: activeRecipientLabel,
            effectiveBlockedAllergens: getEffectiveProfileAllergens(
              authProfile,
              prevContext.tempAllergenOverride
            ),
            prevContext,
          });
          reply = res.reply;
          dishes = [];
          restaurants = [];
          nextContext = res.nextContext;
        }
        // 0b-category. Standalone recipient switch back to self, ambiguous dairy category, or broad "for my friend" (0 MCP calls!)
        else if (
          isStandaloneSelfRecipientSwitch(originalMessage) ||
          isStandaloneSelfRecipientSwitch(message)
        ) {
          const savedAllergens = (authProfile.allergens || []).map((a) =>
            String(a).trim().toLowerCase()
          );
          const res = buildSelfSwitchResponse({
            diet: authProfile.diet,
            formatDietLabel,
            savedAllergens,
            hadDairyPromptBeforeSwitch,
            city,
            prevContext,
          });
          reply = res.reply;
          nextContext = res.nextContext;
        } else if (
          isAmbiguousDairyCategoryQuery(originalMessage) ||
          isAmbiguousDairyCategoryQuery(message)
        ) {
          const savedAllergens = (authProfile.allergens || []).map((a) =>
            String(a).trim().toLowerCase()
          );
          const res = buildDairyCategoryClarifyResponse({
            isForOther,
            recipientLabel: activeRecipientLabel,
            savedAllergens,
            city,
            prevContext,
          });
          reply = res.reply;
          nextContext = res.nextContext;
        } else if (
          isForOther &&
          nluResult.intent === "clarify" &&
          nluResult.clarificationQuestion &&
          requestRecipientInfo.mentioned
        ) {
          reply = nluResult.clarificationQuestion;
          nextContext = {
            ...prevContext,
            recipient: "other",
            recipientLabel: activeRecipientLabel,
            pendingAction: "clarify_request",
            pendingQuestion: reply,
          };
        }
        // 0b-healthy. Healthy food recommendations (NEVER silently fall back to Bengaluru, NEVER show other cities!)
        else if (
          (isHealthyFoodIntent(originalMessage) || isHealthyFoodIntent(message)) &&
          nluResult.cartAction.type === "none" &&
          nluResult.parsedIntent.foodTokens.length === 0
        ) {
          const targetCity = resolveHealthyCity({
            explicitCity: nluResult.parsedIntent.explicitCity,
            authenticatedCity,
          });
          if (!targetCity) {
            reply =
              "Which city should I search for healthy food options? Please set your delivery city or mention one (for example: **\"healthy food in Mumbai\"** or **\"healthy food in Hyderabad\"**).";
            nextContext = {
              ...prevContext,
              pendingAction: "clarify_request",
              pendingQuestion: reply,
            };
          } else {
            const healthyIntent = applyProfileToIntent(
              {
                ...nluResult.parsedIntent,
                targetCity,
                foodQuery: "",
                foodTokens: [],
                foodItems: [],
                cuisine: undefined,
              },
              authProfile,
              prevContext.tempAllergenOverride
            );
            const allRestaurants = await loadRestaurantsCached();
            const openInCity = allRestaurants.filter(
              (r) =>
                r.is_open &&
                r.city.toLowerCase() === targetCity.toLowerCase()
            );
            let candidateDishes: Dish[] = [];
            const fast = await tryFastDishSearch(healthyIntent, customerCoords);
            if (fast) {
              candidateDishes = fast.dishes;
            } else {
              // Fallback: prefer Healthy-cuisine restaurants first; scan open restaurants in resolved city.
              const healthyRests = openInCity.filter(
                (r) => r.cuisine.toLowerCase() === "healthy"
              );
              const scanTargets = healthyRests.length ? healthyRests : openInCity;
              const scans = await mapWithConcurrency(
                scanTargets,
                MENU_SCAN_CONCURRENCY,
                async (rest) => {
                  const mr = await invoke<{ dishes?: Dish[] }>(
                    "get_menu",
                    { restaurant_id: rest.id },
                    (d) => `Loaded ${d.dishes?.length || 0} dishes from ${rest.name}`,
                    { cached: true }
                  );
                  return (mr.data.dishes || []).map((d) => ({
                    ...d,
                    restaurantName: rest.name,
                    cuisine: rest.cuisine,
                  }));
                }
              );
              candidateDishes = scans.flat();
            }

            const selected = selectHealthyDishesInCity({
              allRestaurants,
              candidateDishes,
              targetCity,
              intent: healthyIntent,
            });

            if (selected.dishes.length === 0) {
              // Strictly honest: NO cross-city substitutes!
              reply = `Sorry, I couldn't find any healthy dishes currently available in **${targetCity}** matching your dietary and allergen requirements.\n\n${HEALTHY_NUTRITION_LIMITATION_NOTE}`;
              dishes = [];
              restaurants = [];
              nextContext = {
                ...prevContext,
                city: targetCity,
                activeRestaurantId: undefined,
                pendingAction: null,
                pendingQuestion: null,
                lastDishIds: [],
                lastRestaurantIds: [],
              };
            } else {
              dishes = selected.dishes;
              restaurants = selected.restaurants;
              const topLines = selected.dishes.slice(0, 6).map((d) => {
                const rating =
                  typeof d.rating === "number" ? `${d.rating.toFixed(1)} ★` : "N/A";
                return `- **${d.name}** — ${d.restaurantName || d.restaurant_id} · ₹${d.price} · ${rating}`;
              });
              const unknownNote =
                selected.unknownAllergenCount > 0
                  ? `\n\n*Allergen notice:* ${selected.unknownAllergenCount} item(s) had incomplete allergen metadata — please verify directly with the restaurant.`
                  : "";
              reply = `I found **${selected.dishes.length}** healthy option${selected.dishes.length === 1 ? "" : "s"} in **${targetCity}**:\n\n${topLines.join("\n")}\n\n${HEALTHY_NUTRITION_LIMITATION_NOTE}${unknownNote}\n\nSelect any item below to add it to your cart.`;
              nextContext = {
                ...prevContext,
                city: targetCity,
                activeRestaurantId: undefined,
                pendingAction: null,
                pendingQuestion: null,
                lastDishIds: selected.dishes.slice(0, 20).map((d) => d.id),
                lastRestaurantIds: selected.restaurants.map((r) => r.id),
              };
            }
          }
        }
        // 0b. Ambiguous spelling clarification (do NOT guess when multiple dataset words tie!)
        else if (spellResult.ambiguities.length > 0 && !requestedDietChange) {
          const amb = spellResult.ambiguities[0];
          const opts = amb.options.map((o) => `**${o}**`).join(", ");
          reply = `I found multiple close matches for **'${amb.from}'**: ${opts}. Which one did you mean?`;
          nextContext = {
            ...prevContext,
            pendingAction: "clarify_request",
            pendingQuestion: reply,
          };
        }
        else if (isTrackIntent && trackIdMatch) {
          const res = await invoke<{ order?: Order; message?: string }>(
            "track_order",
            { order_id: trackIdMatch[1] },
            (d, err) => (err ? d.message || "Order not found" : `Status: ${d.order?.status}`)
          );
          if (!res.isError && res.data.order) {
            order = res.data.order;
            reply = formatOrderTrackingMarkdown(order);
          } else {
            reply = res.data.message || "I could not find that order.";
          }
        } else if (isTrackIntent) {
          let latestId: string | undefined;
          try {
            const listRes = await fetch(
              `${COMMERCE_API_URL}/api/orders/user/${encodeURIComponent(userId)}`,
              {
                cache: "no-store",
                headers: { Authorization: `Bearer ${authToken}` },
                signal: AbortSignal.timeout(5000),
              }
            );
            if (listRes.ok) {
              const listJson = (await listRes.json()) as { orders?: Order[] };
              const list = Array.isArray(listJson.orders) ? listJson.orders : [];
              const latest = pickLatestOrder(list);
              if (latest) latestId = latest._id;
            }
          } catch {
            latestId = undefined;
          }

          if (!latestId) {
            reply = `I couldn't find any recent orders for **${userId}**. Place an order first or share your 24-character order ID (for example, **"Track <order-id>"**).`;
          } else {
            const res = await invoke<{ order?: Order; message?: string }>(
              "track_order",
              { order_id: latestId },
              (d, err) => (err ? d.message || "Order not found" : `Status: ${d.order?.status}`)
            );
            if (!res.isError && res.data.order) {
              order = res.data.order;
              reply = formatOrderTrackingMarkdown(order);
            } else {
              reply = res.data.message || "I could not retrieve your latest order status.";
            }
          }
        }
        // 2. Cancel order
        else if (/\bcancel\b/i.test(lower) && /\b([a-f0-9]{24})\b/i.test(message)) {
          const orderId = message.match(/\b([a-f0-9]{24})\b/i)![1];
          const res = await invoke<{ order?: Order; message?: string }>(
            "cancel_order",
            { user_id: userId, order_id: orderId },
            (d, err) => (err ? d.message || "Unable to cancel" : `Order ${d.order?.status}`)
          );
          if (!res.isError && res.data.order) {
            order = res.data.order;
            reply = `Order **${order._id}** has been cancelled.`;
          } else {
            reply = res.data.message || "This order could not be cancelled.";
          }
        }
        // 3. Explicit order confirmation (standalone "yes"/"ok" ONLY for <= ₹2,000 previews!
        // Orders strictly > ₹2,000 require explicit approval naming the exact full amount.)
        else if (
          (confirmationId || prevContext.pendingConfirmationId) &&
          (prevContext.pendingAction === "confirm_high_value_order"
            ? /\b(confirm|place (?:the |my )?order|approve|yes|ok|okay|sure|go ahead)\b/i.test(lower)
            : /\b(confirm|place (?:the |my )?order|approve|yes,?\s*place)\b/i.test(lower) ||
              (isAffirmative && prevContext.pendingAction === "confirm_order"))
        ) {
          const effectiveConfirmationId =
            confirmationId || prevContext.pendingConfirmationId!;
          const isHighValuePending =
            prevContext.pendingAction === "confirm_high_value_order" ||
            (typeof prevContext.pendingConfirmationAmount === "number" &&
              prevContext.pendingConfirmationAmount > EXTRA_CONFIRMATION_THRESHOLD);

          if (!deliveryAddress) {
            reply =
              "Before I place your order, please enter and confirm your delivery address using the **Delivery address** bar above.";
            nextContext = { ...prevContext, pendingAction: "provide_address" };
          } else if (isHighValuePending) {
            const expectedAmount = prevContext.pendingConfirmationAmount;
            const approvedAmount = parseApprovedAmount(message);
            const hasExplicitApprovalVerb = /\b(approve|confirm|place\s+(?:the\s+|my\s+)?order)\b/i.test(
              lower
            );
            if (
              !expectedAmount ||
              !hasExplicitApprovalVerb ||
              approvedAmount === null ||
              Math.abs(approvedAmount - expectedAmount) > 0.005
            ) {
              const displayAmt =
                typeof expectedAmount === "number"
                  ? `₹${expectedAmount.toFixed(2)}`
                  : "the exact total amount";
              reply = `**Additional confirmation required (order above ₹${EXTRA_CONFIRMATION_THRESHOLD}):** A vague reply like **"${message}"** is not sufficient to place this high-value order.\n\nPlease explicitly approve the full amount by replying **"I approve ${displayAmt}"** or clicking **Approve ${displayAmt} & place order** above.`;
              nextContext = {
                ...prevContext,
                pendingAction: "confirm_high_value_order",
                pendingConfirmationId: effectiveConfirmationId,
                pendingConfirmationAmount: expectedAmount,
                pendingQuestion: `Explicitly approve ${displayAmt} to place this order.`,
              };
            } else {
              // Step 2: obtain server-issued high-value approval token bound to confirmation/user/cart/total.
              let extraToken: string | null = null;
              let approvalError: string | null = null;
              try {
                const approvalRes = await fetch(
                  `${COMMERCE_API_URL}/api/orders/confirm-high-value`,
                  {
                    method: "POST",
                    headers: {
                      "Content-Type": "application/json",
                      Authorization: `Bearer ${authToken}`,
                    },
                    body: JSON.stringify({
                      user_id: userId,
                      confirmation_id: effectiveConfirmationId,
                      approved_amount: approvedAmount,
                    }),
                    signal: AbortSignal.timeout(8000),
                  }
                );
                const approvalJson = (await approvalRes.json().catch(() => ({}))) as {
                  success?: boolean;
                  message?: string;
                  extra_confirmation_token?: string;
                };
                if (!approvalRes.ok || !approvalJson.extra_confirmation_token) {
                  approvalError =
                    approvalJson.message ||
                    "Unable to verify high-value order approval.";
                } else {
                  extraToken = approvalJson.extra_confirmation_token;
                }
              } catch (err) {
                approvalError =
                  err instanceof Error
                    ? `Unable to reach approval service: ${err.message}`
                    : "Unable to reach approval service.";
              }

              if (!extraToken) {
                reply = approvalError || "High-value approval failed.";
              } else {
                const res = await invoke<{ order?: Order; message?: string }>(
                  "place_order",
                  {
                    user_id: userId,
                    confirmation_id: effectiveConfirmationId,
                    delivery_address: deliveryAddress,
                    extra_confirmation_token: extraToken,
                    ...(customerCoords
                      ? { delivery_lat: customerCoords.lat, delivery_lng: customerCoords.lng }
                      : {}),
                  },
                  (d, err) =>
                    err
                      ? d.message || "Order placement failed"
                      : `Placed order ${d.order?._id} (₹${d.order?.total_amount})`
                );
                if (!res.isError && res.data.order) {
                  order = res.data.order;
                  previewCleared = true;
                  const restoredNote = prevContext.tempAllergenOverride
                    ? `\n\n*Temporary override ended:* All saved restrictions (**${(authProfile.allergens || []).join(", ")}**) have been automatically restored for future orders.`
                    : "";
                  reply = `High-value order approved and placed successfully!${restoredNote}\n\n${formatOrderTrackingMarkdown(order)}`;
                  nextContext = applyProfileToContext(
                    {
                      ...prevContext,
                      tempAllergenOverride: null,
                      excludedAllergens: authProfile.allergens || [],
                      pendingAction: null,
                      pendingQuestion: null,
                      pendingConfirmationId: undefined,
                      pendingConfirmationAmount: undefined,
                      suggestedCities: [],
                    },
                    authProfile
                  );
                } else {
                  reply =
                    res.data.message || "Could not place the high-value order.";
                }
              }
            }
          } else {
            const res = await invoke<{ order?: Order; message?: string }>(
              "place_order",
              {
                user_id: userId,
                confirmation_id: effectiveConfirmationId,
                delivery_address: deliveryAddress,
                ...(customerCoords
                  ? { delivery_lat: customerCoords.lat, delivery_lng: customerCoords.lng }
                  : {}),
              },
              (d, err) =>
                err
                  ? d.message || "Order placement failed"
                  : `Placed order ${d.order?._id} (₹${d.order?.total_amount})`
            );
            if (!res.isError && res.data.order) {
              order = res.data.order;
              previewCleared = true;
              const restoredNote = prevContext.tempAllergenOverride
                ? `\n\n*Temporary override ended:* All saved restrictions (**${(authProfile.allergens || []).join(", ")}**) have been automatically restored for future orders.`
                : "";
              reply = `Order placed successfully!${restoredNote}\n\n${formatOrderTrackingMarkdown(order)}`;
              nextContext = applyProfileToContext(
                {
                  ...prevContext,
                  tempAllergenOverride: null,
                  excludedAllergens: authProfile.allergens || [],
                  pendingAction: null,
                  pendingQuestion: null,
                  pendingConfirmationId: undefined,
                  pendingConfirmationAmount: undefined,
                  suggestedCities: [],
                },
                authProfile
              );
            } else {
              reply = res.data.message || "Could not place the order with that confirmation ID.";
            }
          }
        }
        // 3b. Contextual short affirmative replies ("ok", "yes", "yeah", "sure")
        // NEVER treat standalone confirmation words as dish searches!
        else if (isAffirmative) {
          const cities = prevContext.suggestedCities || [];
          if (prevContext.pendingAction === "choose_alternative_city" && cities.length > 1) {
            const listText = cities.map((c) => `**${c}**`).join(", ");
            const qText = `Which city would you like me to search: ${listText}?`;
            reply = `${qText}${prevContext.foodQuery ? ` I'll keep your **${prevContext.foodQuery}** search and filters ready.` : ""}`;
            suggestedCities = cities;
            nextContext = {
              ...prevContext,
              pendingAction: "choose_alternative_city",
              pendingQuestion: qText,
              suggestedCities: cities,
            };
          } else if (
            prevContext.pendingAction === "choose_alternative_city" &&
            cities.length === 1 &&
            (prevContext.foodQuery || prevContext.cuisine)
          ) {
            // Single suggested city — reuse the exact same shared search pipeline!
            const targetCity = cities[0];
            const baseIntent = parseFoodIntent(
              prevContext.foodQuery || prevContext.cuisine || "",
              targetCity
            );
            const merged = mergeIntentWithContext(
              { ...baseIntent, targetCity, explicitCity: targetCity },
              prevContext,
              targetCity
            );
            const targetedFilter = merged.cuisine
              ? { city: targetCity, cuisine: merged.cuisine }
              : undefined;
            const allRestaurants = await loadRestaurantsCached(targetedFilter);
            const res = await runCityWideSearch(merged, allRestaurants);
            reply = res.reply;
            dishes = res.dishes;
            restaurants = res.restaurants;
            suggestedCities = res.suggestedCities;
            nextContext = res.nextContext;
          } else if (prevContext.pendingAction === "provide_address") {
            reply =
              "Please type your delivery address in the **Delivery address** bar above, then click **Look up** and **Confirm** so I can calculate accurate distance and ETA.";
            nextContext = { ...prevContext, pendingAction: "provide_address" };
          } else if (prevContext.pendingAction === "confirm_order" && !confirmationId) {
            reply =
              "There is no active order preview to confirm yet. Say **preview order** once your cart has items and your delivery address is confirmed.";
            nextContext = { ...prevContext, pendingAction: null, pendingQuestion: null };
          } else {
            reply =
              "Sure — what would you like me to do next? Share a dish name, a restaurant, a city, or ask to **view cart** / **preview order**.";
            nextContext = { ...prevContext, pendingAction: "clarify_request", pendingQuestion: reply };
          }
        }
        // 3c. Contextual negative replies ("no", "nope", "nah", "skip")
        else if (isNegative) {
          reply =
            "No problem! Let me know if you'd like to try a different dish, cuisine, city, or budget.";
          nextContext = {
            ...prevContext,
            pendingAction: null,
            pendingQuestion: null,
            suggestedCities: [],
          };
        }
        // 3d. Short reference replies ("same", "that one", "another")
        else if (shortRef === "same") {
          if (prevContext.foodQuery) {
            reply = prevContext.lastDishIds?.length
              ? `I'm still showing results for **${prevContext.foodQuery}** in **${prevContext.city || city}**. Tap **Add** on any dish card above, or tell me the dish ID (e.g., **"Add D0001"**).`
              : `Your last search was **${prevContext.foodQuery}**. Would you like me to search it in another city or adjust the budget/filters?`;
          } else {
            reply =
              "Could you clarify which dish or restaurant you meant? Tell me a dish name, restaurant name, or ID.";
          }
          nextContext = { ...prevContext, pendingAction: "clarify_request" };
        } else if (shortRef === "another") {
          if ((prevContext.suggestedCities || []).length > 0) {
            const listText = prevContext.suggestedCities!.map((c) => `**${c}**`).join(", ");
            reply = `Sure — which city would you like to try instead: ${listText}?`;
            suggestedCities = prevContext.suggestedCities!;
            nextContext = {
              ...prevContext,
              pendingAction: "choose_alternative_city",
              suggestedCities,
            };
          } else if (
            (prevContext.includedAllergens?.length || 0) > 0 ||
            (prevContext.excludedAllergens?.length || 0) > 0 ||
            Boolean(prevContext.foodQuery)
          ) {
            const allRestaurants = await loadRestaurantsCached({ city: prevContext.city || city });
            const repeatIntent: ParsedFoodIntent = {
              rawMessage: message,
              targetCity: prevContext.city || city,
              cuisine: prevContext.cuisine,
              foodQuery: prevContext.foodQuery || "",
              foodTokens: prevContext.foodTokens || [],
              foodItems: [],
              variant: prevContext.variant,
              spiceLevel: prevContext.spiceLevel,
              minSpiceLevel: prevContext.minSpiceLevel,
              maxSpiceLevel: prevContext.maxSpiceLevel,
              minRating: prevContext.minRating,
              maxPrice: prevContext.maxPrice,
              maxDistanceKm: prevContext.maxDistanceKm,
              maxEtaMinutes: prevContext.maxEtaMinutes,
              wantsVeg: Boolean(prevContext.wantsVeg),
              wantsVegan: Boolean(prevContext.wantsVegan),
              wantsJain: Boolean(prevContext.wantsJain),
              wantsNonVeg: Boolean(prevContext.wantsNonVeg),
              wantsEggetarian: Boolean(prevContext.wantsEggetarian),
              wantsSpicy: Boolean(prevContext.wantsSpicy),
              excludedAllergens: prevContext.excludedAllergens || [],
              includedAllergens: prevContext.includedAllergens || [],
              excludedIngredients: prevContext.excludedIngredients || [],
              clearFlags: {},
            };
            const res = await runCityWideSearch(repeatIntent, allRestaurants);
            const seenSet = new Set([
              ...(prevContext.lastDishIds || []),
              ...(prevContext.rejectedDishIds || []),
            ]);
            const unseen = res.dishes.filter((d) => !seenSet.has(d.id));
            if (unseen.length > 0) {
              dishes = unseen.slice(0, 6);
              restaurants = res.restaurants;
              const lines = dishes
                .map((d) => `- **${d.name}** — ${d.restaurantName || d.restaurant_id} · ₹${d.price}`)
                .join("\n");
              reply = `Here ${dishes.length === 1 ? "is another option" : `are **${dishes.length}** more options`} matching your active filters in **${repeatIntent.targetCity}**:\n\n${lines}\n\nSelect any item below to add it to your cart.`;
              nextContext = {
                ...res.nextContext,
                lastDishIds: [...new Set([...seenSet, ...dishes.map((d) => d.id)])],
              };
            } else {
              reply = prevContext.foodQuery
                ? `I've shown all matching options for **${prevContext.foodQuery}** in **${repeatIntent.targetCity}**. Would you like to adjust the dish, city, diet, or budget?`
                : `I've shown all matching options for your active filters in **${repeatIntent.targetCity}**. Would you like to adjust your filters or try another city?`;
              nextContext = { ...prevContext, pendingAction: "clarify_request" };
            }
          } else {
            reply = "Which dish, cuisine, or restaurant would you like to explore instead?";
            nextContext = { ...prevContext, pendingAction: "clarify_request" };
          }
        }
        // 4. Order preview (requires real delivery address; fresh uncached allergen revalidation!)
        else if (isOrderPreviewIntent) {
          if (!deliveryAddress) {
            reply =
              "Before I prepare your order preview, please share your **delivery address** using the **Delivery address** button above so I can look up coordinates, distance, and delivery ETA accurately.";
            nextContext = { ...prevContext, pendingAction: "provide_address" };
          } else if (!customerCoords && !addressConfirmed) {
            reply = `I have the address text **"${deliveryAddress}"**, but its coordinates haven't been confirmed yet. Click **Delivery address** above to resolve and confirm the address (or enter coordinates) so I can calculate accurate distance and ETA.`;
            nextContext = { ...prevContext, pendingAction: "provide_address" };
          } else {
            // M5 orphaned-confirmation fix: revalidate cart allergen, vegan & ingredient restrictions
            // BEFORE calling preview_order so blocked carts never create Confirmation records in MongoDB.
            const activeAllergens = prevContext.wantsVegan
              ? [...new Set([...(prevContext.excludedAllergens || []), "dairy", "egg"])]
              : prevContext.excludedAllergens || [];
            const activeIngredients = prevContext.excludedIngredients || [];
            const preAllergenConflicts: string[] = [];
            const preIngredientConflicts: string[] = [];
            let preUnknownAllergen = false;
            let preUnknownIngredient = false;
            let preRestMeta: Restaurant | undefined;
            let preRestName: string | undefined;
            let preMatchedMenuItems: Dish[] = [];
            let precheckedRestId: string | undefined;

            if (activeAllergens.length > 0 || prevContext.wantsVegan || activeIngredients.length > 0) {
              try {
                const cartRes = await callMcpTool<{ cart?: { items?: CartItem[] } }>(
                  "view_cart",
                  { user_id: userId },
                  { timeoutMs: 3000, authToken }
                );
                const preItems = cartRes.data.cart?.items || [];
                const preRestId = preItems[0]?.restaurant_id;
                if (preItems.length > 0 && preRestId) {
                  precheckedRestId = preRestId;
                  const preItemIds = new Set(preItems.map((i) => i.dish_id));
                  const [restRes, menuRes] = await Promise.all([
                    callMcpToolCached<{ restaurants?: Restaurant[] }>(
                      "search_restaurants",
                      {},
                      { timeoutMs: 3000, authToken }
                    ),
                    callMcpTool<{ restaurant?: string; dishes?: Dish[] }>(
                      "get_menu",
                      { restaurant_id: preRestId },
                      { timeoutMs: 3000, authToken }
                    ),
                  ]);
                  preRestMeta = restRes.data.restaurants?.find((r) => r.id === preRestId);
                  preRestName = preRestMeta?.name || menuRes.data.restaurant;
                  preMatchedMenuItems = (menuRes.data.dishes || []).filter((d) =>
                    preItemIds.has(d.id)
                  );
                  if (activeAllergens.length > 0) {
                    for (const item of preMatchedMenuItems) {
                      const check = checkDishAllergens(item, activeAllergens);
                      if (check.status === "conflict") {
                        preAllergenConflicts.push(
                          `${item.name} (${item.id}) contains ${check.conflicts.join(", ")}`
                        );
                      } else if (check.status === "unknown") {
                        preUnknownAllergen = true;
                      }
                    }
                    if (preMatchedMenuItems.length < preItems.length) {
                      preUnknownAllergen = true;
                    }
                  }
                  if (prevContext.wantsVegan) {
                    for (const item of preMatchedMenuItems) {
                      if (item.veg_type !== "veg") {
                        preAllergenConflicts.push(
                          `${item.name} (${item.id}) is not vegetarian (${item.veg_type})`
                        );
                      }
                    }
                  }
                  if (activeIngredients.length > 0) {
                    for (const item of preMatchedMenuItems) {
                      const ingCheck = checkDishIngredients(item, activeIngredients);
                      if (ingCheck.status === "conflict") {
                        preIngredientConflicts.push(
                          `${item.name} (${item.id}) contains ${ingCheck.conflicts.join(", ")}`
                        );
                      } else if (ingCheck.status === "unknown") {
                        preUnknownIngredient = true;
                      }
                    }
                    if (preMatchedMenuItems.length < preItems.length) {
                      preUnknownIngredient = true;
                    }
                  }
                }
              } catch {
                if (activeAllergens.length > 0) preUnknownAllergen = true;
                if (activeIngredients.length > 0) preUnknownIngredient = true;
              }
            }

            if (preAllergenConflicts.length > 0 || preIngredientConflicts.length > 0) {
              preview = null;
              previewCleared = true;
              const allBlocks = [...preAllergenConflicts, ...preIngredientConflicts];
              reply = `**Dietary / allergen safety block:** I cannot prepare an order confirmation because your cart conflicts with your active restrictions:\n${allBlocks.map((c) => `- ${c}`).join("\n")}\n\nPlease remove the conflicting item(s) from your cart before checking out.`;
              nextContext = { ...prevContext, pendingAction: null, pendingQuestion: null };
            } else {
            const res = await invoke<Omit<OrderPreview, "createdAtMs"> & { message?: string }>(
              "preview_order",
              {
                user_id: userId,
                delivery_address: deliveryAddress,
                ...(customerCoords
                  ? { delivery_lat: customerCoords.lat, delivery_lng: customerCoords.lng }
                  : {}),
              },
              (d, err) =>
                err
                  ? d.message || "Preview failed"
                  : `Confirmation ${d.confirmation_id?.slice(0, 8)}… · ₹${d.total_amount}`
            );
            if (!res.isError && res.data.confirmation_id) {
              preview = { ...res.data, createdAtMs: Date.now() };
              const restId = preview.items[0]?.restaurant_id;
              let restaurantName = preRestName || restId || "Selected restaurant";

              const itemIds = new Set(preview.items.map((i) => i.dish_id));
              const allergenConflicts: string[] = [];
              const ingredientConflicts: string[] = [];
              let hasUnknownAllergen = preUnknownAllergen;
              let hasUnknownIngredient = preUnknownIngredient;

              if (restId && restId === precheckedRestId && preMatchedMenuItems.length > 0) {
                const preps = preMatchedMenuItems
                  .filter((d) => typeof d.prep_minutes === "number")
                  .map((d) => d.prep_minutes as number);
                const prepMinutes = preps.length ? Math.max(...preps) : DEFAULT_PREP_MINUTES;
                if (
                  preRestMeta &&
                  customerCoords &&
                  typeof preview.estimated_eta_minutes !== "number" &&
                  preview.delivery_available !== false
                ) {
                  const est = computeDeliveryEstimate({
                    restaurantLat: preRestMeta.lat,
                    restaurantLng: preRestMeta.lng,
                    customerCoords,
                    prepMinutes,
                  });
                  if (est) {
                    preview = {
                      ...preview,
                      delivery_lat: customerCoords.lat,
                      delivery_lng: customerCoords.lng,
                      ...est,
                    };
                  }
                }
              } else if (restId) {
                try {
                  // Fresh uncached menu read for transactional allergen & ingredient safety revalidation.
                  const [restRes, menuRes] = await Promise.all([
                    callMcpToolCached<{ restaurants?: Restaurant[] }>(
                      "search_restaurants",
                      {},
                      { timeoutMs: 3000, authToken }
                    ),
                    callMcpTool<{ restaurant?: string; dishes?: Dish[] }>(
                      "get_menu",
                      { restaurant_id: restId },
                      { timeoutMs: 3000, authToken }
                    ),
                  ]);
                  const restMeta = restRes.data.restaurants?.find((r) => r.id === restId);
                  if (restMeta?.name) restaurantName = restMeta.name;
                  else if (menuRes.data.restaurant) restaurantName = menuRes.data.restaurant;

                  const matchedMenuItems = (menuRes.data.dishes || []).filter((d) =>
                    itemIds.has(d.id)
                  );
                  if (activeAllergens.length > 0) {
                    for (const item of matchedMenuItems) {
                      const check = checkDishAllergens(item, activeAllergens);
                      if (check.status === "conflict") {
                        allergenConflicts.push(
                          `${item.name} (${item.id}) contains ${check.conflicts.join(", ")}`
                        );
                      } else if (check.status === "unknown") {
                        hasUnknownAllergen = true;
                      }
                    }
                    if (matchedMenuItems.length < preview.items.length) {
                      hasUnknownAllergen = true;
                    }
                  }
                  if (prevContext.wantsVegan) {
                    for (const item of matchedMenuItems) {
                      if (item.veg_type !== "veg") {
                        allergenConflicts.push(
                          `${item.name} (${item.id}) is not vegetarian (${item.veg_type})`
                        );
                      }
                    }
                  }
                  if (activeIngredients.length > 0) {
                    for (const item of matchedMenuItems) {
                      const ingCheck = checkDishIngredients(item, activeIngredients);
                      if (ingCheck.status === "conflict") {
                        ingredientConflicts.push(
                          `${item.name} (${item.id}) contains ${ingCheck.conflicts.join(", ")}`
                        );
                      } else if (ingCheck.status === "unknown") {
                        hasUnknownIngredient = true;
                      }
                    }
                    if (matchedMenuItems.length < preview.items.length) {
                      hasUnknownIngredient = true;
                    }
                  }

                  const preps = matchedMenuItems
                    .filter((d) => typeof d.prep_minutes === "number")
                    .map((d) => d.prep_minutes as number);
                  const prepMinutes = preps.length ? Math.max(...preps) : DEFAULT_PREP_MINUTES;

                  if (
                    restMeta &&
                    customerCoords &&
                    typeof preview.estimated_eta_minutes !== "number" &&
                    preview.delivery_available !== false
                  ) {
                    const est = computeDeliveryEstimate({
                      restaurantLat: restMeta.lat,
                      restaurantLng: restMeta.lng,
                      customerCoords,
                      prepMinutes,
                    });
                    if (est) {
                      preview = {
                        ...preview,
                        delivery_lat: customerCoords.lat,
                        delivery_lng: customerCoords.lng,
                        ...est,
                      };
                    }
                  }
                } catch {
                  if (activeAllergens.length > 0) hasUnknownAllergen = true;
                  if (activeIngredients.length > 0) hasUnknownIngredient = true;
                }
              }

              if (allergenConflicts.length > 0 || ingredientConflicts.length > 0) {
                preview = null;
                previewCleared = true;
                const allBlocks = [...allergenConflicts, ...ingredientConflicts];
                reply = `**Dietary / allergen safety block:** I cannot prepare an order confirmation because your cart conflicts with your active restrictions:\n${allBlocks.map((c) => `- ${c}`).join("\n")}\n\nPlease remove the conflicting item(s) from your cart before checking out.`;
                nextContext = { ...prevContext, pendingAction: null, pendingQuestion: null };
              } else {
                const lines = preview.items
                  .map((i) => `- ${i.quantity}× ${i.name} — ₹${(i.price * i.quantity).toFixed(2)}`)
                  .join("\n");
                const etaLines: string[] = [];
                if (typeof preview.distance_km === "number") {
                  etaLines.push(`- **Distance:** ${preview.distance_km.toFixed(1)} km`);
                }
                if (preview.delivery_available === false) {
                  etaLines.push(
                    `- **Delivery ETA:** ${preview.eta_unavailable_reason || "Out of local delivery range — check your delivery coordinates."}`
                  );
                } else if (typeof preview.estimated_eta_minutes === "number") {
                  etaLines.push(`- **Preparation time:** ${preview.prep_minutes ?? "?"} min`);
                  etaLines.push(
                    `- **Travel time:** ${preview.travel_minutes ?? "?"} min (@ ${preview.delivery_speed_kmh ?? 25} km/h)`
                  );
                  etaLines.push(
                    `- **Total estimated delivery time:** ${preview.estimated_eta_minutes} min`
                  );
                } else {
                  etaLines.push(
                    `- **Delivery ETA:** Unavailable until valid delivery coordinates are confirmed.`
                  );
                }
                const safetyNotes: string[] = [];
                if (hasUnknownAllergen) {
                  safetyNotes.push(
                    `- **Allergen notice:** Allergen metadata was incomplete for one or more items. Please verify directly with **${restaurantName}** before confirming.`
                  );
                } else if (activeAllergens.length) {
                  safetyNotes.push(
                    `- **Allergen check:** Checked against excluded allergens (${activeAllergens.join(", ")}). Still verify cross-contamination with the restaurant.`
                  );
                }
                if (prevContext.wantsVegan) {
                  safetyNotes.push(
                    `- **Vegan notice:** The menu dataset has no explicit vegan flag or full ingredient list; vegan suitability cannot be confirmed. Please verify directly with **${restaurantName}**.`
                  );
                }
                if (hasUnknownIngredient && activeIngredients.length) {
                  safetyNotes.push(
                    `- **Ingredient notice:** Ingredient-level data is unavailable to verify absence of **${activeIngredients.join(", ")}** (\`jain_friendly\` alone is not proof). Please verify directly with **${restaurantName}**.`
                  );
                }
                const safetyNote = safetyNotes.length ? `\n${safetyNotes.join("\n")}` : "";

                const requiresExtra =
                  Boolean(preview.requires_extra_confirmation) ||
                  preview.total_amount > EXTRA_CONFIRMATION_THRESHOLD;
                const highValueBlock = requiresExtra
                  ? `\n\n> **Additional confirmation required (total > ₹${EXTRA_CONFIRMATION_THRESHOLD}):** This order totals **₹${preview.total_amount.toFixed(2)}**. A simple "ok" or "yes" will not place it. Please reply **"I approve ₹${preview.total_amount.toFixed(2)}"** or click **Approve ₹${preview.total_amount.toFixed(2)} & place order** below.`
                  : `\n\nPlease reply **"Confirm order"** or click **Confirm & place order** below to approve.`;

                reply = `Please review your order preview and confirm before I place it:\n\n- **Restaurant:** ${restaurantName}${restId ? ` (${restId})` : ""}\n${lines}\n\n- **Total price:** ₹${preview.total_amount.toFixed(2)}\n- **Confirmed delivery address:** ${preview.delivery_address}\n${etaLines.join("\n")}${safetyNote}\n- **Confirmation ID:** \`${preview.confirmation_id}\`${highValueBlock}`;
                nextContext = {
                  ...prevContext,
                  pendingAction: requiresExtra
                    ? "confirm_high_value_order"
                    : "confirm_order",
                  pendingConfirmationId: preview.confirmation_id,
                  pendingConfirmationAmount: preview.total_amount,
                  pendingQuestion: requiresExtra
                    ? `Explicitly approve ₹${preview.total_amount.toFixed(2)} to place this order.`
                    : "Please confirm your order preview.",
                };
              }
            } else {
              reply = res.data.message || "Unable to generate order preview. Is your cart empty?";
            }
            }
          }
        }
        // 5. View cart (never hijack "Add ... to my cart", "Remove ... from my cart", or "Clear my cart")
        else if (
          /\b(view\s+(?:my\s+|the\s+)?cart|show\s+(?:my\s+|the\s+)?cart|see\s+(?:my\s+|the\s+)?cart|what'?s\s+in\s+(?:my|the)\s+cart|^\s*my\s+cart\s*$)\b/i.test(
            lower
          ) &&
          !/\b(add|remove|delete|drop|replace|swap|clear|empty|to\s+my\s+cart|from\s+my\s+cart)\b/i.test(
            lower
          )
        ) {
          const res = await invoke<{
            cart?: { items: CartItem[] };
            message?: string;
          }>(
            "view_cart",
            { user_id: userId },
            (d) => `${d.cart?.items?.length || 0} item(s) in cart`
          );
          const items = res.data.cart?.items || [];
          if (!items.length) {
            reply = "Your cart is empty. Ask me to find restaurants or dishes and add them anytime.";
          } else {
            reply = formatCartSummaryMarkdown(items).replace("**Updated cart:**", "Here is your current cart:");
          }
        }
        // 6. Conversational cart actions: add by ID/name/ordinal, update quantity, remove, replace
        else if (
          (() => {
            const action = classifyCartAction(message);
            if (action.type !== "none") return true;
            if (
              prevContext.pendingAction === "choose_cart_item" &&
              prevContext.pendingCartAction
            ) {
              return true;
            }
            if (
              (prevContext.pendingAction === "choose_dish_to_add" ||
                prevContext.pendingAction === "choose_replacement") &&
              (/\b(D\d{4})\b/i.test(message) ||
                /\b(first|1st|#1|second|2nd|#2|third|3rd|#3|fourth|4th|#4|last)\b/i.test(lower))
            ) {
              return true;
            }
            return false;
          })()
        ) {
          const fetchCartLive = async (): Promise<CartItem[]> => {
            const res = await invoke<{ cart?: { items: CartItem[] } }>(
              "view_cart",
              { user_id: userId },
              (d) => `${d.cart?.items?.length || 0} item(s) in cart`
            );
            return res.data.cart?.items || [];
          };

          const removeCartItemRest = async (
            targetDishId: string
          ): Promise<{ ok: boolean; items: CartItem[]; message: string }> => {
            try {
              const res = await fetch(
                `${COMMERCE_API_URL}/api/cart/${encodeURIComponent(userId)}/${encodeURIComponent(targetDishId)}`,
                {
                  method: "DELETE",
                  headers: { Authorization: `Bearer ${authToken}` },
                  signal: AbortSignal.timeout(8000),
                }
              );
              const data = (await res.json().catch(() => ({}))) as {
                message?: string;
                cart?: { items?: CartItem[] };
              };
              if (!res.ok) {
                return {
                  ok: false,
                  items: [],
                  message: data.message || `Could not remove ${targetDishId} from cart.`,
                };
              }
              return {
                ok: true,
                items: data.cart?.items || [],
                message: data.message || "Item removed",
              };
            } catch (err) {
              return {
                ok: false,
                items: [],
                message:
                  err instanceof Error
                    ? `Unable to remove ${targetDishId}: ${err.message}`
                    : `Unable to remove ${targetDishId}.`,
              };
            }
          };

          const fetchDishByIdAuthoritative = async (
            dishId: string
          ): Promise<
            | { status: "found"; dish: Dish }
            | { status: "not_found" }
            | { status: "unavailable" }
          > => {
            try {
              const res = await fetch(
                `${COMMERCE_API_URL}/api/dishes/${encodeURIComponent(dishId.toUpperCase())}`,
                {
                  method: "GET",
                  cache: "no-store",
                  signal: AbortSignal.timeout(resolveMcpTimeoutMs()),
                }
              );
              if (res.status === 404) {
                const errData = (await res.json().catch(() => null)) as {
                  success?: boolean;
                  message?: string;
                } | null;
                // Only treat 404 as authoritative "dish does not exist" when Commerce API returns its
                // explicit JSON error; a generic 404 (older deployment without this route) falls back safely.
                if (
                  errData &&
                  errData.success === false &&
                  typeof errData.message === "string" &&
                  /dish not found/i.test(errData.message)
                ) {
                  return { status: "not_found" };
                }
                return { status: "unavailable" };
              }
              if (!res.ok) return { status: "unavailable" };
              const data = (await res.json().catch(() => ({}))) as {
                success?: boolean;
                dish?: Dish;
              };
              if (
                data.success &&
                data.dish &&
                typeof data.dish.id === "string" &&
                data.dish.id.toUpperCase() === dishId.toUpperCase()
              ) {
                return { status: "found", dish: data.dish };
              }
              return { status: "unavailable" };
            } catch {
              return { status: "unavailable" };
            }
          };

          const addValidatedDish = async (
            dishId: string,
            qty: number,
            knownDish?: Dish | null,
            replaceOldDishId?: string,
            hintText?: string
          ): Promise<string> => {
            let targetDish: Dish | null = knownDish || null;
            let resolvedCandidateRestId: string | undefined = knownDish?.restaurant_id;
            let unknownWarn: string | undefined;

            // 1. Resolve authoritatively by dish ID via Commerce API first so adding an explicit
            // dish ID (e.g., D0093) works even when no restaurant menu is open or another restaurant is active.
            if (!targetDish) {
              const direct = await fetchDishByIdAuthoritative(dishId);
              if (direct.status === "found") {
                targetDish = direct.dish;
                resolvedCandidateRestId = direct.dish.restaurant_id;
              } else if (direct.status === "not_found") {
                return `I did **not** add \`${dishId}\` because I couldn't find that dish in the menu catalog.${
                  replaceOldDishId ? " Your existing cart item was left untouched." : ""
                }`;
              }
            }

            // 2. Fallback: resolve candidate restaurant(s) from hint text (ID or name) and session context,
            // then read their menus via MCP using the configured timeout (no brittle 3s cutoff).
            if (!targetDish) {
              const candidateRestIds: string[] = [];
              const pushCand = (rid?: string) => {
                if (!rid) return;
                const up = rid.trim().toUpperCase();
                if (up && !candidateRestIds.includes(up)) candidateRestIds.push(up);
              };

              pushCand(knownDish?.restaurant_id);
              const explicitRestIdMatch = hintText?.match(/\b(R\d{3,4})\b/i);
              if (explicitRestIdMatch) pushCand(explicitRestIdMatch[1]);

              if (hintText) {
                try {
                  const allRests = await loadRestaurantsCached();
                  const namedMatches = matchRestaurantsByName(
                    allRests,
                    hintText,
                    prevContext.city || city,
                    activeRestaurantId ? [activeRestaurantId] : prevContext.lastRestaurantIds
                  );
                  for (const m of namedMatches.slice(0, 2)) pushCand(m.id);
                } catch {
                  // Continue to session-context candidates if restaurant catalog load fails.
                }
              }

              pushCand(activeRestaurantId);
              for (const rid of (prevContext.lastRestaurantIds || []).slice(0, 3)) {
                pushCand(rid);
              }
              resolvedCandidateRestId = resolvedCandidateRestId || candidateRestIds[0];

              for (const rid of candidateRestIds) {
                try {
                  // Fresh uncached menu read before adding to cart.
                  const menuCheck = await callMcpTool<{ dishes?: Dish[] }>(
                    "get_menu",
                    { restaurant_id: rid },
                    { authToken }
                  );
                  const found =
                    menuCheck.data.dishes?.find(
                      (d) => d.id.toUpperCase() === dishId.toUpperCase()
                    ) || null;
                  if (found) {
                    targetDish = found;
                    resolvedCandidateRestId = found.restaurant_id || rid;
                    break;
                  }
                } catch {
                  // Try next candidate restaurant safely.
                }
              }
            }

            const hasActiveRestrictions =
              (prevContext.excludedAllergens || []).length > 0 ||
              (prevContext.excludedIngredients || []).length > 0 ||
              Boolean(prevContext.wantsVeg) ||
              Boolean(prevContext.wantsVegan) ||
              Boolean(prevContext.wantsJain) ||
              Boolean(prevContext.wantsEggetarian);

            if (targetDish) {
              const safety = validateDishForContext(targetDish, prevContext);
              if (!safety.ok) {
                return `I did **not** add ${safety.reason}${
                  replaceOldDishId ? " Your existing cart item was left untouched." : ""
                }`;
              }
              unknownWarn = safety.unknownAllergenWarning;
            } else if (hasActiveRestrictions) {
              // M5 [2d] fix: never add an unverified dish blindly when dietary/allergen restrictions are active.
              const menuHint = resolvedCandidateRestId
                ? ` Try again in a moment or open **Menu for ${resolvedCandidateRestId}** so I can verify it safely before adding.`
                : " Please try again in a moment so I can verify it safely before adding.";
              return `I did **not** add \`${dishId}\` because I couldn't retrieve and verify its dietary and allergen metadata right now.${menuHint}${
                replaceOldDishId ? " Your existing cart item was left untouched." : ""
              }`;
            }

            const addRes = await invoke<{
              message?: string;
              cart?: { items: CartItem[] };
            }>(
              "add_to_cart",
              { user_id: userId, dish_id: dishId, quantity: qty },
              (d, err) => (err ? d.message || "Failed to add" : `Added ${qty}× ${dishId}`)
            );
            if (addRes.isError) {
              return addRes.data.message || `Could not add \`${dishId}\` to your cart.`;
            }

            let finalItems = addRes.data.cart?.items || [];
            let replacedNote = "";
            if (replaceOldDishId && replaceOldDishId.toUpperCase() !== dishId.toUpperCase()) {
              const rm = await removeCartItemRest(replaceOldDishId);
              if (rm.ok) {
                finalItems = rm.items;
                replacedNote = `Replaced \`${replaceOldDishId}\` with **${targetDish?.name || dishId}** (\`${dishId}\`).\n\n`;
              } else {
                replacedNote = `Added **${targetDish?.name || dishId}** (\`${dishId}\`), but could not remove \`${replaceOldDishId}\`: ${rm.message}\n\n`;
              }
            }

            cartUpdated = true;
            updatedCartItems = finalItems;
            nextContext = {
              ...prevContext,
              lastCartDishId: dishId,
              replaceTargetDishId: undefined,
              pendingQuantity: undefined,
              pendingCartAction: null,
              pendingAction: null,
              pendingQuestion: null,
              activeRestaurantId: targetDish?.restaurant_id || prevContext.activeRestaurantId,
            };

            const cartTotal = finalItems.reduce((s, i) => s + i.price * i.quantity, 0);
            const extraConfirmNote =
              cartTotal > EXTRA_CONFIRMATION_THRESHOLD
                ? `\n\n> **Additional confirmation required (total > ₹${EXTRA_CONFIRMATION_THRESHOLD}):** Your cart total is **₹${cartTotal.toFixed(2)}**. When you preview and place this order, you must explicitly approve the exact full amount.`
                : "";
            const head = replacedNote
              ? replacedNote
              : `Added **${qty}× ${targetDish?.name || dishId}** (\`${dishId}\`) to your cart.\n\n`;
            const warnText = unknownWarn ? `${unknownWarn}\n\n` : "";
            return `${head}${warnText}${formatCartSummaryMarkdown(finalItems)}${extraConfirmNote}`;
          };

          const rawAction = classifyCartAction(message);
          let effectiveAction = rawAction;

          // Resolve pending clarification follow-ups cleanly.
          if (
            rawAction.type === "none" &&
            prevContext.pendingAction === "choose_cart_item" &&
            prevContext.pendingCartAction
          ) {
            if (prevContext.pendingCartAction === "update_quantity") {
              effectiveAction = {
                type: "update_quantity",
                quantity: prevContext.pendingQuantity ?? null,
                explicitDishId: message.match(/\b(D\d{4})\b/i)?.[1]?.toUpperCase(),
                targetQuery: message,
                ordinalRaw: /\b(first|1st|#1|second|2nd|#2|third|3rd|#3|fourth|4th|#4|last)\b/i.test(lower)
                  ? message
                  : undefined,
              };
            } else if (prevContext.pendingCartAction === "remove_item") {
              effectiveAction = {
                type: "remove_item",
                explicitDishId: message.match(/\b(D\d{4})\b/i)?.[1]?.toUpperCase(),
                targetQuery: message,
                ordinalRaw: /\b(first|1st|#1|second|2nd|#2|third|3rd|#3|fourth|4th|#4|last)\b/i.test(lower)
                  ? message
                  : undefined,
              };
            }
          } else if (
            rawAction.type === "none" &&
            (prevContext.pendingAction === "choose_dish_to_add" ||
              prevContext.pendingAction === "choose_replacement")
          ) {
            const explicitId = message.match(/\b(D\d{4})\b/i)?.[1]?.toUpperCase();
            effectiveAction = {
              type: "add_dish",
              explicitDishId: explicitId,
              dishQuery: explicitId ? "" : message,
              quantity:
                typeof prevContext.pendingQuantity === "number" &&
                prevContext.pendingQuantity >= 1
                  ? prevContext.pendingQuantity
                  : 1,
              ordinalRaw: /\b(first|1st|#1|second|2nd|#2|third|3rd|#3|fourth|4th|#4|last)\b/i.test(lower)
                ? message
                : undefined,
            };
          }

          if (effectiveAction.type === "clear_cart") {
            const reqRes = await invoke<{
              success?: boolean;
              already_empty?: boolean;
              confirmation_id?: string;
              distinct_count?: number;
              item_count?: number;
              total_amount?: number;
              message?: string;
            }>(
              "clear_cart",
              { user_id: userId },
              (d) =>
                d.already_empty
                  ? "cart already empty"
                  : `confirmation requested (${d.distinct_count ?? 0} dish(es))`
            );
            if (reqRes.data.already_empty || (reqRes.data.distinct_count ?? 0) === 0) {
              reply = "Your cart is already empty.";
              nextContext = {
                ...prevContext,
                pendingAction: null,
                pendingCartAction: null,
                pendingQuestion: null,
                pendingClearCartConfirmationId: undefined,
              };
            } else if (!reqRes.data.confirmation_id) {
              reply = "I could not prepare a clear-cart confirmation right now. Please try again.";
              nextContext = {
                ...prevContext,
                pendingAction: null,
                pendingQuestion: null,
                pendingClearCartConfirmationId: undefined,
              };
            } else {
              const distinctCount = reqRes.data.distinct_count ?? 0;
              const totalUnits = reqRes.data.item_count ?? 0;
              const totalAmt = reqRes.data.total_amount ?? 0;
              const qText = `Your cart currently has **${distinctCount}** dish${distinctCount === 1 ? "" : "es"} (**${totalUnits}** unit${totalUnits === 1 ? "" : "s"}, ₹${totalAmt.toFixed(2)}). Are you sure you want to remove all items and empty your cart?`;
              reply = `${qText}\n\nReply **"Yes"** to clear your cart or **"No"** to keep your items.`;
              nextContext = {
                ...prevContext,
                pendingAction: "confirm_clear_cart",
                pendingCartAction: null,
                pendingQuestion: qText,
                pendingClearCartConfirmationId: reqRes.data.confirmation_id,
              };
            }
          } else if (effectiveAction.type === "update_quantity") {
            const qty = effectiveAction.quantity;
            if (qty === null || qty < 1 || qty > MAX_CART_ITEM_QUANTITY) {
              reply = `Please choose a valid quantity between **1** and **${MAX_CART_ITEM_QUANTITY}**.`;
            } else {
              const items = await fetchCartLive();
              if (!items.length) {
                reply = "Your cart is empty — add a dish first before updating quantities.";
              } else {
                const matched =
                  effectiveAction.explicitDishId ||
                  effectiveAction.ordinalRaw ||
                  effectiveAction.targetQuery
                    ? matchCartItems(items, effectiveAction)
                    : items.length === 1
                      ? [items[0]]
                      : [];
                if (matched.length === 1) {
                  const target = matched[0];
                  if (target.quantity === qty) {
                    reply = `**${target.name}** (\`${target.dish_id}\`) already has quantity **${qty}**.\n\n${formatCartSummaryMarkdown(items)}`;
                    nextContext = {
                      ...prevContext,
                      lastCartDishId: target.dish_id,
                      pendingAction: null,
                      pendingCartAction: null,
                      pendingQuantity: undefined,
                    };
                  } else if (qty > target.quantity) {
                    // M5 [2g] fix: re-validate dietary/allergen restrictions before increasing quantity.
                    const hasRestrictions =
                      (prevContext.excludedAllergens || []).length > 0 ||
                      (prevContext.excludedIngredients || []).length > 0 ||
                      Boolean(prevContext.wantsVeg) ||
                      Boolean(prevContext.wantsVegan) ||
                      Boolean(prevContext.wantsJain) ||
                      Boolean(prevContext.wantsEggetarian);
                    let qtyBlockedMsg: string | null = null;
                    if (hasRestrictions) {
                      let menuDish: Dish | null = null;
                      try {
                        const mc = await callMcpTool<{ dishes?: Dish[] }>(
                          "get_menu",
                          { restaurant_id: target.restaurant_id },
                          { timeoutMs: 3000, authToken }
                        );
                        menuDish =
                          mc.data.dishes?.find(
                            (d) => d.id.toUpperCase() === target.dish_id.toUpperCase()
                          ) || null;
                      } catch {
                        menuDish = null;
                      }
                      if (menuDish) {
                        const safety = validateDishForContext(menuDish, prevContext);
                        if (!safety.ok) {
                          qtyBlockedMsg = `I did **not** increase the quantity of ${safety.reason} Remove it from your cart instead.`;
                        }
                      }
                    }
                    if (qtyBlockedMsg) {
                      reply = qtyBlockedMsg;
                    } else {
                    const delta = qty - target.quantity;
                    const addRes = await invoke<{
                      message?: string;
                      cart?: { items: CartItem[] };
                    }>(
                      "add_to_cart",
                      { user_id: userId, dish_id: target.dish_id, quantity: delta },
                      (d, err) =>
                        err
                          ? d.message || "Failed to update quantity"
                          : `Updated ${target.dish_id} to ${qty}`
                    );
                    if (!addRes.isError) {
                      const updated = addRes.data.cart?.items || [];
                      cartUpdated = true;
                      updatedCartItems = updated;
                      reply = `Updated **${target.name}** (\`${target.dish_id}\`) quantity to **${qty}**.\n\n${formatCartSummaryMarkdown(updated)}`;
                      nextContext = {
                        ...prevContext,
                        lastCartDishId: target.dish_id,
                        pendingAction: null,
                        pendingCartAction: null,
                        pendingQuantity: undefined,
                      };
                    } else {
                      reply = addRes.data.message || `Could not update quantity for \`${target.dish_id}\`.`;
                    }
                    }
                  } else {
                    // Lowering quantity safely: remove item, then re-add exact target qty.
                    const rm = await removeCartItemRest(target.dish_id);
                    if (!rm.ok) {
                      reply = rm.message;
                    } else {
                      const reAdd = await invoke<{
                        message?: string;
                        cart?: { items: CartItem[] };
                      }>(
                        "add_to_cart",
                        { user_id: userId, dish_id: target.dish_id, quantity: qty },
                        (d, err) =>
                          err
                            ? d.message || "Failed to re-add item"
                            : `Set ${target.dish_id} quantity to ${qty}`
                      );
                      if (!reAdd.isError) {
                        const updated = reAdd.data.cart?.items || [];
                        cartUpdated = true;
                        updatedCartItems = updated;
                        reply = `Updated **${target.name}** (\`${target.dish_id}\`) quantity to **${qty}**.\n\n${formatCartSummaryMarkdown(updated)}`;
                        nextContext = {
                          ...prevContext,
                          lastCartDishId: target.dish_id,
                          pendingAction: null,
                          pendingCartAction: null,
                          pendingQuantity: undefined,
                        };
                      } else {
                        reply = reAdd.data.message || `Could not set quantity for \`${target.dish_id}\`.`;
                      }
                    }
                  }
                } else {
                  const list = items
                    .map((i, idx) => `- ${idx + 1}. **${i.name}** (\`${i.dish_id}\`) — qty ${i.quantity}`)
                    .join("\n");
                  reply = `Which cart item would you like to set to quantity **${qty}**?\n${list}\n\nReply with the item name, dish ID, or position (e.g., **"the first one"**).`;
                  nextContext = {
                    ...prevContext,
                    pendingAction: "choose_cart_item",
                    pendingCartAction: "update_quantity",
                    pendingQuantity: qty,
                    pendingQuestion: "Which cart item would you like to update?",
                  };
                }
              }
            }
          } else if (effectiveAction.type === "remove_item") {
            const items = await fetchCartLive();
            if (!items.length) {
              reply = "Your cart is empty, so there is nothing to remove.";
            } else {
              const matched =
                effectiveAction.explicitDishId ||
                effectiveAction.ordinalRaw ||
                effectiveAction.targetQuery
                  ? matchCartItems(items, effectiveAction)
                  : items.length === 1
                    ? [items[0]]
                    : prevContext.lastCartDishId
                      ? items.filter((i) => i.dish_id === prevContext.lastCartDishId)
                      : [];
              if (matched.length === 1) {
                const target = matched[0];
                const rm = await removeCartItemRest(target.dish_id);
                if (rm.ok) {
                  reply = `Removed **${target.name}** (\`${target.dish_id}\`) from your cart.\n\n${formatCartSummaryMarkdown(rm.items)}`;
                  nextContext = {
                    ...prevContext,
                    lastCartDishId: rm.items[rm.items.length - 1]?.dish_id,
                    pendingAction: null,
                    pendingCartAction: null,
                    pendingQuestion: null,
                  };
                } else {
                  reply = rm.message;
                }
              } else {
                const list = items
                  .map((i, idx) => `- ${idx + 1}. **${i.name}** (\`${i.dish_id}\`) — qty ${i.quantity}`)
                  .join("\n");
                reply =
                  matched.length === 0 &&
                  (effectiveAction.explicitDishId || effectiveAction.targetQuery)
                    ? `I couldn't find that item in your cart. Here is what's currently in your cart:\n${list}`
                    : `Which item would you like to remove from your cart?\n${list}\n\nReply with the item name, dish ID, or position (e.g., **"the last one"**).`;
                nextContext = {
                  ...prevContext,
                  pendingAction: "choose_cart_item",
                  pendingCartAction: "remove_item",
                  pendingQuestion: "Which cart item would you like to remove?",
                };
              }
            }
          } else if (effectiveAction.type === "replace_item") {
            const items = await fetchCartLive();
            if (!items.length) {
              reply = "Your cart is empty — ask me to find a dish first before replacing anything.";
            } else {
              let target: CartItem | null = null;
              if (
                effectiveAction.explicitDishId ||
                effectiveAction.ordinalRaw ||
                effectiveAction.targetQuery
              ) {
                const matched = matchCartItems(items, effectiveAction);
                if (matched.length === 1) target = matched[0];
              } else if (items.length === 1) {
                target = items[0];
              } else if (prevContext.lastCartDishId) {
                target =
                  items.find((i) => i.dish_id === prevContext.lastCartDishId) || null;
              }

              if (!target) {
                const list = items
                  .map((i, idx) => `- ${idx + 1}. **${i.name}** (\`${i.dish_id}\`) — ₹${i.price}`)
                  .join("\n");
                reply = `Which cart item would you like to replace?\n${list}`;
                nextContext = {
                  ...prevContext,
                  pendingAction: "choose_cart_item",
                  pendingCartAction: "replace_item",
                  pendingQuestion: "Which cart item would you like to replace?",
                };
              } else {
                // Always search inside the target item's restaurant first (single-restaurant cart invariant + 1 cached call!).
                const menuRes = await invoke<{ restaurant?: string; dishes?: Dish[] }>(
                  "get_menu",
                  { restaurant_id: target.restaurant_id },
                  (d) => `Loaded ${d.dishes?.length || 0} dishes from ${d.restaurant || target!.restaurant_id}`,
                  { cached: true }
                );
                const restMeta: Restaurant = {
                  id: target.restaurant_id,
                  name: menuRes.data.restaurant || target.restaurant_id,
                  city: prevContext.city || city,
                  cuisine: prevContext.cuisine || "",
                  lat: NaN,
                  lng: NaN,
                  is_open: true,
                };
                const menuDishes = dedupeDishesById(menuRes.data.dishes || []);

                const repExplicitId = effectiveAction.replacementQuery.match(/\b(D\d{4})\b/i)?.[1]?.toUpperCase();
                if (repExplicitId) {
                  const chosen = menuDishes.find((d) => d.id.toUpperCase() === repExplicitId);
                  if (!chosen) {
                    reply = `I couldn't find \`${repExplicitId}\` at **${restMeta.name}**. Your existing **${target.name}** was left untouched.`;
                  } else {
                    reply = await addValidatedDish(chosen.id, target.quantity, chosen, target.dish_id);
                  }
                } else {
                  const parsedRep = parseFoodIntent(
                    effectiveAction.replacementQuery,
                    prevContext.city || city
                  );
                  const repIntent: ParsedFoodIntent = {
                    ...parsedRep,
                    wantsVeg:
                      parsedRep.wantsVeg ||
                      Boolean(prevContext.wantsVeg) ||
                      Boolean(prevContext.wantsVegan),
                    wantsVegan: parsedRep.wantsVegan || Boolean(prevContext.wantsVegan),
                    wantsJain: parsedRep.wantsJain || Boolean(prevContext.wantsJain),
                    wantsEggetarian:
                      parsedRep.wantsEggetarian || Boolean(prevContext.wantsEggetarian),
                    excludedAllergens: [
                      ...new Set([
                        ...(prevContext.excludedAllergens || []),
                        ...parsedRep.excludedAllergens,
                        ...(parsedRep.wantsVegan || prevContext.wantsVegan
                          ? ["dairy", "egg"]
                          : []),
                      ]),
                    ],
                    excludedIngredients: [
                      ...new Set([
                        ...(prevContext.excludedIngredients || []),
                        ...parsedRep.excludedIngredients,
                      ]),
                    ],
                    maxPrice: effectiveAction.wantsCheaper
                      ? Math.max(1, target.price - 1)
                      : parsedRep.maxPrice,
                  };
                  const filtered = filterAndEnrichDishes({
                    rawDishes: menuDishes.filter((d) => d.id !== target!.dish_id),
                    intent: repIntent,
                    restaurant: restMeta,
                    customerCoords,
                  });

                  if (filtered.dishes.length === 0) {
                    reply = `I couldn't find a valid replacement for **${target.name}** at **${restMeta.name}** matching your constraints. Your existing cart item was left untouched.`;
                  } else if (filtered.dishes.length === 1) {
                    reply = await addValidatedDish(
                      filtered.dishes[0].id,
                      target.quantity,
                      filtered.dishes[0],
                      target.dish_id
                    );
                  } else {
                    dishes = filtered.dishes;
                    reply = `I found **${filtered.dishes.length}** suitable replacement${filtered.dishes.length === 1 ? "" : "s"} for **${target.name}** (\`${target.dish_id}\`) at **${restMeta.name}**. Your original item stays in the cart until you pick one — say **"Add the first one"** or **"Add <dish ID>"**.${buildUnknownAllergenNote(filtered.unknownAllergenCount, repIntent.excludedAllergens)}${buildDietaryLimitationsNote({ unverifiedVeganCount: filtered.unverifiedVeganCount, unknownIngredientCount: filtered.unknownIngredientCount, excludedIngredients: repIntent.excludedIngredients })}`;
                    nextContext = {
                      ...prevContext,
                      activeRestaurantId: target.restaurant_id,
                      replaceTargetDishId: target.dish_id,
                      lastDishIds: filtered.dishes.slice(0, 20).map((d) => d.id),
                      lastRestaurantIds: [target.restaurant_id],
                      pendingAction: "choose_replacement",
                      pendingQuestion: "Which replacement dish would you like?",
                    };
                  }
                }
              }
            }
          } else if (effectiveAction.type === "add_dish") {
            const qty = effectiveAction.quantity;
            const replaceTarget =
              prevContext.pendingAction === "choose_replacement"
                ? prevContext.replaceTargetDishId
                : undefined;

            if (!Number.isInteger(qty) || qty < 1 || qty > MAX_CART_ITEM_QUANTITY) {
              reply = `Please choose a valid quantity between **1** and **${MAX_CART_ITEM_QUANTITY}**.`;
            } else if (effectiveAction.explicitDishId) {
              reply = await addValidatedDish(
                effectiveAction.explicitDishId,
                qty,
                null,
                replaceTarget,
                effectiveAction.dishQuery || message
              );
            } else if (effectiveAction.ordinalRaw) {
              const lastIds = prevContext.lastDishIds || [];
              const idx = parseOrdinalIndex(effectiveAction.ordinalRaw, lastIds.length);
              if (idx === null || !lastIds[idx]) {
                reply =
                  "I don't have a recent dish list to pick from. Search for a dish first or specify the dish ID (e.g., **\"Add D0001\"**).";
              } else {
                reply = await addValidatedDish(lastIds[idx], qty, null, replaceTarget);
              }
            } else if (
              effectiveAction.dishQuery &&
              isFavoritePlaceholderQuery(effectiveAction.dishQuery)
            ) {
              reply =
                "You don't have a saved favourite or a clearly repeated order yet. Which dish would you like to add to your cart?";
              nextContext = {
                ...prevContext,
                pendingAction: "clarify_request",
                pendingQuestion: reply,
              };
            } else if (effectiveAction.dishQuery) {
              // Match actual dishes by name — check active restaurant / cart restaurant FIRST (1 cached call!)
              const dishIntent = applyProfileToIntent(
                parseFoodIntent(effectiveAction.dishQuery, prevContext.city || city),
                authProfile
              );
              const candidateRestIds: string[] = [];
              if (activeRestaurantId) candidateRestIds.push(activeRestaurantId);
              if (prevContext.lastRestaurantIds?.length) {
                for (const id of prevContext.lastRestaurantIds) {
                  if (!candidateRestIds.includes(id)) candidateRestIds.push(id);
                }
              }

              let matchedDishes: Dish[] = [];
              let restMap = new Map<string, Restaurant>();
              const allRestaurants = await loadRestaurantsCached();
              restMap = new Map(allRestaurants.map((r) => [r.id.toUpperCase(), r]));

              if (candidateRestIds.length > 0) {
                const menuScans = await mapWithConcurrency(
                  candidateRestIds.slice(0, 4),
                  MENU_SCAN_CONCURRENCY,
                  async (rid) => {
                    const mr = await invoke<{ restaurant?: string; dishes?: Dish[] }>(
                      "get_menu",
                      { restaurant_id: rid },
                      (d) => `Loaded ${d.dishes?.length || 0} dishes from ${d.restaurant || rid}`,
                      { cached: true }
                    );
                    const rest = restMap.get(rid.toUpperCase());
                    return (mr.data.dishes || [])
                      .filter((d) => dishMatchesFoodQuery(d, dishIntent))
                      .map((d) => ({
                        ...d,
                        restaurantName: rest?.name || mr.data.restaurant || rid,
                        cuisine: rest?.cuisine || d.cuisine,
                      }));
                  }
                );
                matchedDishes = dedupeDishesById(menuScans.flat());
              }

              // Fallback to open cuisine-matched restaurants in the active city if none found in recent restaurants.
              if (matchedDishes.length === 0) {
                const targetCity = dishIntent.explicitCity || prevContext.city || city;
                const fastAdd = await tryFastDishSearch(
                  { ...dishIntent, targetCity },
                  customerCoords
                );
                if (fastAdd) {
                  matchedDishes = dedupeDishesById(
                    fastAdd.dishes
                      .filter((d) => dishMatchesFoodQuery(d, dishIntent))
                      .map((d) => {
                        const rest = restMap.get(d.restaurant_id.toUpperCase());
                        return {
                          ...d,
                          restaurantName: d.restaurantName || rest?.name || d.restaurant_id,
                          cuisine: d.cuisine || rest?.cuisine || d.cuisine,
                        };
                      })
                  );
                } else {
                  const openInCity = allRestaurants.filter(
                    (r) =>
                      r.is_open &&
                      r.city.toLowerCase() === targetCity.toLowerCase() &&
                      (!dishIntent.cuisine ||
                        r.cuisine.toLowerCase() === dishIntent.cuisine.toLowerCase())
                  );
                  const scanTargets = openInCity.length
                    ? openInCity
                    : allRestaurants.filter(
                        (r) =>
                          r.is_open && r.city.toLowerCase() === targetCity.toLowerCase()
                      );
                  const menuScans = await mapWithConcurrency(
                    scanTargets,
                    MENU_SCAN_CONCURRENCY,
                    async (rest) => {
                      const mr = await invoke<{ dishes?: Dish[] }>(
                        "get_menu",
                        { restaurant_id: rest.id },
                        (d) => `Loaded ${d.dishes?.length || 0} dishes from ${rest.name}`,
                        { cached: true }
                      );
                      return (mr.data.dishes || [])
                        .filter((d) => dishMatchesFoodQuery(d, dishIntent))
                        .map((d) => ({
                          ...d,
                          restaurantName: rest.name,
                          cuisine: rest.cuisine,
                        }));
                    }
                  );
                  matchedDishes = dedupeDishesById(menuScans.flat());
                }
              }

              if (matchedDishes.length === 0) {
                const targetCity = dishIntent.explicitCity || prevContext.city || city;
                const otherCities = dishIntent.cuisine
                  ? [
                      ...new Set(
                        allRestaurants
                          .filter(
                            (r) =>
                              r.is_open &&
                              r.city.toLowerCase() !== targetCity.toLowerCase() &&
                              r.cuisine.toLowerCase() === dishIntent.cuisine!.toLowerCase()
                          )
                          .map((r) => r.city)
                      ),
                    ].sort()
                  : [];
                const bulkWarning =
                  qty >= 5
                    ? `\n\n*Bulk-order notice:* Ordering **${qty}× ${effectiveAction.dishQuery}** is very likely to exceed **₹${EXTRA_CONFIRMATION_THRESHOLD}**, which requires an **additional explicit confirmation** of the exact full order total before placing.`
                    : "";
                if (otherCities.length > 0) {
                  suggestedCities = otherCities;
                  reply = `Sorry, I couldn't find **${effectiveAction.dishQuery}** in **${targetCity}**. However, **${dishIntent.cuisine}** restaurants are currently open in ${otherCities.map((c) => `**${c}**`).join(", ")}. Which city would you like me to search?${bulkWarning}`;
                  nextContext = {
                    ...prevContext,
                    foodQuery: effectiveAction.dishQuery,
                    foodTokens: dishIntent.foodTokens,
                    cuisine: dishIntent.cuisine,
                    pendingQuantity: qty,
                    pendingAction: "choose_alternative_city",
                    pendingQuestion: "Would you like me to search another city?",
                    suggestedCities: otherCities,
                  };
                } else {
                  reply = `Sorry, I couldn't find **${effectiveAction.dishQuery}** in the available restaurants in **${targetCity}**. Try searching a different dish or city.${bulkWarning}`;
                }
              } else {
                const safeDishes: Dish[] = [];
                const blockedReasons: string[] = [];
                for (const d of matchedDishes) {
                  const check = validateDishForContext(d, prevContext);
                  if (check.ok) safeDishes.push(d);
                  else blockedReasons.push(check.reason);
                }

                if (safeDishes.length === 0) {
                  reply = `I did **not** add **${effectiveAction.dishQuery}** because all matching dishes violate your dietary or allergen restrictions:\n${blockedReasons.slice(0, 5).map((r) => `- ${r}`).join("\n")}`;
                } else if (safeDishes.length === 1) {
                  reply = await addValidatedDish(safeDishes[0].id, qty, safeDishes[0], replaceTarget);
                } else {
                  dishes = safeDishes;
                  const topLine = safeDishes
                    .slice(0, 5)
                    .map(
                      (d, idx) =>
                        `- ${idx + 1}. **${d.name}** (\`${d.id}\`) — ₹${d.price}${qty > 1 ? ` (×${qty} = ₹${(d.price * qty).toFixed(2)})` : ""} · ${d.restaurantName || d.restaurant_id}`
                    )
                    .join("\n");
                  const anyHighValue = safeDishes.some(
                    (d) => d.price * qty > EXTRA_CONFIRMATION_THRESHOLD
                  );
                  const hvNote = anyHighValue
                    ? `\n\n> **Additional confirmation required (total > ₹${EXTRA_CONFIRMATION_THRESHOLD}):** At quantity **${qty}**, selected orders above **₹${EXTRA_CONFIRMATION_THRESHOLD}** will require your explicit approval of the exact full amount before placing.`
                    : "";
                  reply = `I found **${safeDishes.length}** matching variant${safeDishes.length === 1 ? "" : "s"} for **${qty > 1 ? `${qty}× ` : ""}${effectiveAction.dishQuery}**. Which one would you like to add?\n${topLine}\n\nSay **"Add the first one"** or **"Add <dish ID>"** (for example, **"Add ${safeDishes[0].id}"**).${hvNote}`;
                  nextContext = {
                    ...prevContext,
                    lastDishIds: safeDishes.slice(0, 20).map((d) => d.id),
                    lastRestaurantIds: [...new Set(safeDishes.map((d) => d.restaurant_id))].slice(0, 6),
                    pendingAction: replaceTarget ? "choose_replacement" : "choose_dish_to_add",
                    pendingQuantity: qty,
                    replaceTargetDishId: replaceTarget,
                    pendingQuestion: "Which dish variant would you like to add?",
                  };
                }
              }
            } else if (prevContext.lastCartDishId && qty >= 1 && qty <= MAX_CART_ITEM_QUANTITY) {
              reply = await addValidatedDish(prevContext.lastCartDishId, qty, null, replaceTarget);
            } else if (
              prevContext.lastDishIds?.length === 1 &&
              qty >= 1 &&
              qty <= MAX_CART_ITEM_QUANTITY
            ) {
              reply = await addValidatedDish(prevContext.lastDishIds[0], qty, null, replaceTarget);
            } else {
              reply = "Which dish would you like to add? Tell me the dish name, ID (e.g., **\"Add D0001\"**), or say **\"Add the first one\"**.";
            }
          }
        }
        // 7. Explicit restaurant ID (e.g., "R001", "Menu for R001", "preview R001", "r018")
        // Exclude restaurant_location intents so "Location of R031" plots the map instead of menu!
        else if (/\b(R\d{3,4})\b/i.test(message) && nluResult.intent !== "restaurant_location") {
          const restaurantId = message.match(/\b(R\d{3,4})\b/i)![1].toUpperCase();
          const ans = await lookupMenuById(restaurantId, message);
          reply = ans.reply;
          dishes = ans.dishes;
          restaurants = ans.restaurants;
          activeRestaurant = ans.activeRestaurant;
          if ("contextPatch" in ans && ans.contextPatch) {
            nextContext = { ...nextContext, ...ans.contextPatch };
          }
        }
        // 8. Ambiguous standalone request
        else if (
          (nluResult.intent === "clarify" && nluResult.clarificationQuestion) ||
          /^(something nice|anything|surprise me|hungry|food|recommend something)\.?$/i.test(
            message
          )
        ) {
          reply =
            nluResult.clarificationQuestion ||
            `I would be glad to help. Which cuisine, restaurant name, spice level, or budget (₹) are you in the mood for in ${city}?`;
          nextContext = { ...prevContext, pendingAction: "clarify_request", pendingQuestion: reply };
        }
        // 8a. Distinct CLEAR_FILTERS intent (priority over food discovery & restaurant lookup).
        // Clears temporary search filters only — NEVER clears saved profile diet/allergens.
        else if (nluResult.intent === "clear_filters") {
          const targetCity = nluResult.city || prevContext.city || city;
          const preservedAllergens = [
            ...new Set([
              ...(authProfile?.allergens || []),
              ...(prevContext.excludedAllergens || []),
            ]),
          ];
          const preservedIngredients = prevContext.excludedIngredients?.length
            ? [...prevContext.excludedIngredients]
            : undefined;
          const resetContext: ConversationContext = applyProfileToContext(
            {
              city: targetCity,
              foodQuery: undefined,
              foodTokens: undefined,
              cuisine: undefined,
              maxPrice: undefined,
              minRating: undefined,
              spiceLevel: undefined,
              maxSpiceLevel: undefined,
              wantsSpicy: false,
              variant: undefined,
              maxDistanceKm: undefined,
              maxEtaMinutes: undefined,
              wantsVeg: false,
              wantsVegan: false,
              wantsJain: false,
              wantsNonVeg: false,
              wantsEggetarian: false,
              excludedAllergens: preservedAllergens.length
                ? preservedAllergens
                : undefined,
              excludedIngredients: preservedIngredients,
              activeRestaurantId: undefined,
              lastDishIds: undefined,
              lastRestaurantIds: undefined,
              pendingAction: null,
              pendingCartAction: null,
              pendingQuestion: null,
              suggestedCities: [],
            },
            authProfile
          );

          const safetyNotes: string[] = [];
          if (authProfile) {
            safetyNotes.push(`diet: **${formatDietLabel(authProfile.diet)}**`);
          }
          if (resetContext.excludedAllergens?.length) {
            safetyNotes.push(
              `excluded allergens: **${resetContext.excludedAllergens.join(", ")}**`
            );
          }
          if (resetContext.excludedIngredients?.length) {
            safetyNotes.push(
              `excluded ingredients: **${resetContext.excludedIngredients.join(", ")}**`
            );
          }
          const safetyLine = safetyNotes.length
            ? `\n\nYour saved dietary and allergen safety settings remain active (${safetyNotes.join("; ")}).`
            : "";

          reply = `I've cleared all temporary search filters (cuisine, price range, rating, spice level, variant, distance/ETA, and previous dish query) and kept your city as **${targetCity}**.${safetyLine}\n\nReady for a fresh search — what would you like to eat?`;
          nextContext = resetContext;
        }
        // 8a. Distinct RESTAURANT_LOCATION intent (coordinates, Haversine straight-line distance & map)
        else if (nluResult.intent === "restaurant_location") {
          const allRestaurants = await loadRestaurantsCached();
          const idMatch = originalMessage.match(/\b(R\d{3,4})\b/i);
          let target: Restaurant | undefined;
          let ambiguous: Restaurant[] = [];

          if (idMatch) {
            const rid = idMatch[1].toUpperCase();
            target = allRestaurants.find((r) => r.id.toUpperCase() === rid);
            if (!target) {
              reply = `Sorry, I couldn't find restaurant **${rid}** in the available restaurants.`;
            }
          } else {
            const cleanedQuery = originalMessage
              .replace(
                /\b(?:show|give|me|the|exact|location|of|for|latitude|longitude|lat|lng|and|coordinates?|how|far|is|this|restaurant|from|my|address|map|on|ekkada|undhi|undi|vundhi|vundi|untundhi|untundi|distance|entha|dooram|please|pls|located|where)\b/gi,
                " "
              )
              .replace(/[.,!?'"`]+/g, " ")
              .replace(/\s+/g, " ")
              .trim();

            if (cleanedQuery.length >= 2) {
              const preferredIds = [
                ...(activeRestaurantId ? [activeRestaurantId] : []),
                ...(prevContext.lastRestaurantIds || []),
              ];
              const matches = matchRestaurantsByName(
                allRestaurants,
                cleanedQuery,
                prevContext.city || city,
                preferredIds
              );
              if (matches.length === 1) {
                target = matches[0];
              } else if (matches.length > 1) {
                const auto = shouldAutoSelectRestaurant(
                  allRestaurants,
                  cleanedQuery,
                  prevContext.city || city,
                  preferredIds
                );
                if (auto) target = matches[0];
                else ambiguous = matches.slice(0, 6);
              }
            }

            if (!target && ambiguous.length === 0 && activeRestaurantId) {
              target = allRestaurants.find(
                (r) => r.id.toUpperCase() === activeRestaurantId.toUpperCase()
              );
            }
          }

          if (ambiguous.length > 0) {
            restaurants = ambiguous;
            const lines = ambiguous
              .map((r) => `- **${r.name}** (${r.id}) — ${r.city}`)
              .join("\n");
            reply = `I found **${ambiguous.length}** matching restaurants. Which one's exact location would you like to see?\n${lines}`;
            nextContext = {
              ...prevContext,
              lastRestaurantIds: ambiguous.map((r) => r.id),
              pendingAction: "clarify_request",
              pendingQuestion: "Which restaurant location would you like to see?",
            };
          } else if (target) {
            locationData = buildRestaurantLocationData(target, customerCoords);
            const enriched = enrichRestaurantWithEta(target, customerCoords);
            activeRestaurant = enriched;
            restaurants = [enriched];
            reply = formatRestaurantLocationMarkdown(locationData, deliveryAddress);
            nextContext = {
              ...prevContext,
              city: target.city,
              activeRestaurantId: target.id,
              lastRestaurantIds: [target.id],
              pendingAction: null,
              pendingQuestion: null,
            };
          } else if (!reply) {
            reply =
              "Which restaurant's exact location would you like to see? Share the restaurant name or ID (for example, **\"Show exact location of Biryani Express 31\"** or **\"Location of R031\"**).";
            nextContext = {
              ...prevContext,
              pendingAction: "clarify_request",
              pendingQuestion: "Which restaurant location would you like to see?",
            };
          }
        }
        // 8a. Restaurant discovery & server-side rating filtering
        else if (
          routeDecision.route === "discover_restaurants" ||
          nluResult.intent === "discover_restaurants"
        ) {
          const discRes = await handleRestaurantDiscovery({
            ratingQuery: turn.restaurantRating,
            nluCity: nluResult.city,
            nluCuisine: nluResult.cuisine,
            fallbackCity: city,
            prevContext,
            formatPriceRange,
            enrichRestaurant: (r) => enrichRestaurantWithEta(r, customerCoords),
            invokeSearch: async (mcpArgs) => {
              const res = await invoke<{ restaurants?: Restaurant[]; message?: string }>(
                "search_restaurants",
                mcpArgs,
                (d, err) =>
                  err
                    ? d.message || "Failed to search restaurants"
                    : `Found ${d.restaurants?.length ?? 0} restaurant(s)`,
                { cached: true }
              );
              return res.data;
            },
          });
          reply = discRes.reply;
          restaurants = discRes.restaurants;
          nextContext = discRes.nextContext;
        }
        // Phase 4: Explicit ambiguity tie-break from scored intent router (0 MCP calls)
        else if (
          routeDecision.route === "clarify_ambiguous" &&
          routeDecision.isAmbiguous &&
          routeDecision.clarificationQuestion &&
          !cityOnlyReply &&
          !/\b(R\d{3,4})\b/i.test(message) &&
          turn.nlu.intent !== "discover_food"
        ) {
          reply = routeDecision.clarificationQuestion;
          nextContext = {
            ...prevContext,
            pendingAction: "clarify_request",
            pendingQuestion: reply,
          };
        }
        // 8b. City-only reply with NO prior food query or allergy -> ask what to search (0 MCP calls)
        else if (
          cityOnlyReply &&
          !prevContext.foodQuery &&
          !prevContext.cuisine &&
          !(prevContext.excludedAllergens || []).length
        ) {
          reply = `Great — I'll look in **${cityOnlyReply}**. What dish, cuisine, or restaurant are you in the mood for?`;
          nextContext = {
            ...prevContext,
            city: cityOnlyReply,
            activeRestaurantId: undefined,
            pendingAction: "clarify_request",
            pendingQuestion: reply,
            suggestedCities: [],
          };
        }
        // 9. Restaurant-name match OR follow-up about the active restaurant vs food/dish discovery
        else {
          const targetedFilter =
            cityOnlyReply && prevContext.cuisine
              ? { city: cityOnlyReply, cuisine: prevContext.cuisine }
              : undefined;
          const effectivePreferredCity = prevContext.city || city;
          const allRestaurants = await loadRestaurantsCached(targetedFilter);
          const preferredIds = [
            ...(activeRestaurantId ? [activeRestaurantId] : []),
            ...(prevContext.lastRestaurantIds || []),
            // Safe read-only hint from sanitized bounded chat history (never overrides current turn or context).
            ...(safeHistory.lastMentionedRestaurantId ? [safeHistory.lastMentionedRestaurantId] : []),
          ];
          const prelimForMulti = turn.parsedIntent;
          const isGeneralSpicePreference =
            (prelimForMulti.wantsSpicy ||
              prelimForMulti.minSpiceLevel !== undefined ||
              prelimForMulti.maxSpiceLevel !== undefined) &&
            !/\b\d+\b/.test(message) &&
            !/\bR\d{3,4}\b/i.test(message);
          const restaurantMatches =
            targetedFilter || prelimForMulti.foodItems.length >= 2 || isGeneralSpicePreference
              ? []
              : matchRestaurantsByName(
                  allRestaurants,
                  message,
                  effectivePreferredCity,
                  preferredIds
                );

          if (restaurantMatches.length > 0) {
            const top = restaurantMatches[0];
            const autoSelect = shouldAutoSelectRestaurant(
              allRestaurants,
              message,
              effectivePreferredCity,
              preferredIds
            );
            if (autoSelect) {
              const ans = await answerForRestaurant(
                top,
                message,
                isMenuFollowUpQuery(message)
              );
              reply = ans.reply;
              dishes = ans.dishes;
              restaurants = [top];
              activeRestaurant = ans.activeRestaurant;
              nextContext = { ...nextContext, ...ans.contextPatch };
            } else {
              // Ambiguous partial match across multiple restaurants: list options cleanly & ask!
              restaurants = restaurantMatches.slice(0, 6);
              const lines = restaurants
                .map(
                  (r) =>
                    `- **${r.name}** (${r.id}) — ${r.cuisine} · ${r.city} · ${r.rating?.toFixed(1) ?? "N/A"} ★ · ${r.is_open ? "Open" : "Closed"}`
                )
                .join("\n");
              reply = `I found **${restaurantMatches.length}** matching restaurants:\n${lines}\n\nWhich one would you like? Ask for its menu (for example, **"Menu for ${top.name}"**) or click a card below.`;
              nextContext = {
                ...prevContext,
                pendingAction: "clarify_request",
                pendingQuestion: "Which restaurant would you like to view?",
                lastRestaurantIds: restaurants.map((r) => r.id),
              };
            }
          }
          // Follow-up about previously active restaurant (ONLY when user explicitly references it,
          // asks for its menu/info, or refines the same dish — NEVER hijack broad food-attribute
          // discovery like "I want spicy food items" onto an arbitrary restaurant like Biryani Express 31!)
          else if (
            (() => {
              if (!activeRestaurantId) return false;
              const prelim = turn.parsedIntent;
              if (prelim.explicitCity) return false;
              const explicitSameRestaurant =
                /\b(same\s+(?:restaurant|place|kitchen)|from\s+the\s+same|at\s+this\s+(?:restaurant|place)|from\s+this\s+(?:restaurant|place)|here)\b/i.test(
                  message
                );
              const hasTimeOrDistanceConstraint =
                prelim.maxEtaMinutes !== undefined || prelim.maxDistanceKm !== undefined;
              // Never trap a dish + ETA/distance search inside a stale activeRestaurantId (e.g., R072 Biryani Cafe 72)
              // unless the user explicitly references the same restaurant!
              if (hasTimeOrDistanceConstraint && !explicitSameRestaurant) return false;
              const sameDish =
                prelim.foodTokens.length > 0 &&
                Boolean(prevContext.foodTokens?.length) &&
                prelim.foodTokens.every((t) => prevContext.foodTokens!.includes(t)) &&
                prevContext.foodTokens!.every((t) => prelim.foodTokens.includes(t));
              const isBroadFoodAttributeRequest =
                prelim.foodTokens.length === 0 &&
                (prelim.wantsSpicy ||
                  prelim.minSpiceLevel !== undefined ||
                  prelim.maxSpiceLevel !== undefined ||
                  prelim.wantsVeg ||
                  prelim.wantsVegan ||
                  prelim.wantsJain ||
                  prelim.wantsNonVeg ||
                  prelim.wantsEggetarian ||
                  /\b(?:food|items?|dishes?|something|anything)\b/i.test(message)) &&
                !explicitSameRestaurant;
              const hasConstraintOnly =
                prelim.foodTokens.length === 0 &&
                !isBroadFoodAttributeRequest &&
                (intentHasDishFilters(prelim) ||
                  Object.values(prelim.clearFlags).some(Boolean));
              return (
                explicitSameRestaurant ||
                sameDish ||
                hasConstraintOnly ||
                (!isBroadFoodAttributeRequest &&
                  (isMenuFollowUpQuery(message) || isRestaurantInfoFollowUp(message)) &&
                  prelim.foodTokens.length === 0)
              );
            })()
          ) {
            const current = allRestaurants.find(
              (r) => r.id.toUpperCase() === activeRestaurantId
            );
            if (current) {
              const ans = await answerForRestaurant(
                current,
                message,
                isMenuFollowUpQuery(message)
              );
              reply = ans.reply;
              dishes = ans.dishes;
              restaurants = ans.restaurants;
              activeRestaurant = ans.activeRestaurant;
              nextContext = { ...nextContext, ...ans.contextPatch };
            } else {
              reply = "Please share the restaurant name or ID you would like to check.";
            }
          }
          // Unified city-wide Food / Allergen Discovery (clears stale activeRestaurantId!)
          else {
            const rawIntent = cityOnlyReply
              ? { ...turn.parsedIntent, targetCity: cityOnlyReply }
              : turn.parsedIntent;
            const merged = mergeIntentWithContext(rawIntent, prevContext, message);
            if (rawIntent.foodItems.length >= 2) {
              const multiBase: ParsedFoodIntent = {
                ...merged,
                foodQuery: "",
                foodTokens: [],
                foodItems: rawIntent.foodItems,
                cuisine: undefined,
              };
              const res = await runMultiFoodSearch(
                rawIntent.foodItems,
                multiBase,
                allRestaurants
              );
              reply = res.reply;
              dishes = res.dishes;
              restaurants = res.restaurants;
              suggestedCities = res.suggestedCities;
              nextContext = res.nextContext;
            } else {
              const singleIntent: ParsedFoodIntent = isBroadCrossCuisineFoodQuery(
                merged.foodQuery
              )
                ? { ...merged, cuisine: undefined }
                : merged;
              const res = await runCityWideSearch(singleIntent, allRestaurants);
              reply = res.reply;
              dishes = res.dishes;
              restaurants = res.restaurants;
              suggestedCities = res.suggestedCities;
              nextContext = res.nextContext;
            }
          }
        }

        if (spellNotice && reply && !reply.startsWith(spellNotice)) {
          reply = `${spellNotice}\n\n${reply}`;
        }

        // Preserve recipient context across follow-up turns; remind when showing discovery for a friend.
        nextContext = {
          ...nextContext,
          recipient: activeRecipient,
          recipientLabel: activeRecipientLabel,
        };
        if (
          isForOther &&
          dishes.length > 0 &&
          !reply.toLowerCase().includes("your personal")
        ) {
          reply += `\n\n*Note for your **${activeRecipientLabel || "friend"}**:* I did **not** automatically apply your personal dietary or allergen profile to these suggestions. Please confirm your ${activeRecipientLabel || "friend"}'s dietary preferences and allergies before adding items. *(Checkout safety checks still enforce your account profile on server-side writes.)*`;
        }

        if (activeRestaurant) {
          nextContext = { ...nextContext, activeRestaurantId: activeRestaurant.id };
          send("active_restaurant", { restaurant: activeRestaurant });
        }
        if (restaurants.length) send("restaurants", { restaurants });
        if (locationData) send("location", { location: locationData });
        if (dishes.length) send("dishes", { dishes });
        if (cartUpdated) send("cart_updated", { items: updatedCartItems || [] });
        if (preview) send("preview", { preview });
        if (previewCleared) send("preview_cleared", { cleared: true });
        if (order) send("order", { order });
        if (suggestedCities.length) send("suggested_cities", { cities: suggestedCities });
        send("context", { context: nextContext });

        await streamReply(reply);
        send("done", {
          message: reply,
          toolTraces: traces,
          dishes,
          restaurants,
          activeRestaurant,
          location: locationData,
          cartUpdated,
          cartItems: updatedCartItems,
          preview,
          previewCleared,
          order,
          suggestedCities,
          context: nextContext,
        });
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : "Unable to reach the Twiggy MCP service.";
        const alreadyFriendly = /waking up|try again/i.test(msg);
        send("error", {
          message: alreadyFriendly
            ? msg
            : `${msg} Twiggy services may be waking up or temporarily unavailable — please wait a few seconds and try again.`,
          context: prevContext,
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
