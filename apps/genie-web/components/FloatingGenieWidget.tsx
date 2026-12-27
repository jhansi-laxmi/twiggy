"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { MessageCircle, X } from "lucide-react";
import { GenieChat } from "./GenieChat";
import { useTwiggy } from "./TwiggyContext";

/**
 * Persistent bottom-right floating Genie AI assistant launcher + panel.
 * Reuses GenieChat directly so all streaming, session persistence, auth,
 * MCP tool calls, cart actions, and order previews remain completely unified.
 */
export function FloatingGenieWidget() {
  const pathname = usePathname();
  const router = useRouter();
  const { cartOpen, genieOpen, setGenieOpen } = useTwiggy();
  const [tooltipDismissed, setTooltipDismissed] = useState(false);

  // Close floating state automatically when navigating to the full /genie page.
  useEffect(() => {
    if (pathname === "/genie" && genieOpen) {
      setGenieOpen(false);
    }
  }, [pathname, genieOpen, setGenieOpen]);

  // Never overlap the full-page Genie composer on /genie.
  if (pathname === "/genie") return null;

  // When CartDrawer is open, shift left outside the 448px drawer on md+ screens
  // and hide on narrow mobile screens so it never overlaps cart action buttons.
  const launcherPositionClass = cartOpen
    ? "hidden md:flex md:right-[468px] z-[55]"
    : "flex right-4 sm:right-6 z-40";

  if (genieOpen) {
    return (
      <>
        <aside
          role="dialog"
          aria-label="Genie AI assistant"
          className="animate-genie-panel fixed inset-x-2 bottom-2 top-16 z-[55] flex flex-col overflow-hidden rounded-2xl border border-[#E7E2D8] bg-[#FAF9F6] shadow-[0_24px_64px_-16px_rgba(28,25,23,0.28)] sm:inset-auto sm:bottom-24 sm:right-6 sm:h-[min(640px,calc(100vh-8rem))] sm:w-[min(420px,calc(100vw-2rem))]"
        >
          <GenieChat
            mode="floating"
            onClose={() => setGenieOpen(false)}
            onExpand={() => {
              setGenieOpen(false);
              router.push("/genie");
            }}
          />
        </aside>

        {/* Orange circular toggle button remains visible below the panel on sm+ */}
        <div className="fixed bottom-6 right-6 z-[55] hidden sm:flex sm:w-16 sm:justify-center">
          <button
            type="button"
            onClick={() => setGenieOpen(false)}
            aria-label="Close Genie AI chat"
            title="Minimize Genie AI"
            className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-br from-[#F06429] via-[#E0531F] to-[#C84B1F] text-white shadow-[0_10px_24px_-6px_rgba(200,75,31,0.55)] ring-2 ring-white transition hover:scale-105 hover:brightness-105 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1C1917] focus-visible:ring-offset-2"
          >
            <X className="h-6 w-6" strokeWidth={2.2} />
          </button>
        </div>
      </>
    );
  }

  return (
    <div
      className={`pointer-events-none fixed bottom-4 flex-col items-end transition-all duration-200 sm:bottom-6 ${launcherPositionClass}`}
    >
      {/* Top Row: Floating Tooltip beside Genie Avatar */}
      <div className="flex items-center gap-2.5 sm:gap-3">
        {!tooltipDismissed && (
          <div className="pointer-events-auto relative flex items-center gap-1.5 rounded-2xl border border-[#E7E2D8] bg-white px-3 py-2 text-[11px] font-medium leading-snug text-[#1C1917] shadow-[0_8px_24px_-6px_rgba(28,25,23,0.16)] sm:max-w-[235px] sm:px-3.5 sm:py-2 sm:text-xs">
            <button
              type="button"
              onClick={() => setGenieOpen(true)}
              className="max-w-[155px] text-left transition hover:text-[#C84B1F] sm:max-w-none"
            >
              Need help? Ask Genie anything!
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setTooltipDismissed(true);
              }}
              aria-label="Dismiss help tooltip"
              className="shrink-0 rounded-full p-0.5 text-[#A8A29E] transition hover:bg-[#F3F0EA] hover:text-[#1C1917]"
            >
              <X className="h-3 w-3" />
            </button>
            {/* Speech bubble pointer toward the Genie avatar */}
            <span
              aria-hidden
              className="absolute -right-[5px] top-1/2 h-2.5 w-2.5 -translate-y-1/2 rotate-45 border-r border-t border-[#E7E2D8] bg-white"
            />
          </div>
        )}

        {/* Genie Avatar Button */}
        <div className="flex w-14 justify-center sm:w-16">
          <button
            type="button"
            onClick={() => setGenieOpen(true)}
            aria-label="Ask Genie AI assistant"
            title="Ask Genie AI"
            className="animate-genie-float pointer-events-auto relative h-14 w-14 rounded-full border-2 border-white bg-[#FAF5EE] shadow-[0_10px_28px_-6px_rgba(200,75,31,0.34),0_2px_8px_rgba(28,25,23,0.12)] ring-1 ring-[#E7E2D8] transition hover:scale-105 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#C84B1F] focus-visible:ring-offset-2 sm:h-16 sm:w-16"
          >
            <img
              src="/images/genie-avatar.svg"
              alt="Genie AI assistant avatar"
              className="h-full w-full rounded-full object-cover"
            />
            <span
              aria-hidden
              className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white bg-[#2E6A4E] sm:h-3.5 sm:w-3.5"
            />
          </button>
        </div>
      </div>

      {/* Bottom Row: Orange Circular Chat Button aligned below the avatar */}
      <div className="mt-2 flex w-14 justify-center sm:mt-2.5 sm:w-16">
        <button
          type="button"
          onClick={() => setGenieOpen(true)}
          aria-label="Open Genie AI chat"
          title="Chat with Genie AI"
          className="pointer-events-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-[#F06429] via-[#E0531F] to-[#C84B1F] text-white shadow-[0_10px_24px_-6px_rgba(200,75,31,0.55)] ring-2 ring-white transition hover:scale-105 hover:brightness-105 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1C1917] focus-visible:ring-offset-2 sm:h-14 sm:w-14"
        >
          <MessageCircle className="h-5 w-5 sm:h-6 sm:w-6" strokeWidth={2.2} />
        </button>
      </div>
    </div>
  );
}
