"""Artists released on stock-music supplier labels, from the Discogs monthly data dumps (CC0).

    ghostwrapped curate discogs --releases discogs_YYYYMMDD_releases.xml.gz [--artists ..._artists.xml.gz]

Streams the dumps (no full load into memory), keeps releases whose label id is listed under
`discogs_label_ids` in data/pfc_labels.yaml, and writes data/explore/discogs_suppliers.json:
per label, every credited artist name with release counts and years. With the artists dump it also
records Discogs' "real name" and alias links for those artists, which is how pseudonyms such as
Johan Röhr's are recorded. Only facts derived from the dump are stored, never the dump itself.
"""

from __future__ import annotations

import gzip
import json
import re
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

from .. import detect_data

DISCOGS_ARTIST = "https://www.discogs.com/artist/{}"
DISCOGS_LABEL = "https://www.discogs.com/label/{}"
NUM_SUFFIX = re.compile(r" \(\d+\)$")  # Discogs disambiguates namesakes as "Name (2)"
SKIP = {"Various", "Unknown Artist", "No Artist", "Traditional"}


def _labels() -> dict[int, tuple[str, str]]:
    """discogs label id -> (our label entry id, display name)."""
    out = {}
    for e in detect_data.load().pfc_labels:
        for i in e.discogs_label_ids:
            out[int(i)] = (e.id, e.name)
    return out


def scan_releases(path: Path, log=print) -> dict:
    wanted = _labels()
    artists: dict[str, dict[int, dict]] = defaultdict(dict)  # label entry -> artist id -> stats
    n = kept = 0
    with gzip.open(path) as f:
        for _, el in ET.iterparse(f, events=("end",)):
            if el.tag != "release":
                continue
            n += 1
            hits = {wanted[int(l.get("id"))] for l in el.findall("labels/label")
                    if (l.get("id") or "").isdigit() and int(l.get("id")) in wanted}
            if hits:
                kept += 1
                year = (el.findtext("released") or "")[:4]
                for a in el.findall("artists/artist"):
                    aid, name = a.findtext("id"), (a.findtext("name") or "").strip()
                    if not aid or not aid.isdigit() or not name or name in SKIP:
                        continue
                    for entry, _ in hits:
                        s = artists[entry].setdefault(int(aid), {"discogs_id": int(aid), "name": NUM_SUFFIX.sub("", name),
                                                                "releases": 0, "years": set()})
                        s["releases"] += 1
                        if year.isdigit():
                            s["years"].add(int(year))
            el.clear()
            if n % 2_000_000 == 0:
                log(f"  {n:,} releases scanned, {kept:,} on supplier labels")
    log(f"{n:,} releases scanned, {kept:,} on supplier labels")
    return {entry: {aid: {**s, "years": sorted(s["years"])} for aid, s in a.items()} for entry, a in artists.items()}


def scan_artists(path: Path, ids: set[int], log=print) -> dict[int, dict]:
    """Real name and alias links for the given Discogs artist ids."""
    out: dict[int, dict] = {}
    with gzip.open(path) as f:
        for _, el in ET.iterparse(f, events=("end",)):
            if el.tag != "artist":
                continue
            aid = el.findtext("id")
            if aid and aid.isdigit() and int(aid) in ids:
                out[int(aid)] = {
                    "realname": (el.findtext("realname") or "").strip() or None,
                    "aliases": [(int(a.get("id")), NUM_SUFFIX.sub("", a.text or "")) for a in el.findall("aliases/name")
                                if (a.get("id") or "").isdigit()],
                }
            el.clear()
    log(f"artist details for {len(out):,} of {len(ids):,} artists")
    return out


def build(releases: Path, artists: Path | None = None, out: Path | None = None, log=print) -> dict:
    found = scan_releases(releases, log)
    details = scan_artists(artists, {aid for a in found.values() for aid in a}, log) if artists else {}
    names = {e.id: e.name for e in detect_data.load().pfc_labels}
    result = {"source": "Discogs monthly data dump (CC0)", "dump": releases.name, "labels": {}}
    for entry, a in sorted(found.items()):
        rows = sorted(a.values(), key=lambda s: -s["releases"])
        for r in rows:
            d = details.get(r["discogs_id"])
            if d:
                r["realname"] = d["realname"]
                r["aliases"] = [name for _, name in d["aliases"]][:20]
            r["url"] = DISCOGS_ARTIST.format(r["discogs_id"])
        result["labels"][entry] = {"name": names.get(entry, entry), "artists": rows}
    out = out or detect_data.data_dir() / "explore" / "discogs_suppliers.json"
    out.write_text(json.dumps(result, ensure_ascii=False, indent=1))
    return {k: len(v["artists"]) for k, v in result["labels"].items()}
