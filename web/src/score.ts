/** Per-track AI / PFC scoring. Mirrors py/ghostwrapped/score.py; both are checked against data/fixtures. */
import type { DetectionData, LabelEntry } from "./detect";
import { norm } from "./norm";
import type { Reason, TrackInfo, TrackScore, Verdict } from "./types";

const contains = (hay: string, needle: string) => ` ${norm(hay)} `.includes(` ${needle} `);

function matchLabel(texts: string[], entries: LabelEntry[]): [LabelEntry, string] | null {
  for (const e of entries) for (const t of texts) if (e.patterns.some((p) => contains(t, p))) return [e, t];
  return null;
}

/** Whether a label match came from this release itself or from the artist's other releases. */
const via = (info: TrackInfo, text: string) => (text === info.label || info.p_lines.includes(text) ? "release" : "artist");
const verb = (info: TrackInfo, text: string) => (via(info, text) === "release" ? "Released via" : "Artist also releases via");

function finish(reasons: Reason[], tiers: { likely: number; possible: number }): Verdict {
  let miss = 1.0;
  for (const r of reasons) miss *= 1.0 - r.weight;
  const score = Math.round((1.0 - miss) * 1e4) / 1e4;
  const tier = reasons.some((r) => r.strong)
    ? "confirmed"
    : score >= tiers.likely ? "likely" : score >= tiers.possible ? "possible" : "none";
  return { score, tier, reasons };
}

export function scoreTrack(info: TrackInfo, dd: DetectionData): TrackScore {
  const R = dd.rules;
  const th = R.thresholds;
  const pfc: Reason[] = [];
  const ai: Reason[] = [];
  const add = (bucket: Reason[], cat: "ai" | "pfc", signal: string, detail: string, sources: string[] = [],
               facts: Record<string, unknown> = {}) => {
    const spec = R[cat][signal];
    bucket.push({ signal, detail, weight: spec.weight, strong: !!spec.strong, sources: [...sources], facts });
  };

  const artists = info.artists.filter(Boolean);
  const labelTexts = [info.label, ...info.p_lines, ...info.artist_labels].filter((t): t is string => !!t);
  const fans = info.deezer_artist_fans;
  const obscure = fans != null && fans < th.obscure_fans;
  let m = matchLabel(labelTexts, dd.pfcLabels);

  // --- PFC ---
  for (const a of artists) {
    const e = dd.pfcArtists.get(norm(a));
    // Names shared with real acts only count with corroboration.
    if (e && (!e.ambiguous || obscure || m)) {
      const who = e.producer || e.company;
      let detail = `${a} is reported as a pseudonym` + (who ? ` of ${who}` : "");
      if (e.confidence !== "high") detail = `${a} was named as an alleged fake artist`;
      add(pfc, "pfc", e.confidence === "high" ? "alias" : "alias_medium", detail, e.sources,
        { artist: a, producer: e.producer, company: e.company, note: e.note });
      break;
    }
  }
  if (m) {
    const [e, text] = m;
    add(pfc, "pfc", e.confidence === "high" ? "label_high" : "label_medium",
      `${verb(info, text)} ${e.name} (“${text}”)`, e.sources,
      { company: e.name, matched: text, note: e.note, via: via(info, text) });
  } else if (info.isrc) {
    const isrc = info.isrc.toUpperCase().replaceAll("-", "");
    for (const e of dd.pfcLabels) {
      if (e.isrc_prefixes.some((p) => isrc.startsWith(p))) {
        add(pfc, "pfc", "isrc_prefix", `ISRC ${info.isrc} registered by ${e.name}`, e.sources,
          { company: e.name, isrc: info.isrc, note: e.note });
        break;
      }
    }
  }
  const moody = info.genres.some((g) => (R.mood_genres as string[]).some((mg) => contains(g, mg)));
  if (moody && obscure) {
    add(pfc, "pfc", "mood_genre", `Mood/background genre (${info.genres.join(", ")})`, [], { genres: [...info.genres] });
    add(pfc, "pfc", "obscure_artist", `Artist has only ${fans} fans on Deezer`, [], { fans });
  }

  // --- AI ---
  const hitId = info.spotify_artist_ids.find((i) => dd.aiById.has(i));
  if (hitId) {
    const hit = dd.aiById.get(hitId)!;
    add(ai, "ai", "list_id", `${hit.name} is on a community AI-artist list`, hit.sources, { artist: hit.name });
  } else {
    for (const a of artists) {
      const e = dd.aiByName.get(norm(a));
      // If we know the Spotify ids and the listed id differs, it's a namesake: skip.
      if (e && !(e.spotify_id && info.spotify_artist_ids.length)) {
        add(ai, "ai", "list_name", `${a} matches a community AI-artist list by name`, e.sources, { artist: a });
        break;
      }
    }
  }
  m = matchLabel(labelTexts, dd.aiLabels);
  if (m) {
    const [e, text] = m;
    add(ai, "ai", "label", `${verb(info, text)} ${e.name} (“${text}”)`, e.sources,
      { company: e.name, matched: text, note: e.note, via: via(info, text) });
  }
  const y4 = info.release_date?.slice(0, 4) ?? "";
  const year = /^\d{4}$/.test(y4) ? +y4 : null;
  const albums = info.deezer_artist_albums;
  if (albums != null && albums >= th.prolific_albums && year != null && year >= th.new_release_year && obscure) {
    add(ai, "ai", "prolific_new_artist", `${albums} releases, ${fans} fans, new since ${year}`, [], { albums, fans, year });
    add(ai, "ai", "obscure_artist", `Artist has only ${fans} fans on Deezer`, [], { fans });
  }

  return { key: info.key, ai: finish(ai, R.tiers), pfc: finish(pfc, R.tiers) };
}

export function scoreAll(infos: Map<string, TrackInfo>, dd: DetectionData): Map<string, TrackScore> {
  const out = new Map<string, TrackScore>();
  for (const [k, v] of infos) out.set(k, scoreTrack(v, dd));
  return out;
}
