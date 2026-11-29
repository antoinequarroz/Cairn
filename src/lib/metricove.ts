// The "metricove" block of a note: live figures from Metricove, read through Cairn's server.
//
//   ```metricove
//   compte: @carnadzons
//   posts: 8
//   mesure: vues
//   ```

export const MEASURES = {
  vues: { key: "views", label: "Vues" },
  portée: { key: "reach", label: "Portée" },
  likes: { key: "likes", label: "Likes" },
  commentaires: { key: "comments", label: "Commentaires" },
  partages: { key: "shares", label: "Partages" },
  enregistrements: { key: "saves", label: "Enregistrements" },
} as const;

export type Measure = keyof typeof MEASURES;
export type MetricoveBlock = { account: string; posts: number; measure: Measure };

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** Reads the block's lines ("clé: valeur"). Unknown keys are ignored, bad values fall back to the defaults. */
export function parseBlock(source: string): MetricoveBlock {
  const out: MetricoveBlock = { account: "", posts: 8, measure: "vues" };
  for (const line of source.split("\n")) {
    const at = line.indexOf(":");
    if (at < 1) continue;
    const key = fold(line.slice(0, at));
    const value = line.slice(at + 1).trim();
    if (key === "compte" || key === "account") out.account = value.slice(0, 80);
    else if (key === "posts") {
      const n = Number.parseInt(value, 10);
      if (Number.isFinite(n)) out.posts = Math.min(20, Math.max(0, n));
    } else if (key === "mesure" || key === "measure") {
      const m = (Object.keys(MEASURES) as Measure[]).find((k) => fold(k) === fold(value) || MEASURES[k].key === fold(value));
      if (m) out.measure = m;
    }
  }
  return out;
}

export type MetricoveAccount = { account: string; fetchedAt?: string; followers?: number; period?: number; views?: number; reach?: number; interactions?: number };
export type MetricovePost = {
  account: string;
  caption: string;
  url?: string;
  publishedAt?: string;
  network?: string;
  views?: number;
  reach?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
};
export type MetricoveStats = { available: boolean; accounts: MetricoveAccount[]; posts: MetricovePost[]; url: string };

/** "9 586", "12,4 k", "1,2 M": short enough for a tile. */
export function compact(n: number | undefined) {
  if (n === undefined || n === null || !Number.isFinite(n)) return "–";
  if (Math.abs(n) < 10_000) return n.toLocaleString("fr-CH");
  const [div, unit] = Math.abs(n) < 1_000_000 ? [1_000, "k"] : [1_000_000, "M"];
  return `${(n / div).toLocaleString("fr-CH", { maximumFractionDigits: 1 })} ${unit}`;
}

/** The text that starts a new block from the "/" menu. */
export const BLOCK_TEMPLATE = "```metricove\ncompte: \nposts: 8\nmesure: vues\n```";
