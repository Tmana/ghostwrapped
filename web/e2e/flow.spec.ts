import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import JSZip from "jszip";

const FIX = join(import.meta.dirname, "../../data/fixtures/extended");

async function fixtureZip(): Promise<Buffer> {
  const zip = new JSZip();
  for (const f of readdirSync(FIX)) zip.file(`Spotify Extended Streaming History/${f}`, readFileSync(join(FIX, f)));
  return zip.generateAsync({ type: "nodebuffer" });
}

test("drop export -> story cards, and history never leaves the browser", async ({ page }) => {
  const bodies: string[] = [];
  // Mock the enrichment service: t03 is on a real curated PFC label, t11 on a curated AI label.
  await page.route("**/enrich", async (route) => {
    const body = route.request().postData() ?? "";
    bodies.push(body);
    const items = JSON.parse(body).items as { key: string; artist: string; title: string }[];
    const tracks: Record<string, object> = {};
    for (const it of items) {
      const label = it.key === "spotify:t03" ? "Overtone Studios" : it.key === "spotify:t11" ? "Ameritz Music" : "Some Label";
      tracks[it.key] = { key: it.key, title: it.title, artists: [it.artist], label, sources: ["deezer"] };
    }
    await route.fulfill({ json: { tracks } });
  });
  // Every other outbound request is recorded too.
  const outbound: string[] = [];
  page.on("request", (r) => { if (!r.url().startsWith("http://127.0.0.1:5199")) outbound.push(r.url()); });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Who's really on your playlists?" })).toBeVisible();
  await page.locator("#file").setInputFiles({ name: "my_spotify_data.zip", mimeType: "application/zip", buffer: await fixtureZip() });

  await expect(page.locator("#story")).toBeVisible();
  await expect(page.locator("#cards")).toContainText("Your most-played stock & ghost tracks");
  await expect(page.locator("#cards")).toContainText("Fjordlight Ensemble");
  await expect(page.locator("#cards")).toContainText("Released by Overtone Studios");
  await expect(page.locator("#cards")).toContainText("Released by Ameritz Music");
  await expect(page.locator("#year")).toHaveValue("2025");

  // Privacy: only catalog identifiers were sent.
  expect(bodies.length).toBeGreaterThan(0);
  for (const b of bodies) {
    expect(b).not.toMatch(/"ts"|ms_played|"ms"|reason_start|conn_country|ip_addr|"20\d\d-\d\d-\d\d/);
    for (const it of JSON.parse(b).items) expect(Object.keys(it).sort()).toEqual(["artist", "key", "title", "track_id"]);
  }
  expect(outbound.filter((u) => !u.endsWith("/enrich"))).toEqual([]);

  // Share image downloads as a PNG.
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#save")]);
  expect(dl.suggestedFilename()).toBe("ghostwrapped-2025.png");

  // Switching year re-renders without new lookups.
  const n = bodies.length;
  await page.selectOption("#year", "2024");
  await expect(page.locator("#year")).toHaveValue("2024");
  await expect(page.locator("#cards")).toContainText("2024");
  expect(bodies.length).toBe(n);
  await page.screenshot({ path: "e2e/out/story-2024.png" });
});

test("non-Spotify upload shows a clear error", async ({ page }) => {
  await page.goto("/");
  await page.locator("#file").setInputFiles({ name: "notes.json", mimeType: "application/json", buffer: Buffer.from("[]") });
  await expect(page.locator("#err")).toContainText("No Spotify streaming history found");
});

const NAMED: Record<string, [string, string, string | null]> = {
  "4uLU6hMCjMI75M1A2tKUQC": ["Maya Åström", "Om än bara för en stund", "Maya Åström"],
  "7ouMYWpwJ422jRcDASZB7P": ["Charles Bolt", "Rest Here", "Firefly Entertainment AB"],
  "0VjIjW4GlUZAMYd2vXMi3b": ["Radiohead", "Creep", "XL Recordings"],
  "3n3Ppam7vgaVa1iaRUc9Lp": ["Someone", "Synthetic", "Ameritz Music"],
};

async function mockEnrich(page: import("@playwright/test").Page, bodies: any[] = []) {
  await page.route("**/enrich", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}");
    bodies.push(body);
    const tracks: Record<string, object> = {};
    for (const it of body.items) {
      const [artist, title, label] = NAMED[it.track_id] ?? [it.artist ?? "Filler Artist", it.title ?? "Filler", "Some Label"];
      tracks[it.key] = { key: it.key, title: it.artist_id || (!it.track_id && !it.title) ? null : title, artists: [artist], label, sources: ["spotify", "deezer"] };
    }
    await route.fulfill({ json: { tracks, deferred: [] } });
  });
  return bodies;
}

test("a few songs and artists -> flagged artists with readable reasons; only ids/names are sent", async ({ page }) => {
  const bodies = await mockEnrich(page);
  const ids = Object.keys(NAMED);
  await page.goto("/");
  await expect(page.locator("#kind-field")).toBeHidden();
  await page.locator("#paste").fill(ids.map((i) => `https://open.spotify.com/track/${i}`).join("\n") + "\nhttps://open.spotify.com/track/" + ids[0] + "\nMaya Åström");
  await expect(page.locator("#paste-info")).toContainText("4 songs and 1 artist to check (1 duplicates skipped)");
  await page.click("#paste-go");

  const cards = page.locator("#cards");
  await expect(cards.locator("h1")).toHaveText("3 flagged artists");
  await expect(cards.locator(".flag")).toHaveCount(3);
  const maya = cards.locator(".flag", { hasText: "Maya Åström" });
  await expect(maya.locator(".tag")).toHaveText(/Ghost artist · Confirmed/);
  await expect(maya.locator(".why-item b").first()).toHaveText("A reported pseudonym of Johan Röhr");
  await expect(cards.locator(".flag", { hasText: "Charles Bolt" })).toContainText("Released by Firefly Entertainment");
  await expect(cards.locator(".flag", { hasText: "Someone" }).locator(".tag")).toHaveText(/AI-generated · Likely/);
  await expect(cards.locator(".clear")).toContainText("Creep");
  await expect(cards.locator("section").first()).not.toContainText("%"); // no percentages up front
  for (const b of bodies) for (const it of b.items) {
    expect(Object.keys(it).every((k) => ["key", "artist", "title", "track_id", "artist_id", "fans"].includes(k))).toBe(true);
    expect(it.fans).toBe(true); // verdict views ask for the artist's fan count
  }
});

test("paste a big playlist -> flagged artists first, no percentages", async ({ page }) => {
  await mockEnrich(page);
  const filler = Array.from({ length: 12 }, (_, i) => `Filler Artist ${i} – Song ${i}`);
  await page.goto("/");
  await page.locator("#paste").fill([...Object.keys(NAMED).map((i) => `https://open.spotify.com/track/${i}`), ...filler].join("\n"));
  await expect(page.locator("#kind-field")).toBeVisible();
  await page.selectOption("#kind", "discover");
  await page.click("#paste-go");
  const cards = page.locator("#cards");
  await expect(cards.locator(".kicker").first()).toContainText("your Discover Weekly");
  await expect(cards.locator("h1")).toHaveText(/\d+ flagged artists/);
  await expect(cards.locator(".flag").first()).toContainText("Maya Åström");
  await expect(cards).toContainText("Om än bara för en stund");
  await expect(cards).toContainText("are by these artists");
  await expect(page.locator("#year")).toBeHidden();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#save")]);
  expect(dl.suggestedFilename()).toBe("ghostwrapped-discover.png");
});

test("reminder links point at the right day", async ({ page }) => {
  await page.goto("/");
  const href = () => page.locator("#remind-google").getAttribute("href");
  const day = (d: number) => new Date(Date.now() + d * 86400_000).toISOString().slice(0, 10).replaceAll("-", "");
  expect(await href()).toContain(`dates=${day(6)}`);
  await page.check('input[name="remind-days"][value="30"]');
  expect(await href()).toContain(`dates=${day(30)}`);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#remind-ics")]);
  expect(dl.suggestedFilename()).toBe("spotify-data-reminder.ics");
});

test("a supplier's label alone is tagged stock music, not ghost artist", async ({ page }) => {
  await page.route("**/enrich", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}");
    const tracks: Record<string, object> = {};
    for (const it of body.items) tracks[it.key] = { key: it.key, title: it.title, artists: [it.artist], label: "Overtone Studios", sources: ["deezer"] };
    await route.fulfill({ json: { tracks, deferred: [] } });
  });
  await page.goto("/");
  await page.locator("#paste").fill("Real Composer – Calm Piece\nMaya Åström – Delight");
  await page.click("#paste-go");
  const cards = page.locator("#cards");
  await expect(cards.locator(".flag", { hasText: "Real Composer" }).locator(".tag")).toHaveText(/Stock music · Confirmed/);
  await expect(cards.locator(".flag", { hasText: "Real Composer" })).toContainText("doesn't by itself mean the artist name is invented");
  await expect(cards.locator(".flag", { hasText: "Maya Åström" }).locator(".tag")).toHaveText(/Ghost artist · Confirmed/);
});

test("pasting a playlist link reads its songs; Liked Songs links explain the workaround", async ({ page }) => {
  await mockEnrich(page);
  const ids = Object.keys(NAMED);
  await page.route("**/expand", async (route) => {
    const tracks = [...ids.map((id) => ({ id, title: NAMED[id][1], artist: NAMED[id][0] })),
      ...Array.from({ length: 12 }, (_, i) => ({ id: `Fi11er${String(i).padStart(2, "0")}aaaaaaaaaaaaaa`, title: `Song ${i}`, artist: `Filler Artist ${i}` }))];
    await route.fulfill({ json: { lists: [{ kind: "playlist", id: "37i9dQZF1DWZeKCadgRdKQ", name: "Deep Focus", tracks, truncated: false }] } });
  });
  await page.goto("/");
  await page.locator("#paste").fill("https://open.spotify.com/collection/tracks");
  await expect(page.locator("#paste-info")).toContainText("Liked Songs can't be opened from a link");
  await expect(page.locator("#paste-go")).toBeDisabled();

  await page.locator("#paste").fill("https://open.spotify.com/playlist/37i9dQZF1DWZeKCadgRdKQ?si=x");
  await expect(page.locator("#paste-info")).toContainText("first 100 songs");
  await expect(page.locator("#paste-go")).toBeEnabled();
  await page.click("#paste-go");
  const cards = page.locator("#cards");
  await expect(cards.locator(".kicker").first()).toContainText("Deep Focus");
  await expect(cards.locator(".flag").first()).toBeVisible();
  await expect(cards).toContainText("Om än bara för en stund");
  await expect(page.locator("#refining")).toBeHidden(); // final result
});

test("export results show at once and refine while lookups run", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  await page.route("**/enrich", async (route) => {
    await gate; // hold lookups so the interim (name-list) result is visible
    const body = JSON.parse(route.request().postData() ?? "{}");
    const tracks: Record<string, object> = {};
    for (const it of body.items) tracks[it.key] = { key: it.key, title: it.title, artists: [it.artist], label: it.key === "spotify:t03" ? "Overtone Studios" : "Some Label", sources: ["deezer"] };
    await route.fulfill({ json: { tracks, deferred: [] } });
  });
  await page.goto("/");
  await page.locator("#file").setInputFiles({ name: "my_spotify_data.zip", mimeType: "application/zip", buffer: await fixtureZip() });
  await expect(page.locator("#story")).toBeVisible();
  await expect(page.locator("#refining")).toBeVisible();
  await expect(page.locator("#refining-text")).toContainText("of");
  await expect(page.locator("#cards")).not.toContainText("Released by Overtone Studios");
  release();
  await expect(page.locator("#refining")).toBeHidden();
  await expect(page.locator("#cards")).toContainText("Released by Overtone Studios");
});

test("story timeline shows every event, reveals on scroll and filters by thread", async ({ page }) => {
  await page.goto("/");
  const items = page.locator("#story-section .timeline li.event");
  const all = await items.count();
  expect(all).toBeGreaterThan(20);
  await expect(page.locator("#story-section .more")).toHaveCount(0);
  // entries start hidden and slide in once scrolled into view
  const last = items.last();
  await expect(last).not.toHaveClass(/\bin\b/);
  await last.scrollIntoViewIfNeeded();
  await expect(last).toHaveClass(/\bin\b/);
  expect(await page.locator(".timeline-fill").evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(100);

  await page.click('#story-section .chip[data-thread="api"]');
  const api = await items.count();
  expect(api).toBeGreaterThan(2);
  expect(api).toBeLessThan(all);
  for (const t of await items.locator(".thread").allInnerTexts()) expect(t.toLowerCase()).toBe("spotify's api");
  await page.click('#story-section .chip[data-thread="all"]');
  for (const li of await items.all()) expect(await li.locator(".src a[href^='https://']").count()).toBeGreaterThan(0);
});

test("reduced motion: timeline is fully visible without animation", async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: "reduce" });
  const page = await ctx.newPage();
  await page.goto("/");
  await expect(page.locator("#story-section .timeline li.event").last()).toHaveClass(/\bin\b/);
  await ctx.close();
});

const EXPLORE = {
  updated: "2026-12-02",
  deezer_ai_share: [
    { date: "2025-01-24", pct: 10, per_day: 10000, source: "https://example.org/a" },
    { date: "2026-07-21", pct: 50, per_day: 90000, note: "over 50%", source: "https://example.org/b" },
  ],
  playlists: [
    { id: "37i9dQZF1DWZeKCadgRdKQ", name: "Deep Focus", tracks: 100, matched: 99, ghost_pct: 41, ai_pct: 2, ghost_confirmed: 30, ghost_likely: 11, ai_confirmed: 2, ai_likely: 0 },
    { id: "37i9dQZF1DX4sWSpwq3LiO", name: "Peaceful Piano", tracks: 100, matched: 100, ghost_pct: 63, ai_pct: 0, ghost_confirmed: 60, ghost_likely: 3, ai_confirmed: 0, ai_likely: 0 },
  ],
  ghost: {
    artists_found: 2, monthly_listeners_total: 1_300_000,
    top: [
      { spotify_id: "AAAAAAAAAAAAAAAAAAAAAA", name: "Ghost <b>A</b>", monthly_listeners: 1_200_000, followers: 2_900, deezer_fans: 21, evidence: "Released via Overtone Studios", company: "Overtone Studios", playlists: ["Deep Focus"] },
      { spotify_id: "CCCCCCCCCCCCCCCCCCCCCC", name: "Ghost B", monthly_listeners: 900_000, followers: 1_200, evidence: "Released via Firefly Entertainment", company: "Firefly Entertainment", playlists: [] },
    ],
    by_label: [{ label: "Overtone Studios", artists: 2 }],
    releases_by_year: [{ year: "2019", releases: 4 }, { year: "2020", releases: 9 }],
  },
  ai: {
    list_size: 11217, list_source: "https://github.com/CennoxX/spotify-ai-blocker", measured: 3,
    list_growth: [{ month: "2025-06", artists: 900 }, { month: "2026-11", artists: 11000 }],
    top: [{ spotify_id: "BBBBBBBBBBBBBBBBBBBBBB", name: "Bot C", monthly_listeners: 2_000_000, evidence: "Bot C is on a community AI-artist list" }],
    listener_buckets: [{ bucket: "Under 1K", artists: 2 }, { bucket: "1K–10K", artists: 0 }, { bucket: "10K–100K", artists: 0 }, { bucket: "100K–1M", artists: 0 }, { bucket: "1M+", artists: 1 }],
    debuts: [{ month: "2025-03", new: 2, total: 2 }, { month: "2025-05", new: 1, total: 3 }],
  },
  history: { playlist_share: [{ date: "2026-12-02", ghost_pct: 52, ai_pct: 1 }], ghost_listeners: [] },
  survey: {
    editorial: 12328, mood_named: 672, read: 672, checked: 575, outside_fans: 100, listener_ratio: 200, over_50: 1,
    worst: [{ id: "37i9dQZF1DWUZBIhSC4FGF", name: "Peaceful Rhythms", tracks: 100, matched: 100, stock_pct: 43, playlist_only_pct: 40, ai_pct: 0 }],
  },
};

test("explore: tabs, charts, tooltips and table views", async ({ page }) => {
  await page.route("**/explore.json", (route) => route.fulfill({ json: EXPLORE }));
  await page.goto("/");
  const ex = page.locator("#explore-section");
  await expect(ex.locator(".explore-updated")).toContainText("last measured 2 Dec 2026");
  const ghost = ex.locator("#explore-ghost");
  await expect(ghost.locator(".viz-tiles b").first()).toHaveText("52%+"); // a floor: only identifiable ghosts count
  await expect(ghost.locator(".viz-label").first()).toHaveText("Peaceful Piano"); // sorted by share
  await expect(ghost.locator(".viz-legend").nth(1)).toContainText("Overtone Studios"); // coloured by company, with a legend
  await expect(ghost).toContainText("Ghost <b>A</b>"); // names are text, never HTML
  await expect(ghost.locator(".viz-pending")).toContainText("Tracking started 2 Dec 2026");
  await ghost.locator(".viz-row").first().focus();
  await expect(page.locator(".viz-tip")).toContainText("60 confirmed + 3 likely of 100 songs");
  await ghost.locator(".viz-table summary").first().click();
  await expect(ghost.locator(".viz-table table").first()).toContainText("Deep Focus");
  // worst offenders: stacked known-supplier + playlist-only-audience bars, both named in the legend and table
  const worst = ghost.locator(".viz-svg").nth(1);
  await expect(worst.locator("path")).toHaveCount(2);
  await expect(ghost.locator(".viz-legend").first()).toContainText("Playlist-only audience (pattern)");
  await worst.locator(".viz-row").first().focus();
  await expect(page.locator(".viz-tip")).toContainText("40% by artists with a playlist-only audience");

  await expect(ex.locator("#explore-ai")).toBeHidden();
  await ex.locator('[role=tab][data-panel="ai"]').click();
  const ai = ex.locator("#explore-ai");
  await expect(ai).toBeVisible();
  await expect(ghost).toBeHidden();
  await expect(ai.locator(".viz-tiles b").first()).toHaveText("over 50%");
  await expect(ai.locator("svg.viz-svg").first()).toBeVisible();
  // charts redraw once their tab becomes visible (ResizeObserver), so poll rather than measure once
  await expect.poll(() => ai.locator("svg.viz-svg").first().evaluate((s) => s.getBoundingClientRect().width)).toBeGreaterThan(250);
  await ai.locator("svg.viz-svg").first().focus();
  await expect(page.locator(".viz-tip")).toContainText("over 50%");
});

test("explore: missing data degrades to a message", async ({ page }) => {
  await page.route("**/explore.json", (route) => route.fulfill({ status: 404, body: "" }));
  await page.goto("/");
  await expect(page.locator("#explore-section .explore-updated")).toContainText("couldn't be loaded");
});
