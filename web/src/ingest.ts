/** Parse Spotify privacy exports (zip or loose JSON files). Mirrors py/ghostwrapped/ingest.py. */
import JSZip from "jszip";
import { norm } from "./norm";
import type { Export, Kind, Play } from "./types";

const EXTENDED_RE = /(Streaming_History_Audio_.*|endsong_\d+)\.json$/i;
const BASIC_MUSIC_RE = /StreamingHistory(_music_\d+|\d+)\.json$/i;
const BASIC_PODCAST_RE = /StreamingHistory_podcast_\d+\.json$/i;

export function playKey(trackId: string | null, artist: string | null, track: string | null): string | null {
  if (trackId) return `spotify:${trackId}`;
  if (track && artist) return `name:${norm(artist)}\x1f${norm(track)}`;
  return null;
}

function parseTs(v: string): number {
  // extended "2024-03-01T12:34:56Z"; basic "2024-03-01 12:34" (UTC, no zone)
  let s = v.includes("T") ? v : v.replace(" ", "T");
  if (!/[zZ]|[+-]\d\d:?\d\d$/.test(s)) s += "Z";
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new Error(`Bad timestamp: ${v}`);
  return t;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

function extendedPlay(r: any): Play {
  const uri = str(r.spotify_track_uri);
  let kind: Kind = "unknown";
  if (uri) kind = "music";
  else if (r.spotify_episode_uri) kind = "podcast";
  else if (r.audiobook_uri || r.audiobook_title) kind = "audiobook";
  const track = str(r.master_metadata_track_name) ?? str(r.episode_name);
  const artist = str(r.master_metadata_album_artist_name) ?? str(r.episode_show_name);
  const trackId = uri ? uri.slice(uri.lastIndexOf(":") + 1) : null;
  return {
    ts: parseTs(r.ts), ms: Number(r.ms_played) || 0, kind, track, artist,
    album: str(r.master_metadata_album_album_name), trackId,
    reasonStart: str(r.reason_start), shuffle: typeof r.shuffle === "boolean" ? r.shuffle : null,
    key: playKey(trackId, artist, track),
  };
}

function basicPlay(r: any, kind: "music" | "podcast"): Play {
  const track = kind === "podcast" ? str(r.episodeName) : str(r.trackName);
  const artist = kind === "podcast" ? str(r.podcastName) : str(r.artistName);
  return {
    ts: parseTs(r.endTime), ms: Number(r.msPlayed) || 0, kind: track && artist ? kind : "unknown",
    track, artist, album: null, trackId: null, reasonStart: null, shuffle: null,
    key: playKey(null, artist, track),
  };
}

export type JsonFile = { name: string; text: () => Promise<string> };

/** Expand dropped files: zips are opened, .json files kept, everything else ignored. */
export async function collectJson(files: { name: string; data: Blob | ArrayBuffer | Uint8Array }[]): Promise<JsonFile[]> {
  const out: JsonFile[] = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      const zip = await JSZip.loadAsync(f.data);
      zip.forEach((path, entry) => {
        if (!entry.dir && /\.json$/i.test(path) && !/__macosx/i.test(path)) {
          out.push({ name: path, text: () => entry.async("string") });
        }
      });
    } else if (/\.json$/i.test(f.name)) {
      const d = f.data;
      out.push({
        name: f.name,
        text: async () => (d instanceof Blob ? d.text() : new TextDecoder().decode(d)),
      });
    }
  }
  return out;
}

export async function loadExport(files: JsonFile[]): Promise<Export> {
  const extended: Play[] = [];
  const basic: Play[] = [];
  const extFiles: string[] = [];
  const basicFiles: string[] = [];
  for (const f of [...files].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const base = f.name.slice(f.name.lastIndexOf("/") + 1);
    if (EXTENDED_RE.test(base)) {
      for (const r of JSON.parse(await f.text())) if (r.ts) extended.push(extendedPlay(r));
      extFiles.push(f.name);
    } else if (BASIC_PODCAST_RE.test(base)) {
      for (const r of JSON.parse(await f.text())) if (r.endTime) basic.push(basicPlay(r, "podcast"));
      basicFiles.push(f.name);
    } else if (BASIC_MUSIC_RE.test(base)) {
      for (const r of JSON.parse(await f.text())) if (r.endTime) basic.push(basicPlay(r, "music"));
      basicFiles.push(f.name);
    }
  }
  let exp: Export;
  if (extended.length) exp = { format: "extended", plays: extended, files: extFiles };
  else if (basic.length) exp = { format: "basic", plays: basic, files: basicFiles };
  else
    throw new Error(
      "No Spotify streaming history found. Expected Streaming_History_Audio_*.json (extended) " +
        "or StreamingHistory_music_*.json (account data).",
    );
  exp.plays.sort((a, b) => a.ts - b.ts); // stable, like Python's sort
  return exp;
}

// ---- local time ---------------------------------------------------------------------------

export interface LocalParts { year: number; month: string; hour: number; weekday: number }

const WD: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

/** Local calendar parts in an IANA zone. Cached per 15-minute bucket (all UTC offsets are multiples). */
export function makeLocal(tz: string): (ts: number) => LocalParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, year: "numeric", month: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short",
  });
  const cache = new Map<number, LocalParts>();
  return (ts) => {
    const b = Math.floor(ts / 900_000);
    let v = cache.get(b);
    if (!v) {
      const p: Record<string, string> = {};
      for (const part of fmt.formatToParts(b * 900_000)) p[part.type] = part.value;
      v = { year: +p.year, month: `${p.year}-${p.month}`, hour: +p.hour % 24, weekday: WD[p.weekday] };
      cache.set(b, v);
    }
    return v;
  };
}

export function filterYear(plays: Play[], year: number | null, local: (ts: number) => LocalParts): Play[] {
  return year == null ? plays : plays.filter((p) => local(p.ts).year === year);
}

export function latestYear(plays: Play[], local: (ts: number) => LocalParts): number | null {
  let y: number | null = null;
  for (const p of plays) if (p.kind === "music") y = Math.max(y ?? -Infinity, local(p.ts).year);
  return y;
}
