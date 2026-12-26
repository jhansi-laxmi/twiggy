import type {
  ConversationContext,
  DietPreference,
  PendingGenieAction,
  TemporaryAllergenOverrideState,
} from "../types";

export interface SearchFrame {
  city?: string;
  cuisine?: string;
  foodQuery?: string;
  foodTokens?: string[];
  variant?: string;
  spiceLevel?: number;
  minSpiceLevel?: number;
  maxSpiceLevel?: number;
  minRating?: number;
  maxPrice?: number;
  maxDistanceKm?: number;
  maxEtaMinutes?: number;
  wantsVeg?: boolean;
  wantsVegan?: boolean;
  wantsJain?: boolean;
  wantsNonVeg?: boolean;
  wantsEggetarian?: boolean;
  wantsSpicy?: boolean;
  excludedAllergens?: string[];
  includedAllergens?: string[];
  ingredientQuery?: string | null;
  excludedIngredients?: string[];
  lastSearchKind?: "dishes" | "restaurants" | null;
  restaurantRatingFilter?: {
    op: "gt" | "gte" | "lt" | "lte" | "eq";
    value: number;
  } | null;
  restaurantSortTopRated?: boolean;
  rejectedDishIds?: string[];
}

export interface RecipientFrame {
  recipient: "self" | "other";
  recipientLabel: string | null;
}

export interface PendingTxFrame {
  pendingAction?: PendingGenieAction | null;
  pendingQuestion?: string | null;
  pendingQuantity?: number;
  pendingCartAction?: "update_quantity" | "remove_item" | "replace_item" | null;
  pendingConfirmationId?: string;
  pendingConfirmationAmount?: number;
  pendingClearCartConfirmationId?: string;
  pendingDietChange?: DietPreference;
  pendingOverrideAllergens?: string[];
  tempAllergenOverride?: TemporaryAllergenOverrideState | null;
  pendingFavoriteDish?: ConversationContext["pendingFavoriteDish"];
  pendingFavoriteChoices?: ConversationContext["pendingFavoriteChoices"];
  pendingFavoriteToSave?: ConversationContext["pendingFavoriteToSave"];
  replaceTargetDishId?: string;
}

export interface LastResultsFrame {
  activeRestaurantId?: string;
  lastDishIds?: string[];
  lastRestaurantIds?: string[];
  lastCartDishId?: string;
  suggestedCities?: string[];
}

export interface GenieSessionState {
  searchFrame: SearchFrame;
  recipientFrame: RecipientFrame;
  pendingTx: PendingTxFrame;
  lastResults: LastResultsFrame;
}

/**
 * Losslessly partitions the flat backward-compatible ConversationContext
 * into four isolated frames (`searchFrame`, `recipientFrame`, `pendingTx`, `lastResults`).
 */
export function splitConversationContext(
  flat?: ConversationContext | null
): GenieSessionState {
  const c = flat || {};
  return {
    searchFrame: {
      city: c.city,
      cuisine: c.cuisine,
      foodQuery: c.foodQuery,
      foodTokens: c.foodTokens,
      variant: c.variant,
      spiceLevel: c.spiceLevel,
      minSpiceLevel: c.minSpiceLevel,
      maxSpiceLevel: c.maxSpiceLevel,
      minRating: c.minRating,
      maxPrice: c.maxPrice,
      maxDistanceKm: c.maxDistanceKm,
      maxEtaMinutes: c.maxEtaMinutes,
      wantsVeg: c.wantsVeg,
      wantsVegan: c.wantsVegan,
      wantsJain: c.wantsJain,
      wantsNonVeg: c.wantsNonVeg,
      wantsEggetarian: c.wantsEggetarian,
      wantsSpicy: c.wantsSpicy,
      excludedAllergens: c.excludedAllergens,
      includedAllergens: c.includedAllergens,
      ingredientQuery: c.ingredientQuery,
      excludedIngredients: c.excludedIngredients,
      lastSearchKind: c.lastSearchKind,
      restaurantRatingFilter: c.restaurantRatingFilter,
      restaurantSortTopRated: c.restaurantSortTopRated,
      rejectedDishIds: c.rejectedDishIds,
    },
    recipientFrame: {
      recipient: c.recipient || "self",
      recipientLabel: c.recipient === "other" ? c.recipientLabel || "friend" : null,
    },
    pendingTx: {
      pendingAction: c.pendingAction,
      pendingQuestion: c.pendingQuestion,
      pendingQuantity: c.pendingQuantity,
      pendingCartAction: c.pendingCartAction,
      pendingConfirmationId: c.pendingConfirmationId,
      pendingConfirmationAmount: c.pendingConfirmationAmount,
      pendingClearCartConfirmationId: c.pendingClearCartConfirmationId,
      pendingDietChange: c.pendingDietChange,
      pendingOverrideAllergens: c.pendingOverrideAllergens,
      tempAllergenOverride: c.tempAllergenOverride,
      pendingFavoriteDish: c.pendingFavoriteDish,
      pendingFavoriteChoices: c.pendingFavoriteChoices,
      pendingFavoriteToSave: c.pendingFavoriteToSave,
      replaceTargetDishId: c.replaceTargetDishId,
    },
    lastResults: {
      activeRestaurantId: c.activeRestaurantId,
      lastDishIds: c.lastDishIds,
      lastRestaurantIds: c.lastRestaurantIds,
      lastCartDishId: c.lastCartDishId,
      suggestedCities: c.suggestedCities,
    },
  };
}

/**
 * Re-assembles the isolated frames back into the flat backward-compatible
 * ConversationContext used by localStorage (v1) and existing handlers.
 */
export function flattenSessionState(state: GenieSessionState): ConversationContext {
  return {
    ...state.searchFrame,
    recipient: state.recipientFrame.recipient,
    recipientLabel: state.recipientFrame.recipientLabel,
    ...state.pendingTx,
    ...state.lastResults,
  };
}

/**
 * Clears ONLY pending transaction state (preserving active search, recipient & results).
 */
export function invalidatePendingTx(state: GenieSessionState): GenieSessionState {
  return {
    ...state,
    pendingTx: {
      pendingAction: null,
      pendingQuestion: null,
      pendingCartAction: null,
      pendingQuantity: undefined,
      pendingConfirmationId: undefined,
      pendingConfirmationAmount: undefined,
      pendingClearCartConfirmationId: undefined,
      pendingDietChange: undefined,
      pendingOverrideAllergens: undefined,
      tempAllergenOverride: state.pendingTx.tempAllergenOverride,
      pendingFavoriteDish: null,
      pendingFavoriteChoices: null,
      pendingFavoriteToSave: null,
      replaceTargetDishId: undefined,
    },
  };
}

/**
 * Switches delivery city cleanly:
 * - Preserves food/diet/allergen search filters and recipientFrame
 * - Clears stale activeRestaurantId, old city's dish/restaurant results, rejectedDishIds, and pendingTx
 */
export function applyCitySwitchToState(
  state: GenieSessionState,
  nextCity: string
): GenieSessionState {
  return invalidatePendingTx({
    ...state,
    searchFrame: {
      ...state.searchFrame,
      city: nextCity,
      rejectedDishIds: undefined,
    },
    lastResults: {
      ...state.lastResults,
      activeRestaurantId: undefined,
      lastDishIds: [],
      lastRestaurantIds: [],
      suggestedCities: [],
    },
  });
}

/**
 * Switches recipient cleanly (`self` <-> `other`):
 * - Clears old recipient's diet/allergen flags & pendingTx so ZERO preferences leak
 * - Preserves city when valid
 */
export function applyRecipientSwitchToState(
  state: GenieSessionState,
  nextRecipient: "self" | "other",
  recipientLabel: string | null = null
): GenieSessionState {
  return invalidatePendingTx({
    searchFrame: {
      city: state.searchFrame.city,
    },
    recipientFrame: {
      recipient: nextRecipient,
      recipientLabel: nextRecipient === "other" ? recipientLabel || "friend" : null,
    },
    pendingTx: state.pendingTx,
    lastResults: {
      activeRestaurantId: undefined,
      lastDishIds: [],
      lastRestaurantIds: [],
      lastCartDishId: state.lastResults.lastCartDishId,
      suggestedCities: [],
    },
  });
}

/**
 * Records a rejected dish ID ("not that one") without clearing unrelated search filters.
 */
export function rejectShownDish(
  state: GenieSessionState,
  dishId: string
): GenieSessionState {
  const prevRejected = state.searchFrame.rejectedDishIds || [];
  const nextRejected = [...new Set([...prevRejected, dishId])];
  return invalidatePendingTx({
    ...state,
    searchFrame: {
      ...state.searchFrame,
      rejectedDishIds: nextRejected,
    },
  });
}
