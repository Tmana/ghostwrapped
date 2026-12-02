/** Summary for a pasted track list (no play counts, so shares are by number of tracks). */
import type { DetectionData } from "./detect";
import { norm } from "./norm";
import { marginOfError } from "./paste";
import type { Tier, TrackInfo, TrackScore } from "./types";

export const KINDS: Record<string, { label: string; owner: string }> = {
  playlist: { label: "this playlist", owner: "This playlist" },
  liked: { label: "your Liked Songs", owner: "Your Liked Songs" },
  discover: { label: "your Discover Weekly", owner: "Your Discover Weekly" },
  release: { label: "your Release Radar", owner: "Your Release Radar" },
  daylist: { label: "your daylist", owner: "Your daylist" },
  top: { label: "your Top Songs", owner: "Your Top Songs" },
  other: { label: "these tracks", owner: "These tracks" },
};

const RANK: Record<Tier, number> = { confirmed: 3, likely: 2, possible: 1, none: 0 };
const pct = (part: number, whole: number) => (whole ? Math.floor((20000 * part + whole) / (2 * whole)) / 100 : 0);

export interface PasteMeta {
  kind: string; total: number; duplicates: number; keys: string[];
  artistKeys?: string[]; // keys that are artist checks rather than songs
  pendingKeys?: string[]; // still being looked up
}

/** Up to this many items get a per-item verdict view instead of percentages. */
export const VERDICT_MAX = 10;

export function pasteStats(meta: PasteMeta, infos: Map<string, TrackInfo>, scores: Map<string, TrackScore>, dd: DetectionData) {
  const n = meta.keys.length;
  const isArtist = new Set(meta.artistKeys ?? []);
  const pending = new Set(meta.pendingKeys ?? []);
  const matched = meta.keys.filter((k) => infos.get(k)?.sources.some((s) => !s.startsWith("error:"))).length;
  const cat = (c: "ai" | "pfc") => {
    const counts = { confirmed: 0, likely: 0, possible: 0 };
    const rows: { title: string | null; artist: string; tier: Tier; reasons: unknown[]; order: number }[] = [];
    const artists = new Set<string>();
    meta.keys.forEach((k, order) => {
      const v = scores.get(k)?.[c];
      if (!v || v.tier === "none") return;
      counts[v.tier]++;
      const info = infos.get(k)!;
      const artist = info.artists.join(", ");
      artists.add(norm(artist));
      rows.push({ title: isArtist.has(k) ? null : info.title, artist, tier: v.tier, reasons: v.reasons, order });
    });
    rows.sort((a, b) => RANK[b.tier] - RANK[a.tier] || a.order - b.order);
    const low = pct(counts.confirmed, n), mid = pct(counts.confirmed + counts.likely, n);
    const high = pct(counts.confirmed + counts.likely + counts.possible, n);
    return {
      counts, pct: { low, mid, high }, moe: marginOfError(mid, n, meta.total),
      tracks_flagged: rows.length, artists_flagged: artists.size, top_tracks: rows.slice(0, 30),
    };
  };
  const composers = new Map<string, { producer: string; aliases: Set<string>; tracks: number; sources: string[] }>();
  for (const k of meta.keys) {
    if ((scores.get(k)?.pfc.tier ?? "none") === "none") continue;
    for (const a of infos.get(k)!.artists) {
      const e = dd.pfcArtists.get(norm(a));
      const who = e && (e.producer || e.company);
      if (!who) continue;
      let g = composers.get(who);
      if (!g) composers.set(who, (g = { producer: who, aliases: new Set(), tracks: 0, sources: e!.sources }));
      g.aliases.add(a);
      g.tracks++;
      break;
    }
  }
  return {
    mode: "paste",
    kind: meta.kind,
    total: meta.total,
    analysed: n,
    sampled: n < meta.total,
    duplicates: meta.duplicates,
    coverage: { matched, matched_pct: pct(matched, n) },
    ai: cat("ai"),
    pfc: {
      ...cat("pfc"),
      composers: [...composers.values()].sort((a, b) => b.tracks - a.tracks)
        .map((g) => ({ producer: g.producer, aliases: [...g.aliases].sort(), tracks: g.tracks, sources: g.sources })),
    },
    items: n <= VERDICT_MAX
      ? meta.keys.map((k) => {
          const info = infos.get(k)!;
          const sc = scores.get(k)!;
          return {
            is_artist: isArtist.has(k),
            title: isArtist.has(k) ? null : info.title,
            artist: info.artists.join(", ") || null,
            matched: info.sources.some((x) => !x.startsWith("error:")),
            pending: pending.has(k),
            fans: info.deezer_artist_fans,
            ai: { tier: sc.ai.tier, reasons: sc.ai.reasons },
            pfc: { tier: sc.pfc.tier, reasons: sc.pfc.reasons },
          };
        })
      : null,
    attribution: dd.attribution,
  };
}
