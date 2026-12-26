import { computeDeliveryEstimate, type CustomerCoordinates } from "./deliveryEta";
import { CITIES, CUISINES } from "./media";
import { CITY_ALIAS_MAP, DATASET_DISH_WORDS } from "./spellCorrect";
import type { Dish, Restaurant } from "./types";

const COMPOUND_FOOD_FIXES: Array<[RegExp, string]> = [
  [/\bice\s*-?\s*creams?\b/gi, "ice cream"],
  [/\bicecreams?\b/gi, "ice cream"],
  [/\bfried\s*-?\s*rice\b/gi, "fried rice"],
  [/\bfriedrice\b/gi, "fried rice"],
  [/\bgulab\s*-?\s*jamuns?\b/gi, "gulab jamun"],
  [/\bgulabjamuns?\b/gi, "gulab jamun"],
  [/\bpani\s*-?\s*puris?\b/gi, "pani puri"],
  [/\bpanipuris?\b/gi, "pani puri"],
  [/\bbutter\s*-?\s*chicken\b/gi, "butter chicken"],
  [/\bbutterchicken\b/gi, "butter chicken"],
  [/\bmasala\s*-?\s*dosas?\b/gi, "masala dosa"],
  [/\bmasaladosas?\b/gi, "masala dosa"],
  [/\bcheese\s*-?\s*cakes?\b/gi, "cheese cake"],
  [/\bcheesecakes?\b/gi, "cheese cake"],
  [/\bpav\s*-?\s*bhaji\b/gi, "pav bhaji"],
  [/\bpavbhaji\b/gi, "pav bhaji"],
  [/\bfruit\s*-?\s*custard\b/gi, "fruit custard"],
  [/\bchocolate\s*-?\s*brownies?\b/gi, "chocolate brownie"],
];

const ALLERGEN_TOKEN_PATTERN =
  "tree[\\s-]?nuts?|peanuts?|groundnuts?|nuts?|shellfish|prawns?|shrimps?|crabs?|dairy|milk|lactose|gluten|wheat|soy|soya|eggs?";

const ALLERGEN_LIST_PATTERN = `(?:${ALLERGEN_TOKEN_PATTERN})(?:(?:\\s*,\\s*(?:and|or)?\\s*|\\s+(?:and|or)\\s+|\\s*[&/]\\s*)(?:any\\s+|no\\s+)?(?:${ALLERGEN_TOKEN_PATTERN}))*`;

// Non-allergen ingredient exclusions (kept strictly separate from dataset allergen keys).
const NON_ALLERGEN_INGREDIENT_MAP: Array<{ key: string; pattern: string }> = [
  { key: "onion", pattern: "onions?|shallots?" },
  { key: "garlic", pattern: "garlic" },
  { key: "mushroom", pattern: "mushrooms?" },
  { key: "tomato", pattern: "tomato(?:es)?" },
  { key: "ginger", pattern: "ginger" },
  { key: "coriander", pattern: "coriander|cilantro" },
  { key: "chili", pattern: "chill?i(?:es)?" },
  { key: "capsicum", pattern: "capsicum|bell\\s+peppers?" },
  { key: "potato", pattern: "potato(?:es)?" },
];

const INGREDIENT_TOKEN_PATTERN = NON_ALLERGEN_INGREDIENT_MAP.map((i) => i.pattern).join("|");
const INGREDIENT_LIST_PATTERN = `(?:${INGREDIENT_TOKEN_PATTERN})(?:(?:\\s*,\\s*(?:and|or)?\\s*|\\s+(?:and|or)\\s+|\\s*[&/]\\s*)(?:any\\s+|no\\s+)?(?:${INGREDIENT_TOKEN_PATTERN}))*`;

const INGREDIENT_EXCLUSION_REGEXES: RegExp[] = [
  new RegExp(
    `\\b(?:no|without|avoid|avoiding|skip|exclude|excluding|don'?t\\s+(?:eat|like|want|have)|do\\s+not\\s+(?:eat|like|want|have)|can'?t\\s+(?:eat|have)|cannot\\s+(?:eat|have))\\s+(?:any\\s+)?${INGREDIENT_LIST_PATTERN}\\b`,
    "gi"
  ),
  new RegExp(`\\b(?:${INGREDIENT_TOKEN_PATTERN})[\\s-]+free\\b`, "gi"),
  new RegExp(`\\bfree\\s+(?:of|from)\\s+${INGREDIENT_LIST_PATTERN}\\b`, "gi"),
];

// Dataset-verified variants (checked against data/dishes.json).
export const KNOWN_VARIANTS = ["regular", "large", "special", "combo", "coastal"] as const;
const VARIANT_RX = new RegExp(`\\b(${KNOWN_VARIANTS.join("|")})\\b`, "i");
const VARIANT_GLOBAL_RX = new RegExp(`\\b(${KNOWN_VARIANTS.join("|")})\\b`, "gi");

const STOP_WORDS = new Set([
  "i",
  "im",
  "am",
  "want",
  "need",
  "give",
  "get",
  "find",
  "show",
  "order",
  "search",
  "look",
  "looking",
  "bring",
  "send",
  "add",
  "remove",
  "delete",
  "drop",
  "replace",
  "swap",
  "cart",
  "increase",
  "decrease",
  "update",
  "qty",
  "quantity",
  "cheaper",
  "cheapest",
  "alternative",
  "alternatives",
  "first",
  "second",
  "third",
  "last",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "preview",
  "browse",
  "view",
  "display",
  "list",
  "see",
  "open",
  "check",
  "please",
  "pls",
  "me",
  "my",
  "some",
  "something",
  "any",
  "all",
  "every",
  "entire",
  "whole",
  "fresh",
  "a",
  "an",
  "the",
  "for",
  "of",
  "with",
  "from",
  "at",
  "in",
  "on",
  "to",
  "by",
  "near",
  "nearby",
  "around",
  "here",
  "now",
  "today",
  "tonight",
  "right",
  "dish",
  "dishes",
  "food",
  "foods",
  "item",
  "items",
  "meal",
  "meals",
  "lunch",
  "dinner",
  "breakfast",
  "snack",
  "snacks",
  "option",
  "options",
  "menu",
  "restaurant",
  "restaurants",
  "place",
  "places",
  "available",
  "eat",
  "eating",
  "feel",
  "crave",
  "craves",
  "craved",
  "can",
  "what",
  "whats",
  "good",
  "best",
  "spots",
  "spot",
  "best",
  "tasty",
  "nice",
  "hot",
  "fresh",
  "craving",
  "like",
  "have",
  "you",
  "would",
  "veg",
  "vegetarian",
  "vegan",
  "plant",
  "based",
  "nonveg",
  "jain",
  "eggetarian",
  "spicy",
  "mild",
  "light",
  "very",
  "extra",
  "less",
  "not",
  "under",
  "below",
  "within",
  "max",
  "budget",
  "price",
  "cost",
  "rs",
  "inr",
  "rupee",
  "rupees",
  "arrives",
  "arrive",
  "arriving",
  "delivery",
  "delivered",
  "minute",
  "minutes",
  "min",
  "mins",
  "km",
  "kms",
  "kilometer",
  "kilometers",
  "kilometre",
  "kilometres",
  "away",
  "distance",
  "far",
  "eta",
  "than",
  "office",
  "home",
  "friend",
  "friends",
  "colleague",
  "roommate",
  "brother",
  "sister",
  "family",
  "guest",
  "guests",
  "someone",
  "myself",
  "dost",
  "kosam",
  "liye",
  "snehithudu",
  "snehitudu",
  "mithrudu",
  "product",
  "products",
  "is",
  "are",
  "that",
  "and",
  "or",
  // Conversational fillers across EN / Hinglish / TE-EN (never dish search tokens)
  "thoda",
  "thodi",
  "sa",
  "bhejo",
  "dikhao",
  "batao",
  "mujhe",
  "mujhko",
  "kuch",
  "chahiye",
  "chahie",
  "karo",
  "kar",
  "do",
  "suggest",
  "recommend",
  "koncham",
  "please",
  "plz",
  "naaku",
  "naku",
  "kavali",
  "cheyyi",
  "pettandi",
  "healthy",
  "healthier",
  "wholesome",
  "nutritious",
  "but",
  "it",
  "this",
  "ok",
  "okay",
  "okie",
  "yes",
  "yeah",
  "yep",
  "yup",
  "sure",
  "no",
  "nope",
  "nah",
  "alright",
  "fine",
  "same",
  "another",
  "other",
  "one",
  "ones",
  "else",
  "more",
  "thanks",
  "thank",
  "make",
  "turn",
  "switch",
  "change",
  "keep",
  "filter",
  "filters",
  "clear",
  "reset",
  "remove",
  "set",
  "only",
  "just",
  "try",
  "rather",
  "instead",
  "maybe",
  "actually",
  "also",
  "too",
  "rating",
  "ratings",
  "rated",
  "star",
  "stars",
  "above",
  "over",
  "minimum",
  "least",
  "size",
  "variant",
  "large",
  "regular",
  "special",
  "combo",
  "coastal",
  "level",
  "spice",
  "city",
  "cities",
  "allergic",
  "allergy",
  "allergies",
  "allergen",
  "allergens",
  "intolerant",
  "intolerance",
  "dont",
  "doesnt",
  "so",
  "free",
  "avoid",
  "avoiding",
  "without",
  "exclude",
  "excluding",
  "skip",
  "cant",
  "cannot",
  "because",
  "since",
  "safe",
  "friendly",
  "meant",
  // Telugu-English intent & language markers (defense in depth: never become dish tokens)
  "naku",
  "naaku",
  "nenu",
  "maaku",
  "maku",
  "memu",
  "kavali",
  "kaavali",
  "kavaali",
  "kavalandi",
  "tinali",
  "thinali",
  "tinalani",
  "thinalani",
  "tinadaniki",
  "thinadaniki",
  "tinadam",
  "thinadam",
  "tindam",
  "tinandi",
  "tinalanundi",
  "anipistundhi",
  "anipisthundhi",
  "anipisthundi",
  "anipistundi",
  "anipistondi",
  "anipinchindhi",
  "undhi",
  "undi",
  "chupinchu",
  "chupinchandi",
  "choopinchu",
  "cheyyali",
  "cheyali",
  "cheyyi",
  "cheyi",
  "chey",
  "cheyyandi",
  "cheyandi",
  "ekkada",
  "ekada",
  "dorukuthundhi",
  "dorukutundi",
  "dorukuthunda",
  "dorukutundha",
  "mariyu",
  "leda",
]);

function singularizeToken(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith("ies") && token.length > 4) return `${token.slice(0, -3)}y`;
  if (/(ches|shes|sses|xes|zes)$/.test(token)) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

export function normalizeFoodText(raw: string): string {
  let out = raw.toLowerCase().replace(/[₹.,!?()[\]{}"'“”]/g, " ");
  for (const [rx, replacement] of COMPOUND_FOOD_FIXES) {
    out = out.replace(rx, replacement);
  }
  return out.replace(/\s+/g, " ").trim();
}

export interface IntentClearFlags {
  maxPrice?: boolean;
  variant?: boolean;
  minRating?: boolean;
  spice?: boolean;
  diet?: boolean;
  allergies?: boolean;
  filters?: boolean;
}

export interface ParsedFoodIntent {
  rawMessage: string;
  targetCity: string;
  explicitCity?: string;
  cuisine?: string;
  foodQuery: string;
  foodTokens: string[];
  foodItems: string[];
  variant?: string;
  spiceLevel?: number;
  minSpiceLevel?: number;
  maxSpiceLevel?: number;
  minRating?: number;
  maxPrice?: number;
  maxDistanceKm?: number;
  maxEtaMinutes?: number;
  wantsVeg: boolean;
  wantsVegan: boolean;
  wantsJain: boolean;
  wantsNonVeg: boolean;
  wantsEggetarian: boolean;
  wantsSpicy: boolean;
  excludedAllergens: string[];
  includedAllergens: string[];
  ingredientQuery?: string;
  excludedIngredients: string[];
  clearFlags: IntentClearFlags;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const CITY_ALIAS_KEYS = Object.keys(CITY_ALIAS_MAP).sort((a, b) => b.length - a.length);

export function resolveCityAlias(raw: string): string | undefined {
  const clean = raw.trim().toLowerCase();
  if (!clean) return undefined;
  if (CITY_ALIAS_MAP[clean]) return CITY_ALIAS_MAP[clean];
  for (const c of CITIES) {
    if (clean === c.toLowerCase()) return c;
  }
  return undefined;
}

export function detectExplicitCity(text: string): string | undefined {
  const lower = text.toLowerCase();
  for (const alias of CITY_ALIAS_KEYS) {
    const rx = new RegExp(`\\b${escapeRegex(alias)}\\b`, "i");
    if (rx.test(lower)) return CITY_ALIAS_MAP[alias];
  }
  for (const c of CITIES) {
    const rx = new RegExp(`\\b${escapeRegex(c.toLowerCase())}\\b`, "i");
    if (rx.test(lower)) return c;
  }
  return undefined;
}

function detectVariant(normalized: string): string | undefined {
  const m = normalized.match(VARIANT_RX);
  return m ? m[1].toLowerCase() : undefined;
}

export const NEGATED_SPICE_RX =
  /\b(?:(?:less|not(?:\s+(?:too|very|so|overly|extra))?|no|without|low|non)[\s-]+spic[ye]|mild(?:ly)?)\b/i;

function detectSpiceLevel(rawText: string): {
  exact?: number;
  min?: number;
  max?: number;
  wantsSpicy: boolean;
} {
  const isNegatedSpice = NEGATED_SPICE_RX.test(rawText);

  const exactMatch =
    rawText.match(/\b(?:spicy|spice)\s*level\s*(?:of|:|=)?\s*([1-5])(?:\s*\/\s*5)?\b/i) ||
    rawText.match(/\blevel\s*(?:of|:|=)?\s*([1-5])\s*\/\s*5\b/i) ||
    rawText.match(/\b([1-5])\s*\/\s*5\s*(?:spicy|spice)\b/i) ||
    rawText.match(/\b(?:spicy|spice)\s*([1-5])\s*\/\s*5\b/i) ||
    rawText.match(/\b(?:spicy|spice)\s*level\s*([1-5])\b/i);

  if (exactMatch) {
    const val = Number(exactMatch[1]);
    if (Number.isInteger(val) && val >= 1 && val <= 5) {
      return { exact: val, min: undefined, max: undefined, wantsSpicy: false };
    }
  }

  if (isNegatedSpice) {
    return { exact: undefined, min: undefined, max: 2, wantsSpicy: false };
  }

  if (/\b(?:very|extra|super|extremely|ultra|high(?:ly)?)\s+spic[ye]\b/i.test(rawText)) {
    return { exact: undefined, min: 4, max: undefined, wantsSpicy: false };
  }

  const wantsSpicy = /\bspicy\b/i.test(rawText);
  return { exact: undefined, min: undefined, max: undefined, wantsSpicy };
}

function detectMinRating(text: string): number | undefined {
  const m =
    text.match(
      /\b(?:min(?:imum)?\s+)?(?:rating|rated)\s*(?:of|>=|>|at least|above|over|:)?\s*(\d(?:\.\d)?)\s*\+?/i
    ) ||
    text.match(/\b(\d(?:\.\d)?)\s*\+?\s*(?:stars?|star rating)\b/i) ||
    text.match(/\b(?:at least|above|over|min(?:imum)?)\s*(\d(?:\.\d)?)\s*(?:stars?|rating)\b/i) ||
    text.match(/\b(?:above|over|at least)\s*(\d\.\d)\b/i);
  if (!m) return undefined;
  const val = Number(m[1]);
  return Number.isFinite(val) && val > 0 && val <= 5 ? val : undefined;
}

function detectMaxDistanceKm(text: string): number | undefined {
  const m = text.match(
    /(?:within|under|below|less than|nearer than|max|up to)?\s*(\d+(?:\.\d+)?)\s*(?:km|kms|kilometers?|kilometres?)\b/i
  );
  if (!m) return undefined;
  const val = Number(m[1]);
  return Number.isFinite(val) && val > 0 ? val : undefined;
}

function detectMaxEtaMinutes(text: string): number | undefined {
  const m =
    text.match(
      /(?:deliver(?:y|ed)?\s*(?:within|under|in|less than)|arrives?\s*(?:in|within|under)|within|under|below|less than|max|in)\s*(\d{1,3})\s*(?:min|mins|minutes?)\b/i
    ) ||
    text.match(/(\d{1,3})\s*(?:min|mins|minutes?)\s*(?:or less|delivery|max|eta)\b/i);
  if (!m) return undefined;
  const val = Number(m[1]);
  return Number.isFinite(val) && val > 0 ? val : undefined;
}

function detectMaxPrice(text: string): number | undefined {
  // Mask out distance, ETA, spice levels, and ratings first so they are never misparsed as price.
  const cleaned = text
    .replace(
      /\b(?:deliver(?:y|ed)?\s*)?(?:within|under|below|less than|nearer than|max|up to|arrives?\s*(?:in|within|under)|in)\s*\d+(?:\.\d+)?\s*(?:km|kms|kilometers?|kilometres?|min|mins|minutes?)\b/gi,
      " "
    )
    .replace(/\b\d+(?:\.\d+)?\s*(?:km|kms|kilometers?|kilometres?|min|mins|minutes?)\b/gi, " ")
    .replace(/\b(?:spicy|spice)?\s*level\s*(?:of|:|=)?\s*[1-5](?:\s*\/\s*5)?\b/gi, " ")
    .replace(/\b[1-5]\s*\/\s*5\b/gi, " ")
    .replace(
      /\b(?:min(?:imum)?\s+)?(?:rating|rated)\s*(?:of|>=|>|at least|above|over|:)?\s*\d(?:\.\d)?\s*\+?/gi,
      " "
    )
    .replace(/\b\d(?:\.\d)?\s*\+?\s*(?:stars?|star rating)\b/gi, " ");

  const m =
    cleaned.match(
      /(?:under|below|less than|max|maximum|within|up to|budget)\s*(?:of\s*)?(?:₹|rs\.?\s*|inr\s*)?(\d{2,5})(?!\s*(?:km|kms|kilometers?|kilometres?|min|mins|minutes?))\b/i
    ) ||
    cleaned.match(/(?:₹|rs\.?\s*|inr\s*)(\d{2,5})\b/i) ||
    cleaned.match(/\b(\d{2,5})\s*(?:rs\.?|inr|rupees?)\b/i);
  if (!m) return undefined;
  const val = Number(m[1]);
  return Number.isFinite(val) && val >= 20 ? val : undefined;
}

const ALLERGEN_GROUPS: Array<{
  keys: string[];
  aliases: string;
}> = [
  // Keep peanut and tree_nut strictly separate!
  { keys: ["peanut"], aliases: "peanuts?|groundnuts?" },
  { keys: ["tree_nut"], aliases: "tree[\\s-]?nuts?" },
  // Generic "nuts" (when NOT preceded by "tree") conservatively excludes BOTH peanut AND tree_nut.
  { keys: ["peanut", "tree_nut"], aliases: "(?<!tree[\\s-])nuts?" },
  { keys: ["shellfish"], aliases: "shellfish|prawns?|shrimps?|crabs?" },
  { keys: ["dairy"], aliases: "dairy|milk|lactose" },
  { keys: ["gluten"], aliases: "gluten|wheat" },
  { keys: ["soy"], aliases: "soy|soya" },
  { keys: ["egg"], aliases: "eggs?" },
];

// Order matters: match multi-allergen lists before individual tokens so
// "no peanuts and dairy" or "allergic to peanuts, tree nuts, or gluten"
// captures EVERY allergen and strips the entire clause from foodTokens!
const ALLERGEN_CLAUSE_REGEXES: RegExp[] = [
  new RegExp(
    `\\b(?:no|without|avoid|avoiding|skip|exclude|excluding|allergic(?:\\s+to)?|intolerant(?:\\s+to)?|can'?t\\s+(?:eat|have)|cannot\\s+(?:eat|have))\\s+(?:any\\s+)?${ALLERGEN_LIST_PATTERN}\\b`,
    "gi"
  ),
  new RegExp(NEGATED_SPICE_RX.source, "gi"),
  new RegExp(
    `\\b${ALLERGEN_LIST_PATTERN}[\\s-]+(?:allerg(?:y|ies)|intoleran(?:ce|t))\\b`,
    "gi"
  ),
  new RegExp(`\\b(?:${ALLERGEN_TOKEN_PATTERN})[\\s-]+free\\b`, "gi"),
  new RegExp(`\\bfree\\s+(?:of|from)\\s+${ALLERGEN_LIST_PATTERN}\\b`, "gi"),
];

function mapTermFragmentToAllergenKeys(fragment: string): string[] {
  const keys = new Set<string>();
  const lower = fragment.toLowerCase();
  for (const group of ALLERGEN_GROUPS) {
    const rx = new RegExp(`\\b(?:${group.aliases})\\b`, "i");
    if (rx.test(lower)) {
      for (const k of group.keys) keys.add(k);
    }
  }
  return [...keys];
}

export function detectExcludedAllergens(text: string): string[] {
  const excluded = new Set<string>();
  const normalized = text.toLowerCase();

  for (const rx of ALLERGEN_CLAUSE_REGEXES) {
    const clone = new RegExp(rx.source, rx.flags);
    let m: RegExpExecArray | null;
    while ((m = clone.exec(normalized)) !== null) {
      const phrase = m[0];
      if (/spic[ye]|mild/i.test(phrase)) continue;
      for (const key of mapTermFragmentToAllergenKeys(phrase)) {
        excluded.add(key);
      }
    }
  }
  return [...excluded];
}

// Specific real dataset dishes whose names contain an allergen token — keep them as dish searches!
const NAMED_ALLERGEN_DISH_RX =
  /\b(?:peanut\s+chikki|egg\s+fried\s+rice|crab\s+curry|prawn\s+curry|prawn\s+fry|fish\s+curry|fish\s+fry|butter\s+chicken|paneer\s+biryani|paneer\s+butter\s+masala|kadai\s+paneer|chilli\s+paneer|paneer\s+tikka)\b/i;

/**
 * Extracts positive allergen inclusion requests (e.g., "I want peanut items to order",
 * "something with peanuts", "food containing nuts", "peanut dishes", "tree nut items").
 * - Maps "nuts" conservatively to ["peanut", "tree_nut"].
 * - Keeps "peanut" and "tree_nut" distinct.
 * - Never treats negative clauses ("without peanuts", "peanut allergy") as positive inclusions.
 * - Preserves specific named dishes (e.g., "Peanut Chikki", "Egg Fried Rice") as dish-name queries.
 */
export function detectIncludedAllergens(text: string): {
  includedAllergens: string[];
  matchedClauses: string[];
} {
  const lower = String(text || "").toLowerCase();
  if (!lower.trim()) return { includedAllergens: [], matchedClauses: [] };
  if (NAMED_ALLERGEN_DISH_RX.test(lower)) {
    return { includedAllergens: [], matchedClauses: [] };
  }

  // Strip negative allergen clauses FIRST so "without peanuts" never leaks into inclusion.
  let positiveOnly = lower;
  for (const rx of ALLERGEN_CLAUSE_REGEXES) {
    positiveOnly = positiveOnly.replace(new RegExp(rx.source, rx.flags), " ");
  }

  const included = new Set<string>();
  const matchedClauses: string[] = [];
  const patterns: RegExp[] = [
    new RegExp(
      `\\b(?:with|containing|contains|has|have|having|includes?|including|made\\s+with|rich\\s+in)\\s+(?:some\\s+|any\\s+)?${ALLERGEN_LIST_PATTERN}\\b`,
      "gi"
    ),
    new RegExp(
      `\\b(${ALLERGEN_TOKEN_PATTERN})\\s+(?:items?|dishes?|foods?|options?|products?|snacks?|recipes?|meals?|based)\\b`,
      "gi"
    ),
  ];

  for (const rx of patterns) {
    let m: RegExpExecArray | null;
    while ((m = rx.exec(positiveOnly)) !== null) {
      matchedClauses.push(m[0]);
      for (const key of mapTermFragmentToAllergenKeys(m[0])) {
        included.add(key);
      }
    }
  }

  return { includedAllergens: [...included], matchedClauses };
}

/**
 * Detects positive ingredient queries that cannot be individually verified from
 * the dataset's allergen-only schema (specifically "cheese" and "milk" under general `dairy`).
 */
export function detectUnverifiedIngredientQuery(text: string): string | undefined {
  const lower = String(text || "").toLowerCase();
  if (!lower.trim()) return undefined;
  // Never match negative exclusion clauses ("no cheese", "without milk", "lactose intolerant")
  if (
    /\b(?:no|without|avoid|avoiding|skip|exclude|excluding|free|allergic|allergy|intolerant|intolerance)\s+(?:any\s+)?(?:cheese|milk|dairy|lactose)\b/i.test(
      lower
    )
  ) {
    return undefined;
  }
  if (/\bcheese\b/i.test(lower)) return "cheese";
  if (/\bmilk\b/i.test(lower)) return "milk";
  return undefined;
}

/**
 * Detects explicit search-filter reset / fresh-search commands in English and
 * Telugu-English (e.g. "ok now you have to clear all the filters", "reset filters",
 * "start a fresh search", "anni filters remove cheyyi").
 * Intentionally rejects dish requests such as "I want all paneer dishes".
 */
export function isClearFiltersCommand(rawText: string): boolean {
  const lower = rawText.toLowerCase().replace(/[.,!?'"`]+/g, " ").replace(/\s+/g, " ").trim();
  if (!lower) return false;

  // Never hijack cart-clear or single-item cart actions
  if (/\b(?:cart|bag)\b/.test(lower)) return false;

  // Explicit filter reset phrases (allow optional "the", "my", "all", "search", "active", "current")
  if (
    /\b(?:clear|reset|remove|drop|wipe)\s+(?:all\s+)?(?:of\s+)?(?:the\s+|my\s+|active\s+|current\s+)?(?:all\s+)?(?:search\s+)?filters?\b/.test(
      lower
    )
  ) {
    return true;
  }

  // "start a fresh search", "start fresh", "fresh search", "reset search"
  if (
    /\b(?:start\s+(?:a\s+)?fresh\s+search|fresh\s+search|new\s+search|reset\s+(?:the\s+|my\s+)?search|clear\s+(?:the\s+|my\s+)?search)\b/.test(
      lower
    )
  ) {
    return true;
  }

  // Telugu-English: "anni filters remove cheyyi", "filters anni clear chey", "filters reset cheyyi"
  if (
    /\b(?:anni\s+filters?|filters?\s+anni)\s+(?:remove|delete|clear|reset|theesey)\b/.test(lower) ||
    /\bfilters?\s+(?:remove|delete|clear|reset|theesey)\s*(?:chey|cheyi|cheyyi|cheyyandi|cheyandi)?\b/.test(lower)
  ) {
    return true;
  }

  return false;
}

function detectClearFlags(rawText: string): IntentClearFlags {
  const lower = rawText.toLowerCase();
  return {
    filters: isClearFiltersCommand(rawText) || undefined,
    allergies:
      /\b(?:clear|reset|remove)\s+(?:all\s+)?allerg(?:y|ies|ens?)\b/.test(lower) || undefined,
    maxPrice: /\b(?:any|no|clear|remove|reset)\s+(?:budget|price|limit)\b/.test(lower) || undefined,
    variant: /\b(?:any|no|clear|remove|reset)\s+(?:size|variant)\b/.test(lower) || undefined,
    minRating: /\b(?:any|no|clear|remove|reset)\s+rating(?:\s+filter)?\b/.test(lower) || undefined,
    spice: /\b(?:any|no|clear|remove|reset)\s+spice(?:\s+level)?\b/.test(lower) || undefined,
    diet: /\b(?:any|no|clear|remove|reset)\s+diet(?:\s+preference|\s+filter)?\b/.test(lower) || undefined,
  };
}

export function detectExcludedIngredients(text: string): string[] {
  const excluded = new Set<string>();
  const lower = text.toLowerCase();
  for (const rx of INGREDIENT_EXCLUSION_REGEXES) {
    const clone = new RegExp(rx.source, rx.flags);
    let m: RegExpExecArray | null;
    while ((m = clone.exec(lower)) !== null) {
      const phrase = m[0];
      for (const entry of NON_ALLERGEN_INGREDIENT_MAP) {
        if (new RegExp(`\\b(?:${entry.pattern})\\b`, "i").test(phrase)) {
          excluded.add(entry.key);
        }
      }
    }
  }
  return [...excluded];
}

export function hasAnyIngredientExclusionPhrase(rawText: string): boolean {
  const lower = rawText.toLowerCase();
  return INGREDIENT_EXCLUSION_REGEXES.some((rx) =>
    new RegExp(rx.source, rx.flags).test(lower)
  );
}

export type IngredientCheckResult =
  | { status: "clear"; conflicts: [] }
  | { status: "conflict"; conflicts: string[] }
  | { status: "unknown"; conflicts: [] };

/**
 * Checks a dish against non-allergen ingredient exclusions (e.g., onion, garlic, mushroom, tomato).
 * NEVER treats missing ingredient metadata or `jain_friendly` as proof an ingredient is absent.
 */
export function checkDishIngredients(
  dish: Pick<Dish, "name" | "ingredients"> | { name?: string; ingredients?: unknown },
  excludedIngredients: string[]
): IngredientCheckResult {
  if (!excludedIngredients.length) {
    return { status: "clear", conflicts: [] };
  }

  const normalizedExcluded = excludedIngredients.map((i) => i.trim().toLowerCase()).filter(Boolean);
  const nameLower = String(dish.name || "").toLowerCase();
  const hasIngredientArray = Array.isArray(dish.ingredients) && dish.ingredients.length > 0;
  const ingredientsLower = hasIngredientArray
    ? (dish.ingredients as unknown[]).map((i) => String(i).trim().toLowerCase())
    : [];

  const conflicts: string[] = [];
  for (const ex of normalizedExcluded) {
    const entry = NON_ALLERGEN_INGREDIENT_MAP.find((e) => e.key === ex);
    const rx = new RegExp(`\\b(?:${entry ? entry.pattern : escapeRegex(ex)})\\b`, "i");
    if (rx.test(nameLower) || ingredientsLower.some((ing) => rx.test(ing))) {
      conflicts.push(ex);
    }
  }

  if (conflicts.length > 0) {
    return { status: "conflict", conflicts: [...new Set(conflicts)] };
  }

  // Only confirm "clear" when an explicit non-empty ingredient list was actually inspected!
  if (hasIngredientArray) {
    return { status: "clear", conflicts: [] };
  }

  return { status: "unknown", conflicts: [] };
}

export function hasAnyAllergenPhrase(rawText: string): boolean {
  const lower = rawText.toLowerCase();
  return ALLERGEN_CLAUSE_REGEXES.some((rx) => {
    if (rx.source.includes("spic")) return false;
    return new RegExp(rx.source, rx.flags).test(lower);
  });
}

export type AllergenCheckResult =
  | { status: "clear"; conflicts: [] }
  | { status: "conflict"; conflicts: string[] }
  | { status: "unknown"; conflicts: [] };

/**
 * Checks a dish's allergen metadata against declared excluded allergens.
 * Never treats missing/non-array allergen metadata as confirmed allergen-safe.
 */
export function checkDishAllergens(
  dish: Pick<Dish, "allergens"> | { allergens?: unknown },
  excludedAllergens: string[]
): AllergenCheckResult {
  if (!excludedAllergens.length) {
    return { status: "clear", conflicts: [] };
  }
  if (!Array.isArray(dish.allergens)) {
    return { status: "unknown", conflicts: [] };
  }
  const dishAllergens = dish.allergens.map((a) => String(a).trim().toLowerCase());
  const excludedSet = new Set(excludedAllergens.map((a) => a.trim().toLowerCase()));
  const conflicts = [...new Set(dishAllergens.filter((a) => excludedSet.has(a)))];
  if (conflicts.length > 0) {
    return { status: "conflict", conflicts };
  }
  return { status: "clear", conflicts: [] };
}

function detectCuisineFromText(normalized: string): string | undefined {
  for (const c of CUISINES) {
    if (new RegExp(`\\b${escapeRegex(c.toLowerCase())}\\b`, "i").test(normalized)) return c;
  }
  if (/\bbiryanis?\b/.test(normalized)) return "Biryani";
  if (/\b(ice cream|sweet|gulab jamun|rasmalai|custard|brownie|halwa|cake)s?\b/.test(normalized)) {
    return "Desserts";
  }
  if (/\b(prawn|fish|crab)s?\b/.test(normalized)) return "Seafood";
  if (/\b(dosa|masala dosa|idli|vada|upma)s?\b/.test(normalized)) return "South Indian";
  if (/\b(noodle|fried rice|manchurian|hakka)s?\b/.test(normalized)) return "Chinese";
  if (/\b(chaat|pani puri|samosa|pav bhaji)s?\b/.test(normalized)) return "Street Food";
  if (/\b(salad|quinoa|millet)s?\b/.test(normalized)) return "Healthy";
  if (/\b(paneer|naan|dal|butter chicken|tikka)s?\b/.test(normalized)) return "North Indian";
  return undefined;
}

const BROAD_CROSS_CUISINE_TOKENS = new Set([
  "paneer",
  "chicken",
  "mutton",
  "egg",
  "aloo",
  "dal",
  "veg",
  "chilli",
  "fried",
  "masala",
  "tikka",
  "butter",
  "fish",
  "prawn",
  "crab",
]);

/**
 * Returns true when a single-item food query represents a broad ingredient/token
 * that spans multiple cuisines in the dataset (e.g. "paneer" appears in North Indian,
 * Biryani, Chinese, and Healthy), so discovery should NOT artificially lock to one cuisine.
 */
export function isBroadCrossCuisineFoodQuery(query: string): boolean {
  const tokens = normalizeFoodText(query)
    .split(/\s+/)
    .map((t) => singularizeToken(t.trim()))
    .filter(Boolean);
  return tokens.length === 1 && BROAD_CROSS_CUISINE_TOKENS.has(tokens[0]);
}

/**
 * Extracts individual food items from a stripped query clause using conjunction
 * boundaries ("and", "or", "&", ",", "mariyu", "leda") and actual dataset dish
 * vocabulary (`DATASET_DISH_WORDS`). Never invents dishes or merges unrelated items.
 */
export function extractFoodItemsFromStripped(stripped: string): string[] {
  const parts = stripped
    .split(/\s+(?:and|or|&|mariyu|leda)\s+|\s*,\s*(?:and|or)?\s*|\s*\/\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length < 2) {
    return [];
  }

  const seen = new Set<string>();
  const items: string[] = [];

  for (const part of parts) {
    const tokens = part
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
    if (tokens.length === 0) continue;

    // Require at least one token from the real dataset dish vocabulary (with singular check)
    // so non-food conjunction clauses like "biryani and spicy food" do not invent a 2nd item.
    const dishTokens = tokens.filter((t) => {
      const low = t.toLowerCase();
      return (
        DATASET_DISH_WORDS.has(low) ||
        DATASET_DISH_WORDS.has(singularizeToken(low))
      );
    });
    if (dishTokens.length === 0) continue;

    const cleanPhrase = dishTokens.join(" ");
    const key = dishTokens.map(singularizeToken).sort().join(" ");
    if (!seen.has(key)) {
      seen.add(key);
      items.push(cleanPhrase);
    }
  }

  return items.length >= 2 ? items : [];
}

export interface RecipientDetection {
  mentioned: boolean;
  recipient: "self" | "other";
  label?: string;
}

const OTHER_PERSON_PATTERN =
  "(?:friend|friends|dost|snehithudu|snehitudu|mithrudu|colleague|roommate|brother|sister|mother|father|mom|dad|husband|wife|partner|buddy|mate|cousin|guest|guests|family|someone\\s+else)";

/**
 * Detects whether the user is ordering/searching for another person (e.g. friend,
 * colleague, family) OR switching back to themselves (e.g. "I want to eat, not my friend",
 * "Actually it's for me", "Not for my friend, for myself", "I will eat it",
 * "friend kosam kaadu, naakosam", "nenu tintanu").
 *
 * Explicit self-correction / negated-other clauses are checked FIRST so phrases like
 * "not my friend" NEVER keep or trigger `recipient: "other"`.
 */
export function detectRecipient(rawMessage: string): RecipientDetection {
  const lower = String(rawMessage || "").toLowerCase();

  // 1. Explicit self-correction / negated-other patterns (checked FIRST!)
  const negatedOtherRx = new RegExp(
    `\\b(?:not\\s+(?:for\\s+)?(?:my|a|an|our|the)?\\s*${OTHER_PERSON_PATTERN}|(?:my|a|our)?\\s*${OTHER_PERSON_PATTERN}\\s+(?:ki\\s+|kosam\\s+)?(?:kaadu|kadu|nahi)|forget\\s+(?:my|the)\\s+${OTHER_PERSON_PATTERN})\\b`,
    "i"
  );
  const explicitSelfRx =
    /\b(?:for\s+(?:me|myself)(?:\s+instead)?|it(?:'s|\s+is)\s+for\s+(?:me|myself)|i\s+(?:will|'ll|am\s+going\s+to|want\s+to)\s+eat(?:\s+it)?|i\s+am\s+eating|switch\s+to\s+me|na(?:a)?\s*kosam|nene?\s+th?intanu|nenu\s+th?intanu|mere\s+liye|main\s+khaunga|main\s+khaungi)\b/i;

  if (negatedOtherRx.test(lower) || explicitSelfRx.test(lower)) {
    // Only treat as "other" if a DIFFERENT positive "for <other>" appears AND wasn't negated
    // (e.g. "not for my friend, for my sister").
    const strippedNegated = lower.replace(
      new RegExp(negatedOtherRx.source, "gi"),
      " "
    );
    const otherAfterStrip = strippedNegated.match(
      new RegExp(
        `\\b(?:for\\s+(?:my|a|an|our|the)?\\s*(${OTHER_PERSON_PATTERN})|(?:na|naa|ma|maa|mera|mere|meri)?\\s*(${OTHER_PERSON_PATTERN})\\s+(?:kosam|ke\\s+liye))\\b`,
        "i"
      )
    );
    if (otherAfterStrip && !explicitSelfRx.test(lower)) {
      const rawLabel = (otherAfterStrip[1] || otherAfterStrip[2] || "friend").toLowerCase();
      const label =
        rawLabel === "dost" ||
        rawLabel === "snehithudu" ||
        rawLabel === "snehitudu" ||
        rawLabel === "mithrudu"
          ? "friend"
          : rawLabel;
      return { mentioned: true, recipient: "other", label };
    }
    return { mentioned: true, recipient: "self" };
  }

  // 2. Positive "other" recipient patterns (English / Telugu-English / Hinglish)
  const match = lower.match(
    new RegExp(
      `\\b(?:for\\s+(?:my|a|an|our|the)?\\s*(${OTHER_PERSON_PATTERN})|(?:na|naa|ma|maa|mera|mere|meri)?\\s*(${OTHER_PERSON_PATTERN})\\s+(?:kosam|ke\\s+liye))\\b`,
      "i"
    )
  );
  if (match) {
    const rawLabel = (match[1] || match[2] || "friend").toLowerCase();
    const label =
      rawLabel === "dost" ||
      rawLabel === "snehithudu" ||
      rawLabel === "snehitudu" ||
      rawLabel === "mithrudu"
        ? "friend"
        : rawLabel;
    return { mentioned: true, recipient: "other", label };
  }

  return { mentioned: false, recipient: "self" };
}

/**
 * True when a message is ONLY switching recipient back to `self` (no new dish/category requested),
 * so Genie can immediately confirm the switch and restore the user's saved profile in 0 MCP calls.
 */
export function isStandaloneSelfRecipientSwitch(rawMessage: string): boolean {
  const info = detectRecipient(rawMessage);
  if (!info.mentioned || info.recipient !== "self") return false;
  if (isAmbiguousDairyCategoryQuery(rawMessage)) return false;
  const cleaned = String(rawMessage || "")
    .toLowerCase()
    .replace(/[.,!?'"`~]+/g, " ")
    .replace(
      /\b(?:actually|no|nope|sorry|wait|hey|ok|okay|it'?s|its|it|is|i|will|ll|want|to|eat|eating|order|am|going|not|for|my|a|an|our|the|me|myself|instead|forget|switch|friend|friends|dost|snehithudu|snehitudu|mithrudu|colleague|roommate|brother|sister|family|ki|kosam|kaadu|kadu|na|naa|naakosam|nene|nenu|tintanu|thintanu|mere|liye|nahi|main|khaunga|khaungi|only|just|myself|please|pls)\b/gi,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length === 0;
}

/**
 * True when the user asks broadly for "dairy products" / "dairy items" / "milk products"
 * as a positive food-category request (NEVER an allergen exclusion like "no dairy" or
 * "dairy free", and never a specific named dish like "Paneer Biryani").
 */
export function isAmbiguousDairyCategoryQuery(rawMessage: string): boolean {
  const trimmed = String(rawMessage || "").trim();
  if (!trimmed) return false;
  // Never treat allergen exclusions ("no dairy", "without dairy", "dairy intolerant", "dairy free") as positive requests
  if (detectExcludedAllergens(trimmed).includes("dairy")) return false;
  if (/\b(?:no|without|avoid|avoiding|skip|exclude|free|allergic|allergy|intolerant|intolerance)\s+(?:any\s+)?(?:dairy|milk|lactose)\b/i.test(trimmed)) {
    return false;
  }
  // Never steal specific dish requests
  if (/\b(?:biryani|dosa|idli|paneer|rasmalai|gulab\s+jamun|custard|brownie|butter\s+chicken|dal\s+makhani|pav\s+bhaji|paratha|thali|fried\s+rice)\b/i.test(trimmed)) {
    return false;
  }
  return /\b(?:dairy|milk|paala|pala)\s+(?:products?|items?|dishes?|foods?|options?|sweets?|desserts?)\b|\b(?:want|need|show|find|add|suggest|looking\s+for)\s+(?:some\s+)?(?:dairy|milk|paalu|palu|perugu)\b|\b(?:dairy|milk)\s+(?:kavali|chupinchu|chupinchandi|items?|products?)\b/i.test(
    trimmed
  );
}

export function parseFoodIntent(message: string, fallbackCity: string): ParsedFoodIntent {
  const clearFlags = detectClearFlags(message);
  const explicitCity = detectExplicitCity(message);
  const targetCity = explicitCity || fallbackCity;
  const maxDistanceKm = detectMaxDistanceKm(message);
  const maxEtaMinutes = detectMaxEtaMinutes(message);
  const spice = detectSpiceLevel(message);
  const minRating = detectMinRating(message);
  const maxPrice = detectMaxPrice(message);
  const rawExcludedAllergens = detectExcludedAllergens(message);
  const includedAllergenMatch = detectIncludedAllergens(message);
  const ingredientQuery = detectUnverifiedIngredientQuery(message);
  const excludedIngredients = detectExcludedIngredients(message);
  const normalizedFull = normalizeFoodText(message);
  const variant = detectVariant(normalizedFull);

  const wantsVegan = /\b(?:vegan|plant[\s-]?based)\b/i.test(message);
  const wantsNonVeg = /\bnon[\s-]?veg\b/.test(normalizedFull);
  const wantsEggetarian = /\beggetarian\b/.test(normalizedFull);
  const wantsJain = /\bjain\b/.test(normalizedFull);
  const wantsVeg =
    (/\b(veg|vegetarian)\b/.test(normalizedFull) && !wantsNonVeg) || wantsVegan;

  // When vegan is requested, always exclude dairy & egg allergens conservatively,
  // while keeping vegan suitability explicitly marked unverified (dataset has no vegan flag).
  const excludedAllergens = wantsVegan
    ? [...new Set([...rawExcludedAllergens, "dairy", "egg"])]
    : rawExcludedAllergens;

  // Strip ALL allergen & non-allergen ingredient clauses on punctuation-preserved lowercase text FIRST
  // so comma-separated lists strip cleanly before normalizeFoodText() converts commas to spaces.
  let preStripped = message
    .toLowerCase()
    .replace(/[₹.!?()[\]{}"“”]/g, " ")
    .replace(/\bnon[\s-]?veg\b/g, " ")
    .replace(/\bplant[\s-]?based\b/g, " ")
    // Strip recipient clauses ("for my friend", "na friend kosam", "mere dost ke liye", "for myself")
    .replace(
      /\b(?:for\s+(?:my|a|an|our|the)?\s*(?:friend|friends|colleague|roommate|brother|sister|mom|dad|mother|father|husband|wife|partner|buddy|mate|cousin|guest|guests|family|someone\s+else|myself|me))\b/gi,
      " "
    )
    .replace(
      /\b(?:na|naa|ma|maa|mera|mere|meri)?\s*(?:friend|friends|dost|family|snehithudu|snehitudu|mithrudu|colleague|brother|sister)\s*(?:kosam|ke\s+liye)\b/gi,
      " "
    )
    .replace(/\b(?:na|naa|mera|mere)\s+(?:kosam|liye)\b/gi, " ");
  for (const rx of ALLERGEN_CLAUSE_REGEXES) {
    preStripped = preStripped.replace(new RegExp(rx.source, rx.flags), " ");
  }
  for (const rx of INGREDIENT_EXCLUSION_REGEXES) {
    preStripped = preStripped.replace(new RegExp(rx.source, rx.flags), " ");
  }
  // Strip positive allergen-tag clauses (e.g. "peanut items", "with peanuts", "nuts items")
  // ONLY when detected as allergen-tag inclusion — never breaking named dishes like "Peanut Chikki".
  for (const clause of includedAllergenMatch.matchedClauses) {
    preStripped = preStripped.replace(new RegExp(escapeRegex(clause), "gi"), " ");
  }
  // Exclusion always wins if the same allergen somehow appeared in both lists.
  const includedAllergens = includedAllergenMatch.includedAllergens.filter(
    (a) => !excludedAllergens.includes(a)
  );
  let stripped = normalizeFoodText(preStripped);
  stripped = stripped
    .replace(
      /\b(?:clear|reset|remove|drop|wipe)\s+(?:all\s+)?(?:of\s+)?(?:the\s+|my\s+|active\s+|current\s+)?(?:all\s+)?(?:search\s+)?(?:filters?|allerg(?:y|ies|ens?)|budget|price|limit|size|variant|rating(?:\s+filter)?|spice(?:\s+level)?|diet(?:\s+preference|\s+filter)?)\b/gi,
      " "
    )
    .replace(/\b(?:start\s+(?:a\s+)?fresh\s+search|fresh\s+search|reset\s+search|clear\s+search)\b/gi, " ")
    .replace(
      /\b(?:any|no)\s+(?:budget|price|limit|size|variant|rating(?:\s+filter)?|spice(?:\s+level)?|diet(?:\s+preference|\s+filter)?)\b/gi,
      " "
    )
    .replace(/\b(?:spicy|spice)?\s*level\s*(?:of|:|=)?\s*\d\s*\/\s*\d\b/g, " ")
    .replace(/\b(?:spicy|spice)\s*level\s*(?:of|:|=)?\s*\d\b/g, " ")
    .replace(/\b\d\s*\/\s*5\b/g, " ")
    .replace(
      /\b(?:min(?:imum)?\s+)?(?:rating|rated)\s*(?:of|at least|above|over)?\s*\d+(?:\.\d+)?\b/g,
      " "
    )
    .replace(/\b\d+(?:\.\d+)?\s*(?:stars?|star rating)\b/g, " ")
    .replace(/\b(?:above|over|at least)\s*\d\.\d\b/g, " ")
    .replace(VARIANT_GLOBAL_RX, " ")
    .replace(
      /\b(?:deliver(?:y|ed)?\s*)?(?:within|under|below|less than|nearer than|max|maximum|up to|arrives?\s*(?:in|within|under)|in)\s*\d+(?:\.\d+)?\s*(?:km|kms|kilometers?|kilometres?|min|mins|minutes?)\b/g,
      " "
    )
    .replace(/\b\d+(?:\.\d+)?\s*(?:km|kms|kilometers?|kilometres?|min|mins|minutes?)\b/g, " ")
    .replace(/\b(under|below|less than|max|maximum|within|up to|budget)\s*\d+\b/g, " ")
    .replace(/\b\d+\s*(?:rs|inr|rupees?)\b/g, " ")
    .replace(/\bnear\s+me\b/g, " ")
    .replace(/\baround\s+me\b/g, " ")
    .replace(/\bwhat\s+can\s+i\s+(?:eat|order)\b/g, " ")
    .replace(/\b\d+\b/g, " ");

  for (const alias of CITY_ALIAS_KEYS) {
    stripped = stripped.replace(new RegExp(`\\b${escapeRegex(alias)}\\b`, "g"), " ");
  }
  for (const c of CITIES) {
    stripped = stripped.replace(new RegExp(`\\b${escapeRegex(c.toLowerCase())}\\b`, "g"), " ");
  }

  // Keep specific dish labels like "biryani" intact while removing broad cuisine labels.
  const broadCuisineOnly = CUISINES.filter((c) => c.toLowerCase() !== "biryani");
  let matchedCuisine: string | undefined;
  for (const c of CUISINES) {
    if (new RegExp(`\\b${escapeRegex(c.toLowerCase())}\\b`, "i").test(normalizedFull)) {
      matchedCuisine = c;
      break;
    }
  }
  for (const c of broadCuisineOnly) {
    stripped = stripped.replace(new RegExp(`\\b${escapeRegex(c.toLowerCase())}\\b`, "g"), " ");
  }

  const foodItems = extractFoodItemsFromStripped(stripped);
  const rawTokens = stripped
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));

  const foodTokens = [...new Set(rawTokens.map(singularizeToken))];
  const foodQuery = rawTokens.join(" ");
  const cuisine =
    foodItems.length >= 2
      ? undefined
      : matchedCuisine || detectCuisineFromText(normalizedFull);

  return {
    rawMessage: message.trim(),
    targetCity,
    explicitCity,
    cuisine,
    foodQuery,
    foodTokens,
    foodItems,
    variant,
    spiceLevel: spice.exact,
    minSpiceLevel: spice.min,
    maxSpiceLevel: spice.max,
    minRating,
    maxPrice,
    maxDistanceKm,
    maxEtaMinutes,
    wantsVeg,
    wantsVegan,
    wantsJain,
    wantsNonVeg,
    wantsEggetarian,
    wantsSpicy: spice.wantsSpicy,
    excludedAllergens,
    includedAllergens,
    ...(ingredientQuery ? { ingredientQuery } : {}),
    excludedIngredients,
    clearFlags,
  };
}

/**
 * Returns true if the parsed intent carries any dish/filter constraint beyond city/cuisine.
 */
export function intentHasDishFilters(intent: ParsedFoodIntent): boolean {
  return (
    intent.foodTokens.length > 0 ||
    Boolean(intent.variant) ||
    intent.spiceLevel !== undefined ||
    intent.minSpiceLevel !== undefined ||
    intent.maxSpiceLevel !== undefined ||
    intent.minRating !== undefined ||
    intent.wantsVeg ||
    intent.wantsVegan ||
    intent.wantsJain ||
    intent.wantsNonVeg ||
    intent.wantsEggetarian ||
    intent.wantsSpicy ||
    intent.maxPrice !== undefined ||
    intent.maxDistanceKm !== undefined ||
    intent.maxEtaMinutes !== undefined ||
    intent.excludedAllergens.length > 0 ||
    intent.includedAllergens.length > 0 ||
    Boolean(intent.ingredientQuery) ||
    intent.excludedIngredients.length > 0
  );
}

/**
 * Strict dish-name matcher.
 * Every meaningful query token must appear in the dish name as a whole singularized word.
 */
export function dishMatchesFoodQuery(dish: Dish, intent: ParsedFoodIntent): boolean {
  const dishNorm = normalizeFoodText(dish.name || "");
  const dishWords = new Set(dishNorm.split(/\s+/).map(singularizeToken));

  if (intent.variant && !dishWords.has(intent.variant.toLowerCase())) {
    return false;
  }

  if (intent.foodTokens.length === 0) {
    return true;
  }

  if (intent.foodQuery && dishNorm.includes(intent.foodQuery)) {
    return true;
  }

  return intent.foodTokens.every((token) => dishWords.has(token));
}

export function dedupeDishesById(list: Dish[]): Dish[] {
  const seen = new Set<string>();
  const out: Dish[] = [];
  for (const d of list) {
    const key = String(d.id || "").trim().toUpperCase();
    if (!key) {
      out.push(d);
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

export interface FilteredDishResult {
  dishes: Dish[];
  unknownAllergenCount: number;
  unknownIngredientCount: number;
  unverifiedVeganCount: number;
  blockedConflictCount: number;
  outOfRangeCount: number;
}

/**
 * Single source of truth for filtering, safety-checking, deduplicating, and ETA-enriching dishes.
 * Used identically across single-restaurant lookups, multi-city follow-ups, and city-wide discovery.
 */
export function filterAndEnrichDishes(params: {
  rawDishes: Dish[];
  intent: ParsedFoodIntent;
  restaurant: Restaurant;
  customerCoords: CustomerCoordinates | null;
}): FilteredDishResult {
  const { rawDishes, intent, restaurant, customerCoords } = params;
  const list: Dish[] = [];
  let unknownAllergenCount = 0;
  let unknownIngredientCount = 0;
  let unverifiedVeganCount = 0;
  let blockedConflictCount = 0;
  let outOfRangeCount = 0;

  const effectiveExcludedAllergens = intent.wantsVegan
    ? [...new Set([...intent.excludedAllergens, "dairy", "egg"])]
    : intent.excludedAllergens;

  for (const d of dedupeDishesById(rawDishes)) {
    if (!dishMatchesFoodQuery(d, intent)) continue;
    if (intent.wantsJain && (!d.jain_friendly || d.veg_type !== "veg")) continue;
    else if ((intent.wantsVeg || intent.wantsVegan) && d.veg_type !== "veg") continue;
    else if (intent.wantsEggetarian && d.veg_type === "nonveg") continue;
    else if (intent.wantsNonVeg && d.veg_type !== "nonveg" && !intent.wantsVeg && !intent.wantsJain) {
      continue;
    }

    if (intent.spiceLevel !== undefined) {
      if (typeof d.spice_level !== "number" || d.spice_level !== intent.spiceLevel) continue;
    } else if (intent.minSpiceLevel !== undefined) {
      if (typeof d.spice_level !== "number" || d.spice_level < intent.minSpiceLevel) continue;
    } else if (intent.maxSpiceLevel !== undefined) {
      if (typeof d.spice_level !== "number" || d.spice_level > intent.maxSpiceLevel) continue;
    } else if (intent.wantsSpicy) {
      if (typeof d.spice_level !== "number" || d.spice_level < 3) continue;
    }

    if (intent.minRating !== undefined && (d.rating ?? 0) < intent.minRating) continue;
    if (intent.maxPrice !== undefined && d.price > intent.maxPrice) continue;

    let allergenStatus: "clear" | "conflict" | "unknown" | undefined;
    if (effectiveExcludedAllergens.length > 0) {
      const check = checkDishAllergens(d, effectiveExcludedAllergens);
      if (check.status === "conflict") {
        blockedConflictCount += 1;
        continue;
      }
      allergenStatus = check.status;
      if (check.status === "unknown") {
        unknownAllergenCount += 1;
      }
    }

    // Positive allergen inclusion filter (`$in` on verified allergen array; missing metadata never matches!)
    if ((intent.includedAllergens || []).length > 0) {
      if (!Array.isArray(d.allergens)) {
        unknownAllergenCount += 1;
        continue;
      }
      const dishAllergens = d.allergens.map((a) => String(a).trim().toLowerCase());
      const hasMatch = intent.includedAllergens.some((req) => dishAllergens.includes(req));
      if (!hasMatch) continue;
    }

    let ingredientStatus: "clear" | "conflict" | "unknown" | undefined;
    if (intent.excludedIngredients.length > 0) {
      const ingCheck = checkDishIngredients(d, intent.excludedIngredients);
      if (ingCheck.status === "conflict") {
        blockedConflictCount += 1;
        continue;
      }
      ingredientStatus = ingCheck.status;
      if (ingCheck.status === "unknown") {
        unknownIngredientCount += 1;
      }
    }

    // Dataset has no explicit vegan flag; never label a dish as confirmed vegan.
    let veganStatus: "unverified" | "not_vegan" | undefined;
    if (intent.wantsVegan) {
      veganStatus = "unverified";
      unverifiedVeganCount += 1;
    }

    const eta = customerCoords
      ? computeDeliveryEstimate({
          restaurantLat: restaurant.lat,
          restaurantLng: restaurant.lng,
          customerCoords,
          prepMinutes: d.prep_minutes,
        })
      : null;

    const enriched: Dish = {
      ...d,
      restaurantName: restaurant.name,
      cuisine: restaurant.cuisine,
      ...(eta || {}),
      ...(allergenStatus ? { allergenStatus } : {}),
      ...(ingredientStatus ? { ingredientStatus } : {}),
      ...(veganStatus ? { veganStatus } : {}),
    };

    if (eta && eta.delivery_available === false) {
      outOfRangeCount += 1;
    }
    if (intent.maxDistanceKm !== undefined) {
      if (typeof enriched.distance_km !== "number" || enriched.distance_km > intent.maxDistanceKm) {
        continue;
      }
    }
    if (intent.maxEtaMinutes !== undefined) {
      if (
        enriched.delivery_available === false ||
        typeof enriched.estimated_eta_minutes !== "number" ||
        enriched.estimated_eta_minutes > intent.maxEtaMinutes
      ) {
        continue;
      }
    }
    list.push(enriched);
  }

  return {
    dishes: list.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0)),
    unknownAllergenCount,
    unknownIngredientCount,
    unverifiedVeganCount,
    blockedConflictCount,
    outOfRangeCount,
  };
}

export function formatAppliedFilters(intent: ParsedFoodIntent): string[] {
  const labels: string[] = [];
  if (intent.foodQuery) labels.push(`"${intent.foodQuery}"`);
  else if (intent.cuisine) labels.push(intent.cuisine);
  if (intent.variant) labels.push(`${intent.variant} variant`);
  if (intent.spiceLevel !== undefined) labels.push(`spice level ${intent.spiceLevel}/5`);
  else if (intent.minSpiceLevel !== undefined) labels.push(`very spicy (≥ ${intent.minSpiceLevel}/5)`);
  else if (intent.maxSpiceLevel !== undefined) labels.push(`mild spice (≤ ${intent.maxSpiceLevel}/5)`);
  else if (intent.wantsSpicy) labels.push("spicy (≥ 3/5)");
  if (intent.minRating !== undefined) labels.push(`rating ≥ ${intent.minRating}`);
  if (intent.wantsJain) labels.push("Jain-friendly");
  else if (intent.wantsVegan) labels.push("vegan-filtered (unverified; no listed dairy/egg)");
  else if (intent.wantsVeg && !/\bveg\b/i.test(intent.foodQuery)) labels.push("vegetarian");
  else if (intent.wantsNonVeg && !/\bnon[\s-]?veg\b/i.test(intent.foodQuery)) labels.push("non-veg");
  else if (intent.wantsEggetarian) labels.push("eggetarian");
  if (intent.maxPrice !== undefined) labels.push(`under ₹${intent.maxPrice}`);
  if (intent.maxDistanceKm !== undefined) labels.push(`within ${intent.maxDistanceKm} km`);
  if (intent.maxEtaMinutes !== undefined) labels.push(`under ${intent.maxEtaMinutes} min ETA`);
  if (intent.includedAllergens.length) {
    labels.push(`contains ${intent.includedAllergens.join(", ")} (allergen tag)`);
  }
  if (intent.excludedAllergens.length) {
    labels.push(`no ${intent.excludedAllergens.join(", ")}`);
  }
  if (intent.excludedIngredients.length) {
    labels.push(`excluding ${intent.excludedIngredients.join(", ")} (ingredient info unverified)`);
  }
  return labels;
}

const RESTAURANT_WRAPPER_RX =
  /\b(tell me about|show me the|show me|show|find me|find|search for|search|get me|get|open|about|details of|details for|info about|info on|information about|menu for|menu of|the menu of|the menu for|from|at|is|are|their|its|what|whats|what's|does|do|have|has|serve|opening hours|hours|open now|closed|available|availability|rating|delivery time|price range|price|location|city|where|in|please|pls|the|restaurant)\b/gi;

export function cleanRestaurantQuery(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[₹.,!?()[\]{}"'“”]/g, " ")
    .replace(RESTAURANT_WRAPPER_RX, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isMenuFollowUpQuery(raw: string): boolean {
  return /\b(menu|dishes|items|serve|serving|sell|selling|food options|what.*eat|what.*order|show.*dish|veg|vegetarian|non[\s-]?veg|jain|spicy|mild|under\s*(?:₹|rs\.?\s*)?\d+|below\s*(?:₹|rs\.?\s*)?\d+)\b/i.test(
    raw
  );
}

export function isRestaurantInfoFollowUp(raw: string): boolean {
  return /\b(open|closed|hours|timing|timings|rating|rated|stars|delivery time|delivery|eta|how long|where|location|city|address|price|cost|expensive|cheap|cuisine|details|info|available|availability)\b/i.test(
    raw
  );
}

interface ScoredRestaurant {
  restaurant: Restaurant;
  score: number;
}

function scoreRestaurantsByName(
  restaurants: Restaurant[],
  rawMessage: string,
  preferredCity?: string,
  preferredRestaurantIds?: string[]
): ScoredRestaurant[] {
  const cleaned = cleanRestaurantQuery(rawMessage);
  if (!cleaned || cleaned.length < 3) return [];

  const queryNorm = rawMessage
    .toLowerCase()
    .replace(/[₹.,!?()[\]{}"'“”/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const cleanedTokens = cleaned.split(/\s+/).filter(Boolean);
  const hasDigit = cleanedTokens.some((t) => /^\d+$/.test(t));
  const preferredIdSet = new Set((preferredRestaurantIds || []).map((id) => id.toUpperCase()));

  const scored: ScoredRestaurant[] = [];

  for (const r of restaurants) {
    const nameNorm = (r.name || "")
      .toLowerCase()
      .replace(/[₹.,!?()[\]{}"'“”]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!nameNorm) continue;

    const nameWords = nameNorm.split(/\s+/).filter(Boolean);
    const nameWordSet = new Set(nameWords);
    const baseNameWords = nameWords.filter((w) => !/^\d+$/.test(w));
    const baseName = baseNameWords.join(" ");
    let score = 0;

    if (nameNorm === cleaned || nameNorm === queryNorm) {
      score = 100;
    } else if (nameNorm.length >= 4 && queryNorm.includes(nameNorm)) {
      score = 92;
    } else if (cleanedTokens.length >= 2 && nameNorm.includes(cleaned)) {
      score = 85;
    } else if (
      baseNameWords.length >= 2 &&
      baseName.length >= 6 &&
      new RegExp(`\\b${escapeRegex(baseName)}\\b`, "i").test(queryNorm)
    ) {
      const hasFromPrefix = new RegExp(
        `\\b(from|at|only|show)\\s+(?:the\\s+)?${escapeRegex(baseName)}\\b`,
        "i"
      ).test(queryNorm);
      score = hasFromPrefix ? 88 : 76;
    } else if (
      (cleanedTokens.length >= 2 || hasDigit) &&
      cleanedTokens.every((t) => nameWordSet.has(t))
    ) {
      score = hasDigit ? 78 : 68;
    }

    if (score > 0) {
      if (preferredIdSet.has(r.id.toUpperCase())) {
        score += 12;
      }
      if (preferredCity && r.city.toLowerCase() === preferredCity.toLowerCase()) {
        score += 8;
      }
      scored.push({ restaurant: r, score });
    }
  }

  scored.sort(
    (a, b) => b.score - a.score || (b.restaurant.rating ?? 0) - (a.restaurant.rating ?? 0)
  );
  return scored;
}

/**
 * Match restaurants by exact name, partial name (case-insensitive), and names
 * containing numbers (e.g. "Masala Junction 18", "masala junction",
 * "Sweet House 6", "Biryani Cafe 72").
 */
export function matchRestaurantsByName(
  restaurants: Restaurant[],
  rawMessage: string,
  preferredCity?: string,
  preferredRestaurantIds?: string[]
): Restaurant[] {
  return scoreRestaurantsByName(
    restaurants,
    rawMessage,
    preferredCity,
    preferredRestaurantIds
  ).map((entry) => entry.restaurant);
}

/**
 * Decides whether the top restaurant match is unambiguous enough to open directly,
 * or whether Genie should list the candidates and ask the user to choose.
 */
export function shouldAutoSelectRestaurant(
  restaurants: Restaurant[],
  rawMessage: string,
  preferredCity?: string,
  preferredRestaurantIds?: string[]
): boolean {
  const scored = scoreRestaurantsByName(
    restaurants,
    rawMessage,
    preferredCity,
    preferredRestaurantIds
  );
  if (scored.length === 0) return false;
  if (scored.length === 1) return true;

  const [top, second] = scored;
  // Exact full name (with number) or explicit clear margin (e.g., preferred active restaurant or city).
  if (top.score >= 92 && top.score - second.score >= 8) return true;
  if (top.score >= second.score + 8) return true;
  // Explicit "from/at/only/order" with a single matching dish request picks top-ranked (city/recent biased).
  if (/\b(from|at|only|order)\b/i.test(rawMessage) && top.score >= 84) return true;
  return false;
}
