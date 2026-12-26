import type { ConversationContext, DietPreference } from "../../types";

export function buildAllergenProfileBlockResponse(params: {
  conflicts: string[];
  prevContext: ConversationContext;
}): { reply: string; nextContext: ConversationContext } {
  const { conflicts, prevContext } = params;
  const reply = `**Allergen safety block:** **${conflicts.join(", ")}** ${conflicts.length === 1 ? "is" : "are"} blocked on your saved profile, so I can't recommend dishes tagged with **${conflicts.join(", ")}** as safe options for you.\n\nIf you're ordering for someone else (e.g. **"for my friend"**), say so explicitly — or if it's a food preference rather than a medical allergy, ask for a temporary one-order exception.`;
  return {
    reply,
    nextContext: {
      ...prevContext,
      includedAllergens: undefined,
      pendingAction: null,
      pendingQuestion: null,
    },
  };
}

export function buildIngredientClarifyResponse(params: {
  ingredient: string;
  isForOther: boolean;
  recipientLabel: string | null;
  effectiveBlockedAllergens: string[];
  prevContext: ConversationContext;
}): { reply: string; nextContext: ConversationContext } {
  const { ingredient, isForOther, recipientLabel, effectiveBlockedAllergens, prevContext } =
    params;
  let reply: string;
  if (!isForOther && effectiveBlockedAllergens.includes("dairy")) {
    reply = `**Dairy is blocked on your saved profile**, so I can't recommend **${ingredient}** items as safe options for you.\n\n*Dataset limitation:* Our menu data only has general \`dairy\` allergen tags and **no complete ingredient list**, so **cheese** and **milk** cannot be individually verified.`;
  } else {
    const forWho = isForOther ? ` for your **${recipientLabel || "friend"}**` : "";
    const friendNote = isForOther
      ? `\n\nPlease confirm if your **${recipientLabel || "friend"}** has any dietary preferences or dairy allergies — I won't apply your personal restrictions automatically.`
      : "";
    reply = `I can't individually verify **${ingredient}** dishes${forWho}.\n\n*Dataset limitation:* Our menu data has general \`dairy\` allergen tags (**not** a complete ingredient list), so **cheese** and **milk** cannot be verified separately. If you'd like dishes tagged with \`dairy\` instead, try asking for **Paneer dishes** (e.g. Paneer Biryani, Paneer Butter Masala) or **desserts** (e.g. Rasmalai, Gulab Jamun, Fruit Custard).${friendNote}`;
  }
  return {
    reply,
    nextContext: {
      ...prevContext,
      ingredientQuery: ingredient,
      pendingAction: "clarify_request",
      pendingQuestion: reply,
    },
  };
}

export function buildSelfSwitchResponse(params: {
  diet: DietPreference;
  formatDietLabel: (d: DietPreference) => string;
  savedAllergens: string[];
  hadDairyPromptBeforeSwitch: boolean;
  city: string;
  prevContext: ConversationContext;
}): { reply: string; nextContext: ConversationContext } {
  const {
    diet,
    formatDietLabel,
    savedAllergens,
    hadDairyPromptBeforeSwitch,
    city,
    prevContext,
  } = params;
  const dietLabel = formatDietLabel(diet);
  const allergenSummary = savedAllergens.length
    ? ` and blocked allergen${savedAllergens.length === 1 ? "" : "s"} (**${savedAllergens.join(", ")}**)`
    : "";
  const dairyConflictNote =
    hadDairyPromptBeforeSwitch && savedAllergens.includes("dairy")
      ? `\n\nSince **dairy** is blocked on your saved profile, I won't recommend dairy-tagged dishes as safe options for you.`
      : "";
  const reply = `Got it — switching this order to **you**! I cleared any previous recipient context and restored your saved profile: **${dietLabel}**${allergenSummary}.${dairyConflictNote}\n\nWhich eligible dish or cuisine would you like to browse in **${city}**?`;
  return {
    reply,
    nextContext: {
      ...prevContext,
      recipient: "self",
      recipientLabel: null,
      pendingAction: null,
      pendingQuestion: null,
    },
  };
}

export function buildDairyCategoryClarifyResponse(params: {
  isForOther: boolean;
  recipientLabel: string | null;
  savedAllergens: string[];
  city: string;
  prevContext: ConversationContext;
}): { reply: string; nextContext: ConversationContext } {
  const { isForOther, recipientLabel, savedAllergens, city, prevContext } = params;
  let reply: string;
  if (!isForOther && savedAllergens.includes("dairy")) {
    reply = `**Dairy is blocked on your saved profile**, so I can't recommend dairy-tagged dishes as safe options for you.\n\nIf you'd like safe alternatives without listed \`dairy\` in **${city}**, tell me a cuisine or dish (for example: **\"dosa\"**, **\"biryani\"**, or **\"healthy food\"**).`;
  } else {
    const forWho = isForOther ? ` for your **${recipientLabel || "friend"}**` : "";
    const restrictionNote = isForOther
      ? `\n\nAlso, please share if your **${recipientLabel || "friend"}** has any dietary preferences (veg, non-veg, Jain, eggetarian) or allergies (including dairy) — I won't apply your personal restrictions automatically.`
      : "";
    reply = `Our menu doesn't list standalone milk/curd groceries — **"dairy products"** could refer to several dishes tagged with \`dairy\`${forWho}. Which type would you like?\n\n- **Paneer dishes:** Paneer Biryani, Paneer Butter Masala, Kadai Paneer, Chilli Paneer, Paneer Tikka Salad\n- **Desserts:** Rasmalai, Gulab Jamun, Fruit Custard, Chocolate Brownie\n- **Rich mains / sides:** Dal Makhani, Pav Bhaji, Aloo Paratha, Veg Thali\n\n*(Based on \`allergens: ["dairy"]\` tags in the Twiggy menu dataset — not guessed ingredients.)*${restrictionNote}`;
  }
  return {
    reply,
    nextContext: {
      ...prevContext,
      recipient: isForOther ? "other" : "self",
      recipientLabel: isForOther ? recipientLabel : null,
      pendingAction: "clarify_request",
      pendingQuestion: reply,
    },
  };
}
