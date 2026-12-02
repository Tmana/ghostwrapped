"""Catalog enrichment: turn a track key into label / ISRC / artist facts.

Sources (all cached in sqlite so repeat runs are free):
  * Deezer public API (no auth). Gives album `label`, ISRC, artist nb_fan / nb_album.
    Rate limit ~50 requests / 5 s.
  * Spotify Web API via client credentials (optional, needs SPOTIFY_CLIENT_ID/SECRET).
    Since Feb 2026 dev-mode apps get single-item lookups only and no album `label`, so
    Spotify is used for track-id -> artist ids / ISRC / album copyrights (P-line).

Only catalog identifiers are ever sent; no listening history leaves the machine.
"""

from __future__ import annotations

import base64
import json
import os
import sqlite3
import threading
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Callable

import requests

from .ingest import norm

DEEZER = "https://api.deezer.com"
SPOTIFY = "https://api.spotify.com/v1"
CACHE_TTL_S = 30 * 24 * 3600
USER_AGENT = "ghostwrapped/0.1 (+https://github.com/Tmana/ghostwrapped)"


@dataclass
class TrackInfo:
    """Everything the scorer knows about one track. All fields optional."""

    key: str
    title: str | None = None
    artists: list[str] = field(default_factory=list)
    spotify_artist_ids: list[str] = field(default_factory=list)
    isrc: str | None = None
    label: str | None = None  # Deezer album label
    p_lines: list[str] = field(default_factory=list)  # Spotify album copyrights
    artist_labels: list[str] = field(default_factory=list)  # labels on the artist's recent albums (fallback)
    release_date: str | None = None
    duration_s: int | None = None
    genres: list[str] = field(default_factory=list)
    deezer_artist_fans: int | None = None
    deezer_artist_albums: int | None = None
    sources: list[str] = field(default_factory=list)  # which lookups succeeded

    @classmethod
    def from_json(cls, d: dict) -> "TrackInfo":
        return cls(**{k: v for k, v in d.items() if k in cls.__dataclass_fields__})


class Cache:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(path, check_same_thread=False)
        self._db.execute(
            "CREATE TABLE IF NOT EXISTS kv (ns TEXT, k TEXT, v TEXT, t REAL, PRIMARY KEY (ns, k))"
        )
        self._lock = threading.Lock()

    def get(self, ns: str, k: str):
        with self._lock:
            row = self._db.execute("SELECT v, t FROM kv WHERE ns=? AND k=?", (ns, k)).fetchone()
        if row and time.time() - row[1] < CACHE_TTL_S:
            return json.loads(row[0])
        return None

    def put(self, ns: str, k: str, v) -> None:
        with self._lock:
            self._db.execute(
                "INSERT OR REPLACE INTO kv VALUES (?,?,?,?)", (ns, k, json.dumps(v), time.time())
            )
            self._db.commit()


class RateLimiter:
    """Simple sliding-window limiter shared by threads."""

    def __init__(self, n: int, per_s: float):
        self.n, self.per_s = n, per_s
        self._stamps: list[float] = []
        self._lock = threading.Lock()

    def wait(self) -> None:
        while True:
            with self._lock:
                now = time.monotonic()
                self._stamps = [t for t in self._stamps if now - t < self.per_s]
                if len(self._stamps) < self.n:
                    self._stamps.append(now)
                    return
                sleep = self.per_s - (now - self._stamps[0])
            time.sleep(max(sleep, 0.01))


class Http:
    def __init__(self, limiter: RateLimiter):
        self.s = requests.Session()
        self.s.headers["User-Agent"] = USER_AGENT
        self.limiter = limiter

    def get_json(self, url: str, params=None, headers=None, tries: int = 5):
        for attempt in range(tries):
            self.limiter.wait()
            try:
                r = self.s.get(url, params=params, headers=headers, timeout=20)
            except requests.RequestException:
                time.sleep(2**attempt)
                continue
            if r.status_code == 429:
                time.sleep(float(r.headers.get("Retry-After", 2**attempt)) + 0.5)
                continue
            if r.status_code >= 500:
                time.sleep(2**attempt)
                continue
            if r.status_code == 404:
                return None
            r.raise_for_status()
            try:
                data = r.json()
            except ValueError:  # Deezer occasionally returns an empty 200 body
                time.sleep(2**attempt)
                continue
            # Deezer reports quota errors in-band with HTTP 200
            if isinstance(data, dict) and isinstance(data.get("error"), dict):
                if data["error"].get("code") == 4:  # quota
                    time.sleep(2**attempt)
                    continue
                return None
            return data
        return None


class Deezer:
    def __init__(self, cache: Cache):
        self.cache = cache
        self.http = Http(RateLimiter(45, 5.0))

    def _cached(self, ns: str, k: str, url: str, params=None):
        hit = self.cache.get(ns, k)
        if hit is not None:
            return hit or None
        data = self.http.get_json(url, params)
        self.cache.put(ns, k, data or {})
        return data

    def track_by_isrc(self, isrc: str):
        return self._cached("dz_isrc", isrc, f"{DEEZER}/track/isrc:{isrc}")

    def track(self, tid: int):
        return self._cached("dz_track", str(tid), f"{DEEZER}/track/{tid}")

    def album(self, aid: int):
        return self._cached("dz_album", str(aid), f"{DEEZER}/album/{aid}")

    def artist(self, aid: int):
        return self._cached("dz_artist", str(aid), f"{DEEZER}/artist/{aid}")

    def search(self, artist: str, title: str):
        """Best hit for artist+title. Deezer's advanced `artist:"x" track:"y"` syntax returns
        nothing as of late 2026, so use a plain query and match names strictly."""
        k = f"{norm(artist)}\x1f{norm(title)}"
        data = self._cached("dz_search2", k, f"{DEEZER}/search", {"q": f"{artist} {title}", "limit": 10})
        want_a, want_t = norm(artist), norm(title)
        best, best_rank = None, 0
        for h in (data or {}).get("data") or []:
            if norm((h.get("artist") or {}).get("name", "")) != want_a:
                continue
            got_t = norm(h.get("title", ""))
            rank = 3 if got_t == want_t else 2 if norm(h.get("title_short", "")) == want_t else (
                1 if got_t.startswith(want_t) or want_t.startswith(got_t) else 0)
            if rank > best_rank:
                best, best_rank = h, rank
        return best


    def artist_exact(self, name: str):
        k = norm(name)
        data = self._cached("dz_artist_search", k, f"{DEEZER}/search/artist", {"q": name, "limit": 10})
        hits = [h for h in (data or {}).get("data") or [] if norm(h.get("name", "")) == k]
        # several exact namesakes: take the one with the most fans, like the user most likely heard
        return max(hits, key=lambda h: h.get("nb_fan") or 0) if hits else None

    def artist_albums(self, aid: int, limit: int = 3):
        data = self._cached("dz_artist_albums", f"{aid}:{limit}", f"{DEEZER}/artist/{aid}/albums", {"limit": limit})
        return (data or {}).get("data") or []


class Spotify:
    def __init__(self, cache: Cache, client_id: str, client_secret: str):
        self.cache = cache
        self.http = Http(RateLimiter(8, 1.0))
        self._cid, self._secret = client_id, client_secret
        self._token: str | None = None
        self._exp = 0.0
        self._lock = threading.Lock()

    @classmethod
    def from_env(cls, cache: Cache) -> "Spotify | None":
        cid, sec = os.environ.get("SPOTIFY_CLIENT_ID"), os.environ.get("SPOTIFY_CLIENT_SECRET")
        return cls(cache, cid, sec) if cid and sec else None

    def _auth(self) -> dict:
        with self._lock:
            if not self._token or time.time() > self._exp - 60:
                basic = base64.b64encode(f"{self._cid}:{self._secret}".encode()).decode()
                r = requests.post(
                    "https://accounts.spotify.com/api/token",
                    data={"grant_type": "client_credentials"},
                    headers={"Authorization": f"Basic {basic}"},
                    timeout=20,
                )
                r.raise_for_status()
                j = r.json()
                self._token, self._exp = j["access_token"], time.time() + j["expires_in"]
            return {"Authorization": f"Bearer {self._token}"}

    def _cached(self, ns: str, k: str, url: str, params=None):
        hit = self.cache.get(ns, k)
        if hit is not None:
            return hit or None
        data = self.http.get_json(url, params, headers=self._auth())
        self.cache.put(ns, k, data or {})
        return data

    def track(self, tid: str):
        return self._cached("sp_track", tid, f"{SPOTIFY}/tracks/{tid}")

    def album(self, aid: str):
        return self._cached("sp_album", aid, f"{SPOTIFY}/albums/{aid}")

    def artist(self, aid: str):
        return self._cached("sp_artist", aid, f"{SPOTIFY}/artists/{aid}")


def default_cache_path() -> Path:
    base = os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")
    return Path(base) / "ghostwrapped" / "cache.sqlite"


class Enricher:
    def __init__(self, cache: Cache | None = None, use_spotify: bool = True):
        self.cache = cache or Cache(default_cache_path())
        self.deezer = Deezer(self.cache)
        self.spotify = Spotify.from_env(self.cache) if use_spotify else None

    def enrich_one(
        self, key: str, artist: str | None, title: str | None, track_id: str | None, artist_id: str | None = None
    ) -> TrackInfo:
        info = TrackInfo(key=key, title=title, artists=[artist] if artist else [])
        if track_id and self.spotify:
            self._from_spotify(info, track_id)
        if artist_id and self.spotify:
            a = self.spotify.artist(artist_id)
            if a:
                info.sources.append("spotify")
                info.artists, info.spotify_artist_ids, info.genres = [a["name"]], [artist_id], a.get("genres") or []
        # artist-only checks (artist link or typed name): artist-level facts only
        artist = artist or (info.artists[0] if info.artists else None)
        title = title or info.title
        if not track_id and not title:
            if artist:
                self._from_deezer_artist(info, artist)
            return info
        dz = None
        if info.isrc:
            dz = self.deezer.track_by_isrc(info.isrc)
        if not dz and artist and title:
            dz = self.deezer.search(artist, title)  # search hits carry isrc, album and artist ids
        if dz:
            self._from_deezer(info, dz)
        elif artist:
            self._from_deezer_artist(info, artist)
        return info

    def _from_deezer_artist(self, info: TrackInfo, artist: str) -> None:
        """Track not found (e.g. a cover drowned out by the original): fall back to artist-level facts."""
        hit = self.deezer.artist_exact(artist)
        if not hit:
            return
        info.sources.append("deezer-artist")
        info.deezer_artist_fans = hit.get("nb_fan")
        info.deezer_artist_albums = hit.get("nb_album")
        labels: list[str] = []
        for alb in self.deezer.artist_albums(hit["id"]):
            a = self.deezer.album(alb["id"])
            if a and a.get("label") and a["label"] not in labels:
                labels.append(a["label"])
        info.artist_labels = labels

    def _from_spotify(self, info: TrackInfo, track_id: str) -> None:
        t = self.spotify.track(track_id)
        if not t:
            return
        info.sources.append("spotify")
        info.spotify_artist_ids = [a["id"] for a in t.get("artists", []) if a.get("id")]
        info.artists = [a["name"] for a in t.get("artists", [])] or info.artists
        info.title = info.title or t.get("name")  # pasted links carry only the id
        info.isrc = (t.get("external_ids") or {}).get("isrc")
        info.duration_s = (t.get("duration_ms") or 0) // 1000 or None
        album = t.get("album") or {}
        info.release_date = album.get("release_date")
        if album.get("id"):
            a = self.spotify.album(album["id"])
            if a:
                info.p_lines = [c["text"] for c in a.get("copyrights", []) if c.get("text")]
                if a.get("label"):  # absent for dev-mode apps since Feb 2026
                    info.label = a["label"]

    def _from_deezer(self, info: TrackInfo, t: dict) -> None:
        info.sources.append("deezer")
        info.isrc = info.isrc or t.get("isrc")
        info.duration_s = info.duration_s or t.get("duration")
        info.release_date = info.release_date or t.get("release_date")
        if not info.artists and t.get("artist"):
            info.artists = [t["artist"]["name"]]
        info.title = info.title or t.get("title")
        alb = (t.get("album") or {}).get("id")
        if alb:
            a = self.deezer.album(alb)
            if a:
                info.label = info.label or a.get("label")
                info.release_date = info.release_date or a.get("release_date")
                info.genres = [g["name"] for g in (a.get("genres") or {}).get("data", [])]
        art = (t.get("artist") or {}).get("id")
        if art:
            ar = self.deezer.artist(art)
            if ar:
                info.deezer_artist_fans = ar.get("nb_fan")
                info.deezer_artist_albums = ar.get("nb_album")

    def enrich_many(
        self,
        items: list[tuple],
        workers: int = 6,
        progress: Callable[[int, int], None] | None = None,
    ) -> dict[str, TrackInfo]:
        """items: (key, artist, title, spotify_track_id[, spotify_artist_id])."""
        from concurrent.futures import ThreadPoolExecutor, as_completed

        out: dict[str, TrackInfo] = {}
        with ThreadPoolExecutor(workers) as pool:
            futs = {pool.submit(self.enrich_one, *it): it[0] for it in items}
            for i, f in enumerate(as_completed(futs), 1):
                key = futs[f]
                try:
                    out[key] = f.result()
                except Exception as e:  # one bad lookup must not kill a 5k-track run
                    out[key] = TrackInfo(key=key, sources=[f"error:{type(e).__name__}"])
                if progress:
                    progress(i, len(items))
        return out


def to_jsonable(infos: dict[str, TrackInfo]) -> dict[str, dict]:
    return {k: asdict(v) for k, v in infos.items()}
