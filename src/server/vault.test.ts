import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "cairn-vault-"));
});

import { PUT } from "@/app/api/vault/items/[id]/route";
import { POST } from "@/app/api/vault/items/route";
import { createVaultMeta, listVaultItems } from "./db";

const post = (json: unknown) => POST(new Request("http://x/api/vault/items", { method: "POST", body: JSON.stringify(json) }));

describe("import dans le coffre", () => {
  it("refuse tant que le coffre n'existe pas", async () => {
    expect((await post({ items: ["v1.a.b"] })).status).toBe(409);
  });

  it("ajoute un lot d'éléments chiffrés, et refuse tout lot qui contient du texte en clair", async () => {
    createVaultMeta({ v: 1, kdf: { name: "argon2id", salt: "c2Fs", memoryKiB: 1024, iterations: 1, parallelism: 1 }, wrappedKey: "v1.a.b" });
    expect((await post({ items: ["v1.a.b", "mot de passe en clair"] })).status).toBe(400);
    expect(listVaultItems()).toHaveLength(0);
    expect((await post({ items: [] })).status).toBe(400);
    expect((await post({ items: Array(501).fill("v1.a.b") })).status).toBe(400);

    const res = await post({ items: ["v1.a.1", "v1.a.2", "v1.a.3"] });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ added: 3 });
    expect(new Set(listVaultItems().map((i) => i.id)).size).toBe(3);
  });

  it("ajoute toujours un élément seul", async () => {
    expect((await post({ data: "v1.x.y" })).status).toBe(201);
    expect(listVaultItems()).toHaveLength(4);
  });
});

const put = (id: string, json: unknown) => PUT(new Request(`http://x/api/vault/items/${id}`, { method: "PUT", body: JSON.stringify(json) }), { params: Promise.resolve({ id }) });

describe("modification d'un élément depuis les apps", () => {
  it("écrit sans condition quand ifUpdatedAt manque (web)", async () => {
    const item = listVaultItems()[0];
    const res = await put(item.id, { data: "v1.web.1" });
    expect(res.status).toBe(200);
    expect((await res.json()).item.data).toBe("v1.web.1");
  });

  it("refuse d'écraser une version plus récente et renvoie celle du serveur", async () => {
    const item = listVaultItems().find((i) => i.data === "v1.web.1")!;
    const stale = "2000-01-01T00:00:00.000Z";
    const res = await put(item.id, { data: "v1.app.1", ifUpdatedAt: stale });
    expect(res.status).toBe(409);
    expect((await res.json()).item).toEqual(item);
    expect(listVaultItems().find((i) => i.id === item.id)?.data).toBe("v1.web.1");

    const ok = await put(item.id, { data: "v1.app.2", ifUpdatedAt: item.updatedAt });
    expect(ok.status).toBe(200);
    expect((await ok.json()).item.data).toBe("v1.app.2");
  });

  it("répond 404 pour un élément supprimé ailleurs, et refuse un ifUpdatedAt qui n'est pas du texte", async () => {
    expect((await put("disparu", { data: "v1.a.b", ifUpdatedAt: "x" })).status).toBe(404);
    expect((await put(listVaultItems()[0].id, { data: "v1.a.b", ifUpdatedAt: 3 })).status).toBe(400);
  });
});
