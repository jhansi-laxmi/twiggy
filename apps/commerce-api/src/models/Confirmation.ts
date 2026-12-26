import mongoose, { Schema } from "mongoose";

const confirmationSchema = new Schema(
  {
    confirmation_id: { type: String, required: true, unique: true, index: true },
    user_id: { type: String, required: true, index: true },
    cart_hash: { type: String, required: true },
    total_amount: { type: Number, required: true },
    delivery_address: { type: String, required: true },
    delivery_lat: { type: Number },
    delivery_lng: { type: Number },
    delivery_estimate: { type: Schema.Types.Mixed, default: null },
    requires_extra_confirmation: { type: Boolean, default: false },
    extra_confirmed: { type: Boolean, default: false },
    extra_confirmed_amount: { type: Number, default: null },
    extra_confirmed_at: { type: Date, default: null },
    extra_confirmation_token: { type: String, default: null },
    extra_confirmation_used: { type: Boolean, default: false },
    used: { type: Boolean, default: false, index: true },
    expires_at: { type: Date, required: true }
  },
  { timestamps: true }
);

// MongoDB TTL index automatically cleans up expired confirmation documents.
confirmationSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

export const Confirmation = mongoose.model("Confirmation", confirmationSchema);
