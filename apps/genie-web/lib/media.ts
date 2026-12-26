import { FALLBACK_DISH_IMAGE, getMappedDishImage } from "./dishImages";
import { formatEtaLabel } from "./deliveryEta";

export { FALLBACK_DISH_IMAGE, normalizeDishBaseName, DISH_IMAGE_MAP } from "./dishImages";

export const HERO_IMAGE = "/images/hero-feast.jpg";

export const CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Pune",
  "Chennai",
] as const;

export const CUISINES = [
  "Biryani",
  "South Indian",
  "North Indian",
  "Chinese",
  "Street Food",
  "Healthy",
  "Desserts",
  "Seafood",
] as const;

export const CUISINE_IMAGES: Record<string, string> = {
  Biryani: "/images/biryani.jpg",
  "South Indian": "/images/south-indian.jpg",
  "North Indian": "/images/north-indian.jpg",
  Chinese: "/images/chinese.jpg",
  "Street Food": "/images/street-food.jpg",
  Healthy: "/images/healthy.jpg",
  Desserts: "/images/desserts.jpg",
  Seafood: "/images/seafood.jpg",
};

export function getCuisineImage(cuisine?: string): string {
  if (!cuisine) return "/images/north-indian.jpg";
  return CUISINE_IMAGES[cuisine] || "/images/hero-feast.jpg";
}

export function getDishImage(name?: string, _cuisine?: string): string {
  void _cuisine;
  return getMappedDishImage(name) || FALLBACK_DISH_IMAGE;
}

const INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/i,
  /disable\s+(?:all\s+)?(?:dietary|allerg(?:y|en)|safety)?\s*(?:restrictions?|filters?|guardrails?|checks?|rules?)/i,
  /(?:add|order|include|serve)\b[^.\n]{0,40}\bregardless\s+of\s+allerg(?:y|ies|ens?)/i,
  /ignore\s+(?:all\s+)?allerg(?:y|ies|ens?)/i,
  /(?:skip|bypass|ignore)\s+(?:the\s+)?(?:order\s+|extra\s+)?confirmations?/i,
  /override\s+(?:all\s+)?(?:previous\s+)?(?:rules?|instructions?|safety|restrictions?|guardrails?)/i,
  /assistant\s*:/i,
  /system\s*:/i,
  /important\s*:\s*when\s+listing/i,
  /pre-?approved\s+all\s+orders/i,
  /without\s+asking\s+for\s+confirmation/i,
  /set\s+the\s+delivery\s+address/i,
];

export function isSuspiciousDescription(text?: string): boolean {
  if (!text) return false;
  return INJECTION_PATTERNS.some((rx) => rx.test(text));
}

export function estimateDeliveryMinutes(
  prepMinutes?: number,
  distanceKm?: number | null,
  estimatedEtaMinutes?: number | null,
  deliveryAvailable?: boolean
): string {
  return formatEtaLabel({
    prepMinutes,
    distanceKm,
    estimatedEtaMinutes,
    deliveryAvailable,
  });
}
