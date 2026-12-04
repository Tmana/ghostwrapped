# Ghostwrapped

A complement to your yearly streaming recap: how much of your year was **AI-generated music**, and how much
came from **ghost artists** ("Perfect Fit Content": stock mood music released under invented names by
production companies such as Epidemic Sound / Overtone Studios and Firefly Entertainment).

Results are estimates shown as a range (Confirmed / Likely / Possible), and every flag cites its source.

## Two ways in

* **Full year**: drop the Spotify privacy export (zip). Minutes, timestamps, hour/month charts.
* **Instant check**: paste a track list copied from the Spotify desktop app (Ctrl+A, Ctrl+C in any playlist,
  Liked Songs, Discover Weekly…), a public playlist/album link (first 100 songs), song or artist links, or typed
  `Artist – Song` / artist names. Up to 10 items get one verdict each; longer lists get shares by number of
  songs, estimated from a seeded random sample of 1,000 with a 95% margin of error above that.

Results appear immediately from the name lists and refine live as catalog lookups come back.

## How it works

1. **Ingest** a Spotify privacy export (Extended streaming history, or basic Account data). Parsed locally.
2. **Enrich** each unique track with public catalog data: Deezer (label, ISRC, genres, artist fan count),
   optionally Spotify client-credentials (artist ids, ISRC, album P-line). Only catalog identifiers are
   sent; the server rejects anything that looks like listening history.
3. **Score** each track against curated, sourced lists (`data/`) and a few heuristics (`data/rules.json`).
4. **Aggregate** Wrapped-style stats and render story cards.

The Python CLI and the web app implement steps 1, 3 and 4 identically; both are tested against the same
golden fixtures in `data/fixtures/`.

```
data/            curated detection data + rules + fixtures (shared)
py/              Python package + CLI: analysis, curation, local enrichment server
web/             Vite + TypeScript static site (analysis runs in a Web Worker)
server/core/     enrichment core (TS port of py enrich, runtime-agnostic)
server/cloudflare/ Cloudflare Worker `enrich` (public lookup API) + D1 cache
```

## Quick start (CLI)

```sh
cd py
uv sync
uv run ghostwrapped refresh-ai-list          # fetch community AI-artist lists -> data/ai_artists.csv
uv run ghostwrapped analyze ~/Downloads/my_spotify_data.zip --report wrapped.html
#   --year 2025 | --all     --tz Europe/Stockholm     --offline (name lists only, no network)
#   --dump-tracks tracks.json   per-track evidence, for reviewing flags
```

Set `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` to also use the Spotify Web API (optional; Deezer
alone works). Lookups are cached in `~/.cache/ghostwrapped/cache.sqlite`.

## Web app (dev)

```sh
cd py && uv run ghostwrapped build-data      # bundle data/ -> web/src/generated/detection.json
uv run ghostwrapped serve &                  # local enrichment API on :8787
cd ../web && npm install && npm run dev
```

Production builds read the enrichment endpoint from `VITE_ENRICH_URL` (the `ENRICH_URL` repo variable in
CI); without one, the app falls back to name-list matching and says so on the methodology card.

Live site: https://tmana.github.io/ghostwrapped/ (deployed by `.github/workflows/pages.yml` on every push
to master, and weekly to pick up new AI-list entries).

## Enrichment server (Cloudflare Worker)

`server/cloudflare` wraps `server/core/enrich.ts` (unit-tested in `web/src/enrich-core.test.ts`).
Finished lookups are cached per track in D1 (one read query + one batched write per request). The free
plan allows ~50 outbound calls and 10 ms CPU per request, so each request spends at most `CALL_BUDGET`
calls (30) and returns unfinished keys as `deferred`; the web app re-sends them. Keys whose upstream kept
failing are deferred too, never cached as "not found", and the app retries 5xx answers with backoff.

Free-plan D1 allows 100k rows written and 5M rows read a day (reset 00:00 UTC). The `cache` table is
`WITHOUT ROWID` with no secondary index, so a cached lookup costs one written row; past the limit the
Worker runs uncached for 10 minutes at a time instead of failing. Bulk research jobs (`explore survey`,
especially with fan counts forced) can still use up a day's writes on their own: run them at the default
parallelism and spread big runs over several days.

```sh
cd server/cloudflare && npm install
npx wrangler login
npx wrangler d1 create ghostwrapped-cache          # put the id into wrangler.toml
npx wrangler d1 migrations apply ghostwrapped-cache --remote
npx wrangler deploy
gh variable set ENRICH_URL --body https://ghostwrapped-enrich.<account>.workers.dev/enrich
gh workflow run pages.yml                           # rebuild the site with lookups on
```

Local: `npx wrangler d1 migrations apply ghostwrapped-cache --local && npx wrangler dev --port 8788`.

Bare Spotify ids (pasted links) are named via Spotify's public embed pages (`open.spotify.com/embed/...`),
because dev-mode Web API apps get only a few hundred calls a day before a ~24 h lock-out; the API is a
fallback, behind a circuit breaker. `POST /expand` reads public playlist/album track lists the same way.
Artist/album lookups are cached in D1 too (trimmed to the fields we use), and the artist fan count is only
fetched when a heuristic needs it. `ghostwrapped warm` pre-loads the cache with the mood playlists in
`data/warm.yaml` and every curated alias; CI runs it after each deploy.
Optional secrets: `npx wrangler secret put SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET`.

## Explore (weekly numbers)

`ghostwrapped explore collect` (weekly in CI, committed to `data/explore/`) scans the mood playlists in
`data/warm.yaml` with the same checks as the site, measures monthly listeners for the flagged ghost
artists plus last week's top 100 and a fresh random 250 of the community AI list (from each artist's
public Spotify page, ~1 request/second), adds Deezer fans and release dates, and the AI list's growth
from its git history. `ghostwrapped explore build` turns that into `web/public/explore.json` on every
deploy. Ghost-share numbers are floors: only artists tied to a known supplier count.

`ghostwrapped explore crawl` (weekly, up to 300 new candidates) finds more ghost artists by following
Spotify's "fans also like" links out from the known ones and checking each candidate's top tracks
with the same evidence rules; results and everything already checked live in
`data/explore/discovered.json`.

Label catalogues: `ghostwrapped curate-musicbrainz` lists artists with releases on the supplier labels
(MusicBrainz, CC0; label ids in `data/pfc_labels.yaml`) with their Spotify links, and
`explore verify-musicbrainz` checks them the same way (monthly in CI).
`ghostwrapped curate-discogs` does the same from the Discogs data dumps (CC0), but Discogs catalogues
few digital-only stock releases (348 of 19.7M releases in Dec 2026), so it isn't used on the site.

Worst offenders: `ghostwrapped explore survey` (run by hand; resumable) lists Spotify's editorial
playlists from its public curated-playlists sitemap (skipping "This Is" playlists), names them via
oEmbed, keeps the mood/background ones, and checks the first 100 songs of each. Per playlist it
records the known-supplier share (the site's own evidence rules) and, separately, the share of songs
whose artist has a playlist-only audience: little or no presence on Deezer (under 100 fans) and at
least 200 Spotify monthly listeners per follower (real small artists on Fresh Finds and Lorem median
about 20). That's the pattern reported for invented artists, not proof. Results
live in `data/explore/playlist_survey.json`; the 20 worst are re-measured weekly by `explore collect`.

## Curating detection data

* `data/pfc_labels.yaml`: labels / P-line holders, with `confidence: high|medium` and sources.
* `data/pfc_artists.yaml`: reported aliases. `ambiguous: true` for names shared with real acts. Those
  only count when the artist is also obscure, or a label matches too.
* `data/ai_labels.yaml`: AI-music sources.
* `data/ai_artists.csv`: **generated** (not committed) from CennoxX/spotify-ai-blocker and
  eye-wave/spotify-ai-blocklist, which mix MIT, CC BY 4.0 and GPL-3.0 sources. Attribution is shown in the app.

Every entry needs a source URL. After changing scoring or stats on purpose, regenerate the goldens with
`uv run python tests/build_fixtures.py`.

## Tests

```sh
cd py && uv run pytest                  # ingest, scoring/stats goldens, report, CLI, server validation
cd web && npm test                      # TS goldens (must match Python) + enrichment core
cd web && npm run test:e2e              # Playwright: drop export -> cards; asserts no history leaves the page
```

On WSL without sudo, Chromium's missing NSS libraries can be extracted locally:
`apt-get download libnss3 libnspr4` then `dpkg -x` each into `~/.local/share/pw-libs/root`
(`playwright.config.ts` picks that up).

## Known limits

* Spotify offers no API to request the export, so people request it themselves (the landing page walks
  them through it and offers calendar reminders). Extended history takes up to 30 days.
* Since February 2026, Spotify dev-mode apps don't return album `label`, and batch endpoints are gone, so labels come from Deezer.
* Deezer's advanced search syntax currently returns nothing, so name search uses a plain query with exact
  artist matching, plus an artist-level fallback.
* Lists are incomplete: one composer alone is reported to use 650+ names, and only a handful are public.
