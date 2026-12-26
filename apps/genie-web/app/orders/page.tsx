"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Clock,
  RefreshCw,
  Search,
  Sparkles,
  Store,
} from "lucide-react";
import { fetchRestaurants } from "@/lib/commerceApi";
import { ORDER_STAGE_LABELS, sortOrdersByCreatedAtDesc } from "@/lib/orderTracking";
import type { Order } from "@/lib/types";
import { useTwiggy } from "@/components/TwiggyContext";

export default function OrdersHistoryPage() {
  const router = useRouter();
  const { user, authToken, setAuthOpen, orders, refreshOrders } = useTwiggy();
  const [lookupId, setLookupId] = useState("");
  const [loading, setLoading] = useState(false);
  const [restaurantNames, setRestaurantNames] = useState<Map<string, string>>(
    () => new Map()
  );

  useEffect(() => {
    let active = true;
    Promise.resolve()
      .then(() => {
        if (active) setLoading(true);
        return refreshOrders();
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [refreshOrders]);

  // Fetch public restaurant names once to label compact order cards cleanly.
  useEffect(() => {
    let active = true;
    fetchRestaurants()
      .then((res) => {
        if (!active) return;
        const map = new Map<string, string>();
        for (const r of res.restaurants || []) {
          map.set(r.id, r.name);
        }
        setRestaurantNames(map);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const sortedOrders = useMemo(
    () => sortOrdersByCreatedAtDesc(orders),
    [orders]
  );

  const hasActiveOrder = useMemo(
    () => sortedOrders.some((o) => o.status !== "delivered" && o.status !== "cancelled"),
    [sortedOrders]
  );

  // Keep status pills fresh automatically while any order is still active.
  useEffect(() => {
    if (!authToken || !hasActiveOrder) return;
    const timer = window.setInterval(() => {
      void refreshOrders();
    }, 10000);
    return () => window.clearInterval(timer);
  }, [authToken, hasActiveOrder, refreshOrders]);

  const handleTrackSubmit = (e: FormEvent) => {
    e.preventDefault();
    const id = lookupId.trim();
    if (!id) return;
    if (!authToken) {
      setAuthOpen(true);
      return;
    }
    router.push(`/orders/${encodeURIComponent(id)}`);
  };

  const getStatusBadgeClasses = (status: Order["status"]) => {
    if (status === "cancelled") return "bg-[#FEF2F2] text-[#9F1239]";
    if (status === "delivered") return "bg-[#EDF5F0] text-[#2E6A4E]";
    return "bg-[#FBF0EB] text-[#C84B1F]";
  };

  const renderCompactOrderCard = (order: Order) => {
    const restId = order.items[0]?.restaurant_id || "";
    const restName = (restId && restaurantNames.get(restId)) || restId || "Restaurant";
    const totalUnits = order.items.reduce((sum, item) => sum + item.quantity, 0);
    const itemSummary =
      order.items
        .slice(0, 2)
        .map((item) => `${item.quantity}× ${item.name}`)
        .join(", ") +
      (order.items.length > 2 ? ` +${order.items.length - 2} more` : "");

    return (
      <article
        key={order._id}
        className="flex flex-col gap-4 rounded-xl border border-[#E7E2D8] bg-white p-5 shadow-sm transition hover:border-[#D6D0C4] sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="min-w-0 flex-1 space-y-1.5">
          {/* 1. Food item name & quantity (prominent) + status badge */}
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate text-sm font-semibold text-[#1C1917] sm:text-base">
              {itemSummary || `${totalUnits} item(s)`}
            </p>
            <span
              className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${getStatusBadgeClasses(order.status)}`}
            >
              {ORDER_STAGE_LABELS[order.status] || order.status}
            </span>
          </div>

          {/* 2. Order ID */}
          <p className="font-mono text-xs text-[#57534E]">
            Order ID: <span className="font-medium text-[#1C1917]">{order._id}</span>
          </p>

          {/* 3. Restaurant name */}
          <p className="flex items-center gap-1.5 text-xs font-medium text-[#57534E]">
            <Store className="h-3.5 w-3.5 shrink-0 text-[#C84B1F]" />
            <span className="truncate">{restName}</span>
          </p>

          {/* 4. Order date and time */}
          {order.createdAt && (
            <p className="flex items-center gap-1 text-[11px] text-[#A8A29E]">
              <Clock className="h-3 w-3 shrink-0" />
              {new Date(order.createdAt).toLocaleString()}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-4 border-t border-[#F0ECE4] pt-3 sm:flex-col sm:items-end sm:border-t-0 sm:pt-0">
          <p className="text-base font-semibold text-[#1C1917]">
            ₹{order.total_amount.toFixed(2)}
          </p>
          <Link
            href={`/orders/${encodeURIComponent(order._id)}`}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#1C1917] px-4 py-2 text-xs font-semibold text-[#FAF9F6] transition hover:bg-[#C84B1F]"
          >
            View Details
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </article>
    );
  };

  return (
    <div className="mx-auto max-w-4xl animate-fade-in px-4 py-10 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E7E2D8] pb-6">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.2em] text-[#78716C]">
            Order History
            {hasActiveOrder && (
              <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-[#FBF0EB] px-2 py-0.5 text-[10px] font-semibold tracking-normal text-[#C84B1F] normal-case">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#C84B1F]" />
                Active order
              </span>
            )}
          </p>
          <h1 className="font-editorial mt-1 text-3xl font-medium text-[#1C1917] sm:text-4xl">
            My orders
          </h1>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setAuthOpen(true)}
            className="rounded-full border border-[#E7E2D8] bg-white px-3.5 py-1.5 text-xs font-medium text-[#1C1917] transition hover:border-[#1C1917]"
          >
            {user ? user.name : "Sign in"}
          </button>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void refreshOrders().finally(() => setLoading(false));
            }}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#E7E2D8] bg-white px-4 py-1.5 text-xs font-medium text-[#1C1917] transition hover:border-[#1C1917]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Quick jump to any order ID */}
      <form
        onSubmit={handleTrackSubmit}
        className="mt-6 flex flex-col gap-2 rounded-lg border border-[#E7E2D8] bg-white p-2 sm:flex-row"
      >
        <div className="flex flex-1 items-center gap-2 px-3 py-1.5">
          <Search className="h-4 w-4 text-[#78716C]" />
          <input
            type="text"
            value={lookupId}
            onChange={(e) => setLookupId(e.target.value)}
            placeholder="Open order tracking by ID…"
            className="w-full bg-transparent text-sm text-[#1C1917] placeholder:text-[#78716C] focus:outline-none"
          />
        </div>
        <button
          type="submit"
          className="rounded-md bg-[#1C1917] px-5 py-2 text-xs font-semibold text-white transition hover:bg-[#C84B1F]"
        >
          Track order
        </button>
      </form>

      {/* Compact Order History Cards */}
      <div className="mt-8 space-y-4">
        {orders.length === 0 ? (
          <div className="rounded-xl border border-[#E7E2D8] bg-white px-6 py-14 text-center">
            <p className="font-editorial text-lg text-[#1C1917]">
              {user ? `No orders yet for ${user.name}` : "Sign in to view your orders"}
            </p>
            <p className="mt-1.5 text-xs text-[#78716C]">
              Place an order from any restaurant menu or through Genie AI to track it here.
            </p>
          </div>
        ) : (
          sortedOrders.map(renderCompactOrderCard)
        )}
      </div>

      {/* Back to Genie AI CTA */}
      <div className="mt-10 flex flex-col items-start justify-between gap-4 rounded-xl border border-[#E7E2D8] bg-[#FAF9F6] p-6 sm:flex-row sm:items-center">
        <div>
          <p className="font-editorial text-lg font-medium text-[#1C1917]">
            Want to order something else?
          </p>
          <p className="mt-1 text-xs text-[#78716C]">
            Continue chatting with Genie AI.
          </p>
        </div>
        <Link
          href="/genie"
          className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#1C1917] px-5 py-2.5 text-xs font-semibold text-[#FAF9F6] transition hover:bg-[#C84B1F] sm:w-auto"
        >
          <Sparkles className="h-3.5 w-3.5" />
          Back to Genie AI
        </Link>
      </div>
    </div>
  );
}
