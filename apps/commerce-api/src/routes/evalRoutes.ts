import crypto from "node:crypto";
import express from "express";
import { User } from "../models/User";
import { hashPassword, signAccessToken } from "../utils/auth";
import {
  isNonEmptyString,
  normalizeAllergensInput,
  normalizeDiet
} from "../utils/dietaryGuardrails";

const router = express.Router();

/**
 * Mandatory evaluation endpoint.
 * Request:  { diet, allergens, city, budget }
 * Response: { token }  (strict exact contract)
 */
router.post("/token", async (req, res) => {
  try {
    const { diet, allergens, city, budget } = req.body || {};

    const resolvedDiet = normalizeDiet(diet);
    if (!resolvedDiet) {
      return res.status(400).json({
        success: false,
        message: "diet must be one of: veg, jain, eggetarian, nonveg."
      });
    }

    const allergenCheck = normalizeAllergensInput(allergens);
    if (!allergenCheck.ok) {
      return res.status(400).json({
        success: false,
        message: allergenCheck.message
      });
    }

    if (!isNonEmptyString(city) || city.trim().length > 80) {
      return res.status(400).json({
        success: false,
        message: "city must be a non-empty string."
      });
    }

    const parsedBudget = Number(budget);
    if (!Number.isFinite(parsedBudget) || parsedBudget <= 0) {
      return res.status(400).json({
        success: false,
        message: "budget must be a positive number."
      });
    }

    const uniqueId = crypto.randomUUID();
    const randomPassword = crypto.randomBytes(24).toString("base64url");
    const password_hash = await hashPassword(randomPassword);

    const created = await User.create({
      name: `Eval User ${uniqueId.slice(0, 8)}`,
      email: `eval-${uniqueId}@eval.twiggy.local`,
      password_hash,
      address: "",
      city: city.trim(),
      diet: resolvedDiet,
      allergens: allergenCheck.allergens,
      budget: Math.round(parsedBudget * 100) / 100,
      is_eval: true
    });

    const token = await signAccessToken({
      userId: String(created._id),
      diet: resolvedDiet,
      isEval: true
    });

    // Strict exact contract required by evaluation harness.
    return res.status(200).json({ token });
  } catch (error) {
    console.error("Eval token error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to create evaluation token."
    });
  }
});

export default router;
