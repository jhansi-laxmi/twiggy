
import express from "express";
import mongoose from "mongoose";
import { Restaurant } from "../models/Restaurant";
import {
  DEFAULT_PREP_MINUTES,
  computeDeliveryEstimate,
  parseOptionalCoordinates,
  parseOptionalPositiveNumber
} from "../utils/deliveryEta";

const router = express.Router();

function parseOptionalRating(
  raw: unknown,
  label: string
): { status: "absent" } | { status: "invalid"; message: string } | { status: "valid"; value: number } {
  if (raw === undefined || raw === "") return { status: "absent" };
  if (typeof raw !== "string") {
    return { status: "invalid", message: `${label} must be a number between 0 and 5.` };
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 5) {
    return { status: "invalid", message: `${label} must be a number between 0 and 5.` };
  }
  return { status: "valid", value: n };
}

// GET all restaurants (optionally filtered by city, cuisine, rating, open status & customer coordinates)
router.get("/", async (req, res) => {
  try {
    const {
      city,
      cuisine,
      lat,
      lng,
      customer_lat,
      customer_lng,
      max_distance_km,
      max_eta_minutes,
      min_rating,
      min_rating_gt,
      max_rating,
      max_rating_lt,
      exact_rating,
      is_open,
      sort
    } = req.query;

    const minRatingRes = parseOptionalRating(min_rating, "min_rating");
    const minRatingGtRes = parseOptionalRating(min_rating_gt, "min_rating_gt");
    const maxRatingRes = parseOptionalRating(max_rating, "max_rating");
    const maxRatingLtRes = parseOptionalRating(max_rating_lt, "max_rating_lt");
    const exactRatingRes = parseOptionalRating(exact_rating, "exact_rating");
    for (const check of [minRatingRes, minRatingGtRes, maxRatingRes, maxRatingLtRes, exactRatingRes]) {
      if (check.status === "invalid") {
        return res.status(400).json({ success: false, message: check.message });
      }
    }

    if (is_open !== undefined && is_open !== "" && is_open !== "true" && is_open !== "false") {
      return res.status(400).json({
        success: false,
        message: "is_open must be 'true' or 'false'."
      });
    }

    if (sort !== undefined && sort !== "" && sort !== "rating_desc") {
      return res.status(400).json({
        success: false,
        message: "sort must be 'rating_desc'."
      });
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

    const filter: Record<string, unknown> = {};

    if (city !== undefined && city !== "") {
      if (typeof city !== "string") {
        return res.status(400).json({
          success: false,
          message: "city must be a string."
        });
      }
      filter.city = city.trim();
    }

    if (cuisine !== undefined && cuisine !== "") {
      if (typeof cuisine !== "string") {
        return res.status(400).json({
          success: false,
          message: "cuisine must be a string."
        });
      }
      filter.cuisine = cuisine.trim();
    }

    if (is_open === "true") filter.is_open = true;
    else if (is_open === "false") filter.is_open = false;

    const ratingCond: Record<string, number> = {};
    if (exactRatingRes.status === "valid") {
      ratingCond.$gte = exactRatingRes.value - 1e-6;
      ratingCond.$lte = exactRatingRes.value + 1e-6;
    } else {
      if (minRatingRes.status === "valid") ratingCond.$gte = minRatingRes.value;
      if (minRatingGtRes.status === "valid") ratingCond.$gt = minRatingGtRes.value;
      if (maxRatingRes.status === "valid") ratingCond.$lte = maxRatingRes.value;
      if (maxRatingLtRes.status === "valid") ratingCond.$lt = maxRatingLtRes.value;
    }
    if (Object.keys(ratingCond).length > 0) {
      filter.rating = ratingCond;
    }

    let query = Restaurant.find(filter).maxTimeMS(5000);
    if (sort === "rating_desc") {
      query = query.sort({ rating: -1, name: 1 });
    }
    const restaurants = await query.lean();

    if (coordResult.status !== "valid") {
      return res.status(200).json({
        success: true,
        count: restaurants.length,
        restaurants
      });
    }

    const customerCoords = coordResult.coords;
    const enriched = restaurants
      .map((plain) => {
        const estimate = computeDeliveryEstimate({
          restaurantLat: plain.lat,
          restaurantLng: plain.lng,
          customerCoords,
          prepMinutes: DEFAULT_PREP_MINUTES
        });
        return estimate ? { ...plain, ...estimate } : plain;
      })
      .filter((r) => {
        const dist = (r as { distance_km?: number }).distance_km;
        const eta = (r as { estimated_eta_minutes?: number }).estimated_eta_minutes;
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
      count: enriched.length,
      customer_coords: customerCoords,
      restaurants: enriched
    });
  } catch (error) {
    console.error("Restaurant fetch error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch restaurants"
    });
  }
});

export default router;
