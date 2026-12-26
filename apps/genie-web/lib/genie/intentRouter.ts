import type { TurnAnalysis } from "./frameParser";

export const MIN_ROUTE_CONFIDENCE = 0.55;
export const AMBIGUITY_MARGIN = 0.08;

export type GenieRouteKey =
  | "delivery_location"
  | "allergen_override"
  | "pending_tx_response"
  | "diet_change"
  | "favorite_action"
  | "favorite_declare"
  | "order_history"
  | "follow_up_city_switch"
  | "follow_up_reject_last"
  | "follow_up_that_restaurant"
  | "follow_up_cheaper"
  | "allergen_profile_block"
  | "ingredient_clarify"
  | "recipient_self_switch"
  | "dairy_category_clarify"
  | "friend_broad_clarify"
  | "healthy_food"
  | "spell_ambiguity_clarify"
  | "track_order"
  | "cancel_order"
  | "preview_order"
  | "view_cart"
  | "clear_cart"
  | "clear_filters"
  | "restaurant_location"
  | "cart_action"
  | "discover_restaurants"
  | "discover_food"
  | "clarify_ambiguous";

export interface ScoredCandidate {
  route: GenieRouteKey;
  score: number;
  priorityTier: number; // higher wins deterministic ties
  reason: string;
}

export interface RouteDecision {
  route: GenieRouteKey;
  confidence: number;
  score: number;
  reason: string;
  candidates: ScoredCandidate[];
  isAmbiguous: boolean;
  clarificationQuestion?: string;
}

export interface RouteContextFlags {
  isForOther: boolean;
  effectiveBlockedAllergens: string[];
}

/**
 * Pure, deterministic, explainable scored intent router.
 * Reuses the single Phase 3 `TurnAnalysis` frame — NEVER runs a second full-turn parser.
 *
 * Priority tiers (higher wins ties only when scores are within `AMBIGUITY_MARGIN`):
 *   100 — Explicit transactional safety / delivery coords / allergen override / pending confirmations
 *    90 — Explicit recipient corrections & blocked-allergen self-request safety blocks
 *    80 — Explicit commands (order history, favourites, clear cart/filters, track/cancel/preview/view)
 *    70 — Explicit follow-ups (city switch, reject last, that restaurant, cheaper)
 *    60 — Category / unverified ingredient / healthy / restaurant location
 *    50 — Cart actions & restaurant rating discovery
 *    40 — Food discovery
 *    10 — Fallback clarification
 */
const CITY_SWITCH_MARKER_TOKENS = new Set([
  "ki",
  "ku",
  "ko",
  "ke",
  "lo",
  "me",
  "mein",
  "marchu",
  "marchandi",
  "badal",
  "badlo",
  "kar",
  "karo",
  "do",
  "city",
  "location",
  "please",
  "pls",
  "now",
  "to",
  "change",
  "switch",
  "move",
  "shift",
  "update",
]);

export function isPureCitySwitchFollowUp(turn: TurnAnalysis): boolean {
  if (turn.followUp.type !== "city_switch") return false;
  if (turn.parsedIntent.cuisine || turn.cartAction.type !== "none") return false;
  const nonMarkerTokens = turn.parsedIntent.foodTokens.filter(
    (tok) => !CITY_SWITCH_MARKER_TOKENS.has(tok.toLowerCase())
  );
  return nonMarkerTokens.length === 0;
}

export function routeTurn(
  turn: TurnAnalysis,
  flags: RouteContextFlags
): RouteDecision {
  const candidates: ScoredCandidate[] = [];
  const push = (
    route: GenieRouteKey,
    score: number,
    priorityTier: number,
    reason: string
  ) => {
    candidates.push({ route, score: Math.max(0, Math.min(1, score)), priorityTier, reason });
  };

  const pendingAction = turn.state.pendingTx.pendingAction;
  const hasPendingTx = Boolean(pendingAction);

  // --- Tier 100: Safety, explicit coordinate updates, overrides, and active pending confirmations ---
  if (turn.deliveryLocationCmd.matched) {
    push("delivery_location", 0.99, 100, "Explicit delivery coordinate command.");
  }
  if (
    pendingAction === "clarify_allergen_classification" ||
    pendingAction === "confirm_allergen_override" ||
    turn.overrideCmd.matched
  ) {
    push("allergen_override", 0.98, 100, "Allergen override or pending classification.");
  }
  if (
    hasPendingTx &&
    (pendingAction === "confirm_clear_cart" ||
      pendingAction === "confirm_diet_change" ||
      pendingAction === "confirm_favorite_add" ||
      pendingAction === "confirm_save_favorite" ||
      pendingAction === "choose_favorite_dish" ||
      pendingAction === "confirm_order" ||
      pendingAction === "confirm_high_value_order") &&
    (turn.isAffirmative ||
      turn.isNegative ||
      turn.isFavoriteConfirm ||
      turn.isFavoriteDecline ||
      pendingAction === "choose_favorite_dish")
  ) {
    push("pending_tx_response", 0.97, 100, `Response to pending action '${pendingAction}'.`);
  }

  // --- Tier 90: Recipient corrections & self blocked-allergen safety block ---
  if (turn.isStandaloneSelfSwitch) {
    push("recipient_self_switch", 0.96, 90, "Standalone switch back to self recipient.");
  }
  const hasSelfAllergenConflict =
    !flags.isForOther &&
    turn.parsedIntent.includedAllergens.length > 0 &&
    turn.parsedIntent.includedAllergens.some((a) =>
      flags.effectiveBlockedAllergens.includes(a)
    );
  if (hasSelfAllergenConflict) {
    push(
      "allergen_profile_block",
      0.96,
      90,
      "Positive allergen request conflicts with authenticated user's blocked profile allergens."
    );
  }

  // --- Tier 80: Explicit user commands ---
  if (turn.requestedDietChange) {
    push("diet_change", 0.93, 80, "Explicit dietary preference update request.");
  }
  if (turn.isFavoriteCart) {
    push("favorite_action", 0.94, 80, "Explicit favourite/usual food cart request.");
  }
  if (turn.favoriteDeclaration.matched) {
    push("favorite_declare", 0.93, 80, "Explicit favourite food declaration.");
  }
  if (turn.orderHistoryQuery.matched) {
    push("order_history", 0.94, 80, "Temporal/personal order-history query.");
  }
  if (turn.cartAction.type === "clear_cart") {
    push("clear_cart", 0.95, 80, "Explicit clear-cart intent.");
  }
  if (turn.nlu.intent === "clear_filters") {
    push("clear_filters", 0.94, 80, "Explicit clear-filters command.");
  }
  if (turn.isTrackIntent) {
    push("track_order", 0.94, 80, "Order tracking request.");
  }
  if (turn.nlu.intent === "cancel_order") {
    push("cancel_order", 0.94, 80, "Explicit order cancellation with order ID.");
  }
  if (turn.isOrderPreviewIntent) {
    push("preview_order", 0.93, 80, "Order preview / checkout intent.");
  }
  if (turn.nlu.intent === "view_cart") {
    push("view_cart", 0.92, 80, "View cart request.");
  }

  // --- Tier 70: Explicit contextual follow-ups ---
  if (isPureCitySwitchFollowUp(turn)) {
    push(
      "follow_up_city_switch",
      0.9,
      70,
      `City switch follow-up to ${turn.followUp.type === "city_switch" ? turn.followUp.city : ""}.`
    );
  }
  if (
    turn.followUp.type === "reject_last" &&
    (turn.state.lastResults.lastDishIds?.length || 0) > 0
  ) {
    push("follow_up_reject_last", 0.9, 70, "Reject last shown dish follow-up.");
  }
  if (
    turn.followUp.type === "that_restaurant" &&
    (turn.state.lastResults.lastRestaurantIds?.length ||
      turn.state.lastResults.activeRestaurantId)
  ) {
    push("follow_up_that_restaurant", 0.89, 70, "Reference to previously shown restaurant.");
  }
  if (
    turn.followUp.type === "cheaper" &&
    (turn.state.searchFrame.foodQuery ||
      turn.state.searchFrame.cuisine ||
      turn.state.searchFrame.includedAllergens?.length ||
      turn.state.lastResults.lastDishIds?.length)
  ) {
    push("follow_up_cheaper", 0.88, 70, "Cheaper option follow-up.");
  }

  // --- Tier 60: Clarifications, categories, healthy, location ---
  if (
    turn.parsedIntent.ingredientQuery &&
    (turn.parsedIntent.ingredientQuery === "cheese" ||
      turn.parsedIntent.ingredientQuery === "milk") &&
    turn.parsedIntent.foodTokens.filter((t) => t !== "cheese" && t !== "milk").length === 0
  ) {
    push(
      "ingredient_clarify",
      0.9,
      60,
      `Unverified ingredient '${turn.parsedIntent.ingredientQuery}' requires dataset-limitation note.`
    );
  }
  if (turn.isDairyCategory) {
    push("dairy_category_clarify", 0.9, 60, "Ambiguous positive dairy-category request.");
  }
  if (
    flags.isForOther &&
    turn.nlu.intent === "clarify" &&
    turn.nlu.clarificationQuestion &&
    turn.recipient.mentioned
  ) {
    push("friend_broad_clarify", 0.88, 60, "Broad suggestion request for friend.");
  }
  if (
    turn.isHealthy &&
    turn.cartAction.type === "none" &&
    turn.parsedIntent.foodTokens.length === 0
  ) {
    push("healthy_food", 0.9, 60, "Healthy food recommendation request.");
  }
  if (turn.nlu.ambiguities.length > 0 && !turn.requestedDietChange) {
    push("spell_ambiguity_clarify", 0.87, 60, "Ambiguous spelling match requires clarification.");
  }
  if (turn.nlu.intent === "restaurant_location") {
    push("restaurant_location", 0.91, 60, "Restaurant geolocation/map request.");
  }

  // --- Tier 50: Cart ops & restaurant discovery ---
  if (
    turn.cartAction.type === "add_dish" ||
    turn.cartAction.type === "update_quantity" ||
    turn.cartAction.type === "remove_item" ||
    turn.cartAction.type === "replace_item"
  ) {
    push("cart_action", turn.nlu.confidence, 50, `Cart action '${turn.cartAction.type}'.`);
  }
  if (turn.nlu.intent === "discover_restaurants" || turn.restaurantRating.isRestaurantRatingIntent) {
    push("discover_restaurants", 0.89, 50, "Restaurant discovery / rating filter.");
  }

  // --- Tier 40: Food discovery ---
  if (turn.nlu.intent === "discover_food") {
    push("discover_food", turn.nlu.confidence, 40, "Food / dish / allergen discovery.");
  }

  // --- Tier 10: Fallback clarification ---
  if (candidates.length === 0) {
    return {
      route: "clarify_ambiguous",
      confidence: turn.nlu.confidence,
      score: 0.35,
      reason: "No high-confidence intent matched.",
      candidates: [],
      isAmbiguous: true,
      clarificationQuestion:
        turn.nlu.clarificationQuestion ||
        "Could you clarify what dish, cuisine, restaurant, or order action you'd like?",
    };
  }

  // Deterministic ranking: score DESC, then priorityTier DESC, then route name ASC.
  candidates.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score;
    if (b.priorityTier !== a.priorityTier) return b.priorityTier - a.priorityTier;
    return a.route.localeCompare(b.route);
  });

  const best = candidates[0];
  const runnerUp = candidates[1];

  // If below minimum confidence threshold -> ask clarification safely.
  if (best.score < MIN_ROUTE_CONFIDENCE) {
    return {
      route: "clarify_ambiguous",
      confidence: best.score,
      score: best.score,
      reason: `Top candidate '${best.route}' below minimum confidence ${MIN_ROUTE_CONFIDENCE}.`,
      candidates,
      isAmbiguous: true,
      clarificationQuestion:
        "I'm not fully sure what you meant — would you like to search for food, view restaurants, check your cart, or track an order?",
    };
  }

  // If top two candidates are nearly tied AND share the same priority tier -> ask clarification!
  if (
    runnerUp &&
    best.priorityTier === runnerUp.priorityTier &&
    best.score - runnerUp.score < AMBIGUITY_MARGIN
  ) {
    return {
      route: "clarify_ambiguous",
      confidence: best.score,
      score: best.score,
      reason: `Tie between '${best.route}' (${best.score.toFixed(2)}) and '${runnerUp.route}' (${runnerUp.score.toFixed(2)}) at tier ${best.priorityTier}.`,
      candidates,
      isAmbiguous: true,
      clarificationQuestion: `Did you want me to **${best.route.replace(/_/g, " ")}** or **${runnerUp.route.replace(/_/g, " ")}**?`,
    };
  }

  return {
    route: best.route,
    confidence: best.score,
    score: best.score,
    reason: best.reason,
    candidates,
    isAmbiguous: false,
  };
}
