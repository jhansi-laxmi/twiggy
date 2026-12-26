import { NextRequest } from "next/server";
import { geocodeAddress } from "@/lib/geocoding";

export async function POST(req: NextRequest) {
  let body: { address?: string };
  try {
    body = (await req.json()) as { address?: string };
  } catch {
    return new Response(
      JSON.stringify({ success: false, message: "Invalid JSON body." }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const result = await geocodeAddress(body.address || "");
  if (!result.ok) {
    return new Response(
      JSON.stringify({ success: false, message: result.message }),
      { status: result.status, headers: { "Content-Type": "application/json" } }
    );
  }

  return new Response(
    JSON.stringify({
      success: true,
      provider: "OpenStreetMap Nominatim",
      results: result.results,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}
