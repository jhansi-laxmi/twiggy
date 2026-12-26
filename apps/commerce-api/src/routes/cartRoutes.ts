import express from "express";
import crypto from "node:crypto";
import { Cart } from "../models/cart";
import { ClearCartConfirmation } from "../models/ClearCartConfirmation";
import { Dish } from "../models/Dish";
import { Restaurant } from "../models/Restaurant";
import {
  requireAuth,
  resolveAuthorizedUserId,
  type AuthenticatedRequest
} from "../utils/auth";
import { getEffectiveUserForGuardrails } from "../utils/allergenOverrides";
import {
  isNonEmptyString,
  validateDishForUser
} from "../utils/dietaryGuardrails";

const router = express.Router();
const MAX_CART_ITEM_QUANTITY = 50;

function getClearCartTtlSeconds(): number {
  const raw = Number(process.env.CLEAR_CART_CONFIRMATION_TTL_SECONDS);
  if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return 300; // Default 5 minutes
}

function summarizeCart(
  items: Array<{ price: number; quantity: number }>
): { distinct_count: number; item_count: number; total_amount: number } {
  const distinct_count = items.length;
  const item_count = items.reduce((sum, item) => sum + Number(item.quantity), 0);
  const total_amount =
    Math.round(
      items.reduce(
        (sum, item) => sum + Number(item.price) * Number(item.quantity),
        0
      ) * 100
    ) / 100;
  return { distinct_count, item_count, total_amount };
}

function computeClearCartHash(
  items: Array<{
    dish_id: string;
    restaurant_id: string;
    price: number;
    quantity: number;
  }>
): string {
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

// All cart routes require a valid JWT bearer token.
router.use(requireAuth);

// Add a dish to the authenticated user's cart
router.post("/add", async (req: AuthenticatedRequest, res) => {
  try {
    const authCheck = resolveAuthorizedUserId(req, req.body?.user_id);
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({
        success: false,
        message: authCheck.message
      });
    }
    const user_id = authCheck.userId;

    const rawDishId = req.body?.dish_id;
    const quantity = req.body?.quantity === undefined ? 1 : req.body.quantity;

    if (!isNonEmptyString(rawDishId) || rawDishId.trim().length > 64) {
      return res.status(400).json({
        success: false,
        message: "A valid dish_id string is required"
      });
    }
    const dish_id = rawDishId.trim();

    if (
      typeof quantity !== "number" ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > MAX_CART_ITEM_QUANTITY
    ) {
      return res.status(400).json({
        success: false,
        message: `Quantity must be an integer between 1 and ${MAX_CART_ITEM_QUANTITY}`
      });
    }

    const dish = await Dish.findOne({ id: dish_id }).lean();

    if (!dish) {
      return res.status(404).json({
        success: false,
        message: "Dish not found"
      });
    }

    // Enforce closed-restaurant protection before adding to cart.
    const restaurant = await Restaurant.findOne({ id: dish.restaurant_id }).lean();
    if (!restaurant || !restaurant.is_open) {
      return res.status(400).json({
        success: false,
        message: "Restaurant is closed or unavailable"
      });
    }

    // Authoritative server-side dietary & allergen enforcement BEFORE any DB write.
    // Exempts ONLY confirmed preference items with an active, unexpired single-order override.
    const { effectiveUser } = await getEffectiveUserForGuardrails(req.user!);
    const guardrail = validateDishForUser(dish, effectiveUser);
    if (!guardrail.ok) {
      return res.status(400).json({
        success: false,
        code: guardrail.code,
        message: guardrail.message
      });
    }

    const cart = await Cart.findOneAndUpdate(
      { user_id },
      { $setOnInsert: { user_id, items: [] } },
      { new: true, upsert: true }
    );

    const existingItem = cart.items.find(
      (item: { dish_id: string }) => item.dish_id === dish.id
    );

    if (existingItem) {
      if (existingItem.quantity + quantity > MAX_CART_ITEM_QUANTITY) {
        return res.status(400).json({
          success: false,
          message: `Maximum quantity per dish is ${MAX_CART_ITEM_QUANTITY}`
        });
      }
      existingItem.quantity += quantity;
      // Keep stored price/name synced with authoritative DB values.
      existingItem.price = dish.price;
      existingItem.name = dish.name;
      existingItem.restaurant_id = dish.restaurant_id;
    } else {
      cart.items.push({
        dish_id: dish.id,
        restaurant_id: dish.restaurant_id,
        name: dish.name,
        price: dish.price,
        quantity
      });
    }

    await cart.save();

    return res.status(200).json({
      success: true,
      message: "Dish added to cart",
      cart,
      ...(guardrail.warnings.length ? { safety_warnings: guardrail.warnings } : {})
    });
  } catch (error) {
    console.error("Add to cart error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to add dish"
    });
  }
});

// View authenticated user's cart (no user_id param required)
router.get("/", async (req: AuthenticatedRequest, res) => {
  try {
    const user_id = req.user!.id;
    const cart = await Cart.findOne({ user_id });

    return res.status(200).json({
      success: true,
      cart: cart || { user_id, items: [] }
    });
  } catch (error) {
    console.error("View cart error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch cart"
    });
  }
});

// View user's cart (param must match authenticated JWT identity)
router.get("/:user_id", async (req: AuthenticatedRequest, res) => {
  try {
    const authCheck = resolveAuthorizedUserId(req, req.params.user_id);
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({
        success: false,
        message: authCheck.message
      });
    }
    const cart = await Cart.findOne({ user_id: authCheck.userId });

    return res.status(200).json({
      success: true,
      cart: cart || { user_id: authCheck.userId, items: [] }
    });
  } catch (error) {
    console.error("View cart error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch cart"
    });
  }
});

// Remove a specific dish from the authenticated user's cart
router.delete("/:user_id/:dish_id", async (req: AuthenticatedRequest, res) => {
  try {
    const authCheck = resolveAuthorizedUserId(req, req.params.user_id);
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({
        success: false,
        message: authCheck.message
      });
    }
    const user_id = authCheck.userId;
    const dish_id = String(req.params.dish_id || "").trim();

    if (!dish_id) {
      return res.status(400).json({
        success: false,
        message: "dish_id is required"
      });
    }

    const cart = await Cart.findOne({ user_id });

    if (!cart) {
      return res.status(404).json({
        success: false,
        message: "Cart not found"
      });
    }

    const remainingItems = cart.items.filter(
      (item: { dish_id: string }) => item.dish_id !== dish_id
    );

    if (remainingItems.length === cart.items.length) {
      return res.status(404).json({
        success: false,
        message: "Dish not found in cart"
      });
    }

    cart.items.splice(0, cart.items.length, ...remainingItems);
    await cart.save();

    const item_count = cart.items.reduce(
      (sum: number, item: { quantity: number }) => sum + item.quantity,
      0
    );
    const total_amount =
      Math.round(
        cart.items.reduce(
          (sum: number, item: { price: number; quantity: number }) =>
            sum + item.price * item.quantity,
          0
        ) * 100
      ) / 100;

    return res.status(200).json({
      success: true,
      message: "Dish removed from cart",
      cart,
      item_count,
      total_amount
    });
  } catch (error) {
    console.error("Remove from cart error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to remove dish from cart"
    });
  }
});

// Request a single-use, user-bound, expiring confirmation ID to clear the entire cart.
router.post("/clear/request", async (req: AuthenticatedRequest, res) => {
  try {
    const authCheck = resolveAuthorizedUserId(req, req.body?.user_id);
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({
        success: false,
        message: authCheck.message
      });
    }
    const user_id = authCheck.userId;

    const cart = await Cart.findOne({ user_id });
    const items = cart?.items || [];
    const summary = summarizeCart(items);

    if (items.length === 0) {
      return res.status(200).json({
        success: true,
        already_empty: true,
        message: "Your cart is already empty.",
        distinct_count: 0,
        item_count: 0,
        total_amount: 0,
        cart: cart || { user_id, items: [] }
      });
    }

    const ttlSeconds = getClearCartTtlSeconds();
    const confirmation_id = `clear-${crypto.randomBytes(16).toString("hex")}`;
    const cart_hash = computeClearCartHash(items);
    const expires_at = new Date(Date.now() + ttlSeconds * 1000);

    await ClearCartConfirmation.create({
      confirmation_id,
      user_id,
      cart_hash,
      distinct_count: summary.distinct_count,
      item_count: summary.item_count,
      total_amount: summary.total_amount,
      used: false,
      cancelled: false,
      expires_at
    });

    return res.status(200).json({
      success: true,
      already_empty: false,
      confirmation_id,
      message: `Confirmation required to clear ${summary.distinct_count} dish(es) (${summary.item_count} unit(s), ₹${summary.total_amount.toFixed(2)}).`,
      distinct_count: summary.distinct_count,
      item_count: summary.item_count,
      total_amount: summary.total_amount,
      expires_in_seconds: ttlSeconds,
      cart
    });
  } catch (error) {
    console.error("Clear cart request error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to prepare cart clear confirmation"
    });
  }
});

// Cancel/invalidate a pending clear-cart confirmation so it cannot be replayed later.
router.post("/clear/cancel", async (req: AuthenticatedRequest, res) => {
  try {
    const authCheck = resolveAuthorizedUserId(req, req.body?.user_id);
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({
        success: false,
        message: authCheck.message
      });
    }
    const user_id = authCheck.userId;
    const rawId = req.body?.confirmation_id;
    if (!isNonEmptyString(rawId) || rawId.trim().length > 128) {
      return res.status(400).json({
        success: false,
        message: "A valid confirmation_id is required"
      });
    }
    const confirmation_id = rawId.trim();

    const conf = await ClearCartConfirmation.findOne({ confirmation_id });
    if (!conf) {
      return res.status(404).json({
        success: false,
        code: "confirmation_not_found",
        message: "Clear-cart confirmation not found."
      });
    }
    if (conf.user_id !== user_id) {
      return res.status(403).json({
        success: false,
        code: "forbidden",
        message: "Cannot cancel another user's clear-cart confirmation."
      });
    }

    if (!conf.used) {
      conf.used = true;
      conf.cancelled = true;
      conf.used_at = new Date();
      await conf.save();
    }

    return res.status(200).json({
      success: true,
      message: "Clear-cart confirmation cancelled."
    });
  } catch (error) {
    console.error("Clear cart cancel error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to cancel clear-cart confirmation"
    });
  }
});

// Atomically clear the authenticated user's cart using a valid, single-use confirmation_id.
router.delete("/", async (req: AuthenticatedRequest, res) => {
  try {
    const authCheck = resolveAuthorizedUserId(
      req,
      req.body?.user_id ?? req.query?.user_id
    );
    if (!authCheck.ok) {
      return res.status(authCheck.status).json({
        success: false,
        message: authCheck.message
      });
    }
    const user_id = authCheck.userId;

    const rawConfirmationId =
      req.body?.confirmation_id ?? req.query?.confirmation_id;
    if (!isNonEmptyString(rawConfirmationId) || rawConfirmationId.trim().length > 128) {
      return res.status(400).json({
        success: false,
        code: "confirmation_required",
        message: "Explicit confirmation_id from POST /api/cart/clear/request is required to clear the cart."
      });
    }
    const confirmation_id = rawConfirmationId.trim();

    const conf = await ClearCartConfirmation.findOne({ confirmation_id });
    if (!conf) {
      return res.status(404).json({
        success: false,
        code: "confirmation_not_found",
        message: "Clear-cart confirmation ID is invalid or expired. Please request confirmation again."
      });
    }

    // Strict ownership enforcement: never allow one user's confirmation to clear another user's cart.
    if (conf.user_id !== user_id) {
      return res.status(403).json({
        success: false,
        code: "forbidden",
        message: "This clear-cart confirmation does not belong to the authenticated user."
      });
    }

    if (conf.cancelled) {
      return res.status(409).json({
        success: false,
        code: "confirmation_cancelled",
        message: "This clear-cart confirmation was cancelled. Please request confirmation again."
      });
    }

    if (conf.used) {
      return res.status(409).json({
        success: false,
        code: "confirmation_already_used",
        message: "This clear-cart confirmation has already been used. Please request confirmation again."
      });
    }

    if (conf.expires_at.getTime() <= Date.now()) {
      return res.status(409).json({
        success: false,
        code: "confirmation_expired",
        message: "This clear-cart confirmation has expired. Please request confirmation again."
      });
    }

    const existingCart = await Cart.findOne({ user_id });
    const currentItems = existingCart?.items || [];
    const currentHash = computeClearCartHash(currentItems);

    if (currentHash !== conf.cart_hash) {
      return res.status(409).json({
        success: false,
        code: "cart_changed",
        message: "Your cart changed after confirmation was requested. Please review your cart and confirm clearing again."
      });
    }

    // Atomically consume the confirmation BEFORE clearing to prevent replay / concurrent double-use.
    const consumed = await ClearCartConfirmation.findOneAndUpdate(
      {
        _id: conf._id,
        user_id,
        used: false,
        cancelled: false,
        expires_at: { $gt: new Date() }
      },
      { $set: { used: true, used_at: new Date() } },
      { new: true }
    );

    if (!consumed) {
      return res.status(409).json({
        success: false,
        code: "confirmation_already_used",
        message: "This clear-cart confirmation is no longer valid. Please request confirmation again."
      });
    }

    const removed_count = currentItems.length;
    const clearedCart = await Cart.findOneAndUpdate(
      { user_id },
      { $set: { items: [] } },
      { new: true }
    );

    return res.status(200).json({
      success: true,
      message: "Cart cleared",
      removed_count,
      distinct_count: 0,
      item_count: 0,
      total_amount: 0,
      cart: clearedCart || { user_id, items: [] }
    });
  } catch (error) {
    console.error("Clear cart error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to clear cart"
    });
  }
});

export default router;
