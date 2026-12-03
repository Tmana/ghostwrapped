/**
 * Turns scoring reasons (signal + structured facts, see score.ts) into plain-language explanations:
 * a short headline, one or two sentences, and a named source. Wording stays attributed
 * ("reporting has linked…", "volunteers have flagged…"), never an accusation.
 */
import type { Reason } from "./types";

export interface Explanation { headline: string; body: string; source: { name: string; url: string } | null; strong: boolean }

const SOURCES: [RegExp, string][] = [
  [/musicbusinessworldwide\.com/, "Music Business Worldwide"],
  [/digitalmusicnews\.com/, "Digital Music News"],
  [/wikipedia\.org/, "Wikipedia"],
  [/harpers\.org/, "Harper's"],
  [/volkskrant\.nl/, "de Volkskrant"],
  [/wikidata\.org/, "Wikidata"],
  [/epidemicsound\.com|prnewswire\.com/, "Press release"],
  [/github\.com\/CennoxX/, "the spotify-ai-blocker list"],
  [/github\.com\/eye-wave/, "the spotify-ai-blocklist list"],
  [/loved\.music/, "loved.music"],
  [/souloverai\.com/, "Soul Over AI"],
];

export function sourceName(url: string): string {
  for (const [re, name] of SOURCES) if (re.test(url)) return name;
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return "source"; }
}

const src = (r: Reason) => (r.sources[0] ? { name: sourceName(r.sources[0]), url: r.sources[0] } : null);
const fmt = (n: unknown) => (typeof n === "number" ? n.toLocaleString("en-US") : String(n ?? "?"));
const q = (s: unknown) => `“${s}”`;

function one(r: Reason, all: Reason[]): Explanation | null {
  const f = r.facts ?? {};
  const fans = all.find((x) => x.signal === "obscure_artist")?.facts?.fans;
  switch (r.signal) {
    case "alias":
      return {
        headline: f.producer ? `A reported pseudonym of ${f.producer}` : "A reported pseudonym",
        body: `Reporting has linked the name ${q(f.artist)} to ${f.producer ?? "a stock-music producer"}`
          + `${f.company && f.company !== f.producer ? `, releasing through ${f.company}` : ""}. `
          + "Names like this are used to release cheap mood music under invented artists.",
        source: src(r), strong: true,
      };
    case "alias_medium":
      return f.producer
        ? {
            headline: `Possibly a pseudonym of ${f.producer}`,
            body: `${(f.note as string) || `${q(f.artist)} has been linked to ${f.producer}, without firm proof.`} `
              + "Treat this as likely rather than certain.",
            source: src(r), strong: false,
          }
        : {
            headline: "Named as an alleged fake artist",
            body: `${q(f.artist)} was named in reporting on invented artists in Spotify's playlists. `
              + "The report couldn't prove it, so treat this as likely rather than certain.",
            source: src(r), strong: false,
          };
    case "label_high":
    case "label_medium":
    case "label": {
      const head = f.via === "artist" ? `This artist also releases through ${f.company}` : `Released by ${f.company}`;
      const ai = r.signal === "label";
      const fallback = ai ? `${f.company} has been reported as a major source of AI-generated releases.`
        : `${f.company} has been reported to supply stock music released under invented artist names.`;
      const aliasToo = all.some((x) => x.signal === "alias" || x.signal === "alias_medium");
      return {
        headline: head,
        body: `${(f.note as string) || fallback}${f.via === "artist" ? " (This song's own release lists a different label.)" : ""}`
          + `${r.signal === "label_medium" ? " This is indirect evidence." : ""}`
          + `${!ai && !aliasToo ? " That makes it stock music; it doesn't by itself mean the artist name is invented, as many are real composers." : ""}`,
        source: src(r), strong: r.strong,
      };
    }
    case "isrc_prefix":
      return {
        headline: `Registered by ${f.company}`,
        body: `The recording's code (ISRC ${f.isrc}) belongs to ${f.company}. ${(f.note as string) || ""}`.trim(),
        source: src(r), strong: false,
      };
    case "mood_genre":
      return {
        headline: "Fits the stock-music pattern",
        body: `A ${(f.genres as string[] | undefined)?.join(" / ").toLowerCase() || "background"} artist with only ${fmt(fans)} fans on Deezer. `
          + "That's typical of background music made to fill playlists, but it isn't proof on its own.",
        source: null, strong: false,
      };
    case "list_id":
      return {
        headline: "On a community list of AI artists",
        body: `Volunteers maintaining ${src(r)?.name ?? "a community list"} have flagged ${q(f.artist)} as AI-generated. Lists like this can be wrong.`,
        source: src(r), strong: true,
      };
    case "list_name":
      return {
        headline: "Shares its name with a listed AI artist",
        body: `${q(f.artist)} matches an artist on ${src(r)?.name ?? "a community AI list"} by name. It could be a different artist with the same name.`,
        source: src(r), strong: false,
      };
    case "prolific_new_artist":
      return {
        headline: "Impossibly prolific",
        body: `${fmt(f.albums)} releases since ${f.year}, yet only ${fmt(f.fans)} fans on Deezer. `
          + "People rarely release music this fast; mass-produced AI catalogues often do.",
        source: null, strong: false,
      };
    case "obscure_artist":
      return null; // folded into the pattern explanations above
    default:
      return { headline: r.detail, body: "", source: src(r), strong: r.strong };
  }
}

/** Plain-language explanations for one verdict, strongest first, duplicates folded. */
export function explainAll(reasons: Reason[]): Explanation[] {
  const out = reasons.map((r) => one(r, reasons)).filter((e): e is Explanation => !!e);
  return out.sort((a, b) => Number(b.strong) - Number(a.strong));
}
