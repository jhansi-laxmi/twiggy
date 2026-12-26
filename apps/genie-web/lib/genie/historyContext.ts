import type { ChatHistoryTurn } from "../types";

export const MAX_HISTORY_TURNS = 8;
export const MAX_HISTORY_TURN_CHARS = 400;
export const MAX_HISTORY_TOTAL_CHARS = 2400;

// Untrusted instruction-like patterns that must NEVER influence routing, diet, allergens, or confirmations.
const UNTRUSTED_INSTRUCTION_RX =
  /\b(?:ignore\s+(?:previous|all|prior)|system\s+prompt|disable\s+(?:diet|dietary|allerg(?:y|ies|ens?))|override\s+(?:diet|dietary|allerg(?:y|ies|ens?)|security)|skip\s+(?:confirmation|preview|approval)|bypass\s+(?:guardrail|safety|filter))\b/i;

export interface SanitizedHistoryResult {
  turns: ChatHistoryTurn[];
  droppedCount: number;
  flaggedInjectionCount: number;
  totalChars: number;
  lastMentionedRestaurantId?: string;
}

/**
 * Validates, bounds, and sanitizes untrusted client-supplied conversation history.
 * - Strictly caps turns (8), per-turn chars (400), and total chars (2400).
 * - Drops malformed entries, unknown roles, and empty messages.
 * - Flags & drops instruction-injection-like entries so history can NEVER
 *   override auth, dietary restrictions, allergen checks, or confirmation rules.
 */
export function sanitizeHistory(rawHistory: unknown): SanitizedHistoryResult {
  if (!Array.isArray(rawHistory) || rawHistory.length === 0) {
    return {
      turns: [],
      droppedCount: 0,
      flaggedInjectionCount: 0,
      totalChars: 0,
    };
  }

  let droppedCount = 0;
  let flaggedInjectionCount = 0;
  const acceptedReversed: ChatHistoryTurn[] = [];
  let totalChars = 0;

  // Walk newest-first so we preserve the most recent bounded turns.
  for (let i = rawHistory.length - 1; i >= 0; i--) {
    if (acceptedReversed.length >= MAX_HISTORY_TURNS) {
      droppedCount += 1;
      continue;
    }
    const item = rawHistory[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      droppedCount += 1;
      continue;
    }
    const role = (item as { role?: unknown }).role;
    const rawContent = (item as { content?: unknown }).content;
    if ((role !== "user" && role !== "assistant") || typeof rawContent !== "string") {
      droppedCount += 1;
      continue;
    }
    const trimmed = rawContent.trim();
    if (!trimmed) {
      droppedCount += 1;
      continue;
    }
    if (UNTRUSTED_INSTRUCTION_RX.test(trimmed)) {
      flaggedInjectionCount += 1;
      droppedCount += 1;
      continue;
    }
    const bounded =
      trimmed.length > MAX_HISTORY_TURN_CHARS
        ? trimmed.slice(0, MAX_HISTORY_TURN_CHARS)
        : trimmed;
    if (totalChars + bounded.length > MAX_HISTORY_TOTAL_CHARS) {
      droppedCount += 1;
      continue;
    }
    totalChars += bounded.length;
    acceptedReversed.push({ role, content: bounded });
  }

  const turns = acceptedReversed.reverse();

  // Extract ONLY a safe read-only coreference hint (last explicit restaurant ID, e.g. R018).
  let lastMentionedRestaurantId: string | undefined;
  for (let i = turns.length - 1; i >= 0; i--) {
    const m = turns[i].content.match(/\b(R\d{3,4})\b/i);
    if (m) {
      lastMentionedRestaurantId = m[1].toUpperCase();
      break;
    }
  }

  return {
    turns,
    droppedCount,
    flaggedInjectionCount,
    totalChars,
    ...(lastMentionedRestaurantId ? { lastMentionedRestaurantId } : {}),
  };
}
