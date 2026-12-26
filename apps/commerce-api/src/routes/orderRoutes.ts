import express from "express";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { Cart } from "../models/cart";
import { Confirmation } from "../models/Confirmation";
import { Dish } from "../models/Dish";
import { Order } from "../models/Order";
import { Restaurant } from "../models/Restaurant";
import type { PublicUser } from "../models/User";
import {
  requireAuth,
  resolveAuthorizedUserId,
  type AuthenticatedRequest
} from "../utils/auth";
import {
  consumeActiveTemporaryOverrides,
  getEffectiveUserForGuardrails
} from "../utils/allergenOverrides";
import {
  isNonEmptyString,
  validateDishForUser
} from "../utils/dietaryGuardrails";
import {
  DEFAULT_PREP_MINUTES,
  computeDeliveryEstimate,
  parseOptionalCoordinates
} from "../utils/deliveryEta";
import {
  buildScheduledTransitions,
  syncActiveOrders,
  syncOrderLifecycleById
} from "../utils/orderLifecycle";

const router = express.Router();

// Strictly greater than ₹2,000 requires a second explicit confirmation.
export const EXTRA_CONFIRMATION_THRESHOLD = 2000;

// All order endpoints require a valid JWT bearer token.
router.use(requireAuth);

function getConfirmationTtlSeconds(): number {
  const raw = Number(process.env.CONFIRMATION_TTL_SECONDS);
  if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return 300; // Default 5 minutes
}

function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100;
}

interface HashableCartItem {
  dish_id: string;
  restaurant_id: string;
  name: string;
  price: number;
  quantity: number;
}

export function computeCartTotal(items: Array<{ price: number; quantity: number }>): number {
  return roundCurrency(
    items.reduce((sum, item) => sum + Number(item.price) * Number(item.quantity), 0)
  );
}

/**
 * Deterministic SHA-256 hash of a cart's authoritative contents sorted by
 * dish_id, restaurant_id, price, and quantity. Used to detect any cart or price
 * mutation between preview_order, confirm-high-value, and place_order.
 */
export function computeCartHash(items: Array<{
  dish_id: string;
  restaurant_id: string;
  price: number;
  quantity: number;
}>): string {
  const canonical = [...items]
    .map((item) => ({
      dish_id: String(item.dish_id),
      restaurant_id: String(item.restaurant_id),
      price: Number(item.price),
      quantity: Number(item.quantity)
    }))
    .sort((a, b) => {
      if (a.dish_id !== b.dish_id) return a.dish_id.localeCompare(b.dish_id);
      if (a.restaurant_id !== b.restaurant_id) {
        return a.restaurant_id.localeCompare(b.restaurant_id);
      }
      if (a.price !== b.price) return a.price - b.price;
      return a.quantity - b.quantity;
    });
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex");
}

/**
 * Re-loads every cart dish from MongoDB, validates existence, positive price,
 * dietary/allergen compliance against the authenticated user's CURRENT profile,
 * and computes authoritative prices & prep time (never trusting cart-cached prices).
 */
async function resolveAndValidateAuthoritativeCart(
  rawItems: Array<{ dish_id: string; quantity: number }>,
  user: PublicUser
): Promise<
  | {
      ok: true;
      items: HashableCartItem[];
      restaurantId: string;
      total: number;
      prepMinutes: number;
      warnings: string[];
    }
  | { ok: false; status: number; code: string; message: string }
> {
  const dishIds = [...new Set(rawItems.map((i) => String(i.dish_id)))];
  if (!dishIds.length) {
    return {
      ok: false,
      status: 400,
      code: "empty_cart",
      message: "Your cart is empty"
    };
  }

  const dbDishes = await Dish.find({ id: { $in: dishIds } }).lean();
  const dishById = new Map(dbDishes.map((d) => [d.id, d]));

  const authoritativeItems: HashableCartItem[] = [];
  const restaurantIds = new Set<string>();
  const prepList: number[] = [];
  const warningSet = new Set<string>();

  const { effectiveUser } = await getEffectiveUserForGuardrails(user);
  for (const cartItem of rawItems) {
    const dbDish = dishById.get(String(cartItem.dish_id));
    if (!dbDish) {
      return {
        ok: false,
        status: 400,
        code: "dish_not_found",
        message: `Dish ${cartItem.dish_id} is no longer available. Please remove it from your cart.`
      };
    }

    if (typeof dbDish.price !== "number" || !Number.isFinite(dbDish.price) || dbDish.price <= 0) {
      return {
        ok: false,
        status: 400,
        code: "invalid_price",
        message: `Dish ${dbDish.name} (${dbDish.id}) has an invalid price and cannot be ordered.`
      };
    }

    const qty = Number(cartItem.quantity);
    if (!Number.isInteger(qty) || qty < 1) {
      return {
        ok: false,
        status: 400,
        code: "invalid_quantity",
        message: `Invalid quantity for ${dbDish.name} (${dbDish.id}).`
      };
    }

    const guardrail = validateDishForUser(dbDish, effectiveUser);
    if (!guardrail.ok) {
      return {
        ok: false,
        status: 400,
        code: guardrail.code,
        message: guardrail.message
      };
    }
    for (const w of guardrail.warnings) warningSet.add(w);

    restaurantIds.add(dbDish.restaurant_id);
    if (typeof dbDish.prep_minutes === "number" && Number.isFinite(dbDish.prep_minutes) && dbDish.prep_minutes >= 0) {
      prepList.push(dbDish.prep_minutes);
    }

    authoritativeItems.push({
      dish_id: dbDish.id,
      restaurant_id: dbDish.restaurant_id,
      name: dbDish.name,
      price: dbDish.price,
      quantity: qty
    });
  }

  if (restaurantIds.size !== 1) {
    return {
      ok: false,
      status: 400,
      code: "multiple_restaurants",
      message: "Please order from one restaurant at a time"
    };
  }

  const restaurantId = [...restaurantIds][0];
  const total = computeCartTotal(authoritativeItems);
  const prepMinutes = prepList.length ? Math.max(...prepList) : DEFAULT_PREP_MINUTES;

  return {
    ok: true,
    items: authoritativeItems,
    restaurantId,
    total,
    prepMinutes,
    warnings: [...warningSet]
  };
}

// 1. Preview order (authoritative DB dish/price + dietary/allergen + confirmation persistence)
router.post("/preview", async (req: AuthenticatedRequest, res) => {
  try {
    const authCheck = resolveAuthorizedUserId(req, req.body?.user_id);
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({
        success: false,
        message: authCheck.message
      });
    }
    const user_id = authCheck.userId;

    const rawAddress = req.body?.delivery_address;
    const delivery_address = isNonEmptyString(rawAddress) ? rawAddress.trim() : "";
    const {
      delivery_lat,
      delivery_lng,
      customer_lat,
      customer_lng
    } = req.body || {};

    if (!delivery_address) {
      return res.status(400).json({
        success: false,
        message: "delivery_address is required"
      });
    }

    const coordResult = parseOptionalCoordinates(
      delivery_lat ?? customer_lat,
      delivery_lng ?? customer_lng
    );
    if (coordResult.status === "invalid") {
      return res.status(400).json({
        success: false,
        message: coordResult.message
      });
    }

    const cart = await Cart.findOne({ user_id });

    if (!cart || cart.items.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Your cart is empty"
      });
    }

    const authCart = await resolveAndValidateAuthoritativeCart(cart.items, req.user!);
    if (!authCart.ok) {
      return res.status(authCart.status).json({
        success: false,
        code: authCart.code,
        message: authCart.message
      });
    }

    const restaurant = await Restaurant.findOne({
      id: authCart.restaurantId
    }).lean();

    if (!restaurant || !restaurant.is_open) {
      return res.status(400).json({
        success: false,
        message: "Restaurant is closed or unavailable"
      });
    }

    const total = authCart.total;
    const requires_extra_confirmation = total > EXTRA_CONFIRMATION_THRESHOLD;

    const deliveryEstimate =
      coordResult.status === "valid"
        ? computeDeliveryEstimate({
            restaurantLat: restaurant.lat,
            restaurantLng: restaurant.lng,
            customerCoords: coordResult.coords,
            prepMinutes: authCart.prepMinutes
          })
        : null;

    // Enforce the 50 km local delivery limit during order preview (no confirmation created).
    if (deliveryEstimate && !deliveryEstimate.delivery_available) {
      return res.status(400).json({
        success: false,
        code: "out_of_delivery_range",
        distance_km: deliveryEstimate.distance_km,
        delivery_available: false,
        message:
          deliveryEstimate.eta_unavailable_reason ||
          "Delivery address is outside the local delivery range."
      });
    }

    const confirmation_id = crypto.randomUUID();
    const cart_hash = computeCartHash(authCart.items);
    const expires_in_seconds = getConfirmationTtlSeconds();
    const expires_at = new Date(Date.now() + expires_in_seconds * 1000);

    await Confirmation.create({
      confirmation_id,
      user_id,
      cart_hash,
      total_amount: total,
      delivery_address,
      requires_extra_confirmation,
      extra_confirmed: false,
      extra_confirmed_amount: null,
      extra_confirmed_at: null,
      extra_confirmation_token: null,
      extra_confirmation_used: false,
      used: false,
      expires_at,
      ...(coordResult.status === "valid"
        ? {
            delivery_lat: coordResult.coords.lat,
            delivery_lng: coordResult.coords.lng,
            delivery_estimate: deliveryEstimate
          }
        : {})
    });

    return res.status(200).json({
      success: true,
      message: requires_extra_confirmation
        ? `Order total ₹${total.toFixed(2)} exceeds ₹${EXTRA_CONFIRMATION_THRESHOLD}. Additional explicit confirmation is required before placing this order.`
        : "Please review and confirm your order",
      confirmation_id,
      items: authCart.items,
      total_amount: total,
      delivery_address,
      expires_in_seconds,
      requires_extra_confirmation,
      extra_confirmation_threshold: EXTRA_CONFIRMATION_THRESHOLD,
      ...(authCart.warnings.length ? { safety_warnings: authCart.warnings } : {}),
      ...(coordResult.status === "valid" && deliveryEstimate
        ? {
            delivery_lat: coordResult.coords.lat,
            delivery_lng: coordResult.coords.lng,
            ...deliveryEstimate
          }
        : {})
    });
  } catch (error) {
    console.error("Order preview error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to preview order"
    });
  }
});

// 1b. Second explicit approval for high-value orders (> ₹2,000)
router.post("/confirm-high-value", async (req: AuthenticatedRequest, res) => {
  try {
    const authCheck = resolveAuthorizedUserId(req, req.body?.user_id);
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({
        success: false,
        message: authCheck.message
      });
    }
    const user_id = authCheck.userId;

    const confirmation_id = isNonEmptyString(req.body?.confirmation_id)
      ? req.body.confirmation_id.trim()
      : "";
    const approved_amount = Number(req.body?.approved_amount);

    if (!confirmation_id || !Number.isFinite(approved_amount) || approved_amount <= 0) {
      return res.status(400).json({
        success: false,
        message: "confirmation_id and positive approved_amount are required"
      });
    }

    const confirmation = await Confirmation.findOne({ confirmation_id });

    if (!confirmation || confirmation.user_id !== user_id) {
      return res.status(400).json({
        success: false,
        message: "Invalid confirmation ID"
      });
    }

    if (confirmation.used || confirmation.extra_confirmation_used) {
      return res.status(400).json({
        success: false,
        message: "Confirmation ID has already been used"
      });
    }

    if (confirmation.expires_at.getTime() <= Date.now()) {
      return res.status(400).json({
        success: false,
        message: "Confirmation ID has expired"
      });
    }

    if (!confirmation.requires_extra_confirmation) {
      return res.status(400).json({
        success: false,
        message: "This order does not require additional high-value confirmation"
      });
    }

    if (confirmation.extra_confirmed && confirmation.extra_confirmation_token) {
      return res.status(400).json({
        success: false,
        message: "High-value approval has already been issued for this confirmation ID"
      });
    }

    const cart = await Cart.findOne({ user_id });
    if (!cart || cart.items.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Your cart is empty"
      });
    }

    const authCart = await resolveAndValidateAuthoritativeCart(cart.items, req.user!);
    if (!authCart.ok) {
      return res.status(authCart.status).json({
        success: false,
        code: authCart.code,
        message: authCart.message
      });
    }

    const currentCartHash = computeCartHash(authCart.items);
    const currentTotal = authCart.total;

    if (
      currentCartHash !== confirmation.cart_hash ||
      Math.abs(currentTotal - Number(confirmation.total_amount)) > 0.005
    ) {
      confirmation.used = true;
      confirmation.extra_confirmation_used = true;
      await confirmation.save();
      return res.status(400).json({
        success: false,
        message: "Cart or total changed since preview. Please preview your order again."
      });
    }

    if (Math.abs(approved_amount - currentTotal) > 0.005) {
      return res.status(400).json({
        success: false,
        message: `Approved amount ₹${approved_amount.toFixed(2)} does not match the server-calculated order total ₹${currentTotal.toFixed(2)}.`
      });
    }

    const extra_confirmation_token = crypto.randomUUID();
    const updated = await Confirmation.findOneAndUpdate(
      {
        confirmation_id,
        user_id,
        used: false,
        extra_confirmed: false,
        extra_confirmation_used: false,
        cart_hash: currentCartHash,
        total_amount: currentTotal,
        expires_at: { $gt: new Date() }
      },
      {
        $set: {
          extra_confirmed: true,
          extra_confirmed_amount: currentTotal,
          extra_confirmed_at: new Date(),
          extra_confirmation_token
        }
      },
      { new: true }
    );

    if (!updated) {
      return res.status(400).json({
        success: false,
        message: "Unable to record high-value approval; confirmation may be expired or already approved."
      });
    }

    return res.status(200).json({
      success: true,
      message: `Additional approval recorded for ₹${currentTotal.toFixed(2)}.`,
      confirmation_id,
      extra_confirmation_token,
      approved_amount: currentTotal,
      expires_in_seconds: Math.max(
        0,
        Math.floor((updated.expires_at.getTime() - Date.now()) / 1000)
      )
    });
  } catch (error) {
    console.error("High-value confirmation error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to record high-value order approval"
    });
  }
});

// 2. Place order after confirmation (re-verifies authoritative DB dish prices, dietary/allergens,
// delivery address binding, cart hash, expiry, atomic single-use, and > ₹2,000 second approval)
router.post("/place", async (req: AuthenticatedRequest, res) => {
  try {
    const authCheck = resolveAuthorizedUserId(req, req.body?.user_id);
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({
        success: false,
        message: authCheck.message
      });
    }
    const user_id = authCheck.userId;

    const confirmation_id = isNonEmptyString(req.body?.confirmation_id)
      ? req.body.confirmation_id.trim()
      : "";
    const delivery_address = isNonEmptyString(req.body?.delivery_address)
      ? req.body.delivery_address.trim()
      : "";
    const extra_confirmation_token = isNonEmptyString(req.body?.extra_confirmation_token)
      ? req.body.extra_confirmation_token.trim()
      : "";
    const {
      delivery_lat,
      delivery_lng,
      customer_lat,
      customer_lng
    } = req.body || {};

    if (!confirmation_id || !delivery_address) {
      return res.status(400).json({
        success: false,
        message: "Required order details are missing"
      });
    }

    const coordResult = parseOptionalCoordinates(
      delivery_lat ?? customer_lat,
      delivery_lng ?? customer_lng
    );
    if (coordResult.status === "invalid") {
      return res.status(400).json({
        success: false,
        message: coordResult.message
      });
    }

    const confirmation = await Confirmation.findOne({ confirmation_id });

    if (!confirmation || confirmation.user_id !== user_id) {
      return res.status(400).json({
        success: false,
        message: "Invalid confirmation ID"
      });
    }

    if (confirmation.used) {
      return res.status(400).json({
        success: false,
        message: "Confirmation ID has already been used"
      });
    }

    if (confirmation.expires_at.getTime() <= Date.now()) {
      return res.status(400).json({
        success: false,
        message: "Confirmation ID has expired"
      });
    }

    // Bind delivery_address strictly to the previewed confirmation.
    if (confirmation.delivery_address.trim() !== delivery_address) {
      return res.status(400).json({
        success: false,
        message: "Delivery address does not match the previewed order. Please preview again."
      });
    }

    const cart = await Cart.findOne({ user_id });

    if (!cart || cart.items.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Your cart is empty"
      });
    }

    // Authoritative DB dish existence, price, and dietary/allergen re-validation.
    const authCart = await resolveAndValidateAuthoritativeCart(cart.items, req.user!);
    if (!authCart.ok) {
      return res.status(authCart.status).json({
        success: false,
        code: authCart.code,
        message: authCart.message
      });
    }

    const currentCartHash = computeCartHash(authCart.items);
    const total = authCart.total;

    if (
      currentCartHash !== confirmation.cart_hash ||
      Math.abs(total - Number(confirmation.total_amount)) > 0.005
    ) {
      // Invalidate stale confirmation permanently so it can never be reused later.
      confirmation.used = true;
      confirmation.extra_confirmation_used = true;
      await confirmation.save();
      return res.status(400).json({
        success: false,
        message: "Cart or dish price has changed since preview. Please preview your order again."
      });
    }

    // Server-side > ₹2,000 extra confirmation guardrail (cannot be bypassed by MCP or REST).
    const needsExtra =
      Boolean(confirmation.requires_extra_confirmation) ||
      total > EXTRA_CONFIRMATION_THRESHOLD;

    if (needsExtra) {
      if (
        !confirmation.extra_confirmed ||
        !confirmation.extra_confirmation_token ||
        confirmation.extra_confirmation_used
      ) {
        return res.status(400).json({
          success: false,
          message: `Order total ₹${total.toFixed(2)} exceeds ₹${EXTRA_CONFIRMATION_THRESHOLD}. Additional explicit confirmation is required before placing this order.`
        });
      }
      if (
        !extra_confirmation_token ||
        extra_confirmation_token !== confirmation.extra_confirmation_token
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid or missing additional confirmation token for high-value order."
        });
      }
      if (
        typeof confirmation.extra_confirmed_amount !== "number" ||
        Math.abs(confirmation.extra_confirmed_amount - total) > 0.005
      ) {
        confirmation.used = true;
        confirmation.extra_confirmation_used = true;
        await confirmation.save();
        return res.status(400).json({
          success: false,
          message: "Approved high-value amount no longer matches the current cart total. Please preview again."
        });
      }
    }

    const restaurant = await Restaurant.findOne({
      id: authCart.restaurantId
    }).lean();

    if (!restaurant || !restaurant.is_open) {
      return res.status(400).json({
        success: false,
        message: "Restaurant is closed or unavailable"
      });
    }

    // Verify delivery range BEFORE atomically claiming the confirmation so out-of-range attempts fail cleanly.
    const resolvedCoords =
      coordResult.status === "valid"
        ? coordResult.coords
        : typeof confirmation.delivery_lat === "number" &&
            typeof confirmation.delivery_lng === "number"
          ? { lat: confirmation.delivery_lat, lng: confirmation.delivery_lng }
          : null;

    const deliveryEstimate = resolvedCoords
      ? computeDeliveryEstimate({
          restaurantLat: restaurant.lat,
          restaurantLng: restaurant.lng,
          customerCoords: resolvedCoords,
          prepMinutes: authCart.prepMinutes
        })
      : null;

    if (deliveryEstimate && !deliveryEstimate.delivery_available) {
      return res.status(400).json({
        success: false,
        code: "out_of_delivery_range",
        distance_km: deliveryEstimate.distance_km,
        delivery_available: false,
        message:
          deliveryEstimate.eta_unavailable_reason ||
          "Delivery address is outside the local delivery range."
      });
    }

    // Atomically claim the confirmation (and high-value approval if required).
    const claimFilter: Record<string, unknown> = {
      confirmation_id,
      user_id,
      used: false,
      cart_hash: currentCartHash,
      total_amount: total,
      expires_at: { $gt: new Date() }
    };
    const claimUpdate: Record<string, unknown> = { used: true };
    if (needsExtra) {
      claimFilter.extra_confirmed = true;
      claimFilter.extra_confirmation_used = false;
      claimFilter.extra_confirmation_token = extra_confirmation_token;
      claimUpdate.extra_confirmation_used = true;
    }

    const claimed = await Confirmation.findOneAndUpdate(
      claimFilter,
      { $set: claimUpdate },
      { new: true }
    );

    if (!claimed) {
      return res.status(400).json({
        success: false,
        message: "Confirmation ID or high-value approval is invalid, expired, or already used"
      });
    }

    const placedAt = new Date();
    const scheduledTransitions = buildScheduledTransitions(placedAt);
    const order = await Order.create({
      user_id,
      items: authCart.items,
      total_amount: total,
      delivery_address,
      status: "placed",
      placed_at: placedAt,
      scheduled_transitions: scheduledTransitions,
      status_history: [{ status: "placed", at: placedAt }],
      ...(resolvedCoords && deliveryEstimate
        ? {
            delivery_lat: resolvedCoords.lat,
            delivery_lng: resolvedCoords.lng,
            distance_km: deliveryEstimate.distance_km,
            prep_minutes: deliveryEstimate.prep_minutes,
            travel_minutes: deliveryEstimate.travel_minutes,
            estimated_eta_minutes: deliveryEstimate.estimated_eta_minutes,
            estimated_delivery_at:
              deliveryEstimate.delivery_available &&
              typeof deliveryEstimate.estimated_eta_minutes === "number" &&
              Number.isFinite(deliveryEstimate.estimated_eta_minutes)
                ? new Date(placedAt.getTime() + deliveryEstimate.estimated_eta_minutes * 60_000)
                : null,
            delivery_speed_kmh: deliveryEstimate.delivery_speed_kmh,
            delivery_available: deliveryEstimate.delivery_available,
            ...(deliveryEstimate.eta_unavailable_reason
              ? { eta_unavailable_reason: deliveryEstimate.eta_unavailable_reason }
              : {})
          }
        : {})
    });

    cart.items.splice(0, cart.items.length);
    await cart.save();

    // Automatically restore all original saved restrictions after the order is placed.
    await consumeActiveTemporaryOverrides(user_id);

    return res.status(201).json({
      success: true,
      message: "Order placed successfully",
      order
    });
  } catch (error) {
    console.error("Place order error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to place order"
    });
  }
});

// Get all orders for authenticated user
router.get("/user", async (req: AuthenticatedRequest, res) => {
  try {
    await syncActiveOrders(req.user!.id);
    const orders = await Order.find({
      user_id: req.user!.id
    }).sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: orders.length,
      orders
    });
  } catch (error) {
    console.error("Fetch orders error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch orders"
    });
  }
});

// Get all orders for a user (param must match authenticated JWT identity)
router.get("/user/:userId", async (req: AuthenticatedRequest, res) => {
  try {
    const authCheck = resolveAuthorizedUserId(req, req.params.userId);
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({
        success: false,
        message: authCheck.message
      });
    }

    await syncActiveOrders(authCheck.userId);
    const orders = await Order.find({
      user_id: authCheck.userId
    }).sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: orders.length,
      orders
    });
  } catch (error) {
    console.error("Fetch orders error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch orders"
    });
  }
});

// 3. Track order (strictly scoped to authenticated owner — prevents IDOR)
router.get("/track/:orderId", async (req: AuthenticatedRequest, res) => {
  try {
    const orderId = String(req.params.orderId || "").trim();
    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID format"
      });
    }

    const existing = await Order.findOne({
      _id: orderId,
      user_id: req.user!.id
    });

    if (!existing) {
      return res.status(404).json({
        success: false,
        message: "Order not found"
      });
    }

    const order = (await syncOrderLifecycleById(existing._id)) || existing;

    return res.status(200).json({
      success: true,
      order
    });
  } catch (error) {
    console.error("Track order error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to track order"
    });
  }
});

// 5. Cancel order (strictly scoped to authenticated owner)
router.post("/cancel/:orderId", async (req: AuthenticatedRequest, res) => {
  try {
    const orderId = String(req.params.orderId || "").trim();
    const authCheck = resolveAuthorizedUserId(req, req.body?.user_id);
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({
        success: false,
        message: authCheck.message
      });
    }
    const user_id = authCheck.userId;

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID format"
      });
    }

    const existing = await Order.findOne({
      _id: orderId,
      user_id
    });

    if (!existing) {
      return res.status(404).json({
        success: false,
        message: "Order not found"
      });
    }

    // Sync lifecycle first so cancellation respects any stage already reached.
    const synced = (await syncOrderLifecycleById(existing._id)) || existing;
    if (synced.status !== "placed") {
      return res.status(400).json({
        success: false,
        message: "This order cannot be cancelled"
      });
    }

    const cancelAt = new Date();
    const order = await Order.findOneAndUpdate(
      { _id: orderId, user_id, status: "placed" },
      {
        $set: { status: "cancelled", cancelled_at: cancelAt },
        $push: { status_history: { status: "cancelled", at: cancelAt } }
      },
      { new: true }
    );

    if (!order) {
      return res.status(400).json({
        success: false,
        message: "This order cannot be cancelled"
      });
    }

    return res.status(200).json({
      success: true,
      message: "Order cancelled successfully",
      order
    });
  } catch (error) {
    console.error("Cancel order error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to cancel order"
    });
  }
});

export default router;
