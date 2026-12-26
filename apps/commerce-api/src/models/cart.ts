
import mongoose, { Schema } from "mongoose";

const cartItemSchema = new Schema(
  {
    dish_id: { type: String, required: true },
    restaurant_id: { type: String, required: true },
    name: { type: String, required: true },
    price: { type: Number, required: true },
    quantity: { type: Number, required: true, min: 1 }
  },
  { _id: false }
);

const cartSchema = new Schema(
  {
    user_id: { type: String, required: true, unique: true },
    items: { type: [cartItemSchema], default: [] }
  },
  { timestamps: true }
);

export const Cart = mongoose.model("Cart", cartSchema);
