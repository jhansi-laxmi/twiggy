"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  LocateFixed,
  MapPin,
  Plus,
  ShoppingBag,
  Trash2,
  X,
} from "lucide-react";
import { AVERAGE_DELIVERY_SPEED_KMH, formatDistanceKm } from "@/lib/deliveryEta";
import { FALLBACK_DISH_IMAGE, getDishImage } from "@/lib/media";
import type { CartItem } from "@/lib/types";
import { useTwiggy } from "./TwiggyContext";

export function CartDrawer() {
  const router = useRouter();
  const {
    cart,
    cartCount,
    cartTotal,
    cartOpen,
    setCartOpen,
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
    preview,
    busy,
    removingDishId,
    cartError,
    addToCart,
    removeFromCart,
    createPreview,
    confirmOrder,
  } = useTwiggy();

  const [itemPendingRemoval, setItemPendingRemoval] = useState<CartItem | null>(null);
  const [latDraft, setLatDraft] = useState("");
  const [lngDraft, setLngDraft] = useState("");

  if (!cartOpen) return null;

  const isEmpty = cart.items.length === 0;
  const isRemoving = Boolean(removingDishId);

  const handleClose = () => {
    if (isRemoving) return;
    setItemPendingRemoval(null);
    setCartOpen(false);
  };

  const handleConfirmRemove = async () => {
    if (!itemPendingRemoval || isRemoving) return;
    const target = itemPendingRemoval;
    const ok = await removeFromCart(target.dish_id, target.name);
    if (ok) {
      setItemPendingRemoval(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="absolute inset-0 bg-[#1C1917]/40 backdrop-blur-[2px]"
        onClick={handleClose}
        aria-hidden
      />

      <aside
        role="dialog"
        aria-label="Shopping cart"
        className="animate-drawer relative z-10 flex h-full w-full max-w-md flex-col border-l border-[#E7E2D8] bg-[#FAF9F6] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#E7E2D8] bg-white px-6 py-4">
          <div>
            <h2 className="font-editorial text-xl font-medium text-[#1C1917]">Your cart</h2>
            <p className="text-xs text-[#78716C]">
              {isEmpty
                ? "No items added yet"
                : `${cartCount} item${cartCount === 1 ? "" : "s"} in cart`}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={isRemoving}
            className="rounded-full p-2 text-[#1C1917] transition hover:bg-[#F3F0EA] disabled:opacity-40"
            aria-label="Close cart"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content */}
        <div className="clean-scroll flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {cartError && (
            <div className="flex items-start gap-2 rounded-lg border border-[#9F1239]/25 bg-[#FEF2F2] p-3 text-xs text-[#9F1239]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{cartError}</span>
            </div>
          )}

          {isEmpty ? (
            <div className="flex flex-col items-center justify-center px-4 py-20 text-center">
              <div className="mb-5 flex h-16 w-16 items-center justify-center rounded-full border border-[#E7E2D8] bg-white text-[#C84B1F]">
                <ShoppingBag className="h-7 w-7" strokeWidth={1.5} />
              </div>
              <p className="font-editorial text-2xl font-medium text-[#1C1917]">
                Your cart is empty
              </p>
              <p className="mt-2 max-w-xs text-sm leading-relaxed text-[#78716C]">
                Discover thoughtful kitchens around you or ask Genie AI to build a meal tailored to
                your taste.
              </p>
              <button
                type="button"
                onClick={() => {
                  handleClose();
                  router.push("/restaurants");
                }}
                className="mt-7 rounded-full bg-[#1C1917] px-6 py-3 text-xs font-semibold text-white transition hover:bg-[#C84B1F]"
              >
                Browse Restaurants
              </button>
            </div>
          ) : (
            <>
              {/* Cart Items */}
              <div className="divide-y divide-[#ECE7DE] rounded-lg border border-[#E7E2D8] bg-white">
                {cart.items.map((item) => {
                  const deletingThis = removingDishId === item.dish_id;
                  return (
                    <div
                      key={item.dish_id}
                      className={`flex gap-3.5 p-3.5 transition ${
                        deletingThis ? "opacity-60" : ""
                      }`}
                    >
                      <div className="h-16 w-16 shrink-0 overflow-hidden rounded-md bg-[#F3F0EA]">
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
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <p className="truncate text-sm font-medium text-[#1C1917]">{item.name}</p>
                          <button
                            type="button"
                            onClick={() => setItemPendingRemoval(item)}
                            disabled={busy || isRemoving}
                            title={`Remove ${item.name}`}
                            aria-label={`Remove ${item.name} from cart`}
                            className="shrink-0 rounded-full p-1 text-[#A8A29E] transition hover:bg-[#FEF2F2] hover:text-[#9F1239] disabled:opacity-40"
                          >
                            {deletingThis ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9F1239]" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                        <p className="mt-0.5 text-[11px] text-[#78716C]">
                          ₹{item.price} × {item.quantity} ·{" "}
                          <span className="font-mono">{item.dish_id}</span>
                        </p>
                        <div className="mt-2.5 flex items-center justify-between">
                          <p className="text-sm font-semibold text-[#1C1917]">
                            ₹{(item.price * item.quantity).toFixed(0)}
                          </p>
                          <button
                            type="button"
                            disabled={busy || isRemoving}
                            onClick={() => void addToCart(item.dish_id, 1, false)}
                            className="inline-flex items-center gap-1 rounded-full border border-[#E7E2D8] bg-[#FAF9F6] px-2.5 py-1 text-[11px] font-medium text-[#1C1917] transition hover:border-[#1C1917] disabled:opacity-40"
                          >
                            <Plus className="h-3 w-3" /> Add one more
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Delivery Address & Geocoding Confirmation */}
              <div className="space-y-2.5 rounded-lg border border-[#E7E2D8] bg-white p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <p className="inline-flex items-center gap-1.5 font-semibold text-[#1C1917]">
                    <MapPin className="h-3.5 w-3.5 text-[#C84B1F]" />
                    Delivery address
                  </p>
                  {addressConfirmed && (
                    <span className="rounded-full bg-[#EDF5F0] px-2 py-0.5 text-[10px] font-semibold text-[#2E6A4E]">
                      Confirmed
                    </span>
                  )}
                </div>

                {addressConfirmed ? (
                  <div className="space-y-2">
                    <p className="text-xs leading-relaxed text-[#292524]">{deliveryAddress}</p>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[#78716C]">
                      <span className="font-mono">
                        {customerCoords
                          ? `${customerCoords.lat.toFixed(4)}, ${customerCoords.lng.toFixed(4)}`
                          : "No coordinates"}
                      </span>
                      <button
                        type="button"
                        onClick={() => editAddress()}
                        className="font-semibold text-[#C84B1F] hover:underline"
                      >
                        Edit / change
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={deliveryAddress}
                        onChange={(e) => setDeliveryAddress(e.target.value)}
                        placeholder="Enter street, area, and city…"
                        aria-label="Delivery address"
                        className="w-full min-w-0 rounded border border-[#E7E2D8] px-2.5 py-1.5 text-xs text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={geocoding || !deliveryAddress.trim()}
                        onClick={() => void resolveAddress(deliveryAddress)}
                        className="inline-flex shrink-0 items-center gap-1 rounded bg-[#1C1917] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#C84B1F] disabled:opacity-40"
                      >
                        {geocoding && <Loader2 className="h-3 w-3 animate-spin" />}
                        Find
                      </button>
                    </div>

                    {geocodeError && (
                      <p className="text-[11px] text-[#9F1239]">{geocodeError}</p>
                    )}

                    {pendingAddresses.length > 0 && (
                      <div className="space-y-1.5 rounded-md border border-[#E7E2D8] bg-[#FAF9F6] p-2">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-[#78716C]">
                          Confirm resolved address
                        </p>
                        {pendingAddresses.map((cand) => (
                          <div
                            key={`${cand.lat}-${cand.lng}`}
                            className="space-y-1 rounded border border-[#ECE7DE] bg-white p-2"
                          >
                            <p className="text-[11px] leading-snug text-[#1C1917]">
                              {cand.display_name}
                            </p>
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-[10px] text-[#78716C]">
                                {cand.lat.toFixed(4)}, {cand.lng.toFixed(4)}
                              </span>
                              <button
                                type="button"
                                onClick={() => confirmResolvedAddress(cand)}
                                className="rounded-full bg-[#2E6A4E] px-2.5 py-0.5 text-[10px] font-semibold text-white hover:bg-[#24563F]"
                              >
                                Confirm
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="border-t border-[#F0ECE4] pt-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] font-medium text-[#57534E]">
                      Or set coordinates directly
                    </p>
                    <button
                      type="button"
                      disabled={locating}
                      onClick={() => locateCustomer()}
                      className="inline-flex items-center gap-1 rounded-full border border-[#E7E2D8] px-2.5 py-0.5 text-[10px] font-medium text-[#1C1917] transition hover:border-[#1C1917] disabled:opacity-50"
                    >
                      {locating ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <LocateFixed className="h-3 w-3 text-[#C84B1F]" />
                      )}
                      Use my location
                    </button>
                  </div>

                  {customerCoords && !addressConfirmed ? (
                    <div className="mt-1.5 flex items-center justify-between gap-2 rounded bg-[#FAF9F6] px-2 py-1 text-[10px] text-[#57534E]">
                      <span className="font-mono">
                        {customerCoords.lat.toFixed(4)}, {customerCoords.lng.toFixed(4)}
                      </span>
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
                    </div>
                  ) : !customerCoords ? (
                    <div className="mt-1.5 flex items-center gap-1.5">
                      <input
                        type="number"
                        step="any"
                        value={latDraft}
                        onChange={(e) => setLatDraft(e.target.value)}
                        placeholder="Latitude"
                        aria-label="Delivery latitude"
                        className="w-full min-w-0 rounded border border-[#E7E2D8] px-2 py-1 text-[11px] text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
                      />
                      <input
                        type="number"
                        step="any"
                        value={lngDraft}
                        onChange={(e) => setLngDraft(e.target.value)}
                        placeholder="Longitude"
                        aria-label="Delivery longitude"
                        className="w-full min-w-0 rounded border border-[#E7E2D8] px-2 py-1 text-[11px] text-[#1C1917] focus:border-[#1C1917] focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (setCustomerCoords(latDraft, lngDraft)) {
                            setLatDraft("");
                            setLngDraft("");
                          }
                        }}
                        className="shrink-0 rounded bg-[#1C1917] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#C84B1F]"
                      >
                        Set
                      </button>
                    </div>
                  ) : null}

                  {coordsError && (
                    <p className="mt-1 text-[11px] text-[#9F1239]">{coordsError}</p>
                  )}
                </div>
              </div>

              {/* Price Summary */}
              <div className="space-y-2 rounded-lg border border-[#E7E2D8] bg-white p-4 text-xs">
                <div className="flex justify-between text-[#78716C]">
                  <span>Items subtotal ({cartCount})</span>
                  <span className="text-[#1C1917]">₹{cartTotal.toFixed(2)}</span>
                </div>
                <div className="flex items-center justify-between border-t border-[#ECE7DE] pt-2.5 text-sm font-semibold text-[#1C1917]">
                  <span>Order total</span>
                  <span>₹{cartTotal.toFixed(2)}</span>
                </div>
              </div>

              {/* Order Preview Confirmation */}
              {preview && (
                <div className="rounded-lg border border-[#C84B1F]/40 bg-[#FBF0EB] p-4 text-xs">
                  <p className="inline-flex items-center gap-1.5 font-semibold text-[#1C1917]">
                    <CheckCircle2 className="h-4 w-4 text-[#2E6A4E]" />
                    Order preview ready
                  </p>
                  <p className="mt-1.5 font-mono text-[10px] text-[#57534E]">
                    Confirmation ID: {preview.confirmation_id}
                  </p>
                  <p className="mt-1 text-[#57534E]">
                    Restaurant: <strong className="font-mono">{preview.items[0]?.restaurant_id || "—"}</strong>{" "}
                    · Total: <strong>₹{preview.total_amount.toFixed(2)}</strong>
                  </p>
                  <ul className="mt-1.5 space-y-0.5 text-[11px] text-[#57534E]">
                    {preview.items.map((item) => (
                      <li key={item.dish_id}>
                        {item.quantity}× {item.name} — ₹{(item.price * item.quantity).toFixed(2)}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1.5 text-[11px] text-[#57534E]">
                    Address: <strong>{preview.delivery_address}</strong>
                  </p>
                  {preview.delivery_available === false ? (
                    <p className="mt-1 rounded bg-[#FEF2F2] px-2 py-1 text-[11px] text-[#9F1239]">
                      {preview.eta_unavailable_reason ||
                        `Delivery unavailable: ${formatDistanceKm(preview.distance_km) || "distance"} exceeds the local delivery range. Check your delivery coordinates.`}
                    </p>
                  ) : typeof preview.estimated_eta_minutes === "number" ? (
                    <p className="mt-1 text-[11px] text-[#57534E]">
                      ETA: <strong>{preview.estimated_eta_minutes} min</strong> (prep{" "}
                      {preview.prep_minutes ?? "?"} min + travel {preview.travel_minutes ?? "?"}{" "}
                      min)
                      {formatDistanceKm(preview.distance_km) && (
                        <>
                          {" "}
                          · Distance: <strong>{formatDistanceKm(preview.distance_km)}</strong>
                        </>
                      )}{" "}
                      @ {preview.delivery_speed_kmh ?? AVERAGE_DELIVERY_SPEED_KMH} km/h
                    </p>
                  ) : (
                    <p className="mt-1 text-[11px] text-[#78716C]">
                      Distance &amp; ETA unavailable until valid delivery coordinates are set.
                    </p>
                  )}
                  <p className="mt-0.5 text-[11px] text-[#78716C]">
                    Valid for {preview.expires_in_seconds}s · Explicit approval required
                  </p>

                  {preview.requires_extra_confirmation && (
                    <div className="mt-2 rounded-md border border-[#B45309]/40 bg-[#FFFBEB] p-2 text-[11px] text-[#92400E]">
                      <strong>High-value order (&gt; ₹{preview.extra_confirmation_threshold ?? 2000}):</strong>{" "}
                      Second explicit approval required for the full amount{" "}
                      <strong>₹{preview.total_amount.toFixed(2)}</strong>.
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={busy || isRemoving}
                    onClick={async () => {
                      const placed = await confirmOrder(preview.confirmation_id, {
                        requiresExtraConfirmation: Boolean(preview.requires_extra_confirmation),
                        approvedAmount: preview.requires_extra_confirmation
                          ? preview.total_amount
                          : undefined,
                      });
                      if (placed) {
                        handleClose();
                        router.push("/orders");
                      }
                    }}
                    className="mt-3 flex w-full items-center justify-center gap-2 rounded-full bg-[#2E6A4E] py-2.5 text-xs font-semibold text-white transition hover:bg-[#24563F] disabled:opacity-40"
                  >
                    {busy && !isRemoving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {preview.requires_extra_confirmation
                      ? `Approve ₹${preview.total_amount.toFixed(2)} & place order`
                      : `Confirm & place order · ₹${preview.total_amount.toFixed(2)}`}
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer CTA */}
        {!isEmpty && (
          <div className="border-t border-[#E7E2D8] bg-white p-5">
            <button
              type="button"
              disabled={busy || isRemoving || !deliveryAddress.trim()}
              onClick={() => void createPreview()}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-[#C84B1F] py-3 text-sm font-semibold text-white transition hover:bg-[#A93C16] disabled:opacity-40"
            >
              {busy && !isRemoving && <Loader2 className="h-4 w-4 animate-spin" />}
              {preview ? "Refresh order preview" : "Preview order"}
            </button>
          </div>
        )}

        {/* Remove Item Confirmation Dialog */}
        {itemPendingRemoval && (
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="remove-item-title"
            className="fixed inset-0 z-[60] flex items-center justify-center p-4"
          >
            <div
              className="absolute inset-0 bg-[#1C1917]/50 backdrop-blur-[2px]"
              onClick={() => {
                if (!isRemoving) setItemPendingRemoval(null);
              }}
              aria-hidden
            />
            <div className="animate-fade-in relative z-10 w-full max-w-sm rounded-xl border border-[#E7E2D8] bg-[#FAF9F6] p-6 shadow-2xl">
              <div className="flex items-start justify-between gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-full border border-[#9F1239]/20 bg-[#FEF2F2] text-[#9F1239]">
                  <Trash2 className="h-4 w-4" />
                </div>
                <button
                  type="button"
                  disabled={isRemoving}
                  onClick={() => setItemPendingRemoval(null)}
                  aria-label="Close confirmation dialog"
                  className="rounded-full p-1.5 text-[#78716C] hover:bg-[#F3F0EA] disabled:opacity-40"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <h3
                id="remove-item-title"
                className="font-editorial mt-4 text-xl font-medium text-[#1C1917]"
              >
                Remove {itemPendingRemoval.name}?
              </h3>
              <p className="mt-2 text-xs leading-relaxed text-[#57534E]">
                This will remove <strong>{itemPendingRemoval.quantity}×</strong>{" "}
                {itemPendingRemoval.name} (₹
                {(itemPendingRemoval.price * itemPendingRemoval.quantity).toFixed(2)}) from your
                cart. Other items will stay untouched.
              </p>

              <div className="mt-5 flex gap-2.5">
                <button
                  type="button"
                  disabled={isRemoving}
                  onClick={() => setItemPendingRemoval(null)}
                  className="flex-1 rounded-full border border-[#E7E2D8] bg-white py-2.5 text-xs font-semibold text-[#1C1917] transition hover:border-[#1C1917] disabled:opacity-40"
                >
                  Keep item
                </button>
                <button
                  type="button"
                  disabled={isRemoving}
                  onClick={() => void handleConfirmRemove()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full bg-[#9F1239] py-2.5 text-xs font-semibold text-white transition hover:bg-[#881337] disabled:opacity-40"
                >
                  {isRemoving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Remove
                </button>
              </div>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
