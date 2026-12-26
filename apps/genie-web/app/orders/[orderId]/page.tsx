"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  Clock,
  Loader2,
  MapPin,
  RefreshCw,
  Sparkles,
  Store,
  XCircle,
} from "lucide-react";
import { fetchRestaurants, trackOrderById } from "@/lib/commerceApi";
import { FALLBACK_DISH_IMAGE, getDishImage } from "@/lib/media";
import {
  ORDER_STAGE_FLOW,
  ORDER_STAGE_LABELS,
  buildOrderTrackingSummary,
} from "@/lib/orderTracking";
import type { Order } from "@/lib/types";
import LiveDeliveryCountdown from "@/components/LiveDeliveryCountdown";
import { useTwiggy } from "@/components/TwiggyContext";

function OrderTrackingDetailContent() {
  const params = useParams<{ orderId: string }>();
  const orderId = decodeURIComponent(String(params?.orderId || "")).trim();
  const { authToken, setAuthOpen, cancelOrder, busy } = useTwiggy();

  const [order, setOrder] = useState<Order | null>(null);
  const [restaurantName, setRestaurantName] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadOrder = useCallback(async () => {
    if (!authToken || !orderId) {
      setLoading(false);
      return;
    }
    try {
      const fresh = await trackOrderById(orderId, authToken);
      setOrder(fresh);
      setError(null);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Order not found or you do not have permission to view it."
      );
      setOrder(null);
    } finally {
      setLoading(false);
    }
  }, [authToken, orderId]);

  useEffect(() => {
    let active = true;
    Promise.resolve()
      .then(() => {
        if (!active) return;
        return loadOrder();
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [loadOrder]);

  // Resolve restaurant display name from public catalog using order's restaurant_id.
  const restId = order?.items[0]?.restaurant_id || "";
  useEffect(() => {
    if (!restId) return;
    let active = true;
    fetchRestaurants()
      .then((res) => {
        if (!active) return;
        const found = (res.restaurants || []).find((r) => r.id === restId);
        if (found?.name) setRestaurantName(found.name);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [restId]);

  const isActive =
    Boolean(order) && order!.status !== "delivered" && order!.status !== "cancelled";

  // Automatically poll ONLY the selected order every 5 seconds while active.
  useEffect(() => {
    if (!authToken || !orderId || !isActive) return;
    const timer = window.setInterval(() => {
      void trackOrderById(orderId, authToken)
        .then((fresh) => {
          setOrder(fresh);
          setError(null);
        })
        .catch(() => {});
    }, 5000);
    return () => window.clearInterval(timer);
  }, [authToken, orderId, isActive]);

  const stageTimestamp = (step: (typeof ORDER_STAGE_FLOW)[number]): string | null => {
    if (!order) return null;
    const map: Record<(typeof ORDER_STAGE_FLOW)[number], string | null | undefined> = {
      placed: order.placed_at ?? order.createdAt,
      accepted: order.accepted_at,
      preparing: order.preparing_at,
      out_for_delivery: order.out_for_delivery_at,
      delivered: order.delivered_at,
    };
    const raw = map[step];
    if (!raw) return null;
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  };

  return (
    <div className="mx-auto max-w-3xl animate-fade-in px-4 py-10 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E7E2D8] pb-5">
        <Link
          href="/orders"
          className="inline-flex items-center gap-1.5 rounded-full border border-[#E7E2D8] bg-white px-4 py-1.5 text-xs font-semibold text-[#1C1917] transition hover:border-[#1C1917]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Orders
        </Link>

        {authToken && order && (
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void loadOrder();
            }}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#E7E2D8] bg-white px-4 py-1.5 text-xs font-medium text-[#1C1917] transition hover:border-[#1C1917]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        )}
      </div>

      <div className="mt-6">
        <p className="text-xs font-medium uppercase tracking-[0.2em] text-[#78716C]">
          Current Order Tracking
          {isActive && (
            <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-[#FBF0EB] px-2 py-0.5 text-[10px] font-semibold tracking-normal text-[#C84B1F] normal-case">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#C84B1F]" />
              Auto-updating
            </span>
          )}
        </p>
        <h1 className="font-editorial mt-1 text-3xl font-medium text-[#1C1917]">
          Order details
        </h1>
      </div>

      {!authToken ? (
        <div className="mt-6 rounded-xl border border-[#E7E2D8] bg-white px-6 py-12 text-center">
          <p className="font-editorial text-lg text-[#1C1917]">
            Sign in to track this order
          </p>
          <p className="mt-1.5 text-xs text-[#78716C]">
            Order details are strictly restricted to the authenticated owner.
          </p>
          <button
            type="button"
            onClick={() => setAuthOpen(true)}
            className="mt-5 rounded-full bg-[#1C1917] px-5 py-2 text-xs font-semibold text-white transition hover:bg-[#C84B1F]"
          >
            Sign in
          </button>
        </div>
      ) : loading && !order ? (
        <div className="mt-6 flex items-center justify-center gap-2 rounded-xl border border-[#E7E2D8] bg-white px-6 py-16 text-sm text-[#78716C]">
          <Loader2 className="h-4 w-4 animate-spin text-[#C84B1F]" />
          Loading order tracking…
        </div>
      ) : error || !order ? (
        <div className="mt-6 rounded-xl border border-[#9F1239]/25 bg-[#FEF2F2] px-6 py-10 text-center">
          <p className="text-sm font-semibold text-[#9F1239]">
            {error || "Order not found."}
          </p>
          <p className="mt-1 text-xs text-[#9F1239]/80">
            Check the order ID or return to My Orders to select one of your orders.
          </p>
          <Link
            href="/orders"
            className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-[#1C1917] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#C84B1F]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Orders
          </Link>
        </div>
      ) : (
        (() => {
          const summary = buildOrderTrackingSummary(order);
          const isCancelled = summary.isCancelled;
          const idx = ORDER_STAGE_FLOW.indexOf(
            order.status as (typeof ORDER_STAGE_FLOW)[number]
          );
          const pct = isCancelled || idx < 0 ? 0 : (idx / (ORDER_STAGE_FLOW.length - 1)) * 100;

          return (
            <article className="mt-6 rounded-xl border border-[#E7E2D8] bg-white p-6 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="font-mono text-sm font-medium text-[#1C1917]">
                      {order._id}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        isCancelled
                          ? "bg-[#FEF2F2] text-[#9F1239]"
                          : order.status === "delivered"
                            ? "bg-[#EDF5F0] text-[#2E6A4E]"
                            : "bg-[#FBF0EB] text-[#C84B1F]"
                      }`}
                    >
                      {ORDER_STAGE_LABELS[order.status] || order.status}
                    </span>
                  </div>

                  <p className="mt-2 flex items-center gap-1.5 text-sm font-medium text-[#1C1917]">
                    <Store className="h-4 w-4 text-[#C84B1F]" />
                    {restaurantName || restId || "Restaurant"}
                  </p>

                  <p className="mt-1 flex items-center gap-1.5 text-xs text-[#78716C]">
                    <MapPin className="h-3.5 w-3.5 shrink-0 text-[#C84B1F]" />
                    {order.delivery_address}
                    {typeof order.distance_km === "number" &&
                      order.delivery_available !== false && (
                        <>
                          {" "}
                          · <strong className="text-[#1C1917]">{order.distance_km.toFixed(1)} km</strong>
                        </>
                      )}
                  </p>

                  {order.createdAt && (
                    <p className="mt-1 flex items-center gap-1 text-[11px] text-[#A8A29E]">
                      <Clock className="h-3 w-3" />
                      Placed {new Date(order.createdAt).toLocaleString()}
                    </p>
                  )}

                  {!isCancelled && order.status !== "delivered" && (
                    <p className="mt-1 text-[10px] italic text-[#A8A29E]">
                      {summary.gpsNote}
                    </p>
                  )}
                </div>

                <div className="text-left sm:text-right">
                  <p className="text-[11px] uppercase tracking-wider text-[#78716C]">
                    Total
                  </p>
                  <p className="text-xl font-semibold text-[#1C1917]">
                    ₹{order.total_amount.toFixed(2)}
                  </p>
                </div>
              </div>

              {/* Live Estimated Delivery Countdown */}
              <LiveDeliveryCountdown order={order} />

              {/* Complete 5-Stage Tracking Timeline */}
              {!isCancelled ? (
                <div className="relative mt-7">
                  <div className="absolute left-[10%] right-[10%] top-[7px] h-[2px] bg-[#ECE7DE]">
                    <div
                      className="h-full bg-[#C84B1F] transition-all duration-500"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="relative grid grid-cols-5 gap-1">
                    {ORDER_STAGE_FLOW.map((step, stepIdx) => {
                      const done = stepIdx <= idx;
                      const ts = done ? stageTimestamp(step) : null;
                      return (
                        <div key={step} className="flex flex-col items-center text-center">
                          <span
                            className={`h-4 w-4 rounded-full border-2 ${
                              done
                                ? "border-[#C84B1F] bg-[#C84B1F]"
                                : "border-[#D6D0C4] bg-white"
                            }`}
                          />
                          <span
                            className={`mt-2 text-[10px] font-medium leading-tight sm:text-[11px] ${
                              done ? "text-[#1C1917]" : "text-[#A8A29E]"
                            }`}
                          >
                            {ORDER_STAGE_LABELS[step]}
                          </span>
                          {ts && (
                            <span className="mt-0.5 font-mono text-[9px] text-[#78716C]">
                              {ts}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="mt-5 flex items-center gap-2 rounded-lg border border-[#9F1239]/20 bg-[#FEF2F2] px-3.5 py-2.5 text-xs text-[#9F1239]">
                  <XCircle className="h-4 w-4" />
                  <span>This order was cancelled.</span>
                </div>
              )}

              {/* Ordered Dishes & Quantities */}
              <div className="mt-7 border-t border-[#F0ECE4] pt-5">
                <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-[#78716C]">
                  Ordered items
                </p>
                <div className="space-y-3 text-sm text-[#292524]">
                  {order.items.map((item) => (
                    <div
                      key={item.dish_id}
                      className="flex items-center justify-between gap-3"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="h-11 w-11 shrink-0 overflow-hidden rounded-md bg-[#F3F0EA]">
                          <img
                            src={getDishImage(item.name)}
                            alt={item.name}
                            onError={(e) => {
                              e.currentTarget.onerror = null;
                              e.currentTarget.src = FALLBACK_DISH_IMAGE;
                            }}
                            className="h-full w-full object-cover"
                          />
                        </div>
                        <p className="truncate text-xs sm:text-sm">
                          <span className="font-semibold text-[#1C1917]">
                            {item.quantity}×
                          </span>{" "}
                          {item.name}
                        </p>
                      </div>
                      <p className="shrink-0 text-xs font-medium text-[#1C1917] sm:text-sm">
                        ₹{(item.price * item.quantity).toFixed(2)}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Footer Actions */}
              <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[#F0ECE4] pt-5">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href="/orders"
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#E7E2D8] bg-[#FAF9F6] px-4 py-2 text-xs font-semibold text-[#1C1917] transition hover:border-[#1C1917]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Back to Orders
                  </Link>
                  <Link
                    href="/genie"
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#1C1917] px-4 py-2 text-xs font-semibold text-[#FAF9F6] transition hover:bg-[#C84B1F]"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Back to Genie AI
                  </Link>
                </div>

                {order.status === "placed" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      void cancelOrder(order._id).then(() => void loadOrder());
                    }}
                    className="rounded-full border border-[#9F1239]/30 px-4 py-2 text-xs font-semibold text-[#9F1239] transition hover:bg-[#9F1239] hover:text-white disabled:opacity-40"
                  >
                    Cancel order
                  </button>
                )}
              </div>
            </article>
          );
        })()
      )}
    </div>
  );
}

export default function OrderTrackingDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-4xl px-4 py-16 text-center text-sm text-[#78716C]">
          Loading order details…
        </div>
      }
    >
      <OrderTrackingDetailContent />
    </Suspense>
  );
}
