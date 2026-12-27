"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import {
  addDishToCart,
  cancelUserOrder,
  confirmHighValueOrder,
  fetchCart,
  fetchProfile,
  fetchUserOrders,
  loginUser,
  placeConfirmedOrder,
  registerUser,
  removeDishFromCart,
  requestOrderPreview,
  updateUserProfile,
} from "@/lib/commerceApi";
import {
  parseCustomerCoordinates,
  type CustomerCoordinates,
} from "@/lib/deliveryEta";
import type { GeocodedAddress } from "@/lib/geocoding";
import { sortOrdersByCreatedAtDesc } from "@/lib/orderTracking";
import type {
  Cart,
  DietPreference,
  Order,
  OrderPreview,
  UserProfile,
} from "@/lib/types";

const TOKEN_KEY = "twiggy_auth_token";
const CITY_KEY = "twiggy_city";
const ADDRESS_KEY = "twiggy_address";
const COORDS_KEY = "twiggy_coords";
const ADDRESS_CONFIRMED_KEY = "twiggy_address_confirmed";

interface Toast {
  id: number;
  message: string;
  tone: "ok" | "error";
}

interface TwiggyContextValue {
  userId: string;
  setUserId: (id: string) => void;
  user: UserProfile | null;
  authToken: string | null;
  authOpen: boolean;
  setAuthOpen: (open: boolean) => void;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (params: {
    name: string;
    email: string;
    password: string;
    address?: string;
    city?: string;
    diet?: DietPreference;
    allergens?: string[];
    budget?: number;
  }) => Promise<void>;
  signOut: () => void;
  updateProfile: (
    updates: Partial<{
      name: string;
      address: string;
      city: string;
      diet: DietPreference;
      allergens: string[];
      budget: number;
    }>
  ) => Promise<void>;
  city: string;
  setCity: (city: string) => void;
  deliveryAddress: string;
  setDeliveryAddress: (addr: string) => void;
  addressConfirmed: boolean;
  pendingAddresses: GeocodedAddress[];
  geocoding: boolean;
  geocodeError: string | null;
  resolveAddress: (query: string) => Promise<boolean>;
  confirmResolvedAddress: (candidate: GeocodedAddress) => void;
  editAddress: () => void;
  customerCoords: CustomerCoordinates | null;
  coordsError: string | null;
  locating: boolean;
  setCustomerCoords: (rawLat: unknown, rawLng: unknown) => boolean;
  clearCustomerCoords: () => void;
  locateCustomer: () => void;
  cart: Cart;
  cartCount: number;
  cartTotal: number;
  cartOpen: boolean;
  setCartOpen: (open: boolean) => void;
  genieOpen: boolean;
  setGenieOpen: (open: boolean) => void;
  preview: OrderPreview | null;
  setPreview: (p: OrderPreview | null) => void;
  orders: Order[];
  busy: boolean;
  removingDishId: string | null;
  cartError: string | null;
  setCartError: (err: string | null) => void;
  toast: Toast | null;
  showToast: (message: string, tone?: "ok" | "error") => void;
  refreshCart: () => Promise<void>;
  addToCart: (dishId: string, quantity?: number, openDrawer?: boolean) => Promise<void>;
  removeFromCart: (dishId: string, dishName?: string) => Promise<boolean>;
  refreshOrders: () => Promise<void>;
  createPreview: () => Promise<OrderPreview | null>;
  confirmOrder: (
    confirmationId: string,
    options?: { requiresExtraConfirmation?: boolean; approvedAmount?: number }
  ) => Promise<Order | null>;
  cancelOrder: (orderId: string) => Promise<void>;
}

const TwiggyContext = createContext<TwiggyContextValue | null>(null);

export function TwiggyProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const userId = user?.id || "";
  const [city, setCityState] = useState("Bengaluru");
  const [deliveryAddress, setDeliveryAddressState] = useState("");
  const [addressConfirmed, setAddressConfirmed] = useState(false);
  const [pendingAddresses, setPendingAddresses] = useState<GeocodedAddress[]>([]);
  const [geocoding, setGeocoding] = useState(false);
  const [geocodeError, setGeocodeError] = useState<string | null>(null);
  const [customerCoords, setCustomerCoordsState] = useState<CustomerCoordinates | null>(null);
  const [coordsError, setCoordsError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const [cart, setCart] = useState<Cart>({ user_id: "", items: [] });
  const [cartOpen, setCartOpenState] = useState(false);
  const [genieOpen, setGenieOpenState] = useState(false);

  const setCartOpen = useCallback((open: boolean) => {
    if (open) setGenieOpenState(false);
    setCartOpenState(open);
  }, []);

  const setGenieOpen = useCallback((open: boolean) => {
    if (open) setCartOpenState(false);
    setGenieOpenState(open);
  }, []);
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [busy, setBusy] = useState(false);
  const [removingDishId, setRemovingDishId] = useState<string | null>(null);
  const [cartError, setCartError] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      const savedToken = localStorage.getItem(TOKEN_KEY);
      const savedCity = localStorage.getItem(CITY_KEY);
      const savedAddr = localStorage.getItem(ADDRESS_KEY);
      const savedCoords = localStorage.getItem(COORDS_KEY);
      const savedConfirmed = localStorage.getItem(ADDRESS_CONFIRMED_KEY);
      if (savedCity) setCityState(savedCity);
      if (savedToken) {
        void fetchProfile(savedToken)
          .then((profile) => {
            setAuthToken(savedToken);
            setUser(profile);
            if (!savedCity && profile.city) setCityState(profile.city);
            if (!savedCoords) {
              const pCheck = parseCustomerCoordinates(
                profile.delivery_lat,
                profile.delivery_lng
              );
              if (pCheck.status === "valid") {
                setCustomerCoordsState(pCheck.coords);
              }
            }
          })
          .catch(() => {
            localStorage.removeItem(TOKEN_KEY);
            setAuthToken(null);
            setUser(null);
          });
      }
      if (savedAddr) setDeliveryAddressState(savedAddr);
      if (savedCoords) {
        try {
          const parsed = JSON.parse(savedCoords) as { lat?: unknown; lng?: unknown };
          const check = parseCustomerCoordinates(parsed.lat, parsed.lng);
          if (check.status === "valid") {
            setCustomerCoordsState(check.coords);
            if (savedConfirmed === "true" && savedAddr) {
              setAddressConfirmed(true);
            }
          } else {
            localStorage.removeItem(COORDS_KEY);
            localStorage.removeItem(ADDRESS_CONFIRMED_KEY);
          }
        } catch {
          localStorage.removeItem(COORDS_KEY);
          localStorage.removeItem(ADDRESS_CONFIRMED_KEY);
        }
      }
      setHydrated(true);
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  const showToast = useCallback((message: string, tone: "ok" | "error" = "ok") => {
    const id = Date.now();
    setToast({ id, message, tone });
    setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr));
    }, 3500);
  }, []);

  const setUserId = () => {
    // Identity comes strictly from the authenticated JWT profile; open auth modal instead.
    setAuthOpen(true);
  };

  const signIn = async (email: string, password: string) => {
    const res = await loginUser({ email, password });
    localStorage.setItem(TOKEN_KEY, res.token);
    setAuthToken(res.token);
    setUser(res.user);
    if (res.user.city) setCityState(res.user.city);
    setPreview(null);
    showToast(`Welcome back, ${res.user.name}`);
  };

  const signUp = async (params: {
    name: string;
    email: string;
    password: string;
    address?: string;
    city?: string;
    diet?: DietPreference;
    allergens?: string[];
    budget?: number;
  }) => {
    const res = await registerUser(params);
    localStorage.setItem(TOKEN_KEY, res.token);
    setAuthToken(res.token);
    setUser(res.user);
    if (res.user.city) setCityState(res.user.city);
    setPreview(null);
    showToast(`Account created for ${res.user.name}`);
  };

  const signOut = () => {
    localStorage.removeItem(TOKEN_KEY);
    setAuthToken(null);
    setUser(null);
    setCart({ user_id: "", items: [] });
    setOrders([]);
    setPreview(null);
    showToast("Signed out");
  };

  const updateProfile = async (
    updates: Partial<{
      name: string;
      address: string;
      city: string;
      diet: DietPreference;
      allergens: string[];
      budget: number;
    }>
  ) => {
    if (!authToken) throw new Error("Please sign in first.");
    const updated = await updateUserProfile(authToken, updates);
    setUser(updated);
    if (updated.city) setCityState(updated.city);
    setPreview(null);
    showToast("Profile preferences updated");
  };

  const setCity = (next: string) => {
    setCityState(next);
    localStorage.setItem(CITY_KEY, next);
  };

  const setDeliveryAddress = (addr: string) => {
    const changed = addr.trim() !== deliveryAddress.trim();
    setDeliveryAddressState(addr);
    setAddressConfirmed(false);
    setPendingAddresses([]);
    setGeocodeError(null);
    localStorage.setItem(ADDRESS_KEY, addr);
    localStorage.setItem(ADDRESS_CONFIRMED_KEY, "false");
    if (changed) {
      // Never leave stale coordinates from a previous address/city attached to a new address!
      setCustomerCoordsState(null);
      setCoordsError(null);
      localStorage.removeItem(COORDS_KEY);
    }
    setPreview(null);
  };

  const resolveAddress = async (query: string): Promise<boolean> => {
    const trimmed = query.trim();
    if (trimmed.length < 3) {
      const msg = "Please enter a more specific delivery address (at least 3 characters).";
      setGeocodeError(msg);
      showToast(msg, "error");
      return false;
    }
    setGeocoding(true);
    setGeocodeError(null);
    setPendingAddresses([]);
    try {
      const res = await fetch("/api/geocode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        message?: string;
        results?: GeocodedAddress[];
      };
      if (!res.ok || !data.results?.length) {
        const msg =
          data.message ||
          "Could not resolve coordinates for that address. Please refine it or enter coordinates manually.";
        setGeocodeError(msg);
        showToast(msg, "error");
        return false;
      }
      setPendingAddresses(data.results);
      return true;
    } catch {
      const msg = "Unable to reach the address lookup service. Please try again.";
      setGeocodeError(msg);
      showToast(msg, "error");
      return false;
    } finally {
      setGeocoding(false);
    }
  };

  const confirmResolvedAddress = (candidate: GeocodedAddress) => {
    const coords = { lat: candidate.lat, lng: candidate.lng };
    setDeliveryAddressState(candidate.display_name);
    setCustomerCoordsState(coords);
    setAddressConfirmed(true);
    setPendingAddresses([]);
    setGeocodeError(null);
    setCoordsError(null);
    localStorage.setItem(ADDRESS_KEY, candidate.display_name);
    localStorage.setItem(COORDS_KEY, JSON.stringify(coords));
    localStorage.setItem(ADDRESS_CONFIRMED_KEY, "true");
    setPreview(null);
    showToast("Delivery address confirmed");
  };

  const editAddress = () => {
    setAddressConfirmed(false);
    setPendingAddresses([]);
    setGeocodeError(null);
    localStorage.setItem(ADDRESS_CONFIRMED_KEY, "false");
    setPreview(null);
  };

  const setCustomerCoords = (rawLat: unknown, rawLng: unknown): boolean => {
    const check = parseCustomerCoordinates(rawLat, rawLng);
    if (check.status === "missing") {
      setCustomerCoordsState(null);
      setCoordsError(null);
      localStorage.removeItem(COORDS_KEY);
      setPreview(null);
      return true;
    }
    if (check.status === "invalid") {
      setCoordsError(check.message);
      showToast(check.message, "error");
      return false;
    }
    setCustomerCoordsState(check.coords);
    setCoordsError(null);
    localStorage.setItem(COORDS_KEY, JSON.stringify(check.coords));
    setPreview(null);
    showToast("Delivery coordinates updated");
    return true;
  };

  const clearCustomerCoords = () => {
    setCustomerCoordsState(null);
    setCoordsError(null);
    setAddressConfirmed(false);
    localStorage.removeItem(COORDS_KEY);
    localStorage.setItem(ADDRESS_CONFIRMED_KEY, "false");
    setPreview(null);
  };

  const locateCustomer = () => {
    if (typeof window === "undefined" || !("geolocation" in navigator)) {
      const msg = "Geolocation is unavailable in this browser. Enter latitude and longitude manually.";
      setCoordsError(msg);
      showToast(msg, "error");
      return;
    }
    setLocating(true);
    setCoordsError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const coords = {
          lat: Math.round(pos.coords.latitude * 100000) / 100000,
          lng: Math.round(pos.coords.longitude * 100000) / 100000,
        };
        setCustomerCoordsState(coords);
        localStorage.setItem(COORDS_KEY, JSON.stringify(coords));
        setPreview(null);
        showToast("Using your current delivery coordinates");
      },
      (err) => {
        setLocating(false);
        const msg =
          err.code === err.PERMISSION_DENIED
            ? "Location permission denied. Enter latitude and longitude manually."
            : "Unable to read your current location. Enter coordinates manually.";
        setCoordsError(msg);
        showToast(msg, "error");
      },
      { timeout: 10000, maximumAge: 60000 }
    );
  };

  const refreshCart = useCallback(async () => {
    if (!authToken || !userId) {
      setCart({ user_id: "", items: [] });
      return;
    }
    try {
      const next = await fetchCart(userId, authToken);
      setCart(next);
      setCartError(null);
    } catch (err) {
      if ((err as { status?: number })?.status === 401) {
        localStorage.removeItem(TOKEN_KEY);
        setAuthToken(null);
        setUser(null);
      }
    }
  }, [userId, authToken]);

  const refreshOrders = useCallback(async () => {
    if (!authToken || !userId) {
      setOrders([]);
      return;
    }
    try {
      const list = await fetchUserOrders(userId, authToken);
      setOrders(sortOrdersByCreatedAtDesc(list));
    } catch {
      // Keep orders list clean if API unreachable
    }
  }, [userId, authToken]);

  useEffect(() => {
    if (!hydrated) return;
    const timer = setTimeout(() => {
      void refreshCart();
      void refreshOrders();
    }, 0);
    return () => clearTimeout(timer);
  }, [hydrated, refreshCart, refreshOrders]);

  const addToCart = async (dishId: string, quantity = 1, openDrawer = true) => {
    if (!authToken || !userId) {
      showToast("Please sign in to add items to your cart.", "error");
      setAuthOpen(true);
      return;
    }
    setBusy(true);
    setCartError(null);
    try {
      const res = await addDishToCart({ user_id: userId, dish_id: dishId, quantity }, authToken);
      setCart(res.cart);
      setPreview(null);
      showToast("Added to your cart");
      if (openDrawer) setCartOpen(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to add dish to cart.";
      setCartError(msg);
      showToast(msg, "error");
      if (openDrawer) setCartOpen(true);
    } finally {
      setBusy(false);
    }
  };

  const removeFromCart = async (dishId: string, dishName?: string): Promise<boolean> => {
    if (removingDishId) return false;
    if (!authToken || !userId) {
      setAuthOpen(true);
      return false;
    }
    setBusy(true);
    setRemovingDishId(dishId);
    setCartError(null);
    try {
      const res = await removeDishFromCart({ user_id: userId, dish_id: dishId }, authToken);
      setCart(res.cart);
      setPreview(null);
      showToast(dishName ? `Removed ${dishName} from cart` : "Item removed from cart");
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to remove dish from cart.";
      setCartError(msg);
      showToast(msg, "error");
      return false;
    } finally {
      setRemovingDishId(null);
      setBusy(false);
    }
  };

  const createPreview = async () => {
    if (!authToken || !userId) {
      setAuthOpen(true);
      return null;
    }
    const addr = deliveryAddress.trim();
    if (!addr) {
      const msg = "Please enter and confirm your delivery address before previewing your order.";
      setCartError(msg);
      showToast(msg, "error");
      return null;
    }
    setBusy(true);
    setCartError(null);
    try {
      const p = await requestOrderPreview(
        {
          user_id: userId,
          delivery_address: addr,
          ...(customerCoords
            ? { delivery_lat: customerCoords.lat, delivery_lng: customerCoords.lng }
            : {}),
        },
        authToken
      );
      setPreview(p);
      return p;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to preview order.";
      setCartError(msg);
      showToast(msg, "error");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const confirmOrder = async (
    confirmationId: string,
    options?: { requiresExtraConfirmation?: boolean; approvedAmount?: number }
  ) => {
    if (!authToken || !userId) {
      setAuthOpen(true);
      return null;
    }
    const addr = deliveryAddress.trim();
    if (!addr) {
      const msg = "Please enter and confirm your delivery address before placing your order.";
      setCartError(msg);
      showToast(msg, "error");
      return null;
    }
    setBusy(true);
    setCartError(null);
    try {
      let extraToken: string | undefined;
      if (options?.requiresExtraConfirmation) {
        if (typeof options.approvedAmount !== "number" || options.approvedAmount <= 0) {
          throw new Error("Explicit approval of the full order amount is required for orders above ₹2,000.");
        }
        const approval = await confirmHighValueOrder(
          {
            user_id: userId,
            confirmation_id: confirmationId,
            approved_amount: options.approvedAmount,
          },
          authToken
        );
        extraToken = approval.extra_confirmation_token;
      }

      const res = await placeConfirmedOrder(
        {
          user_id: userId,
          confirmation_id: confirmationId,
          delivery_address: addr,
          ...(extraToken ? { extra_confirmation_token: extraToken } : {}),
          ...(customerCoords
            ? { delivery_lat: customerCoords.lat, delivery_lng: customerCoords.lng }
            : {}),
        },
        authToken
      );
      setOrders((prev) => sortOrdersByCreatedAtDesc([res.order, ...prev]));
      setPreview(null);
      setCart({ user_id: userId, items: [] });
      showToast("Order placed successfully");
      return res.order;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to place order.";
      setCartError(msg);
      showToast(msg, "error");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const cancelOrder = async (orderId: string) => {
    if (!authToken || !userId) {
      setAuthOpen(true);
      return;
    }
    setBusy(true);
    try {
      const res = await cancelUserOrder({ orderId, user_id: userId }, authToken);
      setOrders((prev) =>
        sortOrdersByCreatedAtDesc(prev.map((o) => (o._id === orderId ? res.order : o)))
      );
      showToast("Order cancelled");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Unable to cancel order.", "error");
    } finally {
      setBusy(false);
    }
  };

  const cartCount = cart.items.reduce((sum, i) => sum + i.quantity, 0);
  const cartTotal = cart.items.reduce((sum, i) => sum + i.price * i.quantity, 0);

  return (
    <TwiggyContext.Provider
      value={{
        userId,
        setUserId,
        user,
        authToken,
        authOpen,
        setAuthOpen,
        signIn,
        signUp,
        signOut,
        updateProfile,
        city,
        setCity,
        deliveryAddress,
        setDeliveryAddress,
        addressConfirmed,
        pendingAddresses,
        geocoding,
        geocodeError,
        resolveAddress,
        confirmResolvedAddress,
        editAddress,
        customerCoords,
        coordsError,
        locating,
        setCustomerCoords,
        clearCustomerCoords,
        locateCustomer,
        cart,
        cartCount,
        cartTotal,
        cartOpen,
        setCartOpen,
        genieOpen,
        setGenieOpen,
        preview,
        setPreview,
        orders,
        busy,
        removingDishId,
        cartError,
        setCartError,
        toast,
        showToast,
        refreshCart,
        addToCart,
        removeFromCart,
        refreshOrders,
        createPreview,
        confirmOrder,
        cancelOrder,
      }}
    >
      {children}
    </TwiggyContext.Provider>
  );
}

export function useTwiggy() {
  const ctx = useContext(TwiggyContext);
  if (!ctx) throw new Error("useTwiggy must be used inside TwiggyProvider");
  return ctx;
}
