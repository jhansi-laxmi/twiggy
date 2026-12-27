"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  LocateFixed,
  Maximize2,
  Plus,
  ReceiptText,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import { AVERAGE_DELIVERY_SPEED_KMH, formatDistanceKm } from "@/lib/deliveryEta";
import {
  buildGenieSessionPayload,
  loadAndValidateGenieSession,
} from "@/lib/genieSession";
import {
  FALLBACK_DISH_IMAGE,
  estimateDeliveryMinutes,
  getCuisineImage,
  getDishImage,
} from "@/lib/media";
import { checkDishAllergens } from "@/lib/queryMatcher";
import type {
  ConversationContext,
  Dish,
  GenieMessage,
  OrderPreview,
  Restaurant,
  RestaurantLocationData,
  ToolTrace,
} from "@/lib/types";
import { useTwiggy } from "@/components/TwiggyContext";
import { DietIndicator, PriceBand, RatingBadge, SpiceLabel } from "@/components/EditorialBadges";
import { FormattedText } from "@/components/FormattedText";
import LiveDeliveryCountdown from "@/components/LiveDeliveryCountdown";
import RestaurantMap from "@/components/RestaurantMap";

const SUGGESTED_PROMPTS = [
  "Order something spicy under ₹300, no peanuts, I am vegetarian",
  "Show me a light Jain lunch",
  "Menu for R001",
  "Something nice",
  "View cart",
  "Preview order",
];

function ToolActivityPanel({ traces }: { traces: ToolTrace[] }) {
  const [open, setOpen] = useState(false);
  if (!traces.length) return null;

  const running = traces.some((t) => t.status === "running");
  const failed = traces.some((t) => t.status === "error");
  const totalMs = traces.reduce((s, t) => s + (t.durationMs || 0), 0);

  return (
    <div className="mt-3 overflow-hidden rounded-lg border border-[#E7E2D8] bg-[#F6F3ED] text-xs">
      <button
        type="button"
        onClick={() => setOpen((p) => !p)}
        className="flex w-full items-center justify-between px-3 py-2 text-left text-[#57534E] transition hover:text-[#1C1917]"
      >
        <span className="inline-flex items-center gap-2 font-mono text-[11px]">
          <Terminal className="h-3.5 w-3.5 text-[#C84B1F]" />
          MCP tool activity · {traces.length} call{traces.length > 1 ? "s" : ""}
          {totalMs > 0 ? ` · ${totalMs}ms` : ""}
          {running ? (
            <Loader2 className="h-3 w-3 animate-spin text-[#C84B1F]" />
          ) : failed ? (
            <XCircle className="h-3 w-3 text-[#9F1239]" />
          ) : (
            <CheckCircle2 className="h-3 w-3 text-[#2E6A4E]" />
          )}
        </span>
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
      </button>

      {open && (
        <div className="space-y-2 border-t border-[#E7E2D8] bg-white p-3">
          {traces.map((t) => (
            <div key={`${t.step}-${t.tool}`} className="rounded border border-[#ECE7DE] p-2.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                <span className="font-semibold text-[#1C1917]">
                  {t.step}. {t.tool}
                </span>
                <span
                  className={
                    t.status === "ok"
                      ? "text-[#2E6A4E]"
                      : t.status === "error"
                        ? "text-[#9F1239]"
                        : "text-[#C84B1F]"
                  }
                >
                  {t.status}
                  {t.durationMs !== undefined ? ` · ${t.durationMs}ms` : ""}
                </span>
              </div>
              {t.summary && <p className="mt-1 text-[11px] text-[#78716C]">{t.summary}</p>}
              {t.args && Object.keys(t.args).length > 0 && (
                <pre className="mt-1.5 overflow-x-auto rounded bg-[#FAF9F6] p-2 font-mono text-[10px] text-[#57534E]">
                  {JSON.stringify(t.args, null, 2)}
                </pre>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function DishRecommendations({
  dishes,
  onAdd,
  compact = false,
}: {
  dishes: Dish[];
  onAdd: (dishId: string) => void;
  compact?: boolean;
}) {
  const [filter, setFilter] = useState("");
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return dishes;
    return dishes.filter(
      (d) =>
        d.name.toLowerCase().includes(q) ||
        (d.restaurantName || "").toLowerCase().includes(q)
    );
  }, [dishes, filter]);

  if (!dishes.length) return null;

  return (
    <div className="mt-4 overflow-hidden rounded-lg border border-[#E7E2D8] bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E7E2D8] bg-[#FAF9F6] px-4 py-2.5">
        <p className="text-xs font-semibold text-[#1C1917]">
          Recommended dishes{" "}
          <span className="font-normal text-[#78716C]">· showing all {dishes.length}</span>
        </p>
        {dishes.length > 6 && (
          <div className="flex items-center gap-1.5 rounded border border-[#E7E2D8] bg-white px-2.5 py-1">
            <Search className="h-3 w-3 text-[#78716C]" />
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter dishes…"
              className="w-32 bg-transparent text-[11px] text-[#1C1917] focus:outline-none"
            />
          </div>
        )}
      </div>

      <div className={`clean-scroll overflow-y-auto p-3 ${compact ? "max-h-[300px]" : "max-h-[420px]"}`}>
        <div className={compact ? "grid grid-cols-1 gap-2.5" : "grid gap-3 sm:grid-cols-2"}>
          {filtered.map((dish) => (
            <div
              key={dish.id}
              className="flex gap-3 rounded-lg border border-[#ECE7DE] bg-[#FAF9F6]/60 p-2.5 transition hover:border-[#CFC8BA] hover:bg-white"
            >
              <div className="h-20 w-20 shrink-0 overflow-hidden rounded-md bg-[#F3F0EA]">
                <img
                  src={getDishImage(dish.name, dish.cuisine)}
                  alt={dish.name}
                  onError={(e) => {
                    e.currentTarget.onerror = null;
                    e.currentTarget.src = FALLBACK_DISH_IMAGE;
                  }}
                  className="h-full w-full object-cover"
                />
              </div>
              <div className="flex min-w-0 flex-1 flex-col justify-between">
                <div>
                  <div className="flex items-center gap-1.5">
                    <DietIndicator type={dish.veg_type} />
                    <p className="truncate text-xs font-semibold text-[#1C1917]">{dish.name}</p>
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-[#78716C]">
                    {dish.restaurantName || dish.restaurant_id} ·{" "}
                    <span className="font-mono text-[10px] text-[#A8A29E]">{dish.id}</span>
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-[#78716C]">
                    <RatingBadge rating={dish.rating} />
                    <SpiceLabel level={dish.spice_level} />
                    {dish.jain_friendly && (
                      <span className="font-semibold text-[#2E6A4E]">Jain</span>
                    )}
                    {(dish.prep_minutes !== undefined || dish.estimated_eta_minutes !== undefined) && (
                      <span className="inline-flex items-center gap-0.5">
                        <Clock className="h-2.5 w-2.5" />{" "}
                        {estimateDeliveryMinutes(
                          dish.prep_minutes,
                          dish.distance_km,
                          dish.estimated_eta_minutes,
                          dish.delivery_available
                        )}
                      </span>
                    )}
                    {formatDistanceKm(dish.distance_km) && (
                      <span>{formatDistanceKm(dish.distance_km)}</span>
                    )}
                  </div>
                  {dish.allergens?.length > 0 && (
                    <p className="mt-0.5 truncate text-[10px] capitalize text-[#9F1239]">
                      Contains {dish.allergens.join(", ")}
                    </p>
                  )}
                  {dish.allergenStatus === "unknown" && (
                    <p className="mt-0.5 text-[10px] font-medium text-[#B45309]">
                      Allergen info missing — verify with restaurant
                    </p>
                  )}
                </div>
                <div className="mt-2 flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#1C1917]">₹{dish.price}</span>
                  <button
                    type="button"
                    onClick={() => onAdd(dish.id)}
                    className="inline-flex items-center gap-1 rounded-full border border-[#1C1917] px-2.5 py-0.5 text-[11px] font-semibold text-[#1C1917] transition hover:bg-[#1C1917] hover:text-white"
                  >
                    <Plus className="h-3 w-3" /> Add
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function RestaurantRecommendations({
  restaurants,
  onAskMenu,
  onNavigate,
  compact = false,
}: {
  restaurants: Restaurant[];
  onAskMenu: (name: string) => void;
  onNavigate?: () => void;
  compact?: boolean;
}) {
  if (!restaurants.length) return null;
  return (
    <div className={`mt-3 grid gap-3 ${compact ? "grid-cols-1" : "sm:grid-cols-2"}`}>
      {restaurants.slice(0, 6).map((r) => (
        <div
          key={r.id}
          className="overflow-hidden rounded-lg border border-[#E7E2D8] bg-[#FAF9F6] p-3 transition hover:border-[#1C1917] hover:bg-white"
        >
          <div className="flex items-start gap-3">
            <img
              src={getCuisineImage(r.cuisine)}
              alt={r.name}
              className="h-16 w-16 shrink-0 rounded-md object-cover"
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-2">
                <p className="truncate text-sm font-semibold text-[#1C1917]">{r.name}</p>
                <RatingBadge rating={r.rating} />
              </div>
              <p className="mt-0.5 text-[11px] text-[#78716C]">
                {r.cuisine} · {r.city}
              </p>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] text-[#57534E]">
                <span className="inline-flex items-center gap-0.5">
                  <Clock className="h-2.5 w-2.5" />{" "}
                  {estimateDeliveryMinutes(
                    r.prep_minutes,
                    r.distance_km,
                    r.estimated_eta_minutes,
                    r.delivery_available
                  )}
                </span>
                {formatDistanceKm(r.distance_km) && (
                  <span>{formatDistanceKm(r.distance_km)}</span>
                )}
                {r.open_hours && <span>{r.open_hours}</span>}
                <PriceBand band={r.price_band} />
                <span
                  className={`font-semibold ${
                    r.is_open ? "text-[#2E6A4E]" : "text-[#9F1239]"
                  }`}
                >
                  {r.is_open ? "Open now" : "Closed"}
                </span>
              </div>
            </div>
          </div>

          <div className="mt-2.5 flex items-center gap-2 border-t border-[#ECE7DE] pt-2">
            <button
              type="button"
              onClick={() => onAskMenu(`Menu for ${r.name}`)}
              className="rounded-full bg-[#1C1917] px-3 py-1 text-[10px] font-semibold text-white transition hover:bg-[#C84B1F]"
            >
              Ask for menu
            </button>
            <Link
              href={`/restaurants/${r.id}`}
              onClick={() => onNavigate?.()}
              className="rounded-full border border-[#E7E2D8] bg-white px-3 py-1 text-[10px] font-semibold text-[#1C1917] transition hover:border-[#1C1917]"
            >
              Open page
            </Link>
          </div>
        </div>
      ))}
    </div>
  );
}

function OrderPreviewCard({
  preview,
  busy,
  onConfirm,
}: {
  preview: OrderPreview;
  busy: boolean;
  onConfirm: () => Promise<void>;
}) {
  const restaurantId = preview.items[0]?.restaurant_id || "—";
  const threshold = preview.extra_confirmation_threshold ?? 2000;
  const requiresExtra =
    Boolean(preview.requires_extra_confirmation) || preview.total_amount > threshold;

  return (
    <div
      data-testid="order-preview-card"
      className="mt-4 overflow-hidden rounded-xl border border-[#C84B1F]/35 bg-[#FBF0EB]/70 text-xs shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EED9CE] bg-white/80 px-4 py-2.5">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[#1C1917]">
          <ReceiptText className="h-4 w-4 text-[#C84B1F]" />
          Order Preview
        </span>
        <span className="rounded-full bg-[#EDF5F0] px-2.5 py-0.5 font-mono text-[10px] font-semibold text-[#2E6A4E]">
          Not placed yet
        </span>
      </div>

      <div className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#57534E]">
          <span>
            Restaurant: <strong className="font-mono text-[#1C1917]">{restaurantId}</strong>
          </span>
          <span className="font-mono text-[10px] text-[#78716C]">
            ID: {preview.confirmation_id}
          </span>
        </div>

        {/* Itemized list */}
        <div className="divide-y divide-[#ECE7DE] rounded-lg border border-[#E7E2D8] bg-white">
          {preview.items.map((item) => (
            <div
              key={`${item.dish_id}-${item.restaurant_id}`}
              className="flex items-center justify-between gap-3 px-3 py-2 text-[11px]"
            >
              <div className="min-w-0">
                <p className="truncate font-medium text-[#1C1917]">
                  {item.quantity}× {item.name}
                </p>
                <p className="font-mono text-[10px] text-[#78716C]">
                  {item.dish_id} · ₹{item.price.toFixed(2)} each
                </p>
              </div>
              <span className="shrink-0 font-semibold text-[#1C1917]">
                ₹{(item.price * item.quantity).toFixed(2)}
              </span>
            </div>
          ))}
        </div>

        {/* Delivery details */}
        <div className="space-y-1 rounded-lg border border-[#E7E2D8] bg-white/90 px-3 py-2.5 text-[11px] text-[#57534E]">
          <p>
            <strong className="text-[#1C1917]">Delivery address:</strong>{" "}
            {preview.delivery_address || "Not provided"}
          </p>
          {typeof preview.distance_km === "number" && (
            <p>
              <strong className="text-[#1C1917]">Distance:</strong>{" "}
              {formatDistanceKm(preview.distance_km) || `${preview.distance_km.toFixed(1)} km`}
            </p>
          )}
          {preview.delivery_available === false ? (
            <p className="rounded bg-[#FEF2F2] px-2 py-1 text-[#9F1239]">
              {preview.eta_unavailable_reason ||
                "Delivery unavailable: exceeds the local delivery range. Update your delivery coordinates."}
            </p>
          ) : typeof preview.estimated_eta_minutes === "number" ? (
            <p className="inline-flex flex-wrap items-center gap-1">
              <Clock className="h-3 w-3 text-[#C84B1F]" />
              <strong className="text-[#1C1917]">ETA: {preview.estimated_eta_minutes} min</strong>{" "}
              (prep {preview.prep_minutes ?? "?"} min + travel {preview.travel_minutes ?? "?"} min
              @ {preview.delivery_speed_kmh ?? AVERAGE_DELIVERY_SPEED_KMH} km/h)
            </p>
          ) : (
            <p className="text-[#78716C]">
              ETA unavailable until valid delivery coordinates are confirmed.
            </p>
          )}
        </div>

        {/* Total & expiry */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EED9CE] pt-2.5">
          <span className="text-[11px] text-[#78716C]">
            Valid for {preview.expires_in_seconds}s · Explicit approval required
          </span>
          <span className="text-sm font-semibold text-[#1C1917]">
            Total: ₹{preview.total_amount.toFixed(2)}
          </span>
        </div>

        {requiresExtra && (
          <p className="rounded-lg border border-[#B45309]/40 bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">
            <strong>High-value order (&gt; ₹{threshold}):</strong> Please explicitly approve the
            full amount <strong>₹{preview.total_amount.toFixed(2)}</strong> before placing.
          </p>
        )}

        <button
          type="button"
          disabled={busy}
          onClick={() => void onConfirm()}
          className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#2E6A4E] px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-[#24563F] disabled:opacity-40 sm:w-auto"
        >
          <CheckCircle2 className="h-4 w-4" />
          {requiresExtra
            ? `Approve ₹${preview.total_amount.toFixed(2)} & place order`
            : `Confirm & place order · ₹${preview.total_amount.toFixed(2)}`}
        </button>
      </div>
    </div>
  );
}

export interface GenieChatProps {
  mode?: "page" | "floating";
  initialPrompt?: string;
  onClose?: () => void;
  onExpand?: () => void;
}

export function GenieChat({
  mode = "page",
  initialPrompt,
  onClose,
  onExpand,
}: GenieChatProps) {
  const isFloating = mode === "floating";
  const router = useRouter();
  const {
    userId,
    user,
    authToken,
    setAuthOpen,
    city,
    deliveryAddress,
    setDeliveryAddress,
    addressConfirmed,
    pendingAddresses,
    geocoding,
    geocodeError,
    resolveAddress,
    confirmResolvedAddress,
    editAddress,
    customerCoords,
    coordsError,
    locating,
    setCustomerCoords,
    clearCustomerCoords,
    locateCustomer,
    cart,
    preview,
    setPreview,
    addToCart,
    refreshCart,
    refreshOrders,
    confirmOrder,
    showToast,
    busy,
  } = useTwiggy();

  const [messages, setMessages] = useState<GenieMessage[]>([]);
  const [conversationContext, setConversationContext] = useState<ConversationContext>({});
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [previewingMessageId, setPreviewingMessageId] = useState<string | null>(null);
  const [activeRestaurant, setActiveRestaurant] = useState<Restaurant | null>(null);
  const [coordsOpen, setCoordsOpen] = useState(false);
  const [latDraft, setLatDraft] = useState("");
  const [lngDraft, setLngDraft] = useState("");
  const endRef = useRef<HTMLDivElement | null>(null);
  const previewInFlightRef = useRef(false);
  const ranInitialPrompt = useRef(false);
  const sessionLoadedFor = useRef<string | null>(null);
  const storageKey = `twiggy_genie_session_${userId || "guest-user"}`;

  const persistSessionNow = () => {
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify(
          buildGenieSessionPayload({
            messages,
            context: conversationContext,
            activeRestaurant,
          })
        )
      );
    } catch {
      // Ignore quota errors cleanly
    }
  };

  // Restore isolated per-user conversation history & structured context (versioned + TTL-checked)
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const raw = localStorage.getItem(storageKey);
        const loaded = loadAndValidateGenieSession(raw);
        if (loaded.status === "valid") {
          setMessages(loaded.messages);
          setConversationContext(loaded.context);
          setActiveRestaurant(loaded.activeRestaurant);
        } else {
          if (raw) localStorage.removeItem(storageKey);
          setMessages([]);
          setConversationContext({});
          setActiveRestaurant(null);
        }
      } catch {
        setMessages([]);
        setConversationContext({});
        setActiveRestaurant(null);
      }
      sessionLoadedFor.current = storageKey;
    }, 0);
    return () => clearTimeout(timer);
  }, [storageKey]);

  // Persist versioned, TTL-stamped per-user conversation state (never shared across users)
  useEffect(() => {
    if (sessionLoadedFor.current !== storageKey) return;
    if (sending) return;
    persistSessionNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey, messages, conversationContext, activeRestaurant, sending]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  const sendMessage = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;

    const userMsg: GenieMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: trimmed,
      timestamp: new Date().toISOString(),
    };
    const botId = `a-${Date.now()}`;
    const botPlaceholder: GenieMessage = {
      id: botId,
      role: "assistant",
      content: "",
      timestamp: new Date().toISOString(),
      toolTraces: [],
      isStreaming: true,
    };

    setMessages((prev) => [...prev, userMsg, botPlaceholder]);
    setSending(true);

    const updateBot = (fn: (m: GenieMessage) => GenieMessage) =>
      setMessages((prev) => prev.map((m) => (m.id === botId ? fn(m) : m)));

    try {
      const history = messages
        .filter((m) => !m.isStreaming && m.content)
        .slice(-8)
        .map((m) => ({ role: m.role, content: m.content }));

      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }

      const response = await fetch("/api/genie", {
        method: "POST",
        headers,
        body: JSON.stringify({
          message: trimmed,
          userId: userId || "unauthenticated",
          city,
          deliveryAddress,
          addressConfirmed,
          ...(customerCoords
            ? { customerLat: customerCoords.lat, customerLng: customerCoords.lng }
            : {}),
          confirmationId: preview?.confirmation_id,
          activeRestaurantId: activeRestaurant?.id,
          conversationContext,
          history,
        }),
      });

      if (!response.ok || !response.body) {
        const errData = await response.json().catch(() => ({}));
        if (response.status === 401) {
          setAuthOpen(true);
        }
        updateBot((m) => ({
          ...m,
          content:
            (errData as { message?: string }).message ||
            "Genie could not complete this request.",
          isStreaming: false,
        }));
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() || "";

        for (const block of blocks) {
          if (!block.trim()) continue;
          let event = "message";
          let dataRaw = "";
          for (const line of block.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) dataRaw += line.slice(5).trim();
          }
          if (!dataRaw) continue;
          let payload: Record<string, unknown>;
          try {
            payload = JSON.parse(dataRaw);
          } catch {
            continue;
          }

          if (event === "tool_call") {
            updateBot((m) => ({
              ...m,
              toolTraces: [
                ...(m.toolTraces || []),
                {
                  step: Number(payload.step),
                  tool: String(payload.tool),
                  args: (payload.args as Record<string, unknown>) || {},
                  status: "running",
                },
              ],
            }));
          } else if (event === "tool_result") {
            const trace = payload as unknown as ToolTrace;
            updateBot((m) => ({
              ...m,
              toolTraces: (m.toolTraces || []).map((t) =>
                t.step === trace.step ? { ...t, ...trace } : t
              ),
            }));
          } else if (event === "token") {
            updateBot((m) => ({
              ...m,
              content: m.content + String(payload.text || ""),
            }));
          } else if (event === "dishes") {
            updateBot((m) => ({ ...m, dishes: payload.dishes as Dish[] }));
          } else if (event === "active_restaurant") {
            if (payload.restaurant) {
              setActiveRestaurant(payload.restaurant as Restaurant);
            }
          } else if (event === "restaurants") {
            updateBot((m) => ({ ...m, restaurants: payload.restaurants as Restaurant[] }));
          } else if (event === "location") {
            updateBot((m) => ({
              ...m,
              location: (payload.location as RestaurantLocationData) || null,
            }));
          } else if (event === "delivery_coords") {
            if (payload.lat !== undefined && payload.lng !== undefined) {
              setCustomerCoords(payload.lat, payload.lng);
            }
          } else if (event === "cart_updated") {
            const items = Array.isArray(payload.items)
              ? (payload.items as GenieMessage["cartItems"])
              : [];
            updateBot((m) => ({ ...m, cartUpdated: true, cartItems: items }));
          } else if (event === "preview") {
            const p = payload.preview as OrderPreview;
            setPreview(p);
            updateBot((m) => ({ ...m, preview: p }));
          } else if (event === "preview_cleared") {
            setPreview(null);
            updateBot((m) => ({ ...m, preview: null }));
          } else if (event === "order") {
            updateBot((m) => ({ ...m, order: payload.order as GenieMessage["order"] }));
            await refreshCart();
            await refreshOrders();
          } else if (event === "suggested_cities") {
            const cities = Array.isArray(payload.cities) ? (payload.cities as string[]) : [];
            updateBot((m) => ({ ...m, suggestedCities: cities }));
          } else if (event === "context") {
            if (payload.context && typeof payload.context === "object") {
              setConversationContext(payload.context as ConversationContext);
            }
          } else if (event === "done") {
            if (payload.context && typeof payload.context === "object") {
              setConversationContext(payload.context as ConversationContext);
            }
            if (payload.previewCleared) {
              setPreview(null);
            }
            const dc = payload.deliveryCoords as { lat?: unknown; lng?: unknown } | null | undefined;
            if (dc && dc.lat !== undefined && dc.lng !== undefined) {
              setCustomerCoords(dc.lat, dc.lng);
            }
            updateBot((m) => ({
              ...m,
              content: String(payload.message || m.content),
              toolTraces: (payload.toolTraces as ToolTrace[]) || m.toolTraces,
              location:
                payload.location !== undefined
                  ? (payload.location as RestaurantLocationData | null)
                  : m.location,
              suggestedCities: Array.isArray(payload.suggestedCities)
                ? (payload.suggestedCities as string[])
                : m.suggestedCities,
              cartUpdated: Boolean(payload.cartUpdated) || m.cartUpdated,
              cartItems: Array.isArray(payload.cartItems)
                ? (payload.cartItems as GenieMessage["cartItems"])
                : m.cartItems,
              isStreaming: false,
            }));
            await refreshCart();
          } else if (event === "error") {
            updateBot((m) => ({
              ...m,
              content: String(payload.message || "Unable to connect to MCP server."),
              isStreaming: false,
            }));
          }
        }
      }
    } catch (err) {
      updateBot((m) => ({
        ...m,
        content: err instanceof Error ? err.message : "Network error while contacting Genie.",
        isStreaming: false,
      }));
    } finally {
      setSending(false);
    }
  };

  useEffect(() => {
    if (initialPrompt && !ranInitialPrompt.current) {
      ranInitialPrompt.current = true;
      void sendMessage(initialPrompt);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPrompt]);

  const handlePreviewOrderFromChat = async (sourceMessageId: string) => {
    // Synchronous guard prevents rapid double-clicks from dispatching duplicate preview_order calls.
    if (previewInFlightRef.current || sending) return;
    previewInFlightRef.current = true;
    setPreviewingMessageId(sourceMessageId);
    try {
      await sendMessage("Preview order");
    } finally {
      previewInFlightRef.current = false;
      setPreviewingMessageId(null);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const val = input;
    setInput("");
    void sendMessage(val);
  };

  const handleReset = () => {
    setMessages([]);
    setConversationContext({});
    setPreview(null);
    setActiveRestaurant(null);
    localStorage.removeItem(storageKey);
  };

  const handleExpand = () => {
    persistSessionNow();
    onExpand?.();
  };

  return (
    <div
      className={
        isFloating
          ? "flex h-full w-full flex-col bg-[#FAF9F6]"
          : "mx-auto flex h-[calc(100vh-4.1rem)] max-w-5xl flex-col px-4 py-6 sm:px-6"
      }
    >
      {/* Header & Session Controls */}
      {isFloating ? (
        <div className="border-b border-[#E7E2D8] bg-white px-4 py-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="relative shrink-0">
                <img
                  src="/images/genie-avatar.svg"
                  alt="Genie AI"
                  className="h-9 w-9 rounded-full border border-[#E7E2D8] bg-[#FAF5EE] object-cover"
                />
                <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-[#2E6A4E]" />
              </div>
              <div className="min-w-0">
                <p className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-[#C84B1F]">
                  <Sparkles className="h-2.5 w-2.5" /> Genie AI
                </p>
                <p className="font-editorial truncate text-base font-medium leading-tight text-[#1C1917]">
                  Ask Genie
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {onExpand && (
                <button
                  type="button"
                  onClick={handleExpand}
                  aria-label="Open full Genie page"
                  title="Expand"
                  className="rounded-full p-1.5 text-[#78716C] transition hover:bg-[#F3F0EA] hover:text-[#1C1917]"
                >
                  <Maximize2 className="h-4 w-4" />
                </button>
              )}
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close Genie chat"
                  title="Close"
                  className="rounded-full p-1.5 text-[#78716C] transition hover:bg-[#F3F0EA] hover:text-[#1C1917]"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setAuthOpen(true)}
              title="Manage account and dietary preferences"
              className="rounded-full border border-[#E7E2D8] bg-[#FAF9F6] px-2.5 py-1 text-[11px] font-medium text-[#1C1917] transition hover:border-[#1C1917]"
            >
              {user ? `${user.name.split(" ")[0]} · ${user.diet}` : "Sign in"}
            </button>
            <button
              type="button"
              onClick={() => setCoordsOpen((p) => !p)}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                addressConfirmed && customerCoords
                  ? "border-[#2E6A4E]/40 bg-[#EDF5F0] text-[#2E6A4E]"
                  : customerCoords
                    ? "border-[#2E6A4E]/40 bg-[#EDF5F0] text-[#2E6A4E]"
                    : "border-[#E7E2D8] bg-[#FAF9F6] text-[#292524] hover:border-[#1C1917]"
              }`}
            >
              <LocateFixed className="h-3 w-3" />
              {addressConfirmed
                ? "Address set"
                : customerCoords
                  ? `${customerCoords.lat.toFixed(2)}, ${customerCoords.lng.toFixed(2)}`
                  : "Address"}
            </button>
            <button
              type="button"
              onClick={handleReset}
              disabled={sending || messages.length === 0}
              className="inline-flex items-center gap-1 rounded-full border border-[#E7E2D8] bg-[#FAF9F6] px-2.5 py-1 text-[11px] font-medium text-[#292524] transition hover:border-[#1C1917] disabled:opacity-40"
            >
              <RotateCcw className="h-3 w-3" /> Reset
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E7E2D8] pb-4">
          <div>
            <p className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.2em] text-[#C84B1F]">
              <Sparkles className="h-3 w-3" /> Genie AI · MCP Streamable HTTP
            </p>
            <h1 className="font-editorial text-2xl font-medium text-[#1C1917] sm:text-3xl">
              Ask Genie
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setAuthOpen(true)}
              title="Manage account and dietary preferences"
              className="rounded-full border border-[#E7E2D8] bg-white px-3 py-1.5 text-xs font-medium text-[#1C1917] transition hover:border-[#1C1917]"
            >
              {user ? `${user.name.split(" ")[0]} · ${user.diet}` : "Sign in"}
            </button>
            <input
              type="text"
              value={deliveryAddress}
              onChange={(e) => setDeliveryAddress(e.target.value)}
              aria-label="Delivery address"
              title="Delivery address used for order previews"
              className="w-44 rounded-full border border-[#E7E2D8] bg-white px-3 py-1.5 text-xs text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setCoordsOpen((p) => !p)}
              className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                addressConfirmed && customerCoords
                  ? "border-[#2E6A4E]/40 bg-[#EDF5F0] text-[#2E6A4E]"
                  : customerCoords
                    ? "border-[#2E6A4E]/40 bg-[#EDF5F0] text-[#2E6A4E]"
                    : "border-[#E7E2D8] bg-white text-[#292524] hover:border-[#1C1917]"
              }`}
            >
              <LocateFixed className="h-3.5 w-3.5" />
              {addressConfirmed
                ? "Address confirmed"
                : customerCoords
                  ? `${customerCoords.lat.toFixed(3)}, ${customerCoords.lng.toFixed(3)}`
                  : "Delivery address"}
            </button>
            <button
              type="button"
              onClick={handleReset}
              disabled={sending || messages.length === 0}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#E7E2D8] bg-white px-3.5 py-1.5 text-xs font-medium text-[#292524] transition hover:border-[#1C1917] disabled:opacity-40"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset
            </button>
          </div>
        </div>
      )}

      {coordsOpen && (
        <div
          className={`space-y-2.5 border-[#E7E2D8] bg-white px-3.5 py-3 text-xs ${
            isFloating ? "clean-scroll max-h-56 overflow-y-auto border-b" : "mt-3 rounded-lg border"
          }`}
        >
          {addressConfirmed ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-[#2E6A4E]">Confirmed delivery address</p>
                <p className="truncate text-xs text-[#1C1917]">{deliveryAddress}</p>
                {customerCoords && (
                  <p className="font-mono text-[10px] text-[#78716C]">
                    {customerCoords.lat.toFixed(4)}, {customerCoords.lng.toFixed(4)}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => editAddress()}
                className="font-semibold text-[#C84B1F] hover:underline"
              >
                Edit / change
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-[#1C1917]">Find address:</span>
              <input
                type="text"
                value={deliveryAddress}
                onChange={(e) => setDeliveryAddress(e.target.value)}
                placeholder="Street, area, and city…"
                aria-label="Search delivery address"
                className="min-w-[160px] flex-1 rounded border border-[#E7E2D8] px-2.5 py-1 text-xs text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
              />
              <button
                type="button"
                disabled={geocoding || !deliveryAddress.trim()}
                onClick={() => void resolveAddress(deliveryAddress)}
                className="inline-flex items-center gap-1 rounded-full bg-[#1C1917] px-3 py-1 font-semibold text-white hover:bg-[#C84B1F] disabled:opacity-40"
              >
                {geocoding && <Loader2 className="h-3 w-3 animate-spin" />}
                Look up
              </button>
            </div>
          )}

          {geocodeError && <p className="text-[#9F1239]">{geocodeError}</p>}

          {pendingAddresses.length > 0 && (
            <div className="space-y-1.5 rounded-md border border-[#E7E2D8] bg-[#FAF9F6] p-2">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-[#78716C]">
                Confirm your resolved address
              </p>
              {pendingAddresses.map((cand) => (
                <div
                  key={`${cand.lat}-${cand.lng}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#ECE7DE] bg-white px-2.5 py-1.5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[11px] text-[#1C1917]">{cand.display_name}</p>
                    <p className="font-mono text-[10px] text-[#78716C]">
                      {cand.lat.toFixed(4)}, {cand.lng.toFixed(4)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      confirmResolvedAddress(cand);
                      setCoordsOpen(false);
                    }}
                    className="shrink-0 rounded-full bg-[#2E6A4E] px-3 py-1 text-[10px] font-semibold text-white hover:bg-[#24563F]"
                  >
                    Confirm
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t border-[#F0ECE4] pt-2">
            <span className="font-medium text-[#57534E]">Or coordinates:</span>
            <input
              type="number"
              step="any"
              value={latDraft}
              onChange={(e) => setLatDraft(e.target.value)}
              placeholder="Latitude"
              aria-label="Delivery latitude"
              className="w-24 rounded border border-[#E7E2D8] px-2 py-1 text-xs text-[#1C1917] focus:border-[#1C1917] focus:outline-none sm:w-28"
            />
            <input
              type="number"
              step="any"
              value={lngDraft}
              onChange={(e) => setLngDraft(e.target.value)}
              placeholder="Longitude"
              aria-label="Delivery longitude"
              className="w-24 rounded border border-[#E7E2D8] px-2 py-1 text-xs text-[#1C1917] focus:border-[#1C1917] focus:outline-none sm:w-28"
            />
            <button
              type="button"
              onClick={() => {
                if (setCustomerCoords(latDraft, lngDraft)) {
                  setLatDraft("");
                  setLngDraft("");
                  setCoordsOpen(false);
                }
              }}
              className="rounded-full bg-[#1C1917] px-3 py-1 font-semibold text-white hover:bg-[#C84B1F]"
            >
              Apply
            </button>
            <button
              type="button"
              disabled={locating}
              onClick={() => locateCustomer()}
              className="inline-flex items-center gap-1 rounded-full border border-[#E7E2D8] px-3 py-1 font-medium text-[#1C1917] hover:border-[#1C1917] disabled:opacity-50"
            >
              <LocateFixed className="h-3 w-3 text-[#C84B1F]" />
              {locating ? "Locating…" : "Use my location"}
            </button>
            {customerCoords && (
              <button
                type="button"
                onClick={() => {
                  clearCustomerCoords();
                  setLatDraft("");
                  setLngDraft("");
                }}
                className="font-medium text-[#C84B1F] hover:underline"
              >
                Clear
              </button>
            )}
            {coordsError && <span className="text-[#9F1239]">{coordsError}</span>}
          </div>
        </div>
      )}

      {/* Messages */}
      <div
        className={`clean-scroll flex-1 overflow-y-auto ${
          isFloating ? "space-y-4 px-4 py-4" : "space-y-6 py-6"
        }`}
      >
        {messages.length === 0 ? (
          <div className={isFloating ? "py-2 text-center" : "mx-auto max-w-2xl py-8 text-center"}>
            <h2
              className={`font-editorial font-medium text-[#1C1917] ${
                isFloating ? "text-xl" : "text-3xl"
              }`}
            >
              What are you in the mood for?
            </h2>
            <p
              className={`text-[#78716C] ${
                isFloating ? "mt-2 text-xs leading-relaxed" : "mt-3 text-sm"
              }`}
            >
              Genie calls your live Twiggy MCP tools on port 5001 to search restaurants, read
              menus, manage your cart, and preview orders before confirmation.
            </p>
            <div
              className={
                isFloating
                  ? "mt-5 grid grid-cols-1 gap-2 text-left"
                  : "mt-8 grid gap-2.5 text-left sm:grid-cols-2"
              }
            >
              {SUGGESTED_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void sendMessage(prompt)}
                  className={`group flex items-center justify-between gap-3 rounded-lg border border-[#E7E2D8] bg-white text-[#292524] transition hover:border-[#1C1917] ${
                    isFloating ? "px-3.5 py-2.5 text-xs" : "px-4 py-3.5 text-sm"
                  }`}
                >
                  <span>{prompt}</span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#78716C] transition group-hover:translate-x-0.5 group-hover:text-[#C84B1F]" />
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            const isUser = msg.role === "user";
            return (
              <div
                key={msg.id}
                className={`animate-fade-in flex flex-col ${isUser ? "items-end" : "items-start"}`}
              >
                <span className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-[#78716C]">
                  {isUser ? "You" : "Genie"}
                </span>

                <div
                  className={
                    isUser
                      ? `max-w-[80%] rounded-2xl rounded-tr-sm bg-[#1C1917] text-sm text-[#FAF9F6] ${
                          isFloating ? "px-4 py-2.5" : "px-5 py-3"
                        }`
                      : `w-full rounded-2xl rounded-tl-sm border border-[#E7E2D8] bg-white text-sm text-[#292524] shadow-sm ${
                          isFloating ? "max-w-[96%] px-3.5 py-3" : "max-w-[95%] px-5 py-4"
                        }`
                  }
                >
                  {isUser ? (
                    <p className="whitespace-pre-wrap">{msg.content}</p>
                  ) : msg.content ? (
                    <FormattedText text={msg.content} />
                  ) : (
                    <span className="inline-flex items-center gap-2 text-xs text-[#78716C]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#C84B1F]" />
                      Running MCP tools…
                    </span>
                  )}

                  {!isUser && msg.suggestedCities && msg.suggestedCities.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {msg.suggestedCities.map((c) => (
                        <button
                          key={c}
                          type="button"
                          disabled={sending}
                          onClick={() => void sendMessage(c)}
                          className="rounded-full border border-[#C84B1F]/40 bg-[#FBF0EB] px-3.5 py-1.5 text-xs font-semibold text-[#C84B1F] transition hover:bg-[#C84B1F] hover:text-white disabled:opacity-40"
                        >
                          Search {c}
                        </button>
                      ))}
                    </div>
                  )}

                  {!isUser && msg.location && <RestaurantMap location={msg.location} />}

                  {!isUser && msg.restaurants && msg.restaurants.length > 0 && (
                    <RestaurantRecommendations
                      restaurants={msg.restaurants}
                      compact={isFloating}
                      onNavigate={isFloating ? onClose : undefined}
                      onAskMenu={(q) => void sendMessage(q)}
                    />
                  )}

                  {!isUser && msg.dishes && msg.dishes.length > 0 && (
                    <DishRecommendations
                      dishes={msg.dishes}
                      compact={isFloating}
                      onAdd={(dishId) => {
                        const target = msg.dishes?.find((d) => d.id === dishId);
                        const activeAllergens = conversationContext.excludedAllergens || [];
                        if (target && activeAllergens.length > 0) {
                          const check = checkDishAllergens(target, activeAllergens);
                          if (check.status === "conflict") {
                            showToast(
                              `Blocked: ${target.name} contains ${check.conflicts.join(", ")}`,
                              "error"
                            );
                            return;
                          }
                          if (check.status === "unknown") {
                            showToast(
                              `Warning: allergen info missing for ${target.name} — verify with restaurant`,
                              "error"
                            );
                          }
                        }
                        void addToCart(dishId, 1, true);
                      }}
                    />
                  )}

                  {!isUser &&
                    !msg.isStreaming &&
                    (msg.cartUpdated ||
                      msg.toolTraces?.some(
                        (t) => t.tool === "add_to_cart" && t.status === "ok"
                      )) && (
                      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-[#ECE7DE] pt-3">
                        <button
                          type="button"
                          data-testid="preview-order-btn"
                          disabled={sending || Boolean(previewingMessageId)}
                          onClick={() => void handlePreviewOrderFromChat(msg.id)}
                          className="inline-flex items-center gap-2 rounded-full bg-[#C84B1F] px-5 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-[#A93C16] disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {previewingMessageId === msg.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <ReceiptText className="h-3.5 w-3.5" />
                          )}
                          {previewingMessageId === msg.id ? "Previewing order…" : "Preview Order"}
                        </button>
                        {cart.items.length === 0 ? (
                          <span className="text-[11px] text-[#78716C]">
                            Your cart is currently empty — clicking will verify your cart.
                          </span>
                        ) : (
                          <span className="text-[11px] text-[#78716C]">
                            Reviews your latest cart without placing an order.
                          </span>
                        )}
                      </div>
                    )}

                  {!isUser && msg.preview && (
                    <OrderPreviewCard
                      preview={msg.preview}
                      busy={busy}
                      onConfirm={async () => {
                        const placed = await confirmOrder(msg.preview!.confirmation_id, {
                          requiresExtraConfirmation: Boolean(
                            msg.preview!.requires_extra_confirmation
                          ),
                          approvedAmount: msg.preview!.requires_extra_confirmation
                            ? msg.preview!.total_amount
                            : undefined,
                        });
                        if (placed) {
                          if (isFloating) onClose?.();
                          router.push("/orders");
                        }
                      }}
                    />
                  )}

                  {!isUser && msg.order && (
                    <div className="mt-3">
                      <LiveDeliveryCountdown order={msg.order} />
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={sending}
                          onClick={() => void sendMessage(`Track ${msg.order!._id}`)}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[#E7E2D8] bg-[#FAF9F6] px-3.5 py-1.5 text-[11px] font-semibold text-[#1C1917] transition hover:border-[#1C1917] disabled:opacity-40"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Refresh status
                        </button>
                        <Link
                          href={`/orders/${encodeURIComponent(msg.order._id)}`}
                          onClick={() => isFloating && onClose?.()}
                          className="inline-flex items-center gap-1.5 rounded-full bg-[#1C1917] px-3.5 py-1.5 text-[11px] font-semibold text-[#FAF9F6] transition hover:bg-[#C84B1F]"
                        >
                          View Details
                        </Link>
                        <Link
                          href="/orders"
                          onClick={() => isFloating && onClose?.()}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[#E7E2D8] bg-white px-3.5 py-1.5 text-[11px] font-medium text-[#57534E] transition hover:border-[#1C1917] hover:text-[#1C1917]"
                        >
                          My Orders
                        </Link>
                      </div>
                    </div>
                  )}

                  {!isUser && msg.toolTraces && msg.toolTraces.length > 0 && (
                    <ToolActivityPanel traces={msg.toolTraces} />
                  )}
                </div>
              </div>
            );
          })
        )}
        <div ref={endRef} />
      </div>

      {/* Composer */}
      <div className={isFloating ? "border-t border-[#E7E2D8] bg-white/95 px-3 py-2.5" : ""}>
        <form
          onSubmit={handleSubmit}
          className={`flex items-center gap-2 rounded-full border border-[#D8D1C5] bg-white shadow-sm focus-within:border-[#1C1917] ${
            isFloating ? "p-1 pl-4" : "p-1.5 pl-5"
          }`}
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={sending}
            placeholder={
              isFloating
                ? "Ask Genie anything…"
                : `Ask Genie for food in ${city}, e.g. spicy vegetarian under ₹300…`
            }
            className="flex-1 bg-transparent py-2 text-sm text-[#1C1917] placeholder:text-[#78716C] focus:outline-none"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className={`inline-flex items-center gap-1.5 rounded-full bg-[#C84B1F] text-xs font-semibold text-white transition hover:bg-[#A93C16] disabled:opacity-40 ${
              isFloating ? "h-9 px-3.5" : "h-10 px-5"
            }`}
          >
            {sending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            Send
          </button>
        </form>
      </div>
    </div>
  );
}
