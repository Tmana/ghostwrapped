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


@dataclass
class ArtistEntry:
    name: str
    category: str  # pfc | ai
    note: str = ""
    producer: str | None = None  # real person behind the alias, when reported
    company: str | None = None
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
            "ai_artists": len(self.ai_by_name),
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
                if not name:
                    continue
                entry = ArtistEntry(
                    name=name,
                    category="ai",
                    spotify_id=(row.get("spotify_id") or "").strip() or None,
                    sources=[s for s in [(row.get("source") or "").strip()] if s],
                )
                ai_by_name.setdefault(norm(name), entry)
                if entry.spotify_id:
                    ai_by_id[entry.spotify_id] = entry

    return DetectionData(
        rules=rules,
        pfc_labels=_labels(d / "pfc_labels.yaml"),
        ai_labels=_labels(d / "ai_labels.yaml"),
        pfc_artists=pfc_artists,
        ai_by_id=ai_by_id,
        ai_by_name=ai_by_name,
    )
