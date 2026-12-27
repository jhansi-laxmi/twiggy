// Server-only Streamable HTTP JSON-RPC client for the existing Twiggy MCP Server.
// Never imported in client components so server configuration stays off the browser.
import crypto from "node:crypto";

const DEFAULT_MCP_TIMEOUT_MS = 12_000;
const MIN_MCP_TIMEOUT_MS = 3_000;
const MAX_MCP_TIMEOUT_MS = 45_000;
const MAX_READ_RETRIES = 1;
const READ_RETRY_BACKOFF_MS = 600;

// Strict allowlist of safe, idempotent read-only catalog tools eligible for bounded retry.
// Mutating or transactional tools (`add_to_cart`, `place_order`, `cancel_order`, `clear_cart`,
// `preview_order`) are NEVER retried automatically.
const RETRYABLE_READ_TOOLS = new Set(["search_restaurants", "get_menu"]);

function getMcpEndpoint(): string {
  return process.env.MCP_SERVER_URL || "http://localhost:5001/mcp";
}

/**
 * Resolves the server-only Genie Web → MCP timeout (ms).
 * Default is 12,000 ms (strictly above MCP's default 8,000 ms COMMERCE_TIMEOUT_MS)
 * and clamped to [3,000, 45,000] ms so misconfiguration never disables timeouts.
 */
export function resolveMcpTimeoutMs(
  rawEnv: string | undefined = process.env.MCP_TIMEOUT_MS
): number {
  if (!rawEnv || !rawEnv.trim()) return DEFAULT_MCP_TIMEOUT_MS;
  const parsed = Number(rawEnv);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_MCP_TIMEOUT_MS;
  return Math.min(MAX_MCP_TIMEOUT_MS, Math.max(MIN_MCP_TIMEOUT_MS, Math.floor(parsed)));
}

export function isRetryableMcpTool(name: string): boolean {
  return RETRYABLE_READ_TOOLS.has(name);
}

function isTransientHttpStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface McpJsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
  };
  error?: {
    code?: number;
    message?: string;
  };
}

export interface McpToolResult<T = Record<string, unknown>> {
  data: T;
  isError: boolean;
  rawText: string;
  fromCache?: boolean;
}

// Strict allowlist of public, non-user-scoped read-only catalog tools.
// User-scoped or transactional tools (`add_to_cart`, `view_cart`, `preview_order`,
// `place_order`, `track_order`, `cancel_order`, `clear_cart`) are NEVER cached.
const READ_CACHEABLE_TOOLS: Record<string, number> = {
  search_restaurants: 30_000,
  get_menu: 20_000,
};
const USER_SCOPED_ARG_KEYS = new Set([
  "user_id",
  "confirmation_id",
  "extra_confirmation_token",
  "order_id",
  "delivery_address",
  "token",
  "authToken",
]);
const MAX_CACHE_ENTRIES = 150;

const readCache = new Map<string, { expiresAt: number; value: McpToolResult<unknown> }>();
const inflightRequests = new Map<string, Promise<McpToolResult<unknown>>>();

export function isCacheableMcpTool(
  name: string,
  args: Record<string, unknown> = {}
): boolean {
  if (!READ_CACHEABLE_TOOLS[name]) return false;
  for (const key of Object.keys(args)) {
    if (USER_SCOPED_ARG_KEYS.has(key) && args[key] !== undefined) {
      return false;
    }
  }
  return true;
}

function getAuthScopeKey(authToken?: string): string {
  if (!authToken) return "public";
  // Store only a short non-reversible SHA-256 prefix — never keep raw JWTs in cache keys.
  return `tok_${crypto.createHash("sha256").update(authToken).digest("hex").slice(0, 12)}`;
}

function stableCacheKey(
  name: string,
  args: Record<string, unknown>,
  authToken?: string
): string {
  const sortedKeys = Object.keys(args).sort();
  const normalized: Record<string, unknown> = {};
  for (const k of sortedKeys) {
    if (args[k] !== undefined) normalized[k] = args[k];
  }
  return `${getAuthScopeKey(authToken)}:${name}:${JSON.stringify(normalized)}`;
}

export function clearMcpReadCache(): void {
  readCache.clear();
  inflightRequests.clear();
}

function parseSseOrJson(raw: string, contentType: string): McpJsonRpcResponse {
  if (contentType.includes("text/event-stream")) {
    const lines = raw.split(/\r?\n/);
    const dataLines = lines
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    const lastPayload = dataLines[dataLines.length - 1];
    if (!lastPayload) {
      throw new Error("Empty SSE response received from MCP server.");
    }
    return JSON.parse(lastPayload) as McpJsonRpcResponse;
  }
  return JSON.parse(raw) as McpJsonRpcResponse;
}

export async function callMcpTool<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown>,
  options?: { timeoutMs?: number; authToken?: string }
): Promise<McpToolResult<T>> {
  const timeoutMs = options?.timeoutMs ?? resolveMcpTimeoutMs();
  const maxAttempts = isRetryableMcpTool(name) ? 1 + MAX_READ_RETRIES : 1;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (options?.authToken) {
    headers.Authorization = `Bearer ${options.authToken}`;
  }
  const requestBody = JSON.stringify({
    jsonrpc: "2.0",
    id: Date.now(),
    method: "tools/call",
    params: {
      name,
      arguments: args,
    },
  });

  let response: Response | null = null;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const canRetry = attempt < maxAttempts;
    try {
      response = await fetch(getMcpEndpoint(), {
        method: "POST",
        headers,
        body: requestBody,
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === "TimeoutError";
      lastError = isTimeout
        ? new Error(
            `Twiggy backend services timed out after ${Math.round(timeoutMs / 1000)}s while running ${name}. They may be waking up from sleep or temporarily unavailable — please try again in a few seconds.`
          )
        : new Error(
            err instanceof Error
              ? `Unable to reach Twiggy MCP service (${name}): ${err.message}. It may be waking up or temporarily unavailable — please try again in a moment.`
              : `Unable to reach Twiggy MCP service (${name}). It may be waking up or temporarily unavailable — please try again in a moment.`
          );
      if (canRetry) {
        await sleep(READ_RETRY_BACKOFF_MS * attempt);
        continue;
      }
      throw lastError;
    }

    if (!response.ok) {
      const rawErr = await response.text().catch(() => "");
      if (isTransientHttpStatus(response.status) && canRetry) {
        await sleep(READ_RETRY_BACKOFF_MS * attempt);
        continue;
      }
      if (isTransientHttpStatus(response.status)) {
        throw new Error(
          `Twiggy MCP service is temporarily unavailable (HTTP ${response.status}) — it may be waking up from sleep. Please try again in a few seconds.`
        );
      }
      throw new Error(`MCP server returned HTTP ${response.status}: ${rawErr.slice(0, 200)}`);
    }
    break;
  }

  if (!response) {
    throw lastError || new Error(`Unable to reach Twiggy MCP service (${name}).`);
  }

  const raw = await response.text();

  const contentType = response.headers.get("content-type") || "";
  const rpc = parseSseOrJson(raw, contentType);

  if (rpc.error) {
    throw new Error(rpc.error.message || `MCP error (${rpc.error.code})`);
  }

  const rawText = rpc.result?.content?.[0]?.text || "{}";
  let parsed: T;
  try {
    parsed = JSON.parse(rawText) as T;
  } catch {
    parsed = { message: rawText } as T;
  }

  return {
    data: parsed,
    isError: Boolean(rpc.result?.isError),
    rawText,
  };
}

/**
 * Calls read-only discovery tools (`search_restaurants`, `get_menu`) with a short
 * TTL cache and in-flight promise coalescing so repeated/parallel lookups never
 * hammer the MCP server or MongoDB Atlas.
 *
 * Transactional tools (`add_to_cart`, `view_cart`, `preview_order`, `place_order`,
 * `track_order`, `cancel_order`) are never cached.
 */
export async function callMcpToolCached<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown>,
  options?: { timeoutMs?: number; bypassCache?: boolean; authToken?: string }
): Promise<McpToolResult<T>> {
  const ttlMs = READ_CACHEABLE_TOOLS[name];
  if (!ttlMs || options?.bypassCache || !isCacheableMcpTool(name, args)) {
    return callMcpTool<T>(name, args, {
      timeoutMs: options?.timeoutMs,
      authToken: options?.authToken,
    });
  }

  const key = stableCacheKey(name, args, options?.authToken);
  const cached = readCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return { ...(cached.value as McpToolResult<T>), fromCache: true };
  }

  // Subset reuse: ONLY when unfiltered catalog is warm within the SAME auth scope
  // AND no server-side rating, open-status, or sort filters were requested.
  const hasAdvancedRestaurantFilters =
    args.min_rating !== undefined ||
    args.min_rating_gt !== undefined ||
    args.max_rating !== undefined ||
    args.max_rating_lt !== undefined ||
    args.exact_rating !== undefined ||
    args.is_open !== undefined ||
    args.sort !== undefined;

  if (
    name === "search_restaurants" &&
    (args.city || args.cuisine) &&
    !hasAdvancedRestaurantFilters
  ) {
    const fullKey = stableCacheKey("search_restaurants", {}, options?.authToken);
    const fullCached = readCache.get(fullKey);
    if (fullCached && fullCached.expiresAt > Date.now()) {
      const fullData = fullCached.value.data as {
        success?: boolean;
        restaurants?: Array<{ city?: string; cuisine?: string }>;
      };
      if (Array.isArray(fullData.restaurants)) {
        const cityFilter = args.city ? String(args.city).toLowerCase() : null;
        const cuisineFilter = args.cuisine ? String(args.cuisine).toLowerCase() : null;
        const filtered = fullData.restaurants.filter(
          (r) =>
            (!cityFilter || String(r.city || "").toLowerCase() === cityFilter) &&
            (!cuisineFilter || String(r.cuisine || "").toLowerCase() === cuisineFilter)
        );
        const derived = {
          success: true,
          count: filtered.length,
          restaurants: filtered,
        } as unknown as T;
        return {
          data: derived,
          isError: false,
          rawText: JSON.stringify(derived),
          fromCache: true,
        };
      }
    }
  }

  const inflight = inflightRequests.get(key);
  if (inflight) {
    const shared = (await inflight) as McpToolResult<T>;
    return { ...shared, fromCache: true };
  }

  const promise = callMcpTool<T>(name, args, {
    timeoutMs: options?.timeoutMs,
    authToken: options?.authToken,
  })
    .then((result) => {
      const payloadFailed =
        Boolean(result.data) &&
        typeof result.data === "object" &&
        "success" in (result.data as Record<string, unknown>) &&
        (result.data as Record<string, unknown>).success === false;
      if (!result.isError && !payloadFailed) {
        if (readCache.size >= MAX_CACHE_ENTRIES) {
          const oldestKey = readCache.keys().next().value;
          if (oldestKey) readCache.delete(oldestKey);
        }
        readCache.set(key, {
          expiresAt: Date.now() + ttlMs,
          value: result as McpToolResult<unknown>,
        });
      }
      return result as McpToolResult<unknown>;
    })
    .finally(() => {
      inflightRequests.delete(key);
    });

  inflightRequests.set(key, promise);
  return (await promise) as McpToolResult<T>;
}

/**
 * Runs async work with a bounded concurrency cap so broad city scans
 * never flood the MCP server or MongoDB Atlas simultaneously.
 */
export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const cap = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: cap }, () => runWorker()));
  return results;
}
