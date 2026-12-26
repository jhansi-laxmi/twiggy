import type {
  Cart,
  DietPreference,
  Dish,
  Order,
  OrderPreview,
  Restaurant,
  UserProfile,
} from "./types";

export const COMMERCE_API_URL = (
  process.env.NEXT_PUBLIC_COMMERCE_API_URL || "http://localhost:5000"
).replace(/\/+$/, "");

async function request<T>(
  path: string,
  init?: RequestInit,
  token?: string | null
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...((init?.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${COMMERCE_API_URL}${path}`, {
    ...init,
    headers,
    cache: "no-store",
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      (data as { message?: string }).message ||
      `Commerce API error (${res.status})`;
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

// --- Authentication & Profile ---

export async function registerUser(params: {
  name: string;
  email: string;
  password: string;
  address?: string;
  city?: string;
  diet?: DietPreference;
  allergens?: string[];
  budget?: number;
}): Promise<{ token: string; user: UserProfile }> {
  return request<{ success: boolean; token: string; user: UserProfile }>(
    "/api/auth/register",
    {
      method: "POST",
      body: JSON.stringify(params),
    }
  );
}

export async function loginUser(params: {
  email: string;
  password: string;
}): Promise<{ token: string; user: UserProfile }> {
  return request<{ success: boolean; token: string; user: UserProfile }>(
    "/api/auth/login",
    {
      method: "POST",
      body: JSON.stringify(params),
    }
  );
}

export async function fetchProfile(token: string): Promise<UserProfile> {
  const res = await request<{ success: boolean; user: UserProfile }>(
    "/api/auth/me",
    undefined,
    token
  );
  return res.user;
}

export async function updateUserProfile(
  token: string,
  updates: Partial<{
    name: string;
    address: string;
    city: string;
    diet: DietPreference;
    allergens: string[];
    budget: number;
  }>
): Promise<UserProfile> {
  const res = await request<{ success: boolean; user: UserProfile }>(
    "/api/auth/me",
    {
      method: "PATCH",
      body: JSON.stringify(updates),
    },
    token
  );
  return res.user;
}

// --- Public Catalog ---

export async function fetchRestaurants(params?: {
  city?: string;
  cuisine?: string;
  lat?: number;
  lng?: number;
  max_distance_km?: number;
  max_eta_minutes?: number;
}): Promise<{ count: number; restaurants: Restaurant[] }> {
  const qs = new URLSearchParams();
  if (params?.city && params.city !== "All") qs.set("city", params.city);
  if (params?.cuisine && params.cuisine !== "All") qs.set("cuisine", params.cuisine);
  if (typeof params?.lat === "number" && typeof params?.lng === "number") {
    qs.set("lat", String(params.lat));
    qs.set("lng", String(params.lng));
  }
  if (typeof params?.max_distance_km === "number") {
    qs.set("max_distance_km", String(params.max_distance_km));
  }
  if (typeof params?.max_eta_minutes === "number") {
    qs.set("max_eta_minutes", String(params.max_eta_minutes));
  }
  const query = qs.toString() ? `?${qs.toString()}` : "";
  return request<{ success: boolean; count: number; restaurants: Restaurant[] }>(
    `/api/restaurants${query}`
  );
}

export async function fetchRestaurantMenu(
  restaurantId: string,
  params?: {
    lat?: number;
    lng?: number;
    max_distance_km?: number;
    max_eta_minutes?: number;
  }
): Promise<{
  restaurant: string;
  count: number;
  dishes: Dish[];
  delivery_estimate?: {
    distance_km: number;
    prep_minutes: number;
    travel_minutes: number;
    estimated_eta_minutes: number;
    delivery_speed_kmh: number;
  } | null;
}> {
  const qs = new URLSearchParams();
  if (typeof params?.lat === "number" && typeof params?.lng === "number") {
    qs.set("lat", String(params.lat));
    qs.set("lng", String(params.lng));
  }
  if (typeof params?.max_distance_km === "number") {
    qs.set("max_distance_km", String(params.max_distance_km));
  }
  if (typeof params?.max_eta_minutes === "number") {
    qs.set("max_eta_minutes", String(params.max_eta_minutes));
  }
  const query = qs.toString() ? `?${qs.toString()}` : "";
  return request<{
    success: boolean;
    restaurant: string;
    count: number;
    dishes: Dish[];
    delivery_estimate?: {
      distance_km: number;
      prep_minutes: number;
      travel_minutes: number;
      estimated_eta_minutes: number;
      delivery_speed_kmh: number;
    } | null;
  }>(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu${query}`);
}

// --- Protected Cart & Order Operations ---

export async function fetchCart(userId: string, token: string): Promise<Cart> {
  const res = await request<{ success: boolean; cart: Cart }>(
    `/api/cart/${encodeURIComponent(userId)}`,
    undefined,
    token
  );
  return res.cart || { user_id: userId, items: [] };
}

export async function addDishToCart(
  params: {
    user_id: string;
    dish_id: string;
    quantity?: number;
  },
  token: string
): Promise<{ message: string; cart: Cart; safety_warnings?: string[] }> {
  return request<{
    success: boolean;
    message: string;
    cart: Cart;
    safety_warnings?: string[];
  }>(
    "/api/cart/add",
    {
      method: "POST",
      body: JSON.stringify({
        dish_id: params.dish_id,
        quantity: params.quantity ?? 1,
      }),
    },
    token
  );
}

export async function removeDishFromCart(
  params: {
    user_id: string;
    dish_id: string;
  },
  token: string
): Promise<{
  success: boolean;
  message: string;
  cart: Cart;
  item_count: number;
  total_amount: number;
}> {
  return request<{
    success: boolean;
    message: string;
    cart: Cart;
    item_count: number;
    total_amount: number;
  }>(
    `/api/cart/${encodeURIComponent(params.user_id)}/${encodeURIComponent(params.dish_id)}`,
    {
      method: "DELETE",
    },
    token
  );
}

export async function requestOrderPreview(
  params: {
    user_id: string;
    delivery_address: string;
    delivery_lat?: number;
    delivery_lng?: number;
  },
  token: string
): Promise<OrderPreview> {
  const res = await request<Omit<OrderPreview, "createdAtMs">>(
    "/api/orders/preview",
    {
      method: "POST",
      body: JSON.stringify({
        delivery_address: params.delivery_address,
        ...(typeof params.delivery_lat === "number" && typeof params.delivery_lng === "number"
          ? { delivery_lat: params.delivery_lat, delivery_lng: params.delivery_lng }
          : {}),
      }),
    },
    token
  );
  return { ...res, createdAtMs: Date.now() };
}

export async function confirmHighValueOrder(
  params: {
    user_id: string;
    confirmation_id: string;
    approved_amount: number;
  },
  token: string
): Promise<{
  success: boolean;
  message: string;
  confirmation_id: string;
  extra_confirmation_token: string;
  approved_amount: number;
  expires_in_seconds: number;
}> {
  return request<{
    success: boolean;
    message: string;
    confirmation_id: string;
    extra_confirmation_token: string;
    approved_amount: number;
    expires_in_seconds: number;
  }>(
    "/api/orders/confirm-high-value",
    {
      method: "POST",
      body: JSON.stringify({
        confirmation_id: params.confirmation_id,
        approved_amount: params.approved_amount,
      }),
    },
    token
  );
}

export async function placeConfirmedOrder(
  params: {
    user_id: string;
    confirmation_id: string;
    delivery_address: string;
    extra_confirmation_token?: string;
    delivery_lat?: number;
    delivery_lng?: number;
  },
  token: string
): Promise<{ message: string; order: Order }> {
  return request<{ success: boolean; message: string; order: Order }>(
    "/api/orders/place",
    {
      method: "POST",
      body: JSON.stringify({
        confirmation_id: params.confirmation_id,
        delivery_address: params.delivery_address,
        ...(params.extra_confirmation_token
          ? { extra_confirmation_token: params.extra_confirmation_token }
          : {}),
        ...(typeof params.delivery_lat === "number" && typeof params.delivery_lng === "number"
          ? { delivery_lat: params.delivery_lat, delivery_lng: params.delivery_lng }
          : {}),
      }),
    },
    token
  );
}

export async function fetchUserOrders(userId: string, token: string): Promise<Order[]> {
  const res = await request<{ success: boolean; count: number; orders: Order[] }>(
    `/api/orders/user/${encodeURIComponent(userId)}`,
    undefined,
    token
  );
  return res.orders || [];
}

export async function trackOrderById(orderId: string, token: string): Promise<Order> {
  const res = await request<{ success: boolean; order: Order }>(
    `/api/orders/track/${encodeURIComponent(orderId)}`,
    undefined,
    token
  );
  return res.order;
}

export async function cancelUserOrder(
  params: {
    orderId: string;
    user_id: string;
  },
  token: string
): Promise<{ message: string; order: Order }> {
  return request<{ success: boolean; message: string; order: Order }>(
    `/api/orders/cancel/${encodeURIComponent(params.orderId)}`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
    token
  );
}
