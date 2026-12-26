// Centralized dish-to-image mapping generated from data/dishes.json.
// Real Wikimedia Commons food photographs stored locally as WebP (see public/images/dishes/ATTRIBUTION.md).

export const FALLBACK_DISH_IMAGE = "/images/dishes/fallback-dish.svg";

export function normalizeDishBaseName(name?: string): string {
  if (!name) return "";
  return name
    .replace(/\s*\((?:Regular|Large|Small|Medium|Special|Combo)\)\s*$/i, "")
    .replace(/\s+(?:Regular|Large|Special|Combo)\s*$/i, "")
    .trim();
}

export const DISH_IMAGE_MAP: Record<string, string> = {
  "Aloo Paratha": "/images/dishes/aloo-paratha.webp",
  "Bhel Puri": "/images/dishes/bhel-puri.webp",
  "Butter Chicken": "/images/dishes/butter-chicken.webp",
  "Chettinad Chicken": "/images/dishes/chettinad-chicken.webp",
  "Chicken Kathi Roll": "/images/dishes/chicken-kathi-roll.webp",
  "Chilli Paneer": "/images/dishes/chilli-paneer.webp",
  "Chocolate Brownie": "/images/dishes/chocolate-brownie.webp",
  "Chole Bhature": "/images/dishes/chole-bhature.webp",
  "Crab Masala": "/images/dishes/crab-masala.webp",
  "Dabeli": "/images/dishes/dabeli.webp",
  "Dal Makhani": "/images/dishes/dal-makhani.webp",
  "Egg Biryani": "/images/dishes/egg-biryani.webp",
  "Egg Fried Rice": "/images/dishes/egg-fried-rice.webp",
  "Fish Fry": "/images/dishes/fish-fry.webp",
  "Fruit Custard": "/images/dishes/fruit-custard.webp",
  "Grilled Chicken Bowl": "/images/dishes/grilled-chicken-bowl.webp",
  "Gulab Jamun": "/images/dishes/gulab-jamun.webp",
  "Hyderabadi Chicken Biryani": "/images/dishes/hyderabadi-chicken-biryani.webp",
  "Idli Sambar": "/images/dishes/idli-sambar.webp",
  "Jeera Rice": "/images/dishes/jeera-rice.webp",
  "Kadai Paneer": "/images/dishes/kadai-paneer.webp",
  "Kung Pao Chicken": "/images/dishes/kung-pao-chicken.webp",
  "Lemon Rice": "/images/dishes/lemon-rice.webp",
  "Masala Dosa": "/images/dishes/masala-dosa.webp",
  "Medu Vada": "/images/dishes/medu-vada.webp",
  "Millet Khichdi": "/images/dishes/millet-khichdi.webp",
  "Mutton Biryani": "/images/dishes/mutton-biryani.webp",
  "Mysore Masala Dosa": "/images/dishes/mysore-masala-dosa.webp",
  "Paneer Biryani": "/images/dishes/paneer-biryani.webp",
  "Paneer Butter Masala": "/images/dishes/paneer-butter-masala.webp",
  "Paneer Tikka Salad": "/images/dishes/paneer-tikka-salad.webp",
  "Pani Puri": "/images/dishes/pani-puri.webp",
  "Pav Bhaji": "/images/dishes/pav-bhaji.webp",
  "Peanut Chikki": "/images/dishes/peanut-chikki.webp",
  "Prawn Curry": "/images/dishes/prawn-curry.webp",
  "Quinoa Salad": "/images/dishes/quinoa-salad.webp",
  "Rasmalai": "/images/dishes/rasmalai.webp",
  "Rava Upma": "/images/dishes/rava-upma.webp",
  "Rogan Josh": "/images/dishes/rogan-josh.webp",
  "Schezwan Fried Rice": "/images/dishes/schezwan-fried-rice.webp",
  "Sprouts Chaat": "/images/dishes/sprouts-chaat.webp",
  "Vada Pav": "/images/dishes/vada-pav.webp",
  "Veg Dum Biryani": "/images/dishes/veg-dum-biryani.webp",
  "Veg Hakka Noodles": "/images/dishes/veg-hakka-noodles.webp",
  "Veg Manchurian": "/images/dishes/veg-manchurian.webp",
  "Veg Thali (Coastal)": "/images/dishes/veg-thali-coastal.webp",
};

const LOWER_DISH_IMAGE_MAP: Record<string, string> = Object.fromEntries(
  Object.entries(DISH_IMAGE_MAP).map(([k, v]) => [k.toLowerCase(), v])
);

export function getMappedDishImage(name?: string): string {
  const base = normalizeDishBaseName(name);
  if (!base) return FALLBACK_DISH_IMAGE;
  return DISH_IMAGE_MAP[base] || LOWER_DISH_IMAGE_MAP[base.toLowerCase()] || FALLBACK_DISH_IMAGE;
}
