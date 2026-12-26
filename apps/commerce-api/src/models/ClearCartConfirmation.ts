import mongoose, { Schema } from "mongoose";

const clearCartConfirmationSchema = new Schema(
  {
    confirmation_id: { type: String, required: true, unique: true, index: true },
    user_id: { type: String, required: true, index: true },
    cart_hash: { type: String, required: true },
    distinct_count: { type: Number, required: true },
    item_count: { type: Number, required: true },
    total_amount: { type: Number, required: true },
    used: { type: Boolean, default: false, index: true },
    used_at: { type: Date, default: null },
    cancelled: { type: Boolean, default: false },
    expires_at: { type: Date, required: true }
  },
  { timestamps: true }
);

// MongoDB TTL index automatically removes expired clear-cart confirmations.
clearCartConfirmationSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

export const ClearCartConfirmation = mongoose.model(
  "ClearCartConfirmation",
  clearCartConfirmationSchema,
  "clear_cart_confirmations"
);
