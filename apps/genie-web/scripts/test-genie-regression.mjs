#!/usr/bin/env node
/**
 * Comprehensive regression test suite for Twiggy Genie.
 * Tests NLU intent extraction, multi-turn conversation memory, exact dish discovery,
 * deduplication, allergen/dietary safety, restaurant lookup & disambiguation,
 * distance/ETA math, geocoding failure handling, ordering & confirmation guardrails,
 * stage-based order tracking, read caching, coalescing, and bounded concurrency.
 *
 * Uses real data/restaurants.json and data/dishes.json and executes the real
 * Next.js route handler & lib modules compiled via TypeScript (zero new deps).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(WEB_ROOT, "..", "..");

const RESTAURANTS = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, "data", "restaurants.json"), "utf8")
);
const DISHES = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, "data", "dishes.json"), "utf8")
);

// Compile needed TS modules into a temporary CommonJS directory so Node executes the real code.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "twiggy-genie-reg-"));

const SOURCE_FILES = [
  "lib/types.ts",
  "lib/dishImages.ts",
  "lib/deliveryEta.ts",
  "lib/media.ts",
  "lib/geocoding.ts",
  "lib/orderTracking.ts",
  "lib/mcpClient.ts",
  "lib/spellCorrect.ts",
  "lib/queryMatcher.ts",
  "lib/cartActions.ts",
  "lib/conversationContext.ts",
  "lib/restaurantLocation.ts",
  "lib/restaurantRatingFilter.ts",
  "lib/deliveryLocation.ts",
  "lib/favoriteFood.ts",
  "lib/datasetKnowledge.ts",
  "lib/healthyFood.ts",
  "lib/orderHistoryQuery.ts",
  "lib/allergenOverride.ts",
  "lib/genie/sessionState.ts",
  "lib/genie/frameParser.ts",
  "lib/genie/historyContext.ts",
  "lib/genie/intentRouter.ts",
  "lib/genie/handlers/orderHistoryHandler.ts",
  "lib/genie/handlers/restaurantDiscoveryHandler.ts",
  "lib/genie/handlers/clarificationHandler.ts",
  "lib/genie/handlers/locationHandler.ts",
  "lib/nlu.ts",
  "app/api/genie/route.ts",
];

for (const rel of SOURCE_FILES) {
  const srcPath = path.join(WEB_ROOT, rel);
  const source = fs.readFileSync(srcPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: srcPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      skipLibCheck: true,
    },
  });
  const outPath = path.join(tmpDir, rel.replace(/\.ts$/, ".js"));
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, outputText, "utf8");
}

// Resolve `@/...` imports to our temp build dir and stub `next/server` minimally.
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request.startsWith("@/")) {
    const mapped = path.join(tmpDir, request.slice(2));
    return origResolve.call(this, mapped, parent, isMain, options);
  }
  return origResolve.call(this, request, parent, isMain, options);
};

const req = Module.createRequire(import.meta.url);
const deliveryEta = req(path.join(tmpDir, "lib/deliveryEta.js"));
const media = req(path.join(tmpDir, "lib/media.js"));
const geocoding = req(path.join(tmpDir, "lib/geocoding.js"));
const orderTracking = req(path.join(tmpDir, "lib/orderTracking.js"));
const mcpClient = req(path.join(tmpDir, "lib/mcpClient.js"));
const queryMatcher = req(path.join(tmpDir, "lib/queryMatcher.js"));
const deliveryLocation = req(path.join(tmpDir, "lib/deliveryLocation.js"));
const locationHandler = req(path.join(tmpDir, "lib/genie/handlers/locationHandler.js"));
const conversationContext = req(path.join(tmpDir, "lib/conversationContext.js"));
const genieRoute = req(path.join(tmpDir, "app/api/genie/route.js"));

// Configurable mock server state for MCP + Commerce API HTTP calls.
let customDishesByRest = new Map();
let mockCart = [];
let mockOrders = [];
let mcpCalls = [];
let activeMcpCalls = 0;
let peakMcpConcurrency = 0;
let mockDelayMs = 0;
let mockPlaceOrderError = null;
let mockDishSearch404 = false;
let mockDishByIdStatus = null;
let mockMenuFailForRest = new Set();
let dishByIdCalls = [];
let mockUserProfile = { id: "u1", diet: "nonveg", allergens: [], city: "Bengaluru", budget: 1000 };
let mockProfileFailure = false;
let mockProfilePatchFailure = false;
let profilePatchCalls = [];
const confirmations = new Map();
const clearCartConfirmations = new Map();
let clearCartCancelCalls = [];

function resetMocks() {
  customDishesByRest = new Map();
  mockCart = [];
  mockUserProfile = { id: "u1", diet: "nonveg", allergens: [], city: "Bengaluru", budget: 1000 };
  mockProfileFailure = false;
  mockProfilePatchFailure = false;
  profilePatchCalls = [];
  mockOrders = [];
  mcpCalls = [];
  activeMcpCalls = 0;
  peakMcpConcurrency = 0;
  mockDelayMs = 0;
  mockPlaceOrderError = null;
  mockDishSearch404 = false;
  mockDishByIdStatus = null;
  mockMenuFailForRest = new Set();
  dishByIdCalls = [];
  confirmations.clear();
  clearCartConfirmations.clear();
  clearCartCancelCalls = [];
  mcpClient.clearMcpReadCache();
}

function getDishesForRestaurant(restId) {
  if (customDishesByRest.has(restId)) return customDishesByRest.get(restId);
  return DISHES.filter((d) => d.restaurant_id === restId);
}

const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const urlStr = String(url);

  // Mock Commerce API single-pass dish search endpoint (used by M4 Step 5 optimization)
  if (urlStr.includes("/api/dishes/search")) {
    if (mockDishSearch404) {
      return new Response(JSON.stringify({ success: false, message: "Not found" }), {
        status: 404,
        headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer mock-m1-test-token",
      },
      });
    }
    const u = new URL(urlStr);
    const city = u.searchParams.get("city");
    const cuisine = u.searchParams.get("cuisine");
    const openRests = RESTAURANTS.filter(
      (r) =>
        r.is_open &&
        (!city || r.city.toLowerCase() === city.toLowerCase()) &&
        (!cuisine || r.cuisine.toLowerCase() === cuisine.toLowerCase())
    );
    const restById = new Map(openRests.map((r) => [r.id, r]));
    const matchedDishes = openRests.flatMap((r) =>
      getDishesForRestaurant(r.id).map((d) => ({
        ...d,
        restaurantName: restById.get(r.id)?.name,
        cuisine: restById.get(r.id)?.cuisine,
      }))
    );
    return new Response(
      JSON.stringify({
        success: true,
        count: matchedDishes.length,
        restaurants: openRests,
        dishes: matchedDishes,
        other_cities_with_cuisine: [],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }

  // Mock Commerce API authoritative single-dish lookup GET /api/dishes/:dishId
  if (/\/api\/dishes\/[^/?#]+/.test(urlStr) && !urlStr.includes("/api/dishes/search")) {
    const reqId = decodeURIComponent(new URL(urlStr).pathname.split("/").pop() || "").toUpperCase();
    dishByIdCalls.push(reqId);
    if (mockDishByIdStatus) {
      return new Response(
        JSON.stringify({ success: false, message: `Mock error ${mockDishByIdStatus}` }),
        { status: mockDishByIdStatus, headers: { "Content-Type": "application/json" } }
      );
    }
    let found = null;
    for (const customList of customDishesByRest.values()) {
      found = customList.find((d) => d.id.toUpperCase() === reqId) || null;
      if (found) break;
    }
    if (!found) {
      found = DISHES.find((d) => d.id.toUpperCase() === reqId) || null;
    }
    if (!found) {
      return new Response(JSON.stringify({ success: false, message: "Dish not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    const rest = RESTAURANTS.find((r) => r.id === found.restaurant_id) || null;
    return new Response(
      JSON.stringify({
        success: true,
        dish: {
          ...found,
          ...(rest ? { restaurantName: rest.name, cuisine: rest.cuisine, is_open: rest.is_open } : {}),
        },
        restaurant: rest,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }

  // Mock Commerce API /api/auth/me/allergen-overrides endpoints
  if (urlStr.includes("/api/auth/me/allergen-overrides")) {
    const method = String(init.method || "GET").toUpperCase();
    if (method === "DELETE") {
      return new Response(
        JSON.stringify({ success: true, cancelled_count: 1, message: "Override cleared" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (method === "POST") {
      const body = JSON.parse(String(init.body || "{}"));
      const reqList = Array.isArray(body.allergens) ? body.allergens : [];
      const clsMap = mockUserProfile.allergen_classifications || {};
      const medical = reqList.filter((a) => clsMap[a] === "allergy");
      if (medical.length > 0) {
        return new Response(
          JSON.stringify({
            success: false,
            code: "medical_allergy_blocked",
            message: `Cannot override medical allergy restriction(s): ${medical.join(", ")}.`,
          }),
          { status: 403, headers: { "Content-Type": "application/json" } }
        );
      }
      const unclassified = reqList.filter(
        (a) => (mockUserProfile.allergens || []).includes(a) && clsMap[a] !== "preference"
      );
      if (unclassified.length > 0) {
        return new Response(
          JSON.stringify({
            success: false,
            code: "classification_required",
            message: `Please clarify whether ${unclassified.join(", ")} is a medical allergy or a food preference.`,
          }),
          { status: 409, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          success: true,
          override: {
            override_id: "ovr-test-1",
            allowed_allergens: reqList,
            expires_at: new Date(Date.now() + 900_000).toISOString(),
            expires_in_seconds: 900,
          },
        }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(JSON.stringify({ success: true, override: null }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  // Mock Commerce API /api/auth/me endpoint (GET + PATCH) for profile hydration & updates
  if (urlStr.includes("/api/auth/me")) {
    const method = String(init.method || "GET").toUpperCase();
    if (method === "PATCH") {
      const body = JSON.parse(String(init.body || "{}"));
      profilePatchCalls.push({
        body,
        auth: new Headers(init.headers).get("authorization"),
      });
      if (mockProfilePatchFailure) {
        return new Response(JSON.stringify({ success: false, message: "Database write failed" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (body.diet) {
        mockUserProfile = { ...mockUserProfile, diet: body.diet };
      }
      if (body.allergen_classifications && typeof body.allergen_classifications === "object") {
        mockUserProfile = {
          ...mockUserProfile,
          allergen_classifications: {
            ...(mockUserProfile.allergen_classifications || {}),
            ...body.allergen_classifications,
          },
        };
      }
      if (body.delivery_lat !== undefined || body.delivery_lng !== undefined) {
        mockUserProfile = {
          ...mockUserProfile,
          delivery_lat: body.delivery_lat,
          delivery_lng: body.delivery_lng,
        };
      }
      return new Response(JSON.stringify({ success: true, user: mockUserProfile }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (mockProfileFailure) {
      return new Response(JSON.stringify({ success: false, message: "Service unavailable" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ success: true, user: mockUserProfile }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  // Mock Commerce API confirm-high-value endpoint
  if (urlStr.includes("/api/orders/confirm-high-value")) {
    const body = JSON.parse(String(init.body || "{}"));
    const rec = confirmations.get(body.confirmation_id);
    if (!rec || rec.user_id !== body.user_id || rec.used) {
      return new Response(JSON.stringify({ success: false, message: "Invalid confirmation ID" }), {
        status: 400,
        headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer mock-m1-test-token",
      },
      });
    }
    if (Math.abs(Number(body.approved_amount) - rec.total_amount) > 0.005) {
      return new Response(JSON.stringify({ success: false, message: "Approved amount mismatch" }), {
        status: 400,
        headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer mock-m1-test-token",
      },
      });
    }
    const token = `hv-tok-${body.confirmation_id}`;
    rec.extra_confirmed = true;
    rec.extra_confirmation_token = token;
    return new Response(
      JSON.stringify({
        success: true,
        confirmation_id: body.confirmation_id,
        extra_confirmation_token: token,
        approved_amount: rec.total_amount,
        expires_in_seconds: 300,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }

  // Mock Commerce API POST /api/cart/clear/cancel endpoint
  if (urlStr.includes("/api/cart/clear/cancel") && String(init.method || "").toUpperCase() === "POST") {
    const body = JSON.parse(String(init.body || "{}"));
    clearCartCancelCalls.push(body);
    const rec = clearCartConfirmations.get(body.confirmation_id);
    if (!rec) {
      return new Response(
        JSON.stringify({ success: false, code: "confirmation_not_found", message: "Clear-cart confirmation not found." }),
        { status: 404, headers: { "Content-Type": "application/json" } }
      );
    }
    if (rec.user_id !== body.user_id) {
      return new Response(
        JSON.stringify({ success: false, code: "forbidden", message: "Cannot cancel another user's clear-cart confirmation." }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      );
    }
    rec.used = true;
    rec.cancelled = true;
    return new Response(
      JSON.stringify({ success: true, message: "Clear-cart confirmation cancelled." }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }

  // Mock Commerce API DELETE cart item endpoint used by conversational remove/replace/decrement
  if (urlStr.includes("/api/cart/") && String(init.method || "").toUpperCase() === "DELETE") {
    const parts = urlStr.split("/api/cart/")[1].split("/");
    const targetDishId = decodeURIComponent(parts[1] || "");
    const before = mockCart.length;
    mockCart = mockCart.filter((i) => i.dish_id.toUpperCase() !== targetDishId.toUpperCase());
    if (mockCart.length === before) {
      return new Response(
        JSON.stringify({ success: false, message: "Dish not found in cart" }),
        { status: 404, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({
        success: true,
        message: "Dish removed from cart",
        cart: { user_id: decodeURIComponent(parts[0] || "u1"), items: [...mockCart] },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }

  // Mock Commerce API user orders endpoint used by natural-language tracking
  if (urlStr.includes("/api/orders/user/")) {
    return new Response(JSON.stringify({ success: true, orders: mockOrders }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer mock-m1-test-token",
      },
    });
  }

  // Mock MCP Streamable HTTP endpoint
  if (urlStr.includes("/mcp")) {
    const body = JSON.parse(String(init.body || "{}"));
    const { name, arguments: args = {} } = body.params || {};
    mcpCalls.push({ name, args });
    activeMcpCalls += 1;
    peakMcpConcurrency = Math.max(peakMcpConcurrency, activeMcpCalls);
    try {
      if (mockDelayMs > 0) {
        await new Promise((r) => setTimeout(r, mockDelayMs));
      }

      let payload = { success: true };
      let isError = false;

      if (name === "search_restaurants") {
        let list = RESTAURANTS;
        if (args.city) {
          list = list.filter((r) => r.city.toLowerCase() === String(args.city).toLowerCase());
        }
        if (args.cuisine) {
          list = list.filter(
            (r) => r.cuisine.toLowerCase() === String(args.cuisine).toLowerCase()
          );
        }
        payload = { success: true, count: list.length, restaurants: list };
      } else if (name === "get_menu") {
        const rest = RESTAURANTS.find(
          (r) => r.id.toUpperCase() === String(args.restaurant_id || "").toUpperCase()
        );
        if (rest && mockMenuFailForRest.has(rest.id.toUpperCase())) {
          isError = true;
          payload = { success: false, message: "Service temporarily unavailable" };
        } else if (!rest) {
          isError = true;
          payload = { success: false, message: "Restaurant not found" };
        } else {
          const dishes = getDishesForRestaurant(rest.id);
          payload = { success: true, restaurant: rest.name, count: dishes.length, dishes };
        }
      } else if (name === "add_to_cart") {
        const dish =
          [...customDishesByRest.values()].flat().find((d) => d.id === args.dish_id) ||
          DISHES.find((d) => d.id === args.dish_id);
        if (!dish) {
          isError = true;
          payload = { success: false, message: "Dish not found" };
        } else {
          const qty = Number(args.quantity || 1);
          const existing = mockCart.find((i) => i.dish_id === dish.id);
          if (existing) existing.quantity += qty;
          else {
            mockCart.push({
              dish_id: dish.id,
              restaurant_id: dish.restaurant_id,
              name: dish.name,
              price: dish.price,
              quantity: qty,
            });
          }
          payload = {
            success: true,
            message: "Added to cart",
            cart: { user_id: args.user_id, items: mockCart },
          };
        }
      } else if (name === "view_cart") {
        payload = { success: true, cart: { user_id: args.user_id, items: mockCart } };
      } else if (name === "clear_cart") {
        const userId = args.user_id || "u1";
        const hashCart = (items) =>
          JSON.stringify(
            [...items]
              .map((i) => ({ dish_id: i.dish_id, restaurant_id: i.restaurant_id, price: i.price, quantity: i.quantity }))
              .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
          );
        if (!args.confirmation_id) {
          if (mockCart.length === 0) {
            payload = {
              success: true,
              already_empty: true,
              message: "Your cart is already empty.",
              distinct_count: 0,
              item_count: 0,
              total_amount: 0,
              cart: { user_id: userId, items: [] },
            };
          } else {
            const confId = `clear-${mcpCalls.length}-valid`;
            const itemCount = mockCart.reduce((s, i) => s + i.quantity, 0);
            const totalAmt = mockCart.reduce((s, i) => s + i.price * i.quantity, 0);
            clearCartConfirmations.set(confId, {
              confirmation_id: confId,
              user_id: userId,
              cart_hash: hashCart(mockCart),
              used: false,
              cancelled: false,
            });
            payload = {
              success: true,
              already_empty: false,
              confirmation_id: confId,
              message: `Confirmation required to clear ${mockCart.length} dish(es).`,
              distinct_count: mockCart.length,
              item_count: itemCount,
              total_amount: totalAmt,
              expires_in_seconds: 300,
              cart: { user_id: userId, items: [...mockCart] },
            };
          }
        } else {
          const rec = clearCartConfirmations.get(args.confirmation_id);
          if (!rec) {
            isError = true;
            payload = { success: false, message: "Clear-cart confirmation ID is invalid or expired." };
          } else if (rec.user_id !== userId) {
            isError = true;
            payload = { success: false, message: "This clear-cart confirmation does not belong to the authenticated user." };
          } else if (rec.cancelled) {
            isError = true;
            payload = { success: false, message: "This clear-cart confirmation was cancelled." };
          } else if (rec.used) {
            isError = true;
            payload = { success: false, message: "This clear-cart confirmation has already been used." };
          } else if (hashCart(mockCart) !== rec.cart_hash) {
            isError = true;
            payload = { success: false, message: "Your cart changed after confirmation was requested." };
          } else {
            rec.used = true;
            const removedCount = mockCart.length;
            mockCart = [];
            payload = {
              success: true,
              message: "Cart cleared",
              removed_count: removedCount,
              distinct_count: 0,
              item_count: 0,
              total_amount: 0,
              cart: { user_id: userId, items: [] },
            };
          }
        }
      } else if (name === "preview_order") {
        if (mockCart.length === 0) {
          isError = true;
          payload = { success: false, message: "Your cart is empty" };
        } else {
          const restIds = [...new Set(mockCart.map((i) => i.restaurant_id))];
          const rest = RESTAURANTS.find((r) => r.id === restIds[0]);
          if (restIds.length !== 1) {
            isError = true;
            payload = { success: false, message: "Please order from one restaurant at a time" };
          } else if (!rest || !rest.is_open) {
            isError = true;
            payload = { success: false, message: "Restaurant is closed or unavailable" };
          } else {
            const confId = `conf-${mcpCalls.length}-valid`;
            const total = mockCart.reduce((s, i) => s + i.price * i.quantity, 0);
            confirmations.set(confId, {
              user_id: args.user_id,
              total_amount: total,
              requires_extra_confirmation: total > 2000,
              extra_confirmed: false,
              extra_confirmation_token: null,
              used: false,
              delivery_lat: args.delivery_lat,
              delivery_lng: args.delivery_lng,
            });
            payload = {
              success: true,
              confirmation_id: confId,
              items: [...mockCart],
              total_amount: total,
              delivery_address: args.delivery_address,
              expires_in_seconds: 300,
              requires_extra_confirmation: total > 2000,
              extra_confirmation_threshold: 2000,
              message: "Please review and confirm your order",
              ...(typeof args.delivery_lat === "number" && typeof args.delivery_lng === "number"
                ? {
                    delivery_lat: args.delivery_lat,
                    delivery_lng: args.delivery_lng,
                    ...deliveryEta.computeDeliveryEstimate({
                      restaurantLat: rest.lat,
                      restaurantLng: rest.lng,
                      customerCoords: { lat: args.delivery_lat, lng: args.delivery_lng },
                      prepMinutes: 15,
                    }),
                  }
                : {}),
            };
          }
        }
      } else if (name === "place_order") {
        if (mockPlaceOrderError) {
          isError = true;
          payload = { success: false, message: mockPlaceOrderError };
        } else if (!confirmations.has(args.confirmation_id)) {
          isError = true;
          payload = { success: false, message: "Invalid or expired confirmation" };
        } else if (
          confirmations.get(args.confirmation_id).requires_extra_confirmation &&
          (!confirmations.get(args.confirmation_id).extra_confirmed ||
            args.extra_confirmation_token !==
              confirmations.get(args.confirmation_id).extra_confirmation_token)
        ) {
          isError = true;
          payload = {
            success: false,
            message: "Additional explicit confirmation token required for orders above ₹2,000.",
          };
        } else {
          const total = mockCart.reduce((s, i) => s + i.price * i.quantity, 0);
          const confRecord = confirmations.get(args.confirmation_id);
          const lat = typeof args.delivery_lat === "number" ? args.delivery_lat : confRecord.delivery_lat;
          const lng = typeof args.delivery_lng === "number" ? args.delivery_lng : confRecord.delivery_lng;
          const rest = RESTAURANTS.find((r) => r.id === mockCart[0]?.restaurant_id);
          const est =
            typeof lat === "number" && typeof lng === "number" && rest
              ? deliveryEta.computeDeliveryEstimate({
                  restaurantLat: rest.lat,
                  restaurantLng: rest.lng,
                  customerCoords: { lat, lng },
                  prepMinutes: 15,
                })
              : null;
          const created = {
            _id: "65f000000000000000000099",
            user_id: args.user_id,
            items: [...mockCart],
            total_amount: total,
            status: "placed",
            delivery_address: args.delivery_address,
            createdAt: new Date().toISOString(),
            ...(est
              ? {
                  delivery_lat: lat,
                  delivery_lng: lng,
                  ...est,
                }
              : {}),
          };
          mockOrders.push(created);
          confirmations.delete(args.confirmation_id);
          mockCart = [];
          payload = { success: true, order: created };
        }
      } else if (name === "track_order") {
        const found = mockOrders.find((o) => o._id === args.order_id);
        if (!found) {
          isError = true;
          payload = { success: false, message: "Order not found" };
        } else {
          payload = { success: true, order: found };
        }
      } else if (name === "cancel_order") {
        const found = mockOrders.find((o) => o._id === args.order_id && o.user_id === args.user_id);
        if (!found) {
          isError = true;
          payload = { success: false, message: "Order not found" };
        } else if (found.status !== "placed") {
          isError = true;
          payload = { success: false, message: "This order cannot be cancelled" };
        } else {
          found.status = "cancelled";
          payload = { success: true, order: found };
        }
      }

      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id ?? 1,
          result: {
            content: [{ type: "text", text: JSON.stringify(payload) }],
            isError,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    } finally {
      activeMcpCalls -= 1;
    }
  }

  return origFetch(url, init);
};

async function callGenie(body) {
  const response = await genieRoute.POST(
    new Request("http://localhost:3000/api/genie", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer mock-m1-test-token",
      },
      body: JSON.stringify(body),
    })
  );
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    return { status: response.status, json: await response.json(), events: [] };
  }
  const text = await response.text();
  const events = [];
  for (const block of text.split("\n\n")) {
    if (!block.trim()) continue;
    let event = "message";
    let dataRaw = "";
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataRaw += line.slice(5).trim();
    }
    if (!dataRaw) continue;
    events.push({ event, data: JSON.parse(dataRaw) });
  }
  const done = events.find((e) => e.event === "done")?.data || {};
  return { status: response.status, events, done };
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  resetMocks();
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${name}`);
    console.error(`  -> ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

async function run() {
  // ---- 1. INTENT EXTRACTION ----
  await test("NLU: exact allergen repro 'I am allergic peanuts so no nuts in mutton biryani'", async () => {
    const i = queryMatcher.parseFoodIntent(
      "I am allergic peanuts so no nuts in mutton biryani",
      "Mumbai"
    );
    assert.deepEqual(i.foodTokens, ["mutton", "biryani"]);
    assert.deepEqual(i.excludedAllergens.sort(), ["peanut", "tree_nut"]);
    assert.equal(i.targetCity, "Mumbai");
  });

  await test("NLU: multi-allergen list & peanut vs tree_nut separation", async () => {
    const a = queryMatcher.parseFoodIntent("Mutton biryani, no peanuts", "Mumbai");
    assert.deepEqual(a.excludedAllergens, ["peanut"]);
    const b = queryMatcher.parseFoodIntent("Mutton biryani without tree nuts", "Mumbai");
    assert.deepEqual(b.excludedAllergens, ["tree_nut"]);
    const c = queryMatcher.parseFoodIntent("no peanuts and dairy in veg biryani", "Hyderabad");
    assert.deepEqual(c.excludedAllergens.sort(), ["dairy", "peanut"]);
    assert.equal(c.wantsVeg, true);
    assert.deepEqual(c.foodTokens, ["biryani"]);
    const d = queryMatcher.parseFoodIntent(
      "allergic to peanuts, tree nuts, or gluten",
      "Hyderabad"
    );
    assert.deepEqual(d.excludedAllergens.sort(), ["gluten", "peanut", "tree_nut"]);
    assert.deepEqual(d.foodTokens, []);
  });

  await test("M4 Fix 1: '<allergen> intolerant' (lactose/dairy intolerant + peanut allergy)", async () => {
    const p = queryMatcher.parseFoodIntent(
      "I have a peanut allergy and I'm lactose intolerant, show me dosa",
      "Bengaluru"
    );
    assert.deepEqual(p.excludedAllergens.sort(), ["dairy", "peanut"]);
    assert.deepEqual(p.foodTokens, ["dosa"]);

    const d2 = queryMatcher.parseFoodIntent("dairy intolerant paneer", "Mumbai");
    assert.deepEqual(d2.excludedAllergens, ["dairy"]);
    assert.deepEqual(d2.foodTokens, ["paneer"]);

    const d3 = queryMatcher.parseFoodIntent("lactose-intolerant biryani", "Hyderabad");
    assert.deepEqual(d3.excludedAllergens, ["dairy"]);
    assert.deepEqual(d3.foodTokens, ["biryani"]);

    // Verify route blocks adding a dairy OR peanut dish when those exclusions are active.
    const rest = RESTAURANTS.find((r) => r.is_open && r.cuisine === "South Indian");
    const dairyDish = {
      id: "D9101",
      restaurant_id: rest.id,
      name: "Butter Masala Dosa",
      veg_type: "veg",
      jain_friendly: false,
      allergens: ["dairy"],
      price: 180,
      prep_minutes: 15,
      rating: 4.5,
    };
    const peanutDish = {
      id: "D9102",
      restaurant_id: rest.id,
      name: "Peanut Chutney Dosa",
      veg_type: "veg",
      jain_friendly: false,
      allergens: ["peanut"],
      price: 160,
      prep_minutes: 15,
      rating: 4.4,
    };
    const safeDosa = {
      id: "D9103",
      restaurant_id: rest.id,
      name: "Plain Dosa",
      veg_type: "veg",
      jain_friendly: true,
      allergens: [],
      price: 120,
      prep_minutes: 12,
      rating: 4.6,
    };
    customDishesByRest.set(rest.id, [dairyDish, peanutDish, safeDosa]);

    const search = await callGenie({
      message: "I have a peanut allergy and I'm lactose intolerant, show me dosa",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "",
      activeRestaurantId: rest.id,
    });
    assert.deepEqual(search.done.context.excludedAllergens.sort(), ["dairy", "peanut"]);
    assert.ok(search.done.dishes.some((d) => d.id === "D9103"));
    assert.ok(!search.done.dishes.some((d) => d.id === "D9101" || d.id === "D9102"));
    assert.ok(
      search.done.dishes.every(
        (d) => !d.allergens.includes("peanut") && !d.allergens.includes("dairy")
      )
    );

    const blockDairy = await callGenie({
      message: "add D9101",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "",
      activeRestaurantId: rest.id,
      conversationContext: { excludedAllergens: ["peanut", "dairy"], activeRestaurantId: rest.id },
    });
    assert.match(blockDairy.done.message, /did \*\*not\*\* add/i);
    assert.match(blockDairy.done.message, /dairy/i);

    const blockPeanut = await callGenie({
      message: "add D9102",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "",
      activeRestaurantId: rest.id,
      conversationContext: { excludedAllergens: ["peanut", "dairy"], activeRestaurantId: rest.id },
    });
    assert.match(blockPeanut.done.message, /did \*\*not\*\* add/i);
    assert.match(blockPeanut.done.message, /peanut/i);
    assert.equal(mcpCalls.filter((c) => c.name === "add_to_cart").length, 0);
  });

  await test("M4 Fix 2: negated spice phrases ('not too/very/overly spicy', 'low spice', 'mild', 'less spicy')", async () => {
    const main = queryMatcher.parseFoodIntent("something not too spicy under 300", "Hyderabad");
    assert.equal(main.maxSpiceLevel, 2);
    assert.equal(main.wantsSpicy, false);
    assert.equal(main.maxPrice, 300);
    assert.deepEqual(main.foodTokens, []);

    for (const phrase of [
      "not very spicy biryani",
      "not overly spicy biryani",
      "less spicy biryani",
      "mild biryani",
      "low spice biryani",
      "low-spice biryani",
    ]) {
      const parsed = queryMatcher.parseFoodIntent(phrase, "Hyderabad");
      assert.equal(parsed.maxSpiceLevel, 2, `Expected maxSpiceLevel=2 for "${phrase}"`);
      assert.equal(parsed.wantsSpicy, false, `Expected wantsSpicy=false for "${phrase}"`);
      assert.deepEqual(parsed.foodTokens, ["biryani"], `Leaked modifier in "${phrase}"`);
    }

    // Verify follow-up context refinement clears previous wantsSpicy/spiceLevel cleanly.
    const prev = {
      foodQuery: "biryani",
      foodTokens: ["biryani"],
      city: "Hyderabad",
      wantsSpicy: true,
      spiceLevel: 4,
    };
    const merged = conversationContext.mergeIntentWithContext(
      queryMatcher.parseFoodIntent("not too spicy", "Hyderabad"),
      prev,
      "not too spicy"
    );
    assert.equal(merged.maxSpiceLevel, 2);
    assert.equal(merged.spiceLevel, undefined);
    assert.equal(merged.wantsSpicy, false);
    assert.equal(merged.foodQuery, "biryani");
  });

  await test("NLU: compound constraints never leak into foodTokens", async () => {
    const i = queryMatcher.parseFoodIntent(
      "spicy level 4/5 mutton biryani under ₹300 within 15 km arriving in 30 minutes",
      "Hyderabad"
    );
    assert.deepEqual(i.foodTokens, ["mutton", "biryani"]);
    assert.equal(i.spiceLevel, 4);
    assert.equal(i.maxPrice, 300);
    assert.equal(i.maxDistanceKm, 15);
    assert.equal(i.maxEtaMinutes, 30);
    assert.equal(i.wantsSpicy, false);
  });

  await test("NLU: variant (incl. coastal), rating, rupees suffix, mild non-veg", async () => {
    const a = queryMatcher.parseFoodIntent("veg dum biryani (large) and rating 4.8", "Chennai");
    assert.equal(a.wantsVeg, true);
    assert.deepEqual(a.foodTokens, ["dum", "biryani"]);
    assert.equal(a.variant, "large");
    assert.equal(a.minRating, 4.8);
    const b = queryMatcher.parseFoodIntent("coastal prawn curry", "Mumbai");
    assert.equal(b.variant, "coastal");
    assert.deepEqual(b.foodTokens, ["prawn", "curry"]);
    const c = queryMatcher.parseFoodIntent("300 rupees veg fried rice", "Bengaluru");
    assert.equal(c.maxPrice, 300);
    assert.equal(c.wantsVeg, true);
    assert.deepEqual(c.foodTokens, ["fried", "rice"]);
    const d = queryMatcher.parseFoodIntent("mild non-veg biryani", "Hyderabad");
    assert.equal(d.maxSpiceLevel, 2);
    assert.equal(d.wantsNonVeg, true);
    assert.equal(d.wantsSpicy, false);
  });

  // ---- 2. CONVERSATION MEMORY & MULTI-TURN ----
  await test("Context: Bengaluru biryani -> 'ok' -> 'Chennai' -> 'veg' -> 'under 250'", async () => {
    const t1 = await callGenie({
      message: "I want biryani",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
    });
    assert.equal(t1.done.dishes.length, 0);
    assert.deepEqual(t1.done.suggestedCities, ["Chennai", "Hyderabad", "Mumbai"]);
    assert.equal(t1.done.context.pendingAction, "choose_alternative_city");
    assert.equal(mcpCalls.length, 1, `Expected 1 MCP call in Bengaluru, got ${mcpCalls.length}`);

    mcpCalls = [];
    const t2 = await callGenie({
      message: "ok",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
      conversationContext: t1.done.context,
    });
    assert.equal(mcpCalls.length, 0, "'ok' should use 0 MCP calls");
    assert.match(t2.done.message, /which city/i);
    assert.equal(t2.done.context.foodQuery, "biryani");

    const t3 = await callGenie({
      message: "Chennai",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
      conversationContext: t2.done.context,
    });
    assert.ok(t3.done.dishes.length > 0, "Expected biryani dishes in Chennai");
    assert.equal(t3.done.context.city, "Chennai");
    assert.ok(t3.done.dishes.every((d) => /biryani/i.test(d.name)));

    const t4 = await callGenie({
      message: "veg",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
      conversationContext: t3.done.context,
    });
    assert.ok(t4.done.dishes.length > 0);
    assert.ok(t4.done.dishes.every((d) => d.veg_type === "veg" && /biryani/i.test(d.name)));

    const t5 = await callGenie({
      message: "under 250",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
      conversationContext: t4.done.context,
    });
    assert.ok(
      t5.done.dishes.every((d) => d.veg_type === "veg" && /biryani/i.test(d.name) && d.price <= 250)
    );
  });

  await test("Context: 'less spicy' clears exact spiceLevel; 'clear filters' keeps allergies", async () => {
    const prev = {
      foodQuery: "mutton biryani",
      foodTokens: ["mutton", "biryani"],
      city: "Hyderabad",
      spiceLevel: 4,
      maxPrice: 280,
      minRating: 4.5,
      wantsVeg: false,
      excludedAllergens: ["peanut"],
    };
    const less = conversationContext.mergeIntentWithContext(
      queryMatcher.parseFoodIntent("less spicy", "Hyderabad"),
      prev,
      "less spicy"
    );
    assert.equal(less.spiceLevel, undefined);
    assert.equal(less.maxSpiceLevel, 2);
    assert.equal(less.wantsSpicy, false);
    assert.deepEqual(less.excludedAllergens, ["peanut"]);

    const cleared = conversationContext.mergeIntentWithContext(
      queryMatcher.parseFoodIntent("clear filters", "Hyderabad"),
      prev,
      "clear filters"
    );
    assert.equal(cleared.maxPrice, undefined);
    assert.equal(cleared.minRating, undefined);
    assert.equal(cleared.spiceLevel, undefined);
    assert.deepEqual(cleared.excludedAllergens, ["peanut"]);
    assert.equal(cleared.foodQuery, "mutton biryani");
  });

  await test("Context: 'no', 'same', 'another' handled cleanly without dish search", async () => {
    const prev = {
      foodQuery: "biryani",
      foodTokens: ["biryani"],
      city: "Bengaluru",
      pendingAction: "choose_alternative_city",
      suggestedCities: ["Chennai", "Hyderabad"],
      lastDishIds: [],
    };
    const noRes = await callGenie({
      message: "no",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
      conversationContext: prev,
    });
    assert.equal(mcpCalls.length, 0);
    assert.equal(noRes.done.context.pendingAction, null);

    const sameRes = await callGenie({
      message: "same",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
      conversationContext: prev,
    });
    assert.equal(mcpCalls.length, 0);
    assert.match(sameRes.done.message, /biryani/i);

    const anotherRes = await callGenie({
      message: "another",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
      conversationContext: prev,
    });
    assert.equal(mcpCalls.length, 0);
    assert.deepEqual(anotherRes.done.suggestedCities, ["Chennai", "Hyderabad"]);
  });

  await test("Context: switching restaurants never leaks old dish query but keeps allergies", async () => {
    const res = await callGenie({
      message: "veg menu for Sweet House 6",
      userId: "u1",
      city: "Mumbai",
      deliveryAddress: "",
      activeRestaurantId: "R068",
      conversationContext: {
        foodQuery: "mutton biryani",
        foodTokens: ["mutton", "biryani"],
        city: "Mumbai",
        activeRestaurantId: "R068",
        excludedAllergens: ["peanut"],
      },
    });
    assert.equal(res.done.activeRestaurant?.name, "Sweet House 6");
    assert.ok(res.done.dishes.length > 0, "Should show Sweet House 6 veg peanut-free dishes");
    assert.ok(res.done.dishes.every((d) => d.veg_type === "veg" && !d.allergens.includes("peanut")));
    assert.deepEqual(res.done.context.excludedAllergens, ["peanut"]);
  });

  await test("Context: 'change city to Hyderabad, keep same dish' clears activeRestaurantId", async () => {
    const res = await callGenie({
      message: "Change city to Hyderabad, keep same dish",
      userId: "u1",
      city: "Mumbai",
      deliveryAddress: "",
      activeRestaurantId: "R068",
      conversationContext: {
        foodQuery: "veg dum biryani",
        foodTokens: ["veg", "dum", "biryani"],
        city: "Mumbai",
        cuisine: "Biryani",
        activeRestaurantId: "R068",
        excludedAllergens: ["peanut"],
      },
    });
    assert.equal(res.done.context.city, "Hyderabad");
    assert.equal(res.done.context.activeRestaurantId, undefined);
    assert.deepEqual(res.done.context.excludedAllergens, ["peanut"]);
    assert.ok(res.done.dishes.every((d) => /veg dum biryani/i.test(d.name)));
  });

  // ---- 3. DISCOVERY & DEDUPLICATION ----
  await test("Discovery: 'icecream' returns 0 dishes and clear not-found message", async () => {
    const res = await callGenie({
      message: "icecream",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
    });
    assert.equal(res.done.dishes.length, 0);
    assert.match(res.done.message, /couldn't find any ice cream/i);
  });

  await test("Discovery: 'Veg Dum Biryani from Masala Cafe 68' excludes Paneer Biryani", async () => {
    const res = await callGenie({
      message: "ok order Veg Dum Biryani from Masala Cafe 68",
      userId: "u1",
      city: "Mumbai",
      deliveryAddress: "",
    });
    assert.ok(res.done.dishes.length > 0);
    assert.ok(res.done.dishes.every((d) => /veg dum biryani/i.test(d.name)));
    assert.ok(!res.done.dishes.some((d) => /paneer/i.test(d.name)));
  });

  await test("Discovery: dedupes duplicate dish IDs while preserving distinct variant IDs", async () => {
    const deduped = queryMatcher.dedupeDishesById([
      { id: "D100", restaurant_id: "R1", name: "Veg Dum Biryani (Large)", veg_type: "veg", jain_friendly: false, allergens: [], price: 184 },
      { id: "D100", restaurant_id: "R1", name: "Veg Dum Biryani (Large)", veg_type: "veg", jain_friendly: false, allergens: [], price: 184 },
      { id: "D101", restaurant_id: "R1", name: "Veg Dum Biryani (Large)", veg_type: "veg", jain_friendly: false, allergens: [], price: 231 },
    ]);
    assert.equal(deduped.length, 2);
  });

  await test("Discovery: general allergen query uses fast path (0 get_menu) and falls back safely on 404", async () => {
    // 1. Verify transparent fallback to bounded-parallel MCP get_menu when /api/dishes/search returns 404
    mockDishSearch404 = true;
    const openMumbai = RESTAURANTS.filter((r) => r.city === "Mumbai" && r.is_open).length;
    const fallbackRes = await callGenie({
      message: "peanut-free dishes in Mumbai",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
    });
    const fallbackMenuCalls = mcpCalls.filter((c) => c.name === "get_menu").length;
    assert.equal(fallbackMenuCalls, openMumbai, `Expected ${openMumbai} menu scans on fallback, got ${fallbackMenuCalls}`);
    assert.ok(fallbackRes.done.dishes.length > 0);
    assert.ok(!fallbackRes.done.dishes.some((d) => d.allergens.includes("peanut")));
    assert.ok(peakMcpConcurrency <= 6, `Expected concurrency <= 6, saw ${peakMcpConcurrency}`);

    // 2. Verify fast single-pass path uses 0 get_menu calls on a cold cache query (Delhi)
    resetMocks();
    mockDishSearch404 = false;
  mockDishByIdStatus = null;
  mockMenuFailForRest = new Set();
  dishByIdCalls = [];
    const res = await callGenie({
      message: "peanut-free dishes in Delhi",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
    });
    const fastMenuCalls = mcpCalls.filter((c) => c.name === "get_menu").length;
    assert.equal(fastMenuCalls, 0, `Expected 0 get_menu calls on fast path, got ${fastMenuCalls}`);
    assert.ok(res.done.dishes.length > 0);
    assert.ok(!res.done.dishes.some((d) => d.allergens.includes("peanut")));
  });

  // ---- 4. ALLERGY & DIETARY SAFETY ----
  await test("Safety: missing allergen metadata flagged unknown & warns in search, cart, and preview", async () => {
    customDishesByRest.set("R001", [
      {
        id: "D9001",
        restaurant_id: "R001",
        name: "Mystery Curry",
        veg_type: "veg",
        jain_friendly: false,
        price: 200,
        prep_minutes: 15,
        rating: 4.5,
      },
    ]);
    const searchRes = await callGenie({
      message: "Menu for R001 with no peanuts",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
    });
    assert.equal(searchRes.done.dishes.length, 1);
    assert.equal(searchRes.done.dishes[0].allergenStatus, "unknown");
    assert.match(searchRes.done.message, /allergen metadata is missing/i);

    const addRes = await callGenie({
      message: "add D9001",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
      activeRestaurantId: "R001",
      conversationContext: { excludedAllergens: ["peanut"], activeRestaurantId: "R001" },
    });
    assert.match(addRes.done.message, /missing|verify/i);
    assert.equal(mockCart.length, 1);

    const r001 = RESTAURANTS.find((r) => r.id === "R001");
    const prevRes = await callGenie({
      message: "preview order",
      userId: "u1",
      city: r001.city,
      deliveryAddress: "Test St",
      addressConfirmed: true,
      customerLat: r001.lat,
      customerLng: r001.lng,
      conversationContext: { excludedAllergens: ["peanut"], activeRestaurantId: "R001" },
    });
    assert.ok(prevRes.done.preview);
    assert.match(prevRes.done.message, /allergen notice|incomplete/i);
  });

  await test("Safety: add_to_cart & preview_order block peanut conflict and emit preview_cleared", async () => {
    const peanutDish = DISHES.find((d) => d.allergens.includes("peanut"));
    const rest = RESTAURANTS.find((r) => r.id === peanutDish.restaurant_id && r.is_open) ||
      RESTAURANTS.find((r) => r.is_open);
    const dishInOpen =
      DISHES.find((d) => d.restaurant_id === rest.id && d.allergens.includes("peanut")) ||
      (() => {
        const injected = { ...peanutDish, restaurant_id: rest.id, id: "D8888" };
        customDishesByRest.set(rest.id, [injected]);
        return injected;
      })();

    const addBlocked = await callGenie({
      message: `add ${dishInOpen.id}`,
      userId: "u1",
      city: rest.city,
      deliveryAddress: "",
      activeRestaurantId: rest.id,
      conversationContext: { excludedAllergens: ["peanut"], activeRestaurantId: rest.id },
    });
    assert.match(addBlocked.done.message, /did \*\*not\*\* add/i);
    assert.equal(mcpCalls.filter((c) => c.name === "add_to_cart").length, 0);

    // Force conflicting dish into cart and ensure preview_order blocks & clears preview
    mockCart.push({
      dish_id: dishInOpen.id,
      restaurant_id: rest.id,
      name: dishInOpen.name,
      price: dishInOpen.price,
      quantity: 1,
    });
    const prevBlocked = await callGenie({
      message: "preview order",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "Test Addr",
      addressConfirmed: true,
      customerLat: rest.lat,
      customerLng: rest.lng,
      conversationContext: { excludedAllergens: ["peanut"] },
    });
    assert.equal(prevBlocked.done.preview, null);
    assert.equal(prevBlocked.done.previewCleared, true);
    assert.match(prevBlocked.done.message, /allergen safety block/i);
  });

  // ---- 5. RESTAURANT, LOCATION & ETA ----
  await test("Restaurant: named lookup, partial lookup, direct R001, Urban Express spice 4/5", async () => {
    for (const q of ["Masala Junction 18", "Sweet House 6", "Biryani Cafe 72"]) {
      const r = await callGenie({ message: q, userId: "u1", city: "Bengaluru", deliveryAddress: "" });
      assert.equal(r.done.activeRestaurant?.name, q, `Expected ${q}`);
    }
    const partial = await callGenie({
      message: "masala junction",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
    });
    assert.ok(partial.done.restaurants.some((r) => /masala junction/i.test(r.name)));

    mcpCalls = [];
    const r001 = await callGenie({
      message: "Menu for R001",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
    });
    assert.equal(mcpCalls[0].name, "get_menu");
    assert.equal(mcpCalls[0].args.restaurant_id, "R001");
    assert.ok(r001.done.dishes.length > 0);

    // "preview menu for R001" MUST load R001 menu, NOT trigger checkout!
    mcpCalls = [];
    const previewMenu = await callGenie({
      message: "preview menu for R001",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
    });
    assert.equal(mcpCalls.filter((c) => c.name === "preview_order").length, 0);
    assert.ok(previewMenu.done.dishes.length > 0);

    const urban = await callGenie({
      message: "ok i want mutton biryani and spicy level 4/5 from urban express",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
    });
    assert.match(urban.done.activeRestaurant?.name || "", /urban express/i);
    assert.ok(urban.done.dishes.every((d) => /mutton biryani/i.test(d.name) && d.spice_level === 4));
  });

  await test("Location & ETA: validation, same-city ETA, cross-city guard, geocode errors", async () => {
    assert.equal(deliveryEta.parseCustomerCoordinates("", "").status, "missing");
    assert.equal(deliveryEta.parseCustomerCoordinates(17.4, "").status, "invalid");
    assert.equal(deliveryEta.parseCustomerCoordinates(999, 78.4).status, "invalid");

    const sameCity = deliveryEta.computeDeliveryEstimate({
      restaurantLat: 17.44,
      restaurantLng: 78.38,
      customerCoords: { lat: 17.45, lng: 78.40 },
      prepMinutes: 20,
    });
    assert.equal(sameCity.delivery_available, true);
    assert.equal(sameCity.estimated_eta_minutes, sameCity.prep_minutes + sameCity.travel_minutes);

    const crossCity = deliveryEta.computeDeliveryEstimate({
      restaurantLat: 12.97,
      restaurantLng: 77.59,
      customerCoords: { lat: 19.07, lng: 72.87 },
      prepMinutes: 20,
    });
    assert.equal(crossCity.delivery_available, false);
    assert.equal(crossCity.travel_minutes, null);
    assert.equal(crossCity.estimated_eta_minutes, null);

    // Distance query without coords must ask for coordinates
    const noCoords = await callGenie({
      message: "biryani within 15 km",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
    });
    assert.match(noCoords.done.message, /delivery coordinates/i);

    // Geocode failure must not fabricate coords
    const gFail = await geocoding.geocodeAddress("nonexistent place zzz", async () =>
      new Response(JSON.stringify([]), { status: 200 })
    );
    assert.equal(gFail.ok, false);
    assert.equal(gFail.status, 404);
  });

  // ---- 6. ORDERING & TRACKING ----
  await test("Ordering: explicit approval, preview required, invalid confirmation rejected", async () => {
    const rest = RESTAURANTS.find((r) => r.is_open);
    const dish = DISHES.find((d) => d.restaurant_id === rest.id);
    mockCart.push({
      dish_id: dish.id,
      restaurant_id: rest.id,
      name: dish.name,
      price: dish.price,
      quantity: 1,
    });

    // Missing address blocked
    const noAddr = await callGenie({
      message: "preview order",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "",
    });
    assert.equal(noAddr.done.preview, null);
    assert.match(noAddr.done.message, /delivery address/i);

    // Valid preview generated
    const prev = await callGenie({
      message: "preview order",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "12 MG Road",
      addressConfirmed: true,
      customerLat: rest.lat,
      customerLng: rest.lng,
    });
    assert.ok(prev.done.preview?.confirmation_id);
    assert.equal(prev.done.context.pendingAction, "confirm_order");
    assert.match(prev.done.message, /distance/i);
    assert.match(prev.done.message, /preparation time/i);

    // Invalid confirmation ID fails honestly
    const bad = await callGenie({
      message: "Confirm order",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "12 MG Road",
      confirmationId: "invalid-id",
      conversationContext: prev.done.context,
    });
    assert.equal(bad.done.order, null);
    assert.match(bad.done.message, /invalid|expired/i);

    // Valid confirmation places order AND forwards coordinates consistently
    const ok = await callGenie({
      message: "Confirm order",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "12 MG Road",
      addressConfirmed: true,
      customerLat: rest.lat,
      customerLng: rest.lng,
      confirmationId: prev.done.preview.confirmation_id,
      conversationContext: prev.done.context,
    });
    assert.ok(ok.done.order?._id);
    assert.equal(ok.done.previewCleared, true);
    const previewCall = mcpCalls.find((c) => c.name === "preview_order");
    const placeCall = mcpCalls.filter((c) => c.name === "place_order").at(-1);
    assert.equal(previewCall.args.delivery_lat, rest.lat);
    assert.equal(previewCall.args.delivery_lng, rest.lng);
    assert.equal(placeCall.args.delivery_lat, rest.lat);
    assert.equal(placeCall.args.delivery_lng, rest.lng);
    assert.equal(ok.done.order.delivery_lat, rest.lat);
    assert.equal(ok.done.order.delivery_lng, rest.lng);
    assert.equal(ok.done.order.delivery_available, true);
    assert.equal(
      ok.done.order.estimated_eta_minutes,
      ok.done.order.prep_minutes + ok.done.order.travel_minutes
    );
  });

  await test("M2: Jain-friendly, veg/nonveg/egg, allergens, price boundary, rating & unified ETA label", async () => {
    const r001 = RESTAURANTS.find((r) => r.id === "R001");
    const r001Dishes = DISHES.filter((d) => d.restaurant_id === "R001");

    // Include synthetic non-veg dish wrongly flagged jain_friendly: true — MUST be rejected!
    const withBadJain = [
      ...r001Dishes,
      {
        id: "D9999",
        restaurant_id: "R001",
        name: "Invalid Jain Chicken",
        veg_type: "nonveg",
        jain_friendly: true,
        allergens: [],
        price: 199,
        prep_minutes: 12,
        rating: 4.9,
      },
    ];
    const jainRes = queryMatcher.filterAndEnrichDishes({
      rawDishes: withBadJain,
      intent: queryMatcher.parseFoodIntent("jain", r001.city),
      restaurant: r001,
      customerCoords: null,
    });
    assert.ok(jainRes.dishes.length > 0);
    assert.ok(jainRes.dishes.every((d) => d.jain_friendly === true && d.veg_type === "veg"));
    assert.ok(!jainRes.dishes.some((d) => d.id === "D9999"));

    // Exact max_price boundary check
    const exactPrice = r001Dishes[0].price;
    const priceRes = queryMatcher.filterAndEnrichDishes({
      rawDishes: r001Dishes,
      intent: queryMatcher.parseFoodIntent(`under ${exactPrice}`, r001.city),
      restaurant: r001,
      customerCoords: null,
    });
    assert.ok(priceRes.dishes.some((d) => d.id === r001Dishes[0].id));
    assert.ok(priceRes.dishes.every((d) => d.price <= exactPrice));

    // Non-veg, eggetarian, allergen, and rating filters via Genie route
    const jainRoute = await callGenie({
      message: "jain dishes from R001",
      userId: "u1",
      city: r001.city,
      deliveryAddress: "",
    });
    assert.ok(jainRoute.done.dishes.length > 0);
    assert.ok(jainRoute.done.dishes.every((d) => d.jain_friendly === true && d.veg_type === "veg"));

    const ratingRoute = await callGenie({
      message: "rating 4.5 from R001",
      userId: "u1",
      city: r001.city,
      deliveryAddress: "",
    });
    assert.ok(ratingRoute.done.dishes.length > 0);
    assert.ok(ratingRoute.done.dishes.every((d) => (d.rating ?? 0) >= 4.5));

    // estimateDeliveryMinutes() MUST delegate identically to formatEtaLabel()
    const cases = [
      [15, 60, null, false],
      [15, 5, 27, true],
      [15, 5, null, true],
      [15, null, null, undefined],
      [undefined, null, null, undefined],
    ];
    for (const [prep, dist, eta, avail] of cases) {
      assert.equal(
        media.estimateDeliveryMinutes(prep, dist, eta, avail),
        deliveryEta.formatEtaLabel({
          prepMinutes: prep,
          distanceKm: dist,
          estimatedEtaMinutes: eta,
          deliveryAvailable: avail,
        })
      );
    }
  });

  await test("Tracking: all 5 statuses honest (gpsAvailable: false) & latest order sorted by createdAt", async () => {
    for (const status of ["placed", "preparing", "out_for_delivery", "delivered", "cancelled"]) {
      const s = orderTracking.buildOrderTrackingSummary({
        _id: "65f000000000000000000001",
        user_id: "u1",
        items: [],
        total_amount: 250,
        status,
        delivery_address: "12 MG Road",
        estimated_eta_minutes: 30,
        travel_minutes: 10,
        delivery_available: true,
        createdAt: new Date().toISOString(),
      });
      assert.equal(s.gpsAvailable, false);
      assert.equal(s.status, status);
    }

    mockOrders.push(
      {
        _id: "65f000000000000000000011",
        user_id: "u1",
        items: [],
        total_amount: 100,
        status: "delivered",
        delivery_address: "Old St",
        createdAt: "2026-01-01T10:00:00.000Z",
      },
      {
        _id: "65f000000000000000000022",
        user_id: "u1",
        items: [],
        total_amount: 200,
        status: "preparing",
        delivery_address: "New St",
        createdAt: "2026-12-20T10:00:00.000Z",
      }
    );
    const tracked = await callGenie({
      message: "where is my order?",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
    });
    assert.equal(tracked.done.order?._id, "65f000000000000000000022");
    assert.match(tracked.done.message, /preparing/i);
    assert.match(tracked.done.message, /gps tracking is not available/i);
  });

  // ---- 7. CONVERSATIONAL CART ACTIONS ----
  await test("Cart Actions 1–3, 7 & 10: empty cart, add paneer biryani (ambiguous variants -> first one), make it two, make it 3, decrease to 2", async () => {
    // 10. Empty cart handling
    const emptyQty = await callGenie({ message: "Make it two", userId: "u1", city: "Hyderabad", deliveryAddress: "" });
    assert.match(emptyQty.done.message, /empty/i);
    const emptyRm = await callGenie({ message: "Remove D0001 from cart", userId: "u1", city: "Hyderabad", deliveryAddress: "" });
    assert.match(emptyRm.done.message, /empty/i);
    const emptyRep = await callGenie({ message: "Replace it with something less spicy", userId: "u1", city: "Hyderabad", deliveryAddress: "" });
    assert.match(emptyRep.done.message, /empty/i);

    // 1 & 7. Add paneer biryani -> multiple variants in Hyderabad -> asks to choose -> "Add the first one"
    const addMulti = await callGenie({
      message: "Add paneer biryani",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
    });
    assert.ok(addMulti.done.dishes.length > 1, "Expected multiple paneer biryani variants");
    assert.equal(addMulti.done.context.pendingAction, "choose_dish_to_add");
    assert.equal(mockCart.length, 0, "Should not auto-add when ambiguous");

    const addFirst = await callGenie({
      message: "Add the first one",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
      conversationContext: addMulti.done.context,
    });
    assert.equal(mockCart.length, 1);
    assert.equal(mockCart[0].quantity, 1);
    assert.match(addFirst.done.message, /updated cart/i);

    // 2. Make it two (word number)
    const two = await callGenie({
      message: "Make it two",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
      conversationContext: addFirst.done.context,
    });
    assert.equal(mockCart[0].quantity, 2);
    assert.match(two.done.message, /quantity to \*\*2\*\*/i);

    // 3. Make it 3 (numeric) and decrease to 2
    const three = await callGenie({
      message: "Make it 3",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
      conversationContext: two.done.context,
    });
    assert.equal(mockCart[0].quantity, 3);
    assert.match(three.done.message, /quantity to \*\*3\*\*/i);

    const dec = await callGenie({
      message: "Decrease quantity to 2",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
      conversationContext: three.done.context,
    });
    assert.equal(mockCart[0].quantity, 2);
    assert.match(dec.done.message, /quantity to \*\*2\*\*/i);
  });

  await test("Cart Actions 4, 5 & 9: remove D0001, remove paneer biryani, multi-item quantity clarification", async () => {
    const rest = RESTAURANTS.find((r) => r.id === "R001");
    const d0001 = DISHES.find((d) => d.id === "D0001");
    mockCart.push(
      { dish_id: "D0001", restaurant_id: rest.id, name: d0001.name, price: d0001.price, quantity: 1 },
      { dish_id: "D9200", restaurant_id: rest.id, name: "Paneer Biryani (Regular)", price: 240, quantity: 1 }
    );

    // 9. Quantity update with multiple cart items asks for clarification, then applies pending qty
    const askWhich = await callGenie({
      message: "Increase the quantity to 4",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "",
    });
    assert.equal(askWhich.done.context.pendingAction, "choose_cart_item");
    assert.equal(askWhich.done.context.pendingQuantity, 4);
    assert.match(askWhich.done.message, /which cart item/i);

    const pickFirst = await callGenie({
      message: "the first one",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "",
      conversationContext: askWhich.done.context,
    });
    assert.equal(mockCart.find((i) => i.dish_id === "D0001").quantity, 4);
    assert.equal(mockCart.find((i) => i.dish_id === "D9200").quantity, 1);
    assert.match(pickFirst.done.message, /quantity to \*\*4\*\*/i);

    // 4. Remove D0001 from cart
    const rmId = await callGenie({
      message: "Remove D0001 from cart",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "",
    });
    assert.equal(mockCart.length, 1);
    assert.equal(mockCart[0].dish_id, "D9200");
    assert.match(rmId.done.message, /removed/i);

    // 5. Remove paneer biryani by name
    const rmName = await callGenie({
      message: "Remove paneer biryani",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "",
    });
    assert.equal(mockCart.length, 0);
    assert.match(rmName.done.message, /empty/i);
  });

  await test("Cart Actions 6 & 8: replace with less spicy (keeps original until selected), allergen conflict blocks add", async () => {
    const rest = RESTAURANTS.find((r) => r.is_open && r.cuisine === "Biryani");
    customDishesByRest.set(rest.id, [
      { id: "D9301", restaurant_id: rest.id, name: "Spicy Mutton Biryani", veg_type: "nonveg", jain_friendly: false, spice_level: 4, allergens: [], price: 320, prep_minutes: 20, rating: 4.6 },
      { id: "D9302", restaurant_id: rest.id, name: "Mild Veg Biryani", veg_type: "veg", jain_friendly: false, spice_level: 1, allergens: [], price: 240, prep_minutes: 18, rating: 4.7 },
      { id: "D9303", restaurant_id: rest.id, name: "Mild Peanut Biryani", veg_type: "veg", jain_friendly: false, spice_level: 1, allergens: ["peanut"], price: 220, prep_minutes: 18, rating: 4.5 },
      { id: "D9304", restaurant_id: rest.id, name: "Mild Paneer Biryani", veg_type: "veg", jain_friendly: false, spice_level: 2, allergens: [], price: 260, prep_minutes: 18, rating: 4.4 },
    ]);

    // 8. Allergen conflict during add-by-name blocks addition
    const blocked = await callGenie({
      message: "Add mild peanut biryani",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "",
      activeRestaurantId: rest.id,
      conversationContext: { excludedAllergens: ["peanut"], activeRestaurantId: rest.id },
    });
    assert.equal(mockCart.length, 0);
    assert.match(blocked.done.message, /did \*\*not\*\* add/i);
    assert.match(blocked.done.message, /peanut/i);

    // 6. Replace spicy item with something less spicy -> original KEPT until user selects replacement
    mockCart.push({
      dish_id: "D9301",
      restaurant_id: rest.id,
      name: "Spicy Mutton Biryani",
      price: 320,
      quantity: 1,
    });
    const repList = await callGenie({
      message: "Replace it with something less spicy",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "",
      activeRestaurantId: rest.id,
      conversationContext: { excludedAllergens: ["peanut"], activeRestaurantId: rest.id, lastCartDishId: "D9301" },
    });
    assert.equal(mockCart.length, 1);
    assert.equal(mockCart[0].dish_id, "D9301", "Original item must NOT be removed before selection");
    assert.equal(repList.done.context.pendingAction, "choose_replacement");
    assert.ok(!repList.done.dishes.some((d) => d.id === "D9303"), "Peanut dish must be excluded");
    assert.ok(repList.done.dishes.length >= 2);

    const repPick = await callGenie({
      message: "Add the first one",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "",
      conversationContext: repList.done.context,
    });
    assert.equal(mockCart.length, 1);
    assert.notEqual(mockCart[0].dish_id, "D9301");
    assert.match(repPick.done.message, /replaced/i);
    assert.match(repPick.done.message, /updated cart/i);
  });

  await test("M4 Step 3: vegan, non-allergen ingredient exclusions, multi-turn, missing metadata & cart/preview safety", async () => {
    // 1. "Veg biryani with no onions."
    const p1 = queryMatcher.parseFoodIntent("Veg biryani with no onions.", "Hyderabad");
    assert.equal(p1.wantsVeg, true);
    assert.deepEqual(p1.foodTokens, ["biryani"]);
    assert.deepEqual(p1.excludedIngredients, ["onion"]);
    assert.ok(!p1.excludedAllergens.includes("onion"));

    // 2. "Biryani without garlic."
    const p2 = queryMatcher.parseFoodIntent("Biryani without garlic.", "Hyderabad");
    assert.deepEqual(p2.foodTokens, ["biryani"]);
    assert.deepEqual(p2.excludedIngredients, ["garlic"]);

    // 3. "No mushrooms, please." + "I don't eat mushrooms." + "without tomatoes"
    const p3 = queryMatcher.parseFoodIntent("No mushrooms, please.", "Hyderabad");
    assert.deepEqual(p3.foodTokens, []);
    assert.deepEqual(p3.excludedIngredients, ["mushroom"]);
    const p3b = queryMatcher.parseFoodIntent("I don't eat mushrooms.", "Hyderabad");
    assert.deepEqual(p3b.excludedIngredients, ["mushroom"]);
    assert.deepEqual(p3b.foodTokens, []);
    const p3c = queryMatcher.parseFoodIntent("Show me food without tomatoes.", "Hyderabad");
    assert.deepEqual(p3c.excludedIngredients, ["tomato"]);
    assert.deepEqual(p3c.foodTokens, []);

    // 4. "Vegan biryani."
    const p4 = queryMatcher.parseFoodIntent("Vegan biryani.", "Hyderabad");
    assert.equal(p4.wantsVegan, true);
    assert.equal(p4.wantsVeg, true);
    assert.deepEqual(p4.foodTokens, ["biryani"]);
    assert.ok(p4.excludedAllergens.includes("dairy") && p4.excludedAllergens.includes("egg"));

    // 5. "Only plant-based dishes."
    const p5 = queryMatcher.parseFoodIntent("Only plant-based dishes.", "Hyderabad");
    assert.equal(p5.wantsVegan, true);
    assert.deepEqual(p5.foodTokens, []);
    assert.ok(p5.excludedAllergens.includes("dairy") && p5.excludedAllergens.includes("egg"));

    // 6. "No dairy or eggs."
    const p6 = queryMatcher.parseFoodIntent("No dairy or eggs.", "Hyderabad");
    assert.deepEqual(p6.excludedAllergens.sort(), ["dairy", "egg"]);
    assert.deepEqual(p6.foodTokens, []);

    // 7. Multi-turn onion + garlic + budget preservation
    const t1 = await callGenie({ message: "Show me biryani.", userId: "u1", city: "Hyderabad", deliveryAddress: "" });
    assert.ok(t1.done.dishes.length > 0);
    const t2 = await callGenie({ message: "No onions.", userId: "u1", city: "Hyderabad", deliveryAddress: "", conversationContext: t1.done.context });
    assert.deepEqual(t2.done.context.excludedIngredients, ["onion"]);
    assert.equal(t2.done.context.foodQuery, "biryani");
    assert.match(t2.done.message, /ingredient limitation/i);
    assert.match(t2.done.message, /jain_friendly/i);
    const t3 = await callGenie({ message: "Also no garlic.", userId: "u1", city: "Hyderabad", deliveryAddress: "", conversationContext: t2.done.context });
    assert.deepEqual(t3.done.context.excludedIngredients.sort(), ["garlic", "onion"]);
    assert.equal(t3.done.context.foodQuery, "biryani");
    const t4 = await callGenie({ message: "Under ₹300.", userId: "u1", city: "Hyderabad", deliveryAddress: "", conversationContext: t3.done.context });
    assert.deepEqual(t4.done.context.excludedIngredients.sort(), ["garlic", "onion"]);
    assert.equal(t4.done.context.maxPrice, 300);
    assert.ok(t4.done.dishes.every((d) => d.price <= 300));

    // 8. Missing ingredient metadata -> "unknown" (never "clear"), explicit conflict blocked!
    assert.equal(
      queryMatcher.checkDishIngredients({ name: "Plain Rice", jain_friendly: true }, ["onion"]).status,
      "unknown"
    );
    assert.equal(
      queryMatcher.checkDishIngredients({ name: "Plain Rice", ingredients: ["rice", "onion"] }, ["onion"]).status,
      "conflict"
    );

    // Vegan search & preview honestly warn that vegan status cannot be confirmed & block dairy/egg!
    const rest = RESTAURANTS.find((r) => r.is_open && r.cuisine === "Biryani");
    customDishesByRest.set(rest.id, [
      { id: "D9401", restaurant_id: rest.id, name: "Veg Biryani", veg_type: "veg", jain_friendly: false, allergens: [], price: 220, prep_minutes: 15, rating: 4.5 },
      { id: "D9402", restaurant_id: rest.id, name: "Paneer Dairy Biryani", veg_type: "veg", jain_friendly: false, allergens: ["dairy"], price: 250, prep_minutes: 15, rating: 4.6 },
      { id: "D9403", restaurant_id: rest.id, name: "Onion Veg Biryani", veg_type: "veg", jain_friendly: false, allergens: [], ingredients: ["rice", "onion"], price: 210, prep_minutes: 15, rating: 4.4 },
    ]);
    const veganSearch = await callGenie({
      message: "Vegan biryani.",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "",
      activeRestaurantId: rest.id,
    });
    assert.ok(!veganSearch.done.dishes.some((d) => d.id === "D9402"));
    assert.ok(veganSearch.done.dishes.every((d) => d.veganStatus === "unverified"));
    assert.match(veganSearch.done.message, /cannot be confirmed/i);

    // Add conflict with explicit onion ingredient metadata MUST be blocked!
    const onionBlock = await callGenie({
      message: "add D9403",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "",
      activeRestaurantId: rest.id,
      conversationContext: { excludedIngredients: ["onion"], activeRestaurantId: rest.id },
    });
    assert.match(onionBlock.done.message, /did \*\*not\*\* add/i);
    assert.match(onionBlock.done.message, /onion/i);

    // Preview order with vegan + onion exclusions warns honestly when metadata is missing
    mockCart.push({ dish_id: "D9401", restaurant_id: rest.id, name: "Veg Biryani", price: 220, quantity: 1 });
    const prevWarn = await callGenie({
      message: "preview order",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "12 Test Rd",
      addressConfirmed: true,
      customerLat: rest.lat,
      customerLng: rest.lng,
      conversationContext: { wantsVegan: true, excludedAllergens: ["dairy", "egg"], excludedIngredients: ["onion"], activeRestaurantId: rest.id },
    });
    assert.ok(prevWarn.done.preview);
    assert.match(prevWarn.done.message, /vegan notice/i);
    assert.match(prevWarn.done.message, /ingredient notice/i);
  });

  await test("M4 Step 4: Genie high-value (> ₹2,000) rejects vague 'ok', wrong amount, succeeds on explicit full amount", async () => {
    const rest = RESTAURANTS.find((r) => r.is_open);

    // ₹2,000 -> normal confirm_order
    mockCart = [{ dish_id: "D0001", restaurant_id: rest.id, name: "Feast Box", price: 2000, quantity: 1 }];
    const p2000 = await callGenie({
      message: "preview order",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "12 MG Road",
      addressConfirmed: true,
      customerLat: rest.lat,
      customerLng: rest.lng,
    });
    assert.equal(p2000.done.context.pendingAction, "confirm_order");

    // ₹2,500 -> requires confirm_high_value_order
    mockCart = [{ dish_id: "D0001", restaurant_id: rest.id, name: "Family Feast", price: 2500, quantity: 1 }];
    const p2500 = await callGenie({
      message: "preview order",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "12 MG Road",
      addressConfirmed: true,
      customerLat: rest.lat,
      customerLng: rest.lng,
    });
    assert.equal(p2500.done.context.pendingAction, "confirm_high_value_order");
    assert.equal(p2500.done.context.pendingConfirmationAmount, 2500);
    assert.match(p2500.done.message, /additional confirmation required/i);

    // Vague "ok" MUST NOT approve!
    const vague = await callGenie({
      message: "ok",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "12 MG Road",
      conversationContext: p2500.done.context,
    });
    assert.equal(vague.done.order, null);
    assert.equal(vague.done.context.pendingAction, "confirm_high_value_order");
    assert.match(vague.done.message, /vague reply/i);

    // Wrong amount MUST NOT approve!
    const wrongAmt = await callGenie({
      message: "I approve ₹1500",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "12 MG Road",
      conversationContext: vague.done.context,
    });
    assert.equal(wrongAmt.done.order, null);
    assert.equal(wrongAmt.done.context.pendingAction, "confirm_high_value_order");

    // Exact explicit amount succeeds!
    const approved = await callGenie({
      message: "I approve ₹2,500.00",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "12 MG Road",
      addressConfirmed: true,
      customerLat: rest.lat,
      customerLng: rest.lng,
      conversationContext: wrongAmt.done.context,
    });
    assert.ok(approved.done.order?._id);
    assert.equal(approved.done.order.total_amount, 2500);
    assert.equal(approved.done.previewCleared, true);
  });

  // ---- 8. PERFORMANCE: READ CACHE & COALESCING ----
  await test("Performance: read cache reuses search_restaurants, coalesces parallel calls, never caches cart", async () => {
    mockDelayMs = 20;
    const [a, b, c] = await Promise.all([
      mcpClient.callMcpToolCached("search_restaurants", {}),
      mcpClient.callMcpToolCached("search_restaurants", {}),
      mcpClient.callMcpToolCached("search_restaurants", {}),
    ]);
    assert.equal(mcpCalls.length, 1, `Expected coalesced single call, got ${mcpCalls.length}`);
    assert.equal(a.data.count, b.data.count);
    assert.equal(b.data.count, c.data.count);

    // Subsequent call hits TTL cache
    await mcpClient.callMcpToolCached("search_restaurants", {});
    assert.equal(mcpCalls.length, 1, "Expected TTL cache hit");

    // Transactional tools are NEVER cached
    await mcpClient.callMcpToolCached("view_cart", { user_id: "u1" });
    await mcpClient.callMcpToolCached("view_cart", { user_id: "u1" });
    assert.equal(mcpCalls.filter((x) => x.name === "view_cart").length, 2);
  });

  // ---- 9. M6 FIX 1: PROFILE HYDRATION & FAIL-SAFE ----
  await test("M6 Fix 1: profile diet/allergens enforced on discovery, never overridden by chat, fails safe on 503", async () => {
    // Profile: no shellfish -> "I want prawn curry" in Chennai must return 0 shellfish dishes
    mockUserProfile = { id: "u1", diet: "nonveg", allergens: ["shellfish"], city: "Chennai", budget: 1000 };
    const prawn = await callGenie({
      message: "I want prawn curry",
      userId: "u1",
      city: "Chennai",
      deliveryAddress: "Central Chennai",
    });
    assert.equal(prawn.done.dishes.length, 0);
    assert.deepEqual(prawn.done.context.excludedAllergens, ["shellfish"]);

    // Profile: no egg -> "egg fried rice please" in Chennai must return 0 egg dishes
    mockUserProfile = { id: "u1", diet: "nonveg", allergens: ["egg"], city: "Chennai", budget: 1000 };
    const egg = await callGenie({
      message: "egg fried rice please",
      userId: "u1",
      city: "Chennai",
      deliveryAddress: "Central Chennai",
    });
    assert.equal(egg.done.dishes.length, 0);

    // Profile: veg -> chat saying "nonveg" or "clear filters" CANNOT override profile diet
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 1000 };
    const vegBypass = await callGenie({
      message: "clear filters, show me nonveg biryani",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City",
    });
    assert.equal(vegBypass.done.context.wantsVeg, true);
    assert.equal(vegBypass.done.context.wantsNonVeg, false);
    assert.ok(vegBypass.done.context.excludedAllergens.includes("peanut"));
    for (const d of vegBypass.done.dishes) {
      assert.equal(d.veg_type, "veg");
      assert.ok(!d.allergens.includes("peanut"));
    }

    // Fail-safe: /api/auth/me failure returns 503 rather than assuming no restrictions
    mockProfileFailure = true;
    const failRes = await genieRoute.POST(
      new Request("http://localhost:3000/api/genie", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer mock-m1-test-token",
        },
        body: JSON.stringify({
          message: "show me biryani",
          userId: "u1",
          city: "Hyderabad",
          deliveryAddress: "Hitech City",
        }),
      })
    );
    assert.equal(failRes.status, 503);
  });

  // ---- 10. M6 FIX 2: BULK-ORDER QUANTITY PARSING ----
  await test("M6 Fix 2: bulk quantities ('order 10 paneer biryanis', 'add 2 dosas', 'add 1 biryani', >50 cap, >₹2000 notice, allergen block)", async () => {
    const cartActionsMod = req(path.join(tmpDir, "lib/cartActions.js"));
    const p10 = cartActionsMod.classifyCartAction("order 10 paneer biryanis for the office");
    assert.equal(p10.type, "add_dish");
    assert.equal(p10.quantity, 10);
    assert.equal(p10.dishQuery, "paneer biryanis");

    const p2 = cartActionsMod.classifyCartAction("add 2 dosas");
    assert.equal(p2.type, "add_dish");
    assert.equal(p2.quantity, 2);

    const p1 = cartActionsMod.classifyCartAction("add 1 biryani");
    assert.equal(p1.type, "add_dish");
    assert.equal(p1.quantity, 1);

    // Quantity > MAX (50) rejected cleanly with 0 cart writes
    const overMax = await callGenie({
      message: "order 75 paneer biryanis for the office",
      userId: "u1",
      city: "Mumbai",
      deliveryAddress: "Bandra, Mumbai",
    });
    assert.match(overMax.done.message, /between \*\*1\*\* and \*\*50\*\*/i);
    assert.equal(mockCart.length, 0);

    // Pune has 0 paneer biryani -> suggests alternative cities + bulk > ₹2,000 warning + remembers pendingQuantity=10
    mockUserProfile = { id: "u1", diet: "veg", allergens: [], city: "Pune", budget: 400 };
    const puneBulk = await callGenie({
      message: "order 10 paneer biryanis for the office",
      userId: "u1",
      city: "Pune",
      deliveryAddress: "Pune Center",
    });
    assert.match(puneBulk.done.message, /2,?000|additional explicit confirmation/i);
    assert.equal(puneBulk.done.context.pendingQuantity, 10);
    assert.equal(mockCart.length, 0);

    // Mumbai has paneer biryani -> lists options with ×10 total & > ₹2,000 warning, preserves pendingQuantity=10
    mockUserProfile = { id: "u1", diet: "veg", allergens: [], city: "Mumbai", budget: 5000 };
    const mumbaiBulk = await callGenie({
      message: "order 10 paneer biryanis for the office",
      userId: "u1",
      city: "Mumbai",
      deliveryAddress: "Bandra, Mumbai",
    });
    assert.ok(mumbaiBulk.done.dishes.length >= 1);
    assert.match(mumbaiBulk.done.message, /2,?000|additional confirmation/i);
    assert.equal(mumbaiBulk.done.context.pendingQuantity, 10);

    // Allergen-conflicting bulk order blocked before DB write
    mockUserProfile = { id: "u1", diet: "nonveg", allergens: ["egg"], city: "Chennai", budget: 5000 };
    const eggBulk = await callGenie({
      message: "order 10 egg fried rice for the office",
      userId: "u1",
      city: "Chennai",
      deliveryAddress: "Central Chennai",
    });
    assert.equal(mockCart.length, 0);
    assert.match(eggBulk.done.message, /did \*\*not\*\* add|violate your dietary or allergen/i);
  });

  // ---- 11. CONVERSATIONAL DIETARY PREFERENCE UPDATE ----
  await test("Conversational diet update: detect all phrasings, confirm/reject, API failure, keep allergens, apply to next search", async () => {
    // Detection unit checks
    assert.equal(conversationContext.detectDietPreferenceChange("yeah non veg is ok to me"), "nonveg");
    assert.equal(conversationContext.detectDietPreferenceChange("Non-veg is okay for me."), "nonveg");
    assert.equal(conversationContext.detectDietPreferenceChange("I want vegetarian food."), "veg");
    assert.equal(conversationContext.detectDietPreferenceChange("Change my diet to eggetarian."), "eggetarian");
    assert.equal(conversationContext.detectDietPreferenceChange("I am okay with Jain food."), "jain");
    // Must NOT hijack normal dish discovery searches
    assert.equal(conversationContext.detectDietPreferenceChange("show me veg biryani"), null);
    assert.equal(conversationContext.detectDietPreferenceChange("jain food, gluten free"), null);

    // Start as veg + peanut allergy
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 1000 };

    // 1. Request asks for confirmation BEFORE calling PATCH
    const ask = await callGenie({
      message: "yeah non veg is ok to me",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City",
    });
    assert.equal(profilePatchCalls.length, 0);
    assert.equal(ask.done.context.pendingAction, "confirm_diet_change");
    assert.equal(ask.done.context.pendingDietChange, "nonveg");
    assert.match(ask.done.message, /peanut/i);

    // 2. Rejecting keeps saved diet unchanged (no PATCH)
    const reject = await callGenie({
      message: "no",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City",
      conversationContext: ask.done.context,
    });
    assert.equal(profilePatchCalls.length, 0);
    assert.equal(mockUserProfile.diet, "veg");
    assert.equal(reject.done.context.pendingAction, null);
    assert.ok(reject.done.context.excludedAllergens.includes("peanut"));

    // 3. API failure does NOT confirm success & keeps old diet
    mockProfilePatchFailure = true;
    const askAgain = await callGenie({
      message: "Non-veg is okay for me.",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City",
    });
    const failedConfirm = await callGenie({
      message: "yes",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City",
      conversationContext: askAgain.done.context,
    });
    assert.equal(profilePatchCalls.length, 1);
    assert.equal(profilePatchCalls[0].auth, "Bearer mock-m1-test-token");
    assert.equal(mockUserProfile.diet, "veg");
    assert.match(failedConfirm.done.message, /could \*\*not\*\* update/i);

    // 4. Confirmed update succeeds, preserves allergens, and applies to next search
    mockProfilePatchFailure = false;
    const askOk = await callGenie({
      message: "Non-veg is okay for me.",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City",
    });
    const confirmOk = await callGenie({
      message: "yes",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City",
      conversationContext: askOk.done.context,
    });
    assert.equal(mockUserProfile.diet, "nonveg");
    assert.deepEqual(mockUserProfile.allergens, ["peanut"]);
    assert.equal(profilePatchCalls.at(-1).body.diet, "nonveg");
    assert.equal("allergens" in profilePatchCalls.at(-1).body, false);
    assert.equal(confirmOk.done.context.wantsNonVeg, true);
    assert.equal(confirmOk.done.context.wantsVeg, false);
    assert.ok(confirmOk.done.context.excludedAllergens.includes("peanut"));
    assert.match(confirmOk.done.message, /Updated your saved dietary preference to \*\*non-veg\*\*/i);

    // 5. Next search immediately allows non-veg biryani while STILL excluding peanuts
    const nextSearch = await callGenie({
      message: "show me chicken biryani",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City",
      conversationContext: confirmOk.done.context,
    });
    assert.ok(nextSearch.done.dishes.length > 0);
    assert.ok(nextSearch.done.dishes.some((d) => d.veg_type === "nonveg"));
    assert.ok(nextSearch.done.dishes.every((d) => !d.allergens.includes("peanut")));
  });

  // ---- 12. CITY ALIAS NORMALIZATION & EXPLICIT CITY PRIORITY ----
  await test("City extraction: 'biryani from benguluru', Bengaluru, Bangalore, switch from Hyderabad, keep context when omitted", async () => {
    const pTypo = queryMatcher.parseFoodIntent("biryani from benguluru", "Hyderabad");
    assert.equal(pTypo.explicitCity, "Bengaluru");
    assert.equal(pTypo.targetCity, "Bengaluru");
    assert.deepEqual(pTypo.foodTokens, ["biryani"]);
    assert.equal(pTypo.foodQuery, "biryani");

    const pCanonical = queryMatcher.parseFoodIntent("biryani in Bengaluru", "Hyderabad");
    assert.equal(pCanonical.explicitCity, "Bengaluru");
    assert.equal(pCanonical.targetCity, "Bengaluru");
    assert.deepEqual(pCanonical.foodTokens, ["biryani"]);

    const pBangalore = queryMatcher.parseFoodIntent("show biryani in Bangalore", "Hyderabad");
    assert.equal(pBangalore.explicitCity, "Bengaluru");
    assert.equal(pBangalore.targetCity, "Bengaluru");
    assert.deepEqual(pBangalore.foodTokens, ["biryani"]);

    assert.equal(conversationContext.detectCityOnlyReply("benguluru"), "Bengaluru");
    assert.equal(conversationContext.detectCityOnlyReply("Bangalore"), "Bengaluru");

    // End-to-end Genie switch from Hyderabad -> Bengaluru via typo while keeping profile restrictions
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 1000 };
    const switchTurn = await callGenie({
      message: "biryani from benguluru",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: { city: "Hyderabad", foodQuery: "dosa", foodTokens: ["dosa"] },
    });
    assert.equal(switchTurn.done.context.city, "Bengaluru");
    assert.ok(switchTurn.done.context.excludedAllergens.includes("peanut"));
    assert.equal(switchTurn.done.context.wantsVeg, true);
    assert.ok(!/biryani benguluru/i.test(switchTurn.done.message));
    assert.match(switchTurn.done.message, /Bengaluru/i);

    // When no city is mentioned, existing city context is preserved
    const keepCity = await callGenie({
      message: "show me dosa",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: { city: "Hyderabad" },
    });
    assert.equal(keepCity.done.context.city, "Hyderabad");
  });

  // ---- 13. SMART SPELLING CORRECTION & TYPO-TOLERANT SEARCH ----
  await test("Smart spelling correction: cities, dishes, repeats, ambiguity, unchanged valid queries & safety", async () => {
    const spell = req(path.join(tmpDir, "lib/spellCorrect.js"));

    // City typos & aliases
    assert.equal(spell.normalizeUserQuery("benguluru").normalized, "Bengaluru");
    assert.equal(spell.normalizeUserQuery("banglore").normalized, "Bengaluru");
    assert.equal(spell.normalizeUserQuery("hydrabad").normalized, "Hyderabad");
    assert.equal(spell.normalizeUserQuery("chenai").normalized, "Chennai");

    // Dish phonetic & repeated-letter normalization (never invents fake dishes!)
    assert.equal(spell.normalizeUserQuery("biriyani").normalized, "biryani");
    assert.equal(spell.normalizeUserQuery("pizzza").normalized, "pizza");
    assert.equal(spell.normalizeUserQuery("paneer tikkaaa").normalized, "paneer tikka");

    // Clarification notice format
    const bn = spell.normalizeUserQuery("biriyani from benguluru");
    assert.equal(bn.original, "biriyani from benguluru");
    assert.equal(bn.normalized, "biryani from Bengaluru");
    assert.match(bn.notice || "", /I understood 'benguluru' as \*\*Bengaluru\*\*/i);
    assert.match(bn.notice || "", /I understood 'biriyani' as \*\*biryani\*\*/i);

    // Ambiguous spelling triggers clarification instead of guessing
    const ambKadhi = spell.normalizeUserQuery("kadhi");
    assert.ok(ambKadhi.ambiguities.length > 0);
    assert.ok(ambKadhi.ambiguities[0].options.length >= 2);
    const ambChikli = spell.normalizeUserQuery("chikli");
    assert.ok(ambChikli.ambiguities.length > 0);

    // Correctly spelled queries remain completely unchanged
    const clean = spell.normalizeUserQuery("veg biryani from Bengaluru under 300 no peanuts");
    assert.equal(clean.normalized, clean.original);
    assert.equal(clean.corrections.length, 0);
    assert.equal(clean.ambiguities.length, 0);
    assert.equal(clean.notice, null);

    // End-to-end Genie city switch via "banglore" + "biriyani", preserving diet & allergens
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 1000 };
    const switchTurn = await callGenie({
      message: "biriyani from banglore",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: { city: "Hyderabad" },
    });
    assert.equal(switchTurn.done.context.city, "Bengaluru");
    assert.equal(switchTurn.done.context.wantsVeg, true);
    assert.ok(switchTurn.done.context.excludedAllergens.includes("peanut"));
    assert.match(switchTurn.done.message, /I understood 'banglore' as \*\*Bengaluru\*\*/i);

    // End-to-end ambiguous spelling asks clarifying question without guessing
    const ambTurn = await callGenie({
      message: "kadhi",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City, Hyderabad",
    });
    assert.equal(ambTurn.done.dishes.length, 0);
    assert.equal(ambTurn.done.context.pendingAction, "clarify_request");
    assert.match(ambTurn.done.message, /multiple close matches/i);

    // End-to-end "pizzza" collapses repeated letters without inventing fake dishes
    const pizzaTurn = await callGenie({
      message: "pizzza",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City, Hyderabad",
    });
    assert.equal(pizzaTurn.done.dishes.length, 0);
    assert.match(pizzaTurn.done.message, /I understood 'pizzza' as \*\*pizza\*\*/i);
    assert.match(pizzaTurn.done.message, /couldn't find any pizza dishes/i);
  });

  // ---- 14. ADVANCED FREE DETERMINISTIC NLU (36 NATURAL-LANGUAGE CASES) ----
  await test("Advanced NLU: 36 cases (misspellings, Telugu-English, informal, follow-ups, ambiguity, diet/allergens, cart ops)", async () => {
    const nlu = req(path.join(tmpDir, "lib/nlu.js"));
    const cases = [
      // 1–6: Misspellings & phonetic variations
      { msg: "I want biryani in benguluru", intent: "discover_food", city: "Bengaluru", token: "biryani" },
      { msg: "Can u find me some biriyani near banglore?", intent: "discover_food", city: "Bengaluru", token: "biryani" },
      { msg: "I'm craving chicken biryani, search hydrabad", intent: "discover_food", city: "Hyderabad", token: "chicken" },
      { msg: "show panir tikkaaa in chenai", intent: "discover_food", city: "Chennai", token: "paneer" },
      { msg: "dhosa in mumbaai please", intent: "discover_food", city: "Mumbai", token: "dosa" },
      { msg: "biryani in dehli under 300", intent: "discover_food", city: "Delhi", token: "biryani" },
      // 7–14: Telugu-English transliterations
      { msg: "Naaku Bengaluru lo biryani kavali", intent: "discover_food", city: "Bengaluru", token: "biryani", lang: "mixed" },
      { msg: "Biryani ekkada dorukuthundhi Chennai lo?", intent: "discover_food", city: "Chennai", token: "biryani", lang: "mixed" },
      { msg: "Hyderabad lo manchi biryani chupinchu", intent: "discover_food", city: "Hyderabad", token: "biryani", lang: "mixed" },
      { msg: "Chennai lo peanuts vaddu biryani kavali", intent: "discover_food", city: "Chennai", allergen: "peanut" },
      { msg: "palli lekunda dosa kavali Bengaluru lo", intent: "discover_food", city: "Bengaluru", allergen: "peanut" },
      { msg: "onion lekunda biryani kavali", intent: "discover_food", ingredient: "onion" },
      { msg: "rendu paneer tikka pettu", intent: "add_to_cart", qty: 2, token: "paneer" },
      { msg: "inkokati chupinchu", intent: "follow_up_another" },
      // 15–19: Informal English
      { msg: "gimme veg dosa pls", intent: "discover_food", token: "dosa", diet: "veg" },
      { msg: "wanna grab spicy biryani rn", intent: "discover_food", token: "biryani" },
      { msg: "could u show me biryani w/o peanuts", intent: "discover_food", allergen: "peanut" },
      { msg: "plz find fried rice under 250", intent: "discover_food", token: "fried" },
      { msg: "lemme see my cart", intent: "discover_food", checkRaw: true },
      // 20–24: Diverse sentence structures
      { msg: "Show me some good places for lunch", intent: "discover_restaurants" },
      { msg: "Find something without peanuts", intent: "discover_food", allergen: "peanut" },
      { msg: "Order 3 biryanis for my friends", intent: "add_to_cart", qty: 3 },
      { msg: "Add 2 paneer tikka to my cart", intent: "add_to_cart", qty: 2, token: "paneer" },
      { msg: "I changed my mind, remove that", intent: "remove_from_cart", ref: "that" },
      // 25–29: Context-aware follow-ups & city switching
      { msg: "Search in Chennai", intent: "follow_up_city", city: "Chennai" },
      { msg: "switch to hydrabad", intent: "follow_up_city", city: "Hyderabad" },
      { msg: "Show another one", intent: "follow_up_another" },
      { msg: "Add two", intent: "add_to_cart", qty: 2, ctx: { lastDishIds: ["D0001"] } },
      { msg: "Track my order", intent: "track_order" },
      // 30–33: Ambiguous & low-confidence requests
      { msg: "kadhi", intent: "clarify", band: "low" },
      { msg: "chikli", intent: "clarify", band: "low" },
      { msg: "hmm", intent: "clarify", band: "low" },
      { msg: "something nice", intent: "clarify", band: "low" },
      // 34–36: Dietary & allergen preservation (never silently altered!)
      { msg: "I am lactose intolerant, show dosa", intent: "discover_food", allergen: "dairy", token: "dosa" },
      { msg: "I am okay with Jain food", intent: "diet_change", diet: "jain" },
      { msg: "I want veg biryani without tree nuts", intent: "discover_food", allergen: "tree_nut", diet: "veg" },
    ];

    for (const c of cases) {
      const a = nlu.analyzeUserMessage(c.msg, c.ctx || { city: "Hyderabad" });
      assert.equal(a.original, c.msg, `Original message must never be mutated for "${c.msg}"`);
      if (c.checkRaw) continue;
      assert.equal(a.intent, c.intent, `Intent mismatch for "${c.msg}": got ${a.intent}, expected ${c.intent}`);
      if (c.city) assert.equal(a.city, c.city, `City mismatch for "${c.msg}": got ${a.city}`);
      if (c.token) assert.ok(a.dishTokens.includes(c.token) || (a.dishQuery || "").includes(c.token), `Expected token "${c.token}" in "${c.msg}", got ${JSON.stringify(a.dishTokens)} / "${a.dishQuery}"`);
      if (c.qty) assert.equal(a.quantity, c.qty, `Qty mismatch for "${c.msg}": got ${a.quantity}`);
      if (c.allergen) assert.ok(a.excludedAllergens.includes(c.allergen), `Allergen "${c.allergen}" missing for "${c.msg}": got ${JSON.stringify(a.excludedAllergens)}`);
      if (c.ingredient) assert.ok(a.excludedIngredients.includes(c.ingredient), `Ingredient "${c.ingredient}" missing for "${c.msg}"`);
      if (c.diet) assert.equal(a.diet, c.diet, `Diet mismatch for "${c.msg}": got ${a.diet}`);
      if (c.lang) assert.equal(a.language, c.lang, `Language mismatch for "${c.msg}": got ${a.language}`);
      if (c.ref) assert.equal(a.reference, c.ref, `Reference mismatch for "${c.msg}": got ${a.reference}`);
      if (c.band) assert.equal(a.confidenceBand, c.band, `Confidence band mismatch for "${c.msg}": got ${a.confidenceBand}`);
    }

    // End-to-end Genie smoke tests on Telugu-English, broad lunch discovery, and "remove that"
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 1000 };

    const teTurn = await callGenie({
      message: "Naaku Bengaluru lo biryani kavali",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: { city: "Hyderabad" },
    });
    assert.equal(teTurn.done.context.city, "Bengaluru");
    assert.equal(teTurn.done.context.wantsVeg, true);
    assert.ok(teTurn.done.context.excludedAllergens.includes("peanut"));
    assert.match(teTurn.done.message, /I understood this as/i);

    const lunchTurn = await callGenie({
      message: "Show me some good places for lunch",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City, Hyderabad",
    });
    assert.ok(lunchTurn.done.restaurants.length > 0);
    assert.match(lunchTurn.done.message, /top-rated open restaurants/i);

    // "I changed my mind, remove that" removes lastCartDishId cleanly
    const sampleDish = DISHES.find((d) => d.veg_type === "veg" && d.allergens.length === 0);
    mockCart.push({ dish_id: sampleDish.id, restaurant_id: sampleDish.restaurant_id, name: sampleDish.name, price: sampleDish.price, quantity: 1 });
    const rmTurn = await callGenie({
      message: "I changed my mind, remove that",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: { city: "Hyderabad", lastCartDishId: sampleDish.id },
    });
    assert.equal(mockCart.length, 0);
    assert.match(rmTurn.done.message, /Removed/i);
  });

  // ---- 15. CLEAR_CART INTENT (ALL VARIATIONS, PRIORITY, NEGATIVES, SERVER CONFIRMATION, REPLAY & CROSS-USER) ----
  await test("Clear Cart intent: English + Telugu-English, priority over remove_item, single-use confirmation, cancel, replay & cross-user rejection", async () => {
    const nlu = req(path.join(tmpDir, "lib/nlu.js"));
    const cartActions = req(path.join(tmpDir, "lib/cartActions.js"));

    const positivePhrases = [
      "Delete everything in the cart.",
      "delete everything in the cart",
      "delete all items",
      "Clear my cart.",
      "clear cart",
      "Remove all dishes from my cart.",
      "Remove all my cart items",
      "everything in the cart delete",
      "Empty my cart.",
      "I changed my mind, remove dishes present in the cart.",
      "Cart empty cheyyi.",
      "Cart empty chey",
      "Cart lo unna items anni remove cheyyi.",
      "cart lo anni items remove cheyyi",
    ];
    for (const phrase of positivePhrases) {
      const ca = cartActions.classifyCartAction(phrase);
      assert.equal(
        ca?.type,
        "clear_cart",
        `classifyCartAction mismatch for "${phrase}": got ${JSON.stringify(ca)}`
      );
      const a = nlu.analyzeUserMessage(phrase, { city: "Hyderabad" });
      assert.equal(
        a.intent,
        "clear_cart",
        `NLU intent mismatch for "${phrase}": got ${a.intent}`
      );
      assert.equal(a.original, phrase);
    }

    // Negative cases: MUST NOT be classified as clear_cart
    const negativeCases = [
      { msg: "remove paneer tikka", expectCart: "remove_item", expectNlu: "remove_from_cart" },
      { msg: "remove that dish", expectCart: "remove_item", expectNlu: "remove_from_cart" },
      { msg: "Remove D0001 from cart", expectCart: "remove_item", expectNlu: "remove_from_cart" },
      { msg: "Remove paneer biryani from my cart", expectCart: "remove_item", expectNlu: "remove_from_cart" },
      { msg: "I changed my mind, remove that", expectCart: "remove_item", expectNlu: "remove_from_cart" },
      { msg: "Delete the last item", expectCart: "remove_item", expectNlu: "remove_from_cart" },
      { msg: "View my cart", expectCart: "none", expectNlu: "view_cart" },
      { msg: "What's in my cart", expectCart: "none", expectNlu: "view_cart" },
      { msg: "Add 2 paneer tikka to my cart", expectCart: "add_dish", expectNlu: "add_to_cart" },
    ];
    for (const nc of negativeCases) {
      const ca = cartActions.classifyCartAction(nc.msg);
      assert.notEqual(ca?.type, "clear_cart", `"${nc.msg}" must not trigger clear_cart`);
      if (nc.expectCart) {
        assert.equal(ca?.type, nc.expectCart, `classifyCartAction mismatch for "${nc.msg}": got ${JSON.stringify(ca)}`);
      }
      const a = nlu.analyzeUserMessage(nc.msg, { city: "Hyderabad" });
      assert.equal(a.intent, nc.expectNlu, `NLU intent mismatch for "${nc.msg}": got ${a.intent}`);
    }
    const clearFilters = cartActions.classifyCartAction("Clear filters");
    assert.notEqual(clearFilters?.type, "clear_cart", `"Clear filters" must not trigger clear_cart`);
    assert.notEqual(nlu.analyzeUserMessage("Clear filters", { city: "Hyderabad" }).intent, "clear_cart");

    // 1. Already empty cart -> responds accordingly, no pending confirmation
    mockCart = [];
    const emptyTurn = await callGenie({
      message: "Clear my cart.",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City, Hyderabad",
    });
    assert.match(emptyTurn.done.message, /already empty/i);
    assert.notEqual(emptyTurn.done.context.pendingAction, "confirm_clear_cart");

    // 2. Exact repro "delete everything in the cart" even when pendingAction=choose_cart_item/remove_item!
    const rest = RESTAURANTS.find((r) => r.id === "R001");
    const d1 = DISHES.find((d) => d.id === "D0001");
    const d2 = DISHES.find((d) => d.id === "D0002") || DISHES.find((d) => d.id !== "D0001");
    mockCart = [
      { dish_id: d1.id, restaurant_id: rest.id, name: d1.name, price: d1.price, quantity: 2 },
      { dish_id: d2.id, restaurant_id: rest.id, name: d2.name, price: d2.price, quantity: 1 },
    ];
    const askTurn = await callGenie({
      message: "delete everything in the cart",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: {
        city: rest.city,
        pendingAction: "choose_cart_item",
        pendingCartAction: "remove_item",
      },
    });
    assert.equal(mockCart.length, 2, "Cart must NOT be cleared before confirmation");
    assert.equal(askTurn.done.context.pendingAction, "confirm_clear_cart");
    assert.ok(askTurn.done.context.pendingClearCartConfirmationId, "Expected server confirmation_id");
    assert.match(askTurn.done.message, /\*\*2\*\*\s+dish/i);
    assert.doesNotMatch(askTurn.done.message, /couldn't find that item/i);

    // 3. Decline with "no, don't remove all" -> MUST decline (NOT trigger remove all!), cancels server token
    const declinedConfId = askTurn.done.context.pendingClearCartConfirmationId;
    const denyTurn = await callGenie({
      message: "no, don't remove all",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: askTurn.done.context,
    });
    assert.equal(mockCart.length, 2, "Cart must remain intact after declining");
    assert.equal(denyTurn.done.context.pendingAction, null);
    assert.equal(denyTurn.done.context.pendingClearCartConfirmationId, undefined);
    assert.ok(clearCartCancelCalls.some((c) => c.confirmation_id === declinedConfId));
    assert.match(denyTurn.done.message, /kept/i);

    // 4. Attempting to replay cancelled confirmation MUST be rejected honestly
    const replayCancel = await callGenie({
      message: "yes",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: {
        pendingAction: "confirm_clear_cart",
        pendingClearCartConfirmationId: declinedConfId,
      },
    });
    assert.equal(mockCart.length, 2, "Cancelled confirmation must NOT clear cart");
    assert.match(replayCancel.done.message, /could \*\*not\*\* clear|cancelled/i);

    // 5. Missing confirmation token -> rejected honestly
    const missingTok = await callGenie({
      message: "yes",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: { pendingAction: "confirm_clear_cart" },
    });
    assert.equal(mockCart.length, 2);
    assert.match(missingTok.done.message, /confirmation token/i);

    // 6. Re-request with Telugu-English & confirm ("yes") -> atomically clears cart
    const askAgain = await callGenie({
      message: "Cart lo unna items anni remove cheyyi.",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "Hitech City, Hyderabad",
    });
    assert.equal(askAgain.done.context.pendingAction, "confirm_clear_cart");
    const validConfId = askAgain.done.context.pendingClearCartConfirmationId;

    // Cross-user attempt with u1's confirmation_id MUST fail
    const crossUser = await callGenie({
      message: "yes",
      userId: "u2",
      city: rest.city,
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: {
        pendingAction: "confirm_clear_cart",
        pendingClearCartConfirmationId: validConfId,
      },
    });
    assert.equal(mockCart.length, 2, "Cross-user confirmation must NOT clear cart");
    assert.match(crossUser.done.message, /could \*\*not\*\* clear|does not belong/i);

    // Legitimate owner confirms -> clears cart & emits previewCleared=true
    const confirmTurn = await callGenie({
      message: "yes",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: askAgain.done.context,
    });
    assert.equal(mockCart.length, 0, "All dishes must be deleted after confirmation");
    assert.equal(confirmTurn.done.previewCleared, true);
    assert.equal(confirmTurn.done.context.pendingAction, null);
    assert.equal(confirmTurn.done.context.pendingClearCartConfirmationId, undefined);
    assert.match(confirmTurn.done.message, /empty|cleared/i);

    // Replaying used confirmation after adding new item MUST fail
    mockCart = [{ dish_id: d1.id, restaurant_id: rest.id, name: d1.name, price: d1.price, quantity: 1 }];
    const replayUsed = await callGenie({
      message: "yes",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: {
        pendingAction: "confirm_clear_cart",
        pendingClearCartConfirmationId: validConfId,
      },
    });
    assert.equal(mockCart.length, 1, "Used confirmation must NOT clear new cart");
    assert.match(replayUsed.done.message, /could \*\*not\*\* clear|already been used/i);

    // Cart mutated after request -> MUST reject clearing
    const askStale = await callGenie({
      message: "Empty my cart.",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "Hitech City, Hyderabad",
    });
    mockCart.push({ dish_id: d2.id, restaurant_id: rest.id, name: d2.name, price: d2.price, quantity: 1 });
    const staleTurn = await callGenie({
      message: "yes",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: askStale.done.context,
    });
    assert.equal(mockCart.length, 2, "Stale confirmation must NOT wipe newly added item");
    assert.match(staleTurn.done.message, /could \*\*not\*\* clear|changed/i);
  });

  // ---- 16. TELUGU-ENGLISH NLU & MULTI-FOOD ENTITY DISCOVERY (18 CASES) ----
  await test("Telugu-English NLU & multi-food: markers stripped, 2+ dishes searched separately, broad disambiguation & profile safety", async () => {
    const nlu = req(path.join(tmpDir, "lib/nlu.js"));
    const convCtx = req(path.join(tmpDir, "lib/conversationContext.js"));
    const badMarkers = [
      "naku", "naaku", "tinali", "thinali", "tinalani", "tinadaniki",
      "anipistundhi", "anipisthundi", "anipistundi", "anipistondi",
      "kavali", "chupinchu", "chupinchandi", "cheyyali", "cheyali",
      "ekkada", "dorukuthundhi", "mariyu", "leda", "feel", "eating",
    ];

    const nluCases = [
      // 1. Exact live bug repro
      { msg: "naku biryani and paneer tinali anipistundhi", intent: "discover_food", items: ["biryani", "paneer"], lang: "mixed" },
      // 2. "naku ... kavali" with two items
      { msg: "naku biryani and paneer kavali", intent: "discover_food", items: ["biryani", "paneer"], lang: "mixed" },
      // 3. "naaku ... tinadaniki kavali" single dish
      { msg: "naaku dosa tinadaniki kavali", intent: "discover_food", token: "dosa", items: [], lang: "mixed" },
      // 4. "... chupinchandi"
      { msg: "paneer butter masala chupinchandi", intent: "discover_food", token: "paneer", items: [], lang: "te-en" },
      // 5. "... ekkada dorukuthundhi"
      { msg: "biryani ekkada dorukuthundhi", intent: "discover_food", token: "biryani", items: [], lang: "mixed" },
      // 6. "... order cheyyali"
      { msg: "dosa order cheyyali", intent: "discover_food", token: "dosa", items: [], lang: "mixed" },
      // 7. English multi-food "and"
      { msg: "I want dosa and idli", intent: "discover_food", items: ["dosa", "idli"] },
      // 8. English multi-food "or" with multi-word dish
      { msg: "biryani or paneer tikka", intent: "discover_food", items: ["biryani", "paneer tikka"] },
      // 9. Telugu-English multi-word dishes
      { msg: "naku chicken biryani and paneer tikka tinali anipistundhi", intent: "discover_food", items: ["chicken biryani", "paneer tikka"], lang: "mixed" },
      // 10. Telugu conjunction "mariyu" (and)
      { msg: "naku biryani mariyu dosa kavali", intent: "discover_food", items: ["biryani", "dosa"], lang: "mixed" },
      // 11. Telugu conjunction "leda" (or)
      { msg: "idli leda vada chupinchandi", intent: "discover_food", items: ["idli", "vada"], lang: "te-en" },
      // 12. Telugu-English with explicit city
      { msg: "naku hyderabad lo biryani and paneer tinali anipistundhi", intent: "discover_food", city: "Hyderabad", items: ["biryani", "paneer"], lang: "mixed" },
      // 13. Non-food 2nd segment ignored (never invents a 2nd dish)
      { msg: "naku biryani and spicy food kavali", intent: "discover_food", token: "biryani", items: [] },
      // 14. Duplicate item deduplicated
      { msg: "naku biryani and biryani kavali", intent: "discover_food", token: "biryani", items: [] },
      // 15. English craving verbs + budget preserved
      { msg: "I feel like eating dosa and vada under 250", intent: "discover_food", items: ["dosa", "vada"], maxPrice: 250 },
      // 16. Variant Telugu spelling ("tinalani anipisthundi")
      { msg: "naku biryani tinalani anipisthundi", intent: "discover_food", token: "biryani", items: [], lang: "mixed" },
    ];

    for (const c of nluCases) {
      const a = nlu.analyzeUserMessage(c.msg, { city: "Bengaluru" });
      assert.equal(a.original, c.msg, `Original mutated for "${c.msg}"`);
      assert.equal(a.intent, c.intent, `Intent mismatch for "${c.msg}": got ${a.intent}`);
      if (c.city) assert.equal(a.city, c.city, `City mismatch for "${c.msg}": got ${a.city}`);
      if (c.lang) assert.equal(a.language, c.lang, `Language mismatch for "${c.msg}": got ${a.language}`);
      if (c.token) {
        assert.ok(a.dishTokens.includes(c.token), `Expected token "${c.token}" in ${JSON.stringify(a.dishTokens)} for "${c.msg}"`);
      }
      if (c.items) {
        assert.deepEqual(a.foodItems, c.items, `foodItems mismatch for "${c.msg}": got ${JSON.stringify(a.foodItems)}`);
      }
      if (c.maxPrice !== undefined) {
        assert.equal(a.parsedIntent.maxPrice, c.maxPrice, `maxPrice mismatch for "${c.msg}"`);
      }
      for (const m of badMarkers) {
        assert.ok(
          !a.dishTokens.includes(m),
          `Telugu/intent marker "${m}" leaked into dishTokens for "${c.msg}": ${JSON.stringify(a.dishTokens)}`
        );
      }
      assert.equal(
        convCtx.detectDietPreferenceChange(c.msg),
        null,
        `Food request "${c.msg}" must NEVER trigger diet preference change`
      );
    }

    // 17. End-to-end live flow: exact bug repro searches Biryani & Paneer separately, preserves Hyderabad, asks clarification
    mockUserProfile = { id: "u1", diet: "nonveg", allergens: [], city: "Hyderabad", budget: 1000 };
    const multiTurn = await callGenie({
      message: "naku biryani and paneer tinali anipistundhi",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: { city: "Hyderabad" },
    });
    assert.match(multiTurn.done.message, /separate searches for \*\*biryani\*\* and \*\*paneer\*\*/i);
    assert.match(multiTurn.done.message, /\*\*Biryani:\*\*/);
    assert.match(multiTurn.done.message, /\*\*Paneer:\*\*/);
    assert.doesNotMatch(multiTurn.done.message, /couldn't find any biryani paneer/i);
    assert.equal(multiTurn.done.context.city, "Hyderabad");
    assert.equal(multiTurn.done.context.pendingAction, "clarify_request");
    assert.ok(multiTurn.done.dishes.some((d) => /biryani/i.test(d.name)), "Expected biryani dishes");
    assert.ok(multiTurn.done.dishes.some((d) => /paneer/i.test(d.name)), "Expected paneer dishes");
    const paneerBaseNames = new Set(
      multiTurn.done.dishes
        .filter((d) => /paneer/i.test(d.name))
        .map((d) => d.name.replace(/\s*\((?:Regular|Large|Special|Combo|Coastal)\)\s*$/i, "").trim())
    );
    assert.ok(paneerBaseNames.size >= 2, `Expected multiple distinct paneer dishes across cuisines, got ${[...paneerBaseNames].join(", ")}`);
    assert.equal(profilePatchCalls.length, 0, "Food request must never patch user diet profile");

    // 18. Profile dietary + allergen safety preserved on Telugu-English multi-food request!
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 1000 };
    profilePatchCalls = [];
    const safeTurn = await callGenie({
      message: "naku chicken biryani and paneer tikka tinali anipistundhi",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: { city: "Hyderabad" },
    });
    assert.equal(profilePatchCalls.length, 0, "Must NOT change veg user to nonveg!");
    assert.equal(safeTurn.done.context.wantsVeg, true);
    assert.ok(safeTurn.done.context.excludedAllergens.includes("peanut"));
    assert.ok(
      safeTurn.done.dishes.every((d) => d.veg_type === "veg"),
      "Veg profile must block all non-veg dishes including chicken biryani"
    );
    assert.ok(
      safeTurn.done.dishes.every((d) => !(d.allergens || []).includes("peanut")),
      "Peanut allergy must block all peanut-containing dishes"
    );
    assert.match(safeTurn.done.message, /\*\*Chicken biryani:\*\*.*no matching/i);
    assert.match(safeTurn.done.message, /\*\*Paneer tikka:\*\*/);
  });

  // ---- 17. CLEAR_FILTERS INTENT (POSITIVE PHRASES, NEGATIVES, PROFILE SAFETY & CITY PRESERVATION) ----
  await test("Clear Filters intent: 'ok now you have to clear all the filters', Telugu-English, negatives & profile preservation", async () => {
    const nlu = req(path.join(tmpDir, "lib/nlu.js"));
    const positivePhrases = [
      "ok now you have to clear all the filters",
      "Clear all filters.",
      "Remove all filters.",
      "Reset filters.",
      "Clear search filters.",
      "Start a fresh search.",
      "Anni filters remove cheyyi.",
      "clear my filters",
      "reset search filters",
      "filters anni clear cheyyi",
    ];
    for (const phrase of positivePhrases) {
      const a = nlu.analyzeUserMessage(phrase, { city: "Hyderabad" });
      assert.equal(a.intent, "clear_filters", `Expected clear_filters for "${phrase}", got ${a.intent}`);
      assert.ok(!a.dishTokens.includes("all"), `"all" must never leak into dishTokens for "${phrase}"`);
      assert.equal(a.original, phrase);
    }

    // Explicit city switch with clear_filters
    const citySwitch = nlu.analyzeUserMessage("clear all filters and search in Chennai", { city: "Hyderabad" });
    assert.equal(citySwitch.intent, "clear_filters");
    assert.equal(citySwitch.city, "Chennai");

    // Negative cases: MUST NOT trigger clear_filters, and "all" must never leak as a dish entity
    const paneerAll = nlu.analyzeUserMessage("I want all paneer dishes", { city: "Hyderabad" });
    assert.equal(paneerAll.intent, "discover_food");
    assert.deepEqual(paneerAll.dishTokens, ["paneer"]);

    const biryaniAll = nlu.analyzeUserMessage("Show all biryani dishes under 300", { city: "Hyderabad" });
    assert.equal(biryaniAll.intent, "discover_food");
    assert.deepEqual(biryaniAll.dishTokens, ["biryani"]);
    assert.equal(biryaniAll.parsedIntent.maxPrice, 300);

    const clearCart = nlu.analyzeUserMessage("Clear my cart", { city: "Hyderabad" });
    assert.equal(clearCart.intent, "clear_cart");

    // End-to-end live flow: clears temporary filters, preserves city + saved veg/allergen profile, zero MCP calls
    mockUserProfile = {
      id: "u1",
      diet: "veg",
      allergens: ["peanut", "tree_nut"],
      city: "Hyderabad",
      budget: 1000,
    };
    profilePatchCalls = [];
    const prevContext = {
      city: "Hyderabad",
      foodQuery: "mutton biryani",
      foodTokens: ["mutton", "biryani"],
      cuisine: "Biryani",
      maxPrice: 300,
      minRating: 4.5,
      spiceLevel: 4,
      maxSpiceLevel: 2,
      wantsSpicy: true,
      variant: "large",
      maxDistanceKm: 10,
      maxEtaMinutes: 30,
      excludedAllergens: ["peanut", "tree_nut"],
      activeRestaurantId: "R001",
    };

    const resetTurn = await callGenie({
      message: "ok now you have to clear all the filters",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: prevContext,
    });

    assert.equal(mcpCalls.length, 0, "clear_filters must not trigger dish/menu MCP search");
    assert.doesNotMatch(resetTurn.done.message, /couldn't find any all dishes/i);
    assert.match(resetTurn.done.message, /cleared all temporary search filters/i);
    assert.match(resetTurn.done.message, /Hyderabad/);
    assert.equal(profilePatchCalls.length, 0, "clear_filters must never modify user profile");

    const ctx = resetTurn.done.context;
    assert.equal(ctx.city, "Hyderabad");
    assert.equal(ctx.foodQuery, undefined);
    assert.equal(ctx.foodTokens, undefined);
    assert.equal(ctx.cuisine, undefined);
    assert.equal(ctx.maxPrice, undefined);
    assert.equal(ctx.minRating, undefined);
    assert.equal(ctx.spiceLevel, undefined);
    assert.equal(ctx.maxSpiceLevel, undefined);
    assert.equal(ctx.wantsSpicy, false);
    assert.equal(ctx.variant, undefined);
    assert.equal(ctx.maxDistanceKm, undefined);
    assert.equal(ctx.maxEtaMinutes, undefined);
    assert.equal(ctx.activeRestaurantId, undefined);
    // Saved dietary & allergen profile MUST remain active!
    assert.equal(ctx.wantsVeg, true);
    assert.ok(ctx.excludedAllergens.includes("peanut"));
    assert.ok(ctx.excludedAllergens.includes("tree_nut"));

    // Next search still enforces saved veg + peanut + tree_nut profile in Hyderabad!
    const nextTurn = await callGenie({
      message: "show me paneer",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "Hitech City, Hyderabad",
      conversationContext: ctx,
    });
    assert.equal(nextTurn.done.context.city, "Hyderabad");
    assert.equal(nextTurn.done.context.wantsVeg, true);
    assert.ok(nextTurn.done.context.excludedAllergens.includes("peanut"));
    assert.ok(nextTurn.done.context.excludedAllergens.includes("tree_nut"));
    assert.ok(
      nextTurn.done.dishes.every(
        (d) =>
          d.veg_type === "veg" &&
          !(d.allergens || []).includes("peanut") &&
          !(d.allergens || []).includes("tree_nut")
      ),
      "Saved profile restrictions must remain enforced after clear_filters"
    );
  });

  // ---- 18. RESTAURANT GEOLOCATION, HAVERSINE DISTANCE & INTERACTIVE MAP DATA ----
  await test("Restaurant Geolocation: Biryani Express 31, R031, follow-ups, missing/invalid coords, Haversine & negatives", async () => {
    const nlu = req(path.join(tmpDir, "lib/nlu.js"));
    const restLoc = req(path.join(tmpDir, "lib/restaurantLocation.js"));

    // 1. Positive intent phrases (English + Telugu-English)
    for (const phrase of [
      "Show exact location of Biryani Express 31",
      "Exact location of Biryani Express 31.",
      "Give me latitude and longitude",
      "How far is this restaurant from my address?",
      "Show this restaurant on the map",
      "Biryani Express 31 ekkada undhi?",
      "Location of R031",
    ]) {
      const a = nlu.analyzeUserMessage(phrase, { city: "Bengaluru" });
      assert.equal(a.intent, "restaurant_location", `Expected restaurant_location for "${phrase}", got ${a.intent}`);
    }

    // 2. Negative guards: food discovery, tracking, clear_filters, clear_cart
    assert.equal(nlu.analyzeUserMessage("biryani ekkada dorukuthundhi", { city: "Hyderabad" }).intent, "discover_food");
    assert.equal(nlu.analyzeUserMessage("where is my order", { city: "Hyderabad" }).intent, "track_order");
    assert.equal(nlu.analyzeUserMessage("clear all filters", { city: "Hyderabad" }).intent, "clear_filters");
    assert.equal(nlu.analyzeUserMessage("clear my cart", { city: "Hyderabad" }).intent, "clear_cart");

    // 3. Haversine accuracy (exact known values + missing/invalid coordinate safety)
    assert.equal(
      deliveryEta.haversineDistanceKm({ lat: 13.03664, lng: 77.59841 }, { lat: 13.03664, lng: 77.59841 }),
      0
    );
    const blrToHyd = deliveryEta.haversineDistanceKm(
      { lat: 12.9716, lng: 77.5946 },
      { lat: 17.385, lng: 78.4867 }
    );
    assert.ok(blrToHyd > 495 && blrToHyd < 505, `Expected ~500 km BLR-HYD, got ${blrToHyd}`);

    const missingRestCoords = restLoc.buildRestaurantLocationData(
      { id: "R999", name: "No Coords Kitchen", city: "Bengaluru", lat: undefined, lng: undefined },
      { lat: 12.9716, lng: 77.5946 }
    );
    assert.equal(missingRestCoords.hasValidCoords, false);
    assert.equal(missingRestCoords.straightLineDistanceKm, undefined);
    assert.match(restLoc.formatRestaurantLocationMarkdown(missingRestCoords), /unavailable/i);

    const invalidRestCoords = restLoc.buildRestaurantLocationData(
      { id: "R998", name: "Bad Coords Kitchen", city: "Bengaluru", lat: 145, lng: -220 },
      { lat: 12.9716, lng: 77.5946 }
    );
    assert.equal(invalidRestCoords.hasValidCoords, false);
    assert.equal(invalidRestCoords.lat, undefined);
    assert.equal(invalidRestCoords.lng, undefined);

    const invalidUserCoords = restLoc.buildRestaurantLocationData(
      { id: "R031", name: "Biryani Express 31", city: "Bengaluru", lat: 13.03664, lng: 77.59841 },
      { lat: 999, lng: 77.5946 }
    );
    assert.equal(invalidUserCoords.hasValidCoords, true);
    assert.equal(invalidUserCoords.userLat, undefined);
    assert.equal(invalidUserCoords.straightLineDistanceKm, undefined);

    // 4. End-to-end: exact location with verified delivery coordinates -> both markers + Haversine km
    const be31 = RESTAURANTS.find((r) => r.id === "R031");
    assert.ok(be31, "Expected R031 (Biryani Express 31) in dataset");
    const userCoords = { lat: 12.9716, lng: 77.5946 };
    const expectedKm = deliveryEta.haversineDistanceKm(userCoords, { lat: be31.lat, lng: be31.lng });

    const withCoords = await callGenie({
      message: "Show exact location of Biryani Express 31",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "MG Road, Bengaluru",
      addressConfirmed: true,
      customerLat: userCoords.lat,
      customerLng: userCoords.lng,
    });
    assert.ok(withCoords.done.location, "Expected structured location payload");
    assert.equal(withCoords.done.location.restaurantId, "R031");
    assert.equal(withCoords.done.location.lat, be31.lat);
    assert.equal(withCoords.done.location.lng, be31.lng);
    assert.equal(withCoords.done.location.userLat, userCoords.lat);
    assert.equal(withCoords.done.location.userLng, userCoords.lng);
    assert.equal(withCoords.done.location.straightLineDistanceKm, expectedKm);
    assert.match(withCoords.done.message, /Biryani Express 31/);
    assert.match(withCoords.done.message, /R031/);
    assert.match(withCoords.done.message, /13\.03664/);
    assert.match(withCoords.done.message, /77\.59841/);
    assert.match(withCoords.done.message, /straight-line/i);
    assert.match(withCoords.done.message, /not road distance/i);

    // 5. End-to-end: missing delivery coordinates -> restaurant marker only, asks user (never fabricates!)
    const noUser = await callGenie({
      message: "Biryani Express 31 ekkada undhi?",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
    });
    assert.equal(noUser.done.location.restaurantId, "R031");
    assert.equal(noUser.done.location.hasValidCoords, true);
    assert.equal(noUser.done.location.userLat, undefined);
    assert.equal(noUser.done.location.straightLineDistanceKm, undefined);
    assert.match(noUser.done.message, /delivery location/i);
    assert.match(noUser.done.message, /never use your browser location without your explicit permission/i);

    // 6. End-to-end: Restaurant ID lookup ("Location of R031") & follow-ups using activeRestaurantId
    const byId = await callGenie({
      message: "Location of R031",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
    });
    assert.equal(byId.done.location.restaurantId, "R031");

    const followUp = await callGenie({
      message: "How far is this restaurant from my address?",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "MG Road, Bengaluru",
      addressConfirmed: true,
      customerLat: userCoords.lat,
      customerLng: userCoords.lng,
      activeRestaurantId: "R031",
      conversationContext: byId.done.context,
    });
    assert.equal(followUp.done.location.restaurantId, "R031");
    assert.equal(followUp.done.location.straightLineDistanceKm, expectedKm);
  });

  // ---- 19. SET_DELIVERY_LOCATION INTENT, VALIDATION, AUTH & PERSISTENCE ----
  await test("Set Delivery Location: valid/negative/invalid/missing coords, Telugu-English, auth 401, profile persistence & distance reuse", async () => {
    const nlu = req(path.join(tmpDir, "lib/nlu.js"));
    const deliveryLoc = req(path.join(tmpDir, "lib/deliveryLocation.js"));

    // 1. Natural-language & Telugu-English variations
    const validCases = [
      { msg: "set my delivery address 13.018698 and 77.598410", lat: 13.018698, lng: 77.59841 },
      { msg: "My coordinates are 13.018698, 77.598410.", lat: 13.018698, lng: 77.59841 },
      { msg: "Set delivery location to latitude 13.018698 longitude 77.598410.", lat: 13.018698, lng: 77.59841 },
      { msg: "Set delivery location to longitude 77.598410 latitude 13.018698.", lat: 13.018698, lng: 77.59841 },
      { msg: "My coordinates are -33.8688, 151.2093", lat: -33.8688, lng: 151.2093 },
      { msg: "Set delivery location to latitude -12.0464 longitude -77.0428", lat: -12.0464, lng: -77.0428 },
      { msg: "na delivery location 13.018698, 77.598410 pettu", lat: 13.018698, lng: 77.59841 },
    ];
    for (const vc of validCases) {
      const parsed = deliveryLoc.parseSetDeliveryLocationCommand(vc.msg);
      assert.equal(parsed.matched, true, `Expected match for "${vc.msg}"`);
      assert.equal(parsed.status, "valid", `Expected valid for "${vc.msg}": ${JSON.stringify(parsed)}`);
      assert.equal(parsed.lat, vc.lat);
      assert.equal(parsed.lng, vc.lng);
      assert.equal(nlu.analyzeUserMessage(vc.msg, { city: "Bengaluru" }).intent, "set_delivery_location");
    }

    // 2. Missing coordinates prompts cleanly without mutating profile or searching dishes
    for (const missingMsg of [
      "Use these coordinates for delivery.",
      "Update my delivery location.",
      "Na delivery location change cheyyi.",
      "Set my delivery address 13.018698",
      "Set my delivery address 13.018698 and abc",
    ]) {
      const p = deliveryLoc.parseSetDeliveryLocationCommand(missingMsg);
      assert.equal(p.matched, true, `Expected match for "${missingMsg}"`);
      assert.equal(p.status, "missing", `Expected missing for "${missingMsg}"`);
      assert.equal(nlu.analyzeUserMessage(missingMsg, { city: "Bengaluru" }).intent, "set_delivery_location");
    }

    // 3. Invalid latitude & longitude rejected
    for (const badLat of [
      "set my delivery address 95.123 and 77.598",
      "set my delivery address -91.5 and 77.598",
    ]) {
      const p = deliveryLoc.parseSetDeliveryLocationCommand(badLat);
      assert.equal(p.matched, true);
      assert.equal(p.status, "invalid");
      assert.match(p.message, /latitude/i);
    }
    for (const badLng of [
      "set my delivery address 13.018 and 185.5",
      "set my delivery address 13.018 and -190.2",
    ]) {
      const p = deliveryLoc.parseSetDeliveryLocationCommand(badLng);
      assert.equal(p.matched, true);
      assert.equal(p.status, "invalid");
      assert.match(p.message, /longitude/i);
    }

    // 4. Existing food searches & restaurant lookups remain unaffected
    assert.equal(nlu.analyzeUserMessage("I want biryani", { city: "Bengaluru" }).intent, "discover_food");
    assert.equal(
      nlu.analyzeUserMessage("Show exact location of Biryani Express 31", { city: "Bengaluru" }).intent,
      "restaurant_location"
    );

    // 5. Unauthenticated request returns 401 and does NOT call PATCH /api/auth/me
    const unauthReq = new Request("http://localhost:3000/api/genie", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "set my delivery address 13.018698 and 77.598410",
        userId: "u1",
        city: "Bengaluru",
      }),
    });
    const unauthRes = await genieRoute.POST(unauthReq);
    assert.equal(unauthRes.status, 401);
    assert.equal(profilePatchCalls.length, 0);

    // 6. Failed API persistence reports error honestly (never falsely confirms)
    mockUserProfile = {
      id: "u1",
      diet: "veg",
      allergens: ["peanut"],
      address: "12 MG Road",
      city: "Bengaluru",
      budget: 1000,
    };
    mockProfilePatchFailure = true;
    const failSave = await callGenie({
      message: "set my delivery address 13.018698 and 77.598410",
      userId: "spoofed-user-id",
      city: "Bengaluru",
      deliveryAddress: "12 MG Road",
    });
    assert.match(failSave.done.message, /could \*\*not\*\* save/i);
    assert.equal(failSave.done.deliveryCoords, null);
    mockProfilePatchFailure = false;

    // 7. Successful update persists coords ONLY (no user_id, keeps address & city!) and zero dish search MCP calls
    profilePatchCalls = [];
    const saved = await callGenie({
      message: "set my delivery address 13.018698 and 77.598410",
      userId: "spoofed-user-id",
      city: "Bengaluru",
      deliveryAddress: "12 MG Road",
    });
    assert.equal(mcpCalls.length, 0, "set_delivery_location must not run food/menu searches");
    assert.equal(profilePatchCalls.length, 1);
    assert.deepEqual(profilePatchCalls[0].body, {
      delivery_lat: 13.018698,
      delivery_lng: 77.59841,
    });
    assert.equal(profilePatchCalls[0].body.user_id, undefined, "Never pass caller user_id to PATCH /api/auth/me");
    assert.equal(mockUserProfile.address, "12 MG Road");
    assert.equal(mockUserProfile.city, "Bengaluru");
    assert.deepEqual(saved.done.deliveryCoords, { lat: 13.018698, lng: 77.59841 });
    assert.match(saved.done.message, /saved your delivery coordinates/i);
    assert.match(saved.done.message, /12 MG Road/);
    assert.doesNotMatch(saved.done.message, /couldn't find any address dishes/i);

    // 8. Saved profile coordinates are reused automatically in restaurant distance calculations!
    const be31 = RESTAURANTS.find((r) => r.id === "R031");
    const expectedKm = deliveryEta.haversineDistanceKm(
      { lat: 13.018698, lng: 77.59841 },
      { lat: be31.lat, lng: be31.lng }
    );
    const distTurn = await callGenie({
      message: "Show exact location of Biryani Express 31",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "12 MG Road",
      // Intentionally omit customerLat/customerLng to prove saved profile coords are used!
    });
    assert.equal(distTurn.done.location.restaurantId, "R031");
    assert.equal(distTurn.done.location.userLat, 13.018698);
    assert.equal(distTurn.done.location.userLng, 77.59841);
    assert.equal(distTurn.done.location.straightLineDistanceKm, expectedKm);
  });

  // ---- 20. LIVE DELIVERY COUNTDOWN (UTC TIMESTAMP, NO RESET, EXPIRED, TERMINAL, INDEPENDENT) ----
  await test("Live Delivery Countdown: decreases MM:SS, refresh-safe, expired clamps 00:00, stops on delivered/cancelled, status-stable & independent", async () => {
    const baseNow = Date.parse("2026-12-25T10:00:00.000Z");
    const targetIso = new Date(baseNow + 30 * 60_000).toISOString();

    const makeOrder = (overrides = {}) => ({
      _id: "65f000000000000000000101",
      user_id: "u1",
      items: [{ dish_id: "D0001", restaurant_id: "R001", name: "Veg Biryani", price: 240, quantity: 1 }],
      total_amount: 240,
      status: "placed",
      delivery_address: "12 MG Road, Bengaluru",
      distance_km: 3.2,
      prep_minutes: 18,
      travel_minutes: 12,
      estimated_eta_minutes: 30,
      estimated_delivery_at: targetIso,
      delivery_available: true,
      createdAt: new Date(baseNow).toISOString(),
      ...overrides,
    });

    // 1. Decreases correctly in MM:SS format
    const s0 = orderTracking.computeDeliveryCountdown(makeOrder(), baseNow);
    const s1 = orderTracking.computeDeliveryCountdown(makeOrder(), baseNow + 1000);
    const s61 = orderTracking.computeDeliveryCountdown(makeOrder(), baseNow + 61_000);
    assert.equal(s0.state, "counting");
    assert.equal(s0.formatted, "30:00");
    assert.equal(s1.formatted, "29:59");
    assert.equal(s61.formatted, "28:59");
    assert.match(s0.sublabel, /not live driver gps/i);

    // 2. Refresh-safe: persistent estimated_delivery_at & legacy createdAt fallback never reset
    const refreshed = orderTracking.computeDeliveryCountdown(makeOrder(), baseNow + 12 * 60_000);
    assert.equal(refreshed.formatted, "18:00");

    const legacyOrder = makeOrder({ estimated_delivery_at: null });
    const legacySnap = orderTracking.computeDeliveryCountdown(legacyOrder, baseNow + 5 * 60_000);
    assert.equal(legacySnap.state, "counting");
    assert.equal(legacySnap.formatted, "25:00");
    assert.equal(legacySnap.targetIso, targetIso);

    // 3. Expired ETA clamps to 00:00 (never negative) and does NOT mark delivered
    const expiredOrder = makeOrder({ status: "out_for_delivery" });
    const expiredSnap = orderTracking.computeDeliveryCountdown(expiredOrder, baseNow + 45 * 60_000);
    assert.equal(expiredSnap.state, "expired");
    assert.equal(expiredSnap.remainingSeconds, 0);
    assert.equal(expiredSnap.remainingMs, 0);
    assert.equal(expiredSnap.formatted, "00:00");
    assert.match(expiredSnap.label, /estimated delivery time reached/i);
    assert.match(expiredSnap.sublabel, /delayed/i);
    assert.equal(expiredOrder.status, "out_for_delivery", "Must never auto-mark delivered");

    // 4. Delivered & Cancelled stop the timer with exact labels
    const deliveredSnap = orderTracking.computeDeliveryCountdown(
      makeOrder({ status: "delivered" }),
      baseNow + 5 * 60_000
    );
    assert.equal(deliveredSnap.state, "delivered");
    assert.equal(deliveredSnap.label, "Delivered");
    assert.equal(deliveredSnap.remainingSeconds, 0);

    const cancelledSnap = orderTracking.computeDeliveryCountdown(
      makeOrder({ status: "cancelled" }),
      baseNow + 5 * 60_000
    );
    assert.equal(cancelledSnap.state, "cancelled");
    assert.equal(cancelledSnap.label, "Order cancelled");
    assert.equal(cancelledSnap.remainingSeconds, 0);

    // 5. Status updates do NOT restart the countdown timestamp
    const checkNow = baseNow + 10 * 60_000;
    for (const st of ["placed", "accepted", "preparing", "out_for_delivery"]) {
      const snap = orderTracking.computeDeliveryCountdown(makeOrder({ status: st }), checkNow);
      assert.equal(snap.state, "counting");
      assert.equal(snap.formatted, "20:00", `Status ${st} must not reset countdown`);
      assert.equal(snap.targetIso, targetIso);
    }

    // 6. Multiple orders maintain independent countdowns
    const orderA = makeOrder({
      _id: "65f000000000000000000101",
      estimated_delivery_at: new Date(baseNow + 15 * 60_000).toISOString(),
    });
    const orderB = makeOrder({
      _id: "65f000000000000000000102",
      estimated_delivery_at: new Date(baseNow + 42 * 60_000).toISOString(),
    });
    assert.equal(orderTracking.computeDeliveryCountdown(orderA, baseNow).formatted, "15:00");
    assert.equal(orderTracking.computeDeliveryCountdown(orderB, baseNow).formatted, "42:00");

    // 7. Unavailable / out-of-range ETA handled honestly
    const unavail = orderTracking.computeDeliveryCountdown(
      makeOrder({ delivery_available: false, estimated_delivery_at: null }),
      baseNow
    );
    assert.equal(unavail.state, "unavailable");
    assert.equal(unavail.remainingSeconds, null);

    // 8. formatCountdownMmSs never emits negative values
    assert.equal(orderTracking.formatCountdownMmSs(-12), "00:00");
    assert.equal(orderTracking.formatCountdownMmSs(0), "00:00");
    assert.equal(orderTracking.formatCountdownMmSs(65), "01:05");
  });

  // ---- 21. SPICE PREFERENCE EXTRACTION, CITY-WIDE PRIORITY & ETA RANKING (8 SCENARIOS) ----
  await test("Spice Discovery: city-wide priority over R031, very/extra/less/mild, chicken, veg<=300, ETA<=30m, none found & allergen safety", async () => {
    const nlu = req(path.join(tmpDir, "lib/nlu.js"));
    const blrCoords = { lat: 12.9716, lng: 77.5946 };

    // 1. "I want spicy food items" right after active Biryani Express 31 (R031 Desserts, 0 spicy dishes!)
    // MUST search ALL open restaurants in Bengaluru instead of locking onto R031!
    const spicyTurn = await callGenie({
      message: "I want spicy food items",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "MG Road, Bengaluru",
      addressConfirmed: true,
      customerLat: blrCoords.lat,
      customerLng: blrCoords.lng,
      activeRestaurantId: "R031",
      conversationContext: { city: "Bengaluru", activeRestaurantId: "R031" },
    });
    assert.ok(spicyTurn.done.dishes.length > 0, `Expected spicy dishes across Bengaluru restaurants, got: ${spicyTurn.done.message}`);
    assert.equal(spicyTurn.done.activeRestaurant, null, "Must NOT lock onto Biryani Express 31");
    assert.equal(spicyTurn.done.context.activeRestaurantId, undefined);
    const restIds = new Set(spicyTurn.done.dishes.map((d) => d.restaurant_id));
    assert.ok(restIds.size >= 2, `Expected spicy dishes from multiple restaurants, got ${restIds.size}`);
    assert.ok(
      spicyTurn.done.dishes.every((d) => typeof d.spice_level === "number" && d.spice_level >= 3),
      "All returned spicy dishes must have dataset spice_level >= 3"
    );
    assert.match(spicyTurn.done.message, /Spice [3-5]\/5/);
    assert.match(spicyTurn.done.message, /ETA /);
    assert.match(spicyTurn.done.message, /★/);

    // Verify ETA-aware ranking (deliverable dishes sorted by ascending ETA)
    const deliverableEtas = spicyTurn.done.dishes
      .filter((d) => d.delivery_available !== false && typeof d.estimated_eta_minutes === "number")
      .map((d) => d.estimated_eta_minutes);
    for (let i = 1; i < deliverableEtas.length; i++) {
      assert.ok(
        deliverableEtas[i] >= deliverableEtas[i - 1],
        `Dishes should be ranked by ETA ascending: saw ${deliverableEtas[i - 1]} before ${deliverableEtas[i]}`
      );
    }

    // 2. "Show very spicy dishes" & "extra spicy food" -> minSpiceLevel = 4
    const extraParsed = nlu.analyzeUserMessage("extra spicy food", { city: "Bengaluru" });
    assert.equal(extraParsed.intent, "discover_food");
    assert.equal(extraParsed.parsedIntent.minSpiceLevel, 4);

    const verySpicy = await callGenie({
      message: "Show very spicy dishes",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "MG Road, Bengaluru",
      activeRestaurantId: "R031",
      conversationContext: { city: "Bengaluru", activeRestaurantId: "R031" },
    });
    assert.ok(verySpicy.done.dishes.length > 0);
    assert.ok(
      verySpicy.done.dishes.every((d) => typeof d.spice_level === "number" && d.spice_level >= 4),
      "Very spicy dishes must have spice_level >= 4"
    );

    // 3. "I want less spicy food" -> maxSpiceLevel = 2
    const lessSpicy = await callGenie({
      message: "I want less spicy food",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "MG Road, Bengaluru",
      activeRestaurantId: "R031",
      conversationContext: { city: "Bengaluru", activeRestaurantId: "R031" },
    });
    assert.ok(lessSpicy.done.dishes.length > 0);
    assert.ok(
      lessSpicy.done.dishes.every((d) => typeof d.spice_level === "number" && d.spice_level <= 2),
      "Less spicy dishes must have spice_level <= 2"
    );

    // 4. "Find spicy chicken dishes"
    mockUserProfile = { id: "u1", diet: "nonveg", allergens: [], city: "Bengaluru", budget: 1000 };
    const spicyChicken = await callGenie({
      message: "Find spicy chicken dishes",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
    });
    assert.ok(spicyChicken.done.dishes.length > 0);
    assert.ok(
      spicyChicken.done.dishes.every(
        (d) => /chicken/i.test(d.name) && typeof d.spice_level === "number" && d.spice_level >= 3
      )
    );

    // 5. "Spicy vegetarian food under ₹300"
    const spicyVeg = await callGenie({
      message: "Spicy vegetarian food under ₹300",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
    });
    assert.ok(spicyVeg.done.dishes.length > 0);
    assert.ok(
      spicyVeg.done.dishes.every(
        (d) =>
          d.veg_type === "veg" &&
          d.price <= 300 &&
          typeof d.spice_level === "number" &&
          d.spice_level >= 3
      )
    );

    // 6. "Spicy food arriving within 30 minutes" -> hard ETA constraint
    const spicyEta = await callGenie({
      message: "Spicy food arriving within 30 minutes",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "MG Road, Bengaluru",
      addressConfirmed: true,
      customerLat: blrCoords.lat,
      customerLng: blrCoords.lng,
    });
    assert.ok(
      spicyEta.done.dishes.every(
        (d) =>
          typeof d.spice_level === "number" &&
          d.spice_level >= 3 &&
          typeof d.estimated_eta_minutes === "number" &&
          d.estimated_eta_minutes <= 30
      ),
      "Hard maxEtaMinutes=30 constraint must be enforced"
    );

    // 7. No matching spicy dishes -> clearly reports none, never substitutes unrelated dishes
    const noneSpicy = await callGenie({
      message: "Show very spicy dishes under ₹30",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
    });
    assert.equal(noneSpicy.done.dishes.length, 0);
    assert.equal(noneSpicy.done.restaurants.length, 0);
    assert.match(noneSpicy.done.message, /couldn't find/i);

    // 8. Mandatory allergen restrictions remain enforced on spicy searches
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut", "dairy"], city: "Bengaluru", budget: 1000 };
    const safeSpicy = await callGenie({
      message: "I want spicy food items",
      userId: "u1",
      city: "Bengaluru",
      deliveryAddress: "",
    });
    assert.ok(
      safeSpicy.done.dishes.every(
        (d) =>
          d.veg_type === "veg" &&
          typeof d.spice_level === "number" &&
          d.spice_level >= 3 &&
          !(d.allergens || []).includes("peanut") &&
          !(d.allergens || []).includes("dairy")
      ),
      "Saved diet & allergen restrictions must remain mandatory on spicy searches"
    );
  });

  // ---- 22. ORDER HISTORY SORTING (CREATED_AT DESCENDING) ----
  await test("Order History sorting: newest createdAt first regardless of status, updatedAt or order ID", async () => {
    const sample = [
      { _id: "zzzz", status: "delivered", createdAt: "2026-12-25T04:44:00.000Z", updatedAt: "2026-12-25T06:00:00.000Z", items: [{ name: "Fruit Custard & Gulab Jamun" }] },
      { _id: "aaaa", status: "cancelled", createdAt: "2026-12-25T05:25:00.000Z", updatedAt: "2026-12-25T05:26:00.000Z", items: [{ name: "Pav Bhaji" }] },
      { _id: "mmmm", status: "preparing", createdAt: "2026-12-25T05:23:00.000Z", updatedAt: "2026-12-25T05:30:00.000Z", items: [{ name: "Chicken Kathi Roll" }] },
      { _id: "bbbb", status: "placed", createdAt: "2026-12-25T05:37:00.000Z", updatedAt: "2026-12-25T05:37:00.000Z", items: [{ name: "Pani Puri" }] },
      { _id: "0000", status: "placed", createdAt: undefined, items: [{ name: "Legacy Order" }] },
    ];
    const sorted = orderTracking.sortOrdersByCreatedAtDesc(sample);
    assert.deepEqual(
      sorted.map((o) => o.items[0].name),
      ["Pani Puri", "Pav Bhaji", "Chicken Kathi Roll", "Fruit Custard & Gulab Jamun", "Legacy Order"]
    );
  });

  // ---- 23. TEMPORARY ALLERGEN OVERRIDE (SAFETY FIRST: ALLERGY VS PREFERENCE, ONE-ORDER & AUTO-RESTORE) ----
  await test("Temporary Allergen Override: Telugu-English & English phrases, medical allergy blocked, clarify unknown, confirm, keep other allergens, auto-restore", async () => {
    const nlu = req(path.join(tmpDir, "lib/nlu.js"));
    const ov = req(path.join(tmpDir, "lib/allergenOverride.js"));

    // 1. Positive phrase recognition (Telugu-English + English)
    for (const phrase of [
      "peanut vunna parledu le",
      "peanuts are okay for this order",
      "I don't mind peanuts",
      "peanut is fine",
      "include peanut dishes",
      "peanuts are acceptable",
    ]) {
      const cmd = ov.parseTemporaryAllergenOverride(phrase);
      assert.equal(cmd.matched, true, `Expected override match for "${phrase}"`);
      assert.equal(cmd.action, "request");
      assert.deepEqual(cmd.allergens, ["peanut"]);
      assert.equal(nlu.analyzeUserMessage(phrase, { city: "Hyderabad" }).intent, "temporary_allergen_override");
    }

    // Negative guards: restriction phrases must NEVER be treated as override!
    for (const neg of ["no peanuts", "allergic to peanuts", "I have a peanut allergy", "I'm lactose intolerant"]) {
      assert.equal(ov.parseTemporaryAllergenOverride(neg).matched, false, `"${neg}" must NOT match override`);
    }

    // 2. Medical allergy CANNOT be bypassed through chat
    mockUserProfile = {
      id: "u1",
      diet: "veg",
      allergens: ["peanut", "tree_nut"],
      allergen_classifications: { peanut: "allergy", tree_nut: "allergy" },
      city: "Hyderabad",
      budget: 1000,
    };
    const medRefusal = await callGenie({
      message: "peanut vunna parledu le",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "12 Rd",
    });
    assert.match(medRefusal.done.message, /medical allergy/i);
    assert.match(medRefusal.done.message, /cannot/i);
    assert.equal(medRefusal.done.context.tempAllergenOverride, null);
    assert.ok(medRefusal.done.context.excludedAllergens.includes("peanut"));
    assert.ok(medRefusal.done.context.excludedAllergens.includes("tree_nut"));

    // 3. Unknown/unclassified restriction asks user to clarify BEFORE allowing anything
    mockUserProfile = {
      id: "u1",
      diet: "veg",
      allergens: ["peanut", "tree_nut"],
      allergen_classifications: { tree_nut: "allergy" },
      city: "Hyderabad",
      budget: 1000,
    };
    const askClassify = await callGenie({
      message: "peanut vunna parledu le",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "12 Rd",
    });
    assert.equal(askClassify.done.context.pendingAction, "clarify_allergen_classification");
    assert.match(askClassify.done.message, /medical allergy/i);
    assert.match(askClassify.done.message, /food preference/i);
    assert.deepEqual(mockUserProfile.allergens, ["peanut", "tree_nut"], "Profile allergens must NOT change");

    // 4. User clarifies "Food preference" -> asks EXPLICIT one-order confirmation (still NOT bypassed yet!)
    const afterPref = await callGenie({
      message: "Food preference",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "12 Rd",
      conversationContext: askClassify.done.context,
    });
    assert.equal(afterPref.done.context.pendingAction, "confirm_allergen_override");
    assert.equal(afterPref.done.context.tempAllergenOverride, null);
    assert.deepEqual(mockUserProfile.allergens, ["peanut", "tree_nut"], "Saved profile allergens remain unchanged");
    assert.match(afterPref.done.message, /tree_nut/i);

    // 5. Declining keeps ALL restrictions active
    const declineOv = await callGenie({
      message: "no",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "12 Rd",
      conversationContext: afterPref.done.context,
    });
    assert.equal(declineOv.done.context.tempAllergenOverride, null);
    assert.ok(declineOv.done.context.excludedAllergens.includes("peanut"));
    assert.ok(declineOv.done.context.excludedAllergens.includes("tree_nut"));

    // 6. Confirming enables ONLY peanut for this order; tree_nut stays STRICTLY enforced; profile unchanged!
    const reAsk = await callGenie({
      message: "peanuts are okay for this order",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "12 Rd",
      conversationContext: declineOv.done.context,
    });
    assert.equal(reAsk.done.context.pendingAction, "confirm_allergen_override");

    const confirmOv = await callGenie({
      message: "yes",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "12 Rd",
      conversationContext: reAsk.done.context,
    });
    assert.ok(confirmOv.done.context.tempAllergenOverride);
    assert.deepEqual(confirmOv.done.context.tempAllergenOverride.allowedAllergens, ["peanut"]);
    assert.ok(!confirmOv.done.context.excludedAllergens.includes("peanut"));
    assert.ok(confirmOv.done.context.excludedAllergens.includes("tree_nut"), "tree_nut must stay strictly active!");
    assert.deepEqual(mockUserProfile.allergens, ["peanut", "tree_nut"], "Saved profile allergens must NEVER change");

    // 7. Automatic restoration on cancellation
    const cancelOv = await callGenie({
      message: "cancel temporary override",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "12 Rd",
      conversationContext: confirmOv.done.context,
    });
    assert.equal(cancelOv.done.context.tempAllergenOverride, null);
    assert.ok(cancelOv.done.context.excludedAllergens.includes("peanut"));
    assert.ok(cancelOv.done.context.excludedAllergens.includes("tree_nut"));

    // 8. Automatic restoration on expiry timeout (no stale override leaks!)
    const expiredCtx = {
      ...confirmOv.done.context,
      tempAllergenOverride: {
        overrideId: "ovr-expired",
        allowedAllergens: ["peanut"],
        expiresAt: new Date(Date.now() - 10_000).toISOString(),
      },
    };
    const afterExpiry = await callGenie({
      message: "show me paneer",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "12 Rd",
      conversationContext: expiredCtx,
    });
    assert.ok(!afterExpiry.done.context.tempAllergenOverride, "Expired override must be cleared");
    assert.ok(afterExpiry.done.context.excludedAllergens.includes("peanut"), "Expired override must restore peanut restriction!");
    assert.ok(afterExpiry.done.context.excludedAllergens.includes("tree_nut"));

    // 9. Automatic restoration after order placement (no stale override leaks into next order!)
    const rest = RESTAURANTS.find((r) => r.is_open);
    mockCart = [{ dish_id: "D0001", restaurant_id: rest.id, name: "Veg Biryani", price: 240, quantity: 1 }];
    const prevOrder = await callGenie({
      message: "preview order",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "12 MG Road",
      addressConfirmed: true,
      customerLat: rest.lat,
      customerLng: rest.lng,
      conversationContext: confirmOv.done.context,
    });
    const placed = await callGenie({
      message: "yes",
      userId: "u1",
      city: rest.city,
      deliveryAddress: "12 MG Road",
      addressConfirmed: true,
      customerLat: rest.lat,
      customerLng: rest.lng,
      conversationContext: prevOrder.done.context,
    });
    assert.ok(placed.done.order, "Order should be placed");
    assert.equal(placed.done.context.tempAllergenOverride, null, "Override must clear immediately after order placement");
    assert.ok(placed.done.context.excludedAllergens.includes("peanut"));
    assert.ok(placed.done.context.excludedAllergens.includes("tree_nut"));
    assert.match(placed.done.message, /automatically restored/i);
  });

  await test("Strict Dish Matching & Delivery ETA Filtering: Mysore Masala Dosa within 20mins never returns R072", async () => {
    const r072 = RESTAURANTS.find((r) => r.id === "R072"); // Biryani Cafe 72 (Seafood, Chennai)
    const r066 = RESTAURANTS.find((r) => r.id === "R066"); // Serves Mysore Masala Dosa in Chennai
    assert.ok(r072 && r066);

    // 1. Stale activeRestaurantId=R072 + same prevContext.foodTokens MUST NOT trap search inside R072
    mockDishSearch404 = true;
    const staleRes = await callGenie({
      message: "i want mysore masala dosa within 20mins",
      userId: "u1",
      city: "Chennai",
      deliveryAddress: "Chennai",
      customerLat: r066.lat,
      customerLng: r066.lng,
      activeRestaurantId: "R072",
      conversationContext: {
        city: "Chennai",
        foodQuery: "mysore masala dosa",
        foodTokens: ["mysore", "masala", "dosa"],
        activeRestaurantId: "R072",
        lastRestaurantIds: ["R072"],
      },
    });
    assert.ok(
      staleRes.done.restaurants.every((r) => r.id !== "R072"),
      "Biryani Cafe 72 (R072, Seafood) must NEVER be returned for Mysore Masala Dosa"
    );
    assert.ok(
      staleRes.done.dishes.every((d) => d.name.toLowerCase().includes("mysore masala dosa")),
      "Only Mysore Masala Dosa dishes may be returned"
    );
    assert.ok(
      staleRes.done.dishes.every(
        (d) => typeof d.estimated_eta_minutes === "number" && d.estimated_eta_minutes <= 20
      ),
      "Every returned dish must satisfy the 20-minute ETA cap"
    );
    assert.ok(staleRes.done.dishes.length > 0, "Expected eligible Mysore Masala Dosa within 20 min near R066");

    // 2. Explicit query at R072 where dish is unavailable -> 0 dishes, 0 restaurants, activeRestaurant null
    const unavailAtR072 = await callGenie({
      message: "i want mysore masala dosa within 20mins from the same restaurant",
      userId: "u1",
      city: "Chennai",
      deliveryAddress: "Chennai",
      customerLat: r072.lat,
      customerLng: r072.lng,
      activeRestaurantId: "R072",
      conversationContext: { city: "Chennai", activeRestaurantId: "R072" },
    });
    assert.equal(unavailAtR072.done.dishes.length, 0);
    assert.equal(unavailAtR072.done.restaurants.length, 0);
    assert.equal(unavailAtR072.done.activeRestaurant, null);
    assert.match(unavailAtR072.done.message, /couldn't find Mysore Masala Dosa available within 20 minutes/i);

    // 3. Matching dish exists at R066, but ETA is 25 minutes (> 20 min) -> 0 matches & exact clear message
    mcpClient.clearMcpReadCache();
    for (const r of RESTAURANTS.filter((x) => x.city === "Chennai")) {
      customDishesByRest.set(r.id, []);
    }
    customDishesByRest.set("R066", [
      {
        id: "D9901",
        restaurant_id: "R066",
        name: "Mysore Masala Dosa",
        veg_type: "veg",
        jain_friendly: false,
        allergens: [],
        price: 180,
        prep_minutes: 25,
        rating: 4.5,
      },
    ]);
    const eta25Res = await callGenie({
      message: "i want mysore masala dosa within 20mins",
      userId: "u1",
      city: "Chennai",
      deliveryAddress: "Chennai",
      customerLat: r066.lat,
      customerLng: r066.lng,
      conversationContext: { city: "Chennai" },
    });
    assert.equal(eta25Res.done.dishes.length, 0);
    assert.equal(eta25Res.done.restaurants.length, 0);
    assert.equal(
      eta25Res.done.message,
      "Sorry, I couldn't find Mysore Masala Dosa available within 20 minutes."
    );

    // 4. Veg + allergen ('no peanuts') combined with 20-min ETA + follow-up "show another option"
    mcpClient.clearMcpReadCache();
    customDishesByRest.set("R066", [
      {
        id: "D9902",
        restaurant_id: "R066",
        name: "Mysore Masala Dosa (Regular)",
        veg_type: "veg",
        jain_friendly: false,
        allergens: ["peanut"],
        price: 160,
        prep_minutes: 10,
        rating: 4.9,
      },
      {
        id: "D9903",
        restaurant_id: "R066",
        name: "Mysore Masala Dosa (Special)",
        veg_type: "veg",
        jain_friendly: false,
        allergens: [],
        price: 190,
        prep_minutes: 12,
        rating: 4.6,
      },
      {
        id: "D9904",
        restaurant_id: "R066",
        name: "Mysore Masala Dosa (Large)",
        veg_type: "veg",
        jain_friendly: false,
        allergens: [],
        price: 220,
        prep_minutes: 14,
        rating: 4.4,
      },
    ]);
    const safeRes = await callGenie({
      message: "i want veg mysore masala dosa without peanuts within 20mins",
      userId: "u1",
      city: "Chennai",
      deliveryAddress: "Chennai",
      customerLat: r066.lat,
      customerLng: r066.lng,
      conversationContext: { city: "Chennai" },
    });
    assert.ok(safeRes.done.dishes.every((d) => d.id !== "D9902"), "Peanut dosa must be excluded");
    assert.ok(safeRes.done.dishes.every((d) => d.estimated_eta_minutes <= 20));
    assert.equal(safeRes.done.dishes[0].id, "D9903");

    // Follow-up: "show another option" keeps food + ETA + allergen restrictions & excludes D9903
    const anotherRes = await callGenie({
      message: "show another option",
      userId: "u1",
      city: "Chennai",
      deliveryAddress: "Chennai",
      customerLat: r066.lat,
      customerLng: r066.lng,
      conversationContext: safeRes.done.context,
    });
    assert.ok(anotherRes.done.dishes.every((d) => d.id !== "D9902"), "Peanut dosa must remain excluded");
    assert.ok(anotherRes.done.dishes.every((d) => d.restaurant_id !== "R072"));
    assert.ok(anotherRes.done.dishes.every((d) => d.estimated_eta_minutes <= 20));
  });

  await test("Relative Delivery Location: 2 km north/south/east/west, custom distances, missing coords/direction, ambiguous restaurant & PATCH payload", async () => {
    const refLat = 19.001;
    const refLng = 72.92769;

    // 1. Exact prompt example: 2 km north of (19.00100, 72.92769) ≈ (19.01897, 72.92769)
    const north = deliveryLocation.computeOffsetCoordinates(refLat, refLng, 2, "north");
    assert.ok(north);
    assert.ok(Math.abs(north.lat - 19.01897) < 0.0001, `Expected ~19.01897, got ${north.lat}`);
    assert.ok(Math.abs(north.lng - refLng) < 0.00001, `Expected ${refLng}, got ${north.lng}`);

    const south = deliveryLocation.computeOffsetCoordinates(refLat, refLng, 2, "south");
    assert.ok(south && south.lat < refLat && Math.abs(south.lng - refLng) < 0.00001);

    const east = deliveryLocation.computeOffsetCoordinates(refLat, refLng, 2, "east");
    assert.ok(east && east.lng > refLng && Math.abs(east.lat - refLat) < 0.0001);

    const west = deliveryLocation.computeOffsetCoordinates(refLat, refLng, 2, "west");
    assert.ok(west && west.lng < refLng && Math.abs(west.lat - refLat) < 0.0001);

    // 2. Different distances (5 km, 500 m)
    const fiveKmNorth = deliveryLocation.computeOffsetCoordinates(refLat, refLng, 5, "north");
    assert.ok(fiveKmNorth && fiveKmNorth.lat > north.lat);
    const parsedMeters = deliveryLocation.parseSetDeliveryLocationCommand(
      "Update my delivery address 500 m east of R031"
    );
    assert.equal(parsedMeters.matched, true);
    assert.equal(parsedMeters.status, "relative");
    assert.equal(parsedMeters.distanceKm, 0.5);
    assert.equal(parsedMeters.direction, "east");
    assert.equal(parsedMeters.referenceRestaurantId, "R031");

    // 3. Missing direction -> asks for direction, NEVER asks for raw lat/lng
    const noDir = deliveryLocation.parseSetDeliveryLocationCommand(
      "Update my delivery address 2 km from this restaurant"
    );
    assert.equal(noDir.matched, true);
    assert.equal(noDir.status, "missing");
    assert.match(noDir.message, /north.*south.*east.*west/i);
    assert.doesNotMatch(noDir.message, /latitude/i);

    // 4. Missing reference coordinates -> honest error, zero PATCH calls
    let patchCount = 0;
    const savedFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith("/api/auth/me") && init?.method === "PATCH") {
        patchCount += 1;
      }
      return savedFetch(url, init);
    };
    try {
      const noCoordRes = await locationHandler.handleSetDeliveryLocation({
        cmd: { matched: true, status: "relative", distanceKm: 2, direction: "north", useActiveRestaurant: true },
        commerceApiUrl: "http://localhost:5000",
        authToken: "t",
        authProfile: { id: "u1", diet: "veg", allergens: [], city: "Mumbai" },
        fallbackCity: "Mumbai",
        prevContext: { city: "Mumbai" },
        activeRestaurantId: "R999",
        loadRestaurants: async () => [
          { id: "R999", name: "No Coords Cafe", city: "Mumbai", cuisine: "Indian", lat: NaN, lng: NaN, is_open: true },
        ],
      });
      assert.equal(noCoordRes.savedCoords, null);
      assert.match(noCoordRes.reply, /unavailable/i);
      assert.equal(patchCount, 0);

      // 5. Ambiguous restaurant (multiple lastRestaurantIds, no activeRestaurantId) -> clarifies, zero PATCH
      const ambigRes = await locationHandler.handleSetDeliveryLocation({
        cmd: { matched: true, status: "relative", distanceKm: 2, direction: "north", useActiveRestaurant: true },
        commerceApiUrl: "http://localhost:5000",
        authToken: "t",
        authProfile: { id: "u1", diet: "veg", allergens: [], city: "Mumbai" },
        fallbackCity: "Mumbai",
        prevContext: { city: "Mumbai" },
        lastRestaurantIds: ["R001", "R002"],
        loadRestaurants: async () => RESTAURANTS,
      });
      assert.equal(ambigRes.savedCoords, null);
      assert.equal(ambigRes.nextContext.pendingAction, "clarify_request");
      assert.match(ambigRes.reply, /Which restaurant/i);
      assert.equal(patchCount, 0);
    } finally {
      globalThis.fetch = savedFetch;
    }

    // 6. End-to-end route: "Update my delivery address 2 km north of this restaurant" with activeRestaurantId
    // passes BOTH delivery_lat and delivery_lng (no user_id!) to PATCH /api/auth/me
    const refRest = RESTAURANTS.find((r) => r.id === "R031");
    assert.ok(refRest);
    profilePatchCalls = [];
    const relRes = await callGenie({
      message: "Update my delivery address 2 km north of this restaurant",
      userId: "u1",
      city: refRest.city,
      deliveryAddress: refRest.city,
      activeRestaurantId: refRest.id,
      conversationContext: { city: refRest.city, activeRestaurantId: refRest.id },
    });
    assert.equal(relRes.status, 200);
    assert.equal(profilePatchCalls.length, 1, "Expected exactly 1 PATCH /api/auth/me call");
    const body = profilePatchCalls[0].body;
    assert.equal(body.user_id, undefined, "Never send user_id in PATCH /api/auth/me");
    const expected = deliveryLocation.computeOffsetCoordinates(refRest.lat, refRest.lng, 2, "north");
    assert.ok(Math.abs(body.delivery_lat - expected.lat) < 1e-6);
    assert.ok(Math.abs(body.delivery_lng - expected.lng) < 1e-6);
    assert.match(relRes.done.message, /2 km north/i);
    assert.doesNotMatch(relRes.done.message, /Please provide both/i);
  });

  await test("Exact two-turn selected-restaurant conversation: 'Update my delivery address 2 km north of this restaurant.'", async () => {
    const refRest = RESTAURANTS.find((r) => r.id === "R031");
    assert.ok(refRest, "Reference restaurant R031 must exist in dataset");
    const exactMessage = "Update my delivery address 2 km north of this restaurant.";

    // Verify parser & NLU classification on the exact sentence (with trailing period)
    const parsed = deliveryLocation.parseSetDeliveryLocationCommand(exactMessage);
    assert.deepEqual(parsed, {
      matched: true,
      status: "relative",
      distanceKm: 2,
      direction: "north",
      useActiveRestaurant: true,
    });

    // Turn 1: User selects the restaurant by asking for its location
    const turn1 = await callGenie({
      message: `Show exact location of ${refRest.name}`,
      userId: "u1",
      city: refRest.city,
      deliveryAddress: refRest.city,
      conversationContext: { city: refRest.city },
    });
    assert.equal(turn1.status, 200);
    assert.equal(turn1.done.activeRestaurant?.id, refRest.id);
    assert.equal(turn1.done.context?.activeRestaurantId, refRest.id);
    assert.deepEqual(turn1.done.context?.lastRestaurantIds, [refRest.id]);

    // Turn 2a: Exact sentence WITH selected activeRestaurantId + Turn 1 context
    profilePatchCalls = [];
    const expected = deliveryLocation.computeOffsetCoordinates(refRest.lat, refRest.lng, 2, "north");
    assert.ok(expected);
    const turn2 = await callGenie({
      message: exactMessage,
      userId: "u1",
      city: refRest.city,
      deliveryAddress: refRest.city,
      activeRestaurantId: turn1.done.activeRestaurant.id,
      conversationContext: turn1.done.context,
    });
    assert.equal(turn2.status, 200);
    assert.doesNotMatch(turn2.done.message, /only received one coordinate/i);
    assert.doesNotMatch(turn2.done.message, /Please provide both/i);
    assert.equal(profilePatchCalls.length, 1, "Expected 1 authenticated PATCH /api/auth/me call");
    assert.equal(profilePatchCalls[0].auth, "Bearer mock-m1-test-token");
    assert.equal(profilePatchCalls[0].body.user_id, undefined, "Never send user_id in PATCH /api/auth/me");
    assert.ok(Math.abs(profilePatchCalls[0].body.delivery_lat - expected.lat) < 1e-6);
    assert.ok(Math.abs(profilePatchCalls[0].body.delivery_lng - expected.lng) < 1e-6);

    // Turn 2b: Same exact sentence relying solely on context.activeRestaurantId + lastRestaurantIds
    profilePatchCalls = [];
    const turn2CtxOnly = await callGenie({
      message: exactMessage,
      userId: "u1",
      city: refRest.city,
      deliveryAddress: refRest.city,
      conversationContext: turn1.done.context,
    });
    assert.equal(turn2CtxOnly.status, 200);
    assert.doesNotMatch(turn2CtxOnly.done.message, /only received one coordinate/i);
    assert.equal(profilePatchCalls.length, 1, "Expected 1 authenticated PATCH /api/auth/me call via context");
    assert.equal(profilePatchCalls[0].auth, "Bearer mock-m1-test-token");
    assert.equal(profilePatchCalls[0].body.user_id, undefined);
    assert.ok(Math.abs(profilePatchCalls[0].body.delivery_lat - expected.lat) < 1e-6);
    assert.ok(Math.abs(profilePatchCalls[0].body.delivery_lng - expected.lng) < 1e-6);
  });

  await test("D0093 cart-add: authoritative dish lookup, allergen block, restaurant-name fallback & missing metadata", async () => {
    const exactMsg = "Veg Dum Biryani (Regular) Royal Corner 4 · D0093 add this item into cart";
    const d0093 = DISHES.find((d) => d.id === "D0093");
    assert.ok(d0093, "D0093 must exist in dataset");
    assert.equal(d0093.restaurant_id, "R004");

    // 1. Valid veg user with peanut allergy (no tree_nut allergy) and NO open menu (or wrong active restaurant R001)
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 1000 };
    const okRes = await callGenie({
      message: exactMsg,
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
      activeRestaurantId: "R001",
      conversationContext: { city: "Hyderabad", activeRestaurantId: "R001", wantsVeg: true, excludedAllergens: ["peanut"] },
    });
    assert.equal(okRes.status, 200);
    assert.ok(dishByIdCalls.includes("D0093"), "Expected authoritative GET /api/dishes/D0093");
    assert.doesNotMatch(okRes.done.message, /Menu for R001/i);
    assert.match(okRes.done.message, /Added \*\*1× Veg Dum Biryani \(Regular\)\*\* \(`D0093`\)/i);
    assert.equal(mockCart.length, 1);
    assert.equal(mockCart[0].dish_id, "D0093");
    assert.equal(okRes.done.context?.activeRestaurantId, "R004");
    assert.ok(mcpCalls.some((c) => c.name === "add_to_cart" && c.args.dish_id === "D0093"));

    // 2. Tree-nut allergic user: authoritative D0093 (allergens: ["tree_nut"]) is strictly BLOCKED
    resetMocks();
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["tree_nut"], city: "Hyderabad", budget: 1000 };
    const blockedRes = await callGenie({
      message: exactMsg,
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
      conversationContext: { city: "Hyderabad", wantsVeg: true, excludedAllergens: ["tree_nut"] },
    });
    assert.equal(blockedRes.status, 200);
    assert.match(blockedRes.done.message, /did \*\*not\*\* add/i);
    assert.match(blockedRes.done.message, /tree_nut/i);
    assert.equal(mockCart.length, 0);
    assert.equal(mcpCalls.some((c) => c.name === "add_to_cart"), false);

    // 3. Direct dish endpoint temporarily 503 -> fallback resolves "Royal Corner 4" -> R004 via get_menu
    resetMocks();
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 1000 };
    mockDishByIdStatus = 503;
    const fallbackRes = await callGenie({
      message: exactMsg,
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
      conversationContext: { city: "Hyderabad", wantsVeg: true, excludedAllergens: ["peanut"] },
    });
    assert.equal(fallbackRes.status, 200);
    assert.ok(mcpCalls.some((c) => c.name === "get_menu" && c.args.restaurant_id === "R004"));
    assert.equal(mockCart.length, 1);
    assert.equal(mockCart[0].dish_id, "D0093");

    // 4. Both direct lookup & menu unavailable when restrictions are active -> refuses safely, no hardcoded R001
    resetMocks();
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 1000 };
    mockDishByIdStatus = 503;
    mockMenuFailForRest = new Set(["R004"]);
    const unavailRes = await callGenie({
      message: exactMsg,
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
      conversationContext: { city: "Hyderabad", wantsVeg: true, excludedAllergens: ["peanut"] },
    });
    assert.equal(unavailRes.status, 200);
    assert.match(unavailRes.done.message, /did \*\*not\*\* add/i);
    assert.doesNotMatch(unavailRes.done.message, /Menu for R001/i);
    assert.equal(mockCart.length, 0);
    assert.equal(mcpCalls.some((c) => c.name === "add_to_cart"), false);

    // 5. Retrieved dish with genuinely missing allergen metadata -> warns transparently, never invents allergens
    resetMocks();
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 1000 };
    const { allergens: _omit, ...d0093NoAllergens } = d0093;
    void _omit;
    customDishesByRest.set("R004", [d0093NoAllergens]);
    const missingMetaRes = await callGenie({
      message: exactMsg,
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
      conversationContext: { city: "Hyderabad", wantsVeg: true, excludedAllergens: ["peanut"] },
    });
    assert.equal(missingMetaRes.status, 200);
    assert.match(missingMetaRes.done.message, /allergen information is missing/i);
  });

  await test("D0093 'order this item' phrasing: explicit ID resolution, safety checks, fallback & non-ID discovery preserved", async () => {
    const orderMsg = "Veg Dum Biryani (Regular) Royal Corner 4 · D0093 order this item";
    const d0093 = DISHES.find((d) => d.id === "D0093");
    assert.ok(d0093, "D0093 must exist in dataset");

    // 1. Exact phrasing resolves D0093 via authoritative Commerce API (never falls through to "dum biryani d0093" search)
    resetMocks();
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 1000 };
    const okRes = await callGenie({
      message: orderMsg,
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
      activeRestaurantId: "R001",
      conversationContext: { city: "Hyderabad", activeRestaurantId: "R001", wantsVeg: true, excludedAllergens: ["peanut"] },
    });
    assert.equal(okRes.status, 200);
    assert.ok(dishByIdCalls.includes("D0093"), "Expected authoritative GET /api/dishes/D0093");
    assert.doesNotMatch(okRes.done.message, /cannot find|couldn't find dishes matching/i);
    assert.match(okRes.done.message, /Added \*\*1× Veg Dum Biryani \(Regular\)\*\* \(`D0093`\)/i);
    assert.equal(mockCart.length, 1);
    assert.equal(mockCart[0].dish_id, "D0093");
    assert.equal(okRes.done.context?.activeRestaurantId, "R004");

    // 2. Allergen guardrail still strictly blocks tree_nut allergic user
    resetMocks();
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["tree_nut"], city: "Hyderabad", budget: 1000 };
    const blockedRes = await callGenie({
      message: orderMsg,
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
      conversationContext: { city: "Hyderabad", wantsVeg: true, excludedAllergens: ["tree_nut"] },
    });
    assert.equal(blockedRes.status, 200);
    assert.match(blockedRes.done.message, /did \*\*not\*\* add/i);
    assert.match(blockedRes.done.message, /tree_nut/i);
    assert.equal(mockCart.length, 0);

    // 3. Direct dish endpoint 503 -> falls back to Royal Corner 4 (R004) menu lookup
    resetMocks();
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 1000 };
    mockDishByIdStatus = 503;
    const fallbackRes = await callGenie({
      message: orderMsg,
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
      conversationContext: { city: "Hyderabad", wantsVeg: true, excludedAllergens: ["peanut"] },
    });
    assert.equal(fallbackRes.status, 200);
    assert.ok(mcpCalls.some((c) => c.name === "get_menu" && c.args.restaurant_id === "R004"));
    assert.equal(mockCart.length, 1);
    assert.equal(mockCart[0].dish_id, "D0093");

    // 4. Short "order D0093" phrasing also works with explicit dish ID
    resetMocks();
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 1000 };
    const shortRes = await callGenie({
      message: "order D0093",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
      conversationContext: { city: "Hyderabad", wantsVeg: true, excludedAllergens: ["peanut"] },
    });
    assert.equal(shortRes.status, 200);
    assert.ok(dishByIdCalls.includes("D0093"));
    assert.equal(mockCart.length, 1);
    assert.equal(mockCart[0].dish_id, "D0093");

    // 5. Quantity phrasing "Veg Dum Biryani (Regular) Royal Corner 4 · D0093 order 2 of this" adds qty 2
    resetMocks();
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 1000 };
    const qtyRes = await callGenie({
      message: "Veg Dum Biryani (Regular) Royal Corner 4 · D0093 order 2 of this",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
      conversationContext: { city: "Hyderabad", wantsVeg: true, excludedAllergens: ["peanut"] },
    });
    assert.equal(qtyRes.status, 200);
    assert.equal(mockCart.length, 1);
    assert.equal(mockCart[0].dish_id, "D0093");
    assert.equal(mockCart[0].quantity, 2);

    // 6. General discovery phrasing with "order" and NO dish ID stays discovery (never adds blindly)
    resetMocks();
    mockUserProfile = { id: "u1", diet: "veg", allergens: ["peanut"], city: "Hyderabad", budget: 1000 };
    const discRes = await callGenie({
      message: "Order something spicy under ₹300, no peanuts, I am vegetarian",
      userId: "u1",
      city: "Hyderabad",
      deliveryAddress: "",
      conversationContext: { city: "Hyderabad", wantsVeg: true, excludedAllergens: ["peanut"] },
    });
    assert.equal(discRes.status, 200);
    assert.equal(mockCart.length, 0);
    assert.equal(mcpCalls.some((c) => c.name === "add_to_cart"), false);
  });

  console.log(`\nREGRESSION SUMMARY: ${passed} passed, ${failed} failed`);
  globalThis.fetch = origFetch;
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  globalThis.fetch = origFetch;
  fs.rmSync(tmpDir, { recursive: true, force: true });
  process.exit(1);
});
