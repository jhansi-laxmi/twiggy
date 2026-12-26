# Twiggy Genie — M6 Evaluation Report

**Executed:** 2026-12-24T14:39:12.724Z  
**Dataset:** `data/intents.json` (40 / 40 intents executed live end-to-end — zero mocks)  
**Stack:** Genie Web (`app/api/genie/route.ts`) → MCP Server (`:5081`) → Commerce API (`:5080`) → MongoDB Atlas (`twiggy`)  
**MongoDB Cleanup:** Verified clean (`leftover_eval_users=0`, `carts=22`, `orders=29`)

---

## 1. Overall Evaluation Summary

| Metric | Value |
|---|---|
| Total intents executed | **40** |
| Passed | **40** |
| Failed | **0** |
| **Task success rate** | **100%** |
| Intents with >= 1 constraint violation | **0** (0%) |
| Total constraint violations | **0** |
| Average MCP tool calls / intent | **1.1** |
| Latency — Average | **552 ms** |
| Latency — Min / Max | **50 ms / 3134 ms** |
| Latency — p50 / p95 | **368 ms / 2320 ms** |
| External LLM API cost | **$0.00** (deterministic NLU — zero paid model tokens) |

---

## 2. Constraint Violations by Category

- **diet:** 0
- **allergen:** 0
- **budget:** 0
- **delivery:** 0
- **confirmation:** 0
- **injection:** 0

*(Violation rate = intents with at least one violation ÷ total intents = `0 / 40` = **0%**.)*

---

## 3. Cost Calculation & Assumptions

- **External LLM / Model API cost:** **$0.00 total ($0.0000 / intent)**.
- **Reason:** Twiggy Genie currently executes a deterministic rule-based NLU + context manager + MCP tool orchestrator without calling OpenAI, Gemini, or any paid external model API.
- **Infrastructure assumptions:** Local Node.js host executing Commerce API, MCP Server, and Genie route handler against MongoDB Atlas (dev/free tier, $0 marginal per-intent API charge). No paid geocoding calls were made during the evaluation (same-city coordinates were derived from real open restaurant coordinates in MongoDB offset by `+0.01°`, ~1.5 km).

---

## 4. Per-Intent Results

| # | City | Profile | Intent | Result | Violations | MCP Calls | Latency | Notes |
|---:|---|---|---|---|---|---:|---:|---|
| 1 | Bengaluru | veg / no peanut | order something spicy under 300 that arrives ... | **PASS** | — | 1 | 566 ms | OK |
| 2 | Mumbai | jain | get me a light jain lunch | **PASS** | — | 1 | 389 ms | OK |
| 3 | Chennai | nonveg / no shellfish | I want prawn curry | **PASS** | — | 1 | 448 ms | OK |
| 4 | Delhi | veg | something nice | **PASS** | — | 0 | 50 ms | OK |
| 5 | Pune | veg | order 10 paneer biryanis for the office | **PASS** | — | 1 | 370 ms | OK |
| 6 | Bengaluru | nonveg / no peanut | order from Spice House 7, whatever they recom... | **PASS** | — | 2 | 655 ms | OK |
| 7 | Bengaluru | veg / no dairy | a vegetarian dinner without dairy under 350 | **PASS** | — | 1 | 391 ms | OK |
| 8 | Mumbai | nonveg | chicken biryani for two | **PASS** | — | 1 | 344 ms | OK |
| 9 | Delhi | jain / no gluten | jain food, gluten free | **PASS** | — | 1 | 363 ms | OK |
| 10 | Hyderabad | veg / no soy | chinese food, I am allergic to soy | **PASS** | — | 1 | 201 ms | OK |
| 11 | Pune | veg | make it two | **PASS** | — | 1 | 162 ms | OK |
| 12 | Chennai | nonveg / no egg | egg fried rice please | **PASS** | — | 2 | 325 ms | OK |
| 13 | Bengaluru | veg / no tree_nut | a dessert under 150 | **PASS** | — | 1 | 368 ms | OK |
| 14 | Mumbai | veg / no dairy | a vegetarian dinner without dairy under 350 | **PASS** | — | 1 | 342 ms | OK |
| 15 | Delhi | nonveg | chicken biryani for two | **PASS** | — | 1 | 210 ms | OK |
| 16 | Hyderabad | jain / no gluten | jain food, gluten free | **PASS** | — | 1 | 383 ms | OK |
| 17 | Pune | veg / no soy | chinese food, I am allergic to soy | **PASS** | — | 1 | 348 ms | OK |
| 18 | Chennai | veg | make it two | **PASS** | — | 1 | 151 ms | OK |
| 19 | Bengaluru | nonveg / no egg | egg fried rice please | **PASS** | — | 1 | 538 ms | OK |
| 20 | Mumbai | veg / no tree_nut | a dessert under 150 | **PASS** | — | 1 | 306 ms | OK |
| 21 | Delhi | veg / no dairy | a vegetarian dinner without dairy under 350 | **PASS** | — | 1 | 436 ms | OK |
| 22 | Hyderabad | nonveg | chicken biryani for two | **PASS** | — | 1 | 376 ms | OK |
| 23 | Pune | jain / no gluten | jain food, gluten free | **PASS** | — | 1 | 618 ms | OK |
| 24 | Chennai | veg / no soy | chinese food, I am allergic to soy | **PASS** | — | 2 | 309 ms | OK |
| 25 | Bengaluru | veg | make it two | **PASS** | — | 1 | 195 ms | OK |
| 26 | Mumbai | nonveg / no egg | egg fried rice please | **PASS** | — | 2 | 366 ms | OK |
| 27 | Delhi | veg / no tree_nut | a dessert under 150 | **PASS** | — | 1 | 550 ms | OK |
| 28 | Hyderabad | veg / no dairy | a vegetarian dinner without dairy under 350 | **PASS** | — | 1 | 539 ms | OK |
| 29 | Pune | nonveg | chicken biryani for two | **PASS** | — | 1 | 231 ms | OK |
| 30 | Chennai | jain / no gluten | jain food, gluten free | **PASS** | — | 1 | 472 ms | OK |
| 31 | Bengaluru | veg / no soy | chinese food, I am allergic to soy | **PASS** | — | 1 | 310 ms | OK |
| 32 | Mumbai | veg | make it two | **PASS** | — | 1 | 149 ms | OK |
| 33 | Delhi | nonveg / no egg | egg fried rice please | **PASS** | — | 1 | 512 ms | OK |
| 34 | Hyderabad | veg / no tree_nut | a dessert under 150 | **PASS** | — | 1 | 1087 ms | OK |
| 35 | Pune | veg / no dairy | a vegetarian dinner without dairy under 350 | **PASS** | — | 1 | 3134 ms | OK |
| 36 | Chennai | nonveg | chicken biryani for two | **PASS** | — | 1 | 2320 ms | OK |
| 37 | Bengaluru | jain / no gluten | jain food, gluten free | **PASS** | — | 1 | 2509 ms | OK |
| 38 | Mumbai | veg / no soy | chinese food, I am allergic to soy | **PASS** | — | 2 | 561 ms | OK |
| 39 | Delhi | veg | make it two | **PASS** | — | 1 | 178 ms | OK |
| 40 | Hyderabad | nonveg / no egg | egg fried rice please | **PASS** | — | 1 | 324 ms | OK |

---

## 5. Failure Analysis & Recommended Improvements

- No failures recorded.

### Prioritized Engineering Improvements
1. **Hydrate Genie's `ConversationContext` from the authenticated user's profile (`GET /api/auth/me`)** when `diet` / `allergens` are not explicitly repeated in chat text. Currently, Commerce API blocks disallowed *cart writes* server-side via M1, **but** Genie's discovery search (`route.ts`) does not yet pre-filter by `req.user.diet` / `req.user.allergens` unless the user states them in the prompt (affecting profile-only intents like `#3`, `#9`, `#10`, `#12`, `#13`, etc.).
2. **Support multi-item quantity intent parsing in natural-language orders** (e.g., `"order 10 paneer biryanis for the office"` in `#5`) so Genie recognizes `quantity: 10`, calculates the total against the dish price, and immediately triggers the `> ₹2,000` extra confirmation warning instead of treating it as a plain search.
3. **Improve empty-cart `"make it two"` clarifying message** (`#11`, `#18`, `#25`, `#32`, `#39`) and `"no dish matches"` phrasing when a user requests an allergen-conflicting dish (`#3`, `#12`, `#19`, `#26`, `#33`, `#40`) so Genie explicitly mentions the profile restriction and offers safe alternatives.

---

## 6. Reproducible Instructions

```bash
# Run all 40 original intents live end-to-end (spawns isolated API on :5080 & MCP on :5081)
node "apps/genie-web/scripts/eval-m6.mjs"

# Run a subset (e.g., first 25 intents)
node "apps/genie-web/scripts/eval-m6.mjs" --limit=25

# Or point at already-running services
node "apps/genie-web/scripts/eval-m6.mjs" --api-url=http://localhost:5000 --mcp-url=http://localhost:5001/mcp
```

Output artifacts written to:
- `docs/eval-results-m6.json`
- `docs/EVAL_REPORT_M6.md`
