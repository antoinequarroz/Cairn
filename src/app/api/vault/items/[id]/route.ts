import { NextResponse } from "next/server";
import { deleteVaultItem, listVaultItems, saveVaultItem } from "@/server/db";
import { body, fail, MAX_BLOB, text } from "@/server/http";

type Ctx = { params: Promise<{ id: string }> };

/**
 * `ifUpdatedAt` (optional, sent by the Mac and iPhone apps when they send an edit made offline): the
 * date of the version the edit starts from. When the item changed since (on another device), nothing
 * is written and the answer is a 409 with the current item, still encrypted: the app keeps its
 * version as a copy instead of overwriting the other one.
 */
export async function PUT(req: Request, { params }: Ctx) {
  const { id } = await params;
  const b = await body(req);
  const data = text(b.data, MAX_BLOB);
  if (!data || !data.startsWith("v1.") || (b.ifUpdatedAt !== undefined && typeof b.ifUpdatedAt !== "string")) return fail("Élément invalide");
  const current = listVaultItems().find((i) => i.id === id);
  if (!current) return fail("Élément introuvable", 404);
  if (b.ifUpdatedAt !== undefined && current.updatedAt !== b.ifUpdatedAt) return NextResponse.json({ error: "Élément modifié ailleurs entre-temps", item: current }, { status: 409 });
  return NextResponse.json({ item: saveVaultItem(id, data) });
}

export async function DELETE(_: Request, { params }: Ctx) {
  return deleteVaultItem((await params).id) ? NextResponse.json({ ok: true }) : fail("Élément introuvable", 404);
}
