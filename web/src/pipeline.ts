/** Runs the whole analysis. Used by the Web Worker (and tests). Only catalog ids leave the device. */
import { fromBundle, type Bundle, type DetectionData } from "./detect";
import { collectJson, filterYear, latestYear, loadExport, makeLocal } from "./ingest";
import { scoreAll } from "./score";
import { compute } from "./stats";
import { norm } from "./norm";
import { emptyInfo, normalizeInfo, type Export, type Play, type TrackInfo } from "./types";

export type Progress = { stage: "reading" | "matching" | "scoring"; done?: number; total?: number; note?: string };

export interface EnrichItem {
  key: string; artist: string | null; title: string | null; track_id: string | null; artist_id?: string | null;
  fans?: boolean; // ask the server for the artist's fan count even if no heuristic needs it
}

/** Called with interim results while lookups are still running. */
export type OnPartial = (result: any) => void;

const BATCH = 50; // server MAX_ITEMS
const PARALLEL = 3;
/** Look up the most-played tracks until this share of listening time is covered (long tail = name lists only). */
export const COVERAGE_TARGET = 0.97;
export const MAX_LOOKUPS = 4000;

/**
 * POST batches to the enrichment API. Keys the server `deferred` (it ran out of its per-request
 * lookup budget, or an upstream was failing) are queued again, up to MAX_TRIES. Server errors and
 * network failures are retried with backoff, up to MAX_FAILURES in total. Never throws for them.
 */
export const MAX_TRIES = 4;
export const MAX_FAILURES = 4;

class Retryable extends Error {}

/** Backoff between retries after server errors (overridable in tests). */
export let retryDelayMs = (n: number) => 1000 * 2 ** n;
export function setRetryDelay(f: (n: number) => number) { retryDelayMs = f; }

export async function enrichRemote(
  url: string, items: EnrichItem[], onProgress: (done: number) => void,
  fetchFn: typeof fetch = fetch,
  infos: Map<string, TrackInfo> = new Map(), // filled in place, so callers can render interim results
): Promise<{ infos: Map<string, TrackInfo>; error: string | null; spotifyUnavailableUntil: number }> {
  let done = 0;
  let spotifyUnavailableUntil = 0;
  const byKey = new Map(items.map((it) => [it.key, it]));
  const tries = new Map<string, number>();
  const queue = [...items];
  let error: string | null = null;
  let inFlight = 0;
  let failures = 0;
  const worker = async () => {
    // keep going while work is queued, or other workers may still requeue deferred keys
    while (!error && (queue.length || inFlight)) {
      if (!queue.length) { await new Promise((r) => setTimeout(r, 50)); continue; }
      const batch = queue.splice(0, BATCH);
      inFlight++;
      try {
        const r = await fetchFn(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: batch }),
        });
        if (r.status >= 500 || r.status === 429) throw new Retryable(`enrichment service returned ${r.status}`);
        if (!r.ok) throw new Error(`enrichment service returned ${r.status}`);
        const j = await r.json();
        for (const [k, v] of Object.entries(j.tracks ?? {})) { infos.set(k, normalizeInfo(v as TrackInfo)); done++; }
        spotifyUnavailableUntil = Math.max(spotifyUnavailableUntil, j.spotify_unavailable_until ?? 0);
        for (const k of (j.deferred ?? []) as string[]) {
          const n = (tries.get(k) ?? 0) + 1;
          tries.set(k, n);
          if (n < MAX_TRIES && byKey.has(k)) queue.push(byKey.get(k)!);
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if ((e instanceof Retryable || e instanceof TypeError) && ++failures < MAX_FAILURES) { // 5xx / network blip
          await new Promise((r) => setTimeout(r, retryDelayMs(failures)));
          queue.unshift(...batch);
        } else {
          error = msg; // service down: carry on with name-only matching
        }
      } finally {
        inFlight--;
      }
      onProgress(Math.min(done, items.length));
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return { infos, error, spotifyUnavailableUntil };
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
      // names shared with real acts only count for obscure artists, so those need the fan count
      const ambiguous = !!p.artist && !!this.dd.pfcArtists.get(norm(p.artist))?.ambiguous;
      out.push({ key: k, artist: p.artist, title: p.track, track_id: p.trackId, ...(ambiguous ? { fans: true } : {}) });
      covered += v;
    }
    return out;
  }

  /** Name-list results right away; lookups then refine them in place (onPartial gets interim stats). */
  async enrich(url: string | null, onProgress: (p: Progress) => void, onPartial?: OnPartial, year: () => number | null = () => null) {
    for (const p of this.exp.plays) {
      if (p.kind === "music" && p.key && !this.infos.has(p.key)) this.infos.set(p.key, emptyInfo(p.key, p.track, p.artist));
    }
    const items = this.items();
    if (!url) { this.enrichError = "offline"; return; }
    this.refining = { done: 0, total: items.length };
    onPartial?.(this.stats(year()));
    const { error } = await enrichRemote(url, items, (done) => {
      this.refining = { done, total: items.length };
      onProgress({ stage: "matching", done, total: items.length });
      onPartial?.(this.stats(year()));
    }, fetch, this.infos);
    this.enrichError = error;
    this.refining = null;
  }

  refining: { done: number; total: number } | null = null;

  stats(year: number | null) {
    const y = year ?? latestYear(this.exp.plays, this.local);
    const plays = filterYear(this.exp.plays, y, this.local);
    const keys = new Set(plays.map((p) => p.key).filter(Boolean) as string[]);
    const infos = new Map([...this.infos].filter(([k]) => keys.has(k)));
    const result = compute(plays, scoreAll(infos, this.dd), infos, this.dd, this.local, y, this.exp.format);
    result.years = this.years;
    result.enrich_error = this.enrichError;
    result.attribution = this.dd.attribution;
    result.refining = this.refining;
    return result;
  }
}

// ---- pasted track lists ------------------------------------------------------------------

import { itemKey, sample, type ParsedPaste, type PastedTrack } from "./paste";
import { pasteStats, VERDICT_MAX } from "./paste-stats";

/** Lists longer than this are estimated from a seeded random sample. */
export const PASTE_SAMPLE = 1000;

export interface ExpandedList { kind: string; id: string; name: string | null; count: number; truncated: boolean; error?: string }

/** Playlist/album links -> their tracks, via the lookup service (public lists only, first 100 tracks). */
async function expandContainers(url: string, parsed: ParsedPaste): Promise<{ tracks: PastedTrack[]; lists: ExpandedList[] }> {
  const links = parsed.containers.filter((c) => (c.kind === "playlist" || c.kind === "album") && c.id).slice(0, 5);
  if (!links.length) return { tracks: [], lists: [] };
  const expandUrl = url.replace(/\/enrich$/, "/expand");
  const tracks: PastedTrack[] = [];
  const lists: ExpandedList[] = [];
  // one link per request: big playlist pages are expensive to parse on the free plan
  const results = await Promise.all(links.map(async (link) => {
    try {
      const r = await fetch(expandUrl, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ links: [link] }),
      });
      if (!r.ok) throw new Error(String(r.status));
      return ((await r.json()).lists ?? [])[0] ?? null;
    } catch {
      return { kind: link.kind, id: link.id, name: null, tracks: [], truncated: false, error: "unavailable" };
    }
  }));
  for (const l of results) {
    if (!l) continue;
    for (const t of l.tracks ?? []) tracks.push({ kind: "track", id: t.id, title: t.title || null, artist: t.artist || null });
    lists.push({ kind: l.kind, id: l.id, name: l.name, count: (l.tracks ?? []).length, truncated: !!l.truncated, error: l.error });
  }
  return { tracks, lists };
}

export async function analyzePaste(
  parsed: ParsedPaste, kind: string, bundle: Bundle, url: string | null, onProgress: (p: Progress) => void,
  onPartial?: OnPartial,
) {
  const dd = fromBundle(bundle);
  let lists: ExpandedList[] = [];
  let all = parsed.tracks;
  if (url && parsed.containers.length) {
    onProgress({ stage: "reading", note: "Opening playlist…" });
    const ex = await expandContainers(url, parsed);
    lists = ex.lists;
    const seen = new Set(all.map(itemKey));
    all = [...all, ...ex.tracks.filter((t) => !seen.has(itemKey(t)) && seen.add(itemKey(t)))];
  }
  const chosen = sample(all, PASTE_SAMPLE);
  const verdicts = chosen.length <= VERDICT_MAX;
  const items: EnrichItem[] = chosen.map((t) => ({
    key: itemKey(t), artist: t.artist, title: t.title,
    track_id: t.kind === "track" ? t.id : null,
    ...(t.kind === "artist" && t.id ? { artist_id: t.id } : {}),
    ...(verdicts ? { fans: true } : {}),
  }));
  const infos = new Map<string, TrackInfo>(items.map((it) => [it.key, emptyInfo(it.key, it.title, it.artist)]));
  const placeholder = new Map(infos); // replaced by the server's answer once a key comes back
  const pending = new Set(url ? items.map((i) => i.key) : []);
  let error: string | null = "offline";
  let spotifyUnavailableUntil = 0;

  const build = () => {
    const result: any = pasteStats(
      {
        kind, total: all.length, duplicates: parsed.duplicates, keys: items.map((i) => i.key),
        artistKeys: items.filter((i) => i.artist_id || (!i.track_id && !i.title)).map((i) => i.key),
        pendingKeys: [...pending],
      },
      infos, scoreAll(infos, dd), dd,
    );
    result.lists = lists;
    result.enrich_error = pending.size ? null : error;
    result.spotify_unavailable_until = spotifyUnavailableUntil || null;
    result.refining = pending.size ? { done: items.length - pending.size, total: items.length } : null;
    return result;
  };

  if (url) {
    onProgress({ stage: "matching", done: 0, total: items.length });
    ({ error, spotifyUnavailableUntil } = await enrichRemote(url, items, (done) => {
      for (const k of [...pending]) if (infos.get(k) !== placeholder.get(k)) pending.delete(k);
      onProgress({ stage: "matching", done, total: items.length });
      if (done) onPartial?.(build());
    }, fetch, infos));
    pending.clear();
  }
  onProgress({ stage: "scoring" });
  return build();
}
