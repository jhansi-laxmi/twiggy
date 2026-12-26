import fs from "node:fs";
import path from "node:path";
import { CITIES, CUISINES } from "./media";
import { DATASET_DISH_WORDS, damerauLevenshtein, normalizeUserQuery } from "./spellCorrect";

export interface CatalogVocabSnapshot {
  cities: string[];
  cuisines: string[];
  dishWords: string[];
  baseDishNames: string[];
  dishCount: number;
  restaurantCount: number;
  source: "dataset_json" | "static_fallback";
}

interface RawRestaurant {
  id?: string;
  name?: string;
  city?: string;
  cuisine?: string;
}

interface RawDish {
  id?: string;
  name?: string;
  restaurant_id?: string;
  price?: number;
}

interface CachedCatalog {
  vocab: CatalogVocabSnapshot;
  mtimeKey: string;
  loadedAt: number;
}

const CACHE_TTL_MS = 60_000;
let cachedCatalog: CachedCatalog | null = null;

function stripVariantSuffix(name: string): string {
  return name
    .replace(/\s*\((?:Regular|Large|Special|Combo|Coastal)\)\s*$/i, "")
    .trim();
}

function findDatasetDir(): string | null {
  const candidates = [
    path.resolve(process.cwd(), "../../data"),
    path.resolve(process.cwd(), "data"),
    path.resolve("C:/jhansi laxmi/Twiggy/data"),
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "restaurants.json")) &&
      fs.existsSync(path.join(dir, "dishes.json"))
    ) {
      return dir;
    }
  }
  return null;
}

function buildStaticFallback(): CatalogVocabSnapshot {
  return {
    cities: [...CITIES],
    cuisines: [...CUISINES],
    dishWords: [...DATASET_DISH_WORDS].sort(),
    baseDishNames: [],
    dishCount: 0,
    restaurantCount: 0,
    source: "static_fallback",
  };
}

/**
 * Dynamically loads and caches canonical vocabulary from the real Twiggy dataset
 * (`data/restaurants.json` and `data/dishes.json`). Never invents dishes or prices.
 */
export function getDatasetVocab(): CatalogVocabSnapshot {
  const now = Date.now();
  if (cachedCatalog && now - cachedCatalog.loadedAt < CACHE_TTL_MS) {
    return cachedCatalog.vocab;
  }

  try {
    const dir = findDatasetDir();
    if (!dir) {
      const fb = buildStaticFallback();
      cachedCatalog = { vocab: fb, mtimeKey: "fallback", loadedAt: now };
      return fb;
    }

    const restPath = path.join(dir, "restaurants.json");
    const dishPath = path.join(dir, "dishes.json");
    const rStat = fs.statSync(restPath);
    const dStat = fs.statSync(dishPath);
    const mtimeKey = `${rStat.mtimeMs}:${dStat.mtimeMs}`;

    if (cachedCatalog && cachedCatalog.mtimeKey === mtimeKey) {
      cachedCatalog.loadedAt = now;
      return cachedCatalog.vocab;
    }

    const restaurants = JSON.parse(fs.readFileSync(restPath, "utf8")) as RawRestaurant[];
    const dishes = JSON.parse(fs.readFileSync(dishPath, "utf8")) as RawDish[];

    const citySet = new Set<string>();
    const cuisineSet = new Set<string>();
    for (const r of restaurants) {
      if (typeof r.city === "string" && r.city.trim()) citySet.add(r.city.trim());
      if (typeof r.cuisine === "string" && r.cuisine.trim()) cuisineSet.add(r.cuisine.trim());
    }

    const dishWordSet = new Set<string>();
    const baseDishSet = new Set<string>();
    for (const d of dishes) {
      if (typeof d.name !== "string" || !d.name.trim()) continue;
      const base = stripVariantSuffix(d.name);
      if (base) baseDishSet.add(base);
      const tokens = d.name
        .toLowerCase()
        .replace(/[^a-z\s]/g, " ")
        .split(/\s+/)
        .filter((t) => t.length >= 2);
      for (const tok of tokens) dishWordSet.add(tok);
    }

    const vocab: CatalogVocabSnapshot = {
      cities: citySet.size ? [...citySet].sort() : [...CITIES],
      cuisines: cuisineSet.size ? [...cuisineSet].sort() : [...CUISINES],
      dishWords: dishWordSet.size ? [...dishWordSet].sort() : [...DATASET_DISH_WORDS].sort(),
      baseDishNames: [...baseDishSet].sort(),
      dishCount: dishes.length,
      restaurantCount: restaurants.length,
      source: "dataset_json",
    };

    cachedCatalog = { vocab, mtimeKey, loadedAt: now };
    return vocab;
  } catch {
    const fb = buildStaticFallback();
    cachedCatalog = { vocab: fb, mtimeKey: "fallback_err", loadedAt: now };
    return fb;
  }
}

export function clearDatasetVocabCache(): void {
  cachedCatalog = null;
}

/**
 * Matches a user-supplied dish phrase against real dataset base dish names
 * (exact -> substring -> conservative Damerau-Levenshtein fuzzy match).
 * Never invents dish names outside the real catalogue.
 */
export function findCatalogDishMatches(
  rawQuery: string,
  limit = 5
): { exact?: string; matches: string[] } {
  const clean = String(rawQuery || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return { matches: [] };

  const vocab = getDatasetVocab();
  const baseNames = vocab.baseDishNames;
  if (!baseNames.length) return { matches: [] };

  const spellNorm = normalizeUserQuery(clean, {
    cities: vocab.cities,
    cuisines: vocab.cuisines,
    dishWords: vocab.dishWords,
  }).normalized
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  for (const probe of spellNorm && spellNorm !== clean ? [clean, spellNorm] : [clean]) {
    const exact = baseNames.find((n) => n.toLowerCase() === probe);
    if (exact) return { exact, matches: [exact] };

    const substrMatches = baseNames.filter(
      (n) => n.toLowerCase().includes(probe) || probe.includes(n.toLowerCase())
    );
    if (substrMatches.length > 0) {
      return { matches: substrMatches.slice(0, limit) };
    }
  }

  const probe = spellNorm || clean;
  // Conservative fuzzy match on full base name for small typos (e.g. "quino salad").
  const maxDist = probe.length <= 6 ? 1 : 2;
  const scored: Array<{ name: string; dist: number }> = [];
  for (const name of baseNames) {
    const low = name.toLowerCase();
    if (Math.abs(low.length - probe.length) > maxDist) continue;
    const dist = damerauLevenshtein(probe, low);
    if (dist <= maxDist) {
      scored.push({ name, dist });
    }
  }
  scored.sort((a, b) => a.dist - b.dist || a.name.localeCompare(b.name));
  return { matches: scored.slice(0, limit).map((s) => s.name) };
}
