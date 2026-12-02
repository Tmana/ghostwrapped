/** Detection data bundle produced by `ghostwrapped build-data` (see py/ghostwrapped/detect_data.py). */

export interface LabelEntry {
  id: string; name: string; patterns: string[]; confidence: string; note: string;
  isrc_prefixes: string[]; sources: string[];
}
export interface ArtistEntry {
  name: string; category: string; note: string; producer: string | null; company: string | null;
  confidence: string; ambiguous: boolean; spotify_id: string | null; sources: string[];
}
export interface Bundle {
  ai_list_attribution: { name: string; url: string }[];
  rules: any;
  pfc_labels: LabelEntry[];
  ai_labels: LabelEntry[];
  pfc_artists: Record<string, ArtistEntry>;
  ai_sources: string[];
  ai_artists: [string, string | null, number][];
}
export interface AiEntry { name: string; spotify_id: string | null; sources: string[] }

export interface DetectionData {
  rules: any;
  pfcLabels: LabelEntry[];
  aiLabels: LabelEntry[];
  pfcArtists: Map<string, ArtistEntry>;
  aiById: Map<string, AiEntry>;
  aiByName: Map<string, AiEntry>;
  attribution: { name: string; url: string }[];
}

import { norm } from "./norm";

export function fromBundle(b: Bundle): DetectionData {
  const aiById = new Map<string, AiEntry>();
  const aiByName = new Map<string, AiEntry>();
  for (const [name, id, src] of b.ai_artists) {
    const s = b.ai_sources[src];
    const e: AiEntry = { name: name || id || "", spotify_id: id, sources: s ? [s] : [] };
    if (name && !aiByName.has(norm(name))) aiByName.set(norm(name), e);
    if (id) aiById.set(id, e);
  }
  return {
    rules: b.rules,
    pfcLabels: b.pfc_labels,
    aiLabels: b.ai_labels,
    pfcArtists: new Map(Object.entries(b.pfc_artists)),
    aiById,
    aiByName,
    attribution: b.ai_list_attribution ?? [],
  };
}
