import { filterAndEnrichDishes } from "./queryMatcher";
import type { ParsedFoodIntent } from "./queryMatcher";
import type { Dish, Restaurant } from "./types";

/**
 * Honest limitation note required whenever Genie presents healthy food options.
 * The dataset (data/dishes.json) has NO calorie, protein, macro, or complete ingredient data.
 */
export const HEALTHY_NUTRITION_LIMITATION_NOTE =
  "*Dataset limitation:* Our menu data does **not** include calories, protein, macros, or full ingredient lists. Items are selected conservatively using the **Healthy** cuisine category and dish names — please verify nutrition details directly with the restaurant.";

// Conservative healthy dish-name tokens (verified against real dataset base names:
// Quinoa Salad, Sprouts Chaat, Paneer Tikka Salad, Millet Khichdi, Grilled Chicken Bowl).
const CONSERVATIVE_HEALTHY_NAME_RX =
  /\b(salad|sprouts|quinoa|millet|khichdi|grilled)\b/i;

// Exclude clearly fried/sweet/heavy items even if tagged loosely.
const EXCLUDED_UNHEALTHY_NAME_RX =
  /\b(brownie|custard|gulab\s+jamun|rasmalai|chikki|pakora|bhature|puri|fried|manchurian|roll|chaat\s+papdi)\b/i;

const HEALTHY_INTENT_PATTERNS: RegExp[] = [
  /\b(?:healthy|healthier|wholesome|nutritious|nutritional|low[\s-]?calorie|light\s+(?:healthy\s+)?meal|fitness\s+food|diet\s+food|clean\s+eating|balanced\s+meal)\b/i,
  // Hinglish / Hindi
  /\b(?:sehatmand|health\s+ke\s+liye|halka\s+(?:khana|food))\b/i,
  // Telugu-English
  /\b(?:arogyamaina|arogyakaramaina|arogya\s+food|manchi\s+healthy)\b/i,
  // Telugu script & Devanagari Hindi
  /(?:ఆరోగ్యకరమైన|ఆరోగ్య|హెల్తీ)/u,
  /(?:हेल्दी|सेहतमंद|पौष्टिक)/u,
];

/**
 * True when the user asks for healthy food options (EN / TE-EN / Telugu / Hindi / Hinglish).
 * Must never match concrete unhealthy dishes like "healthy brownie" unless user literally
 * asks for healthy options.
 */
export function isHealthyFoodIntent(rawMessage: string): boolean {
  const trimmed = String(rawMessage || "").trim();
  if (!trimmed) return false;
  // Never hijack cart actions like "add D0001" or order-history queries.
  if (/\bD\d{4}\b/i.test(trimmed)) return false;
  if (/\b(?:what\s+did\s+i\s+order|orders?\s+today|ordered\s+today|order\s+history)\b/i.test(trimmed)) {
    return false;
  }
  return HEALTHY_INTENT_PATTERNS.some((rx) => rx.test(trimmed));
}

/**
 * Resolves the target city for healthy food recommendations.
 * Priority: explicit city in user message -> authenticated confirmed delivery city -> null (ask user).
 * NEVER silently falls back to Bengaluru!
 */
export function resolveHealthyCity(params: {
  explicitCity?: string;
  authenticatedCity?: string;
}): string | null {
  const exp = String(params.explicitCity || "").trim();
  if (exp) return exp;
  const auth = String(params.authenticatedCity || "").trim();
  if (auth) return auth;
  return null;
}

/**
 * Conservative classifier combining restaurant cuisine (`Healthy`) and real dish-name keywords.
 */
export function isConservativeHealthyDish(
  dish: Dish,
  restaurant?: Restaurant | null
): boolean {
  const name = String(dish.name || "");
  if (EXCLUDED_UNHEALTHY_NAME_RX.test(name)) {
    // Allow explicit "Sprouts Chaat" (real Healthy-cuisine dish in dataset)
    if (!/\bsprouts\b/i.test(name)) return false;
  }
  const isHealthyCuisine = String(restaurant?.cuisine || dish.cuisine || "")
    .trim()
    .toLowerCase() === "healthy";
  if (isHealthyCuisine) return true;
  return CONSERVATIVE_HEALTHY_NAME_RX.test(name);
}

/**
 * Filters healthy dishes strictly within `targetCity`, respecting open-status,
 * dietary preference, allergen safety, and budget constraints.
 * Returns zero cross-city substitutes when none exist in `targetCity`.
 */
export function selectHealthyDishesInCity(params: {
  allRestaurants: Restaurant[];
  candidateDishes: Dish[];
  targetCity: string;
  intent: ParsedFoodIntent;
}): {
  dishes: Dish[];
  restaurants: Restaurant[];
  unknownAllergenCount: number;
} {
  const { allRestaurants, candidateDishes, targetCity, intent } = params;
  const cityRestMap = new Map<string, Restaurant>();
  for (const r of allRestaurants) {
    if (r.is_open && r.city.toLowerCase() === targetCity.toLowerCase()) {
      cityRestMap.set(r.id.toUpperCase(), r);
    }
  }

  // Group healthy candidate dishes by restaurant inside `targetCity` and run
  // the existing single-source-of-truth filterAndEnrichDishes() guardrails.
  const grouped = new Map<string, Dish[]>();
  for (const d of candidateDishes) {
    const rid = String(d.restaurant_id || "").toUpperCase();
    const rest = cityRestMap.get(rid);
    if (!rest) continue;
    if (!isConservativeHealthyDish(d, rest)) continue;
    const bucket = grouped.get(rid) || [];
    bucket.push({
      ...d,
      restaurantName: d.restaurantName || rest.name,
      cuisine: d.cuisine || rest.cuisine,
    });
    grouped.set(rid, bucket);
  }

  const filterIntent: ParsedFoodIntent = {
    ...intent,
    targetCity,
    foodQuery: "",
    foodTokens: [],
    foodItems: [],
    cuisine: undefined,
  };

  const filtered: Dish[] = [];
  let unknownAllergenCount = 0;
  for (const [rid, rawDishes] of grouped.entries()) {
    const restaurant = cityRestMap.get(rid);
    if (!restaurant) continue;
    const res = filterAndEnrichDishes({
      rawDishes,
      intent: filterIntent,
      restaurant,
      customerCoords: null,
    });
    filtered.push(...res.dishes);
    unknownAllergenCount += res.unknownAllergenCount;
  }

  // Dedupe & sort by rating desc, then price asc for helpful ordering.
  const sorted = [...filtered].sort((a, b) => {
    const ra = typeof a.rating === "number" ? a.rating : 0;
    const rb = typeof b.rating === "number" ? b.rating : 0;
    if (rb !== ra) return rb - ra;
    return (a.price || 0) - (b.price || 0);
  });

  const matchedRestIds = new Set(sorted.map((d) => d.restaurant_id.toUpperCase()));
  const matchedRestaurants = [...cityRestMap.values()].filter((r) =>
    matchedRestIds.has(r.id.toUpperCase())
  );

  return {
    dishes: sorted,
    restaurants: matchedRestaurants,
    unknownAllergenCount,
  };
}
