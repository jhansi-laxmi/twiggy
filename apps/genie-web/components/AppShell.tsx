"use client";

import { Suspense, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { TwiggyProvider, useTwiggy } from "./TwiggyContext";
import { Navbar } from "./Navbar";
import { Footer } from "./Footer";
import { CartDrawer } from "./CartDrawer";
import { AuthModal } from "./AuthModal";
import { FloatingGenieWidget } from "./FloatingGenieWidget";

function FooterGate() {
  const pathname = usePathname();
  return pathname !== "/genie" ? <Footer /> : null;
}

function ShellInner({ children }: { children: ReactNode }) {
  const { toast } = useTwiggy();

  return (
    <div className="flex min-h-screen flex-col bg-[#FAF9F6]">
      <Suspense fallback={<div className="h-16 border-b border-[#E7E2D8] bg-[#FAF9F6]" />}>
        <Navbar />
      </Suspense>
      <main className="flex-1">{children}</main>
      <Suspense fallback={null}>
        <FooterGate />
      </Suspense>
      <CartDrawer />
      <Suspense fallback={null}>
        <FloatingGenieWidget />
      </Suspense>
      <AuthModal />

      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 left-1/2 z-[80] -translate-x-1/2 rounded-full px-5 py-2.5 text-xs font-semibold shadow-lg transition ${
            toast.tone === "error"
              ? "bg-[#9F1239] text-white"
              : "bg-[#1C1917] text-white"
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <TwiggyProvider>
      <ShellInner>{children}</ShellInner>
    </TwiggyProvider>
  );
}
