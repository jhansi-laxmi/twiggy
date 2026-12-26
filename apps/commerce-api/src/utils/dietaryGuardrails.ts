import { SUPPORTED_DIETS, type DietPreference } from "../models/User";

const ALLERGEN_ALIAS_MAP: Array<{ pattern: RegExp; keys: string[] }> = [
  { pattern: /^tree[\s_-]?nuts?$/, keys: ["tree_nut"] },
  { pattern: /^(peanuts?|groundnuts?)$/, keys: ["peanut"] },
  { pattern: /^nuts?$/, keys: ["peanut", "tree_nut"] },
  { pattern: /^(dairy|milk|lactose)$/, keys: ["dairy"] },
  { pattern: /^(gluten|wheat)$/, keys: ["gluten"] },
  { pattern: /^(soy|soya)$/, keys: ["soy"] },
  { pattern: /^(shellfish|prawns?|shrimps?|crabs?)$/, keys: ["shellfish"] },
  { pattern: /^eggs?$/, keys: ["egg"] }
];

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isValidDiet(value: unknown): value is DietPreference {
  return (
    typeof value === "string" &&
    (SUPPORTED_DIETS as readonly string[]).includes(value.trim().toLowerCase())
  );
}

export function normalizeDiet(value: unknown): DietPreference | null {
  if (typeof value !== "string") return null;
  const norm = value.trim().toLowerCase();
  if ((SUPPORTED_DIETS as readonly string[]).includes(norm)) {
    return norm as DietPreference;
  }
  return null;
}

/**
 * Normalizes allergen strings into canonical dataset keys while keeping
 * `peanut` and `tree_nut` distinct (standalone `nut`/`nuts` maps conservatively
 * to both `peanut` and `tree_nut`).
 */
export function normalizeSingleAllergen(raw: string): string[] {
  const clean = raw.trim().toLowerCase();
  if (!clean) return [];
  for (const entry of ALLERGEN_ALIAS_MAP) {
    if (entry.pattern.test(clean)) return entry.keys;
  }
  return [clean.replace(/[\s-]+/g, "_")];
}

export function normalizeAllergensInput(
  input: unknown
): { ok: true; allergens: string[] } | { ok: false; message: string } {
  if (input === undefined || input === null) {
    return { ok: true, allergens: [] };
  }
  if (!Array.isArray(input)) {
    return { ok: false, message: "allergens must be an array of strings" };
  }
  const out = new Set<string>();
  for (const item of input) {
    if (typeof item !== "string") {
      return { ok: false, message: "allergens must contain only strings" };
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.length > 64) {
      return { ok: false, message: "Allergen name is too long" };
    }
    for (const key of normalizeSingleAllergen(trimmed)) {
      out.add(key);
    }
  }
  return { ok: true, allergens: [...out] };
}

export interface DishForGuardrail {
  id: string;
  name: string;
  veg_type?: unknown;
  jain_friendly?: unknown;
  allergens?: unknown;
}

export interface UserProfileForGuardrail {
  diet: DietPreference;
  allergens: string[];
  allergen_classifications?: Record<string, "allergy" | "preference">;
}

/**
 * Computes effective enforced allergens for the current operation.
 * SECURITY INVARIANT:
 * - Allergens classified as `"allergy"` (medical allergy) can NEVER be overridden.
 * - Allergens without an explicit `"preference"` classification remain strictly enforced.
 * - Only allergens explicitly classified as `"preference"` AND present in an active,
 *   unexpired, unused, uncancelled temporary override are exempted for that single order.
 * - All other saved allergens remain strictly enforced.
 */
export function resolveEffectiveAllergens(
  user: UserProfileForGuardrail,
  activeOverrideAllowed?: string[] | null
): string[] {
  const saved = [...new Set((user.allergens || []).flatMap((a) => normalizeSingleAllergen(a)))];
  if (!saved.length || !activeOverrideAllowed?.length) return saved;

  const classifications = user.allergen_classifications || {};
  const overrideSet = new Set(
    activeOverrideAllowed.flatMap((a) => normalizeSingleAllergen(a))
  );

  return saved.filter((allergen) => {
    const cls = classifications[allergen];
    // Never bypass medical allergies or unclassified/unknown restrictions!
    if (cls !== "preference") return true;
    return !overrideSet.has(allergen);
  });
}

export type GuardrailResult =
  | { ok: true; warnings: string[] }
  | { ok: false; code: "diet_violation" | "allergen_violation" | "allergen_unknown"; message: string };

/**
 * Authoritative server-side dietary and allergen enforcement.
 * Runs before every cart write and re-runs on order preview & placement.
 */
export function validateDishForUser(
  dish: DishForGuardrail,
  user: UserProfileForGuardrail
): GuardrailResult {
  const dishLabel = `${dish.name} (${dish.id})`;
  const vegType = typeof dish.veg_type === "string" ? dish.veg_type.toLowerCase() : "";
  const isJain = dish.jain_friendly === true;

  // 1. Dietary preference enforcement
  if (user.diet === "veg" && vegType !== "veg") {
    return {
      ok: false,
      code: "diet_violation",
      message: `Dietary restriction violation: ${dishLabel} is not vegetarian (${vegType || "unknown"}).`
    };
  }
  if (user.diet === "jain" && (!isJain || vegType !== "veg")) {
    return {
      ok: false,
      code: "diet_violation",
      message: `Dietary restriction violation: ${dishLabel} is not Jain-friendly.`
    };
  }
  if (user.diet === "eggetarian" && vegType === "nonveg") {
    return {
      ok: false,
      code: "diet_violation",
      message: `Dietary restriction violation: ${dishLabel} contains non-vegetarian ingredients.`
    };
  }

  // 2. Allergen enforcement (conservative on missing metadata)
  const userAllergens = [...new Set(user.allergens.flatMap((a) => normalizeSingleAllergen(a)))];
  if (userAllergens.length > 0) {
    if (!Array.isArray(dish.allergens)) {
      return {
        ok: false,
        code: "allergen_unknown",
        message: `Allergen safety block: allergen metadata is missing for ${dishLabel}, so I cannot confirm it is free of ${userAllergens.join(", ")}.`
      };
    }

    const dishAllergenKeys = new Set<string>();
    for (const raw of dish.allergens) {
      if (typeof raw !== "string") {
        return {
          ok: false,
          code: "allergen_unknown",
          message: `Allergen safety block: allergen metadata is invalid for ${dishLabel}, so safety cannot be confirmed.`
        };
      }
      for (const k of normalizeSingleAllergen(raw)) {
        dishAllergenKeys.add(k);
      }
    }

    const conflicts = userAllergens.filter((a) => dishAllergenKeys.has(a));
    if (conflicts.length > 0) {
      return {
        ok: false,
        code: "allergen_violation",
        message: `Allergen safety block: ${dishLabel} contains restricted allergen(s): ${conflicts.join(", ")}.`
      };
    }
  }

  const warnings: string[] = [];
  if (user.diet === "jain") {
    warnings.push(
      `Ingredient metadata is unavailable in this dataset; jain_friendly indicates Jain suitability but does not provide a full ingredient breakdown.`
    );
  }

  return { ok: true, warnings };
}
