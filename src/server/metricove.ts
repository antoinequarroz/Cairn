import "server-only";
import crypto from "node:crypto";
import type { MetricoveStats } from "@/lib/metricove";
import { parseSuite } from "@/lib/suite";
import { getSetting, setSetting } from "./db";
import { open, seal } from "./secret-box";

// Cairn reads Metricove through Metricove's own MCP server, like Claude does: a read-only key,
// given by Metricove after someone signed in there said yes (OAuth 2.1 with PKCE, dynamic client
// registration), revocable from Metricove. Nothing to change on Metricove's side, and Metricove's
// API_TOKEN (which can write) never comes here.

const KEY = "metricove";
export const PENDING_COOKIE = "metricove_pending";
export const PENDING_MAX_AGE = 600;
export const CALLBACK_PATH = "/api/metricove/callback";

type Saved = { url: string; clientId: string; redirectUri: string; token: string; connectedAt: string };
type Pending = { state: string; verifier: string; url: string; clientId: string; redirectUri: string };

const trim = (v: string | undefined) => (v ?? "").trim().replace(/\/+$/, "");
const b64 = (buf: Buffer) => buf.toString("base64url");

/** Metricove's address: METRICOVE_URL, else the Metricove entry of SUITE_APPS. Null when there is none. */
export function metricoveUrl(env: Record<string, string | undefined> = process.env): string | null {
  const own = trim(env.METRICOVE_URL);
  if (/^https?:\/\//.test(own)) return new URL(own).origin;
  return parseSuite(env.SUITE_APPS, env.APP_URL).find((a) => a.name.toLowerCase() === "metricove")?.url ?? null;
}

/** Where Metricove sends the browser back: APP_URL, else the address the request came to. */
export function redirectUri(req: Request) {
  const app = trim(process.env.APP_URL);
  return (/^https?:\/\//.test(app) ? app : new URL(req.url).origin) + CALLBACK_PATH;
}

function saved(): Saved | null {
  const s = getSetting<Saved>(KEY);
  return s && s.url === metricoveUrl() ? s : null;
}

export function status() {
  const s = saved();
  return { url: metricoveUrl(), connected: !!s, connectedAt: s?.connectedAt ?? null };
}

export function disconnect() {
  setSetting(KEY, null);
  cache.clear();
}

async function post(url: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000), redirect: "error" });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { res, data };
}

/** Step 1: register Cairn with Metricove (once per address), then the address of Metricove's consent page. */
export async function start(req: Request): Promise<{ location: string; pending: string }> {
  const url = metricoveUrl();
  if (!url) throw new Error("Adresse de Metricove inconnue : règle METRICOVE_URL.");
  const back = redirectUri(req);
  let client = getSetting<{ url: string; redirectUri: string; clientId: string }>(`${KEY}.client`);
  if (!client || client.url !== url || client.redirectUri !== back) {
    const { res, data } = await post(`${url}/api/oauth/register`, { client_name: "Cairn", redirect_uris: [back], grant_types: ["authorization_code"], token_endpoint_auth_method: "none" });
    if (!res.ok || typeof data?.client_id !== "string") throw new Error(`Metricove a refusé l'inscription de Cairn (${res.status}).`);
    client = { url, redirectUri: back, clientId: data.client_id };
    setSetting(`${KEY}.client`, client);
  }
  const verifier = b64(crypto.randomBytes(32));
  const state = b64(crypto.randomBytes(24));
  const challenge = b64(crypto.createHash("sha256").update(verifier).digest());
  const auth = new URL(`${url}/oauth/authorize`);
  for (const [k, v] of Object.entries({ response_type: "code", client_id: client.clientId, redirect_uri: back, code_challenge: challenge, code_challenge_method: "S256", state, scope: "metricove" })) auth.searchParams.set(k, v);
  const pending: Pending = { state, verifier, url, clientId: client.clientId, redirectUri: back };
  return { location: auth.toString(), pending: seal(JSON.stringify(pending)) };
}

/** Step 2: back from Metricove, the one-time code is traded for the key, kept sealed. */
export async function finish(params: URLSearchParams, pendingCookie: string | undefined): Promise<void> {
  const raw = pendingCookie ? open(pendingCookie) : null;
  const pending = raw ? (JSON.parse(raw) as Pending) : null;
  if (!pending) throw new Error("La demande a expiré. Recommence depuis les réglages.");
  if (params.get("error")) throw new Error("Metricove n'a pas donné l'accès.");
  const code = params.get("code");
  const state = params.get("state") ?? "";
  if (!code || state.length !== pending.state.length || !crypto.timingSafeEqual(Buffer.from(state), Buffer.from(pending.state))) throw new Error("Réponse de Metricove invalide.");
  if (pending.url !== metricoveUrl()) throw new Error("L'adresse de Metricove a changé entre-temps.");
  const res = await fetch(`${pending.url}/api/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: pending.clientId, redirect_uri: pending.redirectUri, code_verifier: pending.verifier }),
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  const data = (await res.json().catch(() => null)) as { access_token?: unknown } | null;
  if (!res.ok || typeof data?.access_token !== "string" || data.access_token.length > 200) throw new Error(`Metricove n'a pas remis de clé (${res.status}).`);
  setSetting(KEY, { url: pending.url, clientId: pending.clientId, redirectUri: pending.redirectUri, token: seal(data.access_token), connectedAt: new Date().toISOString() } satisfies Saved);
  cache.clear();
}

export class NotConnected extends Error {}

/** One tool of Metricove's MCP server, its JSON answer. */
async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  const s = saved();
  const token = s ? open(s.token) : null;
  if (!s || !token) throw new NotConnected("Metricove n'est pas connecté à Cairn.");
  const { res, data } = await post(`${s.url}/api/mcp`, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, { Authorization: `Bearer ${token}`, "Mcp-Protocol-Version": "2025-06-18" });
  if (res.status === 401) {
    disconnect();
    throw new NotConnected("Metricove a retiré l'accès de Cairn. Reconnecte-le dans les réglages.");
  }
  const result = data?.result as { content?: { type: string; text: string }[]; isError?: boolean } | undefined;
  const text = result?.content?.find((c) => c.type === "text")?.text;
  if (!res.ok || !text) throw new Error(`Metricove ne répond pas (${res.status}).`);
  if (result?.isError) throw new Error(text);
  return JSON.parse(text);
}

const cache = new Map<string, { at: number; value: MetricoveStats }>();
const CACHE_MS = 2 * 60_000;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** Figures of one account (or all of them), kept to what a block shows. Two minutes in memory. */
export async function stats(account: string, posts: number): Promise<MetricoveStats> {
  const key = `${account}\n${posts}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const raw = (await callTool("get_stats", { ...(account ? { account } : {}), limit: Math.max(1, posts) })) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
  const value: MetricoveStats = {
    available: raw.available !== false,
    url: saved()!.url,
    accounts: list(raw.accounts).map((a) => ({ account: str(a.account, 120), fetchedAt: str(a.fetchedAt, 40) || undefined, followers: num(a.followers), period: num(a.period), views: num(a.views), reach: num(a.reach), interactions: num(a.interactions) })),
    posts: list(raw.posts)
      .slice(0, posts)
      .map((p) => ({
        account: str(p.account, 120),
        caption: str(p.caption, 160),
        url: /^https:\/\//.test(str(p.url, 500)) ? str(p.url, 500) : undefined,
        publishedAt: str(p.publishedAt, 40) || undefined,
        network: str(p.network, 20) || undefined,
        views: num(p.views),
        reach: num(p.reach),
        likes: num(p.likes),
        comments: num(p.comments),
        shares: num(p.shares),
        saves: num(p.saves),
      })),
  };
  cache.set(key, { at: Date.now(), value });
  return value;
}
