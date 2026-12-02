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
  await expect(page.locator("#cards")).toContainText("Your most-played ghosts");
  await expect(page.locator("#cards")).toContainText("Fjordlight Ensemble");
  await expect(page.locator("#cards")).toContainText("Released via Overtone Studios");
  await expect(page.locator("#cards")).toContainText("Released via Ameritz Music");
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

test("a few songs and artists -> one verdict each; only ids/names are sent", async ({ page }) => {
  const bodies = await mockEnrich(page);
  const ids = Object.keys(NAMED);
  await page.goto("/");
  await expect(page.locator("#kind-field")).toBeHidden();
  await page.locator("#paste").fill(ids.map((i) => `https://open.spotify.com/track/${i}`).join("\n") + "\nhttps://open.spotify.com/track/" + ids[0] + "\nMaya Åström");
  await expect(page.locator("#paste-info")).toContainText("4 songs and 1 artist to check (1 duplicates skipped)");
  await page.click("#paste-go");

  const cards = page.locator("#cards");
  await expect(cards).toContainText("Your 5 checks");
  await expect(cards.locator(".check")).toHaveCount(5);
  await expect(cards).toContainText("pseudonym of Johan Röhr");
  await expect(cards).toContainText("Released via Firefly Entertainment");
  await expect(cards.locator(".check", { hasText: "Creep" }).locator(".pill").first()).toHaveText("No evidence found");
  for (const b of bodies) for (const it of b.items) {
    expect(Object.keys(it).every((k) => ["key", "artist", "title", "track_id", "artist_id", "fans"].includes(k))).toBe(true);
    expect(it.fans).toBe(true); // verdict views ask for the artist's fan count
  }
});

test("paste a big playlist -> playlist cards with percentages", async ({ page }) => {
  await mockEnrich(page);
  const filler = Array.from({ length: 12 }, (_, i) => `Filler Artist ${i} – Song ${i}`);
  await page.goto("/");
  await page.locator("#paste").fill([...Object.keys(NAMED).map((i) => `https://open.spotify.com/track/${i}`), ...filler].join("\n"));
  await expect(page.locator("#kind-field")).toBeVisible();
  await page.selectOption("#kind", "discover");
  await page.click("#paste-go");
  const cards = page.locator("#cards");
  await expect(cards).toContainText("Who's really on your Discover Weekly?");
  await expect(cards).toContainText("Om än bara för en stund");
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
  await expect(cards).toContainText("Who's really on Deep Focus?");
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
  await expect(page.locator("#cards")).not.toContainText("Released via Overtone Studios");
  release();
  await expect(page.locator("#refining")).toBeHidden();
  await expect(page.locator("#cards")).toContainText("Released via Overtone Studios");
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
