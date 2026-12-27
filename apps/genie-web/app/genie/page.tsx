"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { GenieChat } from "@/components/GenieChat";

function GeniePageContent() {
  const searchParams = useSearchParams();
  const initialPrompt = searchParams.get("prompt") || undefined;
  return <GenieChat mode="page" initialPrompt={initialPrompt} />;
}

export default function GeniePage() {
  return (
    <Suspense fallback={<div className="p-16 text-center text-sm text-[#78716C]">Loading Genie…</div>}>
      <GeniePageContent />
    </Suspense>
  );
}
