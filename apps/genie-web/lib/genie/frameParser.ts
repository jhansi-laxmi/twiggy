import { parseTemporaryAllergenOverride } from "../allergenOverride";
import { parseWordOrDigitQuantity, type CartActionIntent } from "../cartActions";
import {
  classifyShortReference,
  detectCityOnlyReply,
  detectDietPreferenceChange,
  isAffirmativeReply,
  isNegativeReply,
} from "../conversationContext";
import { parseSetDeliveryLocationCommand } from "../deliveryLocation";
import {
  isFavoriteCartIntent,
  isFavoriteConfirmationReply,
  isFavoriteDeclineReply,
  parseFavoriteDeclaration,
  type FavoriteDeclarationResult,
} from "../favoriteFood";
import { isHealthyFoodIntent } from "../healthyFood";
import { analyzeUserMessage, type NluAnalysis } from "../nlu";
import {
  parseOrderHistoryQuery,
  type ParsedOrderHistoryQuery,
} from "../orderHistoryQuery";
import {
  detectExplicitCity,
  detectRecipient,
  isAmbiguousDairyCategoryQuery,
  isStandaloneSelfRecipientSwitch,
  type ParsedFoodIntent,
  type RecipientDetection,
} from "../queryMatcher";
import {
  parseRestaurantRatingQuery,
  type ParsedRestaurantRatingQuery,
} from "../restaurantRatingFilter";
import type { ConversationContext, DietPreference } from "../types";
import {
  splitConversationContext,
  type GenieSessionState,
} from "./sessionState";

export type FollowUpSignal =
  | { type: "none" }
  | { type: "ordinal_select"; index: number } // 0-based index; -1 means last
  | { type: "that_restaurant" }
  | { type: "cheaper" }
  | { type: "reject_last" }
  | { type: "city_switch"; city: string }
  | { type: "make_quantity"; quantity: number };

export interface TurnAnalysis {
  originalMessage: string;
  normalizedMessage: string;
  spellNotice: string | null;
  state: GenieSessionState;
  nlu: NluAnalysis;
  parsedIntent: ParsedFoodIntent;
  cartAction: CartActionIntent;
  skipSpellCorrection: boolean;
  isTrackIntent: boolean;
  trackOrderId?: string;
  isOrderPreviewIntent: boolean;
  isAffirmative: boolean;
  isNegative: boolean;
  isFavoriteConfirm: boolean;
  isFavoriteDecline: boolean;
  shortRef: "same" | "another" | null;
  cityOnlyReply: string | null;
  requestedDietChange: DietPreference | null;
  isFavoriteCart: boolean;
  favoriteDeclaration: FavoriteDeclarationResult;
  orderHistoryQuery: ParsedOrderHistoryQuery;
  isHealthy: boolean;
  isDairyCategory: boolean;
  deliveryLocationCmd: ReturnType<typeof parseSetDeliveryLocationCommand>;
  overrideCmd: ReturnType<typeof parseTemporaryAllergenOverride>;
  recipient: RecipientDetection;
  isStandaloneSelfSwitch: boolean;
  restaurantRating: ParsedRestaurantRatingQuery;
  followUp: FollowUpSignal;
  parseDurationMs: number;
}

/**
 * Detects rich multilingual follow-up references across English, Telugu-English,
 * and Hindi-English without re-running full dish/catalogue searches.
 */
export function detectFollowUpSignal(
  rawMessage: string,
  normalizedMessage: string,
  prevState: GenieSessionState
): FollowUpSignal {
  const lower = `${rawMessage} ${normalizedMessage}`.toLowerCase();
  const trimmedOrig = rawMessage.trim().toLowerCase();

  // 1. "Not that one" / "adhi kaadu" / "adi kadu" / "woh nahi" / "ye nahi"
  if (
    /\b(?:not\s+(?:that|this)(?:\s+(?:one|dish|item))?|skip\s+(?:that|this)(?:\s+one)?|don'?t\s+want\s+(?:that|this)(?:\s+one)?|adhi?\s+(?:kaadu|kadu|vaddu)|idi\s+(?:kaadu|kadu|vaddu)|woh\s+(?:nahi|nai)|ye\s+(?:nahi|nai))\b/i.test(
      lower
    ) &&
    !/\bnot\s+(?:for\s+)?(?:my\s+)?friend\b/i.test(lower)
  ) {
    return { type: "reject_last" };
  }

  // 2. "That restaurant" / "same restaurant" / "aa restaurant" / "woh restaurant"
  if (
    /^(?:that|this|the\s+same|same|aa|woh|wahi)\s+(?:restaurant|place|hotel|spot)\.?$/i.test(
      trimmedOrig
    ) &&
    (prevState.lastResults.lastRestaurantIds?.length ||
      prevState.lastResults.activeRestaurantId)
  ) {
    return { type: "that_restaurant" };
  }

  // 3. Explicit city switch ("Change to Hyderabad", "Switch to Chennai", "City Delhi kar do", "hyderabad badal do")
  if (
    /\b(?:change|switch|move|shift|marchu|badal(?:\s*do)?|update\s+city)\b/i.test(lower) &&
    !/\bdiet\b/i.test(lower)
  ) {
    const city =
      detectExplicitCity(normalizedMessage) || detectExplicitCity(rawMessage);
    if (city) {
      return { type: "city_switch", city };
    }
  }
  if (/\bcity\s+[a-z]+\s+kar\s*do\b/i.test(rawMessage)) {
    const city =
      detectExplicitCity(normalizedMessage) || detectExplicitCity(rawMessage);
    if (city) {
      return { type: "city_switch", city };
    }
  }

  // 4. "Something cheaper" / "cheaper one" / "thakkuva price" / "sasta" / "saste"
  if (
    /\b(?:something\s+cheaper|cheaper(?:\s+one|\s+option|\s+dish)?|less\s+expensive|lower\s+price|thakkuva\s+price|sast[ae](?:\s+wala|\s+option)?)\b/i.test(
      lower
    ) &&
    !/\b(?:replace|swap)\b/i.test(lower)
  ) {
    return { type: "cheaper" };
  }

  // 5. Standalone ordinal selection ("The second one.", "rendodhi", "doosra", "first one", "last one")
  if (/^(?:the\s+)?(?:first|1st|okati|pehla|pehli)(?:\s+(?:one|dish|item|option))?\.?$/i.test(trimmedOrig)) {
    return { type: "ordinal_select", index: 0 };
  }
  if (/^(?:the\s+)?(?:second|2nd|rendodhi|rendavadi|doosra|doosri|dusra)(?:\s+(?:one|dish|item|option))?\.?$/i.test(trimmedOrig)) {
    return { type: "ordinal_select", index: 1 };
  }
  if (/^(?:the\s+)?(?:third|3rd|moododhi|moodavadi|teesra|tisra)(?:\s+(?:one|dish|item|option))?\.?$/i.test(trimmedOrig)) {
    return { type: "ordinal_select", index: 2 };
  }
  if (/^(?:the\s+)?(?:last|final|chivaridhi|aakhri|akhiri)(?:\s+(?:one|dish|item|option))?\.?$/i.test(trimmedOrig)) {
    return { type: "ordinal_select", index: -1 };
  }

  // 6. Quantity tweak ("Make it two", "inka rendu", "do kar do")
  const qtyMatch = lower.match(
    /\b(?:make\s+it|set\s+(?:it\s+)?to|inka)\s+(\d{1,2}|one|two|three|four|five|rendu|moodu|nalugu|aidu|do|teen)\b|\b(do|teen)\s+kar\s*do\b/i
  );
  if (qtyMatch) {
    const token = (qtyMatch[1] || qtyMatch[2] || "").toLowerCase();
    const extraMap: Record<string, number> = {
      rendu: 2,
      do: 2,
      moodu: 3,
      teen: 3,
      nalugu: 4,
      aidu: 5,
    };
    const q = extraMap[token] ?? parseWordOrDigitQuantity(token);
    if (q !== null && q >= 1) {
      return { type: "make_quantity", quantity: q };
    }
  }

  return { type: "none" };
}

/**
 * Single parse-once unified turn pipeline.
 * Normalizes the user message once, parses all intents/entities/signals once,
 * splits session state into isolated frames, and exposes everything for reuse
 * across route handlers without redundant regex or `parseFoodIntent()` calls.
 */
export function analyzeTurn(
  rawMessage: string,
  prevContext: ConversationContext = {},
  options?: { fallbackCity?: string }
): TurnAnalysis {
  const started = performance.now();
  const originalMessage = String(rawMessage || "").trim();
  const lower = originalMessage.toLowerCase();
  const state = splitConversationContext(prevContext);
  const fallbackCity = options?.fallbackCity || state.searchFrame.city || "";

  // Transactional / control checks computed ONCE
  const trackIdMatch = originalMessage.match(/\b([a-f0-9]{24})\b/i);
  const isTrackIntent =
    /\b(track|order status|where(?:'s| is) my (?:order|food)|my (?:order|delivery) status|is my (?:order|food) ready|latest order|active order)\b/i.test(
      lower
    ) && !/\bcancel\b/i.test(lower);
  const isOrderPreviewIntent =
    /\b(preview\s+(?:my\s+|the\s+)?order|order\s+preview|checkout|check\s+out|order\s+summary|place\s+(?:my\s+|the\s+)?order)\b/i.test(
      lower
    ) || /^\s*preview\s*$/i.test(originalMessage);

  const isFavoriteCart = isFavoriteCartIntent(originalMessage);
  const favoriteDeclaration = parseFavoriteDeclaration(originalMessage);
  const orderHistoryQuery = parseOrderHistoryQuery(originalMessage);
  const isFavConfirmOrig = isFavoriteConfirmationReply(originalMessage);
  const isFavDeclineOrig = isFavoriteDeclineReply(originalMessage);
  const isAffirmOrig = isAffirmativeReply(originalMessage);
  const isNegOrig = isNegativeReply(originalMessage);

  const skipSpellCorrection =
    state.pendingTx.pendingAction === "confirm_order" ||
    state.pendingTx.pendingAction === "confirm_high_value_order" ||
    state.pendingTx.pendingAction === "confirm_diet_change" ||
    state.pendingTx.pendingAction === "confirm_clear_cart" ||
    state.pendingTx.pendingAction === "confirm_favorite_add" ||
    state.pendingTx.pendingAction === "confirm_save_favorite" ||
    isFavoriteCart ||
    favoriteDeclaration.matched ||
    orderHistoryQuery.matched ||
    Boolean(trackIdMatch) ||
    /\b(R\d{3,4})\b/i.test(originalMessage) ||
    /\b(D\d{4})\b/i.test(originalMessage) ||
    isAffirmOrig ||
    isNegOrig ||
    isFavConfirmOrig ||
    isFavDeclineOrig ||
    isTrackIntent ||
    isOrderPreviewIntent;

  // Single normalization + NLU + parseFoodIntent pass
  const nlu = analyzeUserMessage(originalMessage, prevContext, {
    skipSpellCorrection,
    fallbackCity,
  });
  const normalizedMessage = nlu.normalized;

  const isAffirmative = isAffirmOrig || isAffirmativeReply(normalizedMessage);
  const isNegative = isNegOrig || isNegativeReply(normalizedMessage);
  const isFavoriteConfirm =
    isFavConfirmOrig || isFavoriteConfirmationReply(normalizedMessage);
  const isFavoriteDecline =
    isFavDeclineOrig || isFavoriteDeclineReply(normalizedMessage);
  const shortRef = classifyShortReference(normalizedMessage);
  const cityOnlyReply = detectCityOnlyReply(
    normalizedMessage,
    state.lastResults.suggestedCities || []
  );
  const requestedDietChange = detectDietPreferenceChange(normalizedMessage);
  const isHealthy =
    isHealthyFoodIntent(originalMessage) || isHealthyFoodIntent(normalizedMessage);
  const isDairyCategory =
    isAmbiguousDairyCategoryQuery(originalMessage) ||
    isAmbiguousDairyCategoryQuery(normalizedMessage);
  const deliveryLocationCmd = parseSetDeliveryLocationCommand(originalMessage);
  const overrideCmd = parseTemporaryAllergenOverride(originalMessage);
  const recipient = detectRecipient(originalMessage);
  const isStandaloneSelfSwitch = isStandaloneSelfRecipientSwitch(originalMessage);
  const restaurantRating = parseRestaurantRatingQuery(normalizedMessage, prevContext);
  const followUp = detectFollowUpSignal(originalMessage, normalizedMessage, state);

  return {
    originalMessage,
    normalizedMessage,
    spellNotice: nlu.interpretationNotice,
    state,
    nlu,
    parsedIntent: nlu.parsedIntent,
    cartAction: nlu.cartAction,
    skipSpellCorrection,
    isTrackIntent,
    trackOrderId: trackIdMatch ? trackIdMatch[1] : undefined,
    isOrderPreviewIntent,
    isAffirmative,
    isNegative,
    isFavoriteConfirm,
    isFavoriteDecline,
    shortRef,
    cityOnlyReply,
    requestedDietChange,
    isFavoriteCart,
    favoriteDeclaration,
    orderHistoryQuery,
    isHealthy,
    isDairyCategory,
    deliveryLocationCmd,
    overrideCmd,
    recipient,
    isStandaloneSelfSwitch,
    restaurantRating,
    followUp,
    parseDurationMs: Math.round((performance.now() - started) * 100) / 100,
  };
}
