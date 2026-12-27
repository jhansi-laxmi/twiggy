import Link from "next/link";

export function Footer() {
  return (
    <footer className="mt-20 border-t border-[#E7E2D8] bg-[#F3F0EA]">
      <div className="mx-auto max-w-7xl px-4 pb-32 pt-14 sm:px-6 sm:pb-24 lg:px-8">
        <div className="grid gap-10 md:grid-cols-4">
          <div className="md:col-span-2">
            <p className="font-editorial text-2xl font-semibold text-[#1C1917]">
              Twiggy<span className="text-[#C84B1F]">.</span>
            </p>
            <p className="mt-3 max-w-sm text-sm leading-relaxed text-[#78716C]">
              Thoughtful restaurant discovery and natural-language food ordering powered by Genie
              AI and the Twiggy MCP server.
            </p>
          </div>

          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#1C1917]">
              Explore
            </p>
            <ul className="mt-4 space-y-2.5 text-sm text-[#78716C]">
              <li>
                <Link href="/" className="transition hover:text-[#1C1917]">
                  Home
                </Link>
              </li>
              <li>
                <Link href="/restaurants" className="transition hover:text-[#1C1917]">
                  Restaurants
                </Link>
              </li>
              <li>
                <Link href="/genie" className="transition hover:text-[#1C1917]">
                  Genie AI
                </Link>
              </li>
              <li>
                <Link href="/orders" className="transition hover:text-[#1C1917]">
                  Orders
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#1C1917]">
              Cities
            </p>
            <p className="mt-4 text-sm leading-7 text-[#78716C]">
              Bengaluru · Mumbai · Delhi
              <br />
              Hyderabad · Pune · Chennai
            </p>
          </div>
        </div>

        <div className="mt-12 flex flex-wrap items-center justify-between gap-4 border-t border-[#DFD9CE] pt-6 text-xs text-[#78716C]">
          <p>© 2026 Twiggy. Good food finds you.</p>
          <div className="flex items-center gap-4">
            <Link href="/credits" className="transition hover:text-[#1C1917]">
              Photo credits
            </Link>
            <p>Commerce API · MCP Streamable HTTP · Genie Web</p>
          </div>
        </div>
      </div>
    </footer>
  );
}
