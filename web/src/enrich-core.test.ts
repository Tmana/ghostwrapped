import { describe, expect, test } from "vitest";
import { type Cache, Enricher, noCache, parseEmbed, Upstream, validate } from "../../server/core/enrich";

const memCache = (): Cache & { m: Map<string, unknown> } => {
  const m = new Map<string, unknown>();
  return {
    m,
    async getMany(ns, keys) { return new Map(keys.filter((k) => m.has(`${ns}|${k}`)).map((k) => [k, m.get(`${ns}|${k}`)])); },
    async put(ns, k, v) { m.set(`${ns}|${k}`, v); },
  };
};

function mockFetch(routes: Record<string, unknown | (() => unknown)>) {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url);
    const hit = Object.entries(routes).find(([pat]) => url.includes(pat));
    if (!hit) return new Response("{}", { status: 404 });
    const body = typeof hit[1] === "function" ? (hit[1] as () => unknown)() : hit[1];
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

const noSleep = async () => {};
const up = (f: typeof fetch) => new Upstream(1000, 1000, f, noSleep);

const DZ = {
  "/search?q=Maya+%C3%85str%C3%B6m+Delight": {
    data: [
      { id: 9, title: "Delight (Remix)", artist: { id: 2, name: "Someone Else" }, album: { id: 99 } },
      { id: 1, title: "Delight", isrc: "SE5Q51900001", duration: 120, artist: { id: 2, name: "Maya Åström" }, album: { id: 3 } },
    ],
  },
  "/album/3": { label: "Overtone Studios", release_date: "2019-01-01", genres: { data: [{ name: "Classical" }] } },
  "/artist/2": { nb_fan: 21, nb_album: 6 },
};

describe("enrich core", () => {
  test("name search -> album label, genres, artist fans", async () => {
    const { f } = mockFetch(DZ);
    const e = new Enricher(memCache(), up(f), null, f);
    const info = await e.enrichOne({ key: "k", artist: "Maya Åström", title: "Delight", track_id: null });
    expect(info).toMatchObject({
      isrc: "SE5Q51900001", label: "Overtone Studios", genres: ["Classical"], deezer_artist_fans: 21,
      deezer_artist_albums: 6, release_date: "2019-01-01", sources: ["deezer"],
    });
  });

  test("track not found -> artist-level fallback labels", async () => {
    const { f } = mockFetch({
      "/search?q=": { data: [] },
      "/search/artist?q=": { data: [{ id: 5, name: "Mingmei Hsueh", nb_fan: 15, nb_album: 40 }, { id: 6, name: "Other" }] },
      "/artist/5/albums": { data: [{ id: 51 }, { id: 52 }] },
      "/album/51": { label: "Overtone Studios" },
      "/album/52": { label: "All Girl Records" },
    });
    const info = await new Enricher(memCache(), up(f), null, f)
      .enrichOne({ key: "k", artist: "Mingmei Hsueh", title: "A Whole New World", track_id: null });
    expect(info.artist_labels).toEqual(["Overtone Studios", "All Girl Records"]);
    expect(info.sources).toEqual(["deezer-artist"]);
    expect(info.deezer_artist_fans).toBe(15);
  });

  test("spotify id -> artist ids and isrc (one Spotify call), then Deezer by ISRC", async () => {
    const { f, calls } = mockFetch({
      "accounts.spotify.com": { access_token: "tok", expires_in: 3600 },
      "/v1/tracks/": { artists: [{ id: "A1", name: "Synth" }], external_ids: { isrc: "QZ0000000001" }, duration_ms: 99000, album: { id: "AL", release_date: "2025-01-01" } },
      "/v1/albums/AL": { copyrights: [{ text: "℗ 2025 Ameritz Music" }] },
      "/track/isrc:QZ0000000001": { id: 7, isrc: "QZ0000000001", artist: { id: 8, name: "Synth" }, album: { id: 9 } },
      "/album/9": { label: "Synth" },
      "/artist/8": { nb_fan: 3, nb_album: 200 },
    });
    const e = new Enricher(memCache(), up(f), { up: up(f), id: "i", secret: "s" }, f);
    const info = await e.enrichOne({ key: "spotify:x", artist: "Synth", title: "T", track_id: "4uLU6hMCjMI75M1A2tKUQC" });
    expect(info.spotify_artist_ids).toEqual(["A1"]);
    expect(info.title).toBe("T");
    expect(calls.filter((u) => u.includes("api.spotify.com")).length).toBe(1); // no album call: quota is tiny
    expect(info.sources).toEqual(["spotify", "deezer"]);
    expect(calls.some((u) => u.includes("/search"))).toBe(false); // ISRC path, no fuzzy search
  });

  test("shared cache: second request makes no upstream calls", async () => {
    const cache = memCache();
    const a = mockFetch(DZ);
    await new Enricher(cache, up(a.f), null, a.f).enrichOne({ key: "k", artist: "Maya Åström", title: "Delight", track_id: null });
    const b = mockFetch(DZ);
    const info = await new Enricher(cache, up(b.f), null, b.f).enrichOne({ key: "k", artist: "Maya Åström", title: "Delight", track_id: null });
    expect(b.calls).toEqual([]);
    expect(info.label).toBe("Overtone Studios");
  });

  test("Deezer quota error is retried", async () => {
    let n = 0;
    const { f } = mockFetch({ ...DZ, "/artist/2": () => (n++ === 0 ? { error: { code: 4, message: "Quota limit exceeded" } } : { nb_fan: 21, nb_album: 6 }) });
    const info = await new Enricher(memCache(), up(f), null, f).enrichOne({ key: "k", artist: "Maya Åström", title: "Delight", track_id: null });
    expect(info.deezer_artist_fans).toBe(21);
  });

  test("call budget: unfinished items are deferred, not cached or errored", async () => {
    const { f } = mockFetch(DZ);
    const e = new Enricher(noCache, up(f), null, f, 2); // search + album, then out of budget
    const res = await e.enrichMany([{ key: "k", artist: "Maya Åström", title: "Delight", track_id: null }], 1);
    expect(res.deferred).toEqual(["k"]);
    expect(res.tracks).toEqual({});
  });

  test("a failing upstream defers the item and caches nothing; a real 404 is cached as a miss", async () => {
    const failing = (async (url: string) =>
      url.includes("/album/") ? new Response("busy", { status: 502 }) : mockFetch(DZ).f(url)) as unknown as typeof fetch;
    const cache = memCache();
    const hard = new Upstream(1000, 1000, failing, noSleep, true);
    const res = await new Enricher(cache, hard, null, failing).enrichMany([{ key: "k", artist: "Maya Åström", title: "Delight", track_id: null }], 1);
    expect(res.deferred).toEqual(["k"]);
    expect(res.tracks).toEqual({});
    expect([...cache.m.keys()].some((k) => k.startsWith("dz_album|"))).toBe(false);

    const { f } = mockFetch(Object.fromEntries(Object.entries(DZ).filter(([k]) => k !== "/album/3"))); // unrouted -> 404
    const cache2 = memCache();
    await new Enricher(cache2, new Upstream(1000, 1000, f, noSleep, true), null, f)
      .enrichOne({ key: "k", artist: "Maya Åström", title: "Delight", track_id: null });
    expect(cache2.m.get("dz_album|3")).toEqual({});
  });

  test("long Retry-After locks Spotify out instead of hanging", async () => {
    let spotifyCalls = 0;
    const f = (async (url: string) => {
      if (url.includes("accounts.spotify.com")) return Response.json({ access_token: "t", expires_in: 3600 });
      if (url.includes("api.spotify.com")) {
        spotifyCalls++;
        return new Response("{}", { status: 429, headers: { "Retry-After": "84768" } });
      }
      return Response.json({ data: [] });
    }) as unknown as typeof fetch;
    const sp = { up: up(f), id: "i", secret: "s" };
    const e = new Enricher(memCache(), up(f), sp, f);
    const res = await e.enrichMany([
      { key: "a", artist: null, title: null, track_id: "4uLU6hMCjMI75M1A2tKUQC" },
      { key: "b", artist: null, title: null, track_id: "7ouMYWpwJ422jRcDASZB7P" },
    ], 1);
    expect(spotifyCalls).toBe(1); // second item skipped Spotify entirely
    expect(e.spotifyBlockedUntil).toBeGreaterThan(Date.now() + 80_000_000);
    expect(Object.keys(res.tracks)).toEqual(["a", "b"]);
  });

  test("parseEmbed reads track, playlist and junk pages", () => {
    const page = (entity: object) =>
      `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { state: { data: { entity } } } } })}</script></html>`;
    expect(parseEmbed(page({
      type: "track", name: "Rest Here", releaseDate: { isoString: "2023-05-01T00:00:00Z" },
      artists: [{ name: "Charles Bolt", uri: "spotify:artist:AAAAAAAAAAAAAAAAAAAAAA" }],
    }))).toEqual({ type: "track", name: "Rest Here", release_date: "2023-05-01",
      artists: [{ name: "Charles Bolt", id: "AAAAAAAAAAAAAAAAAAAAAA" }], tracks: [] });
    const pl = parseEmbed(page({ type: "playlist", name: "Deep Focus", trackList: [
      { uri: "spotify:track:BBBBBBBBBBBBBBBBBBBBBB", title: "Calm", subtitle: "Fjordlight Ensemble" },
      { uri: "spotify:episode:CCCCCCCCCCCCCCCCCCCCCC", title: "Podcast", subtitle: "x" },
    ] }));
    expect(pl?.tracks).toEqual([{ id: "BBBBBBBBBBBBBBBBBBBBBB", title: "Calm", artist: "Fjordlight Ensemble" }]);
    expect(parseEmbed("<html>no data</html>")).toBeNull();
  });

  test("bare track id: embed page first, no Spotify API call, artist fans skipped when not needed", async () => {
    const page = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { state: { data: { entity: {
      type: "track", name: "Creep", releaseDate: { isoString: "1993-02-22T00:00:00Z" },
      artists: [{ name: "Radiohead", uri: "spotify:artist:4Z8W4fKeB5YxbusRsdQVPb" }] } } } } } })}</script>`;
    const { f, calls } = mockFetch({
      "open.spotify.com/embed/track/": () => page,
      "/search?q=Radiohead+Creep": { data: [{ id: 1, title: "Creep", isrc: "GBAYE9200070", artist: { id: 399, name: "Radiohead" }, album: { id: 5 } }] },
      "/album/5": { label: "XL Recordings", genres: { data: [{ name: "Alternative" }] }, upc: "123", tracks: { data: [] } },
      "/artist/399": { nb_fan: 4000000, nb_album: 45 },
    });
    const cache = memCache();
    const sp = { up: up(f), id: "i", secret: "s" };
    const e = new Enricher(cache, up(f), sp, f, Infinity, up(f));
    const info = await e.enrichOne({ key: "k", artist: null, title: null, track_id: "4uLU6hMCjMI75M1A2tKUQC" });
    expect(info).toMatchObject({ title: "Creep", artists: ["Radiohead"], spotify_artist_ids: ["4Z8W4fKeB5YxbusRsdQVPb"],
      label: "XL Recordings", sources: ["spotify-embed", "deezer"], deezer_artist_fans: null });
    expect(calls.some((u) => u.includes("api.spotify.com") || u.includes("accounts.spotify.com"))).toBe(false);
    expect(calls.some((u) => u.includes("/artist/399"))).toBe(false); // old, non-mood release: fans not needed
    expect(cache.m.get("dz_album|5")).toEqual({ label: "XL Recordings", release_date: null, genres: { data: [{ name: "Alternative" }] } });

    const forced = await new Enricher(memCache(), up(f), null, f, Infinity, up(f))
      .enrichOne({ key: "k2", artist: null, title: null, track_id: "4uLU6hMCjMI75M1A2tKUQC", fans: true });
    expect(forced.deezer_artist_fans).toBe(4000000);
  });

  test("validate refuses listening-history fields", () => {
    expect(() => validate({ items: [{ key: "k", artist: "a", title: "b", ts: "2025-01-01" }] })).toThrow();
    expect(() => validate({ items: [{ key: "k", track_id: "nope" }] })).toThrow();
    expect(validate({ items: [{ key: "k", artist: "a", title: "b" }] })[0]).toEqual({ key: "k", artist: "a", title: "b", track_id: null, artist_id: null });
  });
});
