"""Load the curated detection data in /data (shared with the web app)."""

from __future__ import annotations

import csv
import json
import os
from dataclasses import dataclass, field
from pathlib import Path

import yaml

from .ingest import norm


def data_dir() -> Path:
    env = os.environ.get("GHOSTWRAPPED_DATA")
    return Path(env) if env else Path(__file__).resolve().parents[2] / "data"


@dataclass
class LabelEntry:
    id: str
    name: str
    patterns: list[str]  # normalised substrings matched against label / P-line
    confidence: str  # high | medium
    note: str = ""
    isrc_prefixes: list[str] = field(default_factory=list)  # e.g. "SE5Q5" (country + registrant)
    sources: list[str] = field(default_factory=list)
    discogs_label_ids: list[int] = field(default_factory=list)
    musicbrainz_label_ids: list[str] = field(default_factory=list)


@dataclass
class ArtistEntry:
    name: str
    category: str  # pfc | ai
    note: str = ""
    producer: str | None = None  # real person behind the alias, when reported
    company: str | None = None
    confidence: str = "high"  # high | medium (alleged)
    ambiguous: bool = False  # name shared with unrelated acts: needs corroboration
    spotify_id: str | None = None
    sources: list[str] = field(default_factory=list)


@dataclass
class DetectionData:
    rules: dict
    pfc_labels: list[LabelEntry]
    ai_labels: list[LabelEntry]
    pfc_artists: dict[str, ArtistEntry]  # norm(name) -> entry
    ai_by_id: dict[str, ArtistEntry]
    ai_by_name: dict[str, ArtistEntry]

    def summary(self) -> dict:
        return {
            "pfc_labels": len(self.pfc_labels),
            "pfc_artists": len(self.pfc_artists),
            "ai_artists": len(self.ai_by_id) or len(self.ai_by_name),
            "ai_labels": len(self.ai_labels),
        }


def _labels(path: Path) -> list[LabelEntry]:
    if not path.exists():
        return []
    out = []
    for e in yaml.safe_load(path.read_text()) or []:
        e["patterns"] = [norm(p) for p in e.get("patterns") or [e["name"]]]
        e["isrc_prefixes"] = [p.upper().replace("-", "") for p in e.get("isrc_prefixes") or []]
        out.append(LabelEntry(**e))
    return out


def load(path: Path | None = None) -> DetectionData:
    d = path or data_dir()
    rules = json.loads((d / "rules.json").read_text())

    pfc_artists: dict[str, ArtistEntry] = {}
    p = d / "pfc_artists.yaml"
    if p.exists():
        for e in yaml.safe_load(p.read_text()) or []:
            pfc_artists[norm(e["name"])] = ArtistEntry(category="pfc", **e)

    ai_by_id: dict[str, ArtistEntry] = {}
    ai_by_name: dict[str, ArtistEntry] = {}
    p = d / "ai_artists.csv"
    if p.exists():
        with p.open(newline="", encoding="utf-8") as f:
            for row in csv.DictReader(f):
                name = (row.get("name") or "").strip()
                sid = (row.get("spotify_id") or "").strip() or None
                if not (name or sid):
                    continue
                entry = ArtistEntry(
                    name=name or sid,
                    category="ai",
                    spotify_id=sid,
                    sources=[s for s in [(row.get("source") or "").strip()] if s],
                )
                if name:  # id-only rows (e.g. from URL lists) can't be name-matched
                    ai_by_name.setdefault(norm(name), entry)
                if sid:
                    ai_by_id[sid] = entry

    return DetectionData(
        rules=rules,
        pfc_labels=_labels(d / "pfc_labels.yaml"),
        ai_labels=_labels(d / "ai_labels.yaml"),
        pfc_artists=pfc_artists,
        ai_by_id=ai_by_id,
        ai_by_name=ai_by_name,
    )


def to_bundle(dd: DetectionData) -> dict:
    """Pre-normalised JSON form consumed by the web app (web/src/detect.ts)."""
    from dataclasses import asdict

    from .curate.ai_list import ATTRIBUTION

    sources: list[str] = []
    rows: list[list] = []
    seen: set[int] = set()
    for e in [*dd.ai_by_id.values(), *dd.ai_by_name.values()]:
        if id(e) in seen:
            continue
        seen.add(id(e))
        src = e.sources[0] if e.sources else ""
        if src not in sources:
            sources.append(src)
        rows.append([e.name if e.name != e.spotify_id else "", e.spotify_id, sources.index(src)])
    return {
        "ai_list_attribution": ATTRIBUTION,
        "rules": dd.rules,
        "pfc_labels": [asdict(e) for e in dd.pfc_labels],
        "ai_labels": [asdict(e) for e in dd.ai_labels],
        "pfc_artists": {k: asdict(v) for k, v in dd.pfc_artists.items()},
        # Compact: [name, spotify_id, source_index]; the web app rebuilds the two indexes.
        "ai_sources": sources,
        "ai_artists": rows,
    }
