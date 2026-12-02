export type Kind = "music" | "podcast" | "audiobook" | "unknown";
export type Tier = "confirmed" | "likely" | "possible" | "none";

export interface Play {
  ts: number; // epoch ms, UTC, when playback stopped
  ms: number;
  kind: Kind;
  track: string | null;
  artist: string | null;
  album: string | null;
  trackId: string | null; // bare Spotify track id (extended export only)
  reasonStart: string | null;
  shuffle: boolean | null;
  key: string | null;
}

export interface Export {
  format: "extended" | "basic";
  plays: Play[];
  files: string[];
}

/** Same shape as Python's TrackInfo (and the /enrich server response). */
export interface TrackInfo {
  key: string;
  title: string | null;
  artists: string[];
  spotify_artist_ids: string[];
  isrc: string | null;
  label: string | null;
  p_lines: string[];
  artist_labels: string[];
  release_date: string | null;
  duration_s: number | null;
  genres: string[];
  deezer_artist_fans: number | null;
  deezer_artist_albums: number | null;
  sources: string[];
}

export function emptyInfo(key: string, title: string | null, artist: string | null): TrackInfo {
  return {
    key, title, artists: artist ? [artist] : [], spotify_artist_ids: [], isrc: null, label: null,
    p_lines: [], artist_labels: [], release_date: null, duration_s: null, genres: [],
    deezer_artist_fans: null, deezer_artist_albums: null, sources: [],
  };
}

export interface Reason {
  signal: string;
  detail: string;
  weight: number;
  strong: boolean;
  sources: string[];
  facts: Record<string, unknown>; // structured details for human-readable explanations (explain.ts)
}

export interface Verdict {
  score: number;
  tier: Tier;
  reasons: Reason[];
}

export interface TrackScore {
  key: string;
  ai: Verdict;
  pfc: Verdict;
}

/** Fill defaults for partial TrackInfo (older cache rows, server responses). */
export function normalizeInfo(d: Partial<TrackInfo> & { key: string }): TrackInfo {
  return { ...emptyInfo(d.key, null, null), ...d } as TrackInfo;
}
