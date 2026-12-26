import {
  filterAndFormatOrderHistory,
  type ParsedOrderHistoryQuery,
} from "../../orderHistoryQuery";
import type { ConversationContext, Order, Restaurant } from "../../types";

export async function handleOrderHistoryQuery(params: {
  commerceApiUrl: string;
  authToken: string;
  histQuery: ParsedOrderHistoryQuery;
  prevContext: ConversationContext;
  loadRestaurantsCached: () => Promise<Restaurant[]>;
}): Promise<{ reply: string; nextContext: ConversationContext }> {
  const { commerceApiUrl, authToken, histQuery, prevContext, loadRestaurantsCached } =
    params;

  let ordersList: Order[] = [];
  let fetchOk = false;
  try {
    const ordRes = await fetch(`${commerceApiUrl}/api/orders/user`, {
      cache: "no-store",
      headers: { Authorization: `Bearer ${authToken}` },
      signal: AbortSignal.timeout(6000),
    });
    if (ordRes.ok) {
      const ordJson = (await ordRes.json()) as { orders?: Order[] };
      ordersList = Array.isArray(ordJson.orders) ? ordJson.orders : [];
      fetchOk = true;
    }
  } catch {
    fetchOk = false;
  }

  if (!fetchOk) {
    return {
      reply:
        "I couldn't retrieve your order history right now. Please try again in a moment.",
      nextContext: { ...prevContext, pendingAction: null, pendingQuestion: null },
    };
  }

  let restMap = new Map<string, Restaurant>();
  try {
    const allRests = await loadRestaurantsCached();
    restMap = new Map(allRests.map((r) => [r.id.toUpperCase(), r]));
  } catch {
    restMap = new Map();
  }

  const formatted = filterAndFormatOrderHistory({
    orders: ordersList,
    query: histQuery,
    restaurantMap: restMap,
  });

  return {
    reply: formatted.markdown,
    nextContext: { ...prevContext, pendingAction: null, pendingQuestion: null },
  };
}
