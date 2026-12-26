import type { TemporaryAllergenOverrideState, UserProfile } from "./types";

const OVERRIDE_ALLERGEN_PATTERNS: Array<{ key: string; rx: RegExp }> = [
  // Keep peanut and tree_nut strictly separate!
  { key: "tree_nut", rx: /\btree[\s-]?nuts?\b/i },
  { key: "peanut", rx: /\b(?:peanuts?|groundnuts?|palli|pallilu)\b/i },
  { key: "dairy", rx: /\b(?:dairy|milk|lactose)\b/i },
  { key: "gluten", rx: /\b(?:gluten|wheat)\b/i },
  { key: "soy", rx: /\b(?:soy|soya)\b/i },
  { key: "shellfish", rx: /\b(?:shellfish|prawns?|shrimps?|crabs?)\b/i },
  { key: "egg", rx: /\beggs?\b/i },
];

export type AllergenOverrideCommand =
  | { matched: false }
  | { matched: true; action: "cancel" }
  | { matched: true; action: "request"; allergens: string[] };

export function extractOverrideAllergens(rawText: string): string[] {
  const keys = new Set<string>();
  for (const entry of OVERRIDE_ALLERGEN_PATTERNS) {
    if (entry.rx.test(rawText)) {
      keys.add(entry.key);
    }
  }
  // Standalone "nut"/"nuts" (without "tree") conservatively expands to both.
  if (/(?<!tree[\s-])\bnuts?\b/i.test(rawText) && !keys.has("tree_nut")) {
    keys.add("peanut");
    keys.add("tree_nut");
  }
  return [...keys];
}

/**
 * Recognizes conversational temporary preference override commands (English + Telugu-English)
 * and explicit cancellation/restoration commands.
 * NEVER matches negative restriction clauses ("no peanuts", "allergic to peanuts", "lactose intolerant").
 */
export function parseTemporaryAllergenOverride(
  rawText: string
): AllergenOverrideCommand {
  const lower = rawText
    .toLowerCase()
    .replace(/[.,!?'"`]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!lower) return { matched: false };

  // Cancel / restore commands
  if (
    /\b(?:cancel|end|stop|remove|clear|undo|revoke)\s+(?:the\s+|my\s+)?(?:temporary\s+)?(?:allergen\s+|preference\s+)?override\b/.test(
      lower
    ) ||
    /\brestore\s+(?:my\s+|all\s+)?(?:allergen\s+|dietary\s+|saved\s+)?restrictions?\b/.test(
      lower
    )
  ) {
    return { matched: true, action: "cancel" };
  }

  // Never hijack negative restriction declarations!
  if (
    /\b(?:no|without|avoid|avoiding|exclude|excluding|allergic|allergy|allergies|intolerant|intolerance|free\s+of|can'?t\s+(?:eat|have)|cannot\s+(?:eat|have)|vaddu|voddu|oddu|lekunda)\b/.test(
      lower
    )
  ) {
    return { matched: false };
  }

  const allergens = extractOverrideAllergens(lower);
  if (allergens.length === 0) return { matched: false };

  const isOverridePhrase =
    // Telugu-English: "peanut vunna parledu le", "palli unna parledhu", "peanut vunna ok"
    /\b(?:vunna|unna|unnna)\s+(?:parledu|parledhu|parvale|parvaledu|parvaledhu|ok|okay|fine)\b/.test(
      lower
    ) ||
    // English: "peanuts are okay for this order", "peanut is fine", "peanuts are acceptable"
    /\b(?:is|are)\s+(?:ok|okay|fine|alright|acceptable|allowed)\b/.test(lower) ||
    // "I don't mind peanuts", "dont mind peanut"
    /\b(?:don\s*'?t|do\s+not)\s+mind\b/.test(lower) ||
    // "include peanut dishes", "allow peanuts for this order", "override peanut"
    /\b(?:include|allow|enable|override)\s+(?:the\s+|any\s+)?(?:dishes?\s+with\s+)?/.test(
      lower
    ) ||
    // "okay with peanuts", "fine with peanuts", "accept peanuts for this order"
    /\b(?:ok|okay|fine|alright|acceptable)\s+with\b/.test(lower) ||
    // "for this order ... peanut ... ok/fine"
    /\bfor\s+(?:this|one|my)\s+order\b/.test(lower);

  if (!isOverridePhrase) return { matched: false };
  return { matched: true, action: "request", allergens };
}

export function isOverrideActive(
  override: TemporaryAllergenOverrideState | null | undefined,
  nowMs: number = Date.now()
): override is TemporaryAllergenOverrideState {
  if (!override || !Array.isArray(override.allowedAllergens) || !override.allowedAllergens.length) {
    return false;
  }
  const expMs = Date.parse(override.expiresAt);
  return Number.isFinite(expMs) && expMs > nowMs;
}

/**
 * Returns the effective allergen exclusions for a profile given an optional
 * temporary override.
 * SAFETY INVARIANT:
 * - Medical allergies (`"allergy"`) are NEVER exempted.
 * - Unclassified/unknown restrictions are NEVER exempted.
 * - Only allergens explicitly classified `"preference"` AND present in an
 *   active, unexpired override are temporarily exempted.
 */
export function getEffectiveProfileAllergens(
  profile: Pick<UserProfile, "allergens" | "allergen_classifications">,
  override?: TemporaryAllergenOverrideState | null,
  nowMs: number = Date.now()
): string[] {
  const saved = [
    ...new Set(
      (profile.allergens || []).map((a) => String(a).trim().toLowerCase()).filter(Boolean)
    ),
  ];
  if (!saved.length || !isOverrideActive(override, nowMs)) return saved;

  const classifications = profile.allergen_classifications || {};
  const allowedSet = new Set(
    override.allowedAllergens.map((a) => String(a).trim().toLowerCase()).filter(Boolean)
  );

  return saved.filter((key) => {
    if (classifications[key] !== "preference") return true;
    return !allowedSet.has(key);
  });
}
