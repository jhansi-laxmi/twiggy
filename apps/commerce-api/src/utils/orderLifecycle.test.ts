import assert from "node:assert/strict";
import {
  buildScheduledTransitions,
  computeTargetStage,
  getLifecycleTimingsMs,
  getScheduledStageTimeMs
} from "./orderLifecycle";

const MIN = 60_000;
const t0 = Date.parse("2026-12-25T10:00:00.000Z");

// 1. Verify realistic default stage durations: 1m → +5m (6m) → +12m (18m) → +20m (38m)
const defaults = getLifecycleTimingsMs();
assert.equal(defaults.acceptedAfterMs, 1 * MIN);
assert.equal(defaults.preparingAfterMs, 6 * MIN);
assert.equal(defaults.outForDeliveryAfterMs, 18 * MIN);
assert.equal(defaults.deliveredAfterMs, 38 * MIN);

// 2. Build persisted schedule anchored to placedAt
const schedule = buildScheduledTransitions(new Date(t0), defaults);
assert.equal(schedule.accepted_at.toISOString(), new Date(t0 + 1 * MIN).toISOString());
assert.equal(schedule.preparing_at.toISOString(), new Date(t0 + 6 * MIN).toISOString());
assert.equal(schedule.out_for_delivery_at.toISOString(), new Date(t0 + 18 * MIN).toISOString());
assert.equal(schedule.delivered_at.toISOString(), new Date(t0 + 38 * MIN).toISOString());

// 3. Stays PLACED before 1 minute, then advances realistically using persisted schedule
assert.equal(computeTargetStage("placed", t0, t0 + 59_999, defaults, schedule), null);
assert.equal(computeTargetStage("placed", t0, t0 + 1 * MIN, defaults, schedule), "accepted");
assert.equal(computeTargetStage("accepted", t0, t0 + 5 * MIN + 59_999, defaults, schedule), null);
assert.equal(computeTargetStage("accepted", t0, t0 + 6 * MIN, defaults, schedule), "preparing");
assert.equal(computeTargetStage("preparing", t0, t0 + 17 * MIN + 59_999, defaults, schedule), null);
assert.equal(computeTargetStage("preparing", t0, t0 + 18 * MIN, defaults, schedule), "out_for_delivery");
assert.equal(computeTargetStage("out_for_delivery", t0, t0 + 37 * MIN + 59_999, defaults, schedule), null);
assert.equal(computeTargetStage("out_for_delivery", t0, t0 + 38 * MIN, defaults, schedule), "delivered");

// 4. Persisted schedule wins even if runtime env/defaults later change (no mid-flight jump!)
const fasterEnvTimings = {
  acceptedAfterMs: 10_000,
  preparingAfterMs: 20_000,
  outForDeliveryAfterMs: 30_000,
  deliveredAfterMs: 40_000,
  sweepIntervalMs: 1_000
};
assert.equal(
  computeTargetStage("placed", t0, t0 + 50_000, fasterEnvTimings, schedule),
  null,
  "Order with persisted schedule must not prematurely jump when env timings change"
);
assert.equal(
  computeTargetStage("placed", t0, t0 + 60_000, fasterEnvTimings, schedule),
  "accepted"
);

// 5. Idempotent: duplicate runs at same stage / terminal stages produce no transition
assert.equal(computeTargetStage("accepted", t0, t0 + 60_000, defaults, schedule), null);
assert.equal(computeTargetStage("delivered", t0, t0 + 120 * MIN, defaults, schedule), null);
assert.equal(computeTargetStage("cancelled", t0, t0 + 120 * MIN, defaults, schedule), null);

// 6. Multiple orders progress independently
const orderBPlaced = t0 + 15 * MIN;
const scheduleB = buildScheduledTransitions(new Date(orderBPlaced), defaults);
const checkAt = t0 + 22 * MIN;
assert.equal(computeTargetStage("placed", t0, checkAt, defaults, schedule), "out_for_delivery");
assert.equal(computeTargetStage("placed", orderBPlaced, checkAt, defaults, scheduleB), "preparing");

// 7. Monotonic timestamps
assert.ok(getScheduledStageTimeMs(t0, "placed", defaults, schedule) < getScheduledStageTimeMs(t0, "accepted", defaults, schedule));
assert.ok(getScheduledStageTimeMs(t0, "accepted", defaults, schedule) < getScheduledStageTimeMs(t0, "preparing", defaults, schedule));
assert.ok(getScheduledStageTimeMs(t0, "preparing", defaults, schedule) < getScheduledStageTimeMs(t0, "out_for_delivery", defaults, schedule));
assert.ok(getScheduledStageTimeMs(t0, "out_for_delivery", defaults, schedule) < getScheduledStageTimeMs(t0, "delivered", defaults, schedule));

// 8. Configurable duration environment variables work cleanly
process.env.ORDER_STAGE_ACCEPT_DURATION_SECONDS = "120";
process.env.ORDER_STAGE_PREPARE_DURATION_SECONDS = "240";
process.env.ORDER_STAGE_OUT_FOR_DELIVERY_DURATION_SECONDS = "600";
process.env.ORDER_STAGE_DELIVER_DURATION_SECONDS = "900";
try {
  const custom = getLifecycleTimingsMs();
  assert.equal(custom.acceptedAfterMs, 120_000);
  assert.equal(custom.preparingAfterMs, 360_000);
  assert.equal(custom.outForDeliveryAfterMs, 960_000);
  assert.equal(custom.deliveredAfterMs, 1_860_000);
} finally {
  delete process.env.ORDER_STAGE_ACCEPT_DURATION_SECONDS;
  delete process.env.ORDER_STAGE_PREPARE_DURATION_SECONDS;
  delete process.env.ORDER_STAGE_OUT_FOR_DELIVERY_DURATION_SECONDS;
  delete process.env.ORDER_STAGE_DELIVER_DURATION_SECONDS;
}

console.log("PASS: orderLifecycle realistic timing tests (all 8 scenarios)");
