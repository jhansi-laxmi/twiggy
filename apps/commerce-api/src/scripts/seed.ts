
import dotenv from "dotenv";
import path from "node:path";
import fs from "node:fs";

import { connectDB } from "../config/database";
import { Restaurant } from "../models/Restaurant";
import { Dish } from "../models/Dish";

// Load environment variables
dotenv.config({
  path: path.resolve(__dirname, "../../.env")
});

async function seedDatabase() {
  try {
    console.log("Connecting to MongoDB...");
    await connectDB();

    const restaurantsPath = path.resolve(
      __dirname,
      "../../../../data/restaurants.json"
    );

    const dishesPath = path.resolve(
      __dirname,
      "../../../../data/dishes.json"
    );

    const restaurants = JSON.parse(
      fs.readFileSync(restaurantsPath, "utf-8")
    );

    const dishes = JSON.parse(
      fs.readFileSync(dishesPath, "utf-8")
    );

    console.log(`Found ${restaurants.length} restaurants`);
    console.log(`Found ${dishes.length} dishes`);

    await Restaurant.deleteMany({});
    await Dish.deleteMany({});

    await Restaurant.insertMany(restaurants);
    await Dish.insertMany(dishes);

    console.log("Dataset imported successfully!");
    console.log("Restaurants:", restaurants.length);
    console.log("Dishes:", dishes.length);

    process.exit(0);
  } catch (error) {
    console.error("Dataset import failed:", error);
    process.exit(1);
  }
}

seedDatabase();
