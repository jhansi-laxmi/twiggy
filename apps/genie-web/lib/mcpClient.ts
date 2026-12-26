// Server-only Streamable HTTP JSON-RPC client for the existing Twiggy MCP Server.
// Never imported in client components so server configuration stays off the browser.
import crypto from "node:crypto";

function getMcpEndpoint(): string {
  return process.env.MCP_SERVER_URL || "http://localhost:5001/mcp";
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
  const timeoutMs = options?.timeoutMs ?? 10000;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (options?.authToken) {
    headers.Authorization = `Bearer ${options.authToken}`;
  }
  let response: Response;
  try {
    response = await fetch(getMcpEndpoint(), {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: Date.now(),
        method: "tools/call",
        params: {
          name,
          arguments: args,
        },
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      throw new Error(
        `Twiggy MCP / Commerce API timed out after ${Math.round(timeoutMs / 1000)}s while running ${name}. Check MongoDB Atlas connectivity and ports 5000/5001.`
      );
    }
    throw new Error(
      err instanceof Error
        ? `Unable to reach Twiggy MCP server (${name}): ${err.message}`
        : `Unable to reach Twiggy MCP server (${name}).`
    );
  }

  const raw = await response.text();
  if (!response.ok) {
    throw new Error(`MCP server returned HTTP ${response.status}: ${raw.slice(0, 200)}`);
  }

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
