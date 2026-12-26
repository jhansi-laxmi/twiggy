import { TemporaryAllergenOverride } from "../models/TemporaryAllergenOverride";
import type { PublicUser } from "../models/User";
import { resolveEffectiveAllergens } from "./dietaryGuardrails";

/**
 * Returns the authenticated user's single currently active (unused, uncancelled,
 * unexpired) temporary preference override, if any.
 */
export async function getActiveTemporaryOverride(userId: string) {
  return TemporaryAllergenOverride.findOne({
    user_id: userId,
    used: false,
    cancelled: false,
    expires_at: { $gt: new Date() }
  })
    .sort({ createdAt: -1 })
    .lean();
}

/**
 * Builds an effective guardrail user view that exempts ONLY allergens explicitly
 * classified as `"preference"` on the live profile AND present in an active,
 * unexpired, unused, uncancelled temporary override.
 * Medical allergies (`"allergy"`) and unclassified restrictions can NEVER be exempted.
 */
export async function getEffectiveUserForGuardrails(user: PublicUser): Promise<{
  effectiveUser: PublicUser;
  activeOverrideId: string | null;
  exemptedAllergens: string[];
}> {
  const active = await getActiveTemporaryOverride(user.id);
  if (!active || !active.allowed_allergens?.length) {
    return {
      effectiveUser: user,
      activeOverrideId: null,
      exemptedAllergens: []
    };
  }

  const effectiveAllergens = resolveEffectiveAllergens(
    user,
    active.allowed_allergens
  );
  const effectiveSet = new Set(effectiveAllergens);
  const exemptedAllergens = (user.allergens || []).filter(
    (a) => !effectiveSet.has(a)
  );

  return {
    effectiveUser: { ...user, allergens: effectiveAllergens },
    activeOverrideId: active.override_id,
    exemptedAllergens
  };
}

/**
 * Atomically marks any active temporary preference override(s) for the user as
 * consumed after order placement so the next order automatically restores all
 * original profile restrictions.
 */
export async function consumeActiveTemporaryOverrides(userId: string): Promise<void> {
  await TemporaryAllergenOverride.updateMany(
    { user_id: userId, used: false, cancelled: false },
    { $set: { used: true, used_at: new Date() } }
  );
}

/**
 * Cancels/revokes any active temporary preference override(s) for the user,
 * immediately restoring full original profile restrictions.
 */
export async function cancelActiveTemporaryOverrides(userId: string): Promise<number> {
  const res = await TemporaryAllergenOverride.updateMany(
    { user_id: userId, used: false, cancelled: false },
    { $set: { cancelled: true, used: true, used_at: new Date() } }
  );
  return res.modifiedCount ?? 0;
}
