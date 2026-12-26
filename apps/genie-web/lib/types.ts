export type DietPreference = "veg" | "nonveg" | "jain" | "eggetarian";

export interface FavoriteFood {
  dish_id?: string | null;
  restaurant_id?: string | null;
  name: string;
  saved_at?: string;
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  address: string;
  city: string;
  delivery_lat?: number | null;
  delivery_lng?: number | null;
  diet: DietPreference;
  allergens: string[];
  allergen_classifications?: Record<string, "allergy" | "preference">;
  budget: number;
  favorite_food?: FavoriteFood | null;
  is_eval: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface Restaurant {
  _id?: string;
  id: string;
  name: string;
  city: string;
  cuisine: string;
  address?: string;
  description?: string;
  lat: number;
  lng: number;
  rating?: number;
  open_hours?: string;
  is_open: boolean;
  price_band?: number;
  distance_km?: number;
  prep_minutes?: number;
  travel_minutes?: number | null;
  estimated_eta_minutes?: number | null;
  delivery_speed_kmh?: number;
  delivery_available?: boolean;
  eta_unavailable_reason?: string;
  allergenStatus?: "clear" | "conflict" | "unknown";
}

export interface Dish {
  _id?: string;
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level?: number;
  allergens: string[];
  ingredients?: string[];
  price: number;
  prep_minutes?: number;
  rating?: number;
  restaurantName?: string;
  cuisine?: string;
  distance_km?: number;
  travel_minutes?: number | null;
  estimated_eta_minutes?: number | null;
  delivery_speed_kmh?: number;
  delivery_available?: boolean;
  eta_unavailable_reason?: string;
  allergenStatus?: "clear" | "conflict" | "unknown";
  ingredientStatus?: "clear" | "conflict" | "unknown";
  veganStatus?: "unverified" | "not_vegan";
}

export interface CartItem {
  dish_id: string;
  restaurant_id: string;
  name: string;
  price: number;
  quantity: number;
}

export interface Cart {
  user_id: string;
  items: CartItem[];
}

export interface OrderPreview {
  success: boolean;
  message: string;
  confirmation_id: string;
  items: CartItem[];
  total_amount: number;
  delivery_address: string;
  expires_in_seconds: number;
  createdAtMs: number;
  requires_extra_confirmation?: boolean;
  extra_confirmation_threshold?: number;
  delivery_lat?: number;
  delivery_lng?: number;
  distance_km?: number;
  prep_minutes?: number;
  travel_minutes?: number | null;
  estimated_eta_minutes?: number | null;
  delivery_speed_kmh?: number;
  delivery_available?: boolean;
  eta_unavailable_reason?: string;
  allergenStatus?: "clear" | "conflict" | "unknown";
}

export type OrderStatus =
  | "placed"
  | "accepted"
  | "preparing"
  | "out_for_delivery"
  | "delivered"
  | "cancelled";

export interface Order {
  _id: string;
  user_id: string;
  items: CartItem[];
  total_amount: number;
  status: OrderStatus;
  delivery_address: string;
  delivery_lat?: number;
  delivery_lng?: number;
  distance_km?: number;
  prep_minutes?: number;
  travel_minutes?: number | null;
  estimated_eta_minutes?: number | null;
  estimated_delivery_at?: string | null;
  placed_at?: string | null;
  accepted_at?: string | null;
  preparing_at?: string | null;
  out_for_delivery_at?: string | null;
  delivered_at?: string | null;
  cancelled_at?: string | null;
  scheduled_transitions?: {
    accepted_at?: string | null;
    preparing_at?: string | null;
    out_for_delivery_at?: string | null;
    delivered_at?: string | null;
  } | null;
  status_history?: Array<{ status: OrderStatus; at: string }>;
  delivery_speed_kmh?: number;
  delivery_available?: boolean;
  eta_unavailable_reason?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ToolTrace {
  step: number;
  tool: string;
  args: Record<string, unknown>;
  status: "running" | "ok" | "error";
  durationMs?: number;
  summary?: string;
}

export type PendingGenieAction =
  | "choose_alternative_city"
  | "choose_dish_to_add"
  | "choose_cart_item"
  | "choose_replacement"
  | "clarify_request"
  | "confirm_clear_cart"
  | "confirm_diet_change"
  | "clarify_allergen_classification"
  | "confirm_allergen_override"
  | "confirm_order"
  | "confirm_high_value_order"
  | "confirm_favorite_add"
  | "confirm_save_favorite"
  | "choose_favorite_dish"
  | "provide_address";

export interface TemporaryAllergenOverrideState {
  overrideId?: string;
  allowedAllergens: string[];
  expiresAt: string;
}

export interface ConversationContext {
  foodQuery?: string;
  foodTokens?: string[];
  variant?: string;
  spiceLevel?: number;
  minSpiceLevel?: number;
  maxSpiceLevel?: number;
  minRating?: number;
  city?: string;
  cuisine?: string;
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
  activeRestaurantId?: string;
  lastDishIds?: string[];
  lastRestaurantIds?: string[];
  lastCartDishId?: string;
  replaceTargetDishId?: string;
  pendingQuantity?: number;
  pendingCartAction?: "update_quantity" | "remove_item" | "replace_item" | null;
  pendingConfirmationId?: string;
  pendingConfirmationAmount?: number;
  pendingClearCartConfirmationId?: string;
  pendingDietChange?: DietPreference;
  pendingOverrideAllergens?: string[];
  tempAllergenOverride?: TemporaryAllergenOverrideState | null;
  pendingAction?: PendingGenieAction | null;
  pendingQuestion?: string | null;
  pendingFavoriteDish?: {
    dishId: string;
    name: string;
    restaurantId: string;
    restaurantName: string;
    city: string;
    price: number;
    quantity: number;
    source: "saved_favorite" | "most_frequent";
  } | null;
  pendingFavoriteChoices?: Array<{
    dishId: string;
    name: string;
    restaurantId: string;
    restaurantName: string;
    city: string;
    price: number;
    orderCount: number;
    eligible: boolean;
    reason?: string;
  }> | null;
  pendingFavoriteToSave?: {
    dishId?: string | null;
    restaurantId?: string | null;
    name: string;
  } | null;
  recipient?: "self" | "other";
  recipientLabel?: string | null;
  lastSearchKind?: "dishes" | "restaurants" | null;
  restaurantRatingFilter?: {
    op: "gt" | "gte" | "lt" | "lte" | "eq";
    value: number;
  } | null;
  restaurantSortTopRated?: boolean;
  rejectedDishIds?: string[];
  suggestedCities?: string[];
}

export interface ChatHistoryTurn {
  role: "user" | "assistant";
  content: string;
}

export interface RestaurantLocationData {
  restaurantId: string;
  restaurantName: string;
  city: string;
  address?: string;
  hasValidCoords: boolean;
  lat?: number;
  lng?: number;
  userLat?: number;
  userLng?: number;
  straightLineDistanceKm?: number;
}

export interface GenieMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  toolTraces?: ToolTrace[];
  dishes?: Dish[];
  restaurants?: Restaurant[];
  location?: RestaurantLocationData | null;
  cartUpdated?: boolean;
  cartItems?: CartItem[];
  preview?: OrderPreview | null;
  order?: Order | null;
  suggestedCities?: string[];
  isStreaming?: boolean;
}
