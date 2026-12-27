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

// GET /api/dishes/search — single-pass server-side dish discovery across open restaurants.
// Replaces per-restaurant get_menu fan-out during broad searches while preserving all M2 filters.
router.get("/search", async (req, res) => {
  try {
    const {
      city,
      cuisine,
      veg_type,
      jain_friendly,
      include_allergens,
      exclude_allergens,
      max_price,
      min_rating,
      spice_level,
      max_spice_level,
      min_spice_level,
      lat,
      lng,
      customer_lat,
      customer_lng,
      max_distance_km,
      max_eta_minutes
    } = req.query;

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
      return res.status(400).json({ success: false, message: maxDistResult.message });
    }

    const maxEtaResult = parseOptionalPositiveNumber(max_eta_minutes, "max_eta_minutes");
    if (maxEtaResult.status === "invalid") {
      return res.status(400).json({ success: false, message: maxEtaResult.message });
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

    const andClauses: Array<Record<string, unknown>> = [];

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

    // Optional include_allergens filter: comma-separated allergen list ($in on array field).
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

    const maxPriceResult = parseOptionalPositiveNumber(max_price, "max_price");
    if (maxPriceResult.status === "invalid") {
      return res.status(400).json({ success: false, message: maxPriceResult.message });
    }
    if (maxPriceResult.status === "valid") {
      andClauses.push({ price: { $lte: maxPriceResult.value } });
    }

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

    if (spice_level !== undefined && String(spice_level).trim() !== "") {
      const s = Number(spice_level);
      if (!Number.isInteger(s) || s < 1 || s > 5) {
        return res.status(400).json({
          success: false,
          message: "spice_level must be an integer between 1 and 5."
        });
      }
      andClauses.push({ spice_level: s });
    } else {
      if (max_spice_level !== undefined && String(max_spice_level).trim() !== "") {
        const s = Number(max_spice_level);
        if (!Number.isInteger(s) || s < 1 || s > 5) {
          return res.status(400).json({
            success: false,
            message: "max_spice_level must be an integer between 1 and 5."
          });
        }
        andClauses.push({ spice_level: { $lte: s } });
      }
      if (min_spice_level !== undefined && String(min_spice_level).trim() !== "") {
        const s = Number(min_spice_level);
        if (!Number.isInteger(s) || s < 1 || s > 5) {
          return res.status(400).json({
            success: false,
            message: "min_spice_level must be an integer between 1 and 5."
          });
        }
        andClauses.push({ spice_level: { $gte: s } });
      }
    }

    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({
        success: false,
        message: "Database temporarily unavailable. Check MongoDB Atlas connectivity and try again."
      });
    }

    const restFilter: Record<string, unknown> = { is_open: true };
    if (city !== undefined && city !== "") {
      if (typeof city !== "string") {
        return res.status(400).json({
          success: false,
          message: "city must be a string."
        });
      }
      if (city.trim() !== "") restFilter.city = city.trim();
    }
    if (cuisine !== undefined && cuisine !== "") {
      if (typeof cuisine !== "string") {
        return res.status(400).json({
          success: false,
          message: "cuisine must be a string."
        });
      }
      if (cuisine.trim() !== "") restFilter.cuisine = cuisine.trim();
    }

    const openRestaurants = await Restaurant.find(restFilter).maxTimeMS(5000).lean();

    if (openRestaurants.length === 0) {
      let otherCities: string[] = [];
      if (cuisine && String(cuisine).trim() !== "") {
        const others = await Restaurant.find({
          is_open: true,
          cuisine: String(cuisine).trim()
        })
          .select("city")
          .maxTimeMS(5000)
          .lean();
        const currentCity = String(city || "").trim().toLowerCase();
        otherCities = [
          ...new Set(
            others
              .map((r) => r.city)
              .filter((c) => c.toLowerCase() !== currentCity)
          )
        ].sort();
      }
      return res.status(200).json({
        success: true,
        count: 0,
        restaurants: [],
        dishes: [],
        other_cities_with_cuisine: otherCities
      });
    }

    const customerCoords = coordResult.status === "valid" ? coordResult.coords : null;
    const enrichedRestaurants = openRestaurants
      .map((plain) => {
        if (!customerCoords) return plain;
        const est = computeDeliveryEstimate({
          restaurantLat: plain.lat,
          restaurantLng: plain.lng,
          customerCoords,
          prepMinutes: DEFAULT_PREP_MINUTES
        });
        return est ? { ...plain, ...est } : plain;
      })
      .filter((r) => {
        if (maxDistResult.status === "valid") {
          const dist = (r as { distance_km?: number }).distance_km;
          if (typeof dist !== "number" || dist > maxDistResult.value) return false;
        }
        return true;
      });

    if (enrichedRestaurants.length === 0) {
      return res.status(200).json({
        success: true,
        count: 0,
        restaurants: [],
        dishes: [],
        other_cities_with_cuisine: []
      });
    }

    const restById = new Map(enrichedRestaurants.map((r) => [r.id, r]));
    const dishQuery: Record<string, unknown> = {
      restaurant_id: { $in: enrichedRestaurants.map((r) => r.id) }
    };
    if (andClauses.length > 0) {
      dishQuery.$and = andClauses;
    }

    const rawDishes = await Dish.find(dishQuery).maxTimeMS(5000).lean();

    const matchedRestaurantIds = new Set<string>();
    const enrichedDishes = [];

    for (const d of rawDishes) {
      const rest = restById.get(d.restaurant_id);
      if (!rest) continue;
      const eta = customerCoords
        ? computeDeliveryEstimate({
            restaurantLat: rest.lat,
            restaurantLng: rest.lng,
            customerCoords,
            prepMinutes: d.prep_minutes
          })
        : null;
      if (maxEtaResult.status === "valid") {
        if (!eta || typeof eta.estimated_eta_minutes !== "number" || eta.estimated_eta_minutes > maxEtaResult.value) {
          continue;
        }
      }
      matchedRestaurantIds.add(rest.id);
      enrichedDishes.push({
        ...d,
        restaurantName: rest.name,
        cuisine: rest.cuisine,
        ...(eta || {})
      });
    }

    const matchingRestaurants = enrichedRestaurants.filter((r) =>
      matchedRestaurantIds.has(r.id)
    );

    return res.status(200).json({
      success: true,
      count: enrichedDishes.length,
      restaurants: matchingRestaurants,
      dishes: enrichedDishes,
      other_cities_with_cuisine: []
    });
  } catch (error) {
    console.error("Dish search error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to search dishes"
    });
  }
});

// GET /api/dishes/:dishId — authoritative single-dish lookup with parent restaurant metadata.
// Placed after /search so /api/dishes/search is never shadowed.
router.get("/:dishId", async (req, res) => {
  try {
    const rawId = typeof req.params.dishId === "string" ? req.params.dishId.trim() : "";
    if (!rawId || rawId.length > 64 || !/^[A-Za-z0-9_-]+$/.test(rawId)) {
      return res.status(400).json({
        success: false,
        message: "A valid dish ID is required."
      });
    }

    const normalizedId = rawId.toUpperCase();
    const dish =
      (await Dish.findOne({ id: normalizedId }).maxTimeMS(5000).lean()) ||
      (normalizedId !== rawId
        ? await Dish.findOne({ id: rawId }).maxTimeMS(5000).lean()
        : null);

    if (!dish) {
      return res.status(404).json({
        success: false,
        message: "Dish not found"
      });
    }

    const restaurant = await Restaurant.findOne({ id: dish.restaurant_id })
      .maxTimeMS(5000)
      .lean();

    return res.status(200).json({
      success: true,
      dish: {
        ...dish,
        ...(restaurant
          ? {
              restaurantName: restaurant.name,
              cuisine: restaurant.cuisine,
              is_open: restaurant.is_open
            }
          : {})
      },
      restaurant: restaurant || null
    });
  } catch (error) {
    console.error("Dish lookup error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to load dish details"
    });
  }
});

export default router;
