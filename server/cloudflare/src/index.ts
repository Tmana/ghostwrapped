/**
 * Cloudflare Worker: the public catalog-lookup API for the web app.
 *
 *   POST /enrich  {items}  -> {tracks, deferred, spotify_unavailable_until?}
 *       Same contract as `ghostwrapped serve` (py/ghostwrapped/server.py), plus `deferred`:
 *       keys this request ran out of outbound-call budget for; the client sends them again.
 *   POST /expand  {links: [{kind: "playlist"|"album"|"artist", id}]}  -> {lists: [{kind, id, name, tracks, truncated}]}
 *       Public playlist/album track lists (first 100 tracks) or an artist's top tracks, via Spotify's embed pages.
 *
 * Caching (D1 table `cache`, one key space, WITHOUT ROWID so an upsert writes one row):
 *   - finished per-track results, read in one query and written in one batch per request;
 *   - shared artist/album/embed lookups (`ns|key` rows), read in micro-batches and written in
 *     multi-row inserts, so songs by the same artist or from the same album cost nothing.
 * The free plan allows ~50 outbound calls and ~50 D1 queries per request, hence the batching, and
 * 100k rows written / 5M rows read a day: when D1 refuses (limit reached, outage) the Worker carries
 * on uncached for D1_PAUSE_MS instead of failing requests.
 */
import {
  type Cache, Enricher, itemCacheKey, type Item, MAX_ITEMS, noCache, Upstream, UpstreamFailed, validate, type TrackInfo,
} from "../../core/enrich";

export interface Env {
  DB: D1Database;
  ALLOWED_ORIGINS: string; // comma-separated, or "*"
  CALL_BUDGET: string; // outbound calls per request
  CACHE_TTL_DAYS: string;
  SPOTIFY_CLIENT_ID?: string;
  SPOTIFY_CLIENT_SECRET?: string;
}

// Isolate-wide: shared by concurrent requests on the same isolate.
const deezer = new Upstream(45, 5000, undefined, undefined, true);
const embedUp = new Upstream(10, 1000, undefined, undefined, true);

// D1 circuit breaker (isolate-wide): after a refused query, skip D1 for a while.
const D1_PAUSE_MS = 10 * 60_000;
let d1PausedUntil = 0;
const d1Up = () => Date.now() >= d1PausedUntil;
function d1Failed(e: unknown) {
  d1PausedUntil = Date.now() + D1_PAUSE_MS;
  console.warn(`D1 unavailable, running uncached for ${D1_PAUSE_MS / 60_000} min: ${(e as Error)?.message}`);
}
const UPSERT = "ON CONFLICT(k) DO UPDATE SET v = excluded.v, t = excluded.t";
let spotifyUp: Upstream | null = null;

/** Artist/album-level lookups worth sharing across requests (values are trimmed by the core). Track
 *  embeds aren't kept: the finished per-track row already holds what they give. */
const PERSIST = new Set(["dz_album", "dz_artist", "dz_artist_search", "dz_artist_albums", "sp_embed_artist"]);
const MAX_PARAMS = 100; // D1 bound-parameter limit per query

/** D1-backed shared cache: concurrent reads coalesce into one query; writes flush in multi-row inserts. */
class D1BatchCache implements Cache {
  private pending = new Map<string, ((v: unknown) => void)[]>();
  private timer: Promise<void> | null = null;
  private writes = new Map<string, string>();

  constructor(private db: D1Database, private since: number) {}

  async getMany(ns: string, keys: string[]): Promise<Map<string, unknown>> {
    if (!PERSIST.has(ns) || !d1Up()) return new Map();
    const vals = await Promise.all(keys.map((k) => new Promise<unknown>((res) => {
      const ck = `${ns}|${k}`;
      const list = this.pending.get(ck) ?? [];
      list.push(res);
      this.pending.set(ck, list);
      this.timer ??= new Promise<void>((r) => setTimeout(r, 5)).then(() => this.flushReads());
    })));
    const out = new Map<string, unknown>();
    keys.forEach((k, i) => { if (vals[i] !== undefined) out.set(k, vals[i]); });
    return out;
  }

  private async flushReads() {
    const batch = this.pending;
    this.pending = new Map();
    this.timer = null;
    const keys = [...batch.keys()];
    const found = new Map<string, unknown>();
    for (let i = 0; i < keys.length && d1Up(); i += MAX_PARAMS - 1) {
      const chunk = keys.slice(i, i + MAX_PARAMS - 1);
      try {
        const rows = await this.db.prepare(
          `SELECT k, v FROM cache WHERE k IN (${chunk.map(() => "?").join(",")}) AND t >= ?`,
        ).bind(...chunk, this.since).all<{ k: string; v: string }>();
        for (const r of rows.results) found.set(r.k, JSON.parse(r.v));
      } catch (e) {
        d1Failed(e); // a cache miss is fine
      }
    }
    for (const [k, resolvers] of batch) for (const res of resolvers) res(found.get(k));
  }

  async put(ns: string, k: string, v: unknown) {
    if (PERSIST.has(ns)) this.writes.set(`${ns}|${k}`, JSON.stringify(v));
  }

  /** Statements for everything written during the request (3 params per row). */
  statements(now: number): D1PreparedStatement[] {
    const rows = [...this.writes];
    const out: D1PreparedStatement[] = [];
    const per = Math.floor(MAX_PARAMS / 3);
    for (let i = 0; i < rows.length; i += per) {
      const chunk = rows.slice(i, i + per);
      out.push(this.db.prepare(
        `INSERT INTO cache (k, v, t) VALUES ${chunk.map(() => "(?, ?, ?)").join(",")} ${UPSERT}`,
      ).bind(...chunk.flatMap(([k, v]) => [k, v, now])));
    }
    return out;
  }
}

function cors(env: Env, origin: string | null): Record<string, string> {
  const list = env.ALLOWED_ORIGINS.split(",").map((s) => s.trim());
  const allow = list.includes("*") ? "*" : origin && list.includes(origin) ? origin : list[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

const json = (body: unknown, status: number, headers: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json" } });

function spotifyFor(env: Env) {
  return env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET
    ? { up: (spotifyUp ??= new Upstream(8, 1000)), id: env.SPOTIFY_CLIENT_ID, secret: env.SPOTIFY_CLIENT_SECRET }
    : null;
}

async function readJson(req: Request): Promise<any> {
  const text = await req.text();
  if (text.length > 100_000) throw new Error("body too large");
  return JSON.parse(text);
}

async function handleEnrich(req: Request, env: Env, ctx: ExecutionContext, h: Record<string, string>) {
  let items: Item[];
  try {
    items = validate(await readJson(req));
  } catch (e) {
    return json({ error: (e as Error).message, max_items: MAX_ITEMS }, 400, h);
  }

  // 1) cached finished results, one query
  const ck = new Map(items.map((it) => [it.key, itemCacheKey(it)]));
  const since = Date.now() - Number(env.CACHE_TTL_DAYS) * 86400_000;
  const uniq = [...new Set(ck.values())];
  const cached = new Map<string, TrackInfo>();
  if (d1Up()) {
    try {
      const rows = await env.DB.prepare(
        `SELECT k, v FROM cache WHERE k IN (${uniq.map(() => "?").join(",")}) AND t >= ?`,
      ).bind(...uniq, since).all<{ k: string; v: string }>();
      for (const r of rows.results) cached.set(r.k, JSON.parse(r.v) as TrackInfo);
    } catch (e) {
      d1Failed(e);
    }
  }

  const tracks: Record<string, TrackInfo> = {};
  const misses: Item[] = [];
  for (const it of items) {
    const hit = cached.get(ck.get(it.key)!);
    // a cached result without the fan count can't serve a request that needs it
    if (hit && !(it.fans && hit.deezer_artist_fans == null && hit.sources.includes("deezer"))) tracks[it.key] = { ...hit, key: it.key };
    else misses.push(it);
  }

  // 2) look up the rest within this request's call budget
  let deferred: string[] = [];
  let spotifyUnavailableUntil = spotifyUp?.blocked ? spotifyUp.blockedUntil : 0;
  if (misses.length) {
    const shared = new D1BatchCache(env.DB, since);
    const enr = new Enricher(shared, deezer, spotifyFor(env), undefined, Number(env.CALL_BUDGET), embedUp);
    const res = await enr.enrichMany(misses, 4);
    deferred = res.deferred;
    spotifyUnavailableUntil = enr.spotifyBlockedUntil;
    const now = Date.now();
    const writes = Object.entries(res.tracks)
      // cache only real finds: "not found" may be a transient upstream failure
      .filter(([, v]) => v.sources.length && !v.sources.some((s) => s.startsWith("error:")))
      .map(([k, v]) => {
        const it = misses.find((m) => m.key === k)!;
        return env.DB.prepare(`INSERT INTO cache (k, v, t) VALUES (?, ?, ?) ${UPSERT}`)
          .bind(ck.get(it.key)!, JSON.stringify({ ...v, key: "" }), now);
      });
    // 3) one batched write, after the response is sent
    const all = [...writes, ...shared.statements(now)];
    if (all.length && d1Up()) ctx.waitUntil(env.DB.batch(all).then(() => undefined, d1Failed));
    Object.assign(tracks, res.tracks);
  }
  return json({ tracks, deferred, ...(spotifyUnavailableUntil ? { spotify_unavailable_until: spotifyUnavailableUntil } : {}) }, 200, h);
}

const ID_RE = /^[A-Za-z0-9]{22}$/;

async function handleExpand(req: Request, env: Env, h: Record<string, string>) {
  let links: { kind: "playlist" | "album" | "artist"; id: string }[];
  try {
    const body = await readJson(req);
    links = body?.links;
    if (!Array.isArray(links) || !links.length || links.length > 2) throw new Error("links must be a list of 1..2"); // free-plan CPU limit
    for (const l of links) {
      if (!l || !["playlist", "album", "artist"].includes(l.kind) || !ID_RE.test(l.id)) throw new Error("bad link");
    }
  } catch (e) {
    return json({ error: (e as Error).message }, 400, h);
  }
  const enr = new Enricher(noCache, deezer, null, undefined, 10, embedUp);
  const lists = await Promise.all(links.map(async (l) => {
    let e = null, failed = false;
    try { e = await enr.embed(l.kind, l.id); } catch (err) { if (!(err instanceof UpstreamFailed)) throw err; failed = true; }
    return e
      ? { kind: l.kind, id: l.id, name: e.name, tracks: e.tracks, truncated: e.tracks.length >= 100 }
      : { kind: l.kind, id: l.id, name: null, tracks: [], truncated: false,
          error: failed ? "Spotify didn't answer; try again in a minute" : "not found or private" };
  }));
  return json({ lists }, 200, h);
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const h = cors(env, req.headers.get("Origin"));
    const path = new URL(req.url).pathname.replace(/\/$/, "");
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
    if (req.method !== "POST") return json({ error: "POST only" }, 405, h);
    try {
      if (path === "/enrich") return await handleEnrich(req, env, ctx, h);
      if (path === "/expand") return await handleExpand(req, env, h);
    } catch (e) {
      // keep CORS headers on failures, so the browser sees a retryable 503 rather than a CORS error
      console.error(`${path}: ${(e as Error).stack ?? e}`);
      return json({ error: "temporarily unavailable" }, 503, { ...h, "Retry-After": "5" });
    }
    return json({ error: "not found" }, 404, h);
  },
};
