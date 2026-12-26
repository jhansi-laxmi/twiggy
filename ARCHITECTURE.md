# Twiggy Architecture

## High-Level System Overview

```mermaid
flowchart LR
  User["Browser User"] --> Web["Genie Web\n(Next.js 16 · :3000)"]
  Web -->|"REST + Bearer JWT"| Api["Commerce API\n(Express 5 · :5000)"]
  Web -->|"SSE POST /api/genie"| GenieRoute["Genie Route Handler\n(app/api/genie/route.ts)"]
  GenieRoute -->|"Streamable HTTP + Bearer JWT"| Mcp["MCP Server\n(:5001/mcp)"]
  GenieRoute -->|"Fast read / profile / orders"| Api
  Mcp -->|"Authenticated REST"| Api
  Api -->|"Mongoose 9 (IPv4)"| Db[("MongoDB Atlas\ndb: twiggy")]
```

Each service has a single clear responsibility:

1. **Genie Web (`apps/genie-web`)** — UI pages (`/`, `/restaurants`, `/restaurants/[id]`, `/genie`, `/orders`, `/orders/[orderId]`, `/credits`), cart drawer, live delivery countdowns, interactive map (`RestaurantMap`), and the server-side `/api/genie` SSE orchestrator.
2. **MCP Server (`apps/mcp-server`)** — Exposes Streamable HTTP MCP sessions (separate `Server` instance per transport session, idle TTL cleanup, graceful shutdown, origin allowlist, 8-second Commerce API timeouts, typed Zod input/output schemas).
3. **Commerce API (`apps/commerce-api`)** — Authoritative source of truth for users, profiles, carts, confirmations, restaurants, dishes, orders, and persisted lifecycle transitions.

---

## Registered MCP Tools

`apps/mcp-server/src/server.ts` registers 9 tools (the original 8 core tools plus `clear_cart`):

- `search_restaurants` — City, cuisine, open status, rating operator filters (`min_rating`, `min_rating_gt`, `max_rating`, `max_rating_lt`, `exact_rating`, `sort`).
- `get_menu` — Restaurant menu lookup with optional dietary/allergen/price/rating filters.
- `add_to_cart` — Authenticated cart addition with server-side dietary/allergen validation.
- `view_cart` — Returns the authenticated user's cart.
- `preview_order` — Server-side authoritative pricing, delivery distance/ETA check, and single-use MongoDB confirmation record creation (never places an order).
- `place_order` — Enforces valid confirmation ID, matching deterministic cart hash, expiry, single-use replay prevention, and second approval for totals strictly `> ₹2,000`.
- `track_order` — Returns order status, timeline timestamps, and persisted ETA.
- `cancel_order` — Cancels eligible orders (cancelled orders never advance).
- `clear_cart` — Two-step confirmed full-cart clearing bound to the authenticated user.

---

## Genie Conversational Pipeline (Phases 1–5)

```mermaid
flowchart TD
  Input["User Message + body.history"] --> Hist["historyContext.ts\nsanitizeHistory()"]
  Hist --> Parse["frameParser.ts\nanalyzeTurn() (parse-once)"]
  Parse --> State["sessionState.ts\nSplit Session Frames"]
  State --> Router["intentRouter.ts\nrouteTurn() (scored + tiered)"]
  Router --> Clarify["clarificationHandler.ts\n(0 MCP calls)"]
  Router --> Loc["locationHandler.ts\n(WGS84 PATCH)"]
  Router --> OrdHist["orderHistoryHandler.ts\n(IST boundaries)"]
  Router --> RestDisc["restaurantDiscoveryHandler.ts\n(server-side rating filters)"]
  Router --> Transact["route.ts orchestrator\n(cart / preview / order / food discovery)"]
```

### Key Modules (`apps/genie-web/lib/`)
- **`nlu.ts`** — Deterministic language normalization (English, Hinglish, Hindi Devanagari, mixed English+Hindi, plus existing Telugu-English support), out-of-scope guard, and entity/intent extraction.
- **`spellCorrect.ts`** — Dataset-backed typo correction with `PROTECTED_WORDS` preventing control terms (e.g., `khali`, `friend`) from being rewritten to dish words.
- **`queryMatcher.ts`** — Exact dish matching, deduplication by dish ID, veg/non-veg/Jain/vegan honesty checks, peanut vs. `tree_nut` separation, ingredient exclusions, recipient detection, and ETA/distance filtering (`delivery_available !== false`).
- **`genie/historyContext.ts`** — Bounds untrusted `body.history` (max `8` turns, `400` chars/turn, `2400` chars total), drops malformed entries and prompt-injection patterns, and exposes only a read-only `lastMentionedRestaurantId` hint.
- **`genie/sessionState.ts`** — Partitions session state into isolated `searchFrame`, `recipientFrame`, `pendingTx`, and `lastResults` frames for clean city/recipient switches and targeted pending-transaction invalidation.
- **`genie/frameParser.ts`** — Single parse-once `analyzeTurn()` frame reused across routing and handlers, plus multilingual follow-up detection (`ordinal_select`, `that_restaurant`, `cheaper`, `reject_last`, `city_switch`, `make_quantity`).
- **`genie/intentRouter.ts`** — Deterministic scored intent router with priority tiers (`100` safety/confirmations → `10` fallback), minimum confidence threshold (`0.55`), and same-tier tie-breaking margin (`0.08`) to `clarify_ambiguous`.
- **`genie/handlers/`** — Cohesive extracted handlers (`locationHandler.ts`, `orderHistoryHandler.ts`, `restaurantDiscoveryHandler.ts`, `clarificationHandler.ts`).
- **`genieSession.ts`** — Versioned (`v1`) `localStorage` persistence with configurable TTL (`NEXT_PUBLIC_GENIE_SESSION_TTL_MS`, default 30 min) so expired/incompatible confirmations can never replay.

---

## Data Model & Indexes (`apps/commerce-api/src/models/`)

- **User** — `name`, `email`, `password_hash` (`scrypt`), `address`, `city`, `delivery_lat`/`delivery_lng`, `diet`, `allergens`, `allergen_classifications`, `budget`, `favorite_food`, `is_eval`.
- **Restaurant** — `id` (`R001`–`R120`), `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band`.
- **Dish** — `id` (`D0001`–`D3000`), `restaurant_id`, `name`, `veg_type`, `jain_friendly`, `spice_level`, `allergens`, `price`, `prep_minutes`, `rating`. Compound indexes cover `(restaurant_id, veg_type, price)`, `(restaurant_id, rating)`, `allergens`, and `spice_level`.
- **Cart** — Scoped to authenticated user ID.
- **Confirmation** — MongoDB-persisted, TTL-indexed, deterministic cart-hash-bound single-use confirmations (including high-value second-confirmation state).
- **Order** — Persisted items, authoritative total, delivery coords/distance/ETA, `estimated_delivery_at`, `scheduled_transitions`, `status_history`. Compound indexes cover `(user_id, createdAt)` and `(status, user_id)`.

---

## Safety & Reliability Guardrails

- **Identity & Auth:** `jose` JWT verification; server derives user identity exclusively from the verified token.
- **Dietary & Allergen Safety:** Backend re-checks authoritative `Dish` documents on cart writes, preview, and order placement; exclusion always wins over inclusion; missing allergen metadata is never assumed safe; `veg` is never assumed vegan.
- **Recipient Isolation:** Self vs. friend context is isolated in `recipientFrame`; switching back to self clears friend preferences and restores the authenticated user's profile.
- **Delivery & ETA Honesty:** Haversine distance with documented travel-speed assumption and 50 km max delivery range; missing/invalid coordinates never fabricate locations or ETAs; unmatched restaurants are never returned as successful dish/ETA matches.
- **Confirmation Integrity:** Previewing never calls `place_order`; expired, stale, or mismatched confirmations are rejected; orders `> ₹2,000` require explicit second approval bound to the exact total.
- **Degraded Mode:** Commerce API stays up and returns HTTP `503` on DB-backed routes if MongoDB is temporarily unreachable, while keeping `GET /api/health` accurate.
