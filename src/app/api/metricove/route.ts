import { NextResponse } from "next/server";
import { parseBlock } from "@/lib/metricove";
import { fail } from "@/server/http";
import { NotConnected, stats } from "@/server/metricove";

export const dynamic = "force-dynamic";

/** GET /api/metricove?compte=@carnadzons&posts=8: the figures a "metricove" block shows. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const { account, posts } = parseBlock(`compte: ${q.get("compte") ?? ""}\nposts: ${q.get("posts") ?? ""}`);
  try {
    return NextResponse.json(await stats(account, posts), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof NotConnected) return fail(e.message, 409);
    console.error("[metricove]", e);
    return fail((e as Error).message || "Metricove ne répond pas", 502);
  }
}
