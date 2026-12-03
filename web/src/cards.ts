/** Render stats into story cards. Mirrors py/ghostwrapped/templates/report.html.j2. */

const REASONS: Record<string, string> = {
  trackdone: "the previous song ended", autoplay: "autoplay", clickrow: "you picked it",
  playbtn: "you pressed play", fwdbtn: "you skipped to it", backbtn: "you went back to it",
  appload: "the app opened", remote: "another device", trackerror: "a playback error",
};
import { explainAll, type Explanation } from "./explain";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const safeUrl = (u: string) => (/^https:\/\//.test(u) ? esc(u) : "#");
export const hour = (h: number) => `${h % 12 || 12}${h < 12 ? "am" : "pm"}`;
const num = (n: number) => n.toLocaleString("en-US");

export function range(p: { low: number; high: number }) {
  const f = (v: number) => (v < 10 ? v.toFixed(1).replace(/\.0$/, "") : v.toFixed(0));
  return Math.abs(p.high - p.low) < 0.05 ? `${f(p.low)}%` : `${f(p.low)}–${f(p.high)}%`;
}

const card = (cls: string, inner: string) => `<section class="${cls}"><div class="card">${inner}</div></section>`;

function topTracks(rows: any[]) {
  return `<ol class="list">${rows.map((r) => `
    <li><span><span class="t">${esc(r.track)}</span><span class="pill ${esc(r.tier)}">${esc(r.tier)}</span><br>
      <span class="a">${esc(r.artist)}</span></span>
      <span class="mins">${r.minutes == null ? "" : `${r.minutes} min`}</span>
      <span class="why">${explainAll(r.reasons).map((e) =>
        `<b>${esc(e.headline)}</b>${e.source ? ` · <a href="${safeUrl(e.source.url)}" target="_blank" rel="noopener">${esc(e.source.name)}</a>` : ""}`).join("<br>")}</span></li>`).join("")}</ol>`;
}

function heat(cat: string, c: any) {
  let cells = "";
  for (let d = 0; d < 7; d++) {
    cells += `<div class="lbl">${DAYS[d]}</div>`;
    c.heatmap[d].forEach((v: number | null, h: number) => {
      const style = v == null ? "background:transparent;outline:1px solid var(--line)"
        : `background:var(--${cat});opacity:${Math.max(0.08, (v / 100) ** 0.6).toFixed(3)}`;
      cells += `<div title="${DAYS[d]} ${hour(h)}: ${v == null ? "no listening" : v + "%"}" style="${style}"></div>`;
    });
  }
  const maxp = Math.max(0, ...c.months.map((m: any) => m.pct));
  const bars = c.months.map((m: any) =>
    `<div style="height:${maxp ? (m.pct / maxp) * 100 : 0}%" title="${m.month}: ${m.pct}%"><span>${m.month.slice(5)}</span></div>`).join("");
  return `<div class="heat" role="img" aria-label="Share of flagged listening by weekday and hour">${cells}</div>
    <p class="kicker" style="margin-top:28px">Month by month (best estimate)</p>
    <div class="bars" style="color:var(--${cat})">${bars}</div>`;
}

export function renderStory(s: any): string {
  const t = s.totals;
  const out: string[] = [];
  out.push(card("neutral", `
    <p class="kicker">Ghostwrapped · ${esc(s.year ?? "all time")}</p>
    <h1>Who was really playing?</h1>
    <p>You streamed <b>${num(t.minutes)} minutes</b> across ${num(t.tracks)} tracks by ${num(t.artists)} artists.</p>
    <p class="muted">Some of those artists may not exist. Let's find out how many.</p>
    <p class="muted small scroll-hint">Scroll ↓</p>`));

  const cats: [string, string, string][] = [
    ["ai", "AI-generated", "of your listening was music listed or flagged as AI-generated."],
    ["pfc", "Ghost & stock music", "of your listening came from stock-music suppliers (\u201cPerfect Fit Content\u201d), often released under invented artist names."],
  ];
  for (const [cat, label, blurb] of cats) {
    const c = s[cat];
    if (c.tracks_flagged) {
      out.push(card(cat, `
        <p class="kicker">${label}</p>
        <div class="big">${range(c.pct)}</div>
        <p>${blurb}</p>
        <p class="muted">Best estimate <b class="accent">${c.pct.mid}%</b> · ${c.tracks_flagged} tracks by ${c.artists_flagged} artists.</p>
        <div class="tiers">
          <div><b>${num(c.minutes.confirmed)}</b><span class="small muted">min confirmed</span></div>
          <div><b>${num(c.minutes.likely)}</b><span class="small muted">min likely</span></div>
          <div><b>${num(c.minutes.possible)}</b><span class="small muted">min possible</span></div>
        </div>
        ${cat === "ai" ? `<p class="small muted" style="margin-top:16px">For scale: ${esc(s.benchmarks.ai_stream_share.text)} (<a href="${safeUrl(s.benchmarks.ai_stream_share.source)}" target="_blank" rel="noopener">source</a>).</p>` : ""}`));
      out.push(card(cat, `
        <p class="kicker">${label} · your top tracks</p>
        <h2>${cat === "ai" ? "The machines you played most" : "Your most-played stock & ghost tracks"}</h2>
        ${topTracks(c.top_tracks)}`));
    } else {
      out.push(card(cat, `<p class="kicker">${label}</p><div class="big">0%</div>
        <p>Nothing on our ${cat === "ai" ? "AI-artist" : "ghost-artist"} lists turned up in your year. Clean ears.</p>`));
    }
  }

  const comp = s.pfc.composers ?? [];
  if (comp.length) {
    const top = comp[0];
    out.push(card("pfc", `
      <p class="kicker">Ghost artists · behind the names</p>
      <h2>${top.aliases.length} of your artists ${top.aliases.length > 1 ? "are" : "is"} reportedly <span class="accent">${esc(top.producer)}</span></h2>
      <p>${top.aliases.map(esc).join(", ")} &mdash; ${num(top.minutes)} minutes in total.</p>
      ${comp.slice(1, 5).map((g: any) => `<p class="muted small">${esc(g.producer)}: ${g.aliases.map(esc).join(", ")} (${g.minutes} min)</p>`).join("")}
      ${top.sources?.[0] ? `<p class="small muted"><a href="${safeUrl(top.sources[0])}" target="_blank" rel="noopener">Source</a></p>` : ""}`));
  }

  for (const [cat, label] of [["pfc", "Ghost & stock music"], ["ai", "AI-generated"]]) {
    const c = s[cat];
    if (!c.tracks_flagged || !c.peak_hour) continue;
    out.push(card(cat, `
      <p class="kicker">${label} · when they strike</p>
      <h2>At ${hour(c.peak_hour.hour)}, <span class="accent">${c.peak_hour.pct}%</span> of what you heard was ${cat === "ai" ? "AI" : "ghost music"}.</h2>
      ${heat(cat, c)}`));
  }

  if (s.pfc.reason_start || s.ai.reason_start) {
    let inner = `<p class="kicker">How they got in</p><h2>Did you choose them?</h2>`;
    for (const [cat, label] of [["pfc", "Ghost tracks"], ["ai", "AI tracks"]]) {
      const r = s[cat].reason_start;
      if (!r) continue;
      inner += `<p class="kicker" style="margin-top:20px">${label} started because…</p><ol class="list">` +
        Object.entries(r).map(([k, v]: [string, any]) =>
          `<li><span class="t">${esc(REASONS[k] ?? k)}</span><span class="mins">${v.flagged_pct}%</span><span class="why">vs ${v.overall_pct}% of all your listening</span></li>`).join("") + `</ol>`;
    }
    out.push(card("neutral", inner));
  }

  out.push(methodology(s, `We matched ${s.coverage.matched_pct}% of your minutes to catalog data, and found label information for ${s.coverage.label_pct}%. Unmatched music can't be flagged, so the real numbers may be higher.`));
  return out.join("\n");
}

function methodology(s: any, coverageText: string): string {
  const offline = s.enrich_error === "offline"
    ? `<p class="small warn">Catalog lookups aren't switched on for this site yet, so this only matched artist names against the lists. Label-based detection was skipped, so the real numbers are likely higher.</p>`
    : s.enrich_error
      ? `<p class="small warn">We couldn't reach the catalog lookup service (${esc(s.enrich_error)}), so some songs weren't looked up. The real numbers may be higher.</p>`
      : "";
  return card("neutral", `
    <p class="kicker">How this works</p>
    <h2>Estimates, with receipts</h2>
    <p><b class="confirmed">Confirmed</b>: the artist is on a sourced list, or the release carries the label of a company reported to supply ghost tracks.</p>
    <p><b class="likely">Likely</b>: strong but indirect evidence, such as a name-only list match.</p>
    <p><b class="possible">Possible</b>: heuristics only (an obscure artist in a background-music genre, an implausibly prolific new artist).</p>
    <p class="muted small">${coverageText} Being flagged is not an accusation: lists can be wrong and producers are entitled to use pseudonyms. Each flag cites its source.</p>
    ${offline}
    <p class="muted small">Other free tools (AI only): <a href="https://www.deezer.com/explore/en-us/ai-music-detector/" target="_blank" rel="noopener">Deezer AI Music Detector</a> (your whole library, one percentage),
      <a href="https://sloptracker.org" target="_blank" rel="noopener">SlopTracker</a> (single tracks),
      <a href="https://soullessmusic.com" target="_blank" rel="noopener">SoullessMusic</a> (AI artist database). We know of no other tool or public list for ghost or stock-music artists.</p>
    <p class="muted small">AI-artist lists: ${(s.attribution ?? []).map((a: any) => `<a href="${safeUrl(a.url)}" target="_blank" rel="noopener">${esc(a.name)}</a>`).join(", ")}.</p>`);
}

// ---- pasted track lists ------------------------------------------------------------------

import { KINDS } from "./paste-stats";

/** Explains why pasted items couldn't be identified (Spotify quota lock-out, or nothing matched). */
function lookupNotice(s: any): string {
  const until = s.spotify_unavailable_until
    ? new Date(s.spotify_unavailable_until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null;
  if (until && s.coverage.matched < s.analysed)
    return `<p class="small warn">Spotify's daily lookup limit for this site has been reached, so pasted links can't be identified until about ${until}. Typed names (<i>Artist – Song</i>) still work.</p>`;
  if (!s.enrich_error && s.analysed && !s.coverage.matched)
    return `<p class="small warn">We couldn't identify any of these songs. Try typing them as <i>Artist – Song</i> instead.</p>`;
  return "";
}

const TIER_WORD: Record<string, string> = { confirmed: "Confirmed", likely: "Likely", possible: "Possible" };

function tag(cat: "pfc" | "ai", label: string, tier: string) {
  return `<span class="tag tag-${cat}"><span class="tag-dot" aria-hidden="true"></span>${label} · ${TIER_WORD[tier] ?? tier}</span>`;
}

function why(e: Explanation) {
  const link = e.source ? ` <a href="${safeUrl(e.source.url)}" target="_blank" rel="noopener">Source: ${esc(e.source.name)}</a>` : "";
  return `<div class="why-item${e.strong ? " strong" : ""}"><b>${esc(e.headline)}</b>${e.body || link ? `<p>${esc(e.body)}${link}</p>` : ""}</div>`;
}

function songsLine(songs: string[]) {
  if (!songs.length) return "";
  const shown = songs.slice(0, 3).map((t) => `\u201c${esc(t)}\u201d`);
  const more = songs.length - shown.length;
  return `<p class="flag-songs">On this list: ${shown.join(", ")}${more ? ` and ${more} more` : ""}</p>`;
}

/** "Ghost artist" only for reported pseudonyms; a supplier's label alone means stock music,
 *  which is often but not always released under an invented name. */
const pfcKind = (reasons: any[]) =>
  reasons.some((r) => r.signal === "alias" || r.signal === "alias_medium") ? "Ghost artist" : "Stock music";

function flagBlock(a: any): string {
  const name = a.spotify_id
    ? `<a href="https://open.spotify.com/artist/${esc(a.spotify_id)}" target="_blank" rel="noopener">${esc(a.name)}</a>`
    : esc(a.name);
  const tags = [a.pfc && tag("pfc", pfcKind(a.pfc.reasons), a.pfc.tier), a.ai && tag("ai", "AI-generated", a.ai.tier)].filter(Boolean).join("");
  const reasons = [...(a.pfc ? explainAll(a.pfc.reasons) : []), ...(a.ai ? explainAll(a.ai.reasons) : [])];
  return `<article class="flag">
    <div class="flag-head"><h3>${name}</h3><div class="tags">${tags}</div></div>
    ${reasons.map(why).join("")}
    ${songsLine(a.songs)}
  </article>`;
}

/** For a handful of checks, also say what came back clean (or wasn't found). */
function clearList(s: any): string {
  const rows = (s.items ?? []).filter((it: any) => it.pfc.tier === "none" && it.ai.tier === "none");
  if (!rows.length) return "";
  const label = (it: any) => it.is_artist || !it.title ? esc(it.artist ?? "Unknown artist")
    : `\u201c${esc(it.title)}\u201d <span class="muted">by ${esc(it.artist ?? "unknown")}</span>`;
  return `<h3 class="clear-title">No evidence found</h3><ul class="clear">${rows.map((it: any) =>
    `<li>${it.pending ? `<span class="muted">Looking up…</span>` : label(it)}${!it.pending && !it.matched
      ? ` <span class="small warn">couldn't find this in the catalog</span>` : ""}</li>`).join("")}</ul>`;
}

const SHOW_FIRST = 20;

/** Pasted songs/artists/playlists: lead with the flagged artists and why, no percentages. */
export function renderPlaylist(s: any): string {
  const k = KINDS[s.kind] ?? KINDS.other;
  const named = (s.lists ?? []).filter((l: any) => l.name);
  const where = named.length === 1 ? named[0].name : k.label;
  const flagged = s.flagged_artists as any[];
  const n = flagged.length;
  const noun = (n: number) => (s.items?.some((it: any) => it.is_artist) ? (n === 1 ? "item" : "items") : n === 1 ? "song" : "songs");
  const what = s.sampled ? `a random ${num(s.analysed)} of the ${num(s.total)} songs` : `the ${num(s.analysed)} ${noun(s.analysed)}`;
  const from = s.kind === "other" && !named.length ? "" : ` from ${esc(where)}`;
  const heading = n ? `${n} flagged ${n === 1 ? "artist" : "artists"}` : s.pending ? "Checking…" : "Nothing flagged";
  const sub = n
    ? `${s.flagged_songs ? `${num(s.flagged_songs)} of ${what} you checked${from} ${s.flagged_songs === 1 ? "is" : "are"} by ${n === 1 ? "this artist" : "these artists"}.` : `Checked ${what}${from}.`}`
    : s.pending ? `Looking up ${what}${from}…` : `We checked ${what}${from} and found no ghost or AI artists on our lists.`;
  const truncNote = (s.lists ?? []).some((l: any) => l.truncated)
    ? `<p class="muted small">Playlist links show their first 100 songs. For the whole list, copy the songs in the desktop app instead.</p>` : "";
  const blocks = flagged.map(flagBlock);
  const list = blocks.length > SHOW_FIRST
    ? blocks.slice(0, SHOW_FIRST).join("") + `<details class="more-flags"><summary>Show ${blocks.length - SHOW_FIRST} more flagged artists</summary>${blocks.slice(SHOW_FIRST).join("")}</details>`
    : blocks.join("");
  return [
    card("neutral", `
      <p class="kicker">Ghostwrapped${from ? ` · ${esc(where)}` : " · quick check"}</p>
      <h1 class="h-check">${heading}</h1>
      <p class="lede">${sub}</p>
      ${lookupNotice(s)}${truncNote}
      <div class="flags">${list}</div>
      ${clearList(s)}`),
    methodology(s, `We found catalog data for ${s.coverage.matched_pct}% of what you checked; items we couldn't identify can't be flagged.`),
  ].join("\n");
}
