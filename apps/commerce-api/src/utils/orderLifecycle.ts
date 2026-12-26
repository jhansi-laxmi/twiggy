import mongoose from "mongoose";
import { Order } from "../models/Order";

export const ACTIVE_PROGRESSION_STAGES = [
  "placed",
  "accepted",
  "preparing",
  "out_for_delivery",
  "delivered"
] as const;

export type ProgressionStage = (typeof ACTIVE_PROGRESSION_STAGES)[number];

export interface LifecycleTimingsMs {
  acceptedAfterMs: number;
  preparingAfterMs: number;
  outForDeliveryAfterMs: number;
  deliveredAfterMs: number;
  sweepIntervalMs: number;
}

export interface ScheduledTransitions {
  accepted_at: Date;
  preparing_at: Date;
  out_for_delivery_at: Date;
  delivered_at: Date;
}

function readPositiveSeconds(envKey: string, fallbackSeconds: number): number {
  const raw = Number(process.env[envKey]);
  if (Number.isFinite(raw) && raw > 0) return raw;
  return fallbackSeconds;
}

function readDurationSeconds(
  durationEnvKey: string,
  fallbackDurationSeconds: number
): number {
  return readPositiveSeconds(durationEnvKey, fallbackDurationSeconds);
}

/**
 * Configurable simulator stage durations (defaults match realistic delivery pacing):
 * - PLACED → ACCEPTED:          1 minute  (60s,  cumulative 1 min)
 * - ACCEPTED → PREPARING:       5 minutes (300s, cumulative 6 min)
 * - PREPARING → OUT_FOR_DELIVERY: 12 minutes (720s, cumulative 18 min)
 * - OUT_FOR_DELIVERY → DELIVERED: 20 minutes (1200s, cumulative 38 min)
 *
 * Strictly independent of `estimated_delivery_at` / customer delivery countdown:
 * countdown expiry alone NEVER marks an order as delivered.
 */
export function getLifecycleTimingsMs(): LifecycleTimingsMs {
  const acceptDurSec = readDurationSeconds("ORDER_STAGE_ACCEPT_DURATION_SECONDS", 60);
  const prepDurSec = readDurationSeconds("ORDER_STAGE_PREPARE_DURATION_SECONDS", 300);
  const outDurSec = readDurationSeconds("ORDER_STAGE_OUT_FOR_DELIVERY_DURATION_SECONDS", 720);
  const deliverDurSec = readDurationSeconds("ORDER_STAGE_DELIVER_DURATION_SECONDS", 1200);

  // Support optional legacy cumulative env vars if explicitly configured without duration vars.
  const acceptedSec = process.env.ORDER_STAGE_ACCEPT_DURATION_SECONDS
    ? acceptDurSec
    : readPositiveSeconds("ORDER_STAGE_ACCEPTED_SECONDS", acceptDurSec);
  const preparingSec = process.env.ORDER_STAGE_PREPARE_DURATION_SECONDS
    ? acceptedSec + prepDurSec
    : readPositiveSeconds("ORDER_STAGE_PREPARING_SECONDS", acceptedSec + prepDurSec);
  const outSec = process.env.ORDER_STAGE_OUT_FOR_DELIVERY_DURATION_SECONDS
    ? preparingSec + outDurSec
    : readPositiveSeconds("ORDER_STAGE_OUT_FOR_DELIVERY_SECONDS", preparingSec + outDurSec);
  const deliveredSec = process.env.ORDER_STAGE_DELIVER_DURATION_SECONDS
    ? outSec + deliverDurSec
    : readPositiveSeconds("ORDER_STAGE_DELIVERED_SECONDS", outSec + deliverDurSec);

  const safePreparingSec = Math.max(acceptedSec + 1, preparingSec);
  const safeOutSec = Math.max(safePreparingSec + 1, outSec);
  const safeDeliveredSec = Math.max(safeOutSec + 1, deliveredSec);

  const rawSweep = Number(process.env.ORDER_LIFECYCLE_SWEEP_MS);
  const sweepIntervalMs =
    Number.isFinite(rawSweep) && rawSweep >= 250 ? Math.floor(rawSweep) : 5000;

  return {
    acceptedAfterMs: Math.round(acceptedSec * 1000),
    preparingAfterMs: Math.round(safePreparingSec * 1000),
    outForDeliveryAfterMs: Math.round(safeOutSec * 1000),
    deliveredAfterMs: Math.round(safeDeliveredSec * 1000),
    sweepIntervalMs
  };
}

/**
 * Computes the absolute UTC scheduled transition timestamps to persist in MongoDB
 * when an order is created.
 */
export function buildScheduledTransitions(
  placedAt: Date,
  timings: LifecycleTimingsMs = getLifecycleTimingsMs()
): ScheduledTransitions {
  const placedMs = placedAt.getTime();
  return {
    accepted_at: new Date(placedMs + timings.acceptedAfterMs),
    preparing_at: new Date(placedMs + timings.preparingAfterMs),
    out_for_delivery_at: new Date(placedMs + timings.outForDeliveryAfterMs),
    delivered_at: new Date(placedMs + timings.deliveredAfterMs)
  };
}

function timestampFieldForStage(stage: ProgressionStage): string {
  switch (stage) {
    case "placed":
      return "placed_at";
    case "accepted":
      return "accepted_at";
    case "preparing":
      return "preparing_at";
    case "out_for_delivery":
      return "out_for_delivery_at";
    case "delivered":
      return "delivered_at";
  }
}

export function getScheduledStageTimeMs(
  placedAtMs: number,
  stage: ProgressionStage,
  timings: LifecycleTimingsMs = getLifecycleTimingsMs(),
  persisted?: Partial<Record<keyof ScheduledTransitions, Date | string | null>> | null
): number {
  if (stage === "placed") return placedAtMs;

  if (persisted) {
    const raw =
      stage === "accepted"
        ? persisted.accepted_at
        : stage === "preparing"
          ? persisted.preparing_at
          : stage === "out_for_delivery"
            ? persisted.out_for_delivery_at
            : persisted.delivered_at;
    const ms =
      raw instanceof Date
        ? raw.getTime()
        : typeof raw === "string"
          ? Date.parse(raw)
          : NaN;
    if (Number.isFinite(ms)) return ms;
  }

  switch (stage) {
    case "accepted":
      return placedAtMs + timings.acceptedAfterMs;
    case "preparing":
      return placedAtMs + timings.preparingAfterMs;
    case "out_for_delivery":
      return placedAtMs + timings.outForDeliveryAfterMs;
    case "delivered":
      return placedAtMs + timings.deliveredAfterMs;
  }
}

/**
 * Pure helper: computes the highest lifecycle stage an order should have reached
 * at `nowMs` based solely on its persisted scheduled timestamps (or `placed_at`
 * + configured simulator durations). Never uses `estimated_delivery_at`.
 */
export function computeTargetStage(
  currentStatus: string,
  placedAtMs: number,
  nowMs: number,
  timings: LifecycleTimingsMs = getLifecycleTimingsMs(),
  persisted?: Partial<Record<keyof ScheduledTransitions, Date | string | null>> | null
): ProgressionStage | null {
  if (currentStatus === "cancelled" || currentStatus === "delivered") {
    return null;
  }
  const currentIdx = ACTIVE_PROGRESSION_STAGES.indexOf(
    currentStatus as ProgressionStage
  );
  if (currentIdx < 0) return null;

  let targetIdx = currentIdx;
  for (let i = currentIdx + 1; i < ACTIVE_PROGRESSION_STAGES.length; i++) {
    const stage = ACTIVE_PROGRESSION_STAGES[i];
    if (nowMs >= getScheduledStageTimeMs(placedAtMs, stage, timings, persisted)) {
      targetIdx = i;
    } else {
      break;
    }
  }

  return targetIdx > currentIdx ? ACTIVE_PROGRESSION_STAGES[targetIdx] : null;
}

/**
 * Idempotently advances a single order in MongoDB through any due stages one
 * atomic step at a time using conditional `findOneAndUpdate({ _id, status })`.
 * - Reads persisted `scheduled_transitions` from MongoDB when present.
 * - Never advances cancelled or delivered orders.
 * - Never skips stages or duplicates `status_history` entries.
 * - Never modifies `estimated_delivery_at`.
 * - Safe under concurrent polling and background sweeps.
 */
export async function syncOrderLifecycleById(
  orderId: unknown,
  nowMs: number = Date.now(),
  timings: LifecycleTimingsMs = getLifecycleTimingsMs()
) {
  const initial = await Order.findById(orderId);
  if (!initial) return null;
  if (initial.status === "cancelled" || initial.status === "delivered") {
    return initial;
  }

  const placedRaw =
    initial.placed_at instanceof Date
      ? initial.placed_at.getTime()
      : initial.createdAt instanceof Date
        ? initial.createdAt.getTime()
        : NaN;
  if (!Number.isFinite(placedRaw)) return initial;

  const targetId = initial._id;
  const persistedSchedule =
    initial.scheduled_transitions &&
    (initial.scheduled_transitions.accepted_at ||
      initial.scheduled_transitions.preparing_at ||
      initial.scheduled_transitions.out_for_delivery_at ||
      initial.scheduled_transitions.delivered_at)
      ? initial.scheduled_transitions
      : buildScheduledTransitions(new Date(placedRaw), timings);

  // Backfill `placed_at` and `scheduled_transitions` once for legacy orders so schedules persist in MongoDB.
  const backfillSet: Record<string, unknown> = {};
  if (!initial.placed_at) {
    backfillSet.placed_at = new Date(placedRaw);
  }
  if (!initial.scheduled_transitions?.delivered_at) {
    backfillSet.scheduled_transitions = persistedSchedule;
  }
  if (Object.keys(backfillSet).length > 0) {
    await Order.updateOne({ _id: targetId }, { $set: backfillSet });
  }

  const targetStage = computeTargetStage(
    initial.status,
    placedRaw,
    nowMs,
    timings,
    persistedSchedule
  );
  if (!targetStage) return initial;

  const startIdx = ACTIVE_PROGRESSION_STAGES.indexOf(
    initial.status as ProgressionStage
  );
  const endIdx = ACTIVE_PROGRESSION_STAGES.indexOf(targetStage);
  if (startIdx < 0 || endIdx <= startIdx) return initial;

  let currentDoc = initial;

  for (let i = startIdx + 1; i <= endIdx; i++) {
    const prevStage = ACTIVE_PROGRESSION_STAGES[i - 1];
    const nextStage = ACTIVE_PROGRESSION_STAGES[i];
    const stageAt = new Date(
      Math.min(
        nowMs,
        getScheduledStageTimeMs(placedRaw, nextStage, timings, persistedSchedule)
      )
    );
    const tsField = timestampFieldForStage(nextStage);

    const updated = await Order.findOneAndUpdate(
      { _id: targetId, status: prevStage },
      {
        $set: {
          status: nextStage,
          [tsField]: stageAt
        },
        $push: {
          status_history: { status: nextStage, at: stageAt }
        }
      },
      { new: true }
    );

    if (updated) {
      currentDoc = updated;
    } else {
      // Another sweep, poll, or cancellation already transitioned this order — re-read cleanly.
      const fresh = await Order.findById(targetId);
      if (!fresh || fresh.status === "cancelled" || fresh.status === "delivered") {
        return fresh;
      }
      currentDoc = fresh;
      if (ACTIVE_PROGRESSION_STAGES.indexOf(fresh.status as ProgressionStage) < i) {
        return fresh;
      }
    }
  }

  return currentDoc;
}

/**
 * Advances all active (non-delivered, non-cancelled) orders in MongoDB.
 */
export async function syncActiveOrders(
  userId?: string,
  nowMs: number = Date.now(),
  timings: LifecycleTimingsMs = getLifecycleTimingsMs()
): Promise<number> {
  const filter: Record<string, unknown> = {
    status: { $in: ["placed", "accepted", "preparing", "out_for_delivery"] }
  };
  if (userId) filter.user_id = userId;

  const activeOrders = await Order.find(filter).select("_id status").lean();
  let advancedCount = 0;

  for (const row of activeOrders) {
    const before = row.status;
    const after = await syncOrderLifecycleById(row._id, nowMs, timings);
    if (after && after.status !== before) {
      advancedCount += 1;
    }
  }
  return advancedCount;
}

let sweepTimer: ReturnType<typeof setInterval> | null = null;
let sweepInFlight = false;

export function startOrderLifecycleSimulator(): void {
  if (sweepTimer) return;
  const timings = getLifecycleTimingsMs();

  sweepTimer = setInterval(() => {
    if (sweepInFlight || mongoose.connection.readyState !== 1) return;
    sweepInFlight = true;
    void syncActiveOrders(undefined, Date.now(), timings)
      .catch((err) => {
        console.error("Order lifecycle sweep error:", err);
      })
      .finally(() => {
        sweepInFlight = false;
      });
  }, timings.sweepIntervalMs);

  // Don't hold the Node event loop open during graceful shutdown / tests.
  if (typeof sweepTimer.unref === "function") {
    sweepTimer.unref();
  }

  console.log(
    `Order lifecycle simulator running (accepted=+${timings.acceptedAfterMs / 60000}m, preparing=+${(timings.preparingAfterMs - timings.acceptedAfterMs) / 60000}m [cum ${timings.preparingAfterMs / 60000}m], out_for_delivery=+${(timings.outForDeliveryAfterMs - timings.preparingAfterMs) / 60000}m [cum ${timings.outForDeliveryAfterMs / 60000}m], delivered=+${(timings.deliveredAfterMs - timings.outForDeliveryAfterMs) / 60000}m [cum ${timings.deliveredAfterMs / 60000}m], sweep=${timings.sweepIntervalMs}ms)`
  );
}

export function stopOrderLifecycleSimulator(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
}
