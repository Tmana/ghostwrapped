"""Parse Spotify privacy exports into a flat list of plays.

Supports:
  * Extended streaming history: Streaming_History_Audio_*.json (and the older endsong_*.json)
  * Basic account data: StreamingHistory_music_*.json, StreamingHistory_podcast_*.json,
    and the older mixed StreamingHistory<N>.json

Input may be the export .zip or an extracted folder. Unknown keys are ignored and rows
with missing metadata are kept (as kind="unknown") so totals still add up.
"""

from __future__ import annotations

import json
import re
import unicodedata
import zipfile
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable, Iterator

EXTENDED_RE = re.compile(r"(Streaming_History_Audio_.*|endsong_\d+)\.json$", re.I)
BASIC_MUSIC_RE = re.compile(r"StreamingHistory(_music_\d+|\d+)\.json$", re.I)
BASIC_PODCAST_RE = re.compile(r"StreamingHistory_podcast_\d+\.json$", re.I)


@dataclass(slots=True)
class Play:
    ts: datetime  # UTC, when playback stopped
    ms_played: int
    kind: str  # music | podcast | audiobook | unknown
    track: str | None = None
    artist: str | None = None
    album: str | None = None
    track_id: str | None = None  # bare Spotify track id, extended export only
    reason_start: str | None = None
    reason_end: str | None = None
    shuffle: bool | None = None
    skipped: bool | None = None
    platform: str | None = None

    @property
    def key(self) -> str | None:
        """Stable per-track key: Spotify id when known, else normalised artist+title."""
        if self.track_id:
            return f"spotify:{self.track_id}"
        if self.track and self.artist:
            return f"name:{norm(self.artist)}\x1f{norm(self.track)}"
        return None


@dataclass
class Export:
    format: str  # extended | basic
    plays: list[Play] = field(default_factory=list)
    files: list[str] = field(default_factory=list)


def norm(s: str) -> str:
    """Case/accent/punctuation-insensitive form used for name matching."""
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    s = re.sub(r"[^a-z0-9]+", " ", s.lower())
    return " ".join(s.split())


def _iter_json_files(path: Path) -> Iterator[tuple[str, bytes]]:
    if path.is_file() and zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as zf:
            for info in zf.infolist():
                if info.filename.lower().endswith(".json") and "__macosx" not in info.filename.lower():
                    yield info.filename, zf.read(info)
    elif path.is_dir():
        for p in sorted(path.rglob("*.json")):
            yield str(p.relative_to(path)), p.read_bytes()
    elif path.is_file():
        yield path.name, path.read_bytes()
    else:
        raise FileNotFoundError(path)


def _parse_ts(value: str) -> datetime:
    # Extended: "2024-03-01T12:34:56Z"; basic: "2024-03-01 12:34"
    v = value.replace("Z", "+00:00")
    if "T" not in v:
        v = v.replace(" ", "T")
    dt = datetime.fromisoformat(v)
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def _extended_play(row: dict) -> Play:
    uri = row.get("spotify_track_uri")
    if uri:
        kind = "music"
    elif row.get("spotify_episode_uri"):
        kind = "podcast"
    elif row.get("audiobook_uri") or row.get("audiobook_title"):
        kind = "audiobook"
    else:
        kind = "unknown"
    return Play(
        ts=_parse_ts(row["ts"]),
        ms_played=int(row.get("ms_played") or 0),
        kind=kind,
        track=row.get("master_metadata_track_name") or row.get("episode_name"),
        artist=row.get("master_metadata_album_artist_name") or row.get("episode_show_name"),
        album=row.get("master_metadata_album_album_name"),
        track_id=uri.rsplit(":", 1)[-1] if uri else None,
        reason_start=row.get("reason_start"),
        reason_end=row.get("reason_end"),
        shuffle=row.get("shuffle"),
        skipped=row.get("skipped"),
        platform=row.get("platform"),
    )


def _basic_play(row: dict, kind: str) -> Play:
    if kind == "podcast":
        track, artist = row.get("episodeName"), row.get("podcastName")
    else:
        track, artist = row.get("trackName"), row.get("artistName")
    return Play(
        ts=_parse_ts(row["endTime"]),
        ms_played=int(row.get("msPlayed") or 0),
        kind=kind if (track and artist) else "unknown",
        track=track,
        artist=artist,
    )


def load_export(path: str | Path) -> Export:
    """Load an export. Extended history wins when both formats are present."""
    extended: list[Play] = []
    basic: list[Play] = []
    ext_files: list[str] = []
    basic_files: list[str] = []
    for name, raw in _iter_json_files(Path(path)):
        base = name.rsplit("/", 1)[-1]
        if EXTENDED_RE.search(base):
            rows = json.loads(raw)
            extended.extend(_extended_play(r) for r in rows if r.get("ts"))
            ext_files.append(name)
        elif BASIC_PODCAST_RE.search(base):
            rows = json.loads(raw)
            basic.extend(_basic_play(r, "podcast") for r in rows if r.get("endTime"))
            basic_files.append(name)
        elif BASIC_MUSIC_RE.search(base):
            rows = json.loads(raw)
            basic.extend(_basic_play(r, "music") for r in rows if r.get("endTime"))
            basic_files.append(name)
    if extended:
        exp = Export("extended", extended, ext_files)
    elif basic:
        exp = Export("basic", basic, basic_files)
    else:
        raise ValueError(
            f"No Spotify streaming history found in {path}. Expected Streaming_History_Audio_*.json "
            "(extended) or StreamingHistory_music_*.json (account data)."
        )
    exp.plays.sort(key=lambda p: p.ts)
    return exp


def filter_year(plays: Iterable[Play], year: int | None, tz) -> list[Play]:
    if year is None:
        return list(plays)
    return [p for p in plays if p.ts.astimezone(tz).year == year]


def latest_year(plays: list[Play], tz) -> int | None:
    music = [p for p in plays if p.kind == "music"]
    return max(p.ts.astimezone(tz).year for p in music) if music else None
