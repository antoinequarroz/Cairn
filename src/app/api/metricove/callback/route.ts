import { cookies } from "next/headers";
import { finish, PENDING_COOKIE } from "@/server/metricove";

export const dynamic = "force-dynamic";

/** Back from Metricove's consent page. The pending cookie is cleared either way. */
export async function GET(req: Request) {
  let back = "/settings?metricove=ok#metricove";
  try {
    await finish(new URL(req.url).searchParams, (await cookies()).get(PENDING_COOKIE)?.value);
  } catch (e) {
    back = `/settings?metricove=${encodeURIComponent((e as Error).message)}#metricove`;
  }
  const headers = new Headers({ Location: back, "Cache-Control": "no-store" });
  headers.append("Set-Cookie", `${PENDING_COOKIE}=; Path=/api/metricove; HttpOnly; SameSite=Lax; Max-Age=0`);
  return new Response(null, { status: 303, headers });
}
