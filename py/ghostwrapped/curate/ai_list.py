"""Rebuild data/ai_artists.csv from community AI-artist lists.

The output is generated, not committed: the upstream lists mix licences
(CennoxX: MIT, but it imports loved.music + Soul Over AI under CC BY 4.0 and
eye-wave's list under GPL-3.0). Attribution for all of them is shown on the
methodology card; see ATTRIBUTION below.
"""

from __future__ import annotations

import csv
import io
from pathlib import Path

import requests

CENNOXX = "https://raw.githubusercontent.com/CennoxX/spotify-ai-blocker/main/SpotifyAiArtists.csv"
CENNOXX_REPO = "https://github.com/CennoxX/spotify-ai-blocker"
EYEWAVE = "https://raw.githubusercontent.com/eye-wave/spotify-ai-blocklist/main/ai-list.txt"
EYEWAVE_REPO = "https://github.com/eye-wave/spotify-ai-blocklist"

ATTRIBUTION = [
    {"name": "spotify-ai-blocker by CennoxX (MIT)", "url": CENNOXX_REPO},
    {"name": "loved.music AI Artists (CC BY 4.0)", "url": "https://loved.music"},
    {"name": "Soul Over AI / Zoundhub (CC BY 4.0)", "url": "https://souloverai.com"},
    {"name": "spotify-ai-blocklist by eye-wave (GPL-3.0)", "url": EYEWAVE_REPO},
]


def fetch_cennoxx() -> list[tuple[str, str]]:
    r = requests.get(CENNOXX, timeout=60)
    r.raise_for_status()
    rows = csv.DictReader(io.StringIO(r.text))
    return [((row.get("artist") or "").strip(), (row.get("id") or "").strip()) for row in rows]


def fetch_eyewave_ids() -> list[str]:
    r = requests.get(EYEWAVE, timeout=60)
    r.raise_for_status()
    return [ln.rstrip("/").rsplit("/", 1)[-1] for ln in r.text.split() if "/artist/" in ln]


def refresh(out: Path) -> int:
    seen: set[str] = set()
    rows: list[tuple[str, str, str]] = []
    for name, sid in fetch_cennoxx():
        if (name or sid) and (sid or name) not in seen:
            seen.add(sid or name)
            rows.append((name, sid, CENNOXX_REPO))
    for sid in fetch_eyewave_ids():
        if sid not in seen:
            seen.add(sid)
            rows.append(("", sid, EYEWAVE_REPO))
    with out.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["name", "spotify_id", "source"])
        w.writerows(rows)
    return len(rows)
