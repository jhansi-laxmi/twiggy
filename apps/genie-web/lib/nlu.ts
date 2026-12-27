import {
  classifyCartAction,
  parseWordOrDigitQuantity,
  type CartActionIntent,
} from "./cartActions";
import {
  classifyShortReference,
  detectCityOnlyReply,
  detectDietPreferenceChange,
  isAffirmativeReply,
  isNegativeReply,
} from "./conversationContext";
import { parseTemporaryAllergenOverride } from "./allergenOverride";
import { parseSetDeliveryLocationCommand } from "./deliveryLocation";
import {
  isFavoriteCartIntent,
  parseFavoriteDeclaration,
} from "./favoriteFood";
import { isHealthyFoodIntent } from "./healthyFood";
import { parseOrderHistoryQuery } from "./orderHistoryQuery";
import {
  detectRecipient,
  isAmbiguousDairyCategoryQuery,
  isClearFiltersCommand,
  parseFoodIntent,
  type ParsedFoodIntent,
} from "./queryMatcher";
import { isRestaurantLocationIntent } from "./restaurantLocation";
import { parseRestaurantRatingQuery } from "./restaurantRatingFilter";
import {
  normalizeUserQuery,
  type SpellAmbiguity,
  type SpellCorrection,
} from "./spellCorrect";
import type { ConversationContext, DietPreference } from "./types";

export type NluIntent =
  | "discover_food"
  | "discover_restaurants"
  | "healthy_food"
  | "order_history"
  | "favorite_add"
  | "favorite_declare"
  | "add_to_cart"
  | "update_quantity"
  | "remove_from_cart"
  | "clear_cart"
  | "clear_filters"
  | "restaurant_location"
  | "set_delivery_location"
  | "temporary_allergen_override"
  | "replace_cart_item"
  | "view_cart"
  | "preview_order"
  | "confirm_order"
  | "track_order"
  | "cancel_order"
  | "diet_change"
  | "follow_up_city"
  | "follow_up_another"
  | "follow_up_same"
  | "affirm"
  | "deny"
  | "clarify"
  | "unknown";

export interface NluAnalysis {
  original: string;
  normalized: string;
  language: "en" | "te-en" | "mixed";
  intent: NluIntent;
  confidence: number;
  confidenceBand: "high" | "medium" | "low";
  city?: string;
  dishQuery?: string;
  dishTokens: string[];
  foodItems: string[];
  cuisine?: string;
  quantity?: number;
  diet?: DietPreference;
  excludedAllergens: string[];
  includedAllergens: string[];
  ingredientQuery?: string;
  excludedIngredients: string[];
  recipient?: "self" | "other";
  recipientLabel?: string | null;
  reference?:
    | "that"
    | "it"
    | "this"
    | "first"
    | "second"
    | "third"
    | "last"
    | "another"
    | "same";
  corrections: SpellCorrection[];
  ambiguities: SpellAmbiguity[];
  interpretationNotice: string | null;
  clarificationQuestion: string | null;
  parsedIntent: ParsedFoodIntent;
  cartAction: CartActionIntent;
}

const TELUGU_MARKER_RX =
  /\b(?:naaku|naku|nenu|maaku|maku|memu|kavali|kaavali|kavaali|kavalandi|tinali|thinali|tinalani|thinalani|tinadaniki|thinadaniki|tinadam|thinadam|tindam|tinandi|tinalanundi|anipistundhi|anipisthundhi|anipisthundi|anipistundi|anipistondi|anipinchindhi|undhi|undi|chupinchu|chupinchandi|choopinchu|pettu|pettandi|theesey|theeseyandi|tesey|teesi|cheyi|chey|cheyyandi|cheyandi|cheyyi|cheyyali|cheyali|vetuku|vethuku|ekkada|ekada|dorukuthundhi|dorukutundi|dorukutundha|dorukuthunda|untundha|untunda|unnaya|unnai|vunda|undha|unda|unna|anni|nundi|nunchi|daggara|dagara|vaddu|voddu|oddu|lekunda|lekapothe|koodadu|kudadhu|manchi|thakkuva|ekkuva|kaaram|karam|teepi|theepi|bhojanam|kottadi|inkokati|veredhi|veredi|adhe|ade|adi|idi|idhi|rendu|moodu|nalugu|aidu|okati|palli|pallilu|mariyu|leda|kosam|snehithudu|snehitudu|mithrudu|paalu|palu|perugu|paala)\b|\b[a-z]+\s+lo\b/i;

const HINDI_MARKER_RX =
  /\b(?:thoda|thodi|bhejo|dikhao|dikha|batao|bata|chahiye|chahie|mujhe|mujhko|kuch|kam\s+spicy|kam\s+teekha|teekha|mirch|mera|mere|meri|aaj|kal|maine|mene|kya|kiya|kara|karo|kar\s+do|karna|daalo|daal\s*do|dalo|hatao|hata\s*do|bilkul|haan|han|nahi|nahin|nai|mat|mein|sasta|saste|pichla|pichle|khana|khali|saaf|saare|sara|bina|dost|liye|khud|sirf|shakahari|acche|acchi|accha|achha|badhiya|jagah|doosra|dusra|doosri|wahi|woh|wala|wali|wale|neeche|upar|zyada|jyada|tak|kahan|kidhar|bhook|lagi|yaar|bhai|badal|badlo|aur|teen|sujhao|ke\s+liye|ke\s+neeche|ke\s+bina|se\s+upar|se\s+zyada|delhi\s+me|mumbai\s+me|pune\s+me|hyderabad\s+me|chennai\s+me|bengaluru\s+me|bangalore\s+me|cart\s+me)\b|[\u0900-\u097F]/iu;

const TELUGU_SCRIPT_RX = /[\u0C00-\u0C7F]/u;

const TELUGU_SCRIPT_REPLACEMENTS: Array<[RegExp, string]> = [
  [/నాకు/gu, "i want"],
  [/నా/gu, "my"],
  [/నేను/gu, "i"],
  [/బిర్యానీ|బిర్యాని/gu, "biryani"],
  [/పనీర్/gu, "paneer"],
  [/చికెన్/gu, "chicken"],
  [/మటన్/gu, "mutton"],
  [/దోశ|దోస/gu, "dosa"],
  [/ఇడ్లీ/gu, "idli"],
  [/ఫ్రైడ్\s*రైస్/gu, "fried rice"],
  [/ఆరోగ్యకరమైన|ఆరోగ్య|హెల్తీ/gu, "healthy"],
  [/ఫుడ్|ఖానా/gu, "food"],
  [/డిష్|ఐటమ్/gu, "dish"],
  [/ఆర్డర్/gu, "order"],
  [/భోజనం/gu, "meal"],
  [/తక్కువ\s*కారం/gu, "less spicy"],
  [/కారం/gu, "spicy"],
  [/ఈరోజు|ఇవాళ/gu, "today"],
  [/నిన్న/gu, "yesterday"],
  [/చూపించు|చూపించండి/gu, "show"],
  [/యాడ్\s*చేయి|యాడ్\s*చేయండి|పెట్టు|వేయి/gu, "add"],
  [/తొలగించు|తీసివేయి/gu, "remove"],
  [/రెండు/gu, "two"],
  [/మూడు/gu, "three"],
  [/కావాలి|తినాలని\s*అనిపిస్తుంది|తినాలి/gu, ""],
  [/సరే/gu, "ok"],
  [/వద్దు/gu, "no"],
];

const HINDI_PHRASE_RULES: Array<[RegExp, string]> = [
  // --- Devanagari multi-word & script normalization FIRST (safe boundaries; NEVER corrupt "दोस्त"!) ---
  [/मेरे\s+दोस्त\s+के\s+लिए\s+कुछ\s+सुझाओ/gu, "suggest something for my friend"],
  [/दोस्त\s+के\s+लिए\s+नहीं\s*,?\s*मेरे\s+लिए/gu, "actually for me"],
  [/मेरे\s+दोस्त\s+के\s+लिए|दोस्त\s+के\s+लिए/gu, "for my friend"],
  [/मेरे\s+लिए|खुद\s+के\s+लिए/gu, "for me"],
  [/सारे\s+फिल्टर\s+हटा\s*दो|सभी\s+फिल्टर\s+हटा\s*दो|फिल्टर\s+हटा\s*दो/gu, "clear all filters"],
  [/कार्ट\s+खाली\s+कर\s*दो|कार्ट\s+साफ\s+कर\s*दो/gu, "clear my cart"],
  [/मेरा\s+कार्ट\s+दिखाओ|कार्ट\s+दिखाओ|कार्ट\s+में\s+क्या\s+है/gu, "view my cart"],
  [/कार्ट\s+में\s+जोड़ो/gu, "add to my cart"],
  [/ऑर्डर\s+प्रीव्यू\s+दिखाओ|ऑर्डर\s+प्रीव्यू|ऑर्डर\s+सारांश/gu, "preview order"],
  [/मेरा\s+ऑर्डर\s+कहाँ\s+है|ऑर्डर\s+कहाँ\s+है|ऑर्डर\s+स्टेटस/gu, "where is my order"],
  [/इसे\s+दो\s+कर\s*दो|दो\s+कर\s*दो/gu, "make it two"],
  [/इसे\s+तीन\s+कर\s*दो|तीन\s+कर\s*दो/gu, "make it three"],
  [/कुछ\s+अच्छा\s+दिखाओ|अच्छा\s+दिखाओ/gu, "something nice"],
  [/बदल\s*दो/gu, "change city to"],
  [/बिना\s+मूंगफली/gu, "without peanuts"],
  [/मूंगफली/gu, "peanuts"],
  [/(\d+(?:\.\d+)?)\s*के\s*नीचे/gu, "under $1"],
  [/(\d+(?:\.\d+)?)\s*से\s*(?:ऊपर|ज़्यादा|ज्यादा)\s*रेटिंग/gu, "above $1 rating"],
  [/(\d+(?:\.\d+)?)\s*से\s*(?:ऊपर|ज़्यादा|ज्यादा)/gu, "above $1"],
  [/थोड़ा\s*कम\s*तीखा|कम\s*तीखा/gu, "less spicy"],
  [/हेल्दी|सेहतमंद|पौष्टिक/gu, "healthy"],
  [/शाकाहारी/gu, "veg"],
  [/मांसाहारी/gu, "non veg"],
  [/जैन/gu, "jain"],
  [/साउथ\s*इंडियन/gu, "South Indian"],
  [/नॉर्थ\s*इंडियन/gu, "North Indian"],
  [/चाइनीज|चाइनीज़/gu, "Chinese"],
  [/हैदराबाद/gu, "Hyderabad"],
  [/चेन्नई/gu, "Chennai"],
  [/बेंगलुरु|बंगलोर/gu, "Bengaluru"],
  [/मुंबई/gu, "Mumbai"],
  [/दिल्ली/gu, "Delhi"],
  [/पुणे/gu, "Pune"],
  [/रेस्टोरेंट/gu, "restaurants"],
  [/अच्छे|अच्छी|अच्छा/gu, "good"],
  [/रेटिंग/gu, "rating"],
  [/खाना/gu, "food"],
  [/बिरयानी/gu, "biryani"],
  [/पनीर/gu, "paneer"],
  [/डोसा/gu, "dosa"],
  [/चिकन/gu, "chicken"],
  [/और/gu, "and"],
  [/मौसम/gu, "weather"],
  [/थोड़ा\s*सा|थोड़ा|भेजो|दिखाओ|बताओ|चाहिए|मुझे|कुछ|वाले|में|से|के|लिए|आज|का|कैसा|है/gu, ""],
  // Devanagari digits/words ONLY when standalone (whitespace or string boundary; never inside दोस्त!)
  [/(^|\s)दो(?=\s|$)/gu, "$1two"],
  [/(^|\s)तीन(?=\s|$)/gu, "$1three"],

  // --- Hinglish structured action & constraint rules BEFORE filler stripping ---
  [/\b(?:cart|bag)\s+(?:khali|saaf)\s*(?:kar\s*do|karo|kar)?\b/gi, "clear my cart"],
  [/\b(?:saare|sara|sab)\s+filters?\s+(?:hata|remove|clear|saaf)\s*(?:do|karo|kar\s*do)?\b/gi, "clear all filters"],
  [/\bfilters?\s+(?:hata|saaf)\s*(?:do|karo|kar\s*do)?\b/gi, "clear all filters"],
  [/\b(?:mera\s+)?cart\s+(?:dikhao|dikha\s*do|show\s+karo|show\s+kar\s*do)\b/gi, "view my cart"],
  [/\bcart\s+(?:mein|me)\s+kya\s+hai(?:\s+batao)?\b/gi, "view my cart"],
  [/\b(?:mera\s+)?order\s+(?:preview|summary)\s*(?:dikhao|dikha\s*do|batao)?\b/gi, "preview order"],
  [/\bcheckout\s+(?:karo|kar\s*do)\b/gi, "preview order"],
  [/\b(?:mera\s+)?order\s+(?:kahan|kidhar)\s+hai\b/gi, "where is my order"],
  [/\border\s+status\s*(?:batao|dikhao|check\s+karo)?\b/gi, "order status"],
  [/\border\s+track\s*(?:karo|kar\s*do)?\b/gi, "track my order"],
  [/\bquantity\s+ko\s+(\d+|one|two|three|four|five)\s+(?:set|kar|update)?\s*(?:kar\s*do|karo|do)?\b/gi, "set quantity to $1"],
  [/\b(?:ise|isko|usko)\s+(do|2)\s+kar\s*do\b/gi, "make it two"],
  [/\b(?:ise|isko|usko)\s+(teen|3)\s+kar\s*do\b/gi, "make it three"],
  [/\bdo\s+kar\s*do\b/gi, "make it two"],
  [/\bteen\s+kar\s*do\b/gi, "make it three"],
  [/\b(?:doosra|dusra|doosri)\s+(?:option|wala|dish|item)?\s*(?:dikhao|dikha\s*do|show\s+karo|batao)?\b/gi, "show another option"],
  [/\bwahi\s+(restaurant|place|hotel)\b/gi, "that $1"],
  [/\bcity\s+([a-z]+)\s+kar\s*do\b/gi, "change city to $1"],
  [/\b([a-z]+)\s+badal\s*do\b/gi, "change city to $1"],
  [/\bdost\s+ke\s+liye\s+nahi\s*,?\s*(?:mere|khud)\s+ke?\s*liye(?:\s+hai)?\b/gi, "actually for me"],
  [/\b(?:mere\s+)?dost\s+ke\s+liye\s+nahi\b/gi, "not for my friend"],
  [/\bkhud\s+ke\s+liye\s+nahi\s*,?\s*(?:mere\s+)?(?:friend|dost)\s+ke\s+liye\b/gi, "for my friend"],
  [/\b(?:mere|mera)\s+dost\s+ke\s+liye\b/gi, "for my friend"],
  [/\b(?:friend|dost)\s+ke\s+liye\b/gi, "for my friend"],
  [/\bmere\s+liye\b/gi, "for me"],
  [/\bkuch\s+(?:accha|achha|badhiya)\s*(?:dikhao|batao|suggest\s+karo|suggest)?\b/gi, "something nice"],
  [/\bbhook\s+lagi\s+hai\b/gi, "hungry"],
  [/\banything\s+tasty\s*(?:yaar|bhai)?\b/gi, "something nice"],
  [/\b(\d+(?:\.\d+)?)\s+se\s+(?:upar|zyada|jyada)\s+rating\b/gi, "above $1 rating"],
  [/\b(\d+(?:\.\d+)?)\s+se\s+(?:upar|zyada|jyada)\b/gi, "above $1"],
  [/\b(\d+)\s+ke\s+neeche\b/gi, "under $1"],
  [/\b(\d+)\s+tak\b/gi, "under $1"],
  [/\b([a-z]+(?:\s+aur\s+[a-z]+)?)\s+ke\s+bina\b/gi, "without $1"],
  [/\bbina\s+([a-z]+(?:\s+aur\s+[a-z]+)?)\b/gi, "without $1"],
  [/\bthoda\s+sa\b/gi, ""],
  [/\b(?:thoda|thodi)\s+kam\s+(?:spicy|teekha|mirch)\b/gi, "less spicy"],
  [/\bkam\s+(?:spicy|teekha|mirch)\b/gi, "less spicy"],
  [/\bsuggest\s+karo\b/gi, "suggest"],
  [/\badd\s+kar\s*do\b/gi, "add"],
  [/\badd\s+karo\b/gi, "add"],
  [/\bremove\s+kar\s*do\b/gi, "remove"],
  [/\bremove\s+karo\b/gi, "remove"],
  [/\b(?:daalo|daal\s*do|dalo)\b/gi, "add"],
  [/\b(?:hatao|hata\s*do)\b/gi, "remove"],
  [/\b(?:bhejo|dikhao|dikha\s*do|batao|bata\s*do)\b/gi, "show"],
  [/\b(?:mujhe|mujhko)\b/gi, "i want"],
  [/\b(?:shakahari)\b/gi, "veg"],
  [/\b(?:acche|acchi|accha|achha|badhiya)\b/gi, "good"],
  [/\b(?:jagah)\b/gi, "places"],
  [/\b(?:khana)\b/gi, "food"],
  [/\b(?:teekha|mirch)\b/gi, "spicy"],
  [/\b(?:sasta|saste)\b/gi, "cheaper"],
  [/\b(?:pichla|pichle)\b/gi, "last"],
  [/\b(?:aur)\b/gi, "and"],
  [/\b(?:bilkul|haan|han)\b/gi, "yes"],
  [/\b(?:nahi|nahin|nai|mat\s+karo)\b/gi, "no"],
  [/\b(hyderabad|chennai|mumbai|delhi|pune|bengaluru|bangalore|cart|bag)\s+(?:mein|me)\b/gi, "$1 in"],
  [/\bmein\b/gi, "in"],
  [/\b(?:mera|mere|meri)\b/gi, "my"],
  [/\b(?:sirf|chahiye|chahie|thoda|thodi|kuch|karo|kar\s+do|kar|pleej|wala|wali|wale|ke|liye|yaar|bhai|se|hai)\b/gi, ""],
];

const TELUGU_PHRASE_RULES: Array<[RegExp, string]> = [
  // Multi-word Telugu expressions first
  [/\binka\s+rendu\b/gi, "add two"],
  [/\binka\s+moodu\b/gi, "add three"],
  [/\bkoncham\s+(?:thakkuva|less)\s+(?:kaaram|karam|spicy)\b/gi, "less spicy"],
  [/\b(?:koncham)\b/gi, ""],
  [/\b(?:cart|bag)\s+lo\s+(?:unna\s+)?(?:items?|dishes?)\s+anni\s+(?:remove|delete|clear|theesey|theeseyandi)\s*(?:chey|cheyi|cheyyi|cheyyandi)?\b/gi, "remove all items from my cart"],
  [/\b(?:cart|bag)\s+lo\s+(?:unna\s+)?anni\s+(?:items?|dishes?)\s+(?:remove|delete|clear|theesey|theeseyandi)\s*(?:chey|cheyi|cheyyi|cheyyandi)?\b/gi, "remove all items from my cart"],
  [/\b(?:cart|bag)\s+(?:ni\s+)?(?:empty|clear)\s*(?:chey|cheyi|cheyyi|cheyyandi)?\b/gi, "clear my cart"],
  [/\b(?:anni\s+filters?|filters?\s+anni)\s+(?:remove|delete|clear|reset|theesey|theeseyandi)\s*(?:chey|cheyi|cheyyi|cheyyandi|cheyandi)?\b/gi, "clear all filters"],
  [/\bfilters?\s+(?:remove|delete|clear|reset|theesey|theeseyandi)\s*(?:chey|cheyi|cheyyi|cheyyandi|cheyandi)?\b/gi, "clear all filters"],
  [/\border\s+(?:cheyyali|cheyali|chey|cheyi|cheyyi|cheyyandi|cheyandi|pettu|pettandi)\b/gi, "order"],
  [/\b(?:search|find)\s+(?:cheyyali|cheyali|chey|cheyi|cheyyi|cheyyandi|cheyandi)\b/gi, "search"],
  [/\b(?:remove|delete|clear)\s+(?:cheyyali|cheyali|chey|cheyi|cheyyi|cheyyandi|cheyandi)\b/gi, "remove"],
  // Telugu eating/craving intent clauses ("naku biryani and paneer tinali anipistundhi", "naaku dosa tinadaniki kavali")
  [/\b(?:tinali|thinali|tinalani|thinalani|tindam)\s+(?:anipistundhi|anipisthundhi|anipisthundi|anipistundi|anipistondi|undhi|undi)\b/gi, ""],
  [/\b(?:tinadaniki|thinadaniki)\s+(?:kavali|kaavali|kavaali|kavalandi)\b/gi, ""],
  [/\b(?:tinali|thinali|tinalani|thinalani|tinadaniki|thinadaniki|tinadam|thinadam|tindam|tinalanundi|anipistundhi|anipisthundhi|anipisthundi|anipistundi|anipistondi|anipinchindhi)\b/gi, ""],
  [/\b(?:kavali|kaavali|kavaali|kavalandi)\b/gi, ""],
  [/\b(?:cheyyali|cheyali)\b/gi, ""],
  [/\bmariyu\b/gi, "and"],
  [/\bleda\b/gi, "or"],
  [/\b(?:cart|bag)\s+lo\b/gi, "in cart"],
  [/\b([a-z]{3,})\s+lo\b/gi, "in $1"],
  [/\b([a-z]{3,})\s+(?:nundi|nunchi)\b/gi, "from $1"],
  [/\b([a-z]{3,})\s+(?:daggara|dagara)\b/gi, "near $1"],
  [/\b(?:na|naa|ma|maa)?\s*(friend|friends|dost|snehithudu|snehitudu|mithrudu|family|colleague|brother|sister)\s+kosam\b/gi, "for my $1"],
  [/\b([a-z]{3,})\s+kosam\b/gi, "for $1"],
  [/\b([a-z]{3,})\s+(?:vaddu|voddu|oddu|lekunda|lekapothe|koodadu|kudadhu)\b/gi, "without $1"],
  [/^(.+?)\s+(?:pettu|pettandi)$/gi, "add $1"],
  [/^(.+?)\s+(?:theesey|theeseyandi|tesey|teesi)$/gi, "remove $1"],
  [/^(.+?)\s+(?:chupinchu|chupinchandi|choopinchu)$/gi, "show $1"],
  [/\b(?:ekkada|ekada)\s+(?:dorukuthundhi|dorukutundi|dorukutundha|dorukuthunda|untundha|untunda|unnaya|unnai)\b/gi, "find"],
  [/\b(?:dorukuthundhi|dorukutundi|dorukutundha|dorukuthunda|untundha|untunda|unnaya|unnai|vunda|undha|unda)\b/gi, "available"],
];

const TELUGU_WORD_MAP: Record<string, string> = {
  naaku: "i",
  naku: "i",
  nenu: "i",
  maaku: "we",
  maku: "we",
  memu: "we",
  kavali: "want",
  kaavali: "want",
  kavaali: "want",
  kavalandi: "want",
  chupinchu: "show",
  chupinchandi: "show",
  choopinchu: "show",
  pettu: "add",
  pettandi: "add",
  theesey: "remove",
  theeseyandi: "remove",
  tesey: "remove",
  teesi: "remove",
  vetuku: "find",
  vethuku: "find",
  ekkada: "where",
  ekada: "where",
  manchi: "good",
  thakkuva: "low",
  ekkuva: "extra",
  kaaram: "spicy",
  karam: "spicy",
  teepi: "sweet",
  theepi: "sweet",
  tiffin: "breakfast",
  tiffen: "breakfast",
  bhojanam: "lunch",
  kottadi: "another",
  inkokati: "another",
  veredhi: "another",
  veredi: "another",
  adhe: "that",
  ade: "that",
  adi: "that",
  idi: "this",
  idhi: "this",
  rendu: "two",
  moodu: "three",
  nalugu: "four",
  aidu: "five",
  okati: "one",
  palli: "peanut",
  pallilu: "peanuts",
  kosam: "for",
  snehithudu: "friend",
  snehitudu: "friend",
  mithrudu: "friend",
  paalu: "milk",
  palu: "milk",
  paala: "dairy",
  perugu: "dairy",
  mariyu: "and",
  leda: "or",
  undhi: "",
  undi: "",
  tinali: "",
  thinali: "",
  tinalani: "",
  thinalani: "",
  tinadaniki: "",
  thinadaniki: "",
  tinadam: "",
  thinadam: "",
  tindam: "",
  tinandi: "",
  tinalanundi: "",
  anipistundhi: "",
  anipisthundhi: "",
  anipisthundi: "",
  anipistundi: "",
  anipistondi: "",
  anipinchindhi: "",
  cheyyali: "",
  cheyali: "",
};

const INFORMAL_PHRASE_RULES: Array<[RegExp, string]> = [
  [/\bi\s+changed\s+my\s+mind\s*,?\s*/gi, ""],
  [/\bchanged\s+my\s+mind\s*,?\s*/gi, ""],
  [/\bcan\s+u\b/gi, "can you"],
  [/\bcould\s+u\b/gi, "could you"],
  [/\bw\/\s*o\b/gi, "without"],
  [/\bwo\b/gi, "without"],
  [/\bpls\b/gi, "please"],
  [/\bplz\b/gi, "please"],
  [/\bgimme\b/gi, "give me"],
  [/\blemme\b/gi, "let me"],
  [/\bwanna\b/gi, "want to"],
  [/\bgonna\b/gi, "going to"],
  [/\brn\b/gi, "now"],
  [/\bu\b/gi, "you"],
  [/\bur\b/gi, "your"],
];

/**
 * Translates informal English shortcuts and Telugu-English transliterations
 * into normalized English tokens WITHOUT mutating the user's original message.
 */
export function normalizeLanguageAndTransliteration(rawMessage: string): {
  text: string;
  language: "en" | "te-en" | "mixed";
  translated: boolean;
} {
  let out = rawMessage.trim();
  const hasTeluguScript = TELUGU_SCRIPT_RX.test(out);
  const hasTelugu = hasTeluguScript || TELUGU_MARKER_RX.test(out);
  const hasHindi = HINDI_MARKER_RX.test(out);
  const hadInformal = INFORMAL_PHRASE_RULES.some(([rx]) => {
    const clone = new RegExp(rx.source, rx.flags);
    return clone.test(out);
  });

  if (hasTeluguScript) {
    for (const [rx, replacement] of TELUGU_SCRIPT_REPLACEMENTS) {
      out = out.replace(rx, ` ${replacement} `);
    }
  }

  if (hasTelugu) {
    for (const [rx, replacement] of TELUGU_PHRASE_RULES) {
      out = out.replace(rx, replacement);
    }
    out = out.replace(/\b([a-zA-Z]+)\b/g, (word) => {
      const mapped = TELUGU_WORD_MAP[word.toLowerCase()];
      return mapped ?? word;
    });
  }

  if (hasHindi) {
    for (const [rx, replacement] of HINDI_PHRASE_RULES) {
      out = out.replace(rx, ` ${replacement} `);
    }
  }

  for (const [rx, replacement] of INFORMAL_PHRASE_RULES) {
    out = out.replace(rx, replacement);
  }

  out = out.replace(/\s+/g, " ").trim();

  // Detect mixed vs Telugu-English vs plain English.
  const englishMarkers = /\b(i|want|show|find|add|remove|order|search|please|can|you|in|from|near|without|no|biryani|dosa|lunch|dinner|breakfast|cart|healthy|food|fav|favourite|favorite)\b/i.test(
    rawMessage
  );
  const language: "en" | "te-en" | "mixed" = hasTelugu
    ? englishMarkers
      ? "mixed"
      : "te-en"
    : hasHindi
      ? "mixed"
      : "en";

  return {
    text: out,
    language,
    translated:
      hasTelugu ||
      hasHindi ||
      (hadInformal && out.toLowerCase() !== rawMessage.trim().toLowerCase()),
  };
}

function detectReference(raw: string): NluAnalysis["reference"] {
  const lower = raw.toLowerCase();
  if (/\b(first|1st|#1)\b/.test(lower)) return "first";
  if (/\b(second|2nd|#2)\b/.test(lower)) return "second";
  if (/\b(third|3rd|#3)\b/.test(lower)) return "third";
  if (/\b(last|latest|final)\b/.test(lower)) return "last";
  if (/\b(another|other|different|inkokati|veredhi|veredi)\b/.test(lower)) return "another";
  if (/\b(same|adhe|ade)\b/.test(lower)) return "same";
  if (/\b(that|adi|ade)\b/.test(lower)) return "that";
  if (/\b(this|idi|idhi)\b/.test(lower)) return "this";
  if (/\bit\b/.test(lower)) return "it";
  return undefined;
}

function detectStandaloneQuantityAdd(raw: string): number | null {
  const m = raw
    .trim()
    .toLowerCase()
    .match(
      /^(?:please\s+)?add\s+(-?\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|fifteen|twenty)(?:\s+(?:more|of\s+that|of\s+it|of\s+those|items?|plates?|bowls?))?\.?$/i
    );
  if (!m) return null;
  return parseWordOrDigitQuantity(m[1]);
}

function detectBroadRestaurantRequest(normalized: string, parsed: ParsedFoodIntent): boolean {
  if (parsed.foodTokens.length > 0) return false;
  if (parsed.excludedAllergens.length > 0 || parsed.excludedIngredients.length > 0) return false;
  if (parsed.wantsVeg || parsed.wantsVegan || parsed.wantsJain || parsed.wantsNonVeg || parsed.wantsEggetarian) {
    return false;
  }
  if (parsed.maxPrice !== undefined || parsed.maxDistanceKm !== undefined || parsed.maxEtaMinutes !== undefined) {
    return false;
  }
  if (parsed.wantsSpicy || parsed.spiceLevel !== undefined || parsed.maxSpiceLevel !== undefined) {
    return false;
  }
  if (/\b(?:cheaper|cheapest|less\s+expensive|lower\s+price)\b/i.test(normalized)) {
    return false;
  }
  return /\b(?:(?:good|best|top|nice)\s+)?(?:places?|restaurants?|spots?)(?:\s+(?:for\s+(?:lunch|dinner|breakfast|snacks?|food)|to\s+eat|near\s+me|around\s+here))?\b/i.test(
    normalized
  );
}

const OUT_OF_SCOPE_RX =
  /\b(?:flights?|airlines?|airports?|weather|forecast|temperature|jokes?|python|javascript|typescript|java|c\+\+|sort\s+a\s+list|cricket|scores?|movies?|cinemas?|tickets?|hotels?|trains?|buses?|cabs?|taxis?|stocks?|crypto|bitcoin|news|homework|essays?|poems?)\b/i;

function bandFromConfidence(confidence: number): "high" | "medium" | "low" {
  if (confidence >= 0.8) return "high";
  if (confidence >= 0.55) return "medium";
  return "low";
}

function summarizeInterpretation(params: {
  intent: NluIntent;
  dishQuery?: string;
  foodItems?: string[];
  city?: string;
  quantity?: number;
  excludedAllergens: string[];
}): string {
  const bits: string[] = [];
  if (params.intent === "discover_restaurants") {
    bits.push("find restaurants");
  } else if (params.intent === "clear_filters") {
    bits.push("clear temporary search filters");
  } else if (params.intent === "restaurant_location") {
    bits.push("show restaurant location and map");
  } else if (params.intent === "add_to_cart" && params.dishQuery) {
    bits.push(`add ${params.quantity && params.quantity > 1 ? `${params.quantity}× ` : ""}${params.dishQuery}`);
  } else if (params.foodItems && params.foodItems.length >= 2) {
    bits.push(
      `separate searches for ${params.foodItems.map((item) => `**${item}**`).join(" and ")}`
    );
  } else if (params.dishQuery) {
    bits.push(params.dishQuery);
  } else if (params.excludedAllergens.length > 0) {
    bits.push(`dishes without ${params.excludedAllergens.join(", ")}`);
  }
  if (params.city) bits.push(`in **${params.city}**`);
  return bits.join(" ");
}

/**
 * Main deterministic NLU entrypoint.
 * Preserves the original user message untouched while producing a normalized
 * copy, structured entities, intent, confidence band, and safe notices.
 */
export function analyzeUserMessage(
  rawMessage: string,
  prevContext: ConversationContext = {},
  options?: { skipSpellCorrection?: boolean; fallbackCity?: string }
): NluAnalysis {
  const original = rawMessage.trim();
  const fallbackCity = options?.fallbackCity || prevContext.city || "Bengaluru";

  // 1. Check SET_DELIVERY_LOCATION on the raw original message BEFORE spelling correction or food discovery!
  const deliveryCmd = parseSetDeliveryLocationCommand(original);
  if (deliveryCmd.matched) {
    return {
      original,
      normalized: original,
      language: /\b(?:na|naa|cheyyi|chey|cheyi|marchu|pettu)\b/i.test(original)
        ? "mixed"
        : "en",
      intent: "set_delivery_location",
      confidence:
        deliveryCmd.status === "valid" || deliveryCmd.status === "relative"
          ? 0.96
          : 0.85,
      confidenceBand: "high",
      dishTokens: [],
      foodItems: [],
      excludedAllergens: [],
      includedAllergens: [],
      excludedIngredients: [],
      corrections: [],
      ambiguities: [],
      interpretationNotice: null,
      clarificationQuestion:
        deliveryCmd.status === "valid" || deliveryCmd.status === "relative"
          ? null
          : deliveryCmd.message,
      parsedIntent: parseFoodIntent("", fallbackCity),
      cartAction: { type: "none" },
    };
  }

  // 1b. Check TEMPORARY_ALLERGEN_OVERRIDE before spelling correction or food discovery!
  const overrideCmd = parseTemporaryAllergenOverride(original);
  if (overrideCmd.matched) {
    return {
      original,
      normalized: original,
      language: /\b(?:vunna|unna|parledu|parledhu|palli|pallilu|le)\b/i.test(original)
        ? "mixed"
        : "en",
      intent: "temporary_allergen_override",
      confidence: 0.94,
      confidenceBand: "high",
      dishTokens: [],
      foodItems: [],
      excludedAllergens: [],
      includedAllergens: [],
      excludedIngredients: [],
      corrections: [],
      ambiguities: [],
      interpretationNotice: null,
      clarificationQuestion: null,
      parsedIntent: parseFoodIntent("", fallbackCity),
      cartAction: { type: "none" },
    };
  }

  // 1. Informal English + Telugu-English transliteration normalization
  const langResult = normalizeLanguageAndTransliteration(original);

  // 2. Dataset-backed spelling correction & repeated-letter collapse
  const spellResult = options?.skipSpellCorrection
    ? {
        original,
        normalized: langResult.text,
        corrections: [],
        ambiguities: [],
        notice: null,
      }
    : normalizeUserQuery(langResult.text);

  const normalized = spellResult.normalized;
  const lowerOrig = original.toLowerCase();
  const lowerNorm = normalized.toLowerCase();

  // 3. Extract structured signals using existing single-source-of-truth matchers
  const isAffirm = isAffirmativeReply(normalized) || isAffirmativeReply(original);
  const isDeny = isNegativeReply(normalized) || isNegativeReply(original);
  const shortRef = classifyShortReference(normalized);
  const cityOnly = detectCityOnlyReply(normalized, prevContext.suggestedCities || []);
  const restaurantRating = parseRestaurantRatingQuery(normalized, prevContext);
  const dietChange = detectDietPreferenceChange(normalized);
  const rawRecipientInfo = detectRecipient(original);
  const recipientInfo = rawRecipientInfo.mentioned
    ? rawRecipientInfo
    : detectRecipient(normalized);
  const activeRecipient: "self" | "other" = recipientInfo.mentioned
    ? recipientInfo.recipient
    : prevContext.recipient || "self";
  const activeRecipientLabel: string | null = recipientInfo.mentioned
    ? recipientInfo.recipient === "other"
      ? recipientInfo.label || "friend"
      : null
    : prevContext.recipient === "other"
      ? prevContext.recipientLabel || "friend"
      : null;
  const reference = detectReference(normalized);
  const standaloneQty = detectStandaloneQuantityAdd(normalized);
  const cartAction = classifyCartAction(normalized);
  const parsedIntent = parseFoodIntent(normalized, fallbackCity);

  const diet: DietPreference | undefined =
    dietChange ||
    (parsedIntent.wantsJain
      ? "jain"
      : parsedIntent.wantsVeg || parsedIntent.wantsVegan
        ? "veg"
        : parsedIntent.wantsEggetarian
          ? "eggetarian"
          : parsedIntent.wantsNonVeg
            ? "nonveg"
            : undefined);

  // 4. Classify intent & honest confidence score
  let intent: NluIntent = "unknown";
  let confidence = 0.4;
  let clarificationQuestion: string | null = null;
  let quantity: number | undefined;

  const isDairyCategoryClarify =
    isAmbiguousDairyCategoryQuery(original) || isAmbiguousDairyCategoryQuery(normalized);

  if (parseOrderHistoryQuery(original).matched) {
    intent = "order_history";
    confidence = 0.94;
  } else if (isFavoriteCartIntent(original) || isFavoriteCartIntent(normalized)) {
    intent = "favorite_add";
    confidence = 0.94;
  } else if (parseFavoriteDeclaration(original).matched) {
    intent = "favorite_declare";
    confidence = 0.93;
  } else if (isDairyCategoryClarify) {
    intent = "clarify";
    confidence = 0.88;
    const forWho = activeRecipient === "other" ? ` for your **${activeRecipientLabel || "friend"}**` : "";
    const restrictNote =
      activeRecipient === "other"
        ? ` Also, please let me know if your **${activeRecipientLabel || "friend"}** has any dietary preferences (veg, non-veg, Jain, eggetarian) or allergies (including dairy) — I won't apply your personal restrictions automatically.`
        : "";
    clarificationQuestion = `Our menu doesn't sell standalone milk/curd groceries — **"dairy products"** could mean several dairy-tagged dishes${forWho}. Which type would you like?\n- **Paneer dishes:** Paneer Biryani, Paneer Butter Masala, Kadai Paneer, Chilli Paneer, Paneer Tikka Salad\n- **Desserts:** Rasmalai, Gulab Jamun, Fruit Custard, Chocolate Brownie\n- **Rich mains / sides:** Dal Makhani, Pav Bhaji, Aloo Paratha, Veg Thali\n\n*(Based on \`allergens: ["dairy"]\` tags in the Twiggy menu dataset — not guessed ingredients.)*${restrictNote}`;
  } else if (
    (isHealthyFoodIntent(original) || isHealthyFoodIntent(normalized)) &&
    cartAction.type === "none" &&
    parsedIntent.foodTokens.length === 0
  ) {
    intent = "healthy_food";
    confidence = 0.92;
  } else if (spellResult.ambiguities.length > 0 && !dietChange) {
    const amb = spellResult.ambiguities[0];
    intent = "clarify";
    confidence = 0.35;
    clarificationQuestion = `I found multiple close matches for **'${amb.from}'**: ${amb.options.map((o) => `**${o}**`).join(", ")}. Which one did you mean?`;
  } else if (
    (/\b(track|order status|where(?:'s| is) my (?:order|food)|my (?:order|delivery) status|is my (?:order|food) ready|latest order|active order)\b/i.test(
      lowerOrig
    ) ||
      /\b(track|order status|where(?:'s| is) my (?:order|food)|my (?:order|delivery) status|is my (?:order|food) ready|latest order|active order)\b/i.test(
        lowerNorm
      )) &&
    !/\bcancel\b/i.test(lowerOrig)
  ) {
    intent = "track_order";
    confidence = 0.95;
  } else if (/\bcancel\b/i.test(lowerOrig) && /\b([a-f0-9]{24})\b/i.test(original)) {
    intent = "cancel_order";
    confidence = 0.95;
  } else if (
    /\b(preview\s+(?:my\s+|the\s+)?order|order\s+preview|checkout|check\s+out|order\s+summary|place\s+(?:my\s+|the\s+)?order)\b/i.test(
      lowerNorm
    ) ||
    /^\s*preview\s*$/i.test(original)
  ) {
    intent = "preview_order";
    confidence = 0.95;
  } else if (
    /\b(view\s+(?:my\s+|the\s+)?cart|show\s+(?:my\s+|the\s+)?cart|see\s+(?:my\s+|the\s+)?cart|what'?s\s+in\s+(?:my|the)\s+cart|^\s*my\s+cart\s*$)\b/i.test(
      lowerNorm
    ) &&
    !/\b(add|remove|delete|drop|replace|swap|clear|empty|to\s+my\s+cart|from\s+my\s+cart)\b/i.test(
      lowerNorm
    )
  ) {
    intent = "view_cart";
    confidence = 0.95;
  } else if (cartAction.type === "clear_cart") {
    intent = "clear_cart";
    confidence = 0.92;
  } else if (isClearFiltersCommand(normalized) || isClearFiltersCommand(original)) {
    intent = "clear_filters";
    confidence = 0.94;
  } else if (
    isRestaurantLocationIntent(normalized) ||
    isRestaurantLocationIntent(original)
  ) {
    intent = "restaurant_location";
    confidence = 0.94;
  } else if (dietChange) {
    intent = "diet_change";
    confidence = 0.9;
  } else if (prevContext.pendingAction === "confirm_order" || prevContext.pendingAction === "confirm_high_value_order") {
    intent = isDeny ? "deny" : "confirm_order";
    confidence = isAffirm || isDeny ? 0.9 : 0.7;
  } else if (isAffirm) {
    intent = "affirm";
    confidence = 0.9;
  } else if (isDeny) {
    intent = "deny";
    confidence = 0.9;
  } else if (
    shortRef === "another" ||
    (reference === "another" &&
      parsedIntent.foodTokens.length === 0 &&
      !parsedIntent.cuisine &&
      cartAction.type === "none")
  ) {
    intent = "follow_up_another";
    confidence = 0.85;
  } else if (shortRef === "same") {
    intent = "follow_up_same";
    confidence = 0.85;
  } else if (cityOnly) {
    intent = "follow_up_city";
    confidence = 0.9;
  } else if (cartAction.type === "update_quantity") {
    intent = "update_quantity";
    quantity = cartAction.quantity ?? undefined;
    confidence = cartAction.quantity !== null ? 0.9 : 0.6;
  } else if (cartAction.type === "remove_item") {
    intent = "remove_from_cart";
    confidence = cartAction.explicitDishId || cartAction.targetQuery || reference ? 0.88 : 0.65;
  } else if (cartAction.type === "replace_item") {
    intent = "replace_cart_item";
    confidence = 0.85;
  } else if (standaloneQty !== null) {
    intent = "add_to_cart";
    quantity = standaloneQty;
    confidence =
      prevContext.lastDishIds?.length || prevContext.lastCartDishId ? 0.86 : 0.55;
  } else if (cartAction.type === "add_dish") {
    intent = "add_to_cart";
    quantity = cartAction.quantity;
    confidence = cartAction.explicitDishId || cartAction.dishQuery || cartAction.ordinalRaw ? 0.9 : 0.6;
  } else if (
    /^(something nice|anything|surprise me|hungry|food|recommend something|hmm+|um+|uh+|help|what can i get)\.?$/i.test(
      normalized
    ) ||
    (recipientInfo.mentioned &&
      recipientInfo.recipient === "other" &&
      parsedIntent.foodTokens.length === 0 &&
      !parsedIntent.cuisine &&
      cartAction.type === "none" &&
      parsedIntent.excludedAllergens.length === 0 &&
      parsedIntent.includedAllergens.length === 0 &&
      !parsedIntent.ingredientQuery &&
      !parsedIntent.wantsVeg &&
      !parsedIntent.wantsVegan &&
      !parsedIntent.wantsJain &&
      !parsedIntent.wantsNonVeg &&
      !parsedIntent.wantsEggetarian &&
      parsedIntent.maxPrice === undefined)
  ) {
    intent = "clarify";
    confidence = recipientInfo.mentioned && recipientInfo.recipient === "other" ? 0.82 : 0.35;
    clarificationQuestion =
      activeRecipient === "other"
        ? `I'd be glad to suggest food for your **${activeRecipientLabel || "friend"}**! What cuisine, dish type, or budget (₹) do they prefer, and do they have any dietary preferences or allergen restrictions? *(I won't apply your personal profile restrictions automatically.)*`
        : `I would be glad to help. Which cuisine, restaurant name, spice level, or budget (₹) are you in the mood for in ${parsedIntent.targetCity}?`;
  } else if (restaurantRating.isRestaurantRatingIntent) {
    intent = "discover_restaurants";
    confidence = 0.93;
  } else if (
    OUT_OF_SCOPE_RX.test(normalized) &&
    !parsedIntent.cuisine &&
    !parsedIntent.wantsVeg &&
    !parsedIntent.wantsVegan &&
    !parsedIntent.wantsJain &&
    !parsedIntent.wantsNonVeg &&
    !parsedIntent.wantsEggetarian &&
    parsedIntent.excludedAllergens.length === 0 &&
    parsedIntent.includedAllergens.length === 0 &&
    !/\b(?:biryani|dosa|idli|vada|paneer|chicken|mutton|fish|prawn|curry|rice|noodles?|paratha|chaat|pizza|burger|salad|thali|dessert|restaurant|food|menu|cart|order|lunch|dinner|breakfast)\b/i.test(
      normalized
    )
  ) {
    intent = "unknown";
    confidence = 0.25;
    clarificationQuestion =
      "I can help with Twiggy food discovery, menus, carts, order previews, and tracking. What would you like to eat today?";
  } else if (detectBroadRestaurantRequest(normalized, parsedIntent)) {
    intent = "discover_restaurants";
    confidence = 0.84;
  } else if (
    /\b(?:switch|change|move|shift)\s+(?:city\s+)?to\s+/i.test(normalized) &&
    Boolean(parsedIntent.explicitCity) &&
    parsedIntent.foodTokens.length === 0 &&
    !parsedIntent.cuisine
  ) {
    intent = "follow_up_city";
    confidence = 0.9;
  } else if (
    parsedIntent.foodTokens.length > 0 ||
    Boolean(parsedIntent.variant) ||
    Boolean(parsedIntent.cuisine) ||
    parsedIntent.excludedAllergens.length > 0 ||
    parsedIntent.includedAllergens.length > 0 ||
    Boolean(parsedIntent.ingredientQuery) ||
    parsedIntent.excludedIngredients.length > 0 ||
    parsedIntent.wantsVeg ||
    parsedIntent.wantsVegan ||
    parsedIntent.wantsJain ||
    parsedIntent.wantsNonVeg ||
    parsedIntent.wantsEggetarian ||
    parsedIntent.maxPrice !== undefined ||
    parsedIntent.minRating !== undefined ||
    parsedIntent.wantsSpicy ||
    parsedIntent.minSpiceLevel !== undefined ||
    parsedIntent.maxSpiceLevel !== undefined ||
    parsedIntent.spiceLevel !== undefined ||
    parsedIntent.maxDistanceKm !== undefined ||
    parsedIntent.maxEtaMinutes !== undefined
  ) {
    intent = "discover_food";
    // Slightly lower confidence when heavy transliteration or multiple fuzzy corrections were required.
    confidence =
      langResult.language !== "en" || spellResult.corrections.length >= 2
        ? 0.74
        : spellResult.corrections.length === 1
          ? 0.78
          : 0.9;
  } else {
    intent = "unknown";
    confidence = 0.4;
  }

  const confidenceBand = bandFromConfidence(confidence);

  // Build concise, helpful interpretation notice when spelling or Telugu-English normalization ran.
  let interpretationNotice: string | null = null;
  if (!clarificationQuestion) {
    const notices: string[] = [];
    if (spellResult.notice) {
      notices.push(spellResult.notice);
    }
    if (langResult.language !== "en" || parsedIntent.foodItems.length >= 2) {
      const summary = summarizeInterpretation({
        intent,
        dishQuery: parsedIntent.foodQuery || undefined,
        foodItems: parsedIntent.foodItems,
        city: parsedIntent.explicitCity || cityOnly || undefined,
        quantity,
        excludedAllergens: parsedIntent.excludedAllergens,
      });
      if (summary) {
        notices.push(`I understood this as: ${summary}.`);
      }
    }
    if (notices.length > 0) {
      interpretationNotice = notices.join(" ");
    }
  }

  return {
    original,
    normalized,
    language: langResult.language,
    intent,
    confidence,
    confidenceBand,
    city: parsedIntent.explicitCity || cityOnly || undefined,
    dishQuery: isDairyCategoryClarify
      ? undefined
      : cartAction.type === "add_dish" && cartAction.dishQuery
        ? cartAction.dishQuery
        : parsedIntent.foodQuery || undefined,
    dishTokens: isDairyCategoryClarify ? [] : parsedIntent.foodTokens,
    foodItems: parsedIntent.foodItems,
    cuisine: parsedIntent.cuisine,
    quantity,
    diet,
    excludedAllergens: parsedIntent.excludedAllergens,
    includedAllergens: parsedIntent.includedAllergens,
    ...(parsedIntent.ingredientQuery ? { ingredientQuery: parsedIntent.ingredientQuery } : {}),
    excludedIngredients: parsedIntent.excludedIngredients,
    recipient: activeRecipient,
    recipientLabel: activeRecipientLabel,
    reference,
    corrections: spellResult.corrections,
    ambiguities: spellResult.ambiguities,
    interpretationNotice,
    clarificationQuestion,
    parsedIntent,
    cartAction,
  };
}
