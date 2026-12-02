/** The Explore section: weekly ghost/AI artist stats (public/explore.json, built by `ghostwrapped explore`). */
import { columns, compact, hbars, line, type LinePoint } from "./charts";

// Mark colors validated with the dataviz palette validator against the dark surface (L 0.48–0.67,
// >= 3:1); the lighter brand tints stay for text accents only.
const GHOST = "#9a7ce6";
const AI = "#27a87d";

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
    [`${avg.toFixed(0)}%+`, `of the songs on ${pls.length} Spotify playlists are by ghost artists we can identify (average; the real share is likely higher)`],
    [num(g.artists_found), "ghost artists found on those playlists"],
    [compact(g.monthly_listeners_total), "combined monthly listeners on Spotify"],
  ]);

  hbars(chart(panel, "How much of each mood playlist is ghost music",
    "Share of each playlist's songs flagged Confirmed or Likely, using the same checks as the rest of this site (first 100 songs of each). These are minimums: only ghost artists we can tie to a known supplier are counted. Brain Food, a hip-hop playlist, is included for comparison."),
  pls.map((p: any) => ({
    label: p.name, value: p.ghost_pct, display: `${p.ghost_pct}%+`,
    href: `https://open.spotify.com/playlist/${p.id}`,
    tip: { value: `${p.ghost_pct}%`, label: p.name,
      lines: [`${p.ghost_confirmed} confirmed + ${p.ghost_likely} likely of ${p.tracks} songs`, `${p.matched} songs identified`] },
  })), { color: GHOST, headers: ["Playlist", "Ghost share"], max: 100 });

  hbars(chart(panel, "The most-listened ghost artists",
    "Monthly listeners on each artist's public Spotify page, for ghost artists found on the mood playlists. Every artist links to its evidence."),
  g.top.map((a: any) => ({
    label: a.name, sub: a.company ?? undefined, value: a.monthly_listeners, display: compact(a.monthly_listeners),
    href: `https://open.spotify.com/artist/${a.spotify_id}`,
    tip: { value: `${num(a.monthly_listeners)} monthly listeners`, label: a.name,
      lines: [a.evidence, a.deezer_fans != null ? `${num(a.deezer_fans)} fans on Deezer` : "", a.playlists?.length ? `On: ${a.playlists.join(", ")}` : ""].filter(Boolean) },
  })), { color: GHOST, headers: ["Artist", "Monthly listeners"] });

  if (g.by_label?.length) {
    hbars(chart(panel, "Who releases them",
      "The ghost artists found on the playlists, grouped by the company or person the evidence points to."),
    g.by_label.map((l: any) => ({
      label: l.label, value: l.artists, display: num(l.artists),
      tip: { value: `${l.artists} artists`, label: l.label },
    })), { color: GHOST, headers: ["Label", "Artists"] });
  }

  columns(chart(panel, "Releases by these ghost artists, per year",
    "Albums and singles on Deezer by the ghost artists found on the playlists, by release year. This year is still in progress."),
  g.releases_by_year.map((r: any) => ({
    label: `'${r.year.slice(2)}`, value: r.releases,
    tip: { value: `${num(r.releases)} releases`, label: r.partial ? `${r.year} (so far)` : r.year },
  })), { color: GHOST, headers: ["Year", "Releases"], label: "Releases by ghost artists per year" });

  const hist = d.history.playlist_share;
  const body = chart(panel, "Ghost share of the mood playlists, week by week",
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

  hbars(chart(panel, "The most-listened listed AI artists",
    "Monthly listeners on each artist's public Spotify page. \"Listed\" means a community list flags the artist as AI. Lists can be wrong; each artist links to its page."),
  a.top.map((x: any) => ({
    label: x.name, value: x.monthly_listeners, display: compact(x.monthly_listeners),
    href: `https://open.spotify.com/artist/${x.spotify_id}`,
    tip: { value: `${num(x.monthly_listeners)} monthly listeners`, label: x.name,
      lines: [x.evidence, x.deezer_fans != null ? `${num(x.deezer_fans)} fans on Deezer` : ""].filter(Boolean) },
  })), { color: AI, headers: ["Artist", "Monthly listeners"] });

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
