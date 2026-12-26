
import mongoose, { Schema } from "mongoose";

const dishSchema = new Schema(
  {
    id: { type: String, required: true, unique: true },
    restaurant_id: { type: String, required: true, index: true },
    name: { type: String, required: true },
    veg_type: {
      type: String,
      enum: ["veg", "egg", "nonveg"],
      required: true
    },
    jain_friendly: { type: Boolean, required: true },
    spice_level: { type: Number },
    allergens: { type: [String], default: [] },
    price: { type: Number, required: true },
    prep_minutes: { type: Number },
    rating: { type: Number }
  },
  { timestamps: true }
);

// Compound & multikey indexes matching dish/menu search patterns (`dishRoutes`, `menuRoutes`):
dishSchema.index({ restaurant_id: 1, veg_type: 1, price: 1 });
dishSchema.index({ restaurant_id: 1, rating: -1 });
dishSchema.index({ allergens: 1 });
dishSchema.index({ spice_level: 1 });

export const Dish = mongoose.model("Dish", dishSchema);