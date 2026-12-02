/** Runs the whole analysis. Used by the Web Worker (and tests). Only catalog ids leave the device. */
import { fromBundle, type Bundle, type DetectionData } from "./detect";
import { collectJson, filterYear, latestYear, loadExport, makeLocal } from "./ingest";
import { scoreAll } from "./score";
import { compute } from "./stats";
import { emptyInfo, normalizeInfo, type Export, type Play, type TrackInfo } from "./types";

export type Progress = { stage: "reading" | "matching" | "scoring"; done?: number; total?: number; note?: string };

export interface EnrichItem { key: string; artist: string | null; title: string | null; track_id: string | null }

const BATCH = 50; // server MAX_ITEMS
const PARALLEL = 3;
/** Look up the most-played tracks until this share of listening time is covered (long tail = name lists only). */
export const COVERAGE_TARGET = 0.97;
export const MAX_LOOKUPS = 4000;

/** POST batches to the enrichment API. Returns what it could get; never throws for network errors. */
export async function enrichRemote(
  url: string, items: EnrichItem[], onProgress: (done: number) => void,
): Promise<{ infos: Map<string, TrackInfo>; error: string | null }> {
  const infos = new Map<string, TrackInfo>();
  let error: string | null = null;
  let next = 0, done = 0;
  const worker = async () => {
    while (next < items.length && !error) {
      const batch = items.slice(next, (next += BATCH));
      try {
        const r = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: batch }),
        });
        if (!r.ok) throw new Error(`enrichment service returned ${r.status}`);
        const j = await r.json();
        for (const [k, v] of Object.entries(j.tracks ?? {})) infos.set(k, normalizeInfo(v as TrackInfo));
      } catch (e) {
        error = e instanceof Error ? e.message : String(e); // service down: carry on with name-only matching
      }
      onProgress((done += batch.length));
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return { infos, error };
}

export class Analysis {
  exp!: Export;
  dd!: DetectionData;
  infos = new Map<string, TrackInfo>();
  local: ReturnType<typeof makeLocal>;
  years: number[] = [];
  enrichError: string | null = null;

  constructor(public tz: string) {
    this.local = makeLocal(tz);
  }

  async load(files: { name: string; data: Blob | ArrayBuffer | Uint8Array }[], bundle: Bundle) {
    this.dd = fromBundle(bundle);
    this.exp = await loadExport(await collectJson(files));
    const ys = new Set<number>();
    for (const p of this.exp.plays) if (p.kind === "music") ys.add(this.local(p.ts).year);
    this.years = [...ys].sort((a, b) => b - a);
  }

  /** Unique tracks across ALL years, most-listened first, so switching years needs no new lookups. */
  items(maxTracks = MAX_LOOKUPS, coverage = COVERAGE_TARGET): EnrichItem[] {
    const ms = new Map<string, number>();
    const first = new Map<string, Play>();
    let total = 0;
    for (const p of this.exp.plays) {
      if (p.kind !== "music" || !p.key) continue;
      ms.set(p.key, (ms.get(p.key) ?? 0) + p.ms);
      total += p.ms;
      if (!first.has(p.key)) first.set(p.key, p);
    }
    const ranked = [...ms].filter(([, v]) => v >= this.dd.rules.min_play_ms).sort((a, b) => b[1] - a[1]);
    const out: EnrichItem[] = [];
    let covered = 0;
    for (const [k, v] of ranked) {
      if (out.length >= maxTracks || covered >= coverage * total) break;
      const p = first.get(k)!;
      out.push({ key: k, artist: p.artist, title: p.track, track_id: p.trackId });
      covered += v;
    }
    return out;
  }

  async enrich(url: string | null, onProgress: (p: Progress) => void) {
    const items = this.items();
    if (url) {
      onProgress({ stage: "matching", done: 0, total: items.length });
      const { infos, error } = await enrichRemote(url, items, (done) =>
        onProgress({ stage: "matching", done, total: items.length }));
      this.infos = infos;
      this.enrichError = error;
    } else {
      this.enrichError = "offline";
    }
    for (const p of this.exp.plays) {
      if (p.kind === "music" && p.key && !this.infos.has(p.key)) this.infos.set(p.key, emptyInfo(p.key, p.track, p.artist));
    }
  }

  stats(year: number | null) {
    const y = year ?? latestYear(this.exp.plays, this.local);
    const plays = filterYear(this.exp.plays, y, this.local);
    const keys = new Set(plays.map((p) => p.key).filter(Boolean) as string[]);
    const infos = new Map([...this.infos].filter(([k]) => keys.has(k)));
    const result = compute(plays, scoreAll(infos, this.dd), infos, this.dd, this.local, y, this.exp.format);
    result.years = this.years;
    result.enrich_error = this.enrichError;
    result.attribution = this.dd.attribution;
    return result;
  }
}
