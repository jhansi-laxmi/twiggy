import { validateDishForContext } from "./cartActions";
import type { ConversationContext, Dish, Order, Restaurant } from "./types";

const FAVORITE_CART_PATTERNS: RegExp[] = [
  // English: "add my fav dish in the cart", "add my favourite dish in the cart", "add my favorite food to cart"
  /\b(?:add|put|order|get|grab|bring)\s+(?:my\s+|the\s+)?(?:fav(?:ou?rite)?|usual|(?:most\s+)?frequent(?:ly)?\s+ordered|most\s+frequent|most\s+ordered)(?:\s+(?:food|dish|item|meal|order))?(?:\s+(?:in(?:to)?|to)\s+(?:the\s+|my\s+)?cart)?\b/i,
  /\b(?:add|put|order|get|grab|bring)\s+(?:the\s+|my\s+)?(?:food|dish|item|meal|one)\s+(?:that\s+)?i\s+order(?:ed)?\s+(?:the\s+)?most(?:\s+often|\s+frequently)?(?:\s+(?:in(?:to)?|to)\s+(?:the\s+|my\s+)?cart)?\b/i,
  /\bmy\s+(?:fav(?:ou?rite)?|usual|(?:most\s+)?frequent(?:ly)?\s+ordered|most\s+ordered)(?:\s+(?:food|dish|item|meal|order))?\s+(?:in(?:to)?|to)\s+(?:the\s+|my\s+)?cart\b/i,
  // Telugu-English: "na fav dish cart lo vey", "na favourite food cart lo add cheyyi", "nenu ekkuva sarlu order chesina item add cheyyi"
  /\b(?:naa|na)\s+(?:fav(?:ou?rite)?|usual)(?:\s+(?:food|dish|item|meal|order))?\s+(?:cart\s+lo\s+(?:vey+i|vey|pettu|add\s*(?:chey+i|cheyandi|chey)?)|order\s*(?:chey+i|cheyandi)|pettu|pettandi)\b/i,
  /\b(?:nenu\s+)?ekkuva\s+(?:sarlu|ga)\s+order\s+chesina\s+(?:item|food|dish|meal)(?:\s+(?:ni\s+)?(?:cart\s+lo\s+)?(?:add|pettu|vey+i|vey|order)(?:\s+chey+i|\s+cheyandi)?)?\b/i,
  // Hinglish / Hindi: "mera favourite food add karo", "mera fav dish cart mein daalo"
  /\b(?:mera|mere|meri)\s+(?:fav(?:ou?rite)?|pasandida|usual)(?:\s+(?:food|dish|item|meal|khana))?(?:\s+cart\s+(?:mein|me|m))?\s+(?:add|daalo|daal\s*do|dalo|order)\s*(?:karo|kar\s*do|do|please)?\b/i,
  /(?:मेरा|मेरी)\s*(?:फेवरेट|पसंदीदा)\s*(?:फूड|खाना|डिश|आइटम).*(?:ऐड|डालो|ऑर्डर)/u,
  // Telugu script: "నా ఫేవరెట్ ఫుడ్ యాడ్ చేయి"
  /(?:నా|నాకు)\s*(?:ఫేవరెట్|ఇష్టమైన)\s*(?:ఫుడ్|డిష్|ఐటమ్).*(?:యాడ్|పెట్టు|వేయి|ఆర్డర్)/u,
];

const PLACEHOLDER_WORDS_RX =
  /^(?:fav|fave|favourite|favorite|pasandida|usual|frequent|frequently|frequently\s+ordered|most\s+ordered|most\s+frequent|ordered)(?:\s+(?:food|dish|item|meal|order|khana))?$/i;

export type FavoriteDeclarationResult =
  | { matched: false }
  | { matched: true; action: "clear" }
  | { matched: true; action: "set"; dishName: string };

/**
 * Recognizes explicit declarations to save or clear a user's favourite food:
 * - "My favourite food is Paneer Biryani."
 * - "Paneer Biryani is my favourite."
 * - "Na favourite food Paneer Biryani."
 * - "Mera favourite food Paneer Biryani hai."
 * - "Clear my favourite food."
 */
export function parseFavoriteDeclaration(rawMessage: string): FavoriteDeclarationResult {
  const trimmed = String(rawMessage || "")
    .trim()
    .replace(/[.!?]+$/g, "")
    .trim();
  if (!trimmed) return { matched: false };

  if (isFavoriteCartIntent(trimmed)) return { matched: false };

  if (
    /\b(?:clear|remove|delete|reset|forget)\s+(?:my\s+)?fav(?:ou?rite)?(?:\s+(?:food|dish|item|meal))?\b/i.test(
      trimmed
    )
  ) {
    return { matched: true, action: "clear" };
  }

  const cleanDish = (s: string) =>
    s
      .replace(/\s+(?:hai|undhi|undi|please|pls)$/i, "")
      .replace(/^["'`]+|["'`]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();

  const m1 = trimmed.match(
    /^(?:please\s+)?(?:set|save|make|remember)\s+(?:my\s+)?fav(?:ou?rite)?(?:\s+(?:food|dish|item|meal))?\s+(?:to|as|is)\s+(.{2,80})$/i
  );
  if (m1) return { matched: true, action: "set", dishName: cleanDish(m1[1]) };

  const m2 = trimmed.match(
    /^(?:my|na|naa|mera|meri)\s+fav(?:ou?rite)?(?:\s+(?:food|dish|item|meal))?\s+(?:is|:|=)?\s*(.{2,80})$/i
  );
  if (m2) {
    const candidate = cleanDish(m2[1]);
    if (candidate && !/\b(?:in|into|to)\s+(?:the\s+|my\s+)?cart\b/i.test(candidate)) {
      return { matched: true, action: "set", dishName: candidate };
    }
  }

  const m3 = trimmed.match(
    /^(.{2,80}?)\s+(?:is|are)\s+(?:my|na|naa|mera|meri)\s+fav(?:ou?rite)?(?:\s+(?:food|dish|item|meal))?$/i
  );
  if (m3) return { matched: true, action: "set", dishName: cleanDish(m3[1]) };

  return { matched: false };
}

/**
 * Recognizes affirmative replies for a pending favourite action across
 * English, Hinglish, Hindi, Telugu-English, and Telugu script.
 * Must ONLY be honored when a valid pendingAction exists (never standalone).
 */
export function isFavoriteConfirmationReply(rawMessage: string): boolean {
  const clean = String(rawMessage || "")
    .toLowerCase()
    .replace(/[.,!?'"`~…]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return false;
  return /^(?:yes|yeah|yep|yup|ya|sure|ok|okay|definitely|absolutely|go ahead|confirm|proceed|do it|add it|add that|save it|please do|yes please|yeah add it|yes add it|sure add it|ok add it|okay add it|bilkul|haan|han|haa|ji|bilkul add kar do|haan add karo|haa add kar do|add kar do|add karo|sare|saree|sare add cheyyi|sare add chey|sare add cheyandi|avunu|అవును|సరే|బిల్కుల్|हाँ|बिलकुल)$/iu.test(
    clean
  );
}

/**
 * Recognizes decline replies for a pending favourite action across EN / HI / TE-EN / TE.
 */
export function isFavoriteDeclineReply(rawMessage: string): boolean {
  const clean = String(rawMessage || "")
    .toLowerCase()
    .replace(/[.,!?'"`~…]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return false;
  return /^(?:no|nope|nah|cancel|skip|don t|dont|do not|not now|never mind|nevermind|leave it|no leave it|no thanks|nahi|mat karo|rehndo|rehne do|vaddu|voddu|oddu|kadhu|వద్దు|నహి|नहीं)$/iu.test(
    clean
  );
}

/**
 * True when the user is asking to add their favourite, usual, or most-frequently-ordered
 * dish to the cart (English or Telugu-English). Must run BEFORE general dish search!
 */
export function isFavoriteCartIntent(rawMessage: string): boolean {
  const trimmed = String(rawMessage || "").trim();
  if (!trimmed) return false;
  // Never steal explicit dish IDs like "add D0001"
  if (/\bD\d{4}\b/i.test(trimmed)) return false;
  // Never steal declarations like "Paneer Biryani is my favourite"
  if (/\b(?:is|are)\s+my\s+fav(?:ou?rite)?\b/i.test(trimmed)) return false;
  return FAVORITE_CART_PATTERNS.some((rx) => rx.test(trimmed));
}

/**
 * True when a dishQuery is just a literal preference placeholder word
 * ("fav", "favourite", "favorite", "usual", "frequently ordered") and must NEVER be searched.
 */
export function isFavoritePlaceholderQuery(rawQuery: string | undefined): boolean {
  const clean = String(rawQuery || "")
    .toLowerCase()
    .replace(/[.,!?'"`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return false;
  return PLACEHOLDER_WORDS_RX.test(clean);
}

export interface FrequentDishStat {
  dishId: string;
  name: string;
  restaurantId: string;
  orderCount: number;
  lastOrderedAtMs: number;
  lastPrice: number;
}

export interface FrequentDishAnalysis {
  maxOrderCount: number;
  topDishes: FrequentDishStat[];
  isTied: boolean;
  hasRepeatedWinner: boolean;
}

/**
 * Count unique dishes across valid (non-cancelled) historical orders only.
 * Deduplicates repeated line items inside the same order so duplicate rows never inflate count.
 */
export function analyzeMostFrequentDishes(orders: Order[]): FrequentDishAnalysis {
  const stats = new Map<string, FrequentDishStat>();

  for (const order of orders || []) {
    if (!order || String(order.status || "").toLowerCase() === "cancelled") continue;
    const rawTs = order.placed_at || order.createdAt || "";
    const ts = rawTs ? Date.parse(rawTs) : 0;
    const tsMs = Number.isFinite(ts) ? ts : 0;
    const seenInOrder = new Set<string>();

    for (const item of order.items || []) {
      const dishId = String(item?.dish_id || "").trim().toUpperCase();
      if (!dishId || seenInOrder.has(dishId)) continue;
      seenInOrder.add(dishId);

      const existing = stats.get(dishId);
      if (!existing) {
        stats.set(dishId, {
          dishId,
          name: String(item.name || dishId),
          restaurantId: String(item.restaurant_id || "").trim().toUpperCase(),
          orderCount: 1,
          lastOrderedAtMs: tsMs,
          lastPrice: Number(item.price) || 0,
        });
      } else {
        existing.orderCount += 1;
        if (tsMs > existing.lastOrderedAtMs) {
          existing.lastOrderedAtMs = tsMs;
          existing.name = String(item.name || existing.name);
          existing.restaurantId = String(item.restaurant_id || existing.restaurantId)
            .trim()
            .toUpperCase();
          existing.lastPrice = Number(item.price) || existing.lastPrice;
        }
      }
    }
  }

  let maxOrderCount = 0;
  for (const s of stats.values()) {
    if (s.orderCount > maxOrderCount) maxOrderCount = s.orderCount;
  }

  const topDishes =
    maxOrderCount > 0
      ? [...stats.values()]
          .filter((s) => s.orderCount === maxOrderCount)
          .sort((a, b) => b.lastOrderedAtMs - a.lastOrderedAtMs)
      : [];

  return {
    maxOrderCount,
    topDishes,
    isTied: topDishes.length > 1,
    hasRepeatedWinner: topDishes.length === 1 && maxOrderCount >= 2,
  };
}

/**
 * Validate whether a candidate favourite/frequent dish can actually be added in `targetCity`
 * while respecting open-status, city-boundary, diet, and allergen rules.
 */
export function validateFavoriteCandidateInCity(params: {
  dish: Dish;
  restaurant: Restaurant | undefined;
  targetCity: string;
  context: ConversationContext;
}): { ok: true } | { ok: false; reason: string } {
  const { dish, restaurant, targetCity, context } = params;
  if (!restaurant) {
    return { ok: false, reason: "its restaurant is no longer listed." };
  }
  if (!restaurant.is_open) {
    return { ok: false, reason: `**${restaurant.name}** is currently closed.` };
  }
  if (restaurant.city.toLowerCase() !== targetCity.toLowerCase()) {
    return {
      ok: false,
      reason: `**${restaurant.name}** is in **${restaurant.city}**, not deliverable to **${targetCity}**.`,
    };
  }
  const safety = validateDishForContext(dish, context);
  if (!safety.ok) {
    return { ok: false, reason: safety.reason };
  }
  return { ok: true };
}
