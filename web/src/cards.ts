/** Render stats into story cards. Mirrors py/ghostwrapped/templates/report.html.j2. */

const REASONS: Record<string, string> = {
  trackdone: "the previous song ended", autoplay: "autoplay", clickrow: "you picked it",
  playbtn: "you pressed play", fwdbtn: "you skipped to it", backbtn: "you went back to it",
  appload: "the app opened", remote: "another device", trackerror: "a playback error",
};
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
      <span class="why">${r.reasons.map((w: any) =>
        esc(w.detail) + (w.sources[0] ? ` · <a href="${safeUrl(w.sources[0])}" target="_blank" rel="noopener">source</a>` : "")).join("; ")}</span></li>`).join("")}</ol>`;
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
    ["pfc", "Ghost artists", "of your listening came from stock-music producers releasing under invented artist names (“Perfect Fit Content”)."],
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
        <h2>${cat === "ai" ? "The machines you played most" : "Your most-played ghosts"}</h2>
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

  for (const [cat, label] of [["pfc", "Ghost artists"], ["ai", "AI-generated"]]) {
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
    <p class="muted small">AI-artist lists: ${(s.attribution ?? []).map((a: any) => `<a href="${safeUrl(a.url)}" target="_blank" rel="noopener">${esc(a.name)}</a>`).join(", ")}.</p>`);
}

// ---- pasted track lists ------------------------------------------------------------------

import { KINDS } from "./paste-stats";

function pctLine(c: any, sampled: boolean) {
  const r = range(c.pct);
  return sampled && c.moe ? `${r} <span class="moe">±${c.moe}</span>` : r;
}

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

const VERDICT: Record<string, string> = {
  confirmed: "Confirmed", likely: "Likely", possible: "Possible", none: "No evidence found",
};

function itemName(it: any): string {
  if (it.is_artist || !it.title) return esc(it.artist ?? "Unknown artist");
  return `\u201c${esc(it.title)}\u201d <span class="muted">by ${esc(it.artist ?? "unknown")}</span>`;
}

function verdictLine(label: string, cat: string, v: any): string {
  const why = v.reasons.map((w: any) =>
    esc(w.detail) + (w.sources[0] ? ` · <a href="${safeUrl(w.sources[0])}" target="_blank" rel="noopener">source</a>` : "")).join("; ");
  return `<div class="verdict v-${v.tier}"><span class="vlabel ${cat}-c">${label}</span><span class="pill ${esc(v.tier)}">${VERDICT[v.tier]}</span>
    ${why ? `<p class="why">${why}</p>` : ""}</div>`;
}

/** A handful of songs/artists: one verdict each instead of percentages. */
function renderVerdicts(s: any): string {
  const items = s.items as any[];
  const one = items.length === 1 ? items[0] : null;
  const heading = one
    ? one.is_artist || !one.title ? `Is ${esc(one.artist ?? "this artist")} real?` : `Who's really behind \u201c${esc(one.title)}\u201d?`
    : `Your ${items.length} checks`;
  const blocks = items.map((it) => `
    <div class="check">
      <h3>${it.pending && !it.artist ? `<span class="muted">Looking up…</span>` : itemName(it)}</h3>
      ${it.matched || it.pending ? "" : `<p class="small warn">We couldn't find this in the catalog. Check the spelling, or paste a Spotify link instead.</p>`}
      ${verdictLine("Ghost artist", "pfc", it.pfc)}
      ${verdictLine("AI-generated", "ai", it.ai)}
      ${it.fans != null ? `<p class="muted small">${num(it.fans)} fans on Deezer</p>` : ""}
    </div>`).join("");
  return [
    card("neutral", `<p class="kicker">Ghostwrapped · quick check</p><h1 class="h-check">${heading}</h1>${lookupNotice(s)}${blocks}`),
    methodology(s, "Checks use sourced lists of ghost and AI artists, plus each release's label."),
  ].join("\n");
}

export function renderPlaylist(s: any): string {
  if (s.items) return renderVerdicts(s);
  const k = KINDS[s.kind] ?? KINDS.other;
  const named = (s.lists ?? []).filter((l: any) => l.name);
  const listName: string | null = named.length === 1 && s.kind === "playlist" ? named[0].name : null;
  const truncNote = (s.lists ?? []).some((l: any) => l.truncated)
    ? `<p class="muted small">Pasted playlist links show their first 100 songs. For the whole list, copy the songs in the desktop app instead.</p>` : "";
  const out: string[] = [];
  const sampleNote = s.sampled
    ? `<p class="muted small">Estimated from a random sample of ${num(s.analysed)} of your ${num(s.total)} songs (± is the 95% margin of error).</p>`
    : `<p class="muted small">${num(s.total)} songs checked${s.duplicates ? ` (${s.duplicates} duplicates ignored)` : ""}.</p>`;
  out.push(card("neutral", `
    <p class="kicker">Ghostwrapped · ${esc(listName ?? k.label)}</p>
    <h1>Who's really on ${esc(listName ?? k.label)}?</h1>
    <div class="split">
      <div><p class="kicker">AI-generated</p><div class="big ai-c">${pctLine(s.ai, s.sampled)}</div>
        <p class="muted small">${s.ai.tracks_flagged} songs by ${s.ai.artists_flagged} artists</p></div>
      <div><p class="kicker">Ghost artists</p><div class="big pfc-c">${pctLine(s.pfc, s.sampled)}</div>
        <p class="muted small">${s.pfc.tracks_flagged} songs by ${s.pfc.artists_flagged} artists</p></div>
    </div>
    ${sampleNote}${truncNote}
    <p class="muted small">Shares are by number of songs. Ranges run from confirmed only up to everything possible.</p>`));

  for (const [cat, label, title] of [["pfc", "Ghost artists", "The ghosts in here"], ["ai", "AI-generated", "The machines in here"]]) {
    const c = s[cat];
    if (!c.tracks_flagged) continue;
    out.push(card(cat, `<p class="kicker">${label}</p><h2>${title}</h2>${topTracks(c.top_tracks.map((r: any) => ({ ...r, track: r.title ?? "Unknown track", minutes: null })))}
      ${c.tracks_flagged > c.top_tracks.length ? `<p class="muted small">…and ${c.tracks_flagged - c.top_tracks.length} more.</p>` : ""}`));
  }

  const comp = s.pfc.composers ?? [];
  if (comp.length) {
    const top = comp[0];
    out.push(card("pfc", `
      <p class="kicker">Ghost artists · behind the names</p>
      <h2>${top.aliases.length} ${top.aliases.length > 1 ? "artists" : "artist"} here ${top.aliases.length > 1 ? "are" : "is"} reportedly <span class="accent">${esc(top.producer)}</span></h2>
      <p>${top.aliases.map(esc).join(", ")} &mdash; ${top.tracks} songs.</p>
      ${comp.slice(1, 5).map((g: any) => `<p class="muted small">${esc(g.producer)}: ${g.aliases.map(esc).join(", ")} (${g.tracks} songs)</p>`).join("")}
      ${top.sources?.[0] ? `<p class="small muted"><a href="${safeUrl(top.sources[0])}" target="_blank" rel="noopener">Source</a></p>` : ""}`));
  }
  if (!s.ai.tracks_flagged && !s.pfc.tracks_flagged) {
    out.push(card("neutral", `<p class="kicker">Result</p><h2>No ghosts or machines found</h2><p>Nothing on our lists turned up in ${esc(k.label)}.</p>`));
  }
  const unmatched = lookupNotice(s);
  if (unmatched) out.unshift(card("neutral", `<p class="kicker">Heads up</p><h2>Couldn't look these up</h2>${unmatched}`));
  out.push(methodology(s, `We found catalog data for ${s.coverage.matched_pct}% of the songs checked; unmatched songs can't be flagged.`));
  return out.join("\n");
}
