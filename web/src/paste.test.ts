// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { fromBundle } from "./detect";
import { marginOfError, parsePaste, sample } from "./paste";
import { pasteStats } from "./paste-stats";
import { scoreAll } from "./score";
import { normalizeInfo, type TrackInfo } from "./types";

const A = "4uLU6hMCjMI75M1A2tKUQC", B = "7ouMYWpwJ422jRcDASZB7P", C = "0VjIjW4GlUZAMYd2vXMi3b";

describe("parsePaste", () => {
  test("desktop copy: one link per line, intl paths, query strings, URIs, duplicates", () => {
    const text = [
      `https://open.spotify.com/track/${A}`,
      `https://open.spotify.com/intl-de/track/${B}?si=abc123`,
      `spotify:track:${C}`,
      `https://open.spotify.com/track/${A}`,
      "https://open.spotify.com/episode/5Xt5DXGzch68nYYamXrNxZ",
    ].join("\n");
    const p = parsePaste(text);
    expect(p.tracks.map((t) => t.id)).toEqual([A, B, C]);
    expect(p.duplicates).toBe(1);
    expect(p.ignored).toBe(1);
    expect(p.containers).toEqual([]);
  });

  test("whole-playlist links are reported, not expanded", () => {
    const p = parsePaste("https://open.spotify.com/playlist/37i9dQZEVXcJZyENOWUFo7?si=x");
    expect(p.tracks).toEqual([]);
    expect(p.containers).toEqual([{ kind: "playlist", id: "37i9dQZEVXcJZyENOWUFo7" }]);
  });

  test("names from the clipboard's HTML flavour are used when present", () => {
    const html = `<a href="https://open.spotify.com/track/${A}">Calm Waters – Fjordlight Ensemble</a><a href="https://open.spotify.com/track/${B}">Solo Title</a>`;
    const p = parsePaste(`https://open.spotify.com/track/${A}\nhttps://open.spotify.com/track/${B}`, html);
    expect(p.tracks[0]).toEqual({ kind: "track", id: A, title: "Calm Waters", artist: "Fjordlight Ensemble" });
    expect(p.tracks[1]).toEqual({ kind: "track", id: B, title: "Solo Title", artist: null });
  });

  test("artist links and typed lines", () => {
    const p = parsePaste([
      `https://open.spotify.com/artist/${C}?si=1`,
      "Maya Åström",
      "The Velvet Sundown – Dust on the Wind",
      "Creep by Radiohead",
      "maya astrom",
      "",
    ].join("\n"));
    expect(p.tracks).toEqual([
      { kind: "artist", id: C, artist: null, title: null },
      { kind: "artist", id: null, artist: "Maya Åström", title: null },
      { kind: "track", id: null, artist: "The Velvet Sundown", title: "Dust on the Wind" },
      { kind: "track", id: null, artist: "Radiohead", title: "Creep" },
    ]);
    expect(p.duplicates).toBe(1); // "maya astrom" normalises to the same artist
  });
});

test("sample is deterministic and capped", () => {
  const xs = Array.from({ length: 5000 }, (_, i) => i);
  expect(sample(xs, 1000)).toEqual(sample(xs, 1000));
  expect(new Set(sample(xs, 1000)).size).toBe(1000);
  expect(sample([1, 2, 3], 1000)).toEqual([1, 2, 3]);
});

test("margin of error is 0 when everything was checked", () => {
  expect(marginOfError(10, 1000, 1000)).toBe(0);
  expect(marginOfError(10, 1000, 5000)).toBeCloseTo(1.7, 1);
});

test("pasteStats counts by songs and groups composers", () => {
  const FIX = join(import.meta.dirname, "../../data/fixtures");
  const dd = fromBundle(JSON.parse(readFileSync(join(FIX, "detect/detection.json"), "utf8")));
  const all = JSON.parse(readFileSync(join(FIX, "tracks.json"), "utf8"));
  const keys = ["spotify:t01", "spotify:t03", "spotify:t04", "spotify:t07", "spotify:t06"];
  const infos = new Map<string, TrackInfo>(keys.map((k) => [k, normalizeInfo(all[k])]));
  const s = pasteStats({ kind: "discover", total: 5, duplicates: 0, keys }, infos, scoreAll(infos, dd), dd);
  expect(s.pfc.counts).toEqual({ confirmed: 2, likely: 0, possible: 1 });
  expect(s.pfc.pct).toEqual({ low: 40, mid: 40, high: 60 });
  expect(s.ai.counts.confirmed).toBe(1);
  expect(s.pfc.composers[0]).toMatchObject({ producer: "Anna Example", aliases: ["Fjordlight Ensemble", "Ilse Morrow"], tracks: 2 });
  expect(s.pfc.top_tracks.map((r) => r.tier)).toEqual(["confirmed", "confirmed", "possible"]);
  expect(s.sampled).toBe(false);
});
