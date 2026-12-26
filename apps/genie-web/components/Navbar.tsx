"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { MapPin, Menu, ShoppingBag, Sparkles, User, X } from "lucide-react";
import { useState } from "react";
import { CITIES } from "@/lib/media";
import { useTwiggy } from "./TwiggyContext";

export function Navbar() {
  const pathname = usePathname();
  const { city, setCity, cartCount, setCartOpen, orders, user, setAuthOpen } = useTwiggy();
  const [mobileOpen, setMobileOpen] = useState(false);

  const activeOrders = orders.filter(
    (o) => !["delivered", "cancelled"].includes(o.status)
  ).length;

  const links = [
    { href: "/", label: "Home" },
    { href: "/restaurants", label: "Restaurants" },
    { href: "/genie", label: "Genie AI", icon: true },
    { href: "/orders", label: "My Orders", dot: activeOrders > 0 },
  ];

  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname.startsWith(href);

  return (
    <header className="sticky top-0 z-40 border-b border-[#E7E2D8] bg-[#FAF9F6]/92 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        {/* Wordmark + City */}
        <div className="flex items-center gap-6">
          <Link
            href="/"
            className="font-editorial text-2xl font-semibold tracking-tight text-[#1C1917] transition hover:opacity-80"
          >
            Twiggy<span className="text-[#C84B1F]">.</span>
          </Link>

          <div className="hidden h-5 w-px bg-[#E7E2D8] md:block" />

          <label className="hidden items-center gap-1.5 text-sm md:flex">
            <MapPin className="h-4 w-4 text-[#C84B1F]" strokeWidth={1.75} />
            <select
              value={city}
              onChange={(e) => setCity(e.target.value)}
              aria-label="Delivery city"
              className="cursor-pointer bg-transparent font-medium text-[#1C1917] focus:outline-none"
            >
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Desktop Nav */}
        <nav className="hidden items-center gap-8 md:flex" aria-label="Primary navigation">
          {links.map((link) => {
            const active = isActive(link.href);
            return (
              <Link
                key={link.href}
                href={link.href}
                className={`relative py-1 text-sm transition ${
                  active
                    ? "font-semibold text-[#1C1917]"
                    : "font-medium text-[#78716C] hover:text-[#1C1917]"
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  {link.icon && (
                    <Sparkles className="h-3.5 w-3.5 text-[#C84B1F]" strokeWidth={1.75} />
                  )}
                  {link.label}
                  {link.dot && (
                    <span className="h-1.5 w-1.5 rounded-full bg-[#C84B1F]" aria-hidden />
                  )}
                </span>
                {active && (
                  <span className="absolute -bottom-[19px] left-0 right-0 h-[2px] bg-[#1C1917]" />
                )}
              </Link>
            );
          })}
        </nav>

        {/* Actions */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setAuthOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#E7E2D8] bg-white px-3.5 py-2 text-xs font-semibold text-[#1C1917] transition hover:border-[#1C1917]"
            aria-label={user ? "Account preferences" : "Sign in"}
          >
            <User className="h-3.5 w-3.5 text-[#C84B1F]" strokeWidth={1.75} />
            <span className="hidden sm:inline">
              {user ? user.name.split(" ")[0] : "Sign in"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setCartOpen(true)}
            className="inline-flex items-center gap-2 rounded-full bg-[#1C1917] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#C84B1F]"
            aria-label="Open shopping cart"
          >
            <ShoppingBag className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>Cart</span>
            {cartCount > 0 && (
              <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#C84B1F] px-1 text-[10px] font-bold text-white">
                {cartCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setMobileOpen((p) => !p)}
            className="inline-flex rounded-full p-2 text-[#1C1917] hover:bg-[#F3F0EA] md:hidden"
            aria-label="Toggle navigation menu"
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Drawer Nav */}
      {mobileOpen && (
        <div className="border-t border-[#E7E2D8] bg-[#FAF9F6] px-4 py-4 md:hidden">
          <div className="mb-3 flex items-center gap-2 border-b border-[#E7E2D8] pb-3">
            <MapPin className="h-4 w-4 text-[#C84B1F]" />
            <select
              value={city}
              onChange={(e) => setCity(e.target.value)}
              aria-label="Select city"
              className="flex-1 bg-transparent text-sm font-medium text-[#1C1917] focus:outline-none"
            >
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <nav className="flex flex-col gap-1">
            {links.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                onClick={() => setMobileOpen(false)}
                className={`rounded-lg px-3 py-2 text-sm font-medium ${
                  isActive(link.href)
                    ? "bg-[#F3F0EA] text-[#1C1917]"
                    : "text-[#78716C] hover:bg-[#F3F0EA]"
                }`}
              >
                {link.label}
              </Link>
            ))}
          </nav>
        </div>
      )}
    </header>
  );
}
