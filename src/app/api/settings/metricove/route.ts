import { NextResponse } from "next/server";
import { disconnect, status } from "@/server/metricove";

export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json(status());
}

/** Forgets Metricove's key here. To cut it off on Metricove's side too: Réglages > Connecteurs there. */
export function DELETE() {
  disconnect();
  return NextResponse.json(status());
}
