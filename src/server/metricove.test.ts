import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "cairn-metricove-"));
});

import { disconnect, finish, metricoveUrl, NotConnected, start, stats, status } from "./metricove";

const M = "https://metricove.example.ch";
const req = new Request("https://cairn.example.ch/api/metricove/connect");
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

let calls: { url: string; init: RequestInit }[] = [];
let mcp: (body: Record<string, unknown>) => Response;

beforeEach(() => {
  vi.stubEnv("SUITE_APPS", `Metricove=${M}`);
  vi.stubEnv("APP_URL", "https://cairn.example.ch");
  calls = [];
  mcp = () => json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify({ available: true, accounts: [{ account: "instagram @carnadzons", followers: 418, period: 28, views: 9586 }], posts: [{ account: "instagram @carnadzons", caption: "x".repeat(500), url: "https://www.instagram.com/p/1/", views: 4501, publishedAt: "2026-11-11T11:00:21.000Z", thumb: "secret" }, { url: "javascript:alert(1)" }] }) }] } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url === `${M}/api/oauth/register`) return json({ client_id: "mcp_cairn" }, 201);
    if (url === `${M}/api/oauth/token`) return json({ access_token: "mcv_key", token_type: "Bearer" });
    if (url === `${M}/api/mcp`) return mcp(JSON.parse(String(init.body)));
    return json({}, 404);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  disconnect();
});

async function connect() {
  const { location, pending } = await start(req);
  const auth = new URL(location);
  await finish(new URLSearchParams({ code: "abc", state: auth.searchParams.get("state")! }), pending);
  return auth;
}

describe("connexion à Metricove", () => {
  it("finds Metricove's address in SUITE_APPS, or METRICOVE_URL first", () => {
    expect(metricoveUrl()).toBe(M);
    expect(metricoveUrl({ METRICOVE_URL: "https://autre.example/" })).toBe("https://autre.example");
    expect(metricoveUrl({ SUITE_APPS: "off" })).toBeNull();
  });

  it("registers Cairn, sends the browser to the consent page with PKCE, then keeps the key", async () => {
    const auth = await connect();
    expect(auth.origin + auth.pathname).toBe(`${M}/oauth/authorize`);
    expect(auth.searchParams.get("client_id")).toBe("mcp_cairn");
    expect(auth.searchParams.get("redirect_uri")).toBe("https://cairn.example.ch/api/metricove/callback");
    expect(auth.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const token = new URLSearchParams(String(calls.find((c) => c.url.endsWith("/token"))!.init.body));
    const verifier = token.get("code_verifier")!;
    expect(crypto.createHash("sha256").update(verifier).digest("base64url")).toBe(auth.searchParams.get("code_challenge"));
    expect(status()).toMatchObject({ connected: true, url: M });
  });

  it("refuses a wrong state, an expired request and a refusal", async () => {
    const { pending } = await start(req);
    await expect(finish(new URLSearchParams({ code: "abc", state: "autre" }), pending)).rejects.toThrow(/invalide/);
    await expect(finish(new URLSearchParams({ code: "abc", state: "x" }), undefined)).rejects.toThrow(/expiré/);
    await expect(finish(new URLSearchParams({ error: "access_denied" }), pending)).rejects.toThrow(/pas donné/);
    expect(status().connected).toBe(false);
  });
});

describe("chiffres de Metricove", () => {
  it("is refused before the connection", async () => {
    await expect(stats("@carnadzons", 8)).rejects.toBeInstanceOf(NotConnected);
  });

  it("reads get_stats with the key, and keeps only what a block shows", async () => {
    await connect();
    const s = await stats("@carnadzons", 8);
    const call = calls.find((c) => c.url === `${M}/api/mcp`)!;
    expect((call.init.headers as Record<string, string>).Authorization).toBe("Bearer mcv_key");
    expect(JSON.parse(String(call.init.body)).params).toEqual({ name: "get_stats", arguments: { account: "@carnadzons", limit: 8 } });
    expect(s.accounts[0]).toMatchObject({ followers: 418, views: 9586, period: 28 });
    expect(s.posts[0].caption).toHaveLength(160);
    expect(s.posts[0]).not.toHaveProperty("thumb");
    expect(s.posts[1].url).toBeUndefined();
  });

  it("forgets the key when Metricove revokes it", async () => {
    await connect();
    mcp = () => json({ error: "Clé manquante ou révoquée" }, 401);
    await expect(stats("@autre", 3)).rejects.toBeInstanceOf(NotConnected);
    expect(status().connected).toBe(false);
  });
});
