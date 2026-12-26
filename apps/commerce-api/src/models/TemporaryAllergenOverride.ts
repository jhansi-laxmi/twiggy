import mongoose, { Schema } from "mongoose";

const temporaryAllergenOverrideSchema = new Schema(
  {
    override_id: { type: String, required: true, unique: true, index: true },
    user_id: { type: String, required: true, index: true },
    allowed_allergens: { type: [String], required: true },
    used: { type: Boolean, default: false, index: true },
    used_at: { type: Date, default: null },
    cancelled: { type: Boolean, default: false },
    expires_at: { type: Date, required: true }
  },
  { timestamps: true }
);

// MongoDB TTL index automatically cleans up expired temporary overrides.
temporaryAllergenOverrideSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

export const TemporaryAllergenOverride = mongoose.model(
  "TemporaryAllergenOverride",
  temporaryAllergenOverrideSchema,
  "temporary_allergen_overrides"
);
