"use client";

import { BarChart3, Unplug } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, when } from "@/lib/utils";
import { Button } from "./ui";

type Status = { url: string | null; connected: boolean; connectedAt: string | null };

/** Réglages > Metricove: lets Cairn read Metricove's figures for the "Metricove" blocks of the notes. */
export function MetricoveSettings() {
  const [status, setStatus] = useState<Status | null>(null);

  useEffect(() => {
    api<Status>("/api/settings/metricove").then(setStatus, () => {});
    const answer = new URLSearchParams(location.search).get("metricove");
    if (answer) {
      if (answer === "ok") toast("Metricove est connecté", { description: "Ajoute un bloc « Metricove » dans une note avec « / »." });
      else toast.error(answer);
      history.replaceState(null, "", location.pathname + location.hash);
    }
  }, []);

  const disconnect = async () => {
    setStatus(await api<Status>("/api/settings/metricove", { method: "DELETE" }));
    toast("Metricove est déconnecté");
  };

  if (!status?.url) return null;
  const host = new URL(status.url).host;
  return (
    <div id="metricove" className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-5 shadow-card">
      <div>
        <h2 className="text-[15px] font-medium">Metricove</h2>
        <p className="mt-1 text-[13px] text-ink-3">
          {status.connected
            ? `Connecté à ${host}${status.connectedAt ? ` depuis ${when(status.connectedAt)}` : ""}. Les blocs « Metricove » de tes notes affichent les chiffres à jour.`
            : `Affiche les chiffres de ${host} (abonnés, vues, posts) dans tes notes. Metricove te demande ton accord, et Cairn ne peut que lire.`}
        </p>
      </div>
      {status.connected ? (
        <Button className="self-start" onClick={disconnect}>
          <Unplug className="size-4" />
          Déconnecter
        </Button>
      ) : (
        <a
          href="/api/metricove/connect"
          className="press inline-flex h-9 items-center gap-1.5 self-start rounded-lg bg-accent px-3.5 text-[13.5px] font-medium text-accent-ink shadow-[0_1px_0_rgba(255,255,255,0.25)_inset,0_1px_2px_rgba(0,0,0,0.12),0_6px_16px_-6px_var(--accent)] hover:brightness-[1.06]"
        >
          <BarChart3 className="size-4" />
          Connecter Metricove
        </a>
      )}
    </div>
  );
}
