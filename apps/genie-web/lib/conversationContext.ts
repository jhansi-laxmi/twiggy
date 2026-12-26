import { CITIES } from "./media";
import {
  NEGATED_SPICE_RX,
  hasAnyAllergenPhrase,
  hasAnyIngredientExclusionPhrase,
  resolveCityAlias,
  type ParsedFoodIntent,
} from "./queryMatcher";
import type { ConversationContext, DietPreference } from "./types";

function cleanShortReply(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[.,!?'"`~…]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isAffirmativeReply(raw: string): boolean {
  const clean = cleanShortReply(raw);
  return /^(yes|yeah|yep|yup|ya|ok|okay|okie|k|kk|sure|alright|fine|please|please do|go ahead|do it|sounds good|yes please|ok sure|sure ok|yes ok)$/.test(
    clean
  );
}

export function isNegativeReply(raw: string): boolean {
  const clean = cleanShortReply(raw);
  return /^(no|nope|nah|not now|never mind|nevermind|skip|no thanks|no thank you|cancel that|dont|don t|leave it)$/.test(
    clean
  );
}

export function classifyShortReference(raw: string): "same" | "another" | null {
  const clean = cleanShortReply(raw);
  if (/^(same|same one|that one|this one|the same|that|first one|last one)$/.test(clean)) {
    return "same";
  }
  if (
    /^(?:another|another one|other|others|other city|another city|different|different one|something else|else|more|show more|(?:show|give|find|suggest)(?:\s+me)?\s+(?:another|other|different)(?:\s+(?:one|option|dish|item))?)$/.test(
      clean
    )
  ) {
    return "another";
  }
  return null;
}

/**
 * Matches a short city reply like "Hyderabad", "in Chennai", "search Mumbai",
 * "Mumbai please", prioritizing previously suggested cities.
 */
export function detectCityOnlyReply(
  raw: string,
  suggestedCities: string[] = []
): string | null {
  const clean = cleanShortReply(raw)
    .replace(
      /^(in|from|at|for|to|try|search(?:\s+in)?|switch(?:\s+to)?|change(?:\s+(?:city\s+)?to)?|check|show|find|let s try|lets try|how about|what about|maybe|yes|ok|okay|sure)\s+/g,
      ""
    )
    .replace(/\s+(please|pls|city|instead|then)$/g, "")
    .trim();

  if (!clean) return null;

  const pool = [
    ...suggestedCities,
    ...CITIES.filter((c) => !suggestedCities.includes(c)),
  ];

  const directAlias = resolveCityAlias(clean);
  if (directAlias) return directAlias;

  for (const city of pool) {
    if (clean === city.toLowerCase()) return city;
  }
  return null;
}

/**
 * Detects explicit conversational requests to change the user's saved diet preference
 * (e.g. "yeah non veg is ok to me", "change my diet to eggetarian", "I want vegetarian food",
 * "I am okay with Jain food").
 *
 * Intentionally conservative so normal dish searches like "veg biryani", "nonveg biryani",
 * or "jain food, gluten free" are NOT hijacked as profile-update requests.
 */
export function detectDietPreferenceChange(raw: string): DietPreference | null {
  const clean = raw
    .toLowerCase()
    .replace(/[.,!?'"`~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!clean) return null;

  // Never hijack allergen clauses or concrete dish-discovery searches.
  if (hasAnyAllergenPhrase(raw) || hasAnyIngredientExclusionPhrase(raw)) {
    return null;
  }
  if (/\b(biryanis?|dosas?|idlis?|curry|curries|noodles?|fried\s+rice|pizza|burger|paneer|chicken|mutton|prawn|fish|dessert|under|below|within|spicy|mild|rating|menu|cart|preview|order|add|remove|replace|cancel|track)\b/.test(clean)) {
    return null;
  }

  const dietPattern =
    "(non[\\s-]?veg(?:etarian)?|eggetarian|jain|veg(?:etarian)?)";

  const mapToDiet = (token: string): DietPreference | null => {
    const t = token.replace(/[\s-]+/g, "");
    if (t === "nonveg" || t === "nonvegetarian") return "nonveg";
    if (t === "eggetarian") return "eggetarian";
    if (t === "jain") return "jain";
    if (t === "veg" || t === "vegetarian") return "veg";
    return null;
  };

  // Explicit change/set/switch commands
  const changeMatch = clean.match(
    new RegExp(
      `\\b(?:change|switch|update|set|make)\\s+(?:my\\s+)?(?:diet(?:ary)?(?:\\s+preference)?\\s+)?(?:to|as|into)?\\s*${dietPattern}(?:\\s+(?:food|diet|please))?$`,
      "i"
    )
  );
  if (changeMatch) return mapToDiet(changeMatch[1]);

  // Acceptance statements ("yeah non veg is ok to me", "non-veg is okay for me", "I am okay with Jain food")
  const okMatch = clean.match(
    new RegExp(
      `\\b${dietPattern}(?:\\s+food)?\\s+is\\s+(?:ok|okay|fine|alright|good)(?:\\s+(?:for|to|with)\\s+me)?$`,
      "i"
    )
  );
  if (okMatch) return mapToDiet(okMatch[1]);

  const iamOkMatch = clean.match(
    new RegExp(
      `\\bi\\s*(?:am|m)?\\s*(?:ok|okay|fine|alright|good|cool|open)\\s+(?:with|to)\\s+${dietPattern}(?:\\s+food)?$`,
      "i"
    )
  );
  if (iamOkMatch) return mapToDiet(iamOkMatch[1]);

  // Standalone preference statement ("I want vegetarian food", "I prefer Jain food")
  const wantMatch = clean.match(
    new RegExp(
      `^(?:yeah\\s+|yes\\s+|actually\\s+|no\\s+)?i\\s+(?:want|prefer|eat|only\\s+eat)\\s+${dietPattern}(?:\\s+food|\\s+diet|\\s+only)?$`,
      "i"
    )
  );
  if (wantMatch) return mapToDiet(wantMatch[1]);

  return null;
}

export function isLessSpicyRequest(raw: string): boolean {
  return NEGATED_SPICE_RX.test(raw);
}

export function hasExplicitConstraintChange(raw: string): boolean {
  return (
    /\b(under|below|less than|max|maximum|within|up to|budget)\s*(?:₹|rs\.?\s*|inr\s*)?\d+/i.test(
      raw
    ) ||
    /(?:₹|rs\.?\s*|inr\s*)\d{2,5}\b/i.test(raw) ||
    /\b\d{2,5}\s*(?:rs\.?|inr|rupees?)\b/i.test(raw) ||
    /\b(?:spicy|spice)\s*level\s*(?:of|:|=)?\s*[1-5]/i.test(raw) ||
    /\b[1-5]\s*\/\s*5\b/i.test(raw) ||
    /\b(?:min(?:imum)?\s+)?(?:rating|rated)\s*(?:of|>=|>|at least|above|over|:)?\s*\d(?:\.\d)?/i.test(
      raw
    ) ||
    /\b\d(?:\.\d)?\s*\+?\s*(?:stars?|star rating)\b/i.test(raw) ||
    /\b(?:above|over|at least)\s*\d\.\d\b/i.test(raw) ||
    /\b(regular|large|special|combo|coastal)\b/i.test(raw) ||
    /\b(veg|vegetarian|vegan|plant[\s-]?based|non[\s-]?veg|jain|eggetarian|spicy|mild)\b/i.test(raw) ||
    isLessSpicyRequest(raw) ||
    hasAnyAllergenPhrase(raw) ||
    hasAnyIngredientExclusionPhrase(raw) ||
    /\b\d+(?:\.\d+)?\s*(?:km|kms|kilometers?|kilometres?|min|mins|minutes?)\b/i.test(raw) ||
    /\b(?:clear|reset|remove|any|no)\s+(?:all\s+)?(?:filters?|allerg(?:y|ies|ens?)|budget|price|limit|size|variant|rating(?:\s+filter)?|spice(?:\s+level)?|diet(?:\s+preference|\s+filter)?)\b/i.test(
      raw
    )
  );
}

/**
 * Merges a single-constraint or same-dish follow-up with the previous structured
 * conversation context without losing unrelated prior constraints.
 *
 * Key safety invariants:
 * - Allergen restrictions (`excludedAllergens`) ALWAYS persist across dish,
 *   restaurant, and city changes unless the user explicitly clears allergies.
 * - Switching to a DIFFERENT restaurant does NOT leak the prior restaurant's
 *   dish query or menu filters unless the user asks for the "same dish".
 */
export function mergeIntentWithContext(
  intent: ParsedFoodIntent,
  prev: ConversationContext | null | undefined,
  rawMessage: string,
  options?: { switchingRestaurant?: boolean }
): ParsedFoodIntent {
  if (!prev) return intent;

  const clearsAllergies = Boolean(intent.clearFlags.allergies);
  const clearsFilters = Boolean(intent.clearFlags.filters);

  // Explicit positive inclusion ("something with peanuts") flips polarity from prior exclusion
  // on the DISCOVERY intent (server/route profile checks STILL block saved profile allergies!).
  const flippingOutOfExcluded = new Set(intent.includedAllergens || []);
  const prevExcludedFiltered = (prev.excludedAllergens || []).filter(
    (a) => !flippingOutOfExcluded.has(a)
  );
  const excludedAllergensBase = clearsAllergies
    ? [...intent.excludedAllergens]
    : [...new Set([...prevExcludedFiltered, ...intent.excludedAllergens])];

  // Explicit exclusion ("without peanuts") ALWAYS removes that key from includedAllergens.
  const excludedIngredients = clearsAllergies
    ? [...intent.excludedIngredients]
    : [...new Set([...(prev.excludedIngredients || []), ...intent.excludedIngredients])];
  const preserveVegan =
    intent.wantsVegan ||
    (Boolean(prev.wantsVegan) &&
      !intent.clearFlags.diet &&
      !intent.wantsNonVeg &&
      !intent.wantsEggetarian);
  const excludedAllergens = preserveVegan
    ? [...new Set([...excludedAllergensBase, "dairy", "egg"])]
    : excludedAllergensBase;

  const baseIncluded =
    clearsAllergies || clearsFilters
      ? [...(intent.includedAllergens || [])]
      : intent.includedAllergens?.length
        ? [...intent.includedAllergens]
        : [...(prev.includedAllergens || [])];
  // Exclusion ALWAYS wins if an allergen appears in both lists.
  const includedAllergens = baseIncluded.filter((a) => !excludedAllergens.includes(a));
  const ingredientQuery =
    clearsFilters || clearsAllergies
      ? intent.ingredientQuery || undefined
      : intent.ingredientQuery || prev.ingredientQuery || undefined;

  const switchingRestaurant = Boolean(options?.switchingRestaurant);
  const explicitKeepPrevDish =
    Boolean(prev.foodQuery || prev.foodTokens?.length) &&
    !/\b(full\s+menu|entire\s+menu|all\s+dishes|show\s+menu|menu\s+for)\b/i.test(rawMessage) &&
    /\b(same\s+dish|same\s+food|keep\s+(?:the\s+)?(?:same\s+)?dish)\b/i.test(rawMessage);

  // Switching to a different restaurant must not leak the previous restaurant's dish query
  // (e.g., asking "veg menu for Sweet House 6" after searching "mutton biryani").
  if (switchingRestaurant && !explicitKeepPrevDish) {
    return {
      ...intent,
      wantsVegan: preserveVegan,
      excludedAllergens,
      includedAllergens,
      ingredientQuery,
      excludedIngredients,
    };
  }

  const lessSpicy = isLessSpicyRequest(rawMessage);
  const hasNewFood = intent.foodTokens.length > 0;
  const sameFoodAsPrev =
    hasNewFood &&
    Boolean(prev.foodTokens?.length) &&
    intent.foodTokens.every((t) => prev.foodTokens!.includes(t)) &&
    prev.foodTokens!.every((t) => intent.foodTokens.includes(t));
  const cityChanged =
    Boolean(detectCityOnlyReply(rawMessage, prev.suggestedCities)) ||
    Boolean(intent.explicitCity);
  const explicitOnlyKeepPrev =
    !hasNewFood &&
    Boolean(prev.foodQuery || prev.foodTokens?.length) &&
    !/\b(full\s+menu|entire\s+menu|all\s+dishes|show\s+menu|menu\s+for)\b/i.test(rawMessage) &&
    /\b(only|keep|same\s+dish|same\s+food)\b/i.test(rawMessage);

  const isRefining =
    explicitKeepPrevDish ||
    explicitOnlyKeepPrev ||
    (!hasNewFood && (hasExplicitConstraintChange(rawMessage) || cityChanged)) ||
    sameFoodAsPrev;

  // ALWAYS preserve declared allergen & ingredient restrictions across dish, restaurant, and city changes!
  if (!isRefining) {
    return {
      ...intent,
      wantsVegan: preserveVegan,
      excludedAllergens,
      includedAllergens,
      ingredientQuery,
      excludedIngredients,
    };
  }

  if (clearsFilters) {
    return {
      ...intent,
      targetCity: intent.explicitCity || prev.city || intent.targetCity,
      foodQuery: prev.foodQuery || intent.foodQuery,
      foodTokens: prev.foodTokens?.length ? prev.foodTokens : intent.foodTokens,
      cuisine: intent.cuisine || undefined,
      wantsVegan: preserveVegan,
      excludedAllergens,
      includedAllergens: [],
      ingredientQuery: undefined,
      excludedIngredients,
    };
  }

  const clearDiet = Boolean(intent.clearFlags.diet);
  const clearSpice = Boolean(intent.clearFlags.spice);
  const clearPrice = Boolean(intent.clearFlags.maxPrice);
  const clearVariant = Boolean(intent.clearFlags.variant);
  const clearRating = Boolean(intent.clearFlags.minRating);

  const mentionsDietSwitch =
    intent.wantsVeg || intent.wantsJain || intent.wantsNonVeg || intent.wantsEggetarian;

  const nextSpiceLevel =
    clearSpice || lessSpicy || intent.minSpiceLevel !== undefined
      ? undefined
      : intent.spiceLevel !== undefined
        ? intent.spiceLevel
        : prev.spiceLevel;
  const nextMinSpiceLevel =
    clearSpice || lessSpicy || intent.spiceLevel !== undefined || intent.maxSpiceLevel !== undefined
      ? undefined
      : intent.minSpiceLevel !== undefined
        ? intent.minSpiceLevel
        : prev.minSpiceLevel;
  const nextMaxSpiceLevel = clearSpice
    ? undefined
    : intent.spiceLevel !== undefined || intent.minSpiceLevel !== undefined
      ? undefined
      : intent.maxSpiceLevel !== undefined
        ? intent.maxSpiceLevel
        : prev.maxSpiceLevel;
  const nextWantsSpicy =
    clearSpice ||
    lessSpicy ||
    intent.spiceLevel !== undefined ||
    intent.minSpiceLevel !== undefined ||
    intent.maxSpiceLevel !== undefined
      ? false
      : intent.wantsSpicy
        ? true
        : Boolean(prev.wantsSpicy);

  return {
    ...intent,
    targetCity: intent.explicitCity || prev.city || intent.targetCity,
    foodQuery: prev.foodQuery || intent.foodQuery,
    foodTokens: prev.foodTokens?.length ? prev.foodTokens : intent.foodTokens,
    variant: clearVariant ? undefined : intent.variant || prev.variant,
    spiceLevel: nextSpiceLevel,
    minSpiceLevel: nextMinSpiceLevel,
    maxSpiceLevel: nextMaxSpiceLevel,
    minRating: clearRating ? undefined : intent.minRating ?? prev.minRating,
    cuisine: intent.cuisine || prev.cuisine,
    maxPrice: clearPrice ? undefined : intent.maxPrice ?? prev.maxPrice,
    maxDistanceKm: intent.maxDistanceKm ?? prev.maxDistanceKm,
    maxEtaMinutes: intent.maxEtaMinutes ?? prev.maxEtaMinutes,
    wantsVeg: clearDiet
      ? false
      : mentionsDietSwitch
        ? intent.wantsVeg || preserveVegan
        : Boolean(prev.wantsVeg) || preserveVegan,
    wantsVegan: clearDiet ? false : preserveVegan,
    wantsJain: clearDiet ? false : mentionsDietSwitch ? intent.wantsJain : Boolean(prev.wantsJain),
    wantsNonVeg: clearDiet
      ? false
      : mentionsDietSwitch
        ? intent.wantsNonVeg
        : Boolean(prev.wantsNonVeg),
    wantsEggetarian: clearDiet
      ? false
      : mentionsDietSwitch
        ? intent.wantsEggetarian
        : Boolean(prev.wantsEggetarian),
    wantsSpicy: nextWantsSpicy,
    excludedAllergens,
    includedAllergens,
    ingredientQuery,
    excludedIngredients,
  };
}

export function buildContextFromIntent(
  intent: ParsedFoodIntent,
  overrides?: Partial<ConversationContext>
): ConversationContext {
  return {
    foodQuery: intent.foodQuery || undefined,
    foodTokens: intent.foodTokens.length ? intent.foodTokens : undefined,
    variant: intent.variant,
    spiceLevel: intent.spiceLevel,
    minSpiceLevel: intent.minSpiceLevel,
    maxSpiceLevel: intent.maxSpiceLevel,
    minRating: intent.minRating,
    city: intent.targetCity,
    cuisine: intent.cuisine,
    maxPrice: intent.maxPrice,
    maxDistanceKm: intent.maxDistanceKm,
    maxEtaMinutes: intent.maxEtaMinutes,
    wantsVeg: intent.wantsVeg,
    wantsVegan: intent.wantsVegan,
    wantsJain: intent.wantsJain,
    wantsNonVeg: intent.wantsNonVeg,
    wantsEggetarian: intent.wantsEggetarian,
    wantsSpicy: intent.wantsSpicy,
    excludedAllergens: intent.excludedAllergens.length
      ? intent.excludedAllergens
      : undefined,
    includedAllergens: intent.includedAllergens?.length
      ? intent.includedAllergens
      : undefined,
    ingredientQuery: intent.ingredientQuery || null,
    excludedIngredients: intent.excludedIngredients.length
      ? intent.excludedIngredients
      : undefined,
    activeRestaurantId: undefined,
    pendingAction: null,
    pendingQuestion: null,
    suggestedCities: [],
    ...overrides,
  };
}
