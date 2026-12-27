import { isFavoriteCartIntent, isFavoritePlaceholderQuery } from "./favoriteFood";
import {
  checkDishAllergens,
  checkDishIngredients,
  normalizeFoodText,
} from "./queryMatcher";
import type { CartItem, ConversationContext, Dish } from "./types";

export const MAX_CART_ITEM_QUANTITY = 50;

const WORD_NUMBERS: Record<string, number> = {
  one: 1,
  single: 1,
  two: 2,
  double: 2,
  twice: 2,
  couple: 2,
  three: 3,
  triple: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  dozen: 12,
  fifteen: 15,
  twenty: 20,
};

export function parseWordOrDigitQuantity(raw: string): number | null {
  const lower = raw.toLowerCase();
  const numMatch = lower.match(/\b(-?\d{1,3})\b/);
  if (numMatch) {
    const val = Number(numMatch[1]);
    return Number.isInteger(val) ? val : null;
  }
  const wordMatch = lower.match(
    /\b(single|one|double|twice|couple|two|triple|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|fifteen|twenty)\b/
  );
  if (wordMatch) {
    return WORD_NUMBERS[wordMatch[1]] ?? null;
  }
  return null;
}

export function parseOrdinalIndex(raw: string, length: number): number | null {
  if (length <= 0) return null;
  const lower = raw.toLowerCase();
  if (/\b(first|1st|#1)\b/.test(lower)) return 0;
  if (/\b(second|2nd|#2)\b/.test(lower)) return length >= 2 ? 1 : null;
  if (/\b(third|3rd|#3)\b/.test(lower)) return length >= 3 ? 2 : null;
  if (/\b(fourth|4th|#4)\b/.test(lower)) return length >= 4 ? 3 : null;
  if (/\b(last|latest|final)\b/.test(lower)) return length - 1;
  return null;
}

export type CartActionIntent =
  | { type: "none" }
  | { type: "clear_cart" }
  | {
      type: "add_dish";
      explicitDishId?: string;
      dishQuery: string;
      quantity: number;
      ordinalRaw?: string;
    }
  | {
      type: "update_quantity";
      quantity: number | null;
      explicitDishId?: string;
      targetQuery: string;
      ordinalRaw?: string;
    }
  | {
      type: "remove_item";
      explicitDishId?: string;
      targetQuery: string;
      ordinalRaw?: string;
    }
  | {
      type: "replace_item";
      explicitDishId?: string;
      targetQuery: string;
      replacementQuery: string;
      wantsCheaper: boolean;
      ordinalRaw?: string;
    };

function extractDishId(raw: string): string | undefined {
  const m = raw.match(/\b(D\d{4})\b/i);
  return m ? m[1].toUpperCase() : undefined;
}

function hasOrdinalPhrase(raw: string): boolean {
  return /\b(first|1st|#1|second|2nd|#2|third|3rd|#3|fourth|4th|#4|last|latest|final)\b/i.test(raw);
}

function cleanTargetQuery(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\bD\d{4}\b/gi, " ")
    .replace(/\b(?:i\s+)?changed\s+my\s+mind\b/gi, " ")
    .replace(
      /\bfor\s+(?:the\s+|my\s+|our\s+)?(?:office|team|group|everyone|everybody|staff|party|friends|family|us|meeting|crew)\b/gi,
      " "
    )
    .replace(
      /\b(add|put|include|remove|delete|drop|take\s+out|replace|swap|change|update|increase|decrease|set|make|order|please|pls|to|from|in|into|of|my|the|a|an|this|that|it|one|ones|item|items|dish|dishes|cart|bag|qty|quantity|with|for|first|second|third|fourth|last|1st|2nd|3rd|4th)\b/gi,
      " "
    )
    .replace(/[.,!?'"`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function classifyCartAction(rawMessage: string): CartActionIntent {
  const trimmed = rawMessage.trim();
  const lower = trimmed.toLowerCase();

  // Never hijack delivery-address, checkout confirmation, or favourite-food cart requests.
  if (
    isFavoriteCartIntent(trimmed) ||
    /\b(delivery\s+address|address|preview\s+(?:my\s+|the\s+)?order|place\s+(?:my\s+|the\s+)?order|confirm\s+order|track|cancel\s+(?:my\s+|the\s+)?order)\b/i.test(lower)
  ) {
    return { type: "none" };
  }

  // 1. Replace / cheaper alternative (do NOT hijack bare "cheaper option" / "sasta option")
  const isReplace =
    /\b(replace|swap)\b/i.test(lower) ||
    /\b(?:cheaper|cheapest|less\s+expensive|lower\s+price)\s+alternatives?\b/i.test(lower) ||
    /\balternative(?:s)?\s+(?:for|to)\b/i.test(lower);
  if (isReplace) {
    const wantsCheaper = /\b(cheaper|cheapest|less\s+expensive|lower\s+price)\b/i.test(lower);
    let targetPart = trimmed;
    let replacementPart = "";
    const withSplit = trimmed.match(/^(.*?)\b(?:with|for|to)\b\s+(.+)$/i);
    if (withSplit) {
      targetPart = withSplit[1];
      replacementPart = withSplit[2];
    } else if (wantsCheaper) {
      targetPart = "";
      replacementPart = trimmed;
    }
    const targetDishId = extractDishId(targetPart);
    const replacementDishId = extractDishId(replacementPart);
    return {
      type: "replace_item",
      explicitDishId: targetDishId,
      targetQuery: cleanTargetQuery(targetPart),
      replacementQuery: replacementDishId || replacementPart.trim(),
      wantsCheaper,
      ordinalRaw: hasOrdinalPhrase(targetPart) ? targetPart : undefined,
    };
  }

  // 1b. Clear entire cart (checked BEFORE single-item remove_item!)
  // Must NEVER hijack single-dish removals like "remove paneer biryani from my cart" or "remove D0001".
  const hasSpecificDishId = Boolean(extractDishId(trimmed));
  const hasSingleOrdinal = /\b(first|1st|#1|second|2nd|#2|third|3rd|#3|fourth|4th|#4|last|latest|final)\b/i.test(lower);
  const isClearCart =
    !hasSpecificDishId &&
    !hasSingleOrdinal &&
    !/\b(filters?|allerg(?:y|ies|ens?)|budget|price|rating|spice|diet|variant|size)\b/i.test(lower) &&
    (
      // "clear my cart", "empty my cart", "empty cart", "wipe cart", "cart empty cheyyi"
      /\b(?:clear|empty|reset|wipe)\s+(?:all\s+)?(?:the\s+|my\s+|entire\s+|whole\s+)?(?:cart|bag)\b/i.test(lower) ||
      /\b(?:cart|bag)\s+(?:empty|clear)\b/i.test(lower) ||
      // "remove all dishes/items from my cart", "delete everything in my cart", "remove all cart items", "delete all items"
      /\b(?:remove|delete|drop|clear|take\s+out|wipe)\s+(?:all|every(?:thing|\s+item|\s+dish)?)(?:\s+(?:of\s+)?(?:the\s+|my\s+)?(?:(?:cart|bag)\s+)?(?:items?|dishes?|food))?(?:\s+(?:in|from|present\s+in|inside)\s+(?:the\s+|my\s+)?(?:cart|bag))?\b/i.test(lower) ||
      // "everything in the cart delete", "all items in my cart remove"
      /\b(?:everything|all\s+(?:the\s+|my\s+)?(?:items?|dishes?|food))\s+(?:in|from|present\s+in|inside)\s+(?:the\s+|my\s+)?(?:cart|bag)\s+(?:remove|delete|clear|drop)\b/i.test(lower) ||
      // "remove dishes present in the cart", "remove the items in my cart" (no specific dish name)
      /\b(?:remove|delete|drop|take\s+out)\s+(?:(?:the|all)\s+)?(?:items?|dishes?)\s+(?:(?:that\s+are|which\s+are|currently|present)\s+)+(?:in|from|inside)\s+(?:the\s+|my\s+)?(?:cart|bag)\b/i.test(lower) ||
      /\b(?:remove|delete|drop|take\s+out)\s+(?:(?:the|all)\s+)?(?:items?|dishes?)\s+in\s+(?:the\s+|my\s+)?(?:cart|bag)\b/i.test(lower) ||
      // Telugu-English: "cart lo unna items anni remove cheyyi", "cart lo anni dishes remove chey"
      /\b(?:cart|bag)\s+lo\s+(?:unna\s+)?(?:items?|dishes?)\s+anni\s+(?:remove|delete|clear|theesey)\b/i.test(lower) ||
      /\b(?:cart|bag)\s+lo\s+(?:unna\s+)?anni\s+(?:items?|dishes?)\s+(?:remove|delete|clear|theesey)\b/i.test(lower) ||
      /\bin\s+(?:cart|bag)\s+(?:existing\s+)?(?:items?|dishes?)\s+all\s+(?:remove|delete|clear)\b/i.test(lower)
    );
  if (isClearCart) {
    return { type: "clear_cart" };
  }

  // 2. Remove / delete from cart
  if (/\b(remove|delete|drop|take\s+out)\b/i.test(lower) && !/\b(filters?|allerg(?:y|ies|ens?)|budget|price|rating|spice|diet|variant|size)\b/i.test(lower)) {
    return {
      type: "remove_item",
      explicitDishId: extractDishId(trimmed),
      targetQuery: cleanTargetQuery(trimmed),
      ordinalRaw: hasOrdinalPhrase(trimmed) ? trimmed : undefined,
    };
  }

  // 3. Update quantity ("Make it two", "Make it 3", "Increase the quantity to 4")
  const isQtyUpdate =
    /\bmake\s+(?:it|that|this|the\s+\w+(?:\s+\w+)?)\s+(?:-?\d{1,3}|single|one|double|twice|couple|two|triple|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|fifteen|twenty)\b/i.test(
      lower
    ) ||
    /\b(?:increase|decrease|change|update|set)\s+(?:the\s+)?(?:qty|quantity)(?:\s+of\s+.+?)?\s+to\s+(?:-?\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty)\b/i.test(
      lower
    );
  if (isQtyUpdate) {
    const qtyTail =
      trimmed.match(/\b(?:to|it|that|this)\s+(-?\d{1,3}|single|one|double|twice|couple|two|triple|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|fifteen|twenty)\b/i)?.[1] ||
      trimmed;
    const quantity = parseWordOrDigitQuantity(qtyTail);
    // Extract optional named dish before the trailing quantity ("make paneer biryani two")
    const beforeQty = trimmed
      .replace(
        /\b(?:to\s+)?(?:-?\d{1,3}|single|one|double|twice|couple|two|triple|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|fifteen|twenty)\b\s*$/i,
        ""
      )
      .trim();
    return {
      type: "update_quantity",
      quantity,
      explicitDishId: extractDishId(trimmed),
      targetQuery: cleanTargetQuery(beforeQty),
      ordinalRaw: hasOrdinalPhrase(beforeQty) ? beforeQty : undefined,
    };
  }

  // 4. Add/order dish by ID, ordinal, or name with optional quantity (supports bulk orders like "order 10 paneer biryanis for the office")
  const explicitOrderWithQty = trimmed.match(
    /\border\s+(-?\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|fifteen|twenty)\s*(?:x|×|of|plates?|bowls?|pcs?|pieces?|items?)?\s+(?!min(?:s|utes?)?\b|km\b|rs\b|inr\b)(.+)$/i
  );
  if (explicitOrderWithQty && !/\b(?:from|at)\s+[a-z]+\s+[a-z]*\s*\d+/i.test(lower)) {
    const qtyVal = parseWordOrDigitQuantity(explicitOrderWithQty[1]);
    const quantity = qtyVal !== null ? qtyVal : 1;
    const dishQuery = cleanTargetQuery(explicitOrderWithQty[2]);
    if (dishQuery || extractDishId(trimmed)) {
      return {
        type: "add_dish",
        explicitDishId: extractDishId(trimmed),
        dishQuery,
        quantity,
        ordinalRaw: hasOrdinalPhrase(trimmed) ? trimmed : undefined,
      };
    }
  }

  const explicitDishId = extractDishId(trimmed);
  const isOrderExplicitDish =
    Boolean(explicitDishId) &&
    /\border\b/i.test(lower) &&
    !/\b(?:status|history|details?|receipt|summary)\b/i.test(lower);

  if (/\badd\b/i.test(lower) || isOrderExplicitDish) {
    const ordinalRaw = hasOrdinalPhrase(trimmed) ? trimmed : undefined;
    // Parse explicit leading quantity ("add 2 paneer biryani", "add 100 dosas", "add two D0001", "order 2 D0093", "qty 3")
    const qtyMatch =
      trimmed.match(
        /\b(?:add|order)\s+(-?\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|fifteen|twenty)\s*(?:x|×|of|plates?|bowls?|pcs?|pieces?|items?)?\b(?!\s*(?:st|nd|rd|th)\b)/i
      ) ||
      // Support Hindi/Hinglish SOV order after translation: "2 dosa add", "3 biryani add to my cart"
      trimmed.match(
        /\b(-?\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|fifteen|twenty)\s+[a-z][a-z\s]{1,30}?\s+(?:add|order)\b/i
      ) ||
      trimmed.match(/\bD\d{4}\s*(?:x|×|\*)\s*(\d{1,3})\b/i) ||
      trimmed.match(/\b(?:qty|quantity)\s*[:=]?\s*(\d{1,3})\b/i);
    const qtyVal = qtyMatch ? parseWordOrDigitQuantity(qtyMatch[1]) : null;
    const quantity = qtyVal !== null ? qtyVal : 1;
    const cleaned = trimmed
      .replace(
        /\b(?:add|order)\s+(?:-?\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|fifteen|twenty)\s*(?:x|×|of|plates?|bowls?|pcs?|pieces?|items?)?\b/i,
        " "
      )
      .replace(/\bD\d{4}\s*(?:x|×|\*)\s*\d{1,3}\b/gi, " ")
      .replace(/\b(?:qty|quantity)\s*[:=]?\s*\d{1,3}\b/gi, " ");
    const cleanedQuery = cleanTargetQuery(cleaned);
    if (!explicitDishId && isFavoritePlaceholderQuery(cleanedQuery)) {
      return { type: "none" };
    }
    return {
      type: "add_dish",
      explicitDishId,
      dishQuery: cleanedQuery,
      quantity,
      ordinalRaw,
    };
  }

  return { type: "none" };
}

export function matchCartItems(
  items: CartItem[],
  params: { explicitDishId?: string; targetQuery?: string; ordinalRaw?: string }
): CartItem[] {
  if (!items.length) return [];
  if (params.explicitDishId) {
    return items.filter(
      (i) => i.dish_id.toUpperCase() === params.explicitDishId!.toUpperCase()
    );
  }
  if (params.ordinalRaw) {
    const idx = parseOrdinalIndex(params.ordinalRaw, items.length);
    if (idx !== null && items[idx]) return [items[idx]];
    return [];
  }
  const q = normalizeFoodText(params.targetQuery || "");
  if (!q) return [];
  const tokens = q.split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    const normName = normalizeFoodText(item.name);
    if (normName.includes(q)) return true;
    const words = new Set(normName.split(/\s+/));
    return tokens.every((t) => words.has(t));
  });
}

export function formatCartSummaryMarkdown(items: CartItem[]): string {
  if (!items.length) {
    return "Your cart is now empty. Ask me to find restaurants or dishes anytime.";
  }
  const total = items.reduce((s, i) => s + i.price * i.quantity, 0);
  const lines = items.map(
    (i) =>
      `- ${i.quantity}× ${i.name} (\`${i.dish_id}\`) — ₹${(i.price * i.quantity).toFixed(2)}`
  );
  return `**Updated cart:**\n${lines.join("\n")}\n\n**Total:** ₹${total.toFixed(2)}. Say **preview order** when you're ready to review and confirm.`;
}

export function validateDishForContext(
  dish: Dish,
  ctx: ConversationContext
):
  | { ok: true; unknownAllergenWarning?: string }
  | { ok: false; reason: string } {
  const activeAllergens = ctx.wantsVegan
    ? [...new Set([...(ctx.excludedAllergens || []), "dairy", "egg"])]
    : ctx.excludedAllergens || [];
  const activeIngredients = ctx.excludedIngredients || [];
  const warnings: string[] = [];

  if (activeAllergens.length > 0) {
    const check = checkDishAllergens(dish, activeAllergens);
    if (check.status === "conflict") {
      return {
        ok: false,
        reason: `**${dish.name}** (\`${dish.id}\`) contains your restricted allergen(s): **${check.conflicts.join(", ")}**.`,
      };
    }
    if (check.status === "unknown") {
      warnings.push(
        `Note: Allergen information is missing for **${dish.name}** (\`${dish.id}\`). Please verify directly with the restaurant before eating.`
      );
    }
  }

  if (activeIngredients.length > 0) {
    const ingCheck = checkDishIngredients(dish, activeIngredients);
    if (ingCheck.status === "conflict") {
      return {
        ok: false,
        reason: `**${dish.name}** (\`${dish.id}\`) contains excluded ingredient(s): **${ingCheck.conflicts.join(", ")}**.`,
      };
    }
    if (ingCheck.status === "unknown") {
      warnings.push(
        `Note: Ingredient-level data is unavailable for **${dish.name}** (\`${dish.id}\`), so I cannot confirm it is free of **${activeIngredients.join(", ")}** (and \`jain_friendly\` alone is not proof). Please verify with the restaurant.`
      );
    }
  }

  if (ctx.wantsJain && (!dish.jain_friendly || dish.veg_type !== "veg")) {
    return {
      ok: false,
      reason: `**${dish.name}** (\`${dish.id}\`) is not Jain-friendly.`,
    };
  }
  if ((ctx.wantsVeg || ctx.wantsVegan) && dish.veg_type !== "veg") {
    return {
      ok: false,
      reason: `**${dish.name}** (\`${dish.id}\`) is not vegetarian.`,
    };
  }
  if (ctx.wantsVegan) {
    warnings.push(
      `Note: The menu dataset has no explicit vegan flag or full ingredient list, so vegan suitability for **${dish.name}** (\`${dish.id}\`) cannot be confirmed. Please verify directly with the restaurant.`
    );
  }
  if (ctx.wantsEggetarian && dish.veg_type === "nonveg") {
    return {
      ok: false,
      reason: `**${dish.name}** (\`${dish.id}\`) contains non-vegetarian ingredients.`,
    };
  }

  return {
    ok: true,
    unknownAllergenWarning: warnings.length ? warnings.join("\n\n") : undefined,
  };
}
