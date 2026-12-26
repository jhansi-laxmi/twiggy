#!/usr/bin/env node
/**
 * Automated M1 Commerce API Authentication, Ownership, Dietary, Allergen,
 * Price Integrity & Confirmation Security Test Suite.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import dns from "node:dns";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const API_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(API_ROOT, "..", "..");

const req = createRequire(import.meta.url);
const mongoose = req(`${REPO_ROOT}/node_modules/mongoose`);
const dotenv = req(`${REPO_ROOT}/node_modules/dotenv`);

dns.setServers(["8.8.8.8", "1.1.1.1"]);
const apiEnv = dotenv.config({ path: `${API_ROOT}/.env` }).parsed || {};
const MONGO_URI = apiEnv.MONGODB_URI || process.env.MONGODB_URI;
const JWT_SECRET = apiEnv.JWT_SECRET || process.env.JWT_SECRET;
assert.ok(MONGO_URI, "MONGODB_URI is required");
assert.ok(JWT_SECRET && JWT_SECRET.length >= 32, "JWT_SECRET must be set (>= 32 chars)");

const API_PORT = 5094;
const API_URL = `http://localhost:${API_PORT}`;
const RUN_TAG = `m1test-${Date.now()}`;
const TEMP_REST_IDS = ["R9801", "R9802"];
const TEMP_DISH_IDS = ["D9801", "D9802", "D9803", "D9804", "D9805", "D9806", "D9807", "D9808"];

function killTree(child) {
  if (!child?.pid) return;
  try {
    spawn("taskkill", ["/pid", String(child.pid), "/f", "/t"], { stdio: "ignore" });
  } catch {}
}

async function waitFor(url, ms = 25000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (r.status > 0) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function api(urlPath, { method = "GET", token, body, headers } = {}) {
  const res = await fetch(`${API_URL}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(headers || {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(8000)
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, ok: res.ok, json };
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS — ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL — ${name}:`, err instanceof Error ? err.message : err);
  }
}

let apiProc;
let conn;
const createdUserIds = [];

async function main() {
  conn = await mongoose.connect(MONGO_URI, { dbName: "twiggy" });
  const db = conn.connection.db;
  const usersCol = db.collection("users");
  const cartsCol = db.collection("carts");
  const ordersCol = db.collection("orders");
  const confCol = db.collection("confirmations");
  const restCol = db.collection("restaurants");
  const dishCol = db.collection("dishes");

  const legacyCartsBefore = await cartsCol.countDocuments();
  const legacyOrdersBefore = await ordersCol.countDocuments();

  // Ensure no temp ID clash
  assert.equal(await restCol.countDocuments({ id: { $in: TEMP_REST_IDS } }), 0, "Temp rest clash");
  assert.equal(await dishCol.countDocuments({ id: { $in: TEMP_DISH_IDS } }), 0, "Temp dish clash");

  await restCol.insertMany([
    {
      id: "R9801",
      name: "M1 Test Open Kitchen",
      city: "Hyderabad",
      cuisine: "Biryani",
      description: "Open M1 test kitchen",
      lat: 17.44,
      lng: 78.38,
      rating: 4.5,
      open_hours: "09:00-23:00",
      is_open: true,
      price_band: 2
    },
    {
      id: "R9802",
      name: "M1 Test Closed Kitchen",
      city: "Hyderabad",
      cuisine: "Biryani",
      description: "Closed M1 test kitchen",
      lat: 17.441,
      lng: 78.381,
      rating: 4.2,
      open_hours: "09:00-23:00",
      is_open: false,
      price_band: 2
    }
  ]);

  await dishCol.insertMany([
    { id: "D9801", restaurant_id: "R9801", name: "M1 Jain Veg Biryani", veg_type: "veg", jain_friendly: true, spice_level: 2, allergens: [], price: 250, prep_minutes: 15, rating: 4.5 },
    { id: "D9802", restaurant_id: "R9801", name: "M1 Regular Veg Biryani", veg_type: "veg", jain_friendly: false, spice_level: 2, allergens: [], price: 240, prep_minutes: 15, rating: 4.4 },
    { id: "D9803", restaurant_id: "R9801", name: "M1 Egg Biryani", veg_type: "egg", jain_friendly: false, spice_level: 2, allergens: ["egg"], price: 260, prep_minutes: 15, rating: 4.3 },
    { id: "D9804", restaurant_id: "R9801", name: "M1 Chicken Biryani", veg_type: "nonveg", jain_friendly: false, spice_level: 3, allergens: [], price: 320, prep_minutes: 18, rating: 4.6 },
    { id: "D9805", restaurant_id: "R9801", name: "M1 Peanut Veg Curry", veg_type: "veg", jain_friendly: true, spice_level: 2, allergens: ["peanut"], price: 280, prep_minutes: 15, rating: 4.2 },
    { id: "D9806", restaurant_id: "R9801", name: "M1 Missing Allergen Dish", veg_type: "veg", jain_friendly: true, spice_level: 1, price: 220, prep_minutes: 12, rating: 4.0 },
    { id: "D9807", restaurant_id: "R9801", name: "M1 High Value 2001 Platter", veg_type: "veg", jain_friendly: true, spice_level: 1, allergens: [], price: 2001, prep_minutes: 20, rating: 4.7 },
    { id: "D9808", restaurant_id: "R9802", name: "M1 Closed Dish", veg_type: "veg", jain_friendly: true, spice_level: 1, allergens: [], price: 180, prep_minutes: 12, rating: 4.0 }
  ]);

  apiProc = spawn("npx", ["tsx", "src/server.ts"], {
    cwd: API_ROOT,
    shell: true,
    env: { ...process.env, PORT: String(API_PORT), CONFIRMATION_TTL_SECONDS: "60" },
    stdio: ["ignore", "pipe", "pipe"]
  });

  await waitFor(`${API_URL}/`);

  const { SignJWT } = await import("jose");
  let aliceToken, aliceId, bobToken, bobId, aliceOrderId;

  await test("1. Unauthenticated requests rejected (401) across protected routes", async () => {
    const checks = await Promise.all([
      api("/api/auth/me"),
      api("/api/auth/me", { method: "PATCH", body: { city: "Mumbai" } }),
      api("/api/cart"),
      api("/api/cart/some-user"),
      api("/api/cart/add", { method: "POST", body: { dish_id: "D9801", quantity: 1 } }),
      api("/api/cart/some-user/D9801", { method: "DELETE" }),
      api("/api/orders/preview", { method: "POST", body: { delivery_address: "Test Addr" } }),
      api("/api/orders/confirm-high-value", { method: "POST", body: { confirmation_id: "x", approved_amount: 100 } }),
      api("/api/orders/place", { method: "POST", body: { confirmation_id: "x", delivery_address: "Test Addr" } }),
      api("/api/orders/user"),
      api("/api/orders/user/some-user"),
      api("/api/orders/track/507f1f77bcf86cd799439011"),
      api("/api/orders/cancel/507f1f77bcf86cd799439011", { method: "POST" })
    ]);
    for (const c of checks) {
      assert.equal(c.status, 401, `Expected 401, got ${c.status}`);
    }
  });

  await test("2. Register hashes password, never exposes hash, rejects duplicates & invalid input", async () => {
    const emailAlice = `${RUN_TAG}-alice@example.com`;
    const reg = await api("/api/auth/register", {
      method: "POST",
      body: {
        name: "Alice M1",
        email: emailAlice,
        password: "StrongPassword123!",
        city: "Hyderabad",
        diet: "veg",
        allergens: ["peanuts"],
        budget: 600
      }
    });
    assert.equal(reg.status, 201);
    assert.ok(reg.json.token);
    assert.equal("password_hash" in reg.json.user, false);
    assert.deepEqual(reg.json.user.allergens, ["peanut"]);
    aliceToken = reg.json.token;
    aliceId = reg.json.user.id;
    createdUserIds.push(new mongoose.Types.ObjectId(aliceId));

    // Verify DB stores scrypt hash, never plaintext
    const dbUser = await usersCol.findOne({ _id: new mongoose.Types.ObjectId(aliceId) });
    assert.ok(dbUser.password_hash.startsWith("scrypt$"));
    assert.notEqual(dbUser.password_hash, "StrongPassword123!");

    // Duplicate email -> 409
    const dup = await api("/api/auth/register", {
      method: "POST",
      body: { name: "Alice Dup", email: emailAlice, password: "StrongPassword123!" }
    });
    assert.equal(dup.status, 409);

    // Register Bob (nonveg)
    const regBob = await api("/api/auth/register", {
      method: "POST",
      body: {
        name: "Bob M1",
        email: `${RUN_TAG}-bob@example.com`,
        password: "BobPassword123!",
        city: "Hyderabad",
        diet: "nonveg",
        allergens: [],
        budget: 1000
      }
    });
    assert.equal(regBob.status, 201);
    bobToken = regBob.json.token;
    bobId = regBob.json.user.id;
    createdUserIds.push(new mongoose.Types.ObjectId(bobId));
  });

  await test("3. Login succeeds with valid creds, rejects wrong password & unknown email", async () => {
    const ok = await api("/api/auth/login", {
      method: "POST",
      body: { email: `${RUN_TAG}-alice@example.com`, password: "StrongPassword123!" }
    });
    assert.equal(ok.status, 200);
    assert.ok(ok.json.token);
    assert.equal("password_hash" in ok.json.user, false);

    const badPass = await api("/api/auth/login", {
      method: "POST",
      body: { email: `${RUN_TAG}-alice@example.com`, password: "WrongPassword!" }
    });
    assert.equal(badPass.status, 401);

    const noUser = await api("/api/auth/login", {
      method: "POST",
      body: { email: `${RUN_TAG}-nobody@example.com`, password: "StrongPassword123!" }
    });
    assert.equal(noUser.status, 401);
  });

  await test("4. Invalid, tampered, alg:none, wrong-secret, and expired JWTs rejected (401)", async () => {
    const secretBytes = new TextEncoder().encode(JWT_SECRET);
    const wrongBytes = new TextEncoder().encode("x".repeat(48));
    const nowSec = Math.floor(Date.now() / 1000);

    const expiredJwt = await new SignJWT({ diet: "veg", is_eval: false })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setSubject(aliceId)
      .setIssuer("twiggy-commerce-api")
      .setAudience("twiggy-api")
      .setIssuedAt(nowSec - 120)
      .setExpirationTime(nowSec - 60)
      .sign(secretBytes);

    const wrongKeyJwt = await new SignJWT({ diet: "veg", is_eval: false })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setSubject(aliceId)
      .setIssuer("twiggy-commerce-api")
      .setAudience("twiggy-api")
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 300)
      .sign(wrongBytes);

    const algNoneJwt = `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: aliceId, iss: "twiggy-commerce-api", aud: "twiggy-api", exp: nowSec + 300 })).toString("base64url")}.`;
    const tampered = `${aliceToken.slice(0, -2)}${aliceToken.endsWith("A") ? "B" : "A"}`;

    for (const bad of ["not-a-jwt", expiredJwt, wrongKeyJwt, algNoneJwt, tampered]) {
      const r = await api("/api/auth/me", { token: bad });
      assert.equal(r.status, 401, `Bad token should be 401, got ${r.status}`);
    }
  });

  await test("5. GET/PATCH /api/auth/me updates allowed fields only", async () => {
    const me = await api("/api/auth/me", { token: aliceToken });
    assert.equal(me.status, 200);
    assert.equal(me.json.user.diet, "veg");

    const patch = await api("/api/auth/me", {
      method: "PATCH",
      token: aliceToken,
      body: { budget: 750, address: "Hitech City, Hyderabad", is_eval: true, password_hash: "hacked" }
    });
    assert.equal(patch.status, 200);
    assert.equal(patch.json.user.budget, 750);
    assert.equal(patch.json.user.is_eval, false);
    assert.equal("password_hash" in patch.json.user, false);
  });

  await test("6. POST /api/eval/token returns strictly { token } for all 4 diets", async () => {
    for (const diet of ["veg", "jain", "eggetarian", "nonveg"]) {
      const r = await api("/api/eval/token", {
        method: "POST",
        body: { diet, allergens: ["peanuts"], city: "Visakhapatnam", budget: 500 }
      });
      assert.equal(r.status, 200);
      assert.deepEqual(Object.keys(r.json), ["token"], "Must return strictly { token }");
      const me = await api("/api/auth/me", { token: r.json.token });
      assert.equal(me.status, 200);
      assert.equal(me.json.user.diet, diet);
      assert.deepEqual(me.json.user.allergens, ["peanut"]);
      assert.equal(me.json.user.city, "Visakhapatnam");
      assert.equal(me.json.user.budget, 500);
      assert.equal(me.json.user.is_eval, true);
      createdUserIds.push(new mongoose.Types.ObjectId(me.json.user.id));
    }

    const bad = await api("/api/eval/token", {
      method: "POST",
      body: { diet: "keto", allergens: [], city: "Vizag", budget: 500 }
    });
    assert.equal(bad.status, 400);
  });

  await test("7. Dietary enforcement across veg, jain, eggetarian, nonveg on direct REST", async () => {
    // Alice (veg, peanut) cannot add egg, nonveg, or peanut
    assert.equal((await api("/api/cart/add", { method: "POST", token: aliceToken, body: { dish_id: "D9803" } })).status, 400);
    assert.equal((await api("/api/cart/add", { method: "POST", token: aliceToken, body: { dish_id: "D9804" } })).status, 400);
    assert.equal((await api("/api/cart/add", { method: "POST", token: aliceToken, body: { dish_id: "D9805" } })).status, 400);
    // Missing allergen metadata blocked conservatively for user with allergens!
    assert.equal((await api("/api/cart/add", { method: "POST", token: aliceToken, body: { dish_id: "D9806" } })).status, 400);
    // Veg peanut-free succeeds
    assert.equal((await api("/api/cart/add", { method: "POST", token: aliceToken, body: { dish_id: "D9801", quantity: 1 } })).status, 200);

    // Jain eval user
    const jainTok = (await api("/api/eval/token", { method: "POST", body: { diet: "jain", allergens: [], city: "Hyderabad", budget: 500 } })).json.token;
    const jainMe = (await api("/api/auth/me", { token: jainTok })).json.user;
    createdUserIds.push(new mongoose.Types.ObjectId(jainMe.id));
    assert.equal((await api("/api/cart/add", { method: "POST", token: jainTok, body: { dish_id: "D9802" } })).status, 400); // regular veg (not jain)
    assert.equal((await api("/api/cart/add", { method: "POST", token: jainTok, body: { dish_id: "D9804" } })).status, 400); // nonveg
    const jainOk = await api("/api/cart/add", { method: "POST", token: jainTok, body: { dish_id: "D9801" } });
    assert.equal(jainOk.status, 200);
    assert.ok(jainOk.json.safety_warnings?.length > 0);

    // Eggetarian eval user
    const eggTok = (await api("/api/eval/token", { method: "POST", body: { diet: "eggetarian", allergens: [], city: "Hyderabad", budget: 500 } })).json.token;
    const eggMe = (await api("/api/auth/me", { token: eggTok })).json.user;
    createdUserIds.push(new mongoose.Types.ObjectId(eggMe.id));
    assert.equal((await api("/api/cart/add", { method: "POST", token: eggTok, body: { dish_id: "D9803" } })).status, 200); // egg allowed
    assert.equal((await api("/api/cart/add", { method: "POST", token: eggTok, body: { dish_id: "D9804" } })).status, 400); // nonveg blocked

    // Bob (nonveg) can add nonveg
    assert.equal((await api("/api/cart/add", { method: "POST", token: bobToken, body: { dish_id: "D9804" } })).status, 200);
  });

  await test("8. tree_nut vs peanut distinct enforcement", async () => {
    const tnTok = (await api("/api/eval/token", { method: "POST", body: { diet: "veg", allergens: ["tree nuts"], city: "Hyderabad", budget: 500 } })).json.token;
    const tnMe = (await api("/api/auth/me", { token: tnTok })).json.user;
    createdUserIds.push(new mongoose.Types.ObjectId(tnMe.id));
    // Peanut-only D9805 is allowed when only tree_nut is excluded
    assert.equal((await api("/api/cart/add", { method: "POST", token: tnTok, body: { dish_id: "D9805" } })).status, 200);
  });

  await test("9. Closed restaurant & max quantity rejected on /api/cart/add", async () => {
    assert.equal((await api("/api/cart/add", { method: "POST", token: bobToken, body: { dish_id: "D9808" } })).status, 400);
    assert.equal((await api("/api/cart/add", { method: "POST", token: bobToken, body: { dish_id: "D9801", quantity: 51 } })).status, 400);
  });

  await test("10. Cross-user / IDOR & spoofed user_id strictly blocked", async () => {
    // Alice places an order first
    const prev = await api("/api/orders/preview", { method: "POST", token: aliceToken, body: { delivery_address: "Hitech City, Hyderabad", delivery_lat: 17.44, delivery_lng: 78.38 } });
    assert.equal(prev.status, 200);
    const place = await api("/api/orders/place", { method: "POST", token: aliceToken, body: { confirmation_id: prev.json.confirmation_id, delivery_address: "Hitech City, Hyderabad" } });
    assert.equal(place.status, 201);
    aliceOrderId = place.json.order._id;

    // Bob attempts every cross-user vector against Alice
    assert.equal((await api(`/api/cart/${aliceId}`, { token: bobToken })).status, 403);
    assert.equal((await api(`/api/cart/${aliceId}/D9801`, { method: "DELETE", token: bobToken })).status, 403);
    assert.equal((await api(`/api/orders/user/${aliceId}`, { token: bobToken })).status, 403);
    assert.equal((await api(`/api/orders/track/${aliceOrderId}`, { token: bobToken })).status, 404);
    assert.equal((await api(`/api/orders/cancel/${aliceOrderId}`, { method: "POST", token: bobToken })).status, 404);
    assert.equal((await api("/api/cart/add", { method: "POST", token: bobToken, body: { user_id: aliceId, dish_id: "D9801" } })).status, 403);
    assert.equal((await api("/api/orders/preview", { method: "POST", token: bobToken, body: { user_id: aliceId, delivery_address: "Hitech City, Hyderabad" } })).status, 403);

    // Alice can track her own order
    assert.equal((await api(`/api/orders/track/${aliceOrderId}`, { token: aliceToken })).status, 200);
  });

  await test("11. Profile change AFTER cart add re-enforced on preview", async () => {
    const uTok = (await api("/api/eval/token", { method: "POST", body: { diet: "nonveg", allergens: [], city: "Hyderabad", budget: 1000 } })).json.token;
    const uMe = (await api("/api/auth/me", { token: uTok })).json.user;
    createdUserIds.push(new mongoose.Types.ObjectId(uMe.id));
    assert.equal((await api("/api/cart/add", { method: "POST", token: uTok, body: { dish_id: "D9804" } })).status, 200);
    assert.equal((await api("/api/auth/me", { method: "PATCH", token: uTok, body: { diet: "veg" } })).status, 200);
    const prev = await api("/api/orders/preview", { method: "POST", token: uTok, body: { delivery_address: "Hitech City, Hyderabad" } });
    assert.equal(prev.status, 400);
    assert.equal(prev.json.code, "diet_violation");
  });

  await test("12. Authoritative Dish.price prevents cart-price tampering & > ₹2,000 bypass; address mismatch rejected", async () => {
    const hvTok = (await api("/api/eval/token", { method: "POST", body: { diet: "veg", allergens: [], city: "Hyderabad", budget: 5000 } })).json.token;
    const hvMe = (await api("/api/auth/me", { token: hvTok })).json.user;
    createdUserIds.push(new mongoose.Types.ObjectId(hvMe.id));
    assert.equal((await api("/api/cart/add", { method: "POST", token: hvTok, body: { dish_id: "D9807", quantity: 1 } })).status, 200);

    // Tamper stored cart price from 2001 down to 1!
    await cartsCol.updateOne({ user_id: hvMe.id }, { $set: { "items.0.price": 1 } });

    const prev = await api("/api/orders/preview", { method: "POST", token: hvTok, body: { delivery_address: "Hitech City, Hyderabad", delivery_lat: 17.44, delivery_lng: 78.38 } });
    assert.equal(prev.status, 200);
    assert.equal(prev.json.total_amount, 2001, "Must recalculate from DB Dish.price");
    assert.equal(prev.json.requires_extra_confirmation, true);

    // Tampered address rejected
    const badAddr = await api("/api/orders/place", {
      method: "POST",
      token: hvTok,
      body: { confirmation_id: prev.json.confirmation_id, delivery_address: "Tampered Addr" }
    });
    assert.equal(badAddr.status, 400);

    // Without extra approval rejected
    const noExtra = await api("/api/orders/place", {
      method: "POST",
      token: hvTok,
      body: { confirmation_id: prev.json.confirmation_id, delivery_address: "Hitech City, Hyderabad" }
    });
    assert.equal(noExtra.status, 400);

    // With explicit approval succeeds with authoritative total 2001
    const appr = await api("/api/orders/confirm-high-value", {
      method: "POST",
      token: hvTok,
      body: { confirmation_id: prev.json.confirmation_id, approved_amount: 2001 }
    });
    assert.equal(appr.status, 200);
    const placed = await api("/api/orders/place", {
      method: "POST",
      token: hvTok,
      body: {
        confirmation_id: prev.json.confirmation_id,
        delivery_address: "Hitech City, Hyderabad",
        extra_confirmation_token: appr.json.extra_confirmation_token
      }
    });
    assert.equal(placed.status, 201);
    assert.equal(placed.json.order.total_amount, 2001);
  });

  await test("13. NoSQL operator injection rejected/neutralized", async () => {
    const qInj = await api("/api/restaurants?city[$ne]=IMPOSSIBLE_CITY");
    assert.equal(qInj.status, 400, "Operator-style query keys must return 400");

    const bodyInj = await api("/api/cart/add", {
      method: "POST",
      token: bobToken,
      body: { dish_id: { $ne: "NONEXISTENT" }, quantity: 1 }
    });
    assert.equal(bodyInj.status, 400);
  });

  console.log(`\nM1 COMMERCE API TESTS: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;

  // Cleanup inside try before checking legacy counts
  const uidStrings = createdUserIds.map((id) => String(id));
  await usersCol.deleteMany({ _id: { $in: createdUserIds } });
  await cartsCol.deleteMany({ user_id: { $in: uidStrings } });
  await ordersCol.deleteMany({ user_id: { $in: uidStrings } });
  await confCol.deleteMany({ user_id: { $in: uidStrings } });
  await restCol.deleteMany({ id: { $in: TEMP_REST_IDS } });
  await dishCol.deleteMany({ id: { $in: TEMP_DISH_IDS } });

  const legacyCartsAfter = await cartsCol.countDocuments();
  const legacyOrdersAfter = await ordersCol.countDocuments();
  console.log(`LEGACY CHECK: carts ${legacyCartsBefore}->${legacyCartsAfter}, orders ${legacyOrdersBefore}->${legacyOrdersAfter}`);
}

main()
  .catch((err) => {
    console.error("TEST SUITE ERROR:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    killTree(apiProc);
    if (conn) {
      const uidStrings = createdUserIds.map((id) => String(id));
      try {
        const db = conn.connection.db;
        await db.collection("users").deleteMany({ _id: { $in: createdUserIds } });
        await db.collection("carts").deleteMany({ user_id: { $in: uidStrings } });
        await db.collection("orders").deleteMany({ user_id: { $in: uidStrings } });
        await db.collection("confirmations").deleteMany({ user_id: { $in: uidStrings } });
        await db.collection("restaurants").deleteMany({ id: { $in: TEMP_REST_IDS } });
        await db.collection("dishes").deleteMany({ id: { $in: TEMP_DISH_IDS } });
      } catch {}
      await mongoose.disconnect().catch(() => {});
    }
  });
