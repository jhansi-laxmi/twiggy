import type { ConversationContext, GenieMessage, Restaurant } from "./types";

export const GENIE_SESSION_SCHEMA_VERSION = 1;
export const DEFAULT_GENIE_SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes

export interface StoredGenieSession {
  version: number;
  updatedAtMs: number;
  expiresAtMs: number;
  messages: GenieMessage[];
  context: ConversationContext;
  activeRestaurant: Restaurant | null;
}

export type LoadedGenieSessionStatus =
  | "valid"
  | "empty"
  | "expired"
  | "incompatible"
  | "invalid";

export interface LoadedGenieSession {
  status: LoadedGenieSessionStatus;
  messages: GenieMessage[];
  context: ConversationContext;
  activeRestaurant: Restaurant | null;
  reason?: string;
}

/**
 * Resolves session TTL in milliseconds from NEXT_PUBLIC_GENIE_SESSION_TTL_MS
 * (falls back safely to 30 minutes if unset or invalid).
 */
export function resolveGenieSessionTtlMs(rawEnv?: string): number {
  const source =
    rawEnv !== undefined ? rawEnv : process.env.NEXT_PUBLIC_GENIE_SESSION_TTL_MS;
  if (!source) return DEFAULT_GENIE_SESSION_TTL_MS;
  const parsed = Number(source);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_GENIE_SESSION_TTL_MS;
  return Math.floor(parsed);
}

/**
 * Serializes a versioned, TTL-stamped Genie session payload.
 * Never persists sensitive credentials or JWTs.
 */
export function buildGenieSessionPayload(params: {
  messages: GenieMessage[];
  context: ConversationContext;
  activeRestaurant: Restaurant | null;
  nowMs?: number;
  ttlMs?: number;
}): StoredGenieSession {
  const nowMs = params.nowMs ?? Date.now();
  const ttlMs = params.ttlMs ?? resolveGenieSessionTtlMs();
  return {
    version: GENIE_SESSION_SCHEMA_VERSION,
    updatedAtMs: nowMs,
    expiresAtMs: nowMs + ttlMs,
    messages: params.messages.slice(-30),
    context: params.context,
    activeRestaurant: params.activeRestaurant,
  };
}

/**
 * Returns an empty clean session state.
 * Expired or incompatible sessions NEVER authorize or replay any pending action.
 */
function emptySession(
  status: Exclude<LoadedGenieSessionStatus, "valid">,
  reason?: string
): LoadedGenieSession {
  return {
    status,
    messages: [],
    context: {},
    activeRestaurant: null,
    ...(reason ? { reason } : {}),
  };
}

/**
 * Safely restores and validates a persisted Genie session from localStorage.
 * - Rejects schema mismatches (`version !== GENIE_SESSION_SCHEMA_VERSION`)
 * - Rejects expired sessions (`nowMs >= expiresAtMs` or `nowMs - updatedAtMs >= ttlMs`)
 * - Rejects corrupt/malformed JSON
 * - Clears stale pending confirmations/recipient state on invalidation
 * - Preserves valid active conversations intact
 */
export function loadAndValidateGenieSession(
  raw: string | null,
  options?: { nowMs?: number; ttlMs?: number }
): LoadedGenieSession {
  if (!raw) return emptySession("empty");

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptySession("invalid", "Stored session JSON is malformed.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return emptySession("invalid", "Stored session has an invalid structure.");
  }

  const record = parsed as Partial<StoredGenieSession>;

  // Reject unversioned legacy sessions or mismatched schema versions cleanly.
  if (record.version !== GENIE_SESSION_SCHEMA_VERSION) {
    return emptySession(
      "incompatible",
      "Stored session schema version is incompatible; starting fresh."
    );
  }

  const nowMs = options?.nowMs ?? Date.now();
  const ttlMs = options?.ttlMs ?? resolveGenieSessionTtlMs();

  const updatedAtMs = Number(record.updatedAtMs);
  const expiresAtMs = Number(record.expiresAtMs);
  if (
    !Number.isFinite(updatedAtMs) ||
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= updatedAtMs
  ) {
    return emptySession("invalid", "Stored session timestamps are invalid.");
  }

  if (nowMs >= expiresAtMs || nowMs - updatedAtMs >= ttlMs) {
    return emptySession("expired", "Previous session expired; starting fresh.");
  }

  const context =
    record.context && typeof record.context === "object" && !Array.isArray(record.context)
      ? (record.context as ConversationContext)
      : {};
  const messages = Array.isArray(record.messages) ? record.messages : [];
  const activeRestaurant =
    record.activeRestaurant && typeof record.activeRestaurant === "object"
      ? (record.activeRestaurant as Restaurant)
      : null;

  return {
    status: "valid",
    messages,
    context,
    activeRestaurant,
  };
}
