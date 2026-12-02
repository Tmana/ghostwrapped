import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { fromBundle } from "./detect";
import { filterYear, loadExport, makeLocal, type JsonFile } from "./ingest";
import { scoreAll } from "./score";
import { compute } from "./stats";
import { normalizeInfo, type TrackInfo } from "./types";

const FIX = join(__dirname, "../../data/fixtures");
const read = (p: string) => JSON.parse(readFileSync(join(FIX, p), "utf8"));
const dd = fromBundle(read("detect/detection.json"));
const infos = new Map<string, TrackInfo>(
  Object.entries(read("tracks.json")).map(([k, v]) => [k, normalizeInfo(v as TrackInfo)]),
);
const local = makeLocal("Europe/Stockholm");

const files = (dir: string): JsonFile[] =>
  readdirSync(join(FIX, dir)).map((name) => ({ name, text: async () => readFileSync(join(FIX, dir, name), "utf8") }));

describe("matches the Python implementation", () => {
  test("scores", () => {
    const got = Object.fromEntries([...scoreAll(infos, dd)].sort(([a], [b]) => (a < b ? -1 : 1)));
    expect(got).toEqual(read("expected_scores.json"));
  });

  for (const fmt of ["extended", "basic"]) {
    test(`stats (${fmt})`, async () => {
      const exp = await loadExport(files(fmt));
      expect(exp.format).toBe(fmt);
      const plays = filterYear(exp.plays, 2025, local);
      const got = compute(plays, scoreAll(infos, dd), infos, dd, local, 2025, exp.format);
      expect(JSON.parse(JSON.stringify(got))).toEqual(read(`expected_stats_${fmt}.json`));
    });
  }
});
