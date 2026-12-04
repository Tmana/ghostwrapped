/**
 * Catalog enrichment core: TS port of py/ghostwrapped/enrich.py, runtime-agnostic (Cloudflare
 * Worker in production, Node in tests). Only catalog identifiers are handled here.
 */

import rules from "../../data/rules.json";

export interface TrackInfo {
  key: string; title: string | null; artists: string[]; spotify_artist_ids: string[];
  isrc: string | null; label: string | null; p_lines: string[]; artist_labels: string[];
  release_date: string | null; duration_s: number | null; genres: string[];
  deezer_artist_fans: number | null; deezer_artist_albums: number | null; sources: string[];
}
export interface Item {
  key: string; artist: string | null; title: string | null; track_id: string | null;
  artist_id?: string | null; // Spotify artist id: "is this artist a ghost?" checks
  fans?: boolean; // always fetch the artist's fan count (verdict views, ambiguous aliases)
}
export interface Cache {
  getMany(ns: string, keys: string[]): Promise<Map<string, unknown>>;
  put(ns: string, k: string, v: unknown): Promise<void>;
}

const DEEZER = "https://api.deezer.com";
const SPOTIFY = "https://api.spotify.com/v1";
export const MAX_ITEMS = 50;
const ALLOWED = new Set(["key", "artist", "title", "track_id", "artist_id", "fans"]);
const TRACK_ID_RE = /^[A-Za-z0-9]{22}$/;

/** Thrown when a request has spent its outbound-call budget (Workers free plan: ~50 per request). */
/** An upstream kept failing (errors, throttling): retry later, and never cache it as "not found". */
export class UpstreamFailed extends Error {
  name = "UpstreamFailed";
}

export class BudgetExceeded extends Error {
  name = "BudgetExceeded";
}

export function norm(s: string): string {
  const ascii = s.normalize("NFKD").replace(/[^\x00-\x7f]/g, "");
  return ascii.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean).join(" ");
}

/** Reject anything that isn't a catalog identifier (mirrors py/ghostwrapped/server.py). */
export function validate(body: any): Item[] {
  const items = body?.items;
  if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS) throw new Error(`items must be a list of 1..${MAX_ITEMS}`);
  return items.map((it: any) => {
    if (!it || typeof it !== "object" || Object.keys(it).some((k) => !ALLOWED.has(k)) || typeof it.key !== "string")
      throw new Error(`each item may only contain ${[...ALLOWED].sort().join(", ")}`);
    const tid = it.track_id ?? null;
    if (tid !== null && !(typeof tid === "string" && TRACK_ID_RE.test(tid))) throw new Error("bad track_id");
    const aid = it.artist_id ?? null;
    if (aid !== null && !(typeof aid === "string" && TRACK_ID_RE.test(aid))) throw new Error("bad artist_id");
    const artist = typeof it.artist === "string" ? it.artist.slice(0, 300) || null : null;
    const title = typeof it.title === "string" ? it.title.slice(0, 300) || null : null;
    if (!tid && !aid && !artist) throw new Error("need track_id, artist_id or artist");
    return { key: it.key.slice(0, 600), artist, title, track_id: tid, artist_id: aid, ...(it.fans === true ? { fans: true } : {}) };
  });
}

export function itemCacheKey(it: Item): string {
  if (it.track_id) return `sp:${it.track_id}`;
  if (it.artist_id) return `spa:${it.artist_id}`;
  return it.title ? `nm:${norm(it.artist ?? "")}\x1f${norm(it.title)}` : `nma:${norm(it.artist ?? "")}`;
}

function emptyInfo(key: string, title: string | null, artist: string | null): TrackInfo {
  return {
    key, title, artists: artist ? [artist] : [], spotify_artist_ids: [], isrc: null, label: null, p_lines: [],
    artist_labels: [], release_date: null, duration_s: null, genres: [], deezer_artist_fans: null,
    deezer_artist_albums: null, sources: [],
  };
}

const MAX_RETRY_AFTER_S = 5;
const RETRY = Symbol("retry");

/** Late-bound global fetch: Workers throws "Illegal invocation" if `fetch` is stored and called as a method. */
const globalFetch: typeof fetch = (input, init) => fetch(input, init);

/** Sliding-window limiter + retry. One instance per upstream per isolate. */
export class Upstream {
  private stamps: number[] = [];
  /** Set when the upstream answers 429 with a long Retry-After (a quota window): skip calls until then. */
  blockedUntil = 0;
  /** failHard: throw UpstreamFailed instead of returning null once retries run out (Deezer, embeds);
   *  null is kept for genuine "not found" answers so only those get cached. */
  constructor(private n: number, private perMs: number, private fetchFn: typeof fetch = globalFetch,
              private sleep = (ms: number) => new Promise((r) => setTimeout(r, ms)), private failHard = false) {}

  private fail(): null {
    if (this.failHard) throw new UpstreamFailed();
    return null;
  }

  private async slot() {
    for (;;) {
      const now = Date.now();
      this.stamps = this.stamps.filter((t) => now - t < this.perMs);
      if (this.stamps.length < this.n) { this.stamps.push(now); return; }
      await this.sleep(this.perMs - (now - this.stamps[0]) + 5);
    }
  }

  get blocked(): boolean { return Date.now() < this.blockedUntil; }

  private async request<T>(url: string, headers: Record<string, string> | undefined, tries: number,
                           parse: (r: Response) => Promise<T | null | typeof RETRY>): Promise<T | null> {
    if (this.blocked) return this.fail();
    for (let a = 0; a < tries; a++) {
      await this.slot();
      let r: Response;
      try { r = await this.fetchFn(url, { headers }); } catch (e) {
        console.warn(`upstream ${new URL(url).host}: ${(e as Error).message}`); // host only: paths hold track names
        await this.sleep(500 * 2 ** a);
        continue;
      }
      if (r.status === 429) {
        const wait = Number(r.headers.get("Retry-After")) || 2 ** a;
        console.warn(`upstream ${new URL(url).host}: 429, retry-after ${wait}s`);
        // A long Retry-After means a quota window, not a blip: give up rather than hang the request.
        if (wait > MAX_RETRY_AFTER_S) { this.blockedUntil = Date.now() + wait * 1000; return this.fail(); }
        await this.sleep(wait * 1000 + 250);
        continue;
      }
      if (r.status >= 500) { await this.sleep(500 * 2 ** a); continue; }
      if (r.status === 404) return null; // a real "not found": cacheable
      if (!r.ok) { console.warn(`upstream ${new URL(url).host}: HTTP ${r.status}`); return this.fail(); }
      const v = await parse(r);
      if (v === RETRY) { await this.sleep(1000 * 2 ** a); continue; }
      return v;
    }
    return this.fail();
  }

  json(url: string, headers?: Record<string, string>, tries = 4): Promise<any | null> {
    return this.request(url, headers, tries, async (r) => {
      let d: any;
      try { d = await r.json(); } catch { return RETRY; } // Deezer: occasional empty 200 bodies
      if (d && typeof d.error === "object") return d.error.code === 4 ? RETRY : null; // 4 = Deezer quota
      return d;
    });
  }

  text(url: string, headers?: Record<string, string>, tries = 3): Promise<string | null> {
    return this.request(url, headers, tries, async (r) => { try { return await r.text(); } catch { return RETRY; } });
  }
}

/** What Spotify's public embed page (open.spotify.com/embed/...) says about a track/artist/playlist/album. */
export interface EmbedEntity {
  type: string;
  name: string;
  artists: { name: string; id: string | null }[];
  release_date: string | null;
  tracks: { id: string; title: string; artist: string }[]; // playlists, albums, artist top tracks
}

export function parseEmbed(html: string): EmbedEntity | null {
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!m) return null;
  let e: any;
  try { e = JSON.parse(m[1])?.props?.pageProps?.state?.data?.entity; } catch { return null; }
  if (!e || typeof e !== "object") return null;
  const idOf = (uri: unknown) => (typeof uri === "string" ? uri.split(":").pop() ?? null : null);
  const rd = e.releaseDate;
  return {
    type: String(e.type ?? ""),
    name: String(e.name ?? e.title ?? ""),
    artists: (e.artists ?? []).map((a: any) => ({ name: String(a.name ?? ""), id: idOf(a.uri) })),
    release_date: typeof rd === "string" ? rd.slice(0, 10) : typeof rd?.isoString === "string" ? rd.isoString.slice(0, 10) : null,
    tracks: (e.trackList ?? [])
      .filter((t: any) => typeof t?.uri === "string" && t.uri.startsWith("spotify:track:"))
      .map((t: any) => ({ id: idOf(t.uri)!, title: String(t.title ?? ""), artist: String(t.subtitle ?? "") })),
  };
}

/** Keep only the fields we use, so the shared cache stays small. */
const TRIM: Record<string, (v: any) => any> = {
  dz_album: (a) => ({ label: a.label ?? null, release_date: a.release_date ?? null,
                      genres: { data: (a.genres?.data ?? []).map((g: any) => ({ name: g.name })) } }),
  dz_artist: (a) => ({ nb_fan: a.nb_fan ?? null, nb_album: a.nb_album ?? null }),
  dz_artist_search: (d) => ({ data: (d.data ?? []).map((h: any) => ({ id: h.id, name: h.name, nb_fan: h.nb_fan, nb_album: h.nb_album })) }),
  dz_artist_albums: (d) => ({ data: (d.data ?? []).map((x: any) => ({ id: x.id })) }),
};

const MOOD_GENRES: string[] = rules.mood_genres;
const NEW_RELEASE_YEAR: number = rules.thresholds.new_release_year;

/** The artist fan count only feeds heuristics for mood-genre or recent releases; skip the call otherwise. */
function needsFans(info: TrackInfo, forced: boolean): boolean {
  if (forced) return true;
  const year = Number((info.release_date ?? "").slice(0, 4));
  const moody = info.genres.some((g) => MOOD_GENRES.some((m) => ` ${norm(g)} `.includes(` ${m} `)));
  return moody || year >= NEW_RELEASE_YEAR;
}

/** A cache that only remembers within one request (used when results are cached a level up). */
export const noCache: Cache = { async getMany() { return new Map(); }, async put() {} };

export class Enricher {
  private memo = new Map<string, Promise<any>>();
  private spotifyToken: { token: string; exp: number } | null = null;
  /** Outbound calls made so far by this Enricher. */
  calls = 0;

  /** Spotify is in a quota lock-out; id-only items can't be resolved until this time (ms). */
  get spotifyBlockedUntil(): number { return this.spotify?.up.blocked ? this.spotify.up.blockedUntil : 0; }

  constructor(
    private cache: Cache,
    private deezer: Upstream,
    private spotify: { up: Upstream; id: string; secret: string } | null,
    private fetchFn: typeof fetch = globalFetch,
    private budget = Infinity,
    /** Spotify's public embed pages: names for bare ids without the (tiny) dev-mode API quota. */
    private embedUp: Upstream | null = null,
  ) {}

  private spend() {
    if (this.calls >= this.budget) throw new BudgetExceeded();
    this.calls++;
  }

  /** Cached GET; concurrent identical calls share one request. Misses are cached as {}. */
  private cached(ns: string, k: string, load: () => Promise<any>): Promise<any> {
    const mk = `${ns}\x1f${k}`;
    let p = this.memo.get(mk);
    if (!p) {
      p = (async () => {
        const hit = (await this.cache.getMany(ns, [k])).get(k);
        if (hit !== undefined) return hit && Object.keys(hit as object).length ? hit : null;
        const raw = await load();
        const v = raw && TRIM[ns] ? TRIM[ns](raw) : raw;
        await this.cache.put(ns, k, v ?? {});
        return v;
      })();
      this.memo.set(mk, p);
    }
    return p;
  }

  private dz = (ns: string, k: string, path: string) =>
    this.cached(ns, k, () => { this.spend(); return this.deezer.json(`${DEEZER}${path}`); });

  /** Parsed embed page for a Spotify id (cached per kind). */
  embed(kind: "track" | "artist" | "playlist" | "album", id: string): Promise<EmbedEntity | null> {
    if (!this.embedUp) return Promise.resolve(null);
    return this.cached(`sp_embed_${kind}`, id, async () => {
      this.spend();
      const html = await this.embedUp!.text(`https://open.spotify.com/embed/${kind}/${id}`);
      return html ? parseEmbed(html) : null;
    });
  }

  async search(artist: string, title: string) {
    const k = `${norm(artist)}\x1f${norm(title)}`;
    const q = new URLSearchParams({ q: `${artist} ${title}`, limit: "10" });
    const data = await this.dz("dz_search2", k, `/search?${q}`);
    const wantA = norm(artist), wantT = norm(title);
    let best: any = null, bestRank = 0;
    for (const h of data?.data ?? []) {
      if (norm(h?.artist?.name ?? "") !== wantA) continue;
      const gotT = norm(h.title ?? "");
      const rank = gotT === wantT ? 3 : norm(h.title_short ?? "") === wantT ? 2
        : gotT.startsWith(wantT) || wantT.startsWith(gotT) ? 1 : 0;
      if (rank > bestRank) { best = h; bestRank = rank; }
    }
    return best;
  }

  async artistExact(name: string) {
    const k = norm(name);
    const data = await this.dz("dz_artist_search", k, `/search/artist?${new URLSearchParams({ q: name, limit: "10" })}`);
    const hits = (data?.data ?? []).filter((h: any) => norm(h.name ?? "") === k);
    return hits.length ? hits.reduce((a: any, b: any) => ((b.nb_fan ?? 0) > (a.nb_fan ?? 0) ? b : a)) : null;
  }

  private async spotifyAuth(): Promise<Record<string, string>> {
    const s = this.spotify!;
    if (!this.spotifyToken || Date.now() > this.spotifyToken.exp - 60_000) {
      this.spend();
      const r = await this.fetchFn("https://accounts.spotify.com/api/token", {
        method: "POST",
        headers: { Authorization: `Basic ${btoa(`${s.id}:${s.secret}`)}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: "grant_type=client_credentials",
      });
      if (!r.ok) throw new Error(`spotify token ${r.status}`);
      const j = (await r.json()) as { access_token: string; expires_in: number };
      this.spotifyToken = { token: j.access_token, exp: Date.now() + j.expires_in * 1000 };
    }
    return { Authorization: `Bearer ${this.spotifyToken.token}` };
  }

  private sp = (ns: string, k: string, path: string) =>
    this.cached(ns, k, async () => {
      const auth = await this.spotifyAuth();
      this.spend();
      return this.spotify!.up.json(`${SPOTIFY}${path}`, auth);
    });

  async enrichOne(it: Item): Promise<TrackInfo> {
    const info = emptyInfo(it.key, it.title, it.artist);
    if (it.track_id) {
      const e = await this.embed("track", it.track_id);
      if (e?.artists.length) {
        info.sources.push("spotify-embed");
        info.title ??= e.name || null;
        info.artists = e.artists.map((a) => a.name);
        info.spotify_artist_ids = e.artists.map((a) => a.id).filter((x): x is string => !!x);
        info.release_date = e.release_date;
      } else if (this.spotify && !this.spotify.up.blocked) {
        const t = await this.sp("sp_track", it.track_id, `/tracks/${it.track_id}`);
        if (t) {
          info.sources.push("spotify");
          info.spotify_artist_ids = (t.artists ?? []).map((a: any) => a.id).filter(Boolean);
          if (t.artists?.length) info.artists = t.artists.map((a: any) => a.name);
          info.title ??= t.name ?? null; // pasted links carry only the id
          info.isrc = t.external_ids?.isrc ?? null;
          info.duration_s = Math.floor((t.duration_ms ?? 0) / 1000) || null;
          info.release_date = t.album?.release_date ?? null;
          // No album call: dev-mode apps get a few hundred calls a day, and Deezer supplies the label.
        }
      }
    }
    if (it.artist_id) {
      const e = await this.embed("artist", it.artist_id);
      if (e?.name) {
        info.sources.push("spotify-embed");
        info.artists = [e.name];
        info.spotify_artist_ids = [it.artist_id];
      } else if (this.spotify && !this.spotify.up.blocked) {
        const a = await this.sp("sp_artist", it.artist_id, `/artists/${it.artist_id}`);
        if (a) {
          info.sources.push("spotify");
          info.artists = [a.name];
          info.spotify_artist_ids = [it.artist_id];
          info.genres = a.genres ?? [];
        }
      }
    }
    // Artist-only checks (artist link or typed name): artist-level facts only.
    const artist = it.artist ?? info.artists[0] ?? null;
    const title = it.title ?? info.title;
    if (!it.track_id && !title) {
      if (artist) await this.fromDeezerArtist(info, artist);
      return info;
    }
    let dz: any = null;
    if (info.isrc) dz = await this.dz("dz_isrc", info.isrc, `/track/isrc:${encodeURIComponent(info.isrc)}`);
    if (!dz && artist && title) dz = await this.search(artist, title);
    if (dz) await this.fromDeezer(info, dz, !!it.fans);
    else if (artist) await this.fromDeezerArtist(info, artist);
    return info;
  }

  private async fromDeezer(info: TrackInfo, t: any, forceFans = false) {
    info.sources.push("deezer");
    info.isrc ??= t.isrc ?? null;
    info.duration_s ??= t.duration ?? null;
    info.release_date ??= t.release_date ?? null;
    if (!info.artists.length && t.artist) info.artists = [t.artist.name];
    info.title ??= t.title ?? null;
    if (t.album?.id) {
      const a = await this.dz("dz_album", String(t.album.id), `/album/${t.album.id}`);
      if (a) {
        info.label ??= a.label ?? null;
        info.release_date ??= a.release_date ?? null;
        info.genres = (a.genres?.data ?? []).map((g: any) => g.name);
      }
    }
    if (t.artist?.id && needsFans(info, forceFans)) {
      const ar = await this.dz("dz_artist", String(t.artist.id), `/artist/${t.artist.id}`);
      if (ar) { info.deezer_artist_fans = ar.nb_fan ?? null; info.deezer_artist_albums = ar.nb_album ?? null; }
    }
  }

  private async fromDeezerArtist(info: TrackInfo, artist: string) {
    const hit = await this.artistExact(artist);
    if (!hit) return;
    info.sources.push("deezer-artist");
    info.deezer_artist_fans = hit.nb_fan ?? null;
    info.deezer_artist_albums = hit.nb_album ?? null;
    const albums = await this.dz("dz_artist_albums", `${hit.id}:3`, `/artist/${hit.id}/albums?limit=3`);
    const labels: string[] = [];
    for (const alb of albums?.data ?? []) {
      const a = await this.dz("dz_album", String(alb.id), `/album/${alb.id}`);
      if (a?.label && !labels.includes(a.label)) labels.push(a.label);
    }
    info.artist_labels = labels;
  }

  /** Enrich items; ones that ran out of budget or hit a failing upstream come back in `deferred`
   *  (not cached) for a retry. */
  async enrichMany(items: Item[], concurrency = 6): Promise<{ tracks: Record<string, TrackInfo>; deferred: string[] }> {
    const tracks: Record<string, TrackInfo> = {};
    const deferred: string[] = [];
    let i = 0;
    const worker = async () => {
      while (i < items.length) {
        const it = items[i++];
        try { tracks[it.key] = await this.enrichOne(it); }
        catch (e) {
          if (e instanceof BudgetExceeded || e instanceof UpstreamFailed) deferred.push(it.key);
          else tracks[it.key] = { ...emptyInfo(it.key, it.title, it.artist), sources: [`error:${(e as Error).name}`] };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
    return { tracks, deferred };
  }
}
