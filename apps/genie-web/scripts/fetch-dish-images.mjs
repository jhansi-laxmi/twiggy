import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sharp = require("sharp");

const USER_AGENT = "TwiggyFoodApp/1.0 (https://github.com/twiggy-local; educational-hackathon-project)";
const COMMONS_API = "https://commons.wikimedia.org/w/api.php";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT_DIR = path.join(ROOT, "public", "images", "dishes");
const ATTR_PATH = path.join(OUT_DIR, "attribution.json");
const DATA_PATH = path.resolve(ROOT, "..", "..", "data", "dishes.json");

// Curated search queries & required keywords so unrelated photos are strictly rejected
const DISH_QUERIES = {
  "Aloo Paratha": { q: "Aloo Paratha", must: ["paratha"] },
  "Bhel Puri": { q: "Bhel Puri", must: ["bhel"] },
  "Butter Chicken": { q: "Butter Chicken", must: ["butter chicken", "murgh makhani", "makhani"] },
  "Chettinad Chicken": { q: "Chicken Chettinad", must: ["chettinad"] },
  "Chicken Kathi Roll": { q: "Kathi roll", must: ["kathi", "kati", "roll"] },
  "Chilli Paneer": { q: "Chilli Paneer", must: ["chilli paneer", "chili paneer", "paneer"] },
  "Chocolate Brownie": { q: "Chocolate brownie", must: ["brownie"] },
  "Chole Bhature": { q: "Chole Bhature", must: ["chole", "bhature", "chhole", "bhatura"] },
  "Crab Masala": { q: "Crab curry", must: ["crab"] },
  "Dabeli": { q: "Dabeli", must: ["dabeli"] },
  "Dal Makhani": { q: "Dal Makhani", must: ["dal makhani", "makhani", "dal"] },
  "Egg Biryani": { q: "Egg Biryani", must: ["egg biryani", "biryani"] },
  "Egg Fried Rice": { q: "Egg fried rice", must: ["fried rice"] },
  "Fish Fry": { q: "Indian fish fry", must: ["fish fry", "fried fish", "fish"] },
  "Fruit Custard": { q: "Fruit custard", must: ["custard"] },
  "Grilled Chicken Bowl": { q: "Grilled chicken salad", must: ["chicken", "salad", "grilled"] },
  "Gulab Jamun": { q: "Gulab jamun", must: ["gulab jamun", "gulab"] },
  "Hyderabadi Chicken Biryani": { q: "Hyderabadi Chicken Biryani", must: ["hyderabadi", "biryani"] },
  "Idli Sambar": { q: "Idli sambar", must: ["idli"] },
  "Jeera Rice": { q: "Jeera rice", must: ["jeera rice", "jeera", "cumin rice"] },
  "Kadai Paneer": { q: "Kadai paneer", must: ["kadai", "kadhai", "karahi", "paneer"] },
  "Kung Pao Chicken": { q: "Kung Pao chicken", must: ["kung pao", "gongbao"] },
  "Lemon Rice": { q: "Lemon rice India", must: ["lemon rice", "chitranna"] },
  "Masala Dosa": { q: "Masala dosa", must: ["masala dosa", "dosa"] },
  "Medu Vada": { q: "Medu vada", must: ["medu vada", "vada"] },
  "Millet Khichdi": { q: "Khichdi", must: ["khichdi", "khichri"] },
  "Mutton Biryani": { q: "Mutton biryani", must: ["mutton biryani", "lamb biryani", "goat biryani", "biryani"] },
  "Mysore Masala Dosa": { q: "Mysore masala dosa", must: ["mysore", "masala dosa"] },
  "Paneer Biryani": { q: "Paneer biryani", must: ["paneer biryani", "biryani"] },
  "Paneer Butter Masala": { q: "Paneer butter masala", must: ["paneer butter", "paneer makhani", "butter paneer", "paneer"] },
  "Paneer Tikka Salad": { q: "Paneer tikka", must: ["paneer tikka", "tikka"] },
  "Pani Puri": { q: "Pani puri", must: ["pani puri", "panipuri", "golgappa", "gol gappa", "puchka"] },
  "Pav Bhaji": { q: "Pav bhaji", must: ["pav bhaji"] },
  "Peanut Chikki": { q: "Peanut chikki", must: ["chikki"] },
  "Prawn Curry": { q: "Prawn curry", must: ["prawn", "shrimp"] },
  "Quinoa Salad": { q: "Quinoa salad", must: ["quinoa"] },
  "Rasmalai": { q: "Rasmalai", must: ["rasmalai", "ras malai"] },
  "Rava Upma": { q: "Upma", must: ["upma", "uppittu"] },
  "Rogan Josh": { q: "Rogan josh", must: ["rogan josh"] },
  "Schezwan Fried Rice": { q: "Schezwan fried rice", must: ["schezwan", "szechuan", "fried rice"] },
  "Sprouts Chaat": { q: "Sprouts chaat", must: ["sprout", "chaat"] },
  "Vada Pav": { q: "Vada pav", must: ["vada pav", "wada pav"] },
  "Veg Dum Biryani": { q: "Vegetable biryani", must: ["veg", "vegetable", "biryani"] },
  "Veg Hakka Noodles": { q: "Hakka noodles", must: ["hakka", "noodle"] },
  "Veg Manchurian": { q: "Veg manchurian", must: ["manchurian"] },
  "Veg Thali (Coastal)": { q: "South Indian thali", must: ["thali"] },
};

const BANNED_TITLE_WORDS = [
  "logo", "icon", "map", "flag", "diagram", "stamp", "coin", "poster",
  "menu", "sign", "shop", "restaurant", "building", "stall", "vendor",
  "person", "chef", "cooking", "making", "recipe", "ingredient", "raw ",
  "cartoon", "drawing", "sketch", "painting", "book", "label", "package",
  "packet", "box", "wrapper", "ad ", "advertisement", "statue", "street view",
  "storefront", "facade", "market", "grocery", "supermarket",
  "spices", "seasoning", "outlay", "collage", "infographic",
];

const FREE_LICENSE_RX = /(cc0|public domain|cc[- ]by(?:[- ]sa)?[- ]*[1-4](?:\.\d)?|pd[- ])/i;

export function normalizeDishBaseName(name) {
  return String(name || "")
    .replace(/\s*\((?:Regular|Large|Small|Medium|Special|Combo)\)\s*$/i, "")
    .replace(/\s+(?:Regular|Large|Special|Combo)\s*$/i, "")
    .trim();
}

export function slugifyDish(baseName) {
  return baseName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function stripHtml(s) {
  return String(s || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function fetchImageInfoForTitles(titles) {
  if (!titles.length) return [];
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    titles: titles.slice(0, 40).join("|"),
    prop: "imageinfo",
    iiprop: "url|size|mime|extmetadata",
    iiurlwidth: "960",
  });
  const data = await fetchJson(`${COMMONS_API}?${params.toString()}`);
  const pages = Object.values(data?.query?.pages || {});
  return pages
    .map((p) => {
      const info = p.imageinfo?.[0];
      if (!info) return null;
      const meta = info.extmetadata || {};
      return {
        pageid: p.pageid,
        title: String(p.title || ""),
        mime: String(info.mime || ""),
        width: Number(info.width || 0),
        height: Number(info.height || 0),
        thumbUrl: info.thumburl || info.url,
        originalUrl: info.url,
        descriptionUrl: info.descriptionurl || "",
        license: stripHtml(meta.LicenseShortName?.value || ""),
        licenseUrl: stripHtml(meta.LicenseUrl?.value || ""),
        author: stripHtml(meta.Artist?.value || meta.Credit?.value || "Wikimedia Commons contributor"),
        description: stripHtml(meta.ImageDescription?.value || ""),
        categories: stripHtml(meta.Categories?.value || ""),
      };
    })
    .filter(Boolean);
}

async function fetchWikipediaLeadTitle(dishQuery) {
  try {
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      titles: dishQuery,
      redirects: "1",
      prop: "pageimages",
      piprop: "name",
    });
    const data = await fetchJson(`https://en.wikipedia.org/w/api.php?${params.toString()}`);
    const page = Object.values(data?.query?.pages || {})[0];
    if (page?.pageimage) {
      return `File:${page.pageimage}`;
    }
  } catch {
    // ignore optional Wikipedia lookup error
  }
  return null;
}

async function searchCandidates(query) {
  const titleSet = new Set();

  // 1. Wikipedia lead image (high precision for dish photography)
  const wikiFile = await fetchWikipediaLeadTitle(query);
  if (wikiFile) titleSet.add(wikiFile);

  // 2. Wikimedia Commons list=search (more reliable than generator=search)
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    list: "search",
    srnamespace: "6",
    srsearch: query,
    srlimit: "25",
  });
  const data = await fetchJson(`${COMMONS_API}?${params.toString()}`);
  for (const hit of data?.query?.search || []) {
    if (hit.title) titleSet.add(hit.title);
  }

  const allInfos = await fetchImageInfoForTitles([...titleSet]);
  // Give a small bonus flag to the Wikipedia lead photo
  return allInfos.map((info) => ({
    ...info,
    isWikiLead: Boolean(wikiFile && info.title.replace(/_/g, " ").toLowerCase() === wikiFile.replace(/_/g, " ").toLowerCase()),
  }));
}

function scoreCandidate(cand, baseName, spec, usedUrls, skipTitles) {
  if (usedUrls.has(cand.originalUrl)) return -1;
  if (skipTitles.has(cand.title)) return -1;
  if (!/^image\/(jpeg|webp|png)$/.test(cand.mime)) return -1;
  if (cand.width < 500 || cand.height < 350) return -1;
  const ratio = cand.width / cand.height;
  if (ratio < 0.7 || ratio > 2.2) return -1; // avoid extreme banners or tall strips
  if (!FREE_LICENSE_RX.test(cand.license)) return -1;

  const titleLow = cand.title.toLowerCase();
  const descLow = cand.description.toLowerCase();
  const combined = `${titleLow} ${descLow}`;

  if (BANNED_TITLE_WORDS.some((w) => titleLow.includes(w))) return -1;

  // Strongly require dish keyword in title or description
  const titleHits = spec.must.filter((k) => titleLow.includes(k)).length;
  const anyHits = spec.must.filter((k) => combined.includes(k)).length;
  if (anyHits === 0) return -1;

  let score = cand.isWikiLead ? 25 : 0;
  score += titleHits * 30;
  score += anyHits * 10;

  // Bonus for matching words of the exact base name in the title
  const baseWords = baseName.toLowerCase().replace(/[^a-z0-9\s]/g, "").split(/\s+/).filter((w) => w.length > 2);
  for (const w of baseWords) {
    if (titleLow.includes(w)) score += 15;
  }

  // Prefer landscape/near-square food photography
  if (ratio >= 1.1 && ratio <= 1.7) score += 20;
  if (cand.mime === "image/jpeg") score += 10;
  if (cand.width >= 900 && cand.height >= 600) score += 10;

  // Penalize overly generic/non-exact dish mismatches when searching specific variants
  if (baseName === "Paneer Biryani" && /chicken|mutton|egg/.test(titleLow)) return -1;
  if (baseName === "Veg Dum Biryani" && /chicken|mutton|egg|prawn|fish/.test(titleLow)) return -1;
  if (baseName === "Egg Biryani" && /chicken|mutton|paneer/.test(titleLow)) return -1;
  if (baseName === "Mutton Biryani" && /chicken|egg|paneer|veg/.test(titleLow)) return -1;
  if (baseName === "Hyderabadi Chicken Biryani" && /mutton|egg|paneer|veg/.test(titleLow)) return -1;
  if (baseName === "Egg Fried Rice" && /chicken|shrimp|prawn|beef|pork/.test(titleLow)) return -1;
  if (baseName === "Schezwan Fried Rice" && /chicken|shrimp|prawn|beef|pork/.test(titleLow)) return -1;
  if (baseName === "Veg Hakka Noodles" && /chicken|shrimp|prawn|beef|pork/.test(titleLow)) return -1;
  if (baseName === "Veg Manchurian" && /chicken/.test(titleLow)) return -1;
  if (baseName === "Paneer Tikka Salad" && /chicken|masala gravy|butter masala/.test(titleLow)) return -1;
  if (baseName === "Kadai Paneer" && /chicken|mutton/.test(titleLow)) return -1;
  if (baseName === "Paneer Butter Masala" && /chicken/.test(titleLow)) return -1;
  if (baseName === "Chilli Paneer" && /chicken/.test(titleLow)) return -1;
  if (baseName === "Veg Thali (Coastal)" && /chicken|mutton|fish|meat|non-?veg/.test(titleLow)) return -1;
  if (baseName === "Sprouts Chaat" && /puri|pav|bhel/.test(titleLow)) score -= 20;

  return score;
}

async function downloadBuffer(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Download HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

function getCliArg(name) {
  const pref = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(pref));
  return hit ? hit.slice(pref.length) : undefined;
}

async function createFallbackSvg() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">
  <rect width="800" height="600" fill="#F3F0EA"/>
  <circle cx="400" cy="285" r="118" fill="none" stroke="#D6D0C4" stroke-width="6"/>
  <circle cx="400" cy="285" r="82" fill="#FAF9F6" stroke="#DFD9CE" stroke-width="3"/>
  <line x1="230" y1="215" x2="230" y2="355" stroke="#CFC8BA" stroke-width="5" stroke-linecap="round"/>
  <path d="M220 215 v45 M230 215 v45 M240 215 v45" stroke="#CFC8BA" stroke-width="3.5" stroke-linecap="round"/>
  <path d="M570 215 c-14 0 -18 32 -18 65 h18 v75" fill="none" stroke="#CFC8BA" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="400" y="458" text-anchor="middle" font-family="Georgia, serif" font-size="22" fill="#78716C">Image unavailable</text>
</svg>`;
  fs.writeFileSync(path.join(OUT_DIR, "fallback-dish.svg"), svg, "utf8");
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await createFallbackSvg();

  const rawDishes = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
  const allBaseNames = [...new Set(rawDishes.map((d) => normalizeDishBaseName(d.name)))].sort();

  const existing = fs.existsSync(ATTR_PATH)
    ? JSON.parse(fs.readFileSync(ATTR_PATH, "utf8"))
    : {};

  const dishesArg = getCliArg("dishes");
  const overrideQuery = getCliArg("query");
  const skipArg = getCliArg("skip");
  const force = process.argv.includes("--force");
  const skipTitles = new Set(skipArg ? skipArg.split("|").map((s) => s.trim()) : []);

  let targets = allBaseNames;
  if (dishesArg) {
    targets = dishesArg.split(",").map((s) => s.trim()).filter(Boolean);
  } else if (!force) {
    targets = allBaseNames.filter((b) => !existing[b] || !fs.existsSync(path.join(OUT_DIR, path.basename(existing[b].localPath))));
  }

  const usedUrls = new Set(
    Object.entries(existing)
      .filter(([k]) => !targets.includes(k))
      .map(([, v]) => v.sourceImageUrl)
      .filter(Boolean)
  );

  console.log(`Processing ${targets.length} base dish(es) (out of ${allBaseNames.length} total)...`);

  const results = { ok: [], failed: [] };

  for (const baseName of targets) {
    const slug = slugifyDish(baseName);
    const filename = `${slug}.webp`;
    const dest = path.join(OUT_DIR, filename);
    const baseSpec = DISH_QUERIES[baseName] || { q: `${baseName} dish`, must: [baseName.toLowerCase().split(" ")[0]] };
    const spec = overrideQuery && targets.length === 1 ? { ...baseSpec, q: overrideQuery } : baseSpec;

    try {
      const candidates = await searchCandidates(spec.q);
      const ranked = candidates
        .map((c) => ({ c, score: scoreCandidate(c, baseName, spec, usedUrls, skipTitles) }))
        .filter((x) => x.score >= 0)
        .sort((a, b) => b.score - a.score);

      if (ranked.length === 0) {
        console.log(`MISS: ${baseName} (0 valid free-license candidates for "${spec.q}")`);
        results.failed.push(baseName);
        await sleep(250);
        continue;
      }

      let saved = false;
      for (const { c, score } of ranked.slice(0, 4)) {
        try {
          const buf = await downloadBuffer(c.thumbUrl);
          const webp = await sharp(buf)
            .rotate()
            .resize(800, 600, { fit: "cover", position: "attention" })
            .webp({ quality: 82 })
            .toBuffer();
          fs.writeFileSync(dest, webp);

          usedUrls.add(c.originalUrl);
          existing[baseName] = {
            baseName,
            slug,
            localPath: `/images/dishes/${filename}`,
            source: "Wikimedia Commons",
            title: c.title,
            author: c.author,
            license: c.license,
            licenseUrl: c.licenseUrl,
            sourcePageUrl: c.descriptionUrl,
            sourceImageUrl: c.originalUrl,
            originalWidth: c.width,
            originalHeight: c.height,
            webpBytes: webp.length,
            score,
          };
          console.log(`OK: ${baseName} -> ${filename} (${Math.round(webp.length / 1024)} KB) | ${c.title} [${c.license}]`);
          results.ok.push(baseName);
          saved = true;
          break;
        } catch (dlErr) {
          console.warn(`  Retry next candidate for ${baseName}: ${dlErr.message}`);
        }
      }
      if (!saved) {
        console.log(`FAIL: ${baseName} (all top candidates failed download/decode)`);
        results.failed.push(baseName);
      }
    } catch (err) {
      console.error(`ERR: ${baseName}: ${err.message}`);
      results.failed.push(baseName);
    }

    fs.writeFileSync(ATTR_PATH, JSON.stringify(existing, null, 2), "utf8");
    await sleep(300);
  }

  console.log(`\nSummary: ${results.ok.length} OK, ${results.failed.length} failed/missing.`);
  if (results.failed.length) {
    console.log("Failed:", results.failed.join(", "));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
