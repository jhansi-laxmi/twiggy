import type { Order, Restaurant } from "./types";

export type OrderHistoryRange =
  | "today"
  | "yesterday"
  | "last_week"
  | "this_month"
  | "last_n"
  | "all"
  | "restaurant";

export interface ParsedOrderHistoryQuery {
  matched: boolean;
  range: OrderHistoryRange;
  limit?: number;
  restaurantQuery?: string;
}

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000; // Asia/Kolkata = UTC+05:30

function getIstDayStartUtcMs(nowMs: number): number {
  const shifted = new Date(nowMs + IST_OFFSET_MS);
  const utcMidnightShifted = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
    0,
    0,
    0,
    0
  );
  return utcMidnightShifted - IST_OFFSET_MS;
}

/**
 * Computes exact UTC [startMs, endMs) boundaries in Asia/Kolkata timezone.
 */
export function getIstDateRange(
  range: OrderHistoryRange,
  now: Date = new Date()
): { startMs: number; endMs: number } | null {
  const nowMs = now.getTime();
  const todayStart = getIstDayStartUtcMs(nowMs);
  const dayMs = 24 * 60 * 60 * 1000;

  if (range === "today") {
    return { startMs: todayStart, endMs: todayStart + dayMs };
  }
  if (range === "yesterday") {
    return { startMs: todayStart - dayMs, endMs: todayStart };
  }
  if (range === "last_week") {
    return { startMs: todayStart - 6 * dayMs, endMs: todayStart + dayMs };
  }
  if (range === "this_month") {
    const shifted = new Date(nowMs + IST_OFFSET_MS);
    const monthStartShifted = Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      1,
      0,
      0,
      0,
      0
    );
    return { startMs: monthStartShifted - IST_OFFSET_MS, endMs: todayStart + dayMs };
  }
  return null;
}

function parseWordLimit(raw: string): number | undefined {
  const num = raw.match(/\b(\d{1,2})\b/);
  if (num) return Math.max(1, Math.min(50, Number(num[1])));
  const words: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
  };
  for (const [w, n] of Object.entries(words)) {
    if (new RegExp(`\\b${w}\\b`, "i").test(raw)) return n;
  }
  return undefined;
}

/**
 * Recognizes temporal / personal order-history questions across English,
 * Telugu-English, Telugu script, Hindi, and Hinglish.
 * Must NEVER be mistaken for a dish search!
 */
export function parseOrderHistoryQuery(rawMessage: string): ParsedOrderHistoryQuery {
  const trimmed = String(rawMessage || "").trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed) return { matched: false, range: "today" };

  // Never hijack active tracking / cancellation / checkout commands
  if (
    /\b(?:cancel\s+(?:my\s+|the\s+)?order|place\s+(?:my\s+|the\s+)?order|preview\s+(?:my\s+|the\s+)?order|confirm\s+order|track\s+[a-f0-9]{24})\b/i.test(
      lower
    )
  ) {
    return { matched: false, range: "today" };
  }

  // Telugu script / Devanagari Hindi today's order questions
  if (
    /(?:ఈరోజు|ఇవాళ|నేను.*ఆర్డర్|ఆర్డర్.*చేశాను|ఆర్డర్స్)/u.test(trimmed) &&
    /(?:ఏమి|ఏం|చేశాను|చూపించు|ఆర్డర్స్)/u.test(trimmed)
  ) {
    return { matched: true, range: "today" };
  }
  if (
    /(?:आज|कल).*(?:ऑर्डर|आर्डर)/u.test(trimmed) ||
    /(?:मैंने|मेरा).*(?:क्या|कौन\s*सा).*(?:ऑर्डर|आर्डर)/u.test(trimmed)
  ) {
    return {
      matched: true,
      range: /कल/u.test(trimmed) ? "yesterday" : "today",
    };
  }

  // Telugu-English: "nenu ivala em order chesanu?", "ivala order chesina items", "ninna em order chesanu"
  if (
    /\b(?:nenu\s+)?(?:ivala|ivvala|eeroju|eroju|today)\s+(?:em|emi|emiti|what)\s+order\s+(?:chesanu|chesa|chesam|chesindi)\b/i.test(
      lower
    ) ||
    /\b(?:ivala|ivvala|eeroju|eroju)\s+(?:order\s+chesina|na\s+orders?|orders?)\b/i.test(
      lower
    )
  ) {
    return { matched: true, range: "today" };
  }
  if (/\b(?:nenu\s+)?ninna\s+(?:em|emi|emiti)\s+order\s+(?:chesanu|chesa)\b/i.test(lower)) {
    return { matched: true, range: "yesterday" };
  }

  // Hinglish: "aaj maine kya order kiya?", "kal maine kya order kiya?", "mere aaj ke orders dikhao"
  if (
    /\b(?:aaj|aj)\s+(?:maine|mene|mene)?\s*(?:kya|kon\s*sa|kaun\s*sa)\s+order\s+(?:kiya|kara|ki|th[ae])\b/i.test(
      lower
    ) ||
    /\b(?:mere|mera)\s+(?:aaj|aj)\s+k[aei]\s+orders?\b/i.test(lower)
  ) {
    return { matched: true, range: "today" };
  }
  if (/\bkal\s+(?:maine|mene)\s+kya\s+order\s+(?:kiya|kara)\b/i.test(lower)) {
    return { matched: true, range: "yesterday" };
  }

  // English temporal queries
  const restaurantOrdersMatch = trimmed.match(
    /\b(?:my\s+)?orders?\s+from\s+([a-z0-9][a-z0-9\s]{1,50})\??$/i
  );
  if (restaurantOrdersMatch) {
    return {
      matched: true,
      range: "restaurant",
      restaurantQuery: restaurantOrdersMatch[1].trim(),
    };
  }

  const lastNMatch = lower.match(
    /\b(?:show|list|view|get|give|what\s+were|see)?\s*(?:my\s+)?(?:last|recent|past)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+orders?\b/i
  );
  if (lastNMatch) {
    return {
      matched: true,
      range: "last_n",
      limit: parseWordLimit(lastNMatch[1]) || 5,
    };
  }

  if (/\b(?:yesterday(?:'s)?\s+orders?|what\s+did\s+i\s+order\s+yesterday|ordered\s+yesterday)\b/i.test(lower)) {
    return { matched: true, range: "yesterday" };
  }
  if (/\b(?:last\s+week(?:'s)?\s+orders?|past\s+week(?:'s)?\s+orders?|what\s+did\s+i\s+order\s+last\s+week)\b/i.test(lower)) {
    return { matched: true, range: "last_week" };
  }
  if (/\b(?:this\s+month(?:'s)?\s+orders?|orders?\s+this\s+month|what\s+did\s+i\s+order\s+this\s+month)\b/i.test(lower)) {
    return { matched: true, range: "this_month" };
  }

  if (
    /\b(?:what\s+did\s+i\s+order(?:\s+today)?|what\s+is\s+the\s+(?:item|food|dish)\s+i\s+ordered(?:\s+today)?|what\s+(?:item|food|dish)\s+did\s+i\s+order(?:\s+today)?|show\s+(?:my\s+)?today(?:'s)?\s+orders?|my\s+today(?:'s)?\s+orders?|today(?:'s)?\s+orders?|items?\s+i\s+ordered\s+today)\b/i.test(
      lower
    )
  ) {
    const mentionsToday = /\btoday(?:'s)?\b/i.test(lower);
    // For "What is the item I ordered?" without explicit range, default to today's orders
    // (or show most recent if user didn't restrict to today — wait: prompt explicitly groups it under today!).
    void mentionsToday;
    return { matched: true, range: "today" };
  }

  if (/\b(?:show\s+(?:my\s+)?order\s+history|my\s+order\s+history|past\s+orders|all\s+my\s+orders)\b/i.test(lower)) {
    return { matched: true, range: "last_n", limit: 10 };
  }

  return { matched: false, range: "today" };
}

function getOrderTimestampMs(order: Order): number {
  const raw = order.createdAt || order.placed_at || "";
  const ts = raw ? Date.parse(raw) : NaN;
  return Number.isFinite(ts) ? ts : 0;
}

function formatIstTime(isoOrMs: string | number): string {
  const date = typeof isoOrMs === "number" ? new Date(isoOrMs) : new Date(isoOrMs);
  if (!Number.isFinite(date.getTime())) return "time unavailable";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

function formatStatusLabel(status: string): string {
  const s = String(status || "").toLowerCase();
  if (s === "placed") return "Placed";
  if (s === "accepted") return "Accepted";
  if (s === "preparing") return "Preparing";
  if (s === "out_for_delivery") return "Out for delivery";
  if (s === "delivered") return "Delivered";
  if (s === "cancelled") return "Cancelled";
  return status || "Unknown";
}

/**
 * Filters authenticated user orders using Asia/Kolkata (`createdAt`) boundaries
 * and formats a clean, honest summary separating multiple orders and statuses.
 */
export function filterAndFormatOrderHistory(params: {
  orders: Order[];
  query: ParsedOrderHistoryQuery;
  restaurantMap?: Map<string, Restaurant>;
  now?: Date;
}): {
  matchedOrders: Order[];
  markdown: string;
} {
  const { orders, query, restaurantMap = new Map(), now = new Date() } = params;
  const sorted = [...(orders || [])].sort(
    (a, b) => getOrderTimestampMs(b) - getOrderTimestampMs(a)
  );

  let filtered: Order[] = [];
  let periodHeading = "your orders";

  if (query.range === "today" || query.range === "yesterday" || query.range === "last_week" || query.range === "this_month") {
    const bounds = getIstDateRange(query.range, now)!;
    filtered = sorted.filter((o) => {
      const ts = getOrderTimestampMs(o);
      return ts >= bounds.startMs && ts < bounds.endMs;
    });
    periodHeading =
      query.range === "today"
        ? "today"
        : query.range === "yesterday"
          ? "yesterday"
          : query.range === "last_week"
            ? "the past 7 days"
            : "this month";
  } else if (query.range === "restaurant" && query.restaurantQuery) {
    const needle = query.restaurantQuery.toLowerCase();
    filtered = sorted.filter((o) =>
      (o.items || []).some((it) => {
        const rid = String(it.restaurant_id || "").toUpperCase();
        const restName = restaurantMap.get(rid)?.name || "";
        return (
          rid.toLowerCase() === needle ||
          restName.toLowerCase().includes(needle)
        );
      })
    );
    periodHeading = `**${query.restaurantQuery}**`;
  } else {
    const limit = query.limit || 10;
    filtered = sorted.slice(0, limit);
    periodHeading = `your last ${Math.min(limit, filtered.length || limit)} order${limit === 1 ? "" : "s"}`;
  }

  if (filtered.length === 0) {
    if (query.range === "today") {
      return {
        matchedOrders: [],
        markdown: "You haven't placed any orders today.",
      };
    }
    return {
      matchedOrders: [],
      markdown: `You haven't placed any orders for ${periodHeading}.`,
    };
  }

  const sections = filtered.map((order, idx) => {
    const restId = String(order.items?.[0]?.restaurant_id || "").toUpperCase();
    const restName = restaurantMap.get(restId)?.name || restId || "Restaurant";
    const ts = getOrderTimestampMs(order);
    const timeStr = ts > 0 ? formatIstTime(ts) : "time unavailable";
    const statusLabel = formatStatusLabel(order.status);
    const itemsText = (order.items || [])
      .map((it) => `${it.quantity}× **${it.name}**`)
      .join(", ");
    const total = Number(order.total_amount || 0).toFixed(2);
    return `${idx + 1}. **${restName}** · **${statusLabel}** · ${timeStr} (IST)\n   - Items: ${itemsText || "No items recorded"}\n   - Total: ₹${total} · Order ID: \`${order._id}\``;
  });

  const heading =
    query.range === "today"
      ? `You placed **${filtered.length}** order${filtered.length === 1 ? "" : "s"} today (Asia/Kolkata):`
      : query.range === "yesterday"
        ? `You placed **${filtered.length}** order${filtered.length === 1 ? "" : "s"} yesterday (Asia/Kolkata):`
        : query.range === "last_week"
          ? `You placed **${filtered.length}** order${filtered.length === 1 ? "" : "s"} in the past 7 days (Asia/Kolkata):`
          : query.range === "this_month"
            ? `You placed **${filtered.length}** order${filtered.length === 1 ? "" : "s"} this month (Asia/Kolkata):`
            : `Here ${filtered.length === 1 ? "is" : "are"} **${filtered.length}** order${filtered.length === 1 ? "" : "s"} for ${periodHeading}:`;

  return {
    matchedOrders: filtered,
    markdown: `${heading}\n\n${sections.join("\n\n")}`,
  };
}
