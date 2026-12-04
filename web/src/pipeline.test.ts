import { expect, test } from "vitest";
import { enrichRemote, MAX_FAILURES, MAX_TRIES, setRetryDelay } from "./pipeline";

setRetryDelay(() => 0);

const items = Array.from({ length: 120 }, (_, i) => ({ key: `k${i}`, artist: "A", title: `T${i}`, track_id: null }));

test("deferred keys are re-sent until done", async () => {
  const seen = new Map<string, number>();
  const f = (async (_u: string, init: RequestInit) => {
    const batch = JSON.parse(init.body as string).items as { key: string }[];
    const tracks: Record<string, object> = {};
    const deferred: string[] = [];
    for (const it of batch) {
      const n = (seen.get(it.key) ?? 0) + 1;
      seen.set(it.key, n);
      // every odd key needs two attempts
      if (+it.key.slice(1) % 2 && n < 2) deferred.push(it.key);
      else tracks[it.key] = { key: it.key, label: "L", sources: ["deezer"] };
    }
    return Response.json({ tracks, deferred });
  }) as unknown as typeof fetch;
  const { infos, error } = await enrichRemote("x", items, () => {}, f);
  expect(error).toBeNull();
  expect(infos.size).toBe(120);
  expect(Math.max(...seen.values())).toBe(2);
});

test("a key that is always deferred gives up after MAX_TRIES", async () => {
  let calls = 0;
  const f = (async (_u: string, init: RequestInit) => {
    calls++;
    const batch = JSON.parse(init.body as string).items as { key: string }[];
    return Response.json({ tracks: {}, deferred: batch.map((b) => b.key) });
  }) as unknown as typeof fetch;
  const { infos } = await enrichRemote("x", items.slice(0, 3), () => {}, f);
  expect(infos.size).toBe(0);
  expect(calls).toBe(MAX_TRIES);
});

test("server errors are retried with backoff, then reported", async () => {
  let calls = 0;
  const flaky = (async (_u: string, init: RequestInit) => {
    calls++;
    if (calls === 1) return new Response("", { status: 503 });
    const batch = JSON.parse(init.body as string).items as { key: string }[];
    return Response.json({ tracks: Object.fromEntries(batch.map((b) => [b.key, { key: b.key, sources: ["deezer"] }])), deferred: [] });
  }) as unknown as typeof fetch;
  const ok = await enrichRemote("x", items.slice(0, 3), () => {}, flaky);
  expect(ok.error).toBeNull();
  expect(ok.infos.size).toBe(3);

  calls = 0;
  const down = (async () => { calls++; return new Response("", { status: 503 }); }) as unknown as typeof fetch;
  const bad = await enrichRemote("x", items.slice(0, 3), () => {}, down);
  expect(bad.error).toContain("503");
  expect(calls).toBe(MAX_FAILURES);
});
