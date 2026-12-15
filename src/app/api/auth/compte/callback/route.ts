import { cookies } from "next/headers";
import { SESSION_COOKIE } from "@/server/auth";
import { appReturn, createHandoff, pendingApp } from "@/server/compte-app";
import { COMPTE_OK_COOKIE, COMPTE_OK_MAX_AGE, comptePass, finishSignIn, mayEnter, PENDING_COOKIE, settings } from "@/server/compte";
import { currentSessionToken, SESSION_MAX_AGE } from "@/server/password";
import { clientKey, isLocked } from "@/server/throttle";
import { twoFactorRequired } from "@/server/two-factor";

export const dynamic = "force-dynamic";

const secure = () => (process.env.NODE_ENV === "production" ? "; Secure" : "");
const clearPending = () => `${PENDING_COOKIE}=; Path=/api/auth/compte; HttpOnly; SameSite=Lax; Max-Age=0${secure()}`;

// Relative addresses stay on this app whatever sits in front of it.
function go(location: string, cookie?: string) {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  headers.append("Set-Cookie", clearPending());
  if (cookie) headers.append("Set-Cookie", `${cookie}; HttpOnly; SameSite=Lax${secure()}`);
  return new Response(null, { status: 302, headers });
}

/**
 * Steps 2 and 3 of "Continuer avec mon Compte Postmelo": see src/server/compte.ts.
 * Started from the Mac or iPhone app, the result goes back to the app instead (see compte-app.ts).
 */
export async function GET(req: Request) {
  const pending = (await cookies()).get(PENDING_COOKIE)?.value;
  const app = pendingApp(pending);
  const fail = (keyword: string) => go(app ? appReturn({ erreur: keyword }) : `/login?compte=${keyword}`);
  const config = settings();
  if (!config) return app ? fail("off") : go("/login");
  if (isLocked(clientKey(req))) return fail("refus");
  let person;
  try {
    // The pending cookie proves this browser started the sign-in: a link forged elsewhere has no matching one.
    person = await finishSignIn(req.url, pending, config);
  } catch (e) {
    console.warn(`[compte] connexion refusée : ${(e as Error).message}`);
    return fail("refus");
  }
  if (!mayEnter(person)) {
    console.warn(`[compte] ${person.email} n'est pas administrateur : refusé`);
    return fail("acces");
  }
  console.log(`[compte] connexion de ${person.email}${app ? " (app)" : ""}`);
  // The account stands in for the password. For the second factor, either this sign-in to the account was made
  // with two factors (its code or a passkey, COMPTE-26), or Cairn asks its own code next.
  const needsCode = twoFactorRequired() && person.level < 2;
  if (app) return go(appReturn({ code: createHandoff(app, needsCode) }));
  if (needsCode) return go("/login?compte=code", `${COMPTE_OK_COOKIE}=${comptePass(config.clientSecret)}; Path=/api/auth/login; Max-Age=${COMPTE_OK_MAX_AGE}`);
  const session = await currentSessionToken();
  return go("/", session ? `${SESSION_COOKIE}=${session}; Path=/; Max-Age=${SESSION_MAX_AGE}` : undefined);
}
