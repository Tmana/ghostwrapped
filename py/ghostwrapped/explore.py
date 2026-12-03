"""Weekly "Explore" data: ghost and AI artists by the numbers, for the site's charts.

    ghostwrapped explore collect   # weekly, network: snapshot + append histories (data/explore/)
    ghostwrapped explore build     # every deploy, offline: data/explore/* -> web/public/explore.json

Sources:
  * Spotify mood playlists (data/warm.yaml), read via the lookup API's /expand, each track looked
    up and scored exactly as on the site -> ghost/AI share per playlist, flagged artists with
    their Spotify artist ids.
  * Monthly listeners from each artist's public Spotify page (fetched gently, ~1/s, for the
    tracked set only). Spotify's API no longer returns followers or popularity.
  * Deezer fans and release dates from Deezer's public API.
  * Growth of the community AI-artist list from its git history.
  * Deezer's published AI share of uploads (data/explore/deezer_ai_share.yaml).
"""

from __future__ import annotations

import base64
import csv
import json
import random
import re
import time
from collections import Counter, defaultdict
from datetime import date, datetime, timezone
from pathlib import Path

import requests
import yaml

from . import detect_data
from .curate.ai_list import CENNOXX_REPO
from .curate.warm import enrich_remote, expand_playlist, session_for
from .enrich import Cache, Deezer, TrackInfo, default_cache_path
from .ingest import norm
from .score import score_track

LISTENERS_RE = re.compile(r"Artist · ([\d.,]+)\s*([KMB]?) monthly listeners")
HIT = ("confirmed", "likely")
AI_SAMPLE = 250  # random AI-listed artists measured each week (on top of last week's top 100)
AI_KEEP_TOP = 100


def explore_dir() -> Path:
    return detect_data.data_dir() / "explore"


def parse_count(num: str, suffix: str) -> int:
    v = float(num.replace(",", ""))
    return int(round(v * {"": 1, "K": 1e3, "M": 1e6, "B": 1e9}[suffix]))


INITIAL_STATE_RE = re.compile(r'id="initialState"[^>]*>([^<]+)<')


class SpotifyPages:
    """Public artist pages: exact monthly listeners and followers, plus "fans also like" artists.
    Polite: one request a second."""

    def __init__(self, session: requests.Session, per_s: float = 1.0):
        self.s, self.gap, self.last = session, 1.0 / per_s, 0.0

    def _get(self, artist_id: str) -> str | None:
        wait = self.last + self.gap - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        self.last = time.monotonic()
        try:
            r = self.s.get(f"https://open.spotify.com/artist/{artist_id}", timeout=30)
        except requests.RequestException:
            return None
        if r.status_code == 429:
            time.sleep(30)
            return None
        return r.text if r.ok else None

    def profile(self, artist_id: str) -> dict | None:
        """{name, monthly_listeners, followers, related: [(id, name)]}; None if the page is unavailable."""
        html = self._get(artist_id)
        if html is None:
            return None
        out: dict = {"monthly_listeners": None, "followers": None, "related": [], "name": None}
        m = INITIAL_STATE_RE.search(html)
        if m:
            try:
                state = json.loads(base64.b64decode(m.group(1)).decode())
                a = state["entities"]["items"][f"spotify:artist:{artist_id}"]
                stats = a.get("stats") or {}
                out["monthly_listeners"] = stats.get("monthlyListeners")
                out["followers"] = stats.get("followers")
                out["name"] = (a.get("profile") or {}).get("name")
                out["related"] = [(i["uri"].rsplit(":", 1)[-1], i["profile"]["name"])
                                  for i in ((a.get("relatedContent") or {}).get("relatedArtists") or {}).get("items", [])
                                  if i.get("uri", "").startswith("spotify:artist:")]
            except (ValueError, KeyError, TypeError):
                pass
        if out["monthly_listeners"] is None:  # fall back to the rounded figure in the page description
            m = LISTENERS_RE.search(html)
            out["monthly_listeners"] = parse_count(*m.groups()) if m else None
        return out

    def monthly_listeners(self, artist_id: str) -> int | None:
        p = self.profile(artist_id)
        return p["monthly_listeners"] if p else None


COMPANY_RE = re.compile(r"^(?:Released via|Artist also releases via) (.+?) \(")
ALIAS_RE = re.compile(r"reported as a pseudonym of (.+)$")


def company_of(evidence: str | None) -> str:
    """Which company/person the flag points at, from our own evidence wording (score.py)."""
    if evidence:
        if m := COMPANY_RE.match(evidence):
            return m.group(1)
        if m := ALIAS_RE.search(evidence):
            return m.group(1)
    return "Named in reporting"


def _first_reason(verdict) -> tuple[str, str | None]:
    r = verdict.reasons[0] if verdict.reasons else None
    return (r.detail, r.sources[0] if r and r.sources else None) if r else ("", None)


def _scan_playlists(session, enrich_url, dd, log):
    """Look up and score every track of the mood playlists; return per-playlist shares and flagged artists."""
    lists = yaml.safe_load((detect_data.data_dir() / "warm.yaml").read_text())["playlists"]
    tracks_by_pl: dict[str, list[dict]] = {}
    for pl in lists:
        tracks_by_pl[pl["id"]] = expand_playlist(session, enrich_url, pl["id"], log)
        log(f"  {pl['name']}: {len(tracks_by_pl[pl['id']])} tracks")
    items = {f"spotify:{t['id']}": {"key": f"spotify:{t['id']}", "track_id": t["id"]}
             for ts in tracks_by_pl.values() for t in ts}
    infos = {k: TrackInfo.from_json(v) for k, v in enrich_remote(session, enrich_url, list(items.values()), log=log).items()}

    playlists, artists = [], {"ghost": {}, "ai": {}}
    for pl in lists:
        ts = tracks_by_pl[pl["id"]]
        counts = Counter()
        for t in ts:
            info = infos.get(f"spotify:{t['id']}")
            if not info or not info.artists:
                counts["unmatched"] += 1
                continue
            sc = score_track(info, dd)
            for cat, v in (("ghost", sc.pfc), ("ai", sc.ai)):
                counts[f"{cat}_{v.tier}"] += 1
                if v.tier not in HIT:
                    continue
                aid = info.spotify_artist_ids[0] if info.spotify_artist_ids else None
                if not aid:
                    continue
                detail, source = _first_reason(v)
                a = artists[cat].setdefault(aid, {
                    "spotify_id": aid, "name": info.artists[0], "tier": v.tier, "evidence": detail,
                    "source": source, "playlists": [], "tracks": 0, "label": info.label or (info.artist_labels or [None])[0],
                })
                a["tracks"] += 1
                if pl["name"] not in a["playlists"]:
                    a["playlists"].append(pl["name"])
                if v.tier == "confirmed" and a["tier"] != "confirmed":
                    a.update(tier="confirmed", evidence=detail, source=source)
        n = len(ts)
        pct = lambda c: round(100 * (counts[f"{c}_confirmed"] + counts[f"{c}_likely"]) / n, 1) if n else 0.0
        playlists.append({
            "id": pl["id"], "name": pl["name"], "tracks": n, "matched": n - counts["unmatched"],
            "ghost_pct": pct("ghost"), "ai_pct": pct("ai"),
            "ghost_confirmed": counts["ghost_confirmed"], "ghost_likely": counts["ghost_likely"],
            "ai_confirmed": counts["ai_confirmed"], "ai_likely": counts["ai_likely"],
        })
    return playlists, artists


def _ai_list_growth(session: requests.Session, log) -> list[dict]:
    """Rows in the community AI-artist list at the end of each month, from its git history."""
    api = "https://api.github.com/repos/CennoxX/spotify-ai-blocker/commits"
    month_last: dict[str, str] = {}
    page = 1
    while True:
        r = session.get(api, params={"path": "SpotifyAiArtists.csv", "per_page": 100, "page": page}, timeout=30)
        if not r.ok:
            log(f"  github history unavailable ({r.status_code})")
            break
        commits = r.json()
        for c in commits:  # newest first: the first commit seen per month is that month's last
            month_last.setdefault(c["commit"]["committer"]["date"][:7], c["sha"])
        if len(commits) < 100:
            break
        page += 1
    out = []
    for month, sha in sorted(month_last.items()):
        raw = session.get(f"https://raw.githubusercontent.com/CennoxX/spotify-ai-blocker/{sha}/SpotifyAiArtists.csv", timeout=60)
        if raw.ok:
            out.append({"month": month, "artists": max(0, len(raw.text.strip().splitlines()) - 1)})
    return out


def _deezer_profile(dz: Deezer, name: str, albums: bool) -> dict:
    hit = dz.artist_exact(name)
    if not hit:
        return {}
    out = {"deezer_fans": hit.get("nb_fan"), "deezer_albums": hit.get("nb_album")}
    if albums:
        data = dz._cached("dz_artist_albums_all", str(hit["id"]),
                          f"https://api.deezer.com/artist/{hit['id']}/albums", {"limit": 100})
        out["release_dates"] = sorted({a["release_date"] for a in (data or {}).get("data") or [] if a.get("release_date")})
    return out


def collect(enrich_url: str, today: date | None = None, ai_sample: int = AI_SAMPLE, log=print) -> dict:
    today = today or datetime.now(timezone.utc).date()
    out_dir = explore_dir()
    out_dir.mkdir(parents=True, exist_ok=True)
    dd = detect_data.load()
    session = session_for()

    log("scanning mood playlists")
    playlists, artists = _scan_playlists(session, enrich_url, dd, log)

    # AI: last week's top + this week's random sample of the community list
    prev = json.loads((out_dir / "latest.json").read_text()) if (out_dir / "latest.json").exists() else {}
    keep = [a["spotify_id"] for a in sorted(prev.get("ai_artists", []), key=lambda a: -(a.get("monthly_listeners") or 0))[:AI_KEEP_TOP]]
    pool = sorted(dd.ai_by_id)
    rng = random.Random(today.isoformat())
    for sid in keep + rng.sample(pool, min(ai_sample, len(pool))):
        e = dd.ai_by_id.get(sid)
        if e and sid not in artists["ai"]:
            artists["ai"][sid] = {"spotify_id": sid, "name": e.name, "tier": "confirmed",
                                  "evidence": f"{e.name} is on a community AI-artist list",
                                  "source": e.sources[0] if e.sources else None, "playlists": [], "tracks": 0, "label": None}

    pages = SpotifyPages(session)
    dz = Deezer(Cache(default_cache_path()))
    for sid, a in _load_discovered().get("artists", {}).items():  # ghost artists found by `explore crawl`
        if sid not in artists["ghost"]:
            artists["ghost"][sid] = {k: a.get(k) for k in ("spotify_id", "name", "tier", "evidence", "source", "label")} | {
                "playlists": [], "tracks": 0, "found_via": a.get("found_via") or "related artists"}
    log(f"measuring {len(artists['ghost'])} ghost and {len(artists['ai'])} AI artists")
    for cat in ("ghost", "ai"):
        for i, a in enumerate(artists[cat].values(), 1):
            prof = pages.profile(a["spotify_id"]) or {}
            a["monthly_listeners"] = prof.get("monthly_listeners")
            a["followers"] = prof.get("followers")
            a.update(_deezer_profile(dz, a["name"], albums=True))
            if i % 50 == 0:
                log(f"  {cat}: {i}/{len(artists[cat])}")

    log("community AI list history")
    growth = _ai_list_growth(session, log)

    snapshot = {
        "date": today.isoformat(),
        "playlists": playlists,
        "ghost_artists": list(artists["ghost"].values()),
        "ai_artists": list(artists["ai"].values()),
        "ai_list_growth": growth,
        "ai_list_size": len(dd.ai_by_id),
        "ai_list_source": CENNOXX_REPO,
    }
    (out_dir / "latest.json").write_text(json.dumps(snapshot, ensure_ascii=False, indent=1))
    _append_history(out_dir, snapshot)
    return {"playlists": len(playlists), "ghost_artists": len(artists["ghost"]), "ai_artists": len(artists["ai"])}


def _append_history(out_dir: Path, snap: dict) -> None:
    """One row per playlist and per measured artist per week; re-running a day replaces that day."""
    for name, rows, fields in (
        ("history_playlists.csv", snap["playlists"], ["date", "id", "name", "tracks", "ghost_pct", "ai_pct"]),
        ("history_artists.csv",
         [{**a, "category": c} for c, key in (("ghost", "ghost_artists"), ("ai", "ai_artists")) for a in snap[key]],
         ["date", "category", "spotify_id", "name", "monthly_listeners", "followers", "deezer_fans"]),
    ):
        path = out_dir / name
        old = []
        if path.exists():
            with path.open(newline="", encoding="utf-8") as f:
                old = [r for r in csv.DictReader(f) if r["date"] != snap["date"]]
        with path.open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore", lineterminator="\n")
            w.writeheader()
            w.writerows(old)
            w.writerows({**r, "date": snap["date"]} for r in rows)


# ---- crawl: find more ghost artists through Spotify's "fans also like" graph --------------------

def _load_discovered() -> dict:
    p = explore_dir() / "discovered.json"
    return json.loads(p.read_text()) if p.exists() else {"artists": {}, "checked": {}}


def crawl(enrich_url: str, max_candidates: int = 1500, rounds: int = 2, log=print) -> dict:
    """Snowball from known ghost artists to the artists Spotify shows as related, and check each
    candidate's top tracks with the site's own evidence rules. Only candidates with real evidence
    (a supplier label or a sourced alias) are kept; everything checked is remembered, so re-runs
    only look at new candidates."""
    dd = detect_data.load()
    session = session_for()
    pages = SpotifyPages(session)
    disc = _load_discovered()
    known: dict[str, str] = {a["spotify_id"]: a["name"] for a in json.loads((explore_dir() / "latest.json").read_text())["ghost_artists"]}
    known |= {k: v["name"] for k, v in disc["artists"].items()}
    seeds = list(known)
    budget = max_candidates
    for rnd in range(1, rounds + 1):
        # 1) who does Spotify show next to the seeds?
        votes: Counter = Counter()
        names: dict[str, str] = {}
        for i, sid in enumerate(seeds, 1):
            prof = pages.profile(sid)
            for rid, rname in (prof or {}).get("related", []):
                if rid not in known and rid not in disc["checked"]:
                    votes[rid] += 1
                    names[rid] = rname
            if i % 50 == 0:
                log(f"  round {rnd}: read {i}/{len(seeds)} seed pages, {len(votes)} candidates")
        cands = [rid for rid, _ in votes.most_common(budget)]
        budget -= len(cands)
        log(f"round {rnd}: checking {len(cands)} candidates")
        found = _check_candidates(session, enrich_url, dd, {rid: names[rid] for rid in cands}, disc,
                                  {"round": rnd, "found_via": "related artists"}, votes)
        known.update({rid: names[rid] for rid in found})
        log(f"round {rnd}: {len(found)} new ghost artists out of {len(cands)} checked")
        (explore_dir() / "discovered.json").write_text(json.dumps(disc, ensure_ascii=False, indent=1))
        seeds = found
        if not seeds or budget <= 0:
            break
    return {"discovered": len(disc["artists"]), "checked": len(disc["checked"])}


def _check_candidates(session, enrich_url, dd, cands: dict[str, str], disc: dict, meta: dict,
                      votes: Counter | None = None) -> list[str]:
    """Check each candidate artist's top Spotify tracks with the site's own evidence rules; keep the
    ones with real evidence. Updates `disc` (found artists + everything checked) in place."""
    expand_url = enrich_url.rsplit("/enrich", 1)[0] + "/expand"
    tracks: dict[str, list[str]] = {}
    for rid in cands:
        res = _post_quiet(session, expand_url, {"links": [{"kind": "artist", "id": rid}]})
        lst = (res or {}).get("lists") or []
        tracks[rid] = [t["id"] for t in (lst[0]["tracks"] if lst else [])[:2]]
    items = [{"key": f"spotify:{t}", "track_id": t} for ts in tracks.values() for t in ts]
    infos = {k: TrackInfo.from_json(v) for k, v in enrich_remote(session, enrich_url, items, log=lambda *_: None).items()}
    found = []
    for rid, name in cands.items():
        best = None
        for t in tracks[rid]:
            info = infos.get(f"spotify:{t}")
            if not info or rid not in info.spotify_artist_ids:
                continue
            v = score_track(info, dd).pfc
            if v.tier in HIT and (best is None or v.tier == "confirmed"):
                best = (v, info)
        disc["checked"][rid] = bool(best)
        if best:
            v, info = best
            detail, source = _first_reason(v)
            disc["artists"][rid] = {"spotify_id": rid, "name": name, "tier": v.tier, "evidence": detail,
                                    "source": source, "label": info.label,
                                    "related_votes": votes[rid] if votes else 0, **meta}
            found.append(rid)
    (explore_dir() / "discovered.json").write_text(json.dumps(disc, ensure_ascii=False, indent=1))
    return found


def verify_musicbrainz(enrich_url: str, log=print) -> dict:
    """Check MusicBrainz's supplier-label artists (with Spotify links) like crawl candidates."""
    dd = detect_data.load()
    session = session_for()
    disc = _load_discovered()
    known = {a["spotify_id"] for a in json.loads((explore_dir() / "latest.json").read_text())["ghost_artists"]} | set(disc["artists"])
    mb = json.loads((explore_dir() / "musicbrainz_suppliers.json").read_text())["artists"]
    cands = {a["spotify_id"]: a["name"] for a in mb if a.get("spotify_id") and a["spotify_id"] not in known
             and a["spotify_id"] not in disc["checked"]}
    log(f"checking {len(cands)} MusicBrainz supplier-label artists")
    found = _check_candidates(session, enrich_url, dd, cands, disc, {"found_via": "MusicBrainz label catalogue"})
    log(f"{len(found)} confirmed by their Spotify releases")
    return {"checked": len(cands), "found": len(found), "discovered": len(disc["artists"])}


def _post_quiet(session, url, body):
    try:
        r = session.post(url, json=body, timeout=60)
        return r.json() if r.ok else None
    except (requests.RequestException, ValueError):
        return None


# ---- build: data/explore/* -> web/public/explore.json -------------------------------------------

DEBUT_FROM = "2018-01"
LISTENER_BUCKETS = [(0, "Under 1K"), (1_000, "1K–10K"), (10_000, "10K–100K"), (100_000, "100K–1M"), (1_000_000, "1M+")]


def _bucket(n: int) -> str:
    label = LISTENER_BUCKETS[0][1]
    for lo, name in LISTENER_BUCKETS:
        if n >= lo:
            label = name
    return label


def _public_artist(a: dict, deezer: bool = True) -> dict:
    out = {k: a.get(k) for k in ("spotify_id", "name", "monthly_listeners", "followers", "evidence", "source", "playlists", "tier")}
    out["company"] = company_of(a.get("evidence"))
    if deezer:  # ghost artists only: AI artists are matched to Deezer by name, which may be a namesake
        out["deezer_fans"] = a.get("deezer_fans")
    return out


def build(out: Path) -> dict:
    d = explore_dir()
    latest = json.loads((d / "latest.json").read_text()) if (d / "latest.json").exists() else None
    share = yaml.safe_load((d / "deezer_ai_share.yaml").read_text())
    result: dict = {"updated": latest and latest["date"], "deezer_ai_share": [
        {**p, "date": str(p["date"])} for p in share]}
    if latest:
        ghosts = [a for a in latest["ghost_artists"] if a.get("monthly_listeners") is not None]
        ais = [a for a in latest["ai_artists"] if a.get("monthly_listeners") is not None]
        years = Counter()
        for a in latest["ghost_artists"]:
            for rd in a.get("release_dates") or []:
                years[rd[:4]] += 1
        # Deezer is matched by name for AI artists, so an old namesake can leak in: count 2018+ debuts only.
        debut = Counter(m for m in (min(a["release_dates"])[:7] for a in latest["ai_artists"] if a.get("release_dates"))
                        if m >= DEBUT_FROM)
        months, cum = [], 0
        if debut:  # every month from the first debut on, zeros included, so the time axis is even
            y, mo = map(int, min(debut).split("-"))
            while f"{y:04d}-{mo:02d}" <= max(debut):
                m = f"{y:04d}-{mo:02d}"
                cum += debut[m]
                months.append({"month": m, "new": debut[m], "total": cum})
                y, mo = (y + 1, 1) if mo == 12 else (y, mo + 1)
        result.update({
            "playlists": latest["playlists"],
            "ghost": {
                "artists_found": len(latest["ghost_artists"]),
                "monthly_listeners_total": sum(a["monthly_listeners"] for a in ghosts),
                "top": [_public_artist(a) for a in sorted(ghosts, key=lambda a: -a["monthly_listeners"])[:20]],
                "by_label": [{"label": k, "artists": v} for k, v in Counter(
                    company_of(a.get("evidence")) for a in latest["ghost_artists"]).most_common(8)],
                "found_via": [{"source": k, "artists": v} for k, v in Counter(
                    a.get("found_via") or "Spotify mood playlists" for a in latest["ghost_artists"]).most_common()],
                "releases_by_year": [{"year": y, "releases": years[y], "partial": y == latest["date"][:4]}
                                     for y in sorted(years) if y >= "2010"],
            },
            "ai": {
                "list_size": latest["ai_list_size"],
                "list_source": latest["ai_list_source"],
                "list_growth": latest["ai_list_growth"],
                "measured": len(ais),
                "top": [_public_artist(a, deezer=False) for a in sorted(ais, key=lambda a: -a["monthly_listeners"])[:15]],
                "listener_buckets": [{"bucket": name, "artists": sum(_bucket(a["monthly_listeners"]) == name for a in ais)}
                                     for _, name in LISTENER_BUCKETS],
                "debuts": months,
            },
            "history": _history(d),
        })
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
    return {"updated": result["updated"], "bytes": out.stat().st_size}


def _history(d: Path) -> dict:
    """Weekly series: average ghost/AI share across the mood playlists, and total monthly listeners
    of the artists measured in both of the last two weeks (so sampling doesn't fake growth)."""
    shares = defaultdict(list)
    p = d / "history_playlists.csv"
    if p.exists():
        with p.open(newline="", encoding="utf-8") as f:
            for r in csv.DictReader(f):
                shares[r["date"]].append((float(r["ghost_pct"]), float(r["ai_pct"])))
    by_date = sorted(shares)
    listeners = defaultdict(lambda: defaultdict(int))
    p = d / "history_artists.csv"
    if p.exists():
        with p.open(newline="", encoding="utf-8") as f:
            for r in csv.DictReader(f):
                if r["monthly_listeners"]:
                    listeners[r["category"]][r["date"]] += int(r["monthly_listeners"])
    return {
        "playlist_share": [{"date": k, "ghost_pct": round(sum(g for g, _ in v) / len(v), 1),
                            "ai_pct": round(sum(a for _, a in v) / len(v), 1)} for k, v in ((k, shares[k]) for k in by_date)],
        "ghost_listeners": [{"date": k, "total": v} for k, v in sorted(listeners["ghost"].items())],
    }
