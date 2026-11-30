"use client";

import { ExternalLink, Loader2, RotateCw } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { compact, MEASURES, parseBlock, type MetricovePost, type MetricoveStats } from "@/lib/metricove";
import { ApiError, api, when } from "@/lib/utils";

const COLOR = "#ff5a1f";

type State = { kind: "loading" } | { kind: "off"; message: string } | { kind: "error"; message: string } | { kind: "ok"; data: MetricoveStats };

/** A "metricove" block of a note: the account's figures and its latest posts, read live from Metricove. */
export function MetricoveBlock({ source }: { source: string }) {
  const block = useMemo(() => parseBlock(source), [source]);
  const [state, setState] = useState<State>({ kind: "loading" });

  const load = useCallback(() => {
    setState({ kind: "loading" });
    const q = new URLSearchParams({ compte: block.account, posts: String(block.posts) });
    api<MetricoveStats>(`/api/metricove?${q}`).then(
      (data) => setState({ kind: "ok", data }),
      (e: Error) => setState({ kind: e instanceof ApiError && e.status === 409 ? "off" : "error", message: e.message }),
    );
  }, [block.account, block.posts]);

  useEffect(load, [load]);

  return (
    <div className="metricove-block not-prose my-3 rounded-xl border border-line-strong bg-surface p-4 shadow-card">
      <div className="mb-3 flex items-center gap-2 text-[12.5px] text-ink-3">
        <span className="flex size-5 items-center justify-center rounded-md text-[11px] font-semibold text-white" style={{ background: COLOR }}>
          M
        </span>
        <span className="font-medium text-ink-2">Metricove</span>
        <span className="truncate">· {block.account || "tous les comptes"}</span>
        {state.kind === "ok" && (
          <>
            <button onClick={load} aria-label="Actualiser" title="Actualiser" className="ml-auto rounded-md p-1 hover:bg-ink/5 hover:text-ink">
              <RotateCw className="size-3.5" />
            </button>
            <a href={state.data.url} target="_blank" rel="noreferrer noopener" title="Ouvrir Metricove" className="rounded-md p-1 hover:bg-ink/5 hover:text-ink">
              <ExternalLink className="size-3.5" />
            </a>
          </>
        )}
      </div>
      {state.kind === "loading" ? (
        <div className="flex items-center gap-2 py-6 text-[13px] text-ink-3">
          <Loader2 className="size-4 animate-spin" /> Lecture des chiffres…
        </div>
      ) : state.kind === "off" ? (
        <div className="py-2 text-[13px] text-ink-2">
          {state.message}{" "}
          <Link href="/settings#metricove" className="text-accent underline underline-offset-2">
            Connecter Metricove
          </Link>
        </div>
      ) : state.kind === "error" ? (
        <div className="py-2 text-[13px] text-danger">{state.message}</div>
      ) : (
        <Figures data={state.data} measure={block.measure} posts={block.posts} />
      )}
    </div>
  );
}

const sum = (xs: (number | undefined)[]) => (xs.some((x) => x !== undefined) ? xs.reduce<number>((a, x) => a + (x ?? 0), 0) : undefined);

function Figures({ data, measure, posts }: { data: MetricoveStats; measure: keyof typeof MEASURES; posts: number }) {
  if (!data.available || !data.accounts.length) return <div className="py-2 text-[13px] text-ink-3">Aucun chiffre pour ce compte dans Metricove.</div>;
  const a = data.accounts;
  const period = a.find((x) => x.period)?.period;
  const fetched = a.map((x) => x.fetchedAt).filter(Boolean).sort().at(-1);
  const tiles = [
    { label: "Abonnés", value: sum(a.map((x) => x.followers)) },
    { label: period ? `Vues · ${period} j` : "Vues", value: sum(a.map((x) => x.views)) },
    { label: period ? `Portée · ${period} j` : "Portée", value: sum(a.map((x) => x.reach)) },
    { label: period ? `Interactions · ${period} j` : "Interactions", value: sum(a.map((x) => x.interactions)) },
  ];
  return (
    <>
      <div className="grid grid-cols-4 gap-2 max-sm:grid-cols-2">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-lg bg-surface-2 px-3 py-2">
            <div className="truncate text-[11.5px] text-ink-3">{t.label}</div>
            <div className="tabular mt-0.5 text-[19px] font-semibold tracking-[-0.01em]">{compact(t.value)}</div>
          </div>
        ))}
      </div>
      {posts > 0 && data.posts.length > 0 && <Bars posts={data.posts} measure={measure} />}
      <div className="mt-2 text-[11.5px] text-ink-3">
        {a.length > 1 ? `${a.length} comptes : ${a.map((x) => x.account).join(", ")}. ` : ""}
        {fetched ? `Chiffres lus par Metricove ${when(fetched)}.` : ""}
      </div>
    </>
  );
}

const W = 600;
const H = 140;

/** One bar per post, oldest on the left. One series: the title names it, no legend. */
function Bars({ posts, measure }: { posts: MetricovePost[]; measure: keyof typeof MEASURES }) {
  const { key, label } = MEASURES[measure];
  const list = [...posts].reverse();
  const values = list.map((p) => (p[key] as number | undefined) ?? 0);
  const max = Math.max(1, ...values);
  const top = values.indexOf(Math.max(...values));
  const [hover, setHover] = useState<number | null>(null);
  const slot = W / list.length;
  const bar = Math.max(4, Math.min(36, slot - 2));
  const y = (v: number) => H - 18 - (v / max) * (H - 36);

  return (
    <div className="mt-4">
      <div className="mb-1 text-[12px] font-medium text-ink-2">
        {label} des {list.length} derniers posts
      </div>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="block h-[140px] w-full overflow-visible" role="img" aria-label={`${label} des derniers posts`} onMouseLeave={() => setHover(null)}>
          <line x1={0} x2={W} y1={H - 18} y2={H - 18} stroke="var(--line-strong)" strokeWidth={1} />
          {list.map((p, i) => {
            const v = values[i];
            const x = i * slot + (slot - bar) / 2;
            const h = Math.max(v > 0 ? 2 : 0, H - 18 - y(v));
            const r = Math.min(4, bar / 2, h);
            return (
              <g key={i} onMouseEnter={() => setHover(i)}>
                <rect x={i * slot} y={0} width={slot} height={H} fill="transparent" />
                <path
                  d={`M${x},${H - 18} v${-(h - r)} q0,${-r} ${r},${-r} h${bar - 2 * r} q${r},0 ${r},${r} v${h - r} z`}
                  fill={COLOR}
                  opacity={hover === null || hover === i ? 1 : 0.45}
                />
                {i === top && v > 0 && (
                  <text x={x + bar / 2} y={y(v) - 5} textAnchor="middle" fontSize={11} fill="var(--ink-2)" className="tabular">
                    {compact(v)}
                  </text>
                )}
              </g>
            );
          })}
          {list.length > 0 && (
            <>
              <text x={0} y={H - 3} fontSize={10.5} fill="var(--ink-3)">
                {list[0].publishedAt ? new Date(list[0].publishedAt).toLocaleDateString("fr-CH", { day: "numeric", month: "short" }) : ""}
              </text>
              <text x={W} y={H - 3} fontSize={10.5} fill="var(--ink-3)" textAnchor="end">
                {list.at(-1)?.publishedAt ? new Date(list.at(-1)!.publishedAt!).toLocaleDateString("fr-CH", { day: "numeric", month: "short" }) : ""}
              </text>
            </>
          )}
        </svg>
        {hover !== null && (
          <div
            className="pointer-events-none absolute bottom-[calc(100%+6px)] z-10 w-[220px] -translate-x-1/2 rounded-lg border border-line-strong bg-surface px-3 py-2 text-[12px] shadow-card"
            style={{ left: `clamp(110px, ${((hover + 0.5) / list.length) * 100}%, calc(100% - 110px))` }}
          >
            <div className="tabular font-semibold">
              {compact(values[hover])} {label.toLowerCase()}
            </div>
            <div className="mt-0.5 line-clamp-2 text-ink-2">{list[hover].caption || "Sans texte"}</div>
            <div className="mt-1 text-ink-3">
              {list[hover].network} · {list[hover].publishedAt ? new Date(list[hover].publishedAt!).toLocaleDateString("fr-CH", { day: "numeric", month: "long" }) : ""}
            </div>
          </div>
        )}
      </div>
      <table className="sr-only" aria-label="Tableau des chiffres">
        <caption>{label} des derniers posts</caption>
        <tbody>
          {list.map((p, i) => (
            <tr key={i}>
              <td>{p.publishedAt}</td>
              <td>{p.caption}</td>
              <td>{values[i]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
