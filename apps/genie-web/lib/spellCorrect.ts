import { CITIES, CUISINES } from "./media";

export interface SpellCorrection {
  from: string;
  to: string;
  kind: "city" | "cuisine" | "dish" | "repeat";
}

export interface SpellAmbiguity {
  from: string;
  options: string[];
  kind: "city" | "cuisine" | "dish";
}

export interface NormalizedQueryResult {
  original: string;
  normalized: string;
  corrections: SpellCorrection[];
  ambiguities: SpellAmbiguity[];
  notice: string | null;
}

// Single source of truth for canonical city names + common spelling/phonetic aliases.
export const CITY_ALIAS_MAP: Record<string, string> = {
  bengaluru: "Bengaluru",
  benguluru: "Bengaluru",
  bangalore: "Bengaluru",
  banglore: "Bengaluru",
  bengalore: "Bengaluru",
  bangaluru: "Bengaluru",
  bengalru: "Bengaluru",
  bangalor: "Bengaluru",
  mumbai: "Mumbai",
  mumbaai: "Mumbai",
  mubai: "Mumbai",
  bombay: "Mumbai",
  delhi: "Delhi",
  dehli: "Delhi",
  dilli: "Delhi",
  hyderabad: "Hyderabad",
  hydrabad: "Hyderabad",
  hyderbad: "Hyderabad",
  hyderabed: "Hyderabad",
  hyderabd: "Hyderabad",
  pune: "Pune",
  puna: "Pune",
  poona: "Pune",
  chennai: "Chennai",
  chenai: "Chennai",
  chenia: "Chennai",
  cheniaa: "Chennai",
  channai: "Chennai",
  madras: "Chennai",
};

// Common phonetic/typo aliases that map strictly to real dataset dish vocabulary.
const DISH_ALIAS_MAP: Record<string, string> = {
  biriyani: "biryani",
  briyani: "biryani",
  birani: "biryani",
  beryani: "biryani",
  biryaani: "biryani",
  panir: "paneer",
  paner: "paneer",
  panner: "paneer",
  chiken: "chicken",
  chikn: "chicken",
  chkn: "chicken",
  chikin: "chicken",
  tika: "tikka",
  tikaa: "tikka",
  masla: "masala",
  dhosa: "dosa",
  dossa: "dosa",
  manchurin: "manchurian",
  manchuryan: "manchurian",
  schezuan: "schezwan",
  shezwan: "schezwan",
  gulabjamun: "gulab jamun",
  panipuri: "pani puri",
  friedrice: "fried rice",
  quino: "quinoa",
  quinoasalad: "quinoa salad",
  vegfriedrice: "veg fried rice",
};

// Real unique dish tokens extracted from data/dishes.json (source of truth; zero invented dishes).
export const DATASET_DISH_WORDS = new Set<string>([
  "aloo", "bhaji", "bhature", "bhel", "biryani", "bowl", "brownie", "butter",
  "chaat", "chettinad", "chicken", "chikki", "chilli", "chocolate", "chole",
  "coastal", "combo", "crab", "curry", "custard", "dabeli", "dal", "dosa",
  "dum", "egg", "fish", "fried", "fruit", "fry", "grilled", "gulab", "hakka",
  "hyderabadi", "idli", "jamun", "jeera", "josh", "kadai", "kathi", "khichdi",
  "kung", "large", "lemon", "makhani", "manchurian", "masala", "medu", "millet",
  "mutton", "mysore", "noodles", "paneer", "pani", "pao", "paratha", "pav",
  "peanut", "prawn", "puri", "quinoa", "rasmalai", "rava", "regular", "rice",
  "rogan", "roll", "salad", "sambar", "schezwan", "special", "sprouts", "thali",
  "tikka", "upma", "vada", "veg",
]);

// Words that must NEVER be fuzzy-rewritten (diet, allergens, constraints, actions, stop words, restaurant nouns).
const PROTECTED_WORDS = new Set<string>([
  // Stop / conversational / action words
  "i", "im", "am", "want", "need", "give", "get", "find", "show", "order",
  "search", "look", "looking", "bring", "send", "add", "remove", "delete",
  "drop", "replace", "swap", "cart", "increase", "decrease", "update", "qty",
  "quantity", "cheaper", "cheapest", "alternative", "alternatives", "first",
  "second", "third", "fourth", "last", "one", "two", "three", "four", "five",
  "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "dozen", "fifteen",
  "twenty", "make", "set", "change", "switch", "keep", "same", "other", "another",
  "preview", "browse", "view", "display", "list", "see", "open", "check", "please",
  "pls", "me", "my", "our", "your", "some", "something", "anything", "any", "the",
  "for", "with", "from", "near", "nearby", "around", "here", "there", "now", "today",
  "tonight", "right", "dish", "dishes", "food", "foods", "item", "items", "meal",
  "meals", "lunch", "dinner", "breakfast", "snack", "snacks", "option", "options",
  "menu", "restaurant", "restaurants", "place", "places", "available", "eat", "can",
  "what", "whats", "good", "best", "tasty", "nice", "hot", "fresh", "craving",
  "like", "have", "you", "would", "office", "team", "party", "friend", "friends",
  "colleague", "roommate", "brother", "sister", "mother", "father", "mom", "dad",
  "husband", "wife", "partner", "buddy", "mate", "cousin", "uncle", "aunt",
  "guest", "guests", "someone", "person", "dost", "kosam", "mithrudu",
  "snehithudu", "snehitudu", "liye", "family", "product", "products", "myself",
  // Hinglish control / filler words (never fuzzy-rewrite e.g. "khali" -> "thali")
  "khali", "saaf", "saare", "sara", "hata", "hatao", "daalo", "dalo", "karo",
  "karna", "karni", "kar", "do", "teen", "ek", "mera", "mere", "meri", "mein",
  "me", "se", "ke", "ka", "ki", "ko", "bina", "aur", "ya", "hai", "nahi", "nahin",
  "nai", "haan", "han", "kahan", "kidhar", "kya", "kuch", "accha", "acchi", "acche",
  "achha", "badhiya", "jagah", "shahar", "sasta", "saste", "doosra", "dusra",
  "pehla", "teesra", "wahi", "woh", "wala", "wali", "wale", "neeche", "upar",
  "zyada", "jyada", "tak", "shakahari", "bhook", "lagi", "yaar", "bhai", "badal",
  "badlo", "dikhao", "batao", "bhejo", "sujhao", "thoda", "thodi", "teekha",
  "kam", "bahut", "sirf", "khud", "pichla", "pichle", "rating", "track", "book",
  "flight", "ticket", "weather", "joke", "python", "code", "cricket", "score",
  "movie", "goa", "sort",
  "tintanu", "thintanu", "nene", "kaadu", "kadu", "naakosam", "instead", "actually",
  "everyone", "group", "staff", "meeting", "crew", "confirm", "cancel", "track",
  "status", "where", "latest", "active", "delivery", "address", "arrives", "arrive",
  "minutes", "minute", "mins", "min", "hours", "hour", "kilometers", "kilometres",
  "under", "below", "within", "above", "over", "least", "max", "maximum", "budget",
  "price", "cost", "rupees", "rupee", "inr", "rating", "rated", "stars", "star",
  "level", "spicy", "spice", "mild", "light", "very", "extra", "less", "more",
  "not", "too", "so", "overly", "low", "only", "also", "then", "than", "that",
  "this", "they", "them", "their", "whatever", "recommend", "surprise", "hungry",
  "yes", "yeah", "yep", "yup", "ok", "okay", "sure", "fine", "alright", "cool",
  "nope", "nah", "skip", "clear", "reset", "filter", "filters", "diet", "dietary",
  "preference", "preferences", "regular", "large", "special", "combo", "coastal",
  "size", "variant", "different", "else", "please", "thank", "thanks", "hello",
  "hey", "hi", "does", "dont", "cant", "cannot", "free", "without", "avoid",
  "avoiding", "exclude", "excluding", "into", "about", "just", "will", "into",
  "because", "when", "which", "who", "how", "and", "but", "yet", "are", "was",
  "were", "been", "being", "been", "have", "has", "had", "does", "did",
  // Dietary & allergen / non-allergen ingredient words (NEVER silently rewritten!)
  "veg", "vegetarian", "vegan", "plant", "based", "nonveg", "non", "jain",
  "eggetarian", "allergic", "allergy", "allergies", "allergen", "allergens",
  "intolerant", "intolerance", "peanut", "peanuts", "groundnut", "groundnuts",
  "tree", "nut", "nuts", "dairy", "milk", "cheese", "lactose", "gluten", "wheat", "soy",
  "soya", "egg", "eggs", "shellfish", "prawn", "prawns", "shrimp", "shrimps",
  "crab", "crabs", "onion", "onions", "shallot", "shallots", "garlic",
  "mushroom", "mushrooms", "tomato", "tomatoes", "ginger", "coriander",
  "cilantro", "chili", "chilli", "chillies", "capsicum", "pepper", "peppers",
  "potato", "potatoes",
  // Common restaurant-name nouns so restaurant lookups are never mangled
  "spice", "house", "junction", "cafe", "bistro", "kitchen", "point", "express",
  "sweet", "royal", "garden", "palace", "table", "corner", "hub", "plaza",
  "urban", "golden", "grand", "classic", "heritage", "coastal", "south", "north",
  "indian", "chinese", "street", "healthy", "dessert", "desserts", "seafood",
  "icecream", "cream", "sweet", "pizza", "burger", "pasta", "sushi", "taco",
  "wrap", "sandwich", "tea", "coffee", "juice", "lassi", "shake",
  // Informal English & Telugu-English transliteration words (never fuzzy-mapped to dishes)
  "wanna", "gonna", "gimme", "lemme", "favorite", "fave", "asap", "changed",
  "mind", "naaku", "naku", "nenu", "maaku", "maku", "memu", "kavali", "kaavali",
  "kavaali", "kavalandi", "chupinchu", "chupinchandi", "choopinchu", "pettu",
  "pettandi", "theesey", "theeseyandi", "tesey", "teesi", "cheyi", "chey",
  "cheyyandi", "vetuku", "vethuku", "ekkada", "ekada", "dorukuthundhi",
  "dorukutundi", "dorukutundha", "dorukuthunda", "untundha", "untunda",
  "unnaya", "unnai", "vunda", "undha", "unda", "nundi", "nunchi", "daggara",
  "dagara", "vaddu", "voddu", "oddu", "lekunda", "lekapothe", "koodadu",
  "kudadhu", "manchi", "thakkuva", "ekkuva", "kaaram", "karam", "teepi",
  "theepi", "tiffin", "tiffen", "bhojanam", "kottadi", "inkokati", "veredhi",
  "veredi", "adhe", "ade", "adi", "idi", "idhi", "rendu", "moodu", "nalugu",
  "aidu", "okati", "palli", "pallilu", "places", "place", "spots", "spot",
  "near", "craving", "crave", "grab", "deliver", "delivered", "order",
  "delete", "all", "empty", "present", "everything", "item", "items", "unna", "anni", "cheyyi", "chey",
  // Additional Telugu-English food-request markers & English craving verbs
  "tinali", "thinali", "tinalani", "thinalani", "tinadaniki", "thinadaniki",
  "tinadam", "thinadam", "tindam", "tinandi", "tinalanundi", "anipistundhi",
  "anipisthundhi", "anipisthundi", "anipistundi", "anipistondi", "anipinchindhi",
  "undhi", "undi", "cheyyali", "cheyali", "cheyandi", "mariyu", "leda", "feel", "eating",
  // Geolocation & map keywords (never fuzzy-rewritten to dishes)
  "latitude", "longitude", "coordinates", "coordinate", "exact", "location",
  "far", "distance", "map", "entha", "dooram", "located",
  // Temporary preference override markers (English & Telugu-English)
  "vunna", "parledu", "parledhu", "parvale", "parvaledu", "le", "acceptable",
  "mind", "include", "override", "restore", "medical", "allowed",
  // Hindi / Hinglish & Telugu-English conversational fillers + fav/healthy/history markers
  "thoda", "thodi", "bhejo", "dikhao", "batao", "chahiye", "chahie", "mujhe",
  "kuch", "kam", "teekha", "mirch", "mera", "mere", "meri", "aaj", "kal", "maine",
  "mene", "kya", "kiya", "kara", "karo", "kar", "daalo", "dalo", "hatao", "bilkul",
  "haan", "han", "nahi", "mat", "mein", "hai", "aur", "bhi", "koncham", "ivala",
  "ivvala", "eeroju", "eroju", "ninna", "chesanu", "chesa", "emi", "emiti", "sare",
  "saree", "avunu", "kadhu", "inka", "cheppu", "cheppandi", "suggest", "fav",
  "favourite", "pasandida", "usual", "frequent", "frequently", "ordered", "history",
  "yesterday", "week", "month", "arogyamaina", "arogyakaramaina", "arogya",
  "sehatmand", "halka", "khana", "sasta", "pichla", "pichle", "ekkuva", "sarlu",
]);

function singularizeSimple(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith("ies") && token.length > 4) return `${token.slice(0, -3)}y`;
  if (/(ches|shes|sses|xes|zes)$/.test(token)) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

/**
 * Collapses runs of 3+ identical consecutive letters (`tikkaaa` -> `tikka`, `pizzza` -> `pizza`).
 */
export function collapseRepeatedLetters(word: string): {
  maxTwo: string;
  maxOne: string;
  hadTriple: boolean;
} {
  const hadTriple = /(.)\1{2,}/i.test(word);
  return {
    maxTwo: word.replace(/(.)\1{2,}/gi, "$1$1"),
    maxOne: word.replace(/(.)\1{2,}/gi, "$1"),
    hadTriple,
  };
}

/**
 * Standard Damerau-Levenshtein distance (insert, delete, substitute, adjacent swap).
 */
export function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[m][n];
}

export function resolveCityAliasValue(raw: string): string | undefined {
  const clean = raw.trim().toLowerCase();
  if (!clean) return undefined;
  return CITY_ALIAS_MAP[clean];
}

interface CatalogVocab {
  cities?: string[];
  cuisines?: string[];
  dishWords?: Iterable<string>;
}

function findBestFuzzyMatch(
  token: string,
  candidates: string[]
): { match?: string; ties: string[]; distance: number } {
  const maxDist = token.length <= 5 ? 1 : 2;
  let bestDist = maxDist + 1;
  let best: string[] = [];

  for (const cand of candidates) {
    const cLow = cand.toLowerCase();
    // Quick length pruning
    if (Math.abs(token.length - cLow.length) > maxDist) continue;
    const dist = damerauLevenshtein(token, cLow);
    if (dist === 0) return { match: cand, ties: [], distance: 0 };
    if (dist <= maxDist) {
      if (dist < bestDist) {
        bestDist = dist;
        best = [cand];
      } else if (dist === bestDist && !best.includes(cand)) {
        best.push(cand);
      }
    }
  }

  if (best.length === 1) return { match: best[0], ties: [], distance: bestDist };
  if (best.length > 1) return { ties: best.slice(0, 3), distance: bestDist };
  return { ties: [], distance: bestDist };
}

/**
 * Normalizes a user message for Genie search/intent parsing WITHOUT mutating
 * the original message displayed in chat history.
 *
 * Uses actual dataset cities, cuisines, and dish words; never invents dish names
 * and never alters dietary or allergen terms.
 */
export function normalizeUserQuery(
  rawMessage: string,
  vocab?: CatalogVocab
): NormalizedQueryResult {
  const original = rawMessage.trim();
  if (!original) {
    return { original, normalized: original, corrections: [], ambiguities: [], notice: null };
  }

  const cityList = vocab?.cities?.length ? vocab.cities : [...CITIES];
  const cityByLower = new Map(cityList.map((c) => [c.toLowerCase(), c]));
  const cuisineList = vocab?.cuisines?.length ? vocab.cuisines : [...CUISINES];
  const cuisineSingleWords = [
    ...new Set(
      cuisineList.flatMap((c) =>
        c.toLowerCase().split(/\s+/).filter((w) => w.length >= 4)
      )
    ),
  ];
  const dishWordSet = new Set<string>(
    vocab?.dishWords ? [...vocab.dishWords].map((w) => w.toLowerCase()) : [...DATASET_DISH_WORDS]
  );
  const dishWordList = [...dishWordSet];

  const corrections: SpellCorrection[] = [];
  const ambiguities: SpellAmbiguity[] = [];
  const recordedFrom = new Set<string>();

  const normalized = original.replace(/\b([a-zA-Z]{3,})\b/g, (rawTok) => {
    const low = rawTok.toLowerCase();

    // Never touch restaurant/dish IDs (R001, D0001) or protected diet/allergen/action words.
    if (/^[rd]\d{3,4}$/i.test(rawTok)) return rawTok;
    if (PROTECTED_WORDS.has(low)) return rawTok;

    // 1. Already an exact canonical city or dataset dish word (singular or plural).
    if (cityByLower.has(low)) return rawTok;
    if (dishWordSet.has(low) || dishWordSet.has(singularizeSimple(low))) return rawTok;

    // 2. Collapse repeated letters first (`tikkaaa` -> `tikka`, `pizzza` -> `pizza`).
    const { maxTwo, maxOne, hadTriple } = collapseRepeatedLetters(low);
    const repeatCandidates = hadTriple ? [maxTwo, maxOne] : [low];

    for (const cand of repeatCandidates) {
      if (CITY_ALIAS_MAP[cand]) {
        const canonical = CITY_ALIAS_MAP[cand];
        if (!recordedFrom.has(low)) {
          corrections.push({ from: rawTok, to: canonical, kind: "city" });
          recordedFrom.add(low);
        }
        return canonical;
      }
      if (DISH_ALIAS_MAP[cand]) {
        const canonical = DISH_ALIAS_MAP[cand];
        if (!recordedFrom.has(low)) {
          corrections.push({ from: rawTok, to: canonical, kind: "dish" });
          recordedFrom.add(low);
        }
        return canonical;
      }
      if (dishWordSet.has(cand) || dishWordSet.has(singularizeSimple(cand))) {
        if (cand !== low && !recordedFrom.has(low)) {
          corrections.push({ from: rawTok, to: cand, kind: "dish" });
          recordedFrom.add(low);
        }
        return cand;
      }
    }

    // Repeated letters on a valid word outside the dataset (e.g. "pizzza" -> "pizza"):
    // collapse safely WITHOUT inventing a fake substitute dish name!
    if (hadTriple) {
      const collapsed = maxTwo;
      if (!recordedFrom.has(low)) {
        corrections.push({ from: rawTok, to: collapsed, kind: "repeat" });
        recordedFrom.add(low);
      }
      return collapsed;
    }

    // 3. Skip fuzzy matching for very short tokens (< 4 chars) to avoid false positives.
    const probe = maxTwo;
    if (probe.length < 4) return rawTok;

    // 4a. Safe fuzzy match against canonical city names.
    const cityFuzzy = findBestFuzzyMatch(probe, cityList);
    if (cityFuzzy.match) {
      if (!recordedFrom.has(low)) {
        corrections.push({ from: rawTok, to: cityFuzzy.match, kind: "city" });
        recordedFrom.add(low);
      }
      return cityFuzzy.match;
    }
    if (cityFuzzy.ties.length > 1) {
      ambiguities.push({ from: rawTok, options: cityFuzzy.ties, kind: "city" });
      return rawTok;
    }

    // 4b. Safe fuzzy match against cuisine words.
    const cuisineFuzzy = findBestFuzzyMatch(probe, cuisineSingleWords);
    if (cuisineFuzzy.match) {
      if (!recordedFrom.has(low)) {
        corrections.push({ from: rawTok, to: cuisineFuzzy.match, kind: "cuisine" });
        recordedFrom.add(low);
      }
      return cuisineFuzzy.match;
    }

    // 4c. Safe fuzzy match against real dataset dish vocabulary (strictly unique best match only).
    const dishFuzzy = findBestFuzzyMatch(probe, dishWordList);
    if (dishFuzzy.match && dishFuzzy.distance === 1) {
      if (!recordedFrom.has(low)) {
        corrections.push({ from: rawTok, to: dishFuzzy.match, kind: "dish" });
        recordedFrom.add(low);
      }
      return dishFuzzy.match;
    }
    if (dishFuzzy.ties.length > 1) {
      ambiguities.push({ from: rawTok, options: dishFuzzy.ties, kind: "dish" });
      return rawTok;
    }

    return rawTok;
  });

  // Build concise user-facing clarification notice (only when useful).
  let notice: string | null = null;
  if (ambiguities.length === 0 && corrections.length > 0) {
    const cityCorr = corrections.find((c) => c.kind === "city");
    const otherCorrs = corrections.filter((c) => c.kind !== "city");
    const parts: string[] = [];
    if (cityCorr) {
      parts.push(
        `I understood '${cityCorr.from}' as **${cityCorr.to}**. Searching in **${cityCorr.to}**!`
      );
    }
    if (otherCorrs.length > 0) {
      parts.push(
        otherCorrs
          .map((c) => `I understood '${c.from}' as **${c.to}**.`)
          .join(" ")
      );
    }
    notice = parts.join(" ");
  }

  return {
    original,
    normalized,
    corrections,
    ambiguities,
    notice,
  };
}
