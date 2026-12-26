
import mongoose, { Schema } from "mongoose";

const restaurantSchema = new Schema(
  {
    id: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    city: { type: String, required: true },
    cuisine: { type: String, required: true },
    description: { type: String, default: "" },
    lat: { type: Number, required: true },
    lng: { type: Number, required: true },
    rating: { type: Number },
    open_hours: { type: String },
    is_open: { type: Boolean, required: true },
    price_band: { type: Number }
  },
  { timestamps: true }
);

restaurantSchema.index({ city: 1, cuisine: 1, is_open: 1 });

export const Restaurant = mongoose.model(
  "Restaurant",
  restaurantSchema
);
