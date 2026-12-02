/**
 * Pasted Spotify track lists (Ctrl+A, Ctrl+C in a playlist, Liked Songs, Discover Weekly…).
 * The desktop app copies one https://open.spotify.com/track/<id> link per line; we also accept
 * spotify:track:<id> URIs, and use names from the clipboard's HTML flavour when present.
 */

export interface PastedTrack { id: string; artist: string | null; title: string | null }

export interface ParsedPaste {
  tracks: PastedTrack[]; // unique, in paste order
  duplicates: number;
  /** Links we can't expand without an API login: playlist/album/artist pages. */
  containers: { kind: string; id: string }[];
  /** Episodes and other things we skip. */
  ignored: number;
}

const ID = "([A-Za-z0-9]{22})";
const LINK_RE = new RegExp(
  String.raw`(?:https?://open\.spotify\.com/(?:intl-[a-z]{2}(?:-[a-z]{2})?/)?(?:embed/)?|spotify:)(track|playlist|album|artist|episode|show|collection)[/:]${ID}?`,
  "gi",
);

export function parsePaste(text: string, html?: string): ParsedPaste {
  const names = html ? namesFromHtml(html) : new Map<string, { artist: string | null; title: string | null }>();
  const seen = new Set<string>();
  const out: ParsedPaste = { tracks: [], duplicates: 0, containers: [], ignored: 0 };
  for (const m of text.matchAll(LINK_RE)) {
    const kind = m[1].toLowerCase();
    const id = m[2];
    if (kind === "track" && id) {
      if (seen.has(id)) { out.duplicates++; continue; }
      seen.add(id);
      const n = names.get(id);
      out.tracks.push({ id, artist: n?.artist ?? null, title: n?.title ?? null });
    } else if (["playlist", "album", "artist", "collection"].includes(kind)) {
      out.containers.push({ kind, id: id ?? "" });
    } else {
      out.ignored++;
    }
  }
  return out;
}

/** Some clipboard sources put `<a href=".../track/ID">Title</a>` (sometimes "Title – Artist") in text/html. */
function namesFromHtml(html: string): Map<string, { artist: string | null; title: string | null }> {
  const out = new Map<string, { artist: string | null; title: string | null }>();
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const a of doc.querySelectorAll("a[href]")) {
    const m = a.getAttribute("href")!.match(/track[/:]([A-Za-z0-9]{22})/);
    const label = a.textContent?.trim();
    if (!m || !label || /^https?:/.test(label)) continue;
    const parts = label.split(/\s+[–—-]\s+/);
    out.set(m[1], parts.length === 2 ? { title: parts[0], artist: parts[1] } : { title: label, artist: null });
  }
  return out;
}

/** Deterministic sample (seeded shuffle) so a re-run gives the same answer. */
export function sample<T>(items: T[], n: number, seed = 1): T[] {
  if (items.length <= n) return items;
  const a = [...items];
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}

/** 95% margin of error (percentage points) for a proportion from a sample of n out of N. */
export function marginOfError(pct: number, n: number, N: number): number {
  if (n >= N || n < 2) return 0;
  const p = pct / 100;
  const fpc = Math.sqrt((N - n) / (N - 1));
  return Math.round(1.96 * Math.sqrt((p * (1 - p)) / n) * fpc * 1000) / 10;
}
