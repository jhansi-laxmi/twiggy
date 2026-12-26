import { Star } from "lucide-react";

export function DietIndicator({
  type,
  showLabel = false,
}: {
  type: "veg" | "egg" | "nonveg";
  showLabel?: boolean;
}) {
  const styles =
    type === "veg"
      ? { border: "border-[#2E6A4E]", dot: "bg-[#2E6A4E]", label: "Veg" }
      : type === "egg"
        ? { border: "border-[#B45309]", dot: "bg-[#B45309]", label: "Egg" }
        : { border: "border-[#9F1239]", dot: "bg-[#9F1239]", label: "Non-Veg" };

  return (
    <span className="inline-flex items-center gap-1.5" title={styles.label}>
      <span
        className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[2px] border bg-white ${styles.border}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${styles.dot}`} />
      </span>
      {showLabel && <span className="text-xs text-[#78716C]">{styles.label}</span>}
    </span>
  );
}

export function RatingBadge({ rating }: { rating?: number }) {
  if (typeof rating !== "number" || !Number.isFinite(rating) || rating < 0) {
    return (
      <span
        className="inline-flex shrink-0 items-center rounded-full border border-[#E7E2D8] bg-[#F3F0EA] px-2 py-0.5 text-[11px] font-medium text-[#78716C]"
        aria-label="Not rated"
      >
        Not rated
      </span>
    );
  }
  const formatted = `${rating.toFixed(1)}/5`;
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#C84B1F]/25 bg-[#FBF0EB] px-2 py-0.5 text-xs font-semibold text-[#1C1917]"
      aria-label={`Rated ${formatted}`}
    >
      <Star className="h-3.5 w-3.5 fill-[#C84B1F] text-[#C84B1F]" aria-hidden />
      <span>{formatted}</span>
    </span>
  );
}

export function PriceBand({ band }: { band?: number }) {
  const clamped = Math.max(1, Math.min(4, band || 2));
  return (
    <span className="text-xs tracking-wide" title={`Price band ${clamped} of 4`}>
      <span className="font-medium text-[#1C1917]">{"₹".repeat(clamped)}</span>
      <span className="text-[#D6D0C4]">{"₹".repeat(4 - clamped)}</span>
    </span>
  );
}

export function SpiceLabel({ level }: { level?: number }) {
  if (level === undefined || level <= 0) {
    return <span className="text-xs text-[#78716C]">No spice</span>;
  }
  if (level <= 2) return <span className="text-xs text-[#78716C]">Mild</span>;
  if (level === 3) return <span className="text-xs font-medium text-[#C84B1F]">Medium</span>;
  return <span className="text-xs font-medium text-[#9A3412]">Spicy · {level}/5</span>;
}
