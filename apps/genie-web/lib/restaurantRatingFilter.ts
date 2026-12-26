import { CUISINES } from "./media";
import { detectExplicitCity } from "./queryMatcher";
import type { ConversationContext } from "./types";

export type RatingOperator = "gt" | "gte" | "lt" | "lte" | "eq";

export interface RestaurantRatingCondition {
  op: RatingOperator;
  value: number;
}

export interface ParsedRestaurantRatingQuery {
  isRestaurantRatingIntent: boolean;
  isFollowUpOnly: boolean;
  isTopRated: boolean;
  condition: RestaurantRatingCondition | null;
  explicitCity?: string;
  cuisine?: string;
}

const RESTAURANT_NOUN_RX = /\b(?:restaurants?|places?|spots?|eateries|joints?)\b/i;
const DISH_OR_FOOD_NOUN_RX =
  /\b(?:dish|dishes|food|foods|item|items|menu|biryani|dosa|idli|vada|paneer|chicken|mutton|prawn|fish|crab|egg|curry|noodles?|fried\s+rice|rice|paratha|chaat|pani\s+puri|pav\s+bhaji|chole|dal|thali|salad|quinoa|sprouts|khichdi|brownie|custard|rasmalai|gulab\s+jamun|chikki)\b/i;
const TOP_RATED_RX = /\b(?:top[\s-]?rated|highest[\s-]?rated|best[\s-]?rated)\b/i;

function isValidRating(n: number): boolean {
  return Number.isFinite(n) && n >= 0 && n <= 5;
}

/**
 * Parses natural-language rating operator precisely:
 * - "above 4", "more than 4", "greater than 4", "over 4", "> 4" -> gt
 * - "4 and above", "at least 4.5", "minimum 4.5", "4.5+", "4.5 or higher", ">= 4.5" -> gte
 * - "below 3.5", "under 3.5", "less than 3.5", "lower than 3.5", "< 3.5" -> lt
 * - "at most 3.5", "up to 3.5", "<= 3.5" -> lte
 * - "exactly 4", "equal to 4", "rating 4", "rated 4", "= 4" -> eq
 */
export function parseRatingCondition(rawMessage: string): RestaurantRatingCondition | null {
  const text = String(rawMessage || "").trim();
  if (!text) return null;

  // 1. Exact: "exactly 4", "equal to 4", "= 4"
  const eqMatch = text.match(
    /\b(?:exact(?:ly)?|equal(?:s|\s+to)?)\s*(\d(?:\.\d)?)\b|(?:rating|rated)\s*=\s*(\d(?:\.\d)?)/i
  );
  if (eqMatch) {
    const val = Number(eqMatch[1] ?? eqMatch[2]);
    if (isValidRating(val)) return { op: "eq", value: val };
  }

  // 2. Greater-than-or-equal: "4 and above", "4.5 or higher", "at least 4.5", "minimum 4.5", ">= 4.5", "4.5+"
  const gteMatch =
    text.match(/\b(\d(?:\.\d)?)\s*(?:stars?|rating)?\s*(?:and\s+above|or\s+(?:above|higher|more|better))\b/i) ||
    text.match(/\b(?:at\s+least|min(?:imum)?|no\s+less\s+than)\s*(\d(?:\.\d)?)(?:\s*(?:stars?|rating))?\b/i) ||
    text.match(/>=\s*(\d(?:\.\d)?)/) ||
    text.match(/\b(\d(?:\.\d)?)\s*\+(?:\s*(?:stars?|rating))?/i);
  if (gteMatch) {
    const val = Number(gteMatch[1]);
    if (isValidRating(val)) return { op: "gte", value: val };
  }

  // 3. Less-than-or-equal: "at most 3.5", "up to 3.5", "3.5 and below", "<= 3.5"
  const lteMatch =
    text.match(/\b(\d(?:\.\d)?)\s*(?:stars?|rating)?\s*(?:and\s+below|or\s+(?:below|less|lower))\b/i) ||
    text.match(/\b(?:at\s+most|up\s+to|max(?:imum)?(?:\s+rating)?(?:\s+of)?)\s*(\d(?:\.\d)?)(?:\s*(?:stars?|rating))?\b/i) ||
    text.match(/<=\s*(\d(?:\.\d)?)/);
  if (lteMatch) {
    const val = Number(lteMatch[1]);
    if (isValidRating(val)) return { op: "lte", value: val };
  }

  // 4. Strictly greater-than: "above 4", "more than 4", "greater than 4", "over 4", "> 4"
  const gtMatch =
    text.match(/\b(?:above|more\s+than|greater\s+than|higher\s+than|over)\s*(?:a\s+)?(\d(?:\.\d)?)(?:\s*(?:stars?|rating))?\b/i) ||
    text.match(/>\s*(\d(?:\.\d)?)/);
  if (gtMatch) {
    const val = Number(gtMatch[1]);
    if (isValidRating(val)) return { op: "gt", value: val };
  }

  // 5. Strictly less-than: "below 3.5", "under 3.5", "less than 3.5", "lower than 3.5", "< 3.5"
  // Guard against currency like "under 300" (isValidRating rejects > 5 and rupees suffix rejected)
  const ltMatch =
    text.match(/\b(?:below|under|less\s+than|lower\s+than)\s*(?:a\s+)?(\d(?:\.\d)?)(?:\s*(?:stars?|rating))?(?!\s*(?:rs|inr|rupees?|km|kms|min|mins|minutes?))\b/i) ||
    text.match(/<\s*(\d(?:\.\d)?)/);
  if (ltMatch) {
    const val = Number(ltMatch[1]);
    if (isValidRating(val)) return { op: "lt", value: val };
  }

  // 6. Bare "rated 4" / "rating 4" / "4 stars" / "4 star rating" -> exact if "rating 4" / "rated 4", gte for plain "4 stars"
  const ratedExact = text.match(/\b(?:rated|rating(?:\s+of)?)\s+(\d(?:\.\d)?)(?:\s*stars?)?\b/i);
  if (ratedExact) {
    const val = Number(ratedExact[1]);
    if (isValidRating(val)) return { op: "eq", value: val };
  }

  return null;
}

/**
 * Classifies natural-language restaurant rating and top-rated discovery queries,
 * strictly separating them from dish-rating queries and supporting context follow-ups.
 */
export function parseRestaurantRatingQuery(
  rawMessage: string,
  prevContext?: ConversationContext | null
): ParsedRestaurantRatingQuery {
  const text = String(rawMessage || "").trim();
  if (!text) {
    return { isRestaurantRatingIntent: false, isFollowUpOnly: false, isTopRated: false, condition: null };
  }

  const hasRestaurantNoun = RESTAURANT_NOUN_RX.test(text);
  const hasDishNoun = DISH_OR_FOOD_NOUN_RX.test(text);
  const isTopRated = TOP_RATED_RX.test(text);
  const condition = parseRatingCondition(text);
  const explicitCity = detectExplicitCity(text);

  let cuisine: string | undefined;
  for (const c of CUISINES) {
    if (new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text)) {
      cuisine = c;
      break;
    }
  }

  // Dish-specific rating queries (e.g., "biryani rated above 4.5", "dishes with rating above 4")
  // MUST NOT be hijacked as restaurant rating discovery!
  if (hasDishNoun && !hasRestaurantNoun) {
    return {
      isRestaurantRatingIntent: false,
      isFollowUpOnly: false,
      isTopRated: false,
      condition: null,
      explicitCity,
      cuisine,
    };
  }

  // Explicit restaurant rating or top-rated query
  if (hasRestaurantNoun && (condition || isTopRated)) {
    return {
      isRestaurantRatingIntent: true,
      isFollowUpOnly: false,
      isTopRated,
      condition,
      explicitCity,
      cuisine,
    };
  }

  // Standalone "top-rated in Chennai" without dish noun
  if (isTopRated && !hasDishNoun) {
    return {
      isRestaurantRatingIntent: true,
      isFollowUpOnly: false,
      isTopRated: true,
      condition,
      explicitCity,
      cuisine,
    };
  }

  // Follow-up refinement after a restaurant search (e.g., "Only above 4.5", "Below 3.5", "Exactly 4")
  const isFollowUpRatingOnly =
    prevContext?.lastSearchKind === "restaurants" &&
    Boolean(condition) &&
    !hasDishNoun &&
    !/\b(?:rs|inr|rupees?|₹|km|min|mins|minutes?|spice|spicy|mild)\b/i.test(text) &&
    /^(?:only\s+|show\s+(?:only\s+)?|filter\s+(?:to\s+)?)?(?:restaurants?\s+)?(?:rated\s+|rating\s+)?(?:(?:above|more\s+than|greater\s+than|over|at\s+least|min(?:imum)?|below|under|less\s+than|lower\s+than|at\s+most|up\s+to|exact(?:ly)?|equal\s+to|>=|<=|>|<|=)\s*\d(?:\.\d)?|\d(?:\.\d)?\s*(?:stars?|rating)?\s*(?:and\s+(?:above|below)|or\s+(?:above|higher|more|below|less|lower)|\+))(?:\s*(?:stars?|rating))?\.?$/i.test(
      text
    );

  if (isFollowUpRatingOnly && condition) {
    return {
      isRestaurantRatingIntent: true,
      isFollowUpOnly: true,
      isTopRated: Boolean(prevContext?.restaurantSortTopRated),
      condition,
      explicitCity,
      cuisine,
    };
  }

  return {
    isRestaurantRatingIntent: false,
    isFollowUpOnly: false,
    isTopRated: false,
    condition: null,
    explicitCity,
    cuisine,
  };
}

export function matchesRatingCondition(
  rating: unknown,
  condition?: RestaurantRatingCondition | null
): boolean {
  if (!condition) return true;
  if (typeof rating !== "number" || !Number.isFinite(rating)) return false;
  switch (condition.op) {
    case "gt":
      return rating > condition.value;
    case "gte":
      return rating >= condition.value;
    case "lt":
      return rating < condition.value;
    case "lte":
      return rating <= condition.value;
    case "eq":
      return Math.abs(rating - condition.value) < 1e-6;
  }
}

export function formatRatingConditionLabel(condition: RestaurantRatingCondition): string {
  const v = condition.value.toFixed(1);
  switch (condition.op) {
    case "gt":
      return `rating > ${v}`;
    case "gte":
      return `rating >= ${v}`;
    case "lt":
      return `rating < ${v}`;
    case "lte":
      return `rating <= ${v}`;
    case "eq":
      return `rating = ${v}`;
  }
}

export function buildRestaurantSearchMcpArgs(params: {
  city?: string;
  cuisine?: string;
  condition?: RestaurantRatingCondition | null;
  sortTopRated?: boolean;
  isOpen?: boolean;
}): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  if (params.city) args.city = params.city;
  if (params.cuisine) args.cuisine = params.cuisine;
  if (typeof params.isOpen === "boolean") args.is_open = params.isOpen;
  if (params.sortTopRated) args.sort = "rating_desc";
  if (params.condition) {
    const { op, value } = params.condition;
    if (op === "gt") args.min_rating_gt = value;
    else if (op === "gte") args.min_rating = value;
    else if (op === "lt") args.max_rating_lt = value;
    else if (op === "lte") args.max_rating = value;
    else if (op === "eq") args.exact_rating = value;
  }
  return args;
}
