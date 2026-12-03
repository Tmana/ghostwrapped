/** The Explore section: weekly ghost/AI artist stats (public/explore.json, built by `ghostwrapped explore`). */
import { columns, compact, hbarChart, line, type LinePoint } from "./charts";

// Mark colors validated with the dataviz palette validator against the dark surface (L 0.48–0.67,
// >= 3:1); the lighter brand tints stay for text accents only.
const GHOST = "#9a7ce6";
const AI = "#27a87d";
const PLAYLIST_ONLY = "#bf8a25"; // "playlist-only audience" segment, validated as a pair with GHOST

// Company colours: the dataviz reference categorical slots 1–3 (validated all-pairs on the dark
// surface), assigned by company identity, never by rank. Everything else folds into neutral "Other".
const FAMILY_COLORS: Record<string, string> = {
  "Firefly Entertainment": "#3987e5",
  "Overtone Studios": "#d95926",
  "Epidemic Sound": "#199e70",
  Other: "#6f6a86",
};
function family(company: string | null | undefined): string {
  if (!company) return "Other";
  if (/firefly/i.test(company)) return "Firefly Entertainment";
  if (/overtone|a-p records|r\u00f6hr/i.test(company)) return "Overtone Studios";
  if (/epidemic/i.test(company)) return "Epidemic Sound";
  return "Other";
}
const familyLegend = (present: string[]) =>
  Object.keys(FAMILY_COLORS).filter((f) => present.includes(f)).map((f) => ({
    name: f === "Overtone Studios" ? "Overtone Studios (incl. Johan Röhr)" : f, color: FAMILY_COLORS[f],
  }));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthFmt = (t: number) => { const d = new Date(t); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const dayFmt = (t: number) => { const d = new Date(t); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const shortMonth = (ym: string) => `${MONTHS[+ym.slice(5, 7) - 1]} '${ym.slice(2, 4)}`;
const ts = (s: string) => Date.parse(s.length === 7 ? `${s}-01T00:00:00Z` : `${s}T00:00:00Z`);
const num = (n: number) => n.toLocaleString("en-US");

function chart(panel: HTMLElement, title: string, note: string, source?: { name: string; url: string }): HTMLElement {
  const fig = document.createElement("figure");
  fig.className = "viz";
  const h = document.createElement("h3");
  h.textContent = title;
  const p = document.createElement("p");
  p.className = "viz-note";
  p.textContent = note;
  if (source) {
    p.append(" Source: ");
    const a = document.createElement("a");
    Object.assign(a, { href: source.url, target: "_blank", rel: "noopener" });
    a.textContent = source.name;
    p.append(a, ".");
  }
  const body = document.createElement("div");
  body.className = "viz-body";
  fig.append(h, p, body);
  panel.append(fig);
  return body;
}

function tiles(panel: HTMLElement, items: [string, string][]) {
  const row = document.createElement("div");
  row.className = "viz-tiles";
  for (const [value, label] of items) {
    const t = document.createElement("div");
    const v = document.createElement("b");
    v.textContent = value;
    const l = document.createElement("span");
    l.textContent = label;
    t.append(v, l);
    row.append(t);
  }
  panel.append(row);
}

function pending(body: HTMLElement, text: string) {
  const p = document.createElement("p");
  p.className = "viz-pending";
  p.textContent = text;
  body.append(p);
}

function renderGhost(panel: HTMLElement, d: any) {
  const g = d.ghost;
  const pls = [...d.playlists].sort((a: any, b: any) => b.ghost_pct - a.ghost_pct);
  const avg = pls.reduce((s: number, p: any) => s + p.ghost_pct, 0) / Math.max(1, pls.length);
  tiles(panel, [
    [`${avg.toFixed(0)}%+`, `of the songs on ${pls.length} Spotify playlists come from stock-music suppliers we can identify (average; the real share is likely higher)`],
    [num(g.artists_found), "stock-music artists found so far (on the playlists and through related artists)"],
    [compact(g.monthly_listeners_total), "combined monthly listeners on Spotify"],
  ]);

  hbarChart(chart(panel, "How much of each mood playlist is stock music",
    "Share of each playlist's songs flagged Confirmed or Likely, using the same checks as the rest of this site (first 100 songs of each). These are minimums: only artists we can tie to a known stock-music supplier are counted. Brain Food, a hip-hop playlist, is included for comparison."),
  pls.map((p: any) => ({
    label: p.name, value: p.ghost_pct, display: `${p.ghost_pct}%+`,
    href: `https://open.spotify.com/playlist/${p.id}`,
    tip: { value: `${p.ghost_pct}%`, label: p.name,
      lines: [`${p.ghost_confirmed} confirmed + ${p.ghost_likely} likely of ${p.tracks} songs`, `${p.matched} songs identified`] },
  })), { color: GHOST, headers: ["Playlist", "Ghost share"], label: "Stock-music share by playlist", xMax: 100, xFmt: (v) => `${v}%` });

  const sv = d.survey;
  if (sv?.worst?.length) {
    hbarChart(chart(panel, "The worst offenders",
      `We named all ${num(sv.editorial)} of Spotify's editorial playlists from its public sitemap, picked the ${num(sv.mood_named)} with mood or background names, `
      + `and checked the first 100 songs of each (${num(sv.checked)} playlists). Purple counts songs from stock-music suppliers named in reporting. `
      + `Amber counts songs whose artist has an audience that seems to come only from playlists: little or no presence on Deezer (under ${num(sv.outside_fans)} fans), `
      + `and at least ${num(sv.listener_ratio)} monthly listeners on Spotify for every follower. On playlists of real independent and mainstream artists `
      + "(Fresh Finds, Lorem, RapCaviar, Classical Essentials) the same test flags 0–1% of songs, and 4% on a small-label jazz playlist. "
      + "It's the pattern reported for invented artists, not proof that any one name is invented. "
      + `${num(sv.over_50)} playlists are at least half purple and amber combined.`),
    sv.worst.map((p: any) => {
      const both = Math.round((p.stock_pct + p.playlist_only_pct) * 10) / 10;
      return {
        label: p.name, value: both, display: `${Math.round(both)}%`,
        segments: [{ value: p.stock_pct, color: GHOST }, { value: p.playlist_only_pct, color: PLAYLIST_ONLY }],
        cells: [`${p.stock_pct}%`, `${p.playlist_only_pct}%`],
        href: `https://open.spotify.com/playlist/${p.id}`,
        tip: { value: `${Math.round(both)}% of songs`, label: p.name,
          lines: [`${p.stock_pct}% from known stock-music suppliers`, `${p.playlist_only_pct}% by artists with a playlist-only audience`,
            `${p.matched} of ${p.tracks} songs identified`] },
      };
    }), { headers: ["Playlist", "Known suppliers", "Playlist-only audience"], label: "Editorial playlists with the most stock music",
      legend: [{ name: "Known stock-music supplier", color: GHOST }, { name: "Playlist-only audience (pattern)", color: PLAYLIST_ONLY }],
      xMax: 100, xFmt: (v) => `${v}%` });
  }

  const top = g.top.map((a: any) => ({ ...a, fam: family(a.company) }));
  hbarChart(chart(panel, "The most-listened stock-music artists",
    "Monthly listeners on each artist's public Spotify page, coloured by the company the evidence points to. Releasing through a stock-music supplier doesn't mean a name is invented; many are real composers. Hover or focus a bar for the evidence."),
  top.map((a: any) => ({
    label: a.name, value: a.monthly_listeners, display: compact(a.monthly_listeners), series: a.fam,
    href: `https://open.spotify.com/artist/${a.spotify_id}`,
    tip: { value: `${num(a.monthly_listeners)} monthly listeners`, label: a.name,
      lines: [a.evidence,
        a.followers != null ? `${num(a.followers)} followers on Spotify` : "",
        a.deezer_fans != null ? `${num(a.deezer_fans)} fans on Deezer` : "",
        a.playlists?.length ? `On: ${a.playlists.join(", ")}` : ""].filter(Boolean) },
  })), { colors: FAMILY_COLORS, legend: familyLegend(top.map((a: any) => a.fam)), headers: ["Artist", "Monthly listeners"],
    label: "Most-listened stock-music artists" });

  if (g.found_via?.length > 1) {
    hbarChart(chart(panel, "How we found them",
      "Every artist here has evidence of its own (a supplier's label on its Spotify releases, or a sourced alias). We find candidates by scanning Spotify's mood playlists, following Spotify's \"fans also like\" links from known stock-music artists, and checking label catalogues on MusicBrainz."),
    g.found_via.map((f: any) => ({
      label: f.source.charAt(0).toUpperCase() + f.source.slice(1), value: f.artists, display: num(f.artists),
      tip: { value: `${num(f.artists)} artists`, label: f.source },
    })), { color: GHOST, headers: ["Found through", "Artists"], label: "Stock-music artists by how we found them" });
  }

  if (g.by_label?.length) {
    const fams = new Map<string, number>();
    for (const l of g.by_label) fams.set(family(l.label), (fams.get(family(l.label)) ?? 0) + l.artists);
    const rows = [...fams].sort((a, b) => b[1] - a[1]);
    hbarChart(chart(panel, "Who releases them",
      "The stock-music artists we found, grouped by the company the evidence points to."),
    rows.map(([f, n]) => ({
      label: f, value: n, display: num(n), series: f,
      tip: { value: `${n} artists`, label: f },
    })), { colors: FAMILY_COLORS, headers: ["Company", "Artists"], label: "Stock-music artists by company" });
  }

  columns(chart(panel, "Releases by these artists, per year",
    "Albums and singles on Deezer by the stock-music artists we found, by release year. This year is still in progress."),
  g.releases_by_year.map((r: any) => ({
    label: `'${r.year.slice(2)}`, value: r.releases,
    tip: { value: `${num(r.releases)} releases`, label: r.partial ? `${r.year} (so far)` : r.year },
  })), { color: GHOST, headers: ["Year", "Releases"], label: "Releases by stock-music artists per year" });

  const hist = d.history.playlist_share;
  const body = chart(panel, "Stock-music share of the mood playlists, week by week",
    "Average across the playlists above, re-measured every week.");
  if (hist.length < 2) pending(body, `Tracking started ${dayFmt(ts(hist[0]?.date ?? d.updated))}. This chart fills in as weekly measurements arrive.`);
  else line(body, hist.map((h: any): LinePoint => ({ t: ts(h.date), y: h.ghost_pct, tip: { value: `${h.ghost_pct}%`, label: dayFmt(ts(h.date)) } })),
    { color: GHOST, headers: ["Week", "Ghost share"], label: "Ghost share over time", yFmt: (v) => `${v}%`, xFmt: dayFmt });
}

function renderAi(panel: HTMLElement, d: any) {
  const a = d.ai;
  const share = d.deezer_ai_share;
  const last = share[share.length - 1];
  const small = a.listener_buckets.find((b: any) => b.bucket === "Under 1K")?.artists ?? 0;
  tiles(panel, [
    [last.note ?? `${last.pct}%`, `of new uploads to Deezer were fully AI-generated (${monthFmt(ts(last.date))})`],
    [num(a.list_size), "artists on community AI-artist lists"],
    [`${Math.round((100 * small) / Math.max(1, a.measured))}%`, "of the listed AI artists we measured have under 1,000 monthly listeners"],
  ]);

  line(chart(panel, "AI share of new uploads to Deezer",
    "Fully AI-generated tracks as a share of everything delivered to Deezer each day, as published by Deezer. AI music is still only 1–3% of streams."),
  share.map((p: any): LinePoint => ({
    t: ts(p.date), y: p.pct,
    tip: { value: p.note ?? `${p.pct}%`, label: dayFmt(ts(p.date)), lines: [`about ${num(p.per_day)} tracks a day`, new URL(p.source).hostname] },
  })), { color: AI, headers: ["Date", "AI share of uploads"], label: "AI share of Deezer uploads", yMax: 60, yFmt: (v) => `${v}%`, xFmt: monthFmt, area: true });

  if (a.list_growth?.length > 1) {
    line(chart(panel, "Artists on the community AI list",
      "Size of the crowd-sourced AI-artist list at the end of each month, from its history.", { name: "spotify-ai-blocker", url: a.list_source }),
    a.list_growth.map((g: any): LinePoint => ({ t: ts(g.month), y: g.artists, tip: { value: `${num(g.artists)} artists`, label: monthFmt(ts(g.month)) } })),
    { color: AI, headers: ["Month", "Artists listed"], label: "Community AI list size", xFmt: monthFmt, area: true });
  }

  if (a.debuts?.length) {
    columns(chart(panel, "When the AI artists we measured first released music",
      `First release month on Deezer (2018 onwards) for this week's sample of ${num(a.measured)} listed AI artists, matched by name.`),
    a.debuts.map((m: any) => ({
      label: a.debuts.length < 14 ? shortMonth(m.month) : m.month.slice(0, 4), value: m.new,
      tick: a.debuts.length < 14 || m.month.endsWith("-01"),
      tip: { value: `${m.new} new artists`, label: monthFmt(ts(m.month)), lines: [`${m.total} in total by then`] },
    })), { color: AI, headers: ["First release", "Artists"], label: "AI artists by debut month" });
  }

  hbarChart(chart(panel, "The most-listened listed AI artists",
    "Monthly listeners on each artist's public Spotify page. \"Listed\" means a community list flags the artist as AI. Lists can be wrong; each artist links to its page."),
  a.top.map((x: any) => ({
    label: x.name, value: x.monthly_listeners, display: compact(x.monthly_listeners),
    href: `https://open.spotify.com/artist/${x.spotify_id}`,
    tip: { value: `${num(x.monthly_listeners)} monthly listeners`, label: x.name,
      lines: [x.evidence, x.followers != null ? `${num(x.followers)} followers on Spotify` : ""].filter(Boolean) },
  })), { color: AI, headers: ["Artist", "Monthly listeners"], label: "Most-listened AI-listed artists" });

  columns(chart(panel, "Most AI artists have almost no listeners",
    `Listed AI artists we measured this week, by monthly listeners on Spotify (${num(a.measured)} artists).`),
  a.listener_buckets.map((b: any) => ({
    label: b.bucket, value: b.artists, tick: true,
    tip: { value: `${num(b.artists)} artists`, label: `${b.bucket} monthly listeners` },
  })), { color: AI, headers: ["Monthly listeners", "Artists"], label: "AI artists by monthly listeners" });

  const hist = d.history.playlist_share;
  const body = chart(panel, "AI share of the mood playlists, week by week",
    "Average share of the mood playlists' songs flagged as AI, re-measured every week.");
  if (hist.length < 2) pending(body, `Tracking started ${dayFmt(ts(hist[0]?.date ?? d.updated))}. This chart fills in as weekly measurements arrive.`);
  else line(body, hist.map((h: any): LinePoint => ({ t: ts(h.date), y: h.ai_pct, tip: { value: `${h.ai_pct}%`, label: dayFmt(ts(h.date)) } })),
    { color: AI, headers: ["Week", "AI share"], label: "AI share over time", yFmt: (v) => `${v}%`, xFmt: dayFmt });
}

export async function mountExplore(root: HTMLElement, url: string) {
  const status = root.querySelector<HTMLElement>(".explore-updated")!;
  let d: any;
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(String(r.status));
    d = await r.json();
  } catch {
    status.textContent = "The weekly numbers couldn't be loaded right now.";
    return;
  }
  if (!d.updated) { status.textContent = "The first weekly measurement hasn't run yet."; return; }
  status.textContent = `Updated weekly · last measured ${dayFmt(ts(d.updated))}`;
  const panels = { ghost: root.querySelector<HTMLElement>("#explore-ghost")!, ai: root.querySelector<HTMLElement>("#explore-ai")! };
  renderGhost(panels.ghost, d);
  renderAi(panels.ai, d);
  const tabs = root.querySelectorAll<HTMLButtonElement>("[role=tab]");
  const select = (name: string) => {
    tabs.forEach((t) => t.setAttribute("aria-selected", String(t.dataset.panel === name)));
    panels.ghost.hidden = name !== "ghost";
    panels.ai.hidden = name !== "ai";
  };
  tabs.forEach((t) => t.addEventListener("click", () => select(t.dataset.panel!)));
  select("ghost");
}
