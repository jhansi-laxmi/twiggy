import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";

dotenv.config();

const PORT = Number(process.env.PORT) || 5001;
const COMMERCE_API_URL = (
  process.env.COMMERCE_API_URL || "http://localhost:5000"
).replace(/\/+$/, "");

function parsePositiveMs(raw: string | undefined, fallbackMs: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallbackMs;
}

const COMMERCE_TIMEOUT_MS = parsePositiveMs(process.env.COMMERCE_TIMEOUT_MS, 8000);
const SESSION_TTL_MS = parsePositiveMs(process.env.SESSION_TTL_MS, 30 * 60 * 1000);
const SESSION_SWEEP_INTERVAL_MS = parsePositiveMs(
  process.env.SESSION_SWEEP_INTERVAL_MS,
  60 * 1000
);
const SHUTDOWN_TIMEOUT_MS = parsePositiveMs(process.env.SHUTDOWN_TIMEOUT_MS, 5000);

const DEFAULT_ALLOWED_ORIGINS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:5000",
  "http://127.0.0.1:5000",
  "http://localhost:5001",
  "http://127.0.0.1:5001",
  "http://localhost:6274",
  "http://127.0.0.1:6274"
];

const envOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

const ALLOWED_ORIGINS = new Set(
  envOrigins.length > 0 ? envOrigins : DEFAULT_ALLOWED_ORIGINS
);

// --- Reusable Zod Input Validation Helpers ---
const nonEmptyId = (label: string) =>
  z.string().trim().min(1, `${label} is required`).max(64, `${label} is too long`);

const orderIdSchema = z
  .string()
  .trim()
  .regex(/^[a-fA-F0-9]{24}$/, "order_id must be a valid 24-character hex ID");

const deliveryAddressSchema = z
  .string()
  .trim()
  .min(3, "delivery_address must be at least 3 characters")
  .max(500, "delivery_address is too long");

const confirmationIdSchema = z
  .string()
  .trim()
  .min(1, "confirmation_id is required")
  .max(128, "confirmation_id is too long");

const optionalLatSchema = z.number().finite().min(-90).max(90).optional();
const optionalLngSchema = z.number().finite().min(-180).max(180).optional();

// --- Shared Typed Output Schemas (Zod v4 compatible, matches real Commerce API / Mongoose payloads) ---
const coordsOutputSchema = z.object({
  lat: z.number(),
  lng: z.number()
});

const deliveryEstimateOutputSchema = z.object({
  distance_km: z.number(),
  prep_minutes: z.number(),
  travel_minutes: z.number().nullable(),
  estimated_eta_minutes: z.number().nullable(),
  delivery_speed_kmh: z.number(),
  delivery_available: z.boolean(),
  eta_unavailable_reason: z.string().optional()
});

const restaurantOutputSchema = z.object({
  _id: z.string().optional(),
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  description: z.string().optional(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number().optional(),
  open_hours: z.string().optional(),
  is_open: z.boolean(),
  price_band: z.number().optional(),
  __v: z.number().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  distance_km: z.number().optional(),
  prep_minutes: z.number().optional(),
  travel_minutes: z.number().nullable().optional(),
  estimated_eta_minutes: z.number().nullable().optional(),
  delivery_speed_kmh: z.number().optional(),
  delivery_available: z.boolean().optional(),
  eta_unavailable_reason: z.string().optional()
});

const dishOutputSchema = z.object({
  _id: z.string().optional(),
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number().optional(),
  allergens: z.array(z.string()).default([]),
  price: z.number(),
  prep_minutes: z.number().optional(),
  rating: z.number().optional(),
  __v: z.number().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  distance_km: z.number().optional(),
  travel_minutes: z.number().nullable().optional(),
  estimated_eta_minutes: z.number().nullable().optional(),
  delivery_speed_kmh: z.number().optional(),
  delivery_available: z.boolean().optional(),
  eta_unavailable_reason: z.string().optional()
});

const cartItemOutputSchema = z.object({
  dish_id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  price: z.number(),
  quantity: z.number()
});

const cartOutputSchema = z.object({
  _id: z.string().optional(),
  user_id: z.string(),
  items: z.array(cartItemOutputSchema),
  __v: z.number().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional()
});

const orderStatusHistoryEntrySchema = z.object({
  status: z.enum(["placed", "accepted", "preparing", "out_for_delivery", "delivered", "cancelled"]),
  at: z.string()
});

const scheduledTransitionsSchema = z.object({
  accepted_at: z.string().nullable().optional(),
  preparing_at: z.string().nullable().optional(),
  out_for_delivery_at: z.string().nullable().optional(),
  delivered_at: z.string().nullable().optional()
});

const orderOutputSchema = z.object({
  _id: z.string(),
  user_id: z.string(),
  items: z.array(cartItemOutputSchema),
  total_amount: z.number(),
  status: z.enum(["placed", "accepted", "preparing", "out_for_delivery", "delivered", "cancelled"]),
  placed_at: z.string().nullable().optional(),
  accepted_at: z.string().nullable().optional(),
  preparing_at: z.string().nullable().optional(),
  out_for_delivery_at: z.string().nullable().optional(),
  delivered_at: z.string().nullable().optional(),
  cancelled_at: z.string().nullable().optional(),
  scheduled_transitions: scheduledTransitionsSchema.nullable().optional(),
  status_history: z.array(orderStatusHistoryEntrySchema).optional(),
  delivery_address: z.string(),
  delivery_lat: z.number().optional(),
  delivery_lng: z.number().optional(),
  distance_km: z.number().optional(),
  prep_minutes: z.number().optional(),
  travel_minutes: z.number().nullable().optional(),
  estimated_eta_minutes: z.number().nullable().optional(),
  estimated_delivery_at: z.string().nullable().optional(),
  delivery_speed_kmh: z.number().optional(),
  delivery_available: z.boolean().optional(),
  eta_unavailable_reason: z.string().optional(),
  __v: z.number().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional()
});

type ToolErrorCode = "timeout" | "network_error" | "invalid_input" | "invalid_response" | "api_error";

function buildErrorResult(code: ToolErrorCode, message: string, status?: number) {
  const payload = {
    success: false,
    error: code,
    message,
    ...(status !== undefined ? { status } : {})
  };
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2)
      }
    ]
  };
}

function buildSuccessResult<T extends Record<string, unknown>>(data: T) {
  return {
    isError: false as const,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2)
      }
    ],
    structuredContent: data
  };
}

// Per-request Bearer token context so every MCP tool call forwards the caller's exact JWT.
const requestAuthStore = new AsyncLocalStorage<string>();

function extractBearerHeader(req: express.Request): string | null {
  const raw = req.headers.authorization;
  if (typeof raw !== "string") return null;
  const match = raw.match(/^Bearer\s+(\S+)$/i);
  return match ? `Bearer ${match[1]}` : null;
}

async function fetchCommerceJson(
  url: string,
  init: RequestInit | undefined,
  actionLabel: string
) {
  const authHeader = requestAuthStore.getStore();
  const mergedHeaders = new Headers(init?.headers);
  if (authHeader) {
    mergedHeaders.set("Authorization", authHeader);
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: mergedHeaders,
      signal: AbortSignal.timeout(COMMERCE_TIMEOUT_MS)
    });
  } catch (error) {
    const isTimeout =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");
    if (isTimeout) {
      return buildErrorResult(
        "timeout",
        `Commerce API request timed out after ${Math.round(COMMERCE_TIMEOUT_MS / 1000)}s while ${actionLabel}. Check MongoDB Atlas connectivity.`
      );
    }
    return buildErrorResult(
      "network_error",
      `Unable to reach Commerce API while ${actionLabel}.`
    );
  }

  let data: Record<string, unknown>;
  try {
    const raw = await response.text();
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return buildErrorResult(
        "invalid_response",
        `Commerce API returned an unexpected response while ${actionLabel}.`,
        response.status
      );
    }
    data = parsed as Record<string, unknown>;
  } catch {
    return buildErrorResult(
      "invalid_response",
      `Commerce API returned invalid JSON while ${actionLabel}.`,
      response.status
    );
  }

  if (!response.ok) {
    const message =
      typeof data.message === "string" && data.message.trim()
        ? data.message
        : `Commerce API returned HTTP ${response.status} while ${actionLabel}.`;
    return buildErrorResult("api_error", message, response.status);
  }

  return buildSuccessResult(data);
}

function createMcpServer(): McpServer {
  const server = new McpServer({
    name: "twiggy-mcp-server",
    version: "1.0.0"
  });

  // Tool 1: Search restaurants
  server.registerTool(
    "search_restaurants",
    {
      title: "Search Restaurants",
      description:
        "Search restaurants by optional city, cuisine, rating filters, open status, and rating sort.",
      inputSchema: {
        city: z.string().trim().min(1).max(64).optional(),
        cuisine: z.string().trim().min(1).max(64).optional(),
        min_rating: z.number().min(0).max(5).optional(),
        min_rating_gt: z.number().min(0).max(5).optional(),
        max_rating: z.number().min(0).max(5).optional(),
        max_rating_lt: z.number().min(0).max(5).optional(),
        exact_rating: z.number().min(0).max(5).optional(),
        is_open: z.boolean().optional(),
        sort: z.enum(["rating_desc"]).optional()
      },
      outputSchema: {
        success: z.boolean(),
        count: z.number(),
        customer_coords: coordsOutputSchema.optional(),
        restaurants: z.array(restaurantOutputSchema)
      }
    },
    async ({
      city,
      cuisine,
      min_rating,
      min_rating_gt,
      max_rating,
      max_rating_lt,
      exact_rating,
      is_open,
      sort
    }) => {
      const params = new URLSearchParams();
      if (city) params.set("city", city);
      if (cuisine) params.set("cuisine", cuisine);
      if (typeof min_rating === "number") params.set("min_rating", String(min_rating));
      if (typeof min_rating_gt === "number") {
        params.set("min_rating_gt", String(min_rating_gt));
      }
      if (typeof max_rating === "number") params.set("max_rating", String(max_rating));
      if (typeof max_rating_lt === "number") {
        params.set("max_rating_lt", String(max_rating_lt));
      }
      if (typeof exact_rating === "number") params.set("exact_rating", String(exact_rating));
      if (typeof is_open === "boolean") params.set("is_open", String(is_open));
      if (sort) params.set("sort", sort);
      const qs = params.toString() ? `?${params.toString()}` : "";

      return fetchCommerceJson(
        `${COMMERCE_API_URL}/api/restaurants${qs}`,
        undefined,
        "searching restaurants"
      );
    }
  );

  // Tool 2: Get restaurant menu
  server.registerTool(
    "get_menu",
    {
      title: "Get Restaurant Menu",
      description:
        "Retrieve dishes available at a restaurant, with optional M2 dietary, allergen, price, and rating filters.",
      inputSchema: {
        restaurant_id: nonEmptyId("restaurant_id"),
        veg_type: z.enum(["veg", "egg", "nonveg", "eggetarian"]).optional(),
        jain_friendly: z.boolean().optional(),
        exclude_allergens: z.array(z.string().trim().min(1)).optional(),
        max_price: z.number().finite().positive().optional(),
        min_rating: z.number().finite().min(0).max(5).optional()
      },
      outputSchema: {
        success: z.boolean(),
        restaurant: z.string(),
        customer_coords: coordsOutputSchema.optional(),
        delivery_estimate: deliveryEstimateOutputSchema.nullable().optional(),
        count: z.number(),
        dishes: z.array(dishOutputSchema)
      }
    },
    async ({
      restaurant_id,
      veg_type,
      jain_friendly,
      exclude_allergens,
      max_price,
      min_rating
    }) => {
      const params = new URLSearchParams();
      if (veg_type) params.set("veg_type", veg_type);
      if (typeof jain_friendly === "boolean") {
        params.set("jain_friendly", String(jain_friendly));
      }
      if (Array.isArray(exclude_allergens) && exclude_allergens.length > 0) {
        params.set("exclude_allergens", exclude_allergens.join(","));
      }
      if (typeof max_price === "number") params.set("max_price", String(max_price));
      if (typeof min_rating === "number") params.set("min_rating", String(min_rating));
      const qs = params.toString() ? `?${params.toString()}` : "";

      return fetchCommerceJson(
        `${COMMERCE_API_URL}/api/restaurants/${encodeURIComponent(restaurant_id)}/menu${qs}`,
        undefined,
        `loading menu for ${restaurant_id}`
      );
    }
  );

  // Tool 3: Add to cart
  server.registerTool(
    "add_to_cart",
    {
      title: "Add to Cart",
      description: "Add a dish to the authenticated user's shopping cart.",
      inputSchema: {
        user_id: nonEmptyId("user_id").optional(),
        dish_id: nonEmptyId("dish_id"),
        quantity: z.number().int().min(1).max(50).default(1)
      },
      outputSchema: {
        success: z.boolean(),
        message: z.string(),
        cart: cartOutputSchema,
        safety_warnings: z.array(z.string()).optional()
      }
    },
    async ({ user_id, dish_id, quantity }) =>
      fetchCommerceJson(
        `${COMMERCE_API_URL}/api/cart/add`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(user_id ? { user_id } : {}),
            dish_id,
            quantity
          })
        },
        `adding ${dish_id} to cart`
      )
  );

  // Tool 4: View cart
  server.registerTool(
    "view_cart",
    {
      title: "View Cart",
      description: "View all items in the authenticated user's shopping cart.",
      inputSchema: {
        user_id: nonEmptyId("user_id").optional()
      },
      outputSchema: {
        success: z.boolean(),
        cart: cartOutputSchema
      }
    },
    async ({ user_id }) =>
      fetchCommerceJson(
        user_id
          ? `${COMMERCE_API_URL}/api/cart/${encodeURIComponent(user_id)}`
          : `${COMMERCE_API_URL}/api/cart`,
        undefined,
        "retrieving cart"
      )
  );

  // Tool 5: Preview order
  server.registerTool(
    "preview_order",
    {
      title: "Preview Order",
      description:
        "Preview the authenticated user's cart before placing an order, returning a single-use confirmation ID tied to the current cart contents.",
      inputSchema: {
        user_id: nonEmptyId("user_id").optional(),
        delivery_address: deliveryAddressSchema,
        delivery_lat: optionalLatSchema,
        delivery_lng: optionalLngSchema
      },
      outputSchema: {
        success: z.boolean(),
        message: z.string(),
        confirmation_id: z.string(),
        items: z.array(cartItemOutputSchema),
        total_amount: z.number(),
        delivery_address: z.string(),
        expires_in_seconds: z.number(),
        requires_extra_confirmation: z.boolean().optional(),
        extra_confirmation_threshold: z.number().optional(),
        safety_warnings: z.array(z.string()).optional(),
        delivery_lat: z.number().optional(),
        delivery_lng: z.number().optional(),
        distance_km: z.number().optional(),
        prep_minutes: z.number().optional(),
        travel_minutes: z.number().nullable().optional(),
        estimated_eta_minutes: z.number().nullable().optional(),
        delivery_speed_kmh: z.number().optional(),
        delivery_available: z.boolean().optional(),
        eta_unavailable_reason: z.string().optional()
      }
    },
    async ({ user_id, delivery_address, delivery_lat, delivery_lng }) => {
      const hasLat = typeof delivery_lat === "number";
      const hasLng = typeof delivery_lng === "number";
      if (hasLat !== hasLng) {
        return buildErrorResult(
          "invalid_input",
          "Both delivery_lat and delivery_lng are required when providing coordinates."
        );
      }

      return fetchCommerceJson(
        `${COMMERCE_API_URL}/api/orders/preview`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(user_id ? { user_id } : {}),
            delivery_address,
            ...(hasLat && hasLng ? { delivery_lat, delivery_lng } : {})
          })
        },
        "previewing order"
      );
    }
  );

  // Tool 6: Place order
  server.registerTool(
    "place_order",
    {
      title: "Place Order",
      description:
        "Place an order using a valid, unexpired, single-use confirmation ID matching the current cart contents. Orders above ₹2,000 also require extra_confirmation_token from explicit high-value approval.",
      inputSchema: {
        user_id: nonEmptyId("user_id").optional(),
        confirmation_id: confirmationIdSchema,
        delivery_address: deliveryAddressSchema,
        extra_confirmation_token: z
          .string()
          .trim()
          .min(1, "extra_confirmation_token cannot be empty")
          .max(128, "extra_confirmation_token is too long")
          .optional(),
        delivery_lat: optionalLatSchema,
        delivery_lng: optionalLngSchema
      },
      outputSchema: {
        success: z.boolean(),
        message: z.string(),
        order: orderOutputSchema
      }
    },
    async ({
      user_id,
      confirmation_id,
      delivery_address,
      extra_confirmation_token,
      delivery_lat,
      delivery_lng
    }) => {
      const hasLat = typeof delivery_lat === "number";
      const hasLng = typeof delivery_lng === "number";
      if (hasLat !== hasLng) {
        return buildErrorResult(
          "invalid_input",
          "Both delivery_lat and delivery_lng are required when providing coordinates."
        );
      }

      return fetchCommerceJson(
        `${COMMERCE_API_URL}/api/orders/place`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(user_id ? { user_id } : {}),
            confirmation_id,
            delivery_address,
            ...(extra_confirmation_token ? { extra_confirmation_token } : {}),
            ...(hasLat && hasLng ? { delivery_lat, delivery_lng } : {})
          })
        },
        "placing order"
      );
    }
  );

  // Tool 7: Track order
  server.registerTool(
    "track_order",
    {
      title: "Track Order",
      description: "Track the status of a Twiggy order owned by the authenticated user.",
      inputSchema: {
        order_id: orderIdSchema
      },
      outputSchema: {
        success: z.boolean(),
        order: orderOutputSchema
      }
    },
    async ({ order_id }) =>
      fetchCommerceJson(
        `${COMMERCE_API_URL}/api/orders/track/${encodeURIComponent(order_id)}`,
        undefined,
        `tracking order ${order_id}`
      )
  );

  // Tool 8: Cancel order
  server.registerTool(
    "cancel_order",
    {
      title: "Cancel Order",
      description: "Cancel an eligible Twiggy order owned by the authenticated user (placed status only).",
      inputSchema: {
        user_id: nonEmptyId("user_id").optional(),
        order_id: orderIdSchema
      },
      outputSchema: {
        success: z.boolean(),
        message: z.string(),
        order: orderOutputSchema
      }
    },
    async ({ user_id, order_id }) =>
      fetchCommerceJson(
        `${COMMERCE_API_URL}/api/orders/cancel/${encodeURIComponent(order_id)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(user_id ? { user_id } : {})
        },
        `cancelling order ${order_id}`
      )
  );

  // Tool 9: Clear cart (two-step: omit confirmation_id to request single-use confirmation; provide confirmation_id to atomically clear)
  server.registerTool(
    "clear_cart",
    {
      title: "Clear Cart",
      description:
        "Safely clear the authenticated user's shopping cart in two steps. Omit confirmation_id to request a single-use, expiring confirmation ID bound to the user's current cart; provide confirmation_id after explicit user approval to atomically empty the cart.",
      inputSchema: {
        user_id: nonEmptyId("user_id").optional(),
        confirmation_id: confirmationIdSchema.optional()
      },
      outputSchema: {
        success: z.boolean(),
        already_empty: z.boolean().optional(),
        confirmation_id: z.string().optional(),
        message: z.string(),
        removed_count: z.number().optional(),
        distinct_count: z.number(),
        item_count: z.number(),
        total_amount: z.number(),
        expires_in_seconds: z.number().optional(),
        cart: cartOutputSchema
      }
    },
    async ({ user_id, confirmation_id }) => {
      if (!confirmation_id) {
        return fetchCommerceJson(
          `${COMMERCE_API_URL}/api/cart/clear/request`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(user_id ? { user_id } : {})
          },
          "requesting cart clear confirmation"
        );
      }

      return fetchCommerceJson(
        `${COMMERCE_API_URL}/api/cart`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(user_id ? { user_id } : {}),
            confirmation_id
          })
        },
        "clearing cart"
      );
    }
  );

  return server;
}

interface SessionEntry {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  lastActivity: number;
}

const sessions = new Map<string, SessionEntry>();

function getSessionId(req: express.Request): string | undefined {
  const header = req.headers["mcp-session-id"];
  return typeof header === "string" && header.trim() ? header.trim() : undefined;
}

function sendJsonRpcError(
  res: express.Response,
  status: number,
  code: number,
  message: string
) {
  if (!res.headersSent) {
    res.status(status).json({
      jsonrpc: "2.0",
      error: { code, message },
      id: null
    });
  }
}

function closeSessionEntry(sid: string, entry: SessionEntry) {
  sessions.delete(sid);
  void entry.transport.close().catch(() => {});
  void entry.server.close().catch(() => {});
}

const app = express();

// Enforce trusted-origin allowlist explicitly before CORS headers are emitted.
// Requests without an Origin header (CLI, server-to-server, Node SDK) remain allowed.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    sendJsonRpcError(res, 403, -32000, `Origin not allowed: ${origin}`);
    return;
  }
  next();
});

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || ALLOWED_ORIGINS.has(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    allowedHeaders: [
      "Content-Type",
      "Accept",
      "Authorization",
      "Mcp-Session-Id",
      "Last-Event-ID"
    ],
    exposedHeaders: ["Mcp-Session-Id"]
  })
);
app.use(express.json());

async function startServer() {
  // Periodic idle session TTL cleanup (unref'd so it never blocks process exit).
  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [sid, entry] of sessions.entries()) {
      if (now - entry.lastActivity > SESSION_TTL_MS) {
        console.log("Reaping idle MCP session:", sid);
        closeSessionEntry(sid, entry);
      }
    }
  }, SESSION_SWEEP_INTERVAL_MS);
  sweepTimer.unref();

  // Require Bearer token authentication on every /mcp request and bind it via AsyncLocalStorage.
  app.use("/mcp", (req, res, next) => {
    const authHeader = extractBearerHeader(req);
    if (!authHeader) {
      sendJsonRpcError(
        res,
        401,
        -32001,
        "Authentication required. Provide Authorization: Bearer <token>."
      );
      return;
    }
    requestAuthStore.run(authHeader, () => next());
  });

  app.post("/mcp", async (req, res) => {
    const sessionId = getSessionId(req);

    // 1. Existing stateful session
    if (sessionId) {
      const entry = sessions.get(sessionId);
      if (!entry) {
        sendJsonRpcError(res, 404, -32001, "Session not found");
        return;
      }
      entry.lastActivity = Date.now();

      try {
        await entry.transport.handleRequest(req, res, req.body);
      } catch (error) {
        console.error("MCP session request error:", error);
        sendJsonRpcError(
          res,
          500,
          -32603,
          error instanceof Error ? error.message : "MCP request failed"
        );
      }
      return;
    }

    // 2. New stateful session initialization (MCP Inspector / SDK clients)
    if (isInitializeRequest(req.body)) {
      const server = createMcpServer();
      let cleanedUp = false;

      const cleanupSession = (sid?: string) => {
        if (cleanedUp) return;
        cleanedUp = true;
        if (sid) {
          sessions.delete(sid);
        }
        void server.close().catch(() => {});
      };

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid) => {
          sessions.set(sid, { server, transport, lastActivity: Date.now() });
          console.log("MCP session initialized:", sid);
        },
        onsessionclosed: (sid) => {
          console.log("MCP session closed:", sid);
          cleanupSession(sid);
        }
      });

      transport.onclose = () => {
        cleanupSession(transport.sessionId);
      };

      try {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } catch (error) {
        console.error("MCP initialize error:", error);
        cleanupSession(transport.sessionId);
        void transport.close().catch(() => {});
        sendJsonRpcError(
          res,
          500,
          -32603,
          error instanceof Error ? error.message : "MCP initialization failed"
        );
      }
      return;
    }

    // 3. Stateless one-shot JSON-RPC request (e.g., Genie Web direct tool calls)
    const server = createMcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined
    });

    let closed = false;
    const cleanupStateless = () => {
      if (closed) return;
      closed = true;
      void transport.close().catch(() => {});
      void server.close().catch(() => {});
    };

    res.on("close", cleanupStateless);

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error("MCP stateless request error:", error);
      cleanupStateless();
      sendJsonRpcError(
        res,
        500,
        -32603,
        error instanceof Error ? error.message : "MCP request failed"
      );
    }
  });

  app.get("/mcp", async (req, res) => {
    const sessionId = getSessionId(req);
    if (!sessionId) {
      sendJsonRpcError(res, 400, -32000, "Invalid or missing session ID");
      return;
    }

    const entry = sessions.get(sessionId);
    if (!entry) {
      sendJsonRpcError(res, 404, -32001, "Session not found");
      return;
    }
    entry.lastActivity = Date.now();

    try {
      await entry.transport.handleRequest(req, res);
    } catch (error) {
      console.error("MCP SSE stream error:", error);
      sendJsonRpcError(
        res,
        500,
        -32603,
        error instanceof Error ? error.message : "MCP SSE stream failed"
      );
    }
  });

  app.delete("/mcp", async (req, res) => {
    const sessionId = getSessionId(req);
    if (!sessionId) {
      sendJsonRpcError(res, 400, -32000, "Invalid or missing session ID");
      return;
    }

    const entry = sessions.get(sessionId);
    if (!entry) {
      sendJsonRpcError(res, 404, -32001, "Session not found");
      return;
    }
    entry.lastActivity = Date.now();

    try {
      await entry.transport.handleRequest(req, res);
    } catch (error) {
      console.error("MCP session delete error:", error);
      sendJsonRpcError(
        res,
        500,
        -32603,
        error instanceof Error ? error.message : "Failed to close session"
      );
    }
  });

  const httpServer = app.listen(PORT, () => {
    console.log(`Twiggy MCP Server running on port ${PORT}`);
    console.log(`MCP endpoint: http://localhost:${PORT}/mcp`);
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Shutting down MCP server (${signal})...`);

    clearInterval(sweepTimer);
    for (const [sid, entry] of sessions.entries()) {
      closeSessionEntry(sid, entry);
    }

    // Bound shutdown duration so lingering SSE streams never hang process exit.
    const forceExitTimer = setTimeout(() => {
      console.warn("Forcing MCP server exit after shutdown timeout.");
      if (typeof httpServer.closeAllConnections === "function") {
        httpServer.closeAllConnections();
      }
      process.exit(0);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExitTimer.unref();

    if (typeof httpServer.closeIdleConnections === "function") {
      httpServer.closeIdleConnections();
    }
    httpServer.close(() => {
      clearTimeout(forceExitTimer);
      process.exit(0);
    });
  };

  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

startServer().catch(console.error);
