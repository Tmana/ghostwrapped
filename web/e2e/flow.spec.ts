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
  await expect(page.getByRole("heading", { name: "Who was really playing?" })).toBeVisible();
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

test("paste a playlist -> playlist cards; only track ids are sent", async ({ page }) => {
  const ids = ["4uLU6hMCjMI75M1A2tKUQC", "7ouMYWpwJ422jRcDASZB7P", "0VjIjW4GlUZAMYd2vXMi3b", "3n3Ppam7vgaVa1iaRUc9Lp"];
  const bodies: any[] = [];
  await page.route("**/enrich", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}");
    bodies.push(body);
    const named: Record<string, [string, string, string]> = {
      [ids[0]]: ["Maya Åström", "Om än bara för en stund", "Maya Åström"],
      [ids[1]]: ["Charles Bolt", "Rest Here", "Firefly Entertainment AB"],
      [ids[2]]: ["Radiohead", "Creep", "XL Recordings"],
      [ids[3]]: ["Someone", "Synthetic", "Ameritz Music"],
    };
    const tracks: Record<string, object> = {};
    for (const it of body.items) {
      const [artist, title, label] = named[it.track_id];
      tracks[it.key] = { key: it.key, title, artists: [artist], label, sources: ["spotify", "deezer"] };
    }
    await route.fulfill({ json: { tracks, deferred: [] } });
  });

  await page.goto("/");
  await page.selectOption("#kind", "discover");
  await page.locator("#paste").fill(ids.map((i) => `https://open.spotify.com/track/${i}`).join("\n") + "\nhttps://open.spotify.com/track/" + ids[0]);
  await expect(page.locator("#paste-info")).toContainText("4 songs found (1 duplicates)");
  await page.click("#paste-go");

  await expect(page.locator("#story")).toBeVisible();
  const cards = page.locator("#cards");
  await expect(cards).toContainText("Who's really on your Discover Weekly?");
  await expect(cards).toContainText("Om än bara för en stund");
  await expect(cards).toContainText("reportedly Johan Röhr");
  await expect(cards).toContainText("Released via Firefly Entertainment");
  await expect(cards).toContainText("Released via Ameritz Music");
  await expect(cards).not.toContainText("Creep");
  await expect(page.locator("#year")).toBeHidden();
  for (const b of bodies) for (const it of b.items) expect(it.track_id).toMatch(/^[A-Za-z0-9]{22}$/);

  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#save")]);
  expect(dl.suggestedFilename()).toBe("ghostwrapped-discover.png");
});

test("pasting a playlist link explains what to do instead", async ({ page }) => {
  await page.goto("/");
  await page.locator("#paste").fill("https://open.spotify.com/playlist/37i9dQZEVXcJZyENOWUFo7");
  await expect(page.locator("#paste-info")).toContainText("can't open without a Spotify login");
  await expect(page.locator("#paste-go")).toBeDisabled();
});

test("story timeline renders and filters by thread", async ({ page }) => {
  await page.goto("/");
  const items = page.locator("#story-section .timeline li");
  expect(await items.count()).toBe(8);
  await page.click("#story-section .more");
  const all = await items.count();
  expect(all).toBeGreaterThan(20);
  await page.click('#story-section .chip[data-thread="api"]');
  const api = await items.count();
  expect(api).toBeGreaterThan(2);
  expect(api).toBeLessThan(all);
  for (const t of await items.locator(".thread").allInnerTexts()) expect(t.toLowerCase()).toBe("spotify's api");
  // every entry cites at least one https source
  await page.click('#story-section .chip[data-thread="all"]');
  for (const li of await items.all()) expect(await li.locator(".src a[href^='https://']").count()).toBeGreaterThan(0);
});
