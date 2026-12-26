
import mongoose, { Schema } from "mongoose";

const orderItemSchema = new Schema(
  {
    dish_id: { type: String, required: true },
    restaurant_id: { type: String, required: true },
    name: { type: String, required: true },
    price: { type: Number, required: true },
    quantity: { type: Number, required: true }
  },
  { _id: false }
);

const statusHistoryEntrySchema = new Schema(
  {
    status: {
      type: String,
      enum: ["placed", "accepted", "preparing", "out_for_delivery", "delivered", "cancelled"],
      required: true
    },
    at: { type: Date, required: true }
  },
  { _id: false }
);

const scheduledTransitionsSchema = new Schema(
  {
    accepted_at: { type: Date, default: null },
    preparing_at: { type: Date, default: null },
    out_for_delivery_at: { type: Date, default: null },
    delivered_at: { type: Date, default: null }
  },
  { _id: false }
);

const orderSchema = new Schema(
  {
    user_id: { type: String, required: true },
    items: { type: [orderItemSchema], required: true },
    total_amount: { type: Number, required: true },
    status: {
      type: String,
      enum: ["placed", "accepted", "preparing", "out_for_delivery", "delivered", "cancelled"],
      default: "placed"
    },
    placed_at: { type: Date, default: null },
    accepted_at: { type: Date, default: null },
    preparing_at: { type: Date, default: null },
    out_for_delivery_at: { type: Date, default: null },
    delivered_at: { type: Date, default: null },
    cancelled_at: { type: Date, default: null },
    scheduled_transitions: { type: scheduledTransitionsSchema, default: null },
    status_history: { type: [statusHistoryEntrySchema], default: [] },
    delivery_address: { type: String, required: true },
    delivery_lat: { type: Number },
    delivery_lng: { type: Number },
    distance_km: { type: Number },
    prep_minutes: { type: Number },
    travel_minutes: { type: Number, default: null },
    estimated_eta_minutes: { type: Number, default: null },
    estimated_delivery_at: { type: Date, default: null },
    delivery_speed_kmh: { type: Number },
    delivery_available: { type: Boolean },
    eta_unavailable_reason: { type: String }
  },
  { timestamps: true }
);

// Compound indexes matching actual query patterns:
// 1. Authenticated user's order history sorted newest-first (`GET /api/orders/user`)
orderSchema.index({ user_id: 1, createdAt: -1 });
// 2. Background lifecycle sweep & active-order filtering (`syncActiveOrders`)
orderSchema.index({ status: 1, user_id: 1 });

export const Order = mongoose.model("Order", orderSchema);
