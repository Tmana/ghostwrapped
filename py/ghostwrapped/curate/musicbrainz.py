"""Artists released on stock-music supplier labels, from MusicBrainz (core data CC0).

    ghostwrapped curate-musicbrainz

Browses releases by the label MBIDs in data/pfc_labels.yaml (`musicbrainz_label_ids`), collects the
credited artists, and looks up each artist's Spotify link where MusicBrainz has one, so those
artists can be measured and verified with exact Spotify ids. Follows MusicBrainz's rate limit
(1 request/second, identifying User-Agent). Writes data/explore/musicbrainz_suppliers.json.
"""

from __future__ import annotations

import json
import time
from pathlib import Path

import requests

from .. import detect_data

API = "https://musicbrainz.org/ws/2"
UA = "ghostwrapped/0.1 (+https://github.com/Tmana/ghostwrapped)"
SKIP = {"89ad4ac3-39f7-470e-963a-56509c546377"}  # "Various Artists"


class MB:
    def __init__(self):
        self.s = requests.Session()
        self.s.headers["User-Agent"] = UA
        self.last = 0.0

    def get(self, path: str, **params) -> dict:
        for attempt in range(4):
            wait = self.last + 1.05 - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            self.last = time.monotonic()
            try:
                r = self.s.get(f"{API}/{path}", params={**params, "fmt": "json"}, timeout=30)
            except requests.RequestException:
                time.sleep(2 ** attempt)
                continue
            if r.status_code == 503:  # rate limited
                time.sleep(2 ** attempt)
                continue
            r.raise_for_status()
            return r.json()
        return {}


def build(out: Path | None = None, log=print) -> dict:
    mb = MB()
    artists: dict[str, dict] = {}
    for e in detect_data.load().pfc_labels:
        for lid in e.musicbrainz_label_ids:
            offset, total = 0, None
            while total is None or offset < total:
                d = mb.get("release", label=lid, inc="artist-credits", limit=100, offset=offset)
                total = d.get("release-count", 0)
                rels = d.get("releases") or []
                if not rels:
                    break
                for rel in rels:
                    year = (rel.get("date") or "")[:4]
                    for credit in rel.get("artist-credit") or []:
                        a = credit.get("artist") or {}
                        if not a.get("id") or a["id"] in SKIP:
                            continue
                        s = artists.setdefault(a["id"], {"mbid": a["id"], "name": a.get("name"), "labels": [], "releases": 0, "years": set()})
                        s["releases"] += 1
                        if e.name not in s["labels"]:
                            s["labels"].append(e.name)
                        if year.isdigit():
                            s["years"].add(int(year))
                offset += len(rels)
            log(f"  {e.name}: {total} releases (label {lid})")
    log(f"{len(artists)} artists; looking up Spotify links")
    for i, a in enumerate(artists.values(), 1):
        d = mb.get(f"artist/{a['mbid']}", inc="url-rels")
        sp = [r["url"]["resource"] for r in d.get("relations") or []
              if "open.spotify.com/artist/" in (r.get("url") or {}).get("resource", "")]
        a["spotify_id"] = sp[0].rstrip("/").rsplit("/", 1)[-1].split("?")[0] if sp else None
        a["years"] = sorted(a["years"])
        a["url"] = f"https://musicbrainz.org/artist/{a['mbid']}"
        if i % 100 == 0:
            log(f"  {i}/{len(artists)} artists checked")
    result = {"source": "MusicBrainz (core data CC0)", "artists": sorted(artists.values(), key=lambda a: -a["releases"])}
    out = out or detect_data.data_dir() / "explore" / "musicbrainz_suppliers.json"
    out.write_text(json.dumps(result, ensure_ascii=False, indent=1))
    return {"artists": len(artists), "with_spotify_id": sum(1 for a in artists.values() if a["spotify_id"])}
