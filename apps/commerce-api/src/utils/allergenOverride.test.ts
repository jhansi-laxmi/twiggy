import assert from "node:assert/strict";
import { resolveEffectiveAllergens, validateDishForUser } from "./dietaryGuardrails";

// 1. Medical allergy CANNOT be overridden even if an override lists it!
const medicalUser = {
  diet: "veg" as const,
  allergens: ["peanut", "tree_nut"],
  allergen_classifications: { peanut: "allergy" as const, tree_nut: "allergy" as const }
};
assert.deepEqual(
  resolveEffectiveAllergens(medicalUser, ["peanut", "tree_nut"]),
  ["peanut", "tree_nut"]
);
const peanutDish = { id: "D1", name: "Peanut Chikki", veg_type: "veg", jain_friendly: true, allergens: ["peanut"] };
const treeNutDish = { id: "D2", name: "Almond Halwa", veg_type: "veg", jain_friendly: true, allergens: ["tree_nut"] };
assert.equal(
  validateDishForUser(peanutDish, {
    ...medicalUser,
    allergens: resolveEffectiveAllergens(medicalUser, ["peanut"])
  }).ok,
  false
);

// 2. Unclassified/unknown restriction CANNOT be overridden!
const unknownUser = {
  diet: "veg" as const,
  allergens: ["peanut", "tree_nut"],
  allergen_classifications: {}
};
assert.deepEqual(resolveEffectiveAllergens(unknownUser, ["peanut"]), ["peanut", "tree_nut"]);

// 3. Confirmed preference CAN be temporarily exempted while keeping other allergens active!
const prefUser = {
  diet: "veg" as const,
  allergens: ["peanut", "tree_nut"],
  allergen_classifications: { peanut: "preference" as const, tree_nut: "allergy" as const }
};
const eff = resolveEffectiveAllergens(prefUser, ["peanut"]);
assert.deepEqual(eff, ["tree_nut"]);
assert.equal(validateDishForUser(peanutDish, { ...prefUser, allergens: eff }).ok, true);
assert.equal(validateDishForUser(treeNutDish, { ...prefUser, allergens: eff }).ok, false);

// 4. Attempting to override BOTH when tree_nut is medical allergy still keeps tree_nut blocked!
assert.deepEqual(resolveEffectiveAllergens(prefUser, ["peanut", "tree_nut"]), ["tree_nut"]);

console.log("PASS: allergenOverride backend guardrail unit tests (all 4 scenarios)");
