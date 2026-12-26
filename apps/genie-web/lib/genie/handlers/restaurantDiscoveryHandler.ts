import {
  buildRestaurantSearchMcpArgs,
  formatRatingConditionLabel,
  matchesRatingCondition,
  type ParsedRestaurantRatingQuery,
} from "../../restaurantRatingFilter";
import type { ConversationContext, Restaurant } from "../../types";

export async function handleRestaurantDiscovery(params: {
  ratingQuery: ParsedRestaurantRatingQuery;
  nluCity?: string;
  nluCuisine?: string;
  fallbackCity: string;
  prevContext: ConversationContext;
  formatPriceRange: (band?: number) => string;
  enrichRestaurant: (r: Restaurant) => Restaurant;
  invokeSearch: (args: Record<string, unknown>) => Promise<{ restaurants?: Restaurant[]; message?: string }>;
}): Promise<{
  reply: string;
  restaurants: Restaurant[];
  nextContext: ConversationContext;
}> {
  const {
    ratingQuery,
    nluCity,
    nluCuisine,
    fallbackCity,
    prevContext,
    formatPriceRange,
    enrichRestaurant,
    invokeSearch,
  } = params;

  const targetCity = ratingQuery.explicitCity || nluCity || prevContext.city || fallbackCity;
  const targetCuisine =
    ratingQuery.cuisine ||
    (ratingQuery.isFollowUpOnly ? prevContext.cuisine : undefined) ||
    nluCuisine;
  const activeCondition = ratingQuery.condition;
  const sortTopRated =
    ratingQuery.isTopRated ||
    !activeCondition ||
    activeCondition.op === "gt" ||
    activeCondition.op === "gte";

  const mcpArgs = buildRestaurantSearchMcpArgs({
    city: targetCity,
    cuisine: targetCuisine,
    condition: activeCondition,
    sortTopRated,
    isOpen: true,
  });

  const data = await invokeSearch(mcpArgs);
  const rawList = Array.isArray(data.restaurants) ? data.restaurants : [];

  const matchedPlaces = rawList
    .filter(
      (r) =>
        r.is_open &&
        r.city.toLowerCase() === targetCity.toLowerCase() &&
        (!targetCuisine || r.cuisine.toLowerCase() === targetCuisine.toLowerCase()) &&
        matchesRatingCondition(r.rating, activeCondition)
    )
    .map(enrichRestaurant)
    .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || a.name.localeCompare(b.name));

  const displayPlaces =
    activeCondition || targetCuisine ? matchedPlaces : matchedPlaces.slice(0, 6);

  const filterParts: string[] = [];
  if (targetCuisine) filterParts.push(`**${targetCuisine}**`);
  if (activeCondition) filterParts.push(`**${formatRatingConditionLabel(activeCondition)}**`);
  const filterLabel = filterParts.length ? ` matching ${filterParts.join(" · ")}` : "";

  let reply: string;
  if (displayPlaces.length === 0) {
    reply = `No open restaurants in **${targetCity}** matched${filterLabel || " your request"}. Try adjusting the rating threshold or cuisine.`;
  } else {
    const lines = displayPlaces
      .map(
        (r) =>
          `- **${r.name}** (${r.id}) — ${r.cuisine} · ${typeof r.rating === "number" ? `${r.rating.toFixed(1)} / 5` : "Not rated"} · ${formatPriceRange(r.price_band)}`
      )
      .join("\n");
    const heading = activeCondition
      ? `Found **${displayPlaces.length}** open restaurant${displayPlaces.length === 1 ? "" : "s"} in **${targetCity}**${filterLabel}:`
      : `Here are **${displayPlaces.length}** top-rated open restaurant${displayPlaces.length === 1 ? "" : "s"} in **${targetCity}**${targetCuisine ? ` (${targetCuisine})` : ""}:`;
    reply = `${heading}\n${lines}\n\nAsk for any restaurant's menu, or refine the rating (for example, **"Only above 4.5"**)!`;
  }

  return {
    reply,
    restaurants: displayPlaces,
    nextContext: {
      ...prevContext,
      city: targetCity,
      cuisine: targetCuisine,
      foodQuery: undefined,
      foodTokens: undefined,
      activeRestaurantId: undefined,
      lastSearchKind: "restaurants",
      restaurantRatingFilter: activeCondition,
      restaurantSortTopRated: sortTopRated,
      lastRestaurantIds: displayPlaces.map((r) => r.id),
      pendingAction: null,
      pendingQuestion: null,
    },
  };
}
