import mongoose, { Schema, type Document } from "mongoose";

export const SUPPORTED_DIETS = ["veg", "nonveg", "jain", "eggetarian"] as const;
export type DietPreference = (typeof SUPPORTED_DIETS)[number];

export type AllergenClassification = "allergy" | "preference";

export interface FavoriteFood {
  dish_id?: string | null;
  restaurant_id?: string | null;
  name: string;
  saved_at?: string;
}

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  address: string;
  city: string;
  delivery_lat?: number | null;
  delivery_lng?: number | null;
  diet: DietPreference;
  allergens: string[];
  allergen_classifications?: Record<string, AllergenClassification>;
  budget: number;
  favorite_food?: FavoriteFood | null;
  is_eval: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface IUser extends Document {
  name: string;
  email: string;
  password_hash: string;
  address: string;
  city: string;
  delivery_lat?: number | null;
  delivery_lng?: number | null;
  diet: DietPreference;
  allergens: string[];
  allergen_classifications?: Record<string, AllergenClassification>;
  budget: number;
  favorite_food?: FavoriteFood | null;
  is_eval: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

const userSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
      index: true
    },
    // Never returned by default queries unless explicitly selected during login.
    password_hash: { type: String, required: true, select: false },
    address: { type: String, default: "", trim: true, maxlength: 500 },
    city: { type: String, default: "Bengaluru", trim: true, maxlength: 80 },
    delivery_lat: { type: Number, default: null, min: -90, max: 90 },
    delivery_lng: { type: Number, default: null, min: -180, max: 180 },
    diet: {
      type: String,
      enum: SUPPORTED_DIETS,
      default: "veg",
      required: true
    },
    allergens: { type: [String], default: [] },
    allergen_classifications: { type: Schema.Types.Mixed, default: {} },
    budget: { type: Number, default: 500, min: 1 },
    favorite_food: { type: Schema.Types.Mixed, default: null },
    is_eval: { type: Boolean, default: false, index: true }
  },
  { timestamps: true }
);

function normalizeClassificationsPlain(
  raw: unknown
): Record<string, AllergenClassification> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const entries =
    raw instanceof Map
      ? [...raw.entries()]
      : Object.entries(raw as Record<string, unknown>);
  const out: Record<string, AllergenClassification> = {};
  for (const [k, v] of entries) {
    const key = String(k).trim().toLowerCase();
    if (!key) continue;
    if (v === "allergy" || v === "preference") {
      out[key] = v;
    }
  }
  return out;
}

export function toPublicUser(user: IUser | (Record<string, unknown> & { _id?: unknown })): PublicUser {
  const plain = typeof (user as IUser).toObject === "function"
    ? (user as IUser).toObject()
    : (user as Record<string, unknown>);
  return {
    id: String(plain._id ?? plain.id ?? ""),
    name: String(plain.name ?? ""),
    email: String(plain.email ?? ""),
    address: String(plain.address ?? ""),
    city: String(plain.city ?? ""),
    delivery_lat:
      typeof plain.delivery_lat === "number" &&
      Number.isFinite(plain.delivery_lat) &&
      plain.delivery_lat >= -90 &&
      plain.delivery_lat <= 90
        ? plain.delivery_lat
        : null,
    delivery_lng:
      typeof plain.delivery_lng === "number" &&
      Number.isFinite(plain.delivery_lng) &&
      plain.delivery_lng >= -180 &&
      plain.delivery_lng <= 180
        ? plain.delivery_lng
        : null,
    diet: (SUPPORTED_DIETS.includes(plain.diet as DietPreference)
      ? plain.diet
      : "veg") as DietPreference,
    allergens: Array.isArray(plain.allergens)
      ? plain.allergens.map((a: unknown) => String(a))
      : [],
    allergen_classifications: normalizeClassificationsPlain(plain.allergen_classifications),
    budget: typeof plain.budget === "number" && Number.isFinite(plain.budget)
      ? plain.budget
      : 500,
    favorite_food:
      plain.favorite_food &&
      typeof plain.favorite_food === "object" &&
      typeof (plain.favorite_food as { name?: unknown }).name === "string" &&
      (plain.favorite_food as { name: string }).name.trim()
        ? {
            name: (plain.favorite_food as { name: string }).name.trim(),
            dish_id: (plain.favorite_food as { dish_id?: string | null }).dish_id || null,
            restaurant_id:
              (plain.favorite_food as { restaurant_id?: string | null }).restaurant_id || null,
            ...((plain.favorite_food as { saved_at?: string }).saved_at
              ? { saved_at: String((plain.favorite_food as { saved_at?: string }).saved_at) }
              : {})
          }
        : null,
    is_eval: Boolean(plain.is_eval),
    ...(plain.createdAt instanceof Date ? { createdAt: plain.createdAt.toISOString() } : {}),
    ...(plain.updatedAt instanceof Date ? { updatedAt: plain.updatedAt.toISOString() } : {})
  };
}

export const User = mongoose.model<IUser>("User", userSchema);
