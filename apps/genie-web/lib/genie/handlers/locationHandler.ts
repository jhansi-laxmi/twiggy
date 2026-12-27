import { isValidCoordinates, type CustomerCoordinates } from "../../deliveryEta";
import {
  computeOffsetCoordinates,
  type DeliveryLocationCommandResult,
} from "../../deliveryLocation";
import type { ConversationContext, Restaurant, UserProfile } from "../../types";

export async function handleSetDeliveryLocation(params: {
  cmd: Extract<DeliveryLocationCommandResult, { matched: true }>;
  commerceApiUrl: string;
  authToken: string;
  authProfile: UserProfile;
  fallbackCity: string;
  prevContext: ConversationContext;
  activeRestaurantId?: string;
  lastRestaurantIds?: string[];
  preferredCity?: string;
  loadRestaurants?: () => Promise<Restaurant[]>;
  matchRestaurantsByName?: (
    restaurants: Restaurant[],
    query: string,
    preferredCity?: string,
    preferredIds?: string[]
  ) => Restaurant[];
  shouldAutoSelectRestaurant?: (
    restaurants: Restaurant[],
    query: string,
    preferredCity?: string,
    preferredIds?: string[]
  ) => boolean;
}): Promise<{
  reply: string;
  updatedProfile: UserProfile;
  savedCoords: CustomerCoordinates | null;
  nextContext: ConversationContext;
}> {
  const {
    cmd,
    commerceApiUrl,
    authToken,
    authProfile,
    fallbackCity,
    prevContext,
    activeRestaurantId,
    lastRestaurantIds,
    preferredCity,
    loadRestaurants,
    matchRestaurantsByName,
    shouldAutoSelectRestaurant,
  } = params;

  if (cmd.status === "missing" || cmd.status === "invalid") {
    return {
      reply: cmd.message,
      updatedProfile: authProfile,
      savedCoords: null,
      nextContext: {
        ...prevContext,
        pendingAction: "provide_address",
        pendingQuestion: cmd.message,
      },
    };
  }

  let targetLat: number;
  let targetLng: number;
  let relativeNote = "";

  if (cmd.status === "relative") {
    if (!loadRestaurants) {
      return {
        reply:
          "I couldn't look up the reference restaurant right now. Please share the restaurant name or ID and try again.",
        updatedProfile: authProfile,
        savedCoords: null,
        nextContext: {
          ...prevContext,
          pendingAction: "clarify_request",
          pendingQuestion: "Which restaurant should I measure the distance from?",
        },
      };
    }

    let allRestaurants: Restaurant[] = [];
    try {
      allRestaurants = await loadRestaurants();
    } catch (err) {
      return {
        reply: `I couldn't load restaurant coordinates to calculate your delivery location: ${
          err instanceof Error ? err.message : "Service temporarily unavailable."
        }`,
        updatedProfile: authProfile,
        savedCoords: null,
        nextContext: prevContext,
      };
    }

    const preferredIds = [
      ...(activeRestaurantId ? [activeRestaurantId.toUpperCase()] : []),
      ...(lastRestaurantIds || []).map((id) => id.toUpperCase()),
    ];

    let refRestaurant: Restaurant | undefined;
    let ambiguousMatches: Restaurant[] = [];

    if (cmd.referenceRestaurantId) {
      const targetId = cmd.referenceRestaurantId.toUpperCase();
      refRestaurant = allRestaurants.find((r) => r.id.toUpperCase() === targetId);
      if (!refRestaurant) {
        const msg = `I couldn't find restaurant **${targetId}** to calculate your delivery coordinates. Please double-check the restaurant ID or name.`;
        return {
          reply: msg,
          updatedProfile: authProfile,
          savedCoords: null,
          nextContext: {
            ...prevContext,
            pendingAction: "clarify_request",
            pendingQuestion: msg,
          },
        };
      }
    } else if (cmd.referenceRestaurantQuery && matchRestaurantsByName) {
      const matches = matchRestaurantsByName(
        allRestaurants,
        cmd.referenceRestaurantQuery,
        preferredCity || fallbackCity,
        preferredIds
      );
      if (matches.length === 1) {
        refRestaurant = matches[0];
      } else if (matches.length > 1) {
        const auto = shouldAutoSelectRestaurant
          ? shouldAutoSelectRestaurant(
              allRestaurants,
              cmd.referenceRestaurantQuery,
              preferredCity || fallbackCity,
              preferredIds
            )
          : false;
        if (auto) refRestaurant = matches[0];
        else ambiguousMatches = matches.slice(0, 6);
      } else {
        const msg = `I couldn't find a restaurant matching **"${cmd.referenceRestaurantQuery}"** to calculate your delivery coordinates. Please share the exact restaurant name or ID.`;
        return {
          reply: msg,
          updatedProfile: authProfile,
          savedCoords: null,
          nextContext: {
            ...prevContext,
            pendingAction: "clarify_request",
            pendingQuestion: msg,
          },
        };
      }
    } else if (activeRestaurantId) {
      const activeId = activeRestaurantId.toUpperCase();
      refRestaurant = allRestaurants.find((r) => r.id.toUpperCase() === activeId);
    } else if (lastRestaurantIds && lastRestaurantIds.length === 1) {
      const singleId = lastRestaurantIds[0].toUpperCase();
      refRestaurant = allRestaurants.find((r) => r.id.toUpperCase() === singleId);
    } else if (lastRestaurantIds && lastRestaurantIds.length > 1) {
      ambiguousMatches = lastRestaurantIds
        .map((id) => allRestaurants.find((r) => r.id.toUpperCase() === id.toUpperCase()))
        .filter((r): r is Restaurant => Boolean(r))
        .slice(0, 6);
    }

    if (ambiguousMatches.length > 0) {
      const list = ambiguousMatches
        .map((r) => `- **${r.name}** (${r.id}) — ${r.city}`)
        .join("\n");
      const msg = `Which restaurant should I calculate **${cmd.distanceKm} km ${cmd.direction}** from?\n${list}\n\nPlease reply with the exact restaurant name or ID (for example, **"Update my delivery address ${cmd.distanceKm} km ${cmd.direction} of ${ambiguousMatches[0].id}"**).`;
      return {
        reply: msg,
        updatedProfile: authProfile,
        savedCoords: null,
        nextContext: {
          ...prevContext,
          lastRestaurantIds: ambiguousMatches.map((r) => r.id),
          pendingAction: "clarify_request",
          pendingQuestion: "Which restaurant should I measure from?",
        },
      };
    }

    if (!refRestaurant) {
      const msg = `Which restaurant should I calculate **${cmd.distanceKm} km ${cmd.direction}** from? Open or mention a restaurant name or ID first (for example, **"Update my delivery address ${cmd.distanceKm} km ${cmd.direction} of R031"**).`;
      return {
        reply: msg,
        updatedProfile: authProfile,
        savedCoords: null,
        nextContext: {
          ...prevContext,
          pendingAction: "clarify_request",
          pendingQuestion: msg,
        },
      };
    }

    if (!isValidCoordinates(refRestaurant.lat, refRestaurant.lng)) {
      const msg = `Exact coordinates are unavailable for **${refRestaurant.name}** (${refRestaurant.id}), so I can't calculate a point **${cmd.distanceKm} km ${cmd.direction}** from it. Please choose another restaurant or enter your delivery coordinates directly.`;
      return {
        reply: msg,
        updatedProfile: authProfile,
        savedCoords: null,
        nextContext: {
          ...prevContext,
          pendingAction: "provide_address",
          pendingQuestion: msg,
        },
      };
    }

    const computed = computeOffsetCoordinates(
      refRestaurant.lat,
      refRestaurant.lng,
      cmd.distanceKm,
      cmd.direction
    );
    if (!computed) {
      const msg = `Unable to calculate valid coordinates **${cmd.distanceKm} km ${cmd.direction}** from **${refRestaurant.name}** (${refRestaurant.id}). Please try a smaller distance.`;
      return {
        reply: msg,
        updatedProfile: authProfile,
        savedCoords: null,
        nextContext: {
          ...prevContext,
          pendingAction: "provide_address",
          pendingQuestion: msg,
        },
      };
    }

    targetLat = computed.lat;
    targetLng = computed.lng;
    const distLabel =
      cmd.distanceKm < 1
        ? `${Math.round(cmd.distanceKm * 1000)} m`
        : `${cmd.distanceKm} km`;
    relativeNote = ` (**${distLabel} ${cmd.direction}** of **${refRestaurant.name}** [${refRestaurant.id}])`;
  } else {
    targetLat = cmd.lat;
    targetLng = cmd.lng;
  }

  try {
    const patchRes = await fetch(`${commerceApiUrl}/api/auth/me`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      // Never send user_id; backend derives identity strictly from verified JWT.
      body: JSON.stringify({
        delivery_lat: targetLat,
        delivery_lng: targetLng,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const patchJson = (await patchRes.json().catch(() => ({}))) as {
      success?: boolean;
      message?: string;
      user?: UserProfile;
    };
    if (!patchRes.ok || !patchJson.success || !patchJson.user) {
      return {
        reply: `I could **not** save your delivery coordinates: ${patchJson.message || `API returned HTTP ${patchRes.status}`}.`,
        updatedProfile: authProfile,
        savedCoords: null,
        nextContext: prevContext,
      };
    }

    const persistedLat =
      typeof patchJson.user.delivery_lat === "number"
        ? patchJson.user.delivery_lat
        : targetLat;
    const persistedLng =
      typeof patchJson.user.delivery_lng === "number"
        ? patchJson.user.delivery_lng
        : targetLng;
    const savedCoords = { lat: persistedLat, lng: persistedLng };
    const keptAddr = patchJson.user.address?.trim()
      ? ` Your saved address (**${patchJson.user.address.trim()}**) and city (**${patchJson.user.city || fallbackCity}**) were preserved.`
      : ` Your city (**${patchJson.user.city || fallbackCity}**) was preserved.`;

    return {
      reply: `Saved your delivery coordinates${relativeNote} to your profile:\n- **Latitude:** \`${persistedLat.toFixed(6)}\`\n- **Longitude:** \`${persistedLng.toFixed(6)}\`\n\n${keptAddr} I will use these coordinates for restaurant straight-line distance and ETA calculations.`,
      updatedProfile: patchJson.user,
      savedCoords,
      nextContext: {
        ...prevContext,
        pendingAction: null,
        pendingQuestion: null,
      },
    };
  } catch (err) {
    return {
      reply: `I could **not** save your delivery coordinates: ${
        err instanceof Error ? err.message : "Unable to reach Commerce API."
      }`,
      updatedProfile: authProfile,
      savedCoords: null,
      nextContext: prevContext,
    };
  }
}
