import type { Order, OrderStatus } from "./types";

export const ORDER_STAGE_FLOW = [
  "placed",
  "accepted",
  "preparing",
  "out_for_delivery",
  "delivered",
] as const;

export const ORDER_STAGE_LABELS: Record<OrderStatus, string> = {
  placed: "Placed",
  accepted: "Accepted",
  preparing: "Preparing",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

export type DeliveryCountdownState =
  | "counting"
  | "expired"
  | "delivered"
  | "cancelled"
  | "unavailable";

export interface DeliveryCountdownSnapshot {
  state: DeliveryCountdownState;
  remainingMs: number | null;
  remainingSeconds: number | null;
  formatted: string | null;
  targetIso: string | null;
  label: string;
  sublabel: string;
}

export interface OrderTrackingSummary {
  orderId: string;
  status: OrderStatus;
  statusLabel: string;
  isCancelled: boolean;
  completedStages: string[];
  pendingStages: string[];
  estimatedRemainingMinutes: number | null;
  estimatedDeliveryAt: string | null;
  remainingEtaNote: string;
  gpsAvailable: false;
  gpsNote: string;
}

/**
 * Sorts orders strictly by their `createdAt` timestamp in descending order
 * (most recently created first). Never sorts by order ID, status, or `updatedAt`.
 */
export function sortOrdersByCreatedAtDesc(orders: Order[]): Order[] {
  return [...orders].sort((a, b) => {
    const ta = a.createdAt ? Date.parse(a.createdAt) : NaN;
    const tb = b.createdAt ? Date.parse(b.createdAt) : NaN;
    const aValid = Number.isFinite(ta);
    const bValid = Number.isFinite(tb);
    if (aValid && bValid) return tb - ta;
    if (bValid) return 1;
    if (aValid) return -1;
    return 0;
  });
}

/**
 * Formats a non-negative integer number of seconds into MM:SS.
 * Never returns negative values.
 */
export function formatCountdownMmSs(remainingSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(remainingSeconds) ? remainingSeconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/**
 * Resolves the persistent UTC target delivery timestamp (epoch ms) for an order.
 * Prefers the persisted `estimated_delivery_at` timestamp; falls back for legacy
 * orders to `createdAt + estimated_eta_minutes` so page refreshes or status updates
 * never restart the countdown. Never invents an ETA when data is unavailable.
 */
export function resolveEstimatedDeliveryAtMs(order: Order): number | null {
  if (order.delivery_available === false) return null;

  if (order.estimated_delivery_at) {
    const parsed = Date.parse(order.estimated_delivery_at);
    if (Number.isFinite(parsed)) return parsed;
  }

  if (
    typeof order.estimated_eta_minutes === "number" &&
    Number.isFinite(order.estimated_eta_minutes) &&
    order.estimated_eta_minutes >= 0 &&
    order.createdAt
  ) {
    const createdMs = Date.parse(order.createdAt);
    if (Number.isFinite(createdMs)) {
      return createdMs + Math.round(order.estimated_eta_minutes * 60_000);
    }
  }

  return null;
}

/**
 * Computes an honest, timestamp-driven delivery countdown snapshot.
 * Never returns negative remaining time and never auto-marks an order delivered.
 */
export function computeDeliveryCountdown(
  order: Order,
  nowMs: number = Date.now()
): DeliveryCountdownSnapshot {
  if (order.status === "cancelled") {
    return {
      state: "cancelled",
      remainingMs: 0,
      remainingSeconds: 0,
      formatted: "00:00",
      targetIso: null,
      label: "Order cancelled",
      sublabel: "No delivery scheduled.",
    };
  }

  if (order.status === "delivered") {
    return {
      state: "delivered",
      remainingMs: 0,
      remainingSeconds: 0,
      formatted: "00:00",
      targetIso: null,
      label: "Delivered",
      sublabel: "Order has arrived.",
    };
  }

  const targetMs = resolveEstimatedDeliveryAtMs(order);
  if (targetMs === null) {
    return {
      state: "unavailable",
      remainingMs: null,
      remainingSeconds: null,
      formatted: null,
      targetIso: null,
      label: "ETA unavailable",
      sublabel:
        order.eta_unavailable_reason ||
        "Estimated delivery time is unavailable for this order.",
    };
  }

  const targetIso = new Date(targetMs).toISOString();
  const rawDiffMs = targetMs - nowMs;

  if (rawDiffMs <= 0) {
    return {
      state: "expired",
      remainingMs: 0,
      remainingSeconds: 0,
      formatted: "00:00",
      targetIso,
      label: "Estimated delivery time reached",
      sublabel:
        "Delivery may be delayed. Waiting for confirmed status update (not live GPS).",
    };
  }

  const remainingSeconds = Math.ceil(rawDiffMs / 1000);
  return {
    state: "counting",
    remainingMs: rawDiffMs,
    remainingSeconds,
    formatted: formatCountdownMmSs(remainingSeconds),
    targetIso,
    label:
      order.status === "out_for_delivery"
        ? "Est. remaining (out for delivery)"
        : "Estimated delivery countdown",
    sublabel: "Stage-based estimate — not live driver GPS.",
  };
}

/**
 * Builds an honest stage-based tracking summary for an order.
 * Never claims live driver GPS tracking unless real driver coordinates exist.
 */
export function buildOrderTrackingSummary(
  order: Order,
  nowMs: number = Date.now()
): OrderTrackingSummary {
  const status = order.status;
  const statusLabel = ORDER_STAGE_LABELS[status] || status;
  const isCancelled = status === "cancelled";

  const idx = ORDER_STAGE_FLOW.indexOf(
    status as (typeof ORDER_STAGE_FLOW)[number]
  );
  const completedStages = isCancelled
    ? ["Placed"]
    : idx >= 0
      ? ORDER_STAGE_FLOW.slice(0, idx + 1).map((s) => ORDER_STAGE_LABELS[s])
      : [];
  const pendingStages = isCancelled
    ? []
    : idx >= 0
      ? ORDER_STAGE_FLOW.slice(idx + 1).map((s) => ORDER_STAGE_LABELS[s])
      : [];

  const countdown = computeDeliveryCountdown(order, nowMs);
  let estimatedRemainingMinutes: number | null = null;
  let remainingEtaNote = "Estimated remaining time is unavailable for this order.";

  if (countdown.state === "cancelled") {
    remainingEtaNote = "Order was cancelled — no delivery scheduled.";
  } else if (countdown.state === "delivered") {
    estimatedRemainingMinutes = 0;
    remainingEtaNote = "Order has been delivered.";
  } else if (countdown.state === "unavailable") {
    remainingEtaNote =
      order.delivery_available === false
        ? order.eta_unavailable_reason ||
          "Delivery distance exceeded local delivery range; ETA is unavailable."
        : "Estimated remaining time is unavailable for this order.";
  } else if (countdown.state === "expired") {
    estimatedRemainingMinutes = 0;
    remainingEtaNote =
      "Estimated delivery time reached — delivery may be delayed.";
  } else if (countdown.remainingSeconds !== null) {
    estimatedRemainingMinutes = Math.ceil(countdown.remainingSeconds / 60);
    remainingEtaNote = `Approx. ${estimatedRemainingMinutes} min remaining (${countdown.formatted} — stage-based estimate).`;
  }

  return {
    orderId: order._id,
    status,
    statusLabel,
    isCancelled,
    completedStages,
    pendingStages,
    estimatedRemainingMinutes,
    estimatedDeliveryAt: countdown.targetIso,
    remainingEtaNote,
    gpsAvailable: false,
    gpsNote: "Live driver GPS tracking is not available yet — showing confirmed order stages.",
  };
}

export function formatOrderTrackingMarkdown(order: Order, nowMs?: number): string {
  const s = buildOrderTrackingSummary(order, nowMs);
  const lines = [
    `**Order Tracking — \`${s.orderId}\`**`,
    `- **Current status:** ${s.statusLabel}`,
    `- **Total:** ₹${order.total_amount.toFixed(2)}`,
    `- **Delivering to:** ${order.delivery_address}`,
    `- **Completed stages:** ${s.completedStages.length ? s.completedStages.join(" → ") : "None"}`,
    `- **Pending stages:** ${s.pendingStages.length ? s.pendingStages.join(" → ") : "None"}`,
    `- **ETA:** ${s.remainingEtaNote}`,
  ];
  if (typeof order.distance_km === "number") {
    lines.push(`- **Distance:** ${order.distance_km.toFixed(1)} km`);
  }
  if (!s.isCancelled && s.status !== "delivered") {
    lines.push(`- *${s.gpsNote}*`);
  }
  return lines.join("\n");
}
