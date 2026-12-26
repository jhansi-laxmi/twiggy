import express from "express";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { TemporaryAllergenOverride } from "../models/TemporaryAllergenOverride";
import { User, toPublicUser, type AllergenClassification } from "../models/User";
import {
  cancelActiveTemporaryOverrides,
  getActiveTemporaryOverride
} from "../utils/allergenOverrides";
import {
  hashPassword,
  requireAuth,
  signAccessToken,
  verifyPassword,
  type AuthenticatedRequest
} from "../utils/auth";
import {
  isNonEmptyString,
  normalizeAllergensInput,
  normalizeDiet,
  normalizeSingleAllergen
} from "../utils/dietaryGuardrails";

const router = express.Router();

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;

const DB_UNAVAILABLE_MESSAGE =
  "Database temporarily unavailable. Check MongoDB Atlas connectivity and try again.";

function isDatabaseUnavailableError(error: unknown): boolean {
  if (mongoose.connection.readyState !== 1) return true;
  if (!error || typeof error !== "object") return false;
  const err = error as { name?: string; message?: string };
  const name = String(err.name || "");
  const msg = String(err.message || "");
  return (
    name === "MongooseServerSelectionError" ||
    name === "MongoServerSelectionError" ||
    name === "MongoNetworkError" ||
    name === "MongoNetworkTimeoutError" ||
    name === "MongoNotConnectedError" ||
    /buffering timed out|server selection timed out|could not connect to any servers/i.test(msg)
  );
}

function logAuthError(label: string, error: unknown): void {
  const err = error as { name?: string; code?: number | string; message?: string };
  // Never log req.body, passwords, password hashes, or JWT tokens.
  console.error(`${label}:`, {
    name: err?.name || "Error",
    code: err?.code,
    message: err?.message || String(error)
  });
}

// POST /api/auth/register
router.post("/register", async (req, res) => {
  try {
    const { name, email, password, address, city, diet, allergens, budget } = req.body || {};

    if (!isNonEmptyString(name) || name.trim().length > 120) {
      return res.status(400).json({
        success: false,
        message: "A valid name (1-120 characters) is required."
      });
    }
    if (!isNonEmptyString(email) || !EMAIL_RX.test(email.trim()) || email.trim().length > 254) {
      return res.status(400).json({
        success: false,
        message: "A valid email address is required."
      });
    }
    if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH || password.length > 200) {
      return res.status(400).json({
        success: false,
        message: `Password must be between ${MIN_PASSWORD_LENGTH} and 200 characters.`
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const resolvedDiet = diet === undefined ? "veg" : normalizeDiet(diet);
    if (!resolvedDiet) {
      return res.status(400).json({
        success: false,
        message: "diet must be one of: veg, nonveg, jain, eggetarian."
      });
    }

    const allergenCheck = normalizeAllergensInput(allergens);
    if (!allergenCheck.ok) {
      return res.status(400).json({ success: false, message: allergenCheck.message });
    }

    let resolvedBudget = 500;
    if (budget !== undefined && budget !== null) {
      const n = Number(budget);
      if (!Number.isFinite(n) || n <= 0) {
        return res.status(400).json({
          success: false,
          message: "budget must be a positive number."
        });
      }
      resolvedBudget = Math.round(n * 100) / 100;
    }

    const resolvedAddress =
      address === undefined || address === null
        ? ""
        : typeof address === "string" && address.trim().length <= 500
          ? address.trim()
          : null;
    if (resolvedAddress === null) {
      return res.status(400).json({
        success: false,
        message: "address must be a string up to 500 characters."
      });
    }

    const resolvedCity =
      city === undefined || city === null || city === ""
        ? "Bengaluru"
        : typeof city === "string" && city.trim().length <= 80
          ? city.trim()
          : null;
    if (resolvedCity === null) {
      return res.status(400).json({
        success: false,
        message: "city must be a string up to 80 characters."
      });
    }

    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({
        success: false,
        message: DB_UNAVAILABLE_MESSAGE
      });
    }

    const existing = await User.findOne({ email: normalizedEmail }).lean();
    if (existing) {
      return res.status(409).json({
        success: false,
        message: "An account with this email already exists."
      });
    }

    const password_hash = await hashPassword(password);
    const created = await User.create({
      name: name.trim(),
      email: normalizedEmail,
      password_hash,
      address: resolvedAddress,
      city: resolvedCity,
      diet: resolvedDiet,
      allergens: allergenCheck.allergens,
      budget: resolvedBudget,
      is_eval: false
    });

    const user = toPublicUser(created);
    const token = await signAccessToken({
      userId: user.id,
      diet: user.diet,
      isEval: false
    });

    return res.status(201).json({
      success: true,
      token,
      user
    });
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "An account with this email already exists."
      });
    }
    if ((error as { name?: string })?.name === "ValidationError") {
      logAuthError("Register validation error", error);
      return res.status(400).json({
        success: false,
        message: "One or more registration fields are invalid."
      });
    }
    if (isDatabaseUnavailableError(error)) {
      logAuthError("Register database unavailable", error);
      return res.status(503).json({
        success: false,
        message: DB_UNAVAILABLE_MESSAGE
      });
    }
    logAuthError("Register error", error);
    return res.status(500).json({
      success: false,
      message: "Unable to register user."
    });
  }
});

// POST /api/auth/login
router.post("/login", async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (!isNonEmptyString(email) || typeof password !== "string" || !password) {
      return res.status(400).json({
        success: false,
        message: "email and password are required."
      });
    }

    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({
        success: false,
        message: DB_UNAVAILABLE_MESSAGE
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const userDoc = await User.findOne({ email: normalizedEmail }).select("+password_hash");
    if (!userDoc) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password."
      });
    }

    const valid = await verifyPassword(password, userDoc.password_hash);
    if (!valid) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password."
      });
    }

    const user = toPublicUser(userDoc);
    const token = await signAccessToken({
      userId: user.id,
      diet: user.diet,
      isEval: user.is_eval
    });

    return res.status(200).json({
      success: true,
      token,
      user
    });
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      logAuthError("Login database unavailable", error);
      return res.status(503).json({
        success: false,
        message: DB_UNAVAILABLE_MESSAGE
      });
    }
    logAuthError("Login error", error);
    return res.status(500).json({
      success: false,
      message: "Unable to log in."
    });
  }
});

// GET /api/auth/me
router.get("/me", requireAuth, (req: AuthenticatedRequest, res) => {
  return res.status(200).json({
    success: true,
    user: req.user
  });
});

// PATCH /api/auth/me
router.patch("/me", requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const body = req.body || {};
    const updates: Record<string, unknown> = {};

    if (body.name !== undefined) {
      if (!isNonEmptyString(body.name) || body.name.trim().length > 120) {
        return res.status(400).json({
          success: false,
          message: "name must be 1-120 characters."
        });
      }
      updates.name = body.name.trim();
    }

    if (body.address !== undefined) {
      if (typeof body.address !== "string" || body.address.trim().length > 500) {
        return res.status(400).json({
          success: false,
          message: "address must be a string up to 500 characters."
        });
      }
      updates.address = body.address.trim();
    }

    if (body.city !== undefined) {
      if (!isNonEmptyString(body.city) || body.city.trim().length > 80) {
        return res.status(400).json({
          success: false,
          message: "city must be 1-80 characters."
        });
      }
      updates.city = body.city.trim();
    }

    if (body.diet !== undefined) {
      const resolvedDiet = normalizeDiet(body.diet);
      if (!resolvedDiet) {
        return res.status(400).json({
          success: false,
          message: "diet must be one of: veg, nonveg, jain, eggetarian."
        });
      }
      updates.diet = resolvedDiet;
    }

    if (body.allergens !== undefined) {
      const check = normalizeAllergensInput(body.allergens);
      if (!check.ok) {
        return res.status(400).json({ success: false, message: check.message });
      }
      updates.allergens = check.allergens;
    }

    if (body.allergen_classifications !== undefined) {
      if (
        !body.allergen_classifications ||
        typeof body.allergen_classifications !== "object" ||
        Array.isArray(body.allergen_classifications)
      ) {
        return res.status(400).json({
          success: false,
          message: "allergen_classifications must be an object mapping allergen keys to 'allergy' or 'preference'."
        });
      }
      const existing = { ...(req.user!.allergen_classifications || {}) };
      for (const [rawKey, rawVal] of Object.entries(body.allergen_classifications)) {
        if (rawVal !== "allergy" && rawVal !== "preference") {
          return res.status(400).json({
            success: false,
            message: `Invalid classification for '${rawKey}'. Must be 'allergy' or 'preference'.`
          });
        }
        const normalizedKeys = normalizeSingleAllergen(rawKey);
        for (const k of normalizedKeys) {
          // Never allow downgrading a saved medical allergy to a preference silently via chat-style updates.
          if (existing[k] === "allergy" && rawVal === "preference" && body.confirm_medical_change !== true) {
            return res.status(403).json({
              success: false,
              code: "medical_allergy_locked",
              message: `'${k}' is saved as a medical allergy and cannot be downgraded to a preference automatically.`
            });
          }
          existing[k] = rawVal as AllergenClassification;
        }
      }
      updates.allergen_classifications = existing;
    }

    if (body.budget !== undefined) {
      const n = Number(body.budget);
      if (!Number.isFinite(n) || n <= 0) {
        return res.status(400).json({
          success: false,
          message: "budget must be a positive number."
        });
      }
      updates.budget = Math.round(n * 100) / 100;
    }

    if (Object.prototype.hasOwnProperty.call(body, "favorite_food")) {
      if (body.favorite_food === null) {
        updates.favorite_food = null;
      } else if (
        body.favorite_food &&
        typeof body.favorite_food === "object" &&
        !Array.isArray(body.favorite_food) &&
        isNonEmptyString((body.favorite_food as { name?: unknown }).name) &&
        String((body.favorite_food as { name: string }).name).trim().length <= 120
      ) {
        const ff = body.favorite_food as {
          name: string;
          dish_id?: unknown;
          restaurant_id?: unknown;
        };
        updates.favorite_food = {
          name: ff.name.trim(),
          dish_id: isNonEmptyString(ff.dish_id) ? String(ff.dish_id).trim() : null,
          restaurant_id: isNonEmptyString(ff.restaurant_id)
            ? String(ff.restaurant_id).trim()
            : null,
          saved_at: new Date().toISOString()
        };
      } else {
        return res.status(400).json({
          success: false,
          message: "favorite_food must be null or an object with a non-empty name (1-120 chars)."
        });
      }
    }

    const hasDeliveryLat = Object.prototype.hasOwnProperty.call(body, "delivery_lat");
    const hasDeliveryLng = Object.prototype.hasOwnProperty.call(body, "delivery_lng");
    if (hasDeliveryLat || hasDeliveryLng) {
      if (!hasDeliveryLat || !hasDeliveryLng) {
        return res.status(400).json({
          success: false,
          message: "Both delivery_lat and delivery_lng must be provided together."
        });
      }
      if (body.delivery_lat === null && body.delivery_lng === null) {
        updates.delivery_lat = null;
        updates.delivery_lng = null;
      } else {
        const lat =
          typeof body.delivery_lat === "number"
            ? body.delivery_lat
            : typeof body.delivery_lat === "string" && body.delivery_lat.trim() !== ""
              ? Number(body.delivery_lat)
              : NaN;
        const lng =
          typeof body.delivery_lng === "number"
            ? body.delivery_lng
            : typeof body.delivery_lng === "string" && body.delivery_lng.trim() !== ""
              ? Number(body.delivery_lng)
              : NaN;
        if (
          !Number.isFinite(lat) ||
          !Number.isFinite(lng) ||
          lat < -90 ||
          lat > 90 ||
          lng < -180 ||
          lng > 180
        ) {
          return res.status(400).json({
            success: false,
            message:
              "delivery_lat must be between -90 and 90, and delivery_lng must be between -180 and 180."
          });
        }
        updates.delivery_lat = Math.round(lat * 1_000_000) / 1_000_000;
        updates.delivery_lng = Math.round(lng * 1_000_000) / 1_000_000;
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        message: "No valid profile fields supplied for update."
      });
    }

    const updated = await User.findByIdAndUpdate(
      req.user!.id,
      { $set: updates },
      { new: true, runValidators: true }
    ).lean();

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: "User not found."
      });
    }

    return res.status(200).json({
      success: true,
      user: toPublicUser(updated)
    });
  } catch (error) {
    console.error("Update profile error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to update profile."
    });
  }
});

// GET /api/auth/me/allergen-overrides — fetch active temporary preference override (never exposes other users)
router.get("/me/allergen-overrides", requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const active = await getActiveTemporaryOverride(req.user!.id);
    return res.status(200).json({
      success: true,
      override: active
        ? {
            override_id: active.override_id,
            allowed_allergens: active.allowed_allergens,
            expires_at: active.expires_at.toISOString()
          }
        : null
    });
  } catch (error) {
    console.error("Get allergen override error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to read active preference override."
    });
  }
});

// POST /api/auth/me/allergen-overrides — create a single-order temporary override ONLY for confirmed preferences.
// Medical allergies (`allergy`) and unclassified restrictions are strictly rejected on the server!
router.post("/me/allergen-overrides", requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const rawList = req.body?.allergens;
    if (!Array.isArray(rawList) || rawList.length === 0) {
      return res.status(400).json({
        success: false,
        message: "allergens must be a non-empty array of strings."
      });
    }
    const normalized = normalizeAllergensInput(rawList);
    if (!normalized.ok || normalized.allergens.length === 0) {
      return res.status(400).json({
        success: false,
        message: !normalized.ok ? normalized.message : "No valid allergen keys provided."
      });
    }

    const savedSet = new Set(
      (req.user!.allergens || []).flatMap((a) => normalizeSingleAllergen(a))
    );
    const classifications = req.user!.allergen_classifications || {};
    const medicalBlocked: string[] = [];
    const unclassified: string[] = [];
    const allowed: string[] = [];

    for (const key of normalized.allergens) {
      if (!savedSet.has(key)) continue;
      const cls = classifications[key];
      if (cls === "allergy") {
        medicalBlocked.push(key);
      } else if (cls !== "preference") {
        unclassified.push(key);
      } else {
        allowed.push(key);
      }
    }

    if (medicalBlocked.length > 0) {
      return res.status(403).json({
        success: false,
        code: "medical_allergy_blocked",
        blocked: medicalBlocked,
        message: `Cannot override medical allergy restriction(s): ${medicalBlocked.join(", ")}. Medical allergies remain strictly enforced.`
      });
    }

    if (unclassified.length > 0) {
      return res.status(409).json({
        success: false,
        code: "classification_required",
        unclassified,
        message: `Please clarify whether ${unclassified.join(", ")} is a medical allergy or a food preference before allowing a temporary exception.`
      });
    }

    if (allowed.length === 0) {
      return res.status(200).json({
        success: true,
        override: null,
        message: "None of the requested items are currently restricted on your profile."
      });
    }

    // Revoke any prior active override so only one clean single-order exception exists.
    await cancelActiveTemporaryOverrides(req.user!.id);

    const rawTtl = Number(process.env.TEMP_ALLERGEN_OVERRIDE_TTL_SECONDS);
    const ttlSeconds = Number.isFinite(rawTtl) && rawTtl > 0 ? Math.floor(rawTtl) : 900;
    const expires_at = new Date(Date.now() + ttlSeconds * 1000);
    const override_id = `ovr-${crypto.randomBytes(12).toString("hex")}`;

    await TemporaryAllergenOverride.create({
      override_id,
      user_id: req.user!.id,
      allowed_allergens: allowed,
      used: false,
      cancelled: false,
      expires_at
    });

    return res.status(201).json({
      success: true,
      message: `Temporary single-order preference exception created for: ${allowed.join(", ")}. Saved profile allergens remain unchanged.`,
      override: {
        override_id,
        allowed_allergens: allowed,
        expires_at: expires_at.toISOString(),
        expires_in_seconds: ttlSeconds
      }
    });
  } catch (error) {
    console.error("Create allergen override error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to create temporary preference override."
    });
  }
});

// DELETE /api/auth/me/allergen-overrides — cancel any active override, immediately restoring full restrictions
router.delete("/me/allergen-overrides", requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const cancelledCount = await cancelActiveTemporaryOverrides(req.user!.id);
    return res.status(200).json({
      success: true,
      cancelled_count: cancelledCount,
      message: "Temporary preference override cleared. All saved dietary and allergen restrictions are active."
    });
  } catch (error) {
    console.error("Cancel allergen override error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to clear temporary preference override."
    });
  }
});

export default router;
