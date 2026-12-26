#!/usr/bin/env node
/**
 * Automated M3 MCP Server & Confirmation Security Test Suite.
 * Tests all 8 MCP tools, Zod input/output schemas, session lifecycle,
 * idle session TTL cleanup, trusted-origin CORS allowlist, confirmation
 * persistence (MongoDB), deterministic cart-hash invalidation, reuse
 * prevention, real-time expiry, and real timeout handling across all 8 tools.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_ROOT = path.resolve(__dirname, "..");
const API_ROOT = path.resolve(MCP_ROOT, "..", "commerce-api");

const EXPECTED_TOOLS = [
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "place_order",
  "track_order",
  "cancel_order"
];

function killTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(child.pid), "/f", "/t"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    // Ignore already exited
  }
}

async function waitForPort(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (res.status > 0) return;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function parseRpc(raw, contentType) {
  if (contentType.includes("text/event-stream")) {
    const dataLine = raw
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .pop();
    if (!dataLine) throw new Error("Empty SSE response from MCP server");
    return JSON.parse(dataLine.slice(5).trim());
  }
  return JSON.parse(raw);
}

async function mcpRequest(mcpUrl, body, headers = {}) {
  const res = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...headers
    },
    body: JSON.stringify(body)
  });
  const ct = res.headers.get("content-type") || "";
  const raw = await res.text();
  let rpc = {};
  try {
    rpc = raw ? parseRpc(raw, ct) : {};
  } catch {
    rpc = { raw };
  }
  return {
    status: res.status,
    headers: res.headers,
    rpc
  };
}

async function initSession(mcpUrl, extraHeaders = {}) {
  const initRes = await mcpRequest(
    mcpUrl,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "twiggy-m3-test", version: "1.0.0" }
      }
    },
    extraHeaders
  );
  assert.equal(initRes.status, 200, `Initialize failed with HTTP ${initRes.status}`);
  const sessionId = initRes.headers.get("mcp-session-id");
  assert.ok(sessionId, "Expected Mcp-Session-Id response header");

  const notif = await mcpRequest(
    mcpUrl,
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { "Mcp-Session-Id": sessionId, ...extraHeaders }
  );
  assert.ok([200, 202, 204].includes(notif.status));
  return { sessionId, initRes };
}

function assertMatchesJsonSchema(schema, value, pathLabel = "data") {
  if (!schema || typeof schema !== "object") return;
  if (Array.isArray(schema.anyOf)) {
    const ok = schema.anyOf.some((branch) => {
      try {
        assertMatchesJsonSchema(branch, value, pathLabel);
        return true;
      } catch {
        return false;
      }
    });
    assert.ok(ok, `${pathLabel} did not match anyOf schema`);
    return;
  }
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.length) {
    const actual =
      value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
    const typeOk = types.some(
      (t) => t === actual || (t === "integer" && actual === "number" && Number.isInteger(value))
    );
    assert.ok(typeOk, `${pathLabel} expected ${types.join("|")}, got ${actual}`);
  }
  if (schema.enum) {
    assert.ok(schema.enum.includes(value), `${pathLabel} value ${JSON.stringify(value)} not in enum`);
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const props = schema.properties || {};
    for (const reqKey of schema.required || []) {
      assert.ok(Object.prototype.hasOwnProperty.call(value, reqKey), `${pathLabel} missing required '${reqKey}'`);
    }
    if (schema.additionalProperties === false) {
      for (const k of Object.keys(value)) {
        assert.ok(
          Object.prototype.hasOwnProperty.call(props, k),
          `${pathLabel}/${k} must NOT have additional properties`
        );
      }
    }
    for (const [k, propSchema] of Object.entries(props)) {
      if (Object.prototype.hasOwnProperty.call(value, k)) {
        assertMatchesJsonSchema(propSchema, value[k], `${pathLabel}/${k}`);
      }
    }
  } else if (Array.isArray(value) && schema.items) {
    value.forEach((item, idx) =>
      assertMatchesJsonSchema(schema.items, item, `${pathLabel}/${idx}`)
    );
  }
}

let activeDefaultToken = "";

async function callTool(mcpUrl, name, args, sessionId, id = 10, token = activeDefaultToken) {
  const headers = {
    ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };
  const res = await mcpRequest(
    mcpUrl,
    {
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args }
    },
    headers
  );
  const text = res.rpc.result?.content?.[0]?.text || "{}";
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return {
    status: res.status,
    isError: Boolean(res.rpc.result?.isError),
    rpcError: res.rpc.error || null,
    structuredContent: res.rpc.result?.structuredContent || null,
    data
  };
}

let passed = 0;
let failed = 0;

async function test(label, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${label}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${label}`);
    console.error(`  -> ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function main() {
  const API_PORT = 5070;
  const MCP_PORT = 5071;
  const API_URL = `http://localhost:${API_PORT}`;
  const MCP_URL = `http://localhost:${MCP_PORT}/mcp`;

  // Start isolated Commerce API (2-second confirmation TTL for real expiry test) + MCP server.
  const apiProc = spawn("npx", ["tsx", "src/server.ts"], {
    cwd: API_ROOT,
    env: {
      ...process.env,
      PORT: String(API_PORT),
      CONFIRMATION_TTL_SECONDS: "2"
    },
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32"
  });

  const mcpProc = spawn("npx", ["tsx", "src/server.ts"], {
    cwd: MCP_ROOT,
    env: {
      ...process.env,
      PORT: String(MCP_PORT),
      COMMERCE_API_URL: API_URL,
      SESSION_TTL_MS: "1200",
      SESSION_SWEEP_INTERVAL_MS: "250",
      COMMERCE_TIMEOUT_MS: "8000"
    },
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32"
  });

  // Start a hanging mock server + fast-timeout MCP instance for real timeout tests.
  const hangServer = http.createServer(() => {
    // Intentionally never respond to trigger AbortSignal.timeout
  });
  await new Promise((resolve) => hangServer.listen(0, "127.0.0.1", resolve));
  const hangPort = hangServer.address().port;
  const TIMEOUT_MCP_PORT = 5072;
  const TIMEOUT_MCP_URL = `http://localhost:${TIMEOUT_MCP_PORT}/mcp`;
  const timeoutMcpProc = spawn("npx", ["tsx", "src/server.ts"], {
    cwd: MCP_ROOT,
    env: {
      ...process.env,
      PORT: String(TIMEOUT_MCP_PORT),
      COMMERCE_API_URL: `http://127.0.0.1:${hangPort}`,
      COMMERCE_TIMEOUT_MS: "350"
    },
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32"
  });

  try {
    await Promise.all([
      waitForPort(`${API_URL}/`),
      waitForPort(MCP_URL),
      waitForPort(TIMEOUT_MCP_URL)
    ]);

    const { createRequire: crTop } = await import("node:module");
    const dnsTop = await import("node:dns");
    dnsTop.setServers(["8.8.8.8", "1.1.1.1"]);
    const reqTop = crTop(import.meta.url);
    const mongooseTop = reqTop("mongoose");
    const dotenvTop = reqTop("dotenv");
    const apiEnvTop = dotenvTop.config({ path: path.join(API_ROOT, ".env") }).parsed || {};
    const mongoUriTop = apiEnvTop.MONGODB_URI || process.env.MONGODB_URI;
    assert.ok(mongoUriTop, "MONGODB_URI missing for MCP test cleanup");
    const cleanupConn = await mongooseTop.createConnection(mongoUriTop, { dbName: "twiggy" }).asPromise();
    const evalUserIds = [];

    const mintEvalUser = async (diet = "nonveg", allergens = [], city = "Bengaluru", budget = 5000) => {
      const res = await fetch(`${API_URL}/api/eval/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ diet, allergens, city, budget })
      });
      assert.equal(res.status, 200, "Failed to mint eval token");
      const { token } = await res.json();
      assert.ok(token);
      const meRes = await fetch(`${API_URL}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const { user } = await meRes.json();
      evalUserIds.push(user.id);
      return { token, userId: user.id };
    };

    const primaryUser = await mintEvalUser("nonveg", [], "Bengaluru", 5000);
    activeDefaultToken = primaryUser.token;
    const authHdr = { Authorization: `Bearer ${activeDefaultToken}` };

    // 0. MCP Bearer token enforcement
    await test("MCP endpoint requires valid Bearer token (401 when missing/malformed)", async () => {
      const noAuth = await mcpRequest(MCP_URL, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {}
      });
      assert.equal(noAuth.status, 401);

      const badScheme = await mcpRequest(
        MCP_URL,
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        { Authorization: "Basic abc" }
      );
      assert.equal(badScheme.status, 401);
    });

    // 1. CORS allowlist
    await test("CORS allowlist accepts trusted origin, rejects untrusted, allows CLI", async () => {
      const okOrigin = await mcpRequest(
        MCP_URL,
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { Origin: "http://localhost:3000", ...authHdr }
      );
      assert.equal(okOrigin.status, 200);
      assert.equal(
        okOrigin.headers.get("access-control-allow-origin"),
        "http://localhost:3000"
      );

      const badOrigin = await mcpRequest(
        MCP_URL,
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        { Origin: "https://untrusted.example.com", ...authHdr }
      );
      assert.equal(badOrigin.status, 403);

      const noOrigin = await mcpRequest(
        MCP_URL,
        { jsonrpc: "2.0", id: 3, method: "tools/list", params: {} },
        authHdr
      );
      assert.equal(noOrigin.status, 200);
    });

    // 2. Tools list & typed outputSchema metadata
    const toolSchemas = new Map();
    await test("All 8 tools registered with exact names, title, and outputSchema", async () => {
      const { sessionId } = await initSession(MCP_URL, authHdr);
      const listRes = await mcpRequest(
        MCP_URL,
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        { "Mcp-Session-Id": sessionId, ...authHdr }
      );
      const tools = listRes.rpc.result?.tools || [];
      assert.equal(tools.length, 9);
      for (const expected of [...EXPECTED_TOOLS, "clear_cart"]) {
        const t = tools.find((x) => x.name === expected);
        assert.ok(t, `Missing tool: ${expected}`);
        assert.ok(t.title && t.title.length > 0, `Missing title on ${expected}`);
        assert.ok(t.outputSchema, `Missing outputSchema on ${expected}`);
        toolSchemas.set(expected, t.outputSchema);
      }
      await fetch(MCP_URL, { method: "DELETE", headers: { "Mcp-Session-Id": sessionId, ...authHdr } });
    });

    // 2b. Strict outputSchema validation (zero additionalProperties) across ALL 8 tools
    await test("All 8 tool responses strictly match JSON outputSchema (no additional properties)", async () => {
      const r = await callTool(MCP_URL, "search_restaurants", {});
      assert.equal(r.isError, false);
      assertMatchesJsonSchema(toolSchemas.get("search_restaurants"), r.structuredContent, "search_restaurants");

      const openRest = r.data.restaurants.find((x) => x.is_open);
      const m = await callTool(MCP_URL, "get_menu", { restaurant_id: openRest.id });
      assert.equal(m.isError, false);
      assertMatchesJsonSchema(toolSchemas.get("get_menu"), m.structuredContent, "get_menu");

      const schemaUser = await mintEvalUser("nonveg", [], openRest.city, 5000);
      const uid = schemaUser.userId;
      const d0 = m.data.dishes[0];
      const lat = Number((openRest.lat + 0.01).toFixed(5));
      const lng = Number((openRest.lng + 0.01).toFixed(5));

      const emptyCart = await callTool(MCP_URL, "view_cart", {}, undefined, 10, schemaUser.token);
      assert.equal(emptyCart.isError, false);
      assertMatchesJsonSchema(toolSchemas.get("view_cart"), emptyCart.structuredContent, "view_cart(empty)");

      const add = await callTool(MCP_URL, "add_to_cart", { dish_id: d0.id, quantity: 1 }, undefined, 10, schemaUser.token);
      assert.equal(add.isError, false);
      assertMatchesJsonSchema(toolSchemas.get("add_to_cart"), add.structuredContent, "add_to_cart");

      const view = await callTool(MCP_URL, "view_cart", { user_id: uid }, undefined, 10, schemaUser.token);
      assert.equal(view.isError, false);
      assertMatchesJsonSchema(toolSchemas.get("view_cart"), view.structuredContent, "view_cart");

      const prev = await callTool(MCP_URL, "preview_order", {
        delivery_address: "12 MG Road",
        delivery_lat: lat,
        delivery_lng: lng
      }, undefined, 10, schemaUser.token);
      assert.equal(prev.isError, false);
      assertMatchesJsonSchema(toolSchemas.get("preview_order"), prev.structuredContent, "preview_order");

      const place = await callTool(MCP_URL, "place_order", {
        confirmation_id: prev.data.confirmation_id,
        delivery_address: "12 MG Road",
        delivery_lat: lat,
        delivery_lng: lng
      }, undefined, 10, schemaUser.token);
      assert.equal(place.isError, false);
      assertMatchesJsonSchema(toolSchemas.get("place_order"), place.structuredContent, "place_order");

      const track = await callTool(MCP_URL, "track_order", { order_id: place.data.order._id }, undefined, 10, schemaUser.token);
      assert.equal(track.isError, false);
      assertMatchesJsonSchema(toolSchemas.get("track_order"), track.structuredContent, "track_order");

      const cancel = await callTool(MCP_URL, "cancel_order", {
        order_id: place.data.order._id
      }, undefined, 10, schemaUser.token);
      assert.equal(cancel.isError, false);
      assertMatchesJsonSchema(toolSchemas.get("cancel_order"), cancel.structuredContent, "cancel_order");
    });

    // 3. Session lifecycle (invalid ID -> 404, DELETE -> 200, post-delete -> 404)
    await test("Stateful session lifecycle & DELETE cleanup", async () => {
      const { sessionId } = await initSession(MCP_URL, authHdr);
      const c1 = await callTool(MCP_URL, "search_restaurants", { city: "Bengaluru" }, sessionId, 1);
      const c2 = await callTool(MCP_URL, "get_menu", { restaurant_id: "R001" }, sessionId, 2);
      assert.equal(c1.isError, false);
      assert.equal(c2.isError, false);
      assert.ok(c1.structuredContent);
      assert.ok(c2.structuredContent);

      const badSid = await mcpRequest(
        MCP_URL,
        { jsonrpc: "2.0", id: 3, method: "tools/list", params: {} },
        { "Mcp-Session-Id": "non-existent-session", ...authHdr }
      );
      assert.equal(badSid.status, 404);

      const del = await fetch(MCP_URL, {
        method: "DELETE",
        headers: { "Mcp-Session-Id": sessionId, ...authHdr }
      });
      assert.equal(del.status, 200);

      const afterDel = await mcpRequest(
        MCP_URL,
        { jsonrpc: "2.0", id: 4, method: "tools/list", params: {} },
        { "Mcp-Session-Id": sessionId, ...authHdr }
      );
      assert.equal(afterDel.status, 404);
    });

    // 4. Idle session TTL cleanup
    await test("Idle session TTL reaper evicts inactive sessions", async () => {
      const { sessionId } = await initSession(MCP_URL, authHdr);
      await new Promise((r) => setTimeout(r, 1700));
      const check = await mcpRequest(
        MCP_URL,
        { jsonrpc: "2.0", id: 5, method: "tools/list", params: {} },
        { "Mcp-Session-Id": sessionId, ...authHdr }
      );
      assert.equal(check.status, 404);
    });

    // 5. Zod input validation across tools
    await test("Zod input validation rejects invalid IDs, empty strings, bad coords, bad quantity", async () => {
      const blankUser = await callTool(MCP_URL, "view_cart", { user_id: "   " });
      assert.ok(blankUser.isError || blankUser.rpcError);

      const badQty = await callTool(MCP_URL, "add_to_cart", {
        user_id: "u1",
        dish_id: "D0001",
        quantity: 0
      });
      assert.ok(badQty.isError || badQty.rpcError);

      const badOrderId = await callTool(MCP_URL, "track_order", { order_id: "not-an-objectid" });
      assert.ok(badOrderId.isError || badOrderId.rpcError);

      const shortAddr = await callTool(MCP_URL, "preview_order", {
        user_id: "u1",
        delivery_address: "a"
      });
      assert.ok(shortAddr.isError || shortAddr.rpcError);

      const partialCoords = await callTool(MCP_URL, "preview_order", {
        user_id: "u1",
        delivery_address: "12 MG Road",
        delivery_lat: 12.97
      });
      assert.equal(partialCoords.isError, true);
      assert.equal(partialCoords.data.error, "invalid_input");

      const outOfRange = await callTool(MCP_URL, "preview_order", {
        user_id: "u1",
        delivery_address: "12 MG Road",
        delivery_lat: 99,
        delivery_lng: 77.59
      });
      assert.ok(outOfRange.isError || outOfRange.rpcError);

      const badVeg = await callTool(MCP_URL, "get_menu", {
        restaurant_id: "R001",
        veg_type: "vegan"
      });
      assert.ok(badVeg.isError || badVeg.rpcError);
    });

    // 6. Full 8-tool happy path + confirmation reuse, cross-user theft, cart-hash invalidation, expiry
    await test("Confirmation security: happy path, cross-user block, cart invalidation, reuse block, expiry", async () => {
      const restRes = await callTool(MCP_URL, "search_restaurants", { city: "Bengaluru" });
      assert.equal(restRes.isError, false);
      const openRest = restRes.data.restaurants.find((r) => r.is_open);
      const menuRes = await callTool(MCP_URL, "get_menu", {
        restaurant_id: openRest.id,
        veg_type: "veg"
      });
      assert.equal(menuRes.isError, false);
      const d0 = menuRes.data.dishes[0];

      const userA = await mintEvalUser("veg", [], openRest.city, 5000);
      const userB = await mintEvalUser("veg", [], openRest.city, 5000);
      const uidA = userA.userId;
      const uidB = userB.userId;
      const lat = Number((openRest.lat + 0.01).toFixed(5));
      const lng = Number((openRest.lng + 0.01).toFixed(5));

      // Add & view cart
      const addA = await callTool(MCP_URL, "add_to_cart", {
        dish_id: d0.id,
        quantity: 1
      }, undefined, 10, userA.token);
      assert.equal(addA.isError, false);
      assert.ok(addA.structuredContent);

      const viewA = await callTool(MCP_URL, "view_cart", {}, undefined, 10, userA.token);
      assert.equal(viewA.isError, false);
      assert.equal(viewA.data.cart.items.length, 1);

      // Preview #1 -> attempt cross-user theft by B
      const prev1 = await callTool(MCP_URL, "preview_order", {
        delivery_address: "12 MG Road",
        delivery_lat: lat,
        delivery_lng: lng
      }, undefined, 10, userA.token);
      assert.equal(prev1.isError, false);
      assert.ok(prev1.data.confirmation_id);
      assert.ok(prev1.structuredContent);

      await callTool(MCP_URL, "add_to_cart", { dish_id: d0.id, quantity: 1 }, undefined, 10, userB.token);
      const steal = await callTool(MCP_URL, "place_order", {
        confirmation_id: prev1.data.confirmation_id,
        delivery_address: "99 Other Street"
      }, undefined, 10, userB.token);
      assert.equal(steal.isError, true);

      // Spoofed user_id in MCP tool call rejected (403)
      const spoof = await callTool(MCP_URL, "view_cart", { user_id: uidA }, undefined, 10, userB.token);
      assert.equal(spoof.isError, true);

      // Mutate cart A AFTER preview -> confirmation MUST be invalidated!
      await callTool(MCP_URL, "add_to_cart", { dish_id: d0.id, quantity: 1 }, undefined, 10, userA.token);
      const afterMutation = await callTool(MCP_URL, "place_order", {
        confirmation_id: prev1.data.confirmation_id,
        delivery_address: "12 MG Road"
      }, undefined, 10, userA.token);
      assert.equal(afterMutation.isError, true);
      assert.match(afterMutation.data.message || "", /changed|preview/i);

      // Expiry test: preview #2 with TTL=2s, wait 2.4s -> MUST fail!
      const prevExpire = await callTool(MCP_URL, "preview_order", {
        delivery_address: "12 MG Road",
        delivery_lat: lat,
        delivery_lng: lng
      }, undefined, 10, userA.token);
      assert.equal(prevExpire.isError, false);
      await new Promise((r) => setTimeout(r, 2400));
      const expiredPlace = await callTool(MCP_URL, "place_order", {
        confirmation_id: prevExpire.data.confirmation_id,
        delivery_address: "12 MG Road"
      }, undefined, 10, userA.token);
      assert.equal(expiredPlace.isError, true);
      assert.match(expiredPlace.data.message || "", /expired/i);

      // Happy-path preview #3 -> place -> track -> reuse rejected -> cancel
      const prevValid = await callTool(MCP_URL, "preview_order", {
        delivery_address: "12 MG Road",
        delivery_lat: lat,
        delivery_lng: lng
      }, undefined, 10, userA.token);
      assert.equal(prevValid.isError, false);

      const placed = await callTool(MCP_URL, "place_order", {
        confirmation_id: prevValid.data.confirmation_id,
        delivery_address: "12 MG Road",
        delivery_lat: lat,
        delivery_lng: lng
      }, undefined, 10, userA.token);
      assert.equal(placed.isError, false);
      assert.ok(placed.structuredContent);
      const orderId = placed.data.order._id;

      // Cross-user track_order blocked (IDOR fixed!)
      const otherTrack = await callTool(MCP_URL, "track_order", { order_id: orderId }, undefined, 10, userB.token);
      assert.equal(otherTrack.isError, true);

      // Reuse same confirmation ID -> MUST fail!
      const reuse = await callTool(MCP_URL, "place_order", {
        confirmation_id: prevValid.data.confirmation_id,
        delivery_address: "12 MG Road"
      }, undefined, 10, userA.token);
      assert.equal(reuse.isError, true);

      const tracked = await callTool(MCP_URL, "track_order", { order_id: orderId }, undefined, 10, userA.token);
      assert.equal(tracked.isError, false);
      assert.equal(tracked.data.order.delivery_lat, lat);
      assert.equal(tracked.data.order.delivery_lng, lng);
      assert.equal(
        tracked.data.order.estimated_eta_minutes,
        tracked.data.order.prep_minutes + tracked.data.order.travel_minutes
      );

      const cancelled = await callTool(MCP_URL, "cancel_order", {
        order_id: orderId
      }, undefined, 10, userA.token);
      assert.equal(cancelled.isError, false);
      assert.equal(cancelled.data.order.status, "cancelled");

      // Clean up User B cart
      await fetch(`${API_URL}/api/cart/${encodeURIComponent(uidB)}/${encodeURIComponent(d0.id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${userB.token}` }
      });
    });

    // 6b. M1 MCP dietary & allergen enforcement
    await test("MCP dietary & allergen enforcement blocks nonveg/peanut for restricted JWT users", async () => {
      const restRes = await callTool(MCP_URL, "search_restaurants", {});
      const openRest = restRes.data.restaurants.find((r) => r.is_open);
      const dishesCol = cleanupConn.collection("dishes");
      const openRestIds = restRes.data.restaurants.filter((r) => r.is_open).map((r) => r.id);
      const nonVegDish = await dishesCol.findOne({ restaurant_id: { $in: openRestIds }, veg_type: "nonveg" });
      const peanutDish = await dishesCol.findOne({ restaurant_id: { $in: openRestIds }, allergens: "peanut" });

      const vegUser = await mintEvalUser("veg", ["peanuts"], openRest.city, 1000);
      if (nonVegDish) {
        const blockVeg = await callTool(MCP_URL, "add_to_cart", { dish_id: nonVegDish.id, quantity: 1 }, undefined, 10, vegUser.token);
        assert.equal(blockVeg.isError, true, "Veg MCP user must not add nonveg dish");
      }
      if (peanutDish) {
        const blockPeanut = await callTool(MCP_URL, "add_to_cart", { dish_id: peanutDish.id, quantity: 1 }, undefined, 10, vegUser.token);
        assert.equal(blockPeanut.isError, true, "Peanut-allergic MCP user must not add peanut dish");
      }
    });

    // 7b. M4 Step 4: High-value (> ₹2,000) extra confirmation guardrail (all 10 cases on real MongoDB)
    await test("High-value (> ₹2,000) guardrail: 1999/2000 normal, 2001/2500 require approval, bypass/mutation/expiry/reuse/cross-user rejected", async () => {
      const cartsCol = cleanupConn.collection("carts");
      const confsCol = cleanupConn.collection("confirmations");
      const ordersCol = cleanupConn.collection("orders");
      const dishesCol = cleanupConn.collection("dishes");

      const restRes = await callTool(MCP_URL, "search_restaurants", { city: "Bengaluru" });
      const openRest = restRes.data.restaurants.find((r) => r.is_open);
      const tempHvDishIds = ["D9701", "D9702", "D9703", "D9704", "D9705"];
      const createdOrderIds = [];

      await dishesCol.deleteMany({ id: { $in: tempHvDishIds } });
      await dishesCol.insertMany([
        { id: "D9701", restaurant_id: openRest.id, name: "HV 1999", veg_type: "veg", jain_friendly: true, spice_level: 1, allergens: [], price: 1999, prep_minutes: 15, rating: 4.5 },
        { id: "D9702", restaurant_id: openRest.id, name: "HV 2000", veg_type: "veg", jain_friendly: true, spice_level: 1, allergens: [], price: 2000, prep_minutes: 15, rating: 4.5 },
        { id: "D9703", restaurant_id: openRest.id, name: "HV 2001", veg_type: "veg", jain_friendly: true, spice_level: 1, allergens: [], price: 2001, prep_minutes: 15, rating: 4.5 },
        { id: "D9704", restaurant_id: openRest.id, name: "HV 2500", veg_type: "veg", jain_friendly: true, spice_level: 1, allergens: [], price: 2500, prep_minutes: 15, rating: 4.5 },
        { id: "D9705", restaurant_id: openRest.id, name: "HV 100 Extra", veg_type: "veg", jain_friendly: true, spice_level: 1, allergens: [], price: 100, prep_minutes: 15, rating: 4.5 }
      ]);

      const approveRest = async (token, confId, amount) => {
        const res = await fetch(`${API_URL}/api/orders/confirm-high-value`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            confirmation_id: confId,
            approved_amount: amount
          })
        });
        return { status: res.status, data: await res.json() };
      };

      try {
        // 1. ₹1,999 -> normal single confirmation
        const u1999 = await mintEvalUser("veg", [], openRest.city, 5000);
        const a1999 = await callTool(MCP_URL, "add_to_cart", { dish_id: "D9701", quantity: 1 }, undefined, 10, u1999.token);
        assert.equal(a1999.isError, false, `a1999 failed: ${JSON.stringify(a1999.data)}`);
        const p1999 = await callTool(MCP_URL, "preview_order", { delivery_address: "12 MG Road" }, undefined, 10, u1999.token);
        assert.equal(p1999.isError, false, `p1999 failed: ${JSON.stringify(p1999.data)}`);
        assert.equal(p1999.data.requires_extra_confirmation, false);
        const pl1999 = await callTool(MCP_URL, "place_order", {
          confirmation_id: p1999.data.confirmation_id,
          delivery_address: "12 MG Road"
        }, undefined, 10, u1999.token);
        assert.equal(pl1999.isError, false, `pl1999 failed: ${JSON.stringify(pl1999.data)}`);
        createdOrderIds.push(pl1999.data.order._id);

        // 2. ₹2,000 -> normal single confirmation (threshold is STRICTLY > 2000)
        const u2000 = await mintEvalUser("veg", [], openRest.city, 5000);
        await callTool(MCP_URL, "add_to_cart", { dish_id: "D9702", quantity: 1 }, undefined, 10, u2000.token);
        const p2000 = await callTool(MCP_URL, "preview_order", { delivery_address: "12 MG Road" }, undefined, 10, u2000.token);
        assert.equal(p2000.isError, false);
        assert.equal(p2000.data.requires_extra_confirmation, false);
        const pl2000 = await callTool(MCP_URL, "place_order", {
          confirmation_id: p2000.data.confirmation_id,
          delivery_address: "12 MG Road"
        }, undefined, 10, u2000.token);
        assert.equal(pl2000.isError, false);
        createdOrderIds.push(pl2000.data.order._id);

        // 3. ₹2,001 -> second confirmation REQUIRED
        const u2001 = await mintEvalUser("veg", [], openRest.city, 5000);
        await callTool(MCP_URL, "add_to_cart", { dish_id: "D9703", quantity: 1 }, undefined, 10, u2001.token);
        const p2001 = await callTool(MCP_URL, "preview_order", { delivery_address: "12 MG Road" }, undefined, 10, u2001.token);
        assert.equal(p2001.isError, false);
        assert.equal(p2001.data.requires_extra_confirmation, true);
        const noExtra2001 = await callTool(MCP_URL, "place_order", {
          confirmation_id: p2001.data.confirmation_id,
          delivery_address: "12 MG Road"
        }, undefined, 10, u2001.token);
        assert.equal(noExtra2001.isError, true);

        // 4 & 10. ₹2,500 without second approval rejected via MCP AND direct Commerce API bypass!
        const u2500 = await mintEvalUser("veg", [], openRest.city, 5000);
        await callTool(MCP_URL, "add_to_cart", { dish_id: "D9704", quantity: 1 }, undefined, 10, u2500.token);
        const p2500 = await callTool(MCP_URL, "preview_order", { delivery_address: "12 MG Road" }, undefined, 10, u2500.token);
        assert.equal(p2500.data.requires_extra_confirmation, true);
        assert.equal(p2500.data.extra_confirmation_threshold, 2000);
        // Extend TTL on p2500 only so multi-step Atlas assertions below don't race the 2s expiry clock (pExp tests real expiry).
        await confsCol.updateOne(
          { confirmation_id: p2500.data.confirmation_id },
          { $set: { expires_at: new Date(Date.now() + 60_000) } }
        );

        const mcpBypass = await callTool(MCP_URL, "place_order", {
          confirmation_id: p2500.data.confirmation_id,
          delivery_address: "12 MG Road"
        }, undefined, 10, u2500.token);
        assert.equal(mcpBypass.isError, true);

        const restBypass = await fetch(`${API_URL}/api/orders/place`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${u2500.token}` },
          body: JSON.stringify({
            confirmation_id: p2500.data.confirmation_id,
            delivery_address: "12 MG Road"
          })
        });
        assert.equal(restBypass.status, 400);

        // Wrong approved amount rejected
        const wrongAmt = await approveRest(u2500.token, p2500.data.confirmation_id, 2000);
        assert.equal(wrongAmt.status, 400);

        // 5 & 9. Correct second approval succeeds; User B stealing User A's approval rejected!
        const okApproval = await approveRest(u2500.token, p2500.data.confirmation_id, 2500);
        assert.equal(okApproval.status, 200);
        assert.ok(okApproval.data.extra_confirmation_token);

        const uOther = await mintEvalUser("veg", [], openRest.city, 5000);
        await callTool(MCP_URL, "add_to_cart", { dish_id: "D9704", quantity: 1 }, undefined, 10, uOther.token);
        const crossUser = await callTool(MCP_URL, "place_order", {
          confirmation_id: p2500.data.confirmation_id,
          extra_confirmation_token: okApproval.data.extra_confirmation_token,
          delivery_address: "12 MG Road"
        }, undefined, 10, uOther.token);
        assert.equal(crossUser.isError, true);

        const placed2500 = await callTool(MCP_URL, "place_order", {
          confirmation_id: p2500.data.confirmation_id,
          extra_confirmation_token: okApproval.data.extra_confirmation_token,
          delivery_address: "12 MG Road"
        }, undefined, 10, u2500.token);
        assert.equal(placed2500.isError, false, `placed2500 failed: ${JSON.stringify(placed2500.data)}`);
        assert.equal(placed2500.data.order.total_amount, 2500);
        createdOrderIds.push(placed2500.data.order._id);

        // 8. Reused approval rejected
        const reused = await callTool(MCP_URL, "place_order", {
          confirmation_id: p2500.data.confirmation_id,
          extra_confirmation_token: okApproval.data.extra_confirmation_token,
          delivery_address: "12 MG Road"
        }, undefined, 10, u2500.token);
        assert.equal(reused.isError, true);

        // 6. Cart mutation after approval rejected
        const uMut = await mintEvalUser("veg", [], openRest.city, 5000);
        await callTool(MCP_URL, "add_to_cart", { dish_id: "D9704", quantity: 1 }, undefined, 10, uMut.token);
        const pMut = await callTool(MCP_URL, "preview_order", { delivery_address: "12 MG Road" }, undefined, 10, uMut.token);
        await confsCol.updateOne(
          { confirmation_id: pMut.data.confirmation_id },
          { $set: { expires_at: new Date(Date.now() + 60_000) } }
        );
        const appMut = await approveRest(uMut.token, pMut.data.confirmation_id, 2500);
        assert.equal(appMut.status, 200);
        await callTool(MCP_URL, "add_to_cart", { dish_id: "D9705", quantity: 1 }, undefined, 10, uMut.token);
        const afterMut = await callTool(MCP_URL, "place_order", {
          confirmation_id: pMut.data.confirmation_id,
          extra_confirmation_token: appMut.data.extra_confirmation_token,
          delivery_address: "12 MG Road"
        }, undefined, 10, uMut.token);
        assert.equal(afterMut.isError, true);

        // 7. Expired second approval rejected (API runs with CONFIRMATION_TTL_SECONDS=2)
        const uExp = await mintEvalUser("veg", [], openRest.city, 5000);
        await callTool(MCP_URL, "add_to_cart", { dish_id: "D9704", quantity: 1 }, undefined, 10, uExp.token);
        const pExp = await callTool(MCP_URL, "preview_order", { delivery_address: "12 MG Road" }, undefined, 10, uExp.token);
        const appExp = await approveRest(uExp.token, pExp.data.confirmation_id, 2500);
        assert.equal(appExp.status, 200);
        await new Promise((r) => setTimeout(r, 2400));
        const afterExp = await callTool(MCP_URL, "place_order", {
          confirmation_id: pExp.data.confirmation_id,
          extra_confirmation_token: appExp.data.extra_confirmation_token,
          delivery_address: "12 MG Road"
        }, undefined, 10, uExp.token);
        assert.equal(afterExp.isError, true);
      } finally {
        await dishesCol.deleteMany({ id: { $in: tempHvDishIds } });
        await cartsCol.deleteMany({ user_id: { $in: evalUserIds } });
        await confsCol.deleteMany({ user_id: { $in: evalUserIds } });
        if (createdOrderIds.length) {
          await ordersCol.deleteMany({
            _id: { $in: createdOrderIds.map((id) => new mongooseTop.Types.ObjectId(id)) }
          });
        }
      }
    });

    // 6c. Live MongoDB clear_cart security: request, cross-user reject, cancel reject, cart-changed reject, replay reject & atomic clear
    await test("clear_cart enforces single-use, user-bound, cart-hash-checked confirmation in MongoDB", async () => {
      const restRes = await callTool(MCP_URL, "search_restaurants", {});
      const openRest = restRes.data.restaurants.find((x) => x.is_open);
      const menuRes = await callTool(MCP_URL, "get_menu", { restaurant_id: openRest.id });
      const d1 = menuRes.data.dishes.find((d) => d.veg_type === "veg" && (!d.allergens || d.allergens.length === 0)) || menuRes.data.dishes[0];
      const d2 = menuRes.data.dishes.find((d) => d.id !== d1.id && d.veg_type === "veg" && (!d.allergens || d.allergens.length === 0)) || menuRes.data.dishes[1];

      const uA = await mintEvalUser("nonveg", [], openRest.city, 5000);
      const uB = await mintEvalUser("nonveg", [], openRest.city, 5000);

      // Empty cart -> already_empty
      const emptyReq = await callTool(MCP_URL, "clear_cart", {}, undefined, 10, uA.token);
      assert.equal(emptyReq.isError, false);
      assertMatchesJsonSchema(toolSchemas.get("clear_cart"), emptyReq.structuredContent, "clear_cart_empty");
      assert.equal(emptyReq.data.already_empty, true);

      // Seed 2 items for uA and 1 item for uB
      await callTool(MCP_URL, "add_to_cart", { dish_id: d1.id, quantity: 2 }, undefined, 10, uA.token);
      await callTool(MCP_URL, "add_to_cart", { dish_id: d2.id, quantity: 1 }, undefined, 10, uA.token);
      await callTool(MCP_URL, "add_to_cart", { dish_id: d1.id, quantity: 1 }, undefined, 10, uB.token);

      // Request confirmation for uA
      const reqA = await callTool(MCP_URL, "clear_cart", {}, undefined, 10, uA.token);
      assert.equal(reqA.isError, false);
      assertMatchesJsonSchema(toolSchemas.get("clear_cart"), reqA.structuredContent, "clear_cart_request");
      assert.equal(reqA.data.already_empty, false);
      assert.equal(reqA.data.distinct_count, 2);
      assert.ok(reqA.data.confirmation_id);

      // Cross-user attempt: uB CANNOT use uA's confirmation_id!
      const cross = await callTool(MCP_URL, "clear_cart", { confirmation_id: reqA.data.confirmation_id }, undefined, 10, uB.token);
      assert.equal(cross.isError, true);
      assert.equal((await cleanupConn.collection("carts").findOne({ user_id: uB.userId })).items.length, 1);
      assert.equal((await cleanupConn.collection("carts").findOne({ user_id: uA.userId })).items.length, 2);

      // Cancel confirmation -> cannot be replayed
      const cancelRes = await fetch(`${API_URL}/api/cart/clear/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${uA.token}` },
        body: JSON.stringify({ confirmation_id: reqA.data.confirmation_id })
      });
      assert.equal(cancelRes.status, 200);
      const afterCancel = await callTool(MCP_URL, "clear_cart", { confirmation_id: reqA.data.confirmation_id }, undefined, 10, uA.token);
      assert.equal(afterCancel.isError, true);

      // Stale cart-hash attempt rejected when cart changes after request
      const reqStale = await callTool(MCP_URL, "clear_cart", {}, undefined, 10, uA.token);
      await callTool(MCP_URL, "add_to_cart", { dish_id: d1.id, quantity: 1 }, undefined, 10, uA.token);
      const staleRes = await callTool(MCP_URL, "clear_cart", { confirmation_id: reqStale.data.confirmation_id }, undefined, 10, uA.token);
      assert.equal(staleRes.isError, true);

      // Fresh request -> confirm -> cart ACTUALLY empty in MongoDB, uB untouched!
      const reqFinal = await callTool(MCP_URL, "clear_cart", {}, undefined, 10, uA.token);
      const clearFinal = await callTool(MCP_URL, "clear_cart", { confirmation_id: reqFinal.data.confirmation_id }, undefined, 10, uA.token);
      assert.equal(clearFinal.isError, false);
      assertMatchesJsonSchema(toolSchemas.get("clear_cart"), clearFinal.structuredContent, "clear_cart_done");
      assert.equal(clearFinal.data.item_count, 0);
      const dbCartA = await cleanupConn.collection("carts").findOne({ user_id: uA.userId });
      assert.equal(dbCartA.items.length, 0, "uA cart must be empty in MongoDB");
      const dbCartB = await cleanupConn.collection("carts").findOne({ user_id: uB.userId });
      assert.equal(dbCartB.items.length, 1, "uB cart must remain untouched in MongoDB");

      // Replay of used confirmation MUST fail
      await callTool(MCP_URL, "add_to_cart", { dish_id: d1.id, quantity: 1 }, undefined, 10, uA.token);
      const replay = await callTool(MCP_URL, "clear_cart", { confirmation_id: reqFinal.data.confirmation_id }, undefined, 10, uA.token);
      assert.equal(replay.isError, true);
      assert.equal((await cleanupConn.collection("carts").findOne({ user_id: uA.userId })).items.length, 1);

      await cleanupConn.collection("clear_cart_confirmations").deleteMany({ user_id: { $in: [uA.userId, uB.userId] } });
    });

    // Clean up all temp eval users created during MCP test run
    await cleanupConn.collection("users").deleteMany({
      _id: { $in: evalUserIds.map((id) => new mongooseTop.Types.ObjectId(id)) }
    });
    await cleanupConn.collection("carts").deleteMany({ user_id: { $in: evalUserIds } });
    await cleanupConn.collection("orders").deleteMany({ user_id: { $in: evalUserIds } });
    await cleanupConn.collection("confirmations").deleteMany({ user_id: { $in: evalUserIds } });
    await cleanupConn.collection("clear_cart_confirmations").deleteMany({ user_id: { $in: evalUserIds } });
    await cleanupConn.close();

    // 7. Real timeout handling across ALL 8 MCP tools
    await test("All 8 MCP tools time out cleanly with structured JSON error", async () => {
      const dummyOrderId = "65f000000000000000000001";
      const calls = [
        ["search_restaurants", { city: "Bengaluru" }],
        ["get_menu", { restaurant_id: "R001" }],
        ["add_to_cart", { user_id: "t1", dish_id: "D0001", quantity: 1 }],
        ["view_cart", { user_id: "t1" }],
        ["preview_order", { user_id: "t1", delivery_address: "12 MG Road" }],
        [
          "place_order",
          { user_id: "t1", confirmation_id: "c1", delivery_address: "12 MG Road" }
        ],
        ["track_order", { order_id: dummyOrderId }],
        ["cancel_order", { user_id: "t1", order_id: dummyOrderId }]
      ];
      for (const [toolName, args] of calls) {
        const res = await callTool(TIMEOUT_MCP_URL, toolName, args);
        assert.equal(res.isError, true, `${toolName} should fail on timeout`);
        assert.equal(res.data.success, false, `${toolName} should return success: false JSON`);
        assert.equal(res.data.error, "timeout", `${toolName} should report error: "timeout"`);
        assert.match(res.data.message || "", /timed out/i);
      }
    });

    console.log(`\nMCP TEST SUMMARY: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    killTree(apiProc);
    killTree(mcpProc);
    killTree(timeoutMcpProc);
    hangServer.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
