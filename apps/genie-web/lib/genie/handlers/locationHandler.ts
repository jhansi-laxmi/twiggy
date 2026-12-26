import type { CustomerCoordinates } from "../../deliveryEta";
import type { DeliveryLocationCommandResult } from "../../deliveryLocation";
import type { ConversationContext, UserProfile } from "../../types";

export async function handleSetDeliveryLocation(params: {
  cmd: Extract<DeliveryLocationCommandResult, { matched: true }>;
  commerceApiUrl: string;
  authToken: string;
  authProfile: UserProfile;
  fallbackCity: string;
  prevContext: ConversationContext;
}): Promise<{
  reply: string;
  updatedProfile: UserProfile;
  savedCoords: CustomerCoordinates | null;
  nextContext: ConversationContext;
}> {
  const { cmd, commerceApiUrl, authToken, authProfile, fallbackCity, prevContext } =
    params;

  if (cmd.status !== "valid") {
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

  try {
    const patchRes = await fetch(`${commerceApiUrl}/api/auth/me`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      // Never send user_id; backend derives identity strictly from verified JWT.
      body: JSON.stringify({
        delivery_lat: cmd.lat,
        delivery_lng: cmd.lng,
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
        : cmd.lat;
    const persistedLng =
      typeof patchJson.user.delivery_lng === "number"
        ? patchJson.user.delivery_lng
        : cmd.lng;
    const savedCoords = { lat: persistedLat, lng: persistedLng };
    const keptAddr = patchJson.user.address?.trim()
      ? ` Your saved address (**${patchJson.user.address.trim()}**) and city (**${patchJson.user.city || fallbackCity}**) were preserved.`
      : ` Your city (**${patchJson.user.city || fallbackCity}**) was preserved.`;

    return {
      reply: `Saved your delivery coordinates to your profile:\n- **Latitude:** \`${persistedLat.toFixed(6)}\`\n- **Longitude:** \`${persistedLng.toFixed(6)}\`\n\n${keptAddr} I will use these coordinates for restaurant straight-line distance and ETA calculations.`,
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
