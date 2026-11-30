import { PENDING_COOKIE, PENDING_MAX_AGE, start } from "@/server/metricove";

export const dynamic = "force-dynamic";

const go = (location: string, cookie?: string) => {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  if (cookie) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
};

/** "Connecter Metricove" in Réglages: off to Metricove's consent page. */
export async function GET(req: Request) {
  try {
    const { location, pending } = await start(req);
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    return go(location, `${PENDING_COOKIE}=${pending}; Path=/api/metricove; HttpOnly; SameSite=Lax; Max-Age=${PENDING_MAX_AGE}${secure}`);
  } catch (e) {
    console.error("[metricove]", e);
    return go(`/settings?metricove=${encodeURIComponent((e as Error).message)}#metricove`);
  }
}
