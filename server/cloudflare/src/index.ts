/**
 * Cloudflare Worker: POST /enrich — the public catalog-lookup API for the web app.
 * Same contract as `ghostwrapped serve` (py/ghostwrapped/server.py), plus `deferred`:
 * keys this request ran out of outbound-call budget for; the client sends them again.
 *
 * Caching is per finished track (D1 table `track_cache`), read and written in one query each,
 * because the free plan allows ~50 outbound calls and ~50 D1 queries per request.
 */
import { Enricher, itemCacheKey, type Item, MAX_ITEMS, noCache, Upstream, validate, type TrackInfo } from "../../core/enrich";

export interface Env {
  DB: D1Database;
  ALLOWED_ORIGINS: string; // comma-separated, or "*"
  CALL_BUDGET: string; // outbound calls per request
  CACHE_TTL_DAYS: string;
  SPOTIFY_CLIENT_ID?: string;
  SPOTIFY_CLIENT_SECRET?: string;
}

// Isolate-wide: shared by concurrent requests on the same isolate.
const deezer = new Upstream(45, 5000);
let spotifyUp: Upstream | null = null;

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

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const h = cors(env, req.headers.get("Origin"));
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
    if (url.pathname.replace(/\/$/, "") !== "/enrich") return json({ error: "not found" }, 404, h);
    if (req.method !== "POST") return json({ error: "POST only" }, 405, h);

    let items;
    try {
      const text = await req.text();
      if (text.length > 100_000) throw new Error("body too large");
      items = validate(JSON.parse(text));
    } catch (e) {
      return json({ error: (e as Error).message, max_items: MAX_ITEMS }, 400, h);
    }

    // 1) cached finished results, one query
    const ck = new Map(items.map((it) => [it.key, itemCacheKey(it)]));
    const since = Date.now() - Number(env.CACHE_TTL_DAYS) * 86400_000;
    const uniq = [...new Set(ck.values())];
    const rows = await env.DB.prepare(
      `SELECT k, v FROM track_cache WHERE t >= ? AND k IN (${uniq.map(() => "?").join(",")})`,
    ).bind(since, ...uniq).all<{ k: string; v: string }>();
    const cached = new Map(rows.results.map((r) => [r.k, JSON.parse(r.v) as TrackInfo]));

    const tracks: Record<string, TrackInfo> = {};
    const misses: Item[] = [];
    for (const it of items) {
      const hit = cached.get(ck.get(it.key)!);
      if (hit) tracks[it.key] = { ...hit, key: it.key };
      else misses.push(it);
    }

    // 2) look up the rest within this request's call budget
    let deferred: string[] = [];
    let spotifyUnavailableUntil = spotifyUp?.blocked ? spotifyUp.blockedUntil : 0;
    if (misses.length) {
      const sp = env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET
        ? { up: (spotifyUp ??= new Upstream(8, 1000)), id: env.SPOTIFY_CLIENT_ID, secret: env.SPOTIFY_CLIENT_SECRET }
        : null;
      const enr = new Enricher(noCache, deezer, sp, undefined, Number(env.CALL_BUDGET));
      const res = await enr.enrichMany(misses, 4);
      deferred = res.deferred;
      spotifyUnavailableUntil = enr.spotifyBlockedUntil;
      const now = Date.now();
      const writes = Object.entries(res.tracks)
        // cache only real finds: "not found" may be a transient upstream failure
        .filter(([, v]) => v.sources.length && !v.sources.some((s) => s.startsWith("error:")))
        .map(([k, v]) => {
          const it = misses.find((m) => m.key === k)!;
          return env.DB.prepare("INSERT OR REPLACE INTO track_cache (k, v, t) VALUES (?, ?, ?)")
            .bind(ck.get(it.key)!, JSON.stringify({ ...v, key: "" }), now);
        });
      // 3) one batched write, after the response is sent
      if (writes.length) ctx.waitUntil(env.DB.batch(writes));
      Object.assign(tracks, res.tracks);
    }
    return json({ tracks, deferred, ...(spotifyUnavailableUntil ? { spotify_unavailable_until: spotifyUnavailableUntil } : {}) }, 200, h);
  },
};
