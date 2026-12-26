"use client";

import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Clock, XCircle } from "lucide-react";
import {
  computeDeliveryCountdown,
  resolveEstimatedDeliveryAtMs,
} from "@/lib/orderTracking";
import type { Order } from "@/lib/types";

export default function LiveDeliveryCountdown({ order }: { order: Order }) {
  const targetMs = resolveEstimatedDeliveryAtMs(order);
  const isTerminal = order.status === "delivered" || order.status === "cancelled";

  // Keep a UTC epoch clock synced via setInterval ONLY while an active order has an unexpired ETA.
  // Never decrement an independent counter — every tick recomputes from `targetMs - Date.now()`.
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (isTerminal || targetMs === null) return;
    if (Date.now() >= targetMs) return;

    const id = window.setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= targetMs) {
        window.clearInterval(id);
      }
    }, 1000);

    return () => window.clearInterval(id);
  }, [isTerminal, targetMs]);

  const snap = computeDeliveryCountdown(order, nowMs);

  if (snap.state === "delivered") {
    return (
      <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-[#2E6A4E]/25 bg-[#EDF5F0] px-3.5 py-2.5 text-xs text-[#2E6A4E]">
        <CheckCircle2 className="h-4 w-4 shrink-0" />
        <span className="font-semibold">Delivered</span>
        <span className="text-[#2E6A4E]/80">— {snap.sublabel}</span>
      </div>
    );
  }

  if (snap.state === "cancelled") {
    return (
      <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-[#9F1239]/25 bg-[#FEF2F2] px-3.5 py-2.5 text-xs text-[#9F1239]">
        <XCircle className="h-4 w-4 shrink-0" />
        <span className="font-semibold">Order cancelled</span>
        <span className="text-[#9F1239]/80">— {snap.sublabel}</span>
      </div>
    );
  }

  if (snap.state === "unavailable") {
    return (
      <div className="mt-3 rounded-lg border border-[#E7E2D8] bg-[#FAF9F6] px-3.5 py-2.5 text-xs text-[#78716C]">
        <span className="font-medium text-[#57534E]">{snap.label}:</span> {snap.sublabel}
      </div>
    );
  }

  const etaClockText = snap.targetIso
    ? new Date(snap.targetIso).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  if (snap.state === "expired") {
    return (
      <div className="mt-3 flex flex-col gap-1 rounded-lg border border-amber-700/25 bg-amber-50 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2 text-xs text-amber-900">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
          <div>
            <p className="font-semibold">{snap.label}</p>
            <p className="text-[11px] text-amber-800/90">{snap.sublabel}</p>
          </div>
        </div>
        <span className="font-mono text-lg font-semibold tabular-nums text-amber-900">
          00:00
        </span>
      </div>
    );
  }

  return (
    <div className="mt-3 flex flex-col gap-2 rounded-lg border border-[#C84B1F]/25 bg-[#FBF0EB]/60 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-[#1C1917]">
          <Clock className="h-3.5 w-3.5 shrink-0 text-[#C84B1F]" />
          <span>{snap.label}</span>
        </p>
        <p className="mt-0.5 text-[11px] text-[#57534E]">
          {etaClockText ? `Est. arrival ~${etaClockText} · ` : ""}
          {snap.sublabel}
        </p>
      </div>
      <div className="flex items-baseline gap-1.5 sm:text-right">
        <span
          className="font-mono text-2xl font-semibold tracking-tight tabular-nums text-[#C84B1F]"
          aria-live="polite"
          aria-label={`Estimated time remaining ${snap.formatted}`}
        >
          {snap.formatted}
        </span>
        <span className="text-[10px] font-medium uppercase tracking-wider text-[#78716C]">
          est.
        </span>
      </div>
    </div>
  );
}
