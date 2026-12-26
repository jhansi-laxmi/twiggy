
import express from "express";
import mongoose from "mongoose";
import { Dish } from "../models/Dish";
import { Restaurant } from "../models/Restaurant";
import {
  DEFAULT_PREP_MINUTES,
  computeDeliveryEstimate,
  parseOptionalCoordinates,
  parseOptionalPositiveNumber
} from "../utils/deliveryEta";

const router = express.Router();

// GET menu for a restaurant (optionally filtered by diet/Jain/allergens/price/rating & enriched by customer coordinates)
router.get("/:restaurantId/menu", async (req, res) => {
  try {
    const { restaurantId } = req.params;
    const {
      veg_type,
      jain_friendly,
      include_allergens,
      exclude_allergens,
      max_price,
      min_rating,
      lat,
      lng,
      customer_lat,
      customer_lng,
      max_distance_km,
      max_eta_minutes
    } = req.query;

    const dishQuery: Record<string, unknown> = {
      restaurant_id: restaurantId
    };
    const andClauses: Array<Record<string, unknown>> = [];

    // 1. Optional veg_type filter: veg | egg | nonveg | eggetarian
    if (veg_type !== undefined && String(veg_type).trim() !== "") {
      const normalizedVeg = String(veg_type).trim().toLowerCase();
      if (normalizedVeg === "eggetarian") {
        andClauses.push({ veg_type: { $in: ["veg", "egg"] } });
      } else if (normalizedVeg === "veg" || normalizedVeg === "egg" || normalizedVeg === "nonveg") {
        andClauses.push({ veg_type: normalizedVeg });
      } else {
        return res.status(400).json({
          success: false,
          message: "veg_type must be one of: veg, egg, nonveg, eggetarian."
        });
      }
    }

    // 2. Optional jain_friendly filter: true | false (true always enforces veg_type === "veg")
    if (jain_friendly !== undefined && String(jain_friendly).trim() !== "") {
      const rawJain = String(jain_friendly).trim().toLowerCase();
      if (rawJain === "true") {
        andClauses.push({ jain_friendly: true, veg_type: "veg" });
      } else if (rawJain === "false") {
        andClauses.push({ jain_friendly: false });
      } else {
        return res.status(400).json({
          success: false,
          message: "jain_friendly must be true or false."
        });
      }
    }

    // 3a. Optional include_allergens filter: comma-separated allergen list ($in on array field).
    // Combined with exclude_allergens ($nin) inside $and so exclusion ALWAYS wins.
    if (include_allergens !== undefined) {
      if (typeof include_allergens !== "string") {
        return res.status(400).json({
          success: false,
          message: "include_allergens must be a comma-separated string."
        });
      }
      const includedList = [
        ...new Set(
          include_allergens
            .split(",")
            .map((a) => a.trim().toLowerCase())
            .filter(Boolean)
        )
      ];
      if (includedList.length > 0) {
        andClauses.push({
          allergens: { $type: "array", $in: includedList }
        });
      }
    }

    // 3. Optional exclude_allergens filter: comma-separated allergen list
    // Requires allergens to be an array so missing metadata is never falsely treated as allergen-safe.
    if (exclude_allergens !== undefined) {
      if (typeof exclude_allergens !== "string") {
        return res.status(400).json({
          success: false,
          message: "exclude_allergens must be a comma-separated string."
        });
      }
      const excludedList = [
        ...new Set(
          exclude_allergens
            .split(",")
            .map((a) => a.trim().toLowerCase())
            .filter(Boolean)
        )
      ];
      if (excludedList.length > 0) {
        andClauses.push({
          allergens: { $type: "array", $nin: excludedList }
        });
      }
    }

    // 4. Optional max_price filter
    const maxPriceResult = parseOptionalPositiveNumber(max_price, "max_price");
    if (maxPriceResult.status === "invalid") {
      return res.status(400).json({
        success: false,
        message: maxPriceResult.message
      });
    }
    if (maxPriceResult.status === "valid") {
      andClauses.push({ price: { $lte: maxPriceResult.value } });
    }

    // 5. Optional min_rating filter (0..5)
    if (min_rating !== undefined && String(min_rating).trim() !== "") {
      const parsedRating = Number(min_rating);
      if (!Number.isFinite(parsedRating) || parsedRating < 0 || parsedRating > 5) {
        return res.status(400).json({
          success: false,
          message: "min_rating must be a number between 0 and 5."
        });
      }
      andClauses.push({ rating: { $gte: parsedRating } });
    }

    if (andClauses.length > 0) {
      dishQuery.$and = andClauses;
    }

    const coordResult = parseOptionalCoordinates(
      lat ?? customer_lat,
      lng ?? customer_lng
    );
    if (coordResult.status === "invalid") {
      return res.status(400).json({
        success: false,
        message: coordResult.message
      });
    }

    const maxDistResult = parseOptionalPositiveNumber(max_distance_km, "max_distance_km");
    if (maxDistResult.status === "invalid") {
      return res.status(400).json({
        success: false,
        message: maxDistResult.message
      });
    }

    const maxEtaResult = parseOptionalPositiveNumber(max_eta_minutes, "max_eta_minutes");
    if (maxEtaResult.status === "invalid") {
      return res.status(400).json({
        success: false,
        message: maxEtaResult.message
      });
    }

    if (
      (maxDistResult.status === "valid" || maxEtaResult.status === "valid") &&
      coordResult.status !== "valid"
    ) {
      return res.status(400).json({
        success: false,
        message: "Valid customer coordinates (lat, lng) are required for distance or ETA filtering."
      });
    }

    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({
        success: false,
        message: "Database temporarily unavailable. Check MongoDB Atlas connectivity and try again."
      });
    }

    const restaurant = await Restaurant.findOne({
      id: restaurantId
    }).maxTimeMS(5000).lean();

    if (!restaurant) {
      return res.status(404).json({
        success: false,
        message: "Restaurant not found"
      });
    }

    const dishes = await Dish.find(dishQuery).maxTimeMS(5000).lean();

    if (coordResult.status !== "valid") {
      return res.status(200).json({
        success: true,
        restaurant: restaurant.name,
        count: dishes.length,
        dishes
      });
    }

    const customerCoords = coordResult.coords;
    const deliveryEstimate = computeDeliveryEstimate({
      restaurantLat: restaurant.lat,
      restaurantLng: restaurant.lng,
      customerCoords,
      prepMinutes: DEFAULT_PREP_MINUTES
    });

    const enrichedDishes = dishes
      .map((plain) => {
        const est = computeDeliveryEstimate({
          restaurantLat: restaurant.lat,
          restaurantLng: restaurant.lng,
          customerCoords,
          prepMinutes: plain.prep_minutes
        });
        return est ? { ...plain, ...est } : plain;
      })
      .filter((d) => {
        const dist = (d as { distance_km?: number }).distance_km;
        const eta = (d as { estimated_eta_minutes?: number }).estimated_eta_minutes;
        if (maxDistResult.status === "valid") {
          if (typeof dist !== "number" || dist > maxDistResult.value) return false;
        }
        if (maxEtaResult.status === "valid") {
          if (typeof eta !== "number" || eta > maxEtaResult.value) return false;
        }
        return true;
      });

    return res.status(200).json({
      success: true,
      restaurant: restaurant.name,
      customer_coords: customerCoords,
      delivery_estimate: deliveryEstimate,
      count: enrichedDishes.length,
      dishes: enrichedDishes
    });
  } catch (error) {
    console.error("Menu fetch error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch menu"
    });
  }
});

export default router;
