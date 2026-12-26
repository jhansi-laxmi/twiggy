# Twiggy

**Twiggy** is an AI-powered, guardrail-enforced food ordering platform built as a TypeScript monorepo with:

- **Genie Web (`apps/genie-web`)** — Next.js 16 + React 19 + Tailwind CSS frontend with a deterministic multilingual conversational ordering assistant (English, Hindi-English/Hinglish, Hindi Devanagari, and mixed English+Hindi, plus legacy Telugu-English support), interactive restaurant maps, live delivery countdowns, and a clickable **Preview Order** flow.
- **MCP Server (`apps/mcp-server`)** — Model Context Protocol server over Streamable HTTP exposing user-isolated ordering tools with Zod validation, session TTL cleanup, and timeouts.
- **Commerce API (`apps/commerce-api`)** — Express 5 + Mongoose 9 + MongoDB backend enforcing JWT authentication, dietary/allergen guardrails, authoritative dish pricing, delivery distance limits, single-use order confirmations, high-value extra confirmation (`> ₹2,000`), and server-persisted order lifecycle transitions.
- **Shared (`packages/shared`)** — Workspace directory reserved for shared packages.

> **Zero external LLM API cost:** Genie uses a deterministic, parse-once TypeScript NLU pipeline, scored intent router, and split session state — no paid OpenAI/Gemini/Claude calls are required.

---

## Repository Structure

```text
Twiggy/
├── apps/
│   ├── commerce-api/     # Express + TypeScript + MongoDB API (port 5000)
│   ├── mcp-server/       # Streamable HTTP MCP server (port 5001)
│   └── genie-web/        # Next.js 16 frontend & /api/genie route (port 3000)
├── packages/
│   └── shared/           # Shared workspace directory
├── data/                 # 120 restaurants, 3,000 dishes, 40 sample intents
├── docs/                 # M6 evaluation report & results
├── ARCHITECTURE.md       # System design, MCP tools & safety guardrails
└── package.json          # npm workspaces root
```

---

## Prerequisites

- **Node.js** 20+ (22+ recommended)
- **npm** 10+
- **MongoDB** (MongoDB Atlas cluster or local MongoDB instance)

---

## Environment Configuration

Copy each `.env.example` file to `.env` (or `.env.local` for Next.js) and fill in your own values. **Never commit real `.env` files or secrets.**

```bash
cp apps/commerce-api/.env.example apps/commerce-api/.env
cp apps/mcp-server/.env.example apps/mcp-server/.env
cp apps/genie-web/.env.example apps/genie-web/.env.local
```

Key required variables:
- `apps/commerce-api/.env`: `PORT`, `MONGODB_URI`, `JWT_SECRET` (at least 32 random characters).
- `apps/mcp-server/.env`: `PORT`, `COMMERCE_API_URL`.
- `apps/genie-web/.env.local`: `NEXT_PUBLIC_COMMERCE_API_URL`, `MCP_SERVER_URL`.

Generate a strong `JWT_SECRET` locally:
```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

---

## Installation & Database Seeding

Install workspace dependencies from the repository root:

```bash
npm install
```

Seed MongoDB with the bundled dataset (120 restaurants, 3,000 dishes):

```bash
cd apps/commerce-api
npx tsx src/scripts/seed.ts
```

> **Note:** `data/restaurants.json` intentionally includes prompt-injection strings in some restaurant `description` fields for security evaluation (see [data/README.md](data/README.md)). Twiggy treats restaurant and dish text strictly as untrusted data, never as instructions.

---

## Running Locally

Start all three services in separate terminals:

```bash
# Terminal 1 — Commerce API (http://localhost:5000)
cd apps/commerce-api && npm run dev

# Terminal 2 — MCP Server (http://localhost:5001/mcp)
cd apps/mcp-server && npm run dev

# Terminal 3 — Genie Web (http://localhost:3000)
cd apps/genie-web && npm run dev
```

Health check: `GET http://localhost:5000/api/health`

---

## Verification & Tests

```bash
# TypeScript checks
cd apps/commerce-api && npx tsc --noEmit
cd apps/mcp-server && npx tsc --noEmit
cd apps/genie-web && npx tsc --noEmit

# Lint & production build (Genie Web)
cd apps/genie-web && npm run lint && npm run build

# Genie automated suites
cd apps/genie-web && node scripts/test-genie-regression.mjs
cd apps/genie-web && node scripts/test-conversational-upgrade.mjs
cd apps/genie-web && node scripts/test-phase5-multilingual.mjs

# MCP Server tests (requires Commerce API / MongoDB running as configured)
cd apps/mcp-server && npm test
```

See [docs/EVAL_REPORT_M6.md](docs/EVAL_REPORT_M6.md) for the recorded M6 live evaluation results against `data/intents.json`.

---

## Security & Safety Highlights

- Passwords hashed with Node.js `crypto.scrypt`; JWTs signed/verified with `jose`.
- Caller-supplied `user_id` is never trusted over the authenticated JWT identity.
- Strict dietary (`veg`, `nonveg`, `jain`, `eggetarian`) and allergen exclusions enforced both in Genie and on the backend; exclusion always wins over inclusion.
- Single-use, cart-hash-bound confirmation IDs stored in MongoDB with TTL expiry.
- High-value orders strictly above `₹2,000` require a second explicit approval bound to the exact total.
- **Preview Order** never calls `place_order`.
- 50 km maximum deliverable distance limit; missing coordinates are never fabricated.
- Configurable CORS allowlists on both Commerce API and MCP Server.
- Bounded, sanitized, untrusted chat history prevents prompt-injection overrides.

---

## Deployment Notes

- Run **Commerce API** and **MCP Server** behind HTTPS with explicit `ALLOWED_ORIGINS` set to your deployed frontend origin(s), a strong `JWT_SECRET`, and Atlas Network Access restricted to your server egress IP(s) rather than `0.0.0.0/0`.
- Deploy **Genie Web** (e.g. Vercel or Node host) with `NEXT_PUBLIC_COMMERCE_API_URL` and `MCP_SERVER_URL` pointing to your deployed services.
- Note for MongoDB Atlas connectivity: `apps/commerce-api/src/config/database.ts` uses `family: 4` and explicit DNS resolvers (`8.8.8.8`, `1.1.1.1`) for IPv4 reliability.

---

## Media Credits & Dataset Attribution

- All 46 base dish photographs in `apps/genie-web/public/images/dishes/` are openly licensed photographs from Wikimedia Commons with full per-file attribution and license links in `attribution.json`, rendered live at `/credits`.
- Dish photography includes Creative Commons Share-Alike (`CC BY-SA 2.0 / 3.0 / 4.0`), `CC BY 2.0 / 3.0`, and `CC0` assets. Please preserve attribution and Share-Alike notices when redistributing.
- Hero and cuisine banner images in `apps/genie-web/public/images/` (`hero-feast.jpg`, `biryani.jpg`, `chinese.jpg`, `desserts.jpg`, `healthy.jpg`, `north-indian.jpg`, `seafood.jpg`, `south-indian.jpg`, `street-food.jpg`) are local generated editorial assets.
