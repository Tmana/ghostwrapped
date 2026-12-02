/** Wrapped-style aggregates. Mirrors py/ghostwrapped/stats.py exactly (golden-tested). */
import type { DetectionData } from "./detect";
import type { LocalParts } from "./ingest";
import { norm } from "./norm";
import type { Play, Tier, TrackInfo, TrackScore } from "./types";

export const BENCHMARKS = {
  ai_stream_share: {
    text: "Deezer reports fully AI-generated tracks make up roughly 1–3% of all streams",
    low: 1.0,
    high: 3.0,
    source: "https://techcrunch.com/2026/07/21/music-streamer-deezer-says-more-than-50-of-daily-uploads-are-ai-generated/",
  },
};
const RANK: Record<Tier, number> = { confirmed: 3, likely: 2, possible: 1, none: 0 };
const TIERS = ["confirmed", "likely", "possible"] as const;

// Integer half-up rounding, identical to the Python helpers.
const pct = (part: number, whole: number) => (whole ? Math.floor((20000 * part + whole) / (2 * whole)) / 100 : 0);
const min = (ms: number) => Math.floor((ms + 30000) / 60000);
const min1 = (ms: number) => Math.floor((ms + 3000) / 6000) / 10;

/** Counter with Python's insertion-ordered, stable most_common(). */
class Counter<K> extends Map<K, number> {
  add(k: K, v: number) { this.set(k, (this.get(k) ?? 0) + v); }
  n(k: K) { return this.get(k) ?? 0; }
  mostCommon(limit?: number): [K, number][] {
    const s = [...this.entries()].sort((a, b) => b[1] - a[1]);
    return limit == null ? s : s.slice(0, limit);
  }
  total() { let t = 0; for (const v of this.values()) t += v; return t; }
}

const tierOf = (s: TrackScore | undefined, cat: "ai" | "pfc"): Tier => (s ? s[cat].tier : "none");

export function compute(
  plays: Play[], scores: Map<string, TrackScore>, infos: Map<string, TrackInfo>, dd: DetectionData,
  local: (ts: number) => LocalParts, year: number | null, format: string,
) {
  const minMs = dd.rules.min_play_ms;
  const music = plays.filter((p) => p.kind === "music" && p.key);
  const totalMs = music.reduce((t, p) => t + p.ms, 0);
  const out: any = {
    year,
    format,
    totals: {
      minutes: min(totalMs),
      streams: music.filter((p) => p.ms >= minMs).length,
      tracks: new Set(music.map((p) => p.key)).size,
      artists: new Set(music.filter((p) => p.artist).map((p) => norm(p.artist!))).size,
      podcast_minutes: min(plays.filter((p) => p.kind === "podcast").reduce((t, p) => t + p.ms, 0)),
    },
    coverage: coverage(music, infos, totalMs),
    benchmarks: BENCHMARKS,
  };
  for (const cat of ["ai", "pfc"] as const) out[cat] = category(cat, music, scores, dd, local, totalMs, format);
  out.pfc.composers = composers(music, scores, dd);
  return out;
}

function coverage(music: Play[], infos: Map<string, TrackInfo>, totalMs: number) {
  let found = 0, labelled = 0;
  for (const p of music) {
    const i = infos.get(p.key!);
    if (!i) continue;
    if (i.sources.length) found += p.ms;
    if (i.label || i.p_lines.length || i.artist_labels.length) labelled += p.ms;
  }
  return { matched_pct: pct(found, totalMs), label_pct: pct(labelled, totalMs) };
}

function category(
  cat: "ai" | "pfc", music: Play[], scores: Map<string, TrackScore>, dd: DetectionData,
  local: (ts: number) => LocalParts, totalMs: number, format: string,
) {
  const minMs = dd.rules.min_play_ms;
  const byTierMs = new Counter<string>(), byTierStreams = new Counter<string>();
  const trackMs = new Counter<string>(), artistMs = new Counter<string>();
  const artistName = new Map<string, string>();
  const monthAll = new Counter<string>(), monthHit = new Counter<string>();
  const hourAll = new Counter<number>(), hourHit = new Counter<number>();
  const grid = new Map<number, [number, number]>(); // weekday*24+hour -> [hit, all]
  const reasonHit = new Counter<string>(), reasonAll = new Counter<string>();
  const sample = new Map<string, Play>();

  for (const p of music) {
    const tier = tierOf(scores.get(p.key!), cat);
    const lp = local(p.ts);
    const hit = RANK[tier] >= RANK.likely; // "best estimate" = confirmed + likely
    byTierMs.add(tier, p.ms);
    if (p.ms >= minMs) byTierStreams.add(tier, 1);
    monthAll.add(lp.month, p.ms);
    hourAll.add(lp.hour, p.ms);
    const gk = lp.weekday * 24 + lp.hour;
    const cell = grid.get(gk) ?? [0, 0];
    grid.set(gk, cell);
    cell[1] += p.ms;
    if (format === "extended" && p.reasonStart) reasonAll.add(p.reasonStart, p.ms);
    if (tier !== "none") {
      trackMs.add(p.key!, p.ms);
      if (!sample.has(p.key!)) sample.set(p.key!, p);
      if (p.artist) {
        const a = norm(p.artist);
        artistMs.add(a, p.ms);
        if (!artistName.has(a)) artistName.set(a, p.artist);
      }
    }
    if (hit) {
      monthHit.add(lp.month, p.ms);
      hourHit.add(lp.hour, p.ms);
      cell[0] += p.ms;
      if (format === "extended" && p.reasonStart) reasonHit.add(p.reasonStart, p.ms);
    }
  }

  const conf = byTierMs.n("confirmed");
  const likely = conf + byTierMs.n("likely");
  const high = likely + byTierMs.n("possible");

  let peak: { hour: number; pct: number; minutes: number } | null = null;
  for (const [h, allMs] of hourAll) {
    if (allMs < 0.01 * totalMs) continue;
    const share = pct(hourHit.n(h), allMs);
    if (peak == null || share > peak.pct) peak = { hour: h, pct: share, minutes: min(hourHit.n(h)) };
  }

  let reasons: Record<string, { flagged_pct: number; overall_pct: number }> | null = null;
  if (reasonHit.size) {
    const hitTotal = reasonHit.total();
    reasons = {};
    for (const [r, ms] of reasonHit.mostCommon(6))
      reasons[r] = { flagged_pct: pct(ms, hitTotal), overall_pct: pct(reasonAll.n(r), reasonAll.total()) };
  }

  const tiersObj = (c: Counter<string>, f: (v: number) => number) =>
    Object.fromEntries(TIERS.map((t) => [t, f(c.n(t))]));

  return {
    minutes: tiersObj(byTierMs, min),
    streams: tiersObj(byTierStreams, (v) => v),
    pct: { low: pct(conf, totalMs), mid: pct(likely, totalMs), high: pct(high, totalMs) },
    tracks_flagged: trackMs.size,
    artists_flagged: artistMs.size,
    top_tracks: trackMs.mostCommon(10).map(([key, ms]) => {
      const sc = scores.get(key)![cat];
      const p = sample.get(key)!;
      return { track: p.track, artist: p.artist, minutes: min1(ms), tier: sc.tier, reasons: sc.reasons };
    }),
    top_artists: artistMs.mostCommon(10).map(([a, ms]) => ({ artist: artistName.get(a)!, minutes: min1(ms) })),
    months: [...monthAll.keys()].sort().map((m) => ({ month: m, pct: pct(monthHit.n(m), monthAll.n(m)), minutes: min(monthHit.n(m)) })),
    heatmap: Array.from({ length: 7 }, (_, d) =>
      Array.from({ length: 24 }, (_, h) => {
        const c = grid.get(d * 24 + h);
        return c && c[1] ? pct(c[0], c[1]) : null;
      }),
    ),
    peak_hour: peak,
    reason_start: reasons,
  };
}

function composers(music: Play[], scores: Map<string, TrackScore>, dd: DetectionData) {
  const groups = new Map<string, { producer: string; aliases: Set<string>; ms: number; sources: string[] }>();
  for (const p of music) {
    if (!p.artist || tierOf(scores.get(p.key!), "pfc") === "none") continue;
    const e = dd.pfcArtists.get(norm(p.artist));
    const who = e && (e.producer || e.company);
    if (!who) continue;
    let g = groups.get(who);
    if (!g) groups.set(who, (g = { producer: who, aliases: new Set(), ms: 0, sources: e!.sources }));
    g.aliases.add(p.artist);
    g.ms += p.ms;
  }
  return [...groups.values()]
    .sort((a, b) => b.ms - a.ms)
    .map((g) => ({ producer: g.producer, aliases: [...g.aliases].sort(), minutes: min(g.ms), sources: g.sources }));
}
