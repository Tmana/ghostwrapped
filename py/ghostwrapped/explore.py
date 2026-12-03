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
    seen = {pl["id"] for pl in lists}
    lists += [{"id": p["id"], "name": p["name"]} for p in survey_worst(SURVEY_TRACK) if p["id"] not in seen]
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
            "survey": _survey_summary(),
        })
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
    return {"updated": result["updated"], "bytes": out.stat().st_size}


def _survey_summary() -> dict | None:
    path = _survey_path()
    if not path.exists():
        return None
    sv = json.loads(path.read_text())
    checked = [p for p in sv.get("playlists", {}).values() if "playlist_only_pct" in p and p.get("matched", 0) >= 10]
    return {
        "editorial": len(sv.get("ids", [])),
        "mood_named": sum(1 for n in sv.get("names", {}).values() if n and MOOD_RE.search(n)),
        "read": len(sv.get("playlists", {})),
        "checked": len(checked),
        "outside_fans": OUTSIDE_FANS, "listener_ratio": LISTENER_RATIO,
        "over_50": sum(_combined(p) >= 50 for p in checked),
        "worst": [{k: p.get(k, 0.0) for k in ("id", "name", "tracks", "matched", "stock_pct", "playlist_only_pct", "ai_pct")}
                  for p in survey_worst(25)],
    }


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


# ---- survey: which of Spotify's editorial playlists carry the most stock music? ---------------------

SURVEY_TRACK = 20  # worst offenders re-measured every week alongside data/warm.yaml


def survey_worst(n: int) -> list[dict]:
    path = _survey_path()
    if not path.exists():
        return []
    sv = json.loads(path.read_text())
    done = [p for p in sv.get("playlists", {}).values() if "playlist_only_pct" in p and p.get("matched", 0) >= 10]
    return sorted(done, key=lambda p: -_combined(p))[:n]


def _combined(p: dict) -> float:
    """Known-supplier share plus the playlist-only-audience share (the worst-offenders ranking)."""
    return p["stock_pct"] + p.get("playlist_only_pct", 0.0)

MOOD_RE = re.compile(
    r"\b(sleep|focus|study|studying|piano|ambient|chill|relax|relaxing|calm|peaceful|meditat|lo-?fi|jazz|"
    r"spa|yoga|rain|nature|instrumental|background|dinner|coffee|reading|concentrat|zen|soothing|lullab|"
    r"acoustic|guitar|classical|bossa|lounge|mindful|wellness|stress|deep|cozy|cosy|evening|morning|"
    r"brain|work|coding|noise|white noise|ocean|forest|sounds?)\b", re.I)


def _survey_path() -> Path:
    return explore_dir() / "playlist_survey.json"


CHECK_V = 3
# "Playlist-only audience" (a pattern, not proof): the artist isn't on Deezer or has under OUTSIDE_FANS
# fans there, and has at least LISTENER_RATIO monthly listeners on Spotify per follower. Calibrated in
# Dec 2026 on Fresh Finds, Lorem and Coffee Table Jazz (real, small artists: median ratio 20-71, none
# above 175) against Deep Sleep, Peaceful Piano and Deep Focus (medians 194-1,545).
OUTSIDE_FANS = 100
LISTENER_RATIO = 200
MIN_LISTENERS = 10_000


def survey(enrich_url: str, full_top: int | None = None, max_profiles: int = 12_000, log=print) -> dict:
    """Find the editorial playlists with the most stock music.

    1. Editorial playlist ids from Spotify's published curated-playlists sitemap (skipping the
       auto-generated "This Is <artist>" ones), named via Spotify's oEmbed endpoint.
    2. Mood/background names only; their track lists via the public embed page.
    3. Quick pre-score: share of songs by the stock-music artists we already know.
    4. Full check of every one (the site's own evidence rules).
    5. For the remaining songs whose artist has no audience off Spotify, the artist's public page:
       the share with a playlist-only audience (see LISTENER_RATIO).
    Resumable: progress is saved to data/explore/playlist_survey.json.
    """
    session = session_for()
    path = _survey_path()
    sv = json.loads(path.read_text()) if path.exists() else {"names": {}, "playlists": {}}
    # 1) ids + names
    if "ids" not in sv:
        idx = session.get("https://open.spotify.com/sitemaps/en/curated-playlists/curated-playlists-sitemap.xml", timeout=60).text
        ids: set[str] = set()
        for u in re.findall(r"<loc>([^<]+\.xml)</loc>", idx):
            ids.update(re.findall(r"/playlist/([A-Za-z0-9]{22})", session.get(u, timeout=60).text))
            time.sleep(0.5)
        sv["ids"] = sorted(i for i in ids if i.startswith("37i9dQZF1D") and not i.startswith("37i9dQZF1DZ0"))
        log(f"{len(sv['ids'])} editorial playlists in the sitemap")
    todo = [i for i in sv["ids"] if i not in sv["names"]]

    def name_of(pid: str) -> tuple[str, str | None]:
        time.sleep(0.4)  # 4 workers: a few small requests a second to Spotify's official oEmbed endpoint
        try:
            r = session.get("https://open.spotify.com/oembed", params={"url": f"https://open.spotify.com/playlist/{pid}"}, timeout=30)
            return pid, (r.json().get("title") if r.ok else None)
        except (requests.RequestException, ValueError):
            return pid, None

    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(4) as pool:
        for n, (pid, name) in enumerate(pool.map(name_of, todo), 1):
            sv["names"][pid] = name
            if n % 500 == 0:
                path.write_text(json.dumps(sv, ensure_ascii=False))
                log(f"  named {n}/{len(todo)}")
    path.write_text(json.dumps(sv, ensure_ascii=False))
    mood = [pid for pid, name in sv["names"].items() if name and MOOD_RE.search(name)]
    log(f"{len(mood)} mood/background playlists by name")
    # 2-3) track lists + quick pre-score against known stock-music artists
    latest = json.loads((explore_dir() / "latest.json").read_text())
    known = {norm(a["name"]) for a in latest["ghost_artists"]} | {norm(a["name"]) for a in _load_discovered()["artists"].values()}
    for n, pid in enumerate([p for p in mood if p not in sv["playlists"]], 1):
        try:
            html = session.get(f"https://open.spotify.com/embed/playlist/{pid}", timeout=30).text
        except requests.RequestException:
            continue
        e = parse_embed_py(html)
        time.sleep(0.5)
        if not e:
            continue
        tracks = e["tracks"]
        hits = sum(1 for t in tracks if norm(t["artist"].split(", ")[0]) in known)
        sv["playlists"][pid] = {"id": pid, "name": sv["names"][pid], "tracks": len(tracks),
                                "known_pct": round(100 * hits / len(tracks), 1) if tracks else 0.0,
                                "track_ids": [t["id"] for t in tracks]}
        if n % 100 == 0:
            path.write_text(json.dumps(sv, ensure_ascii=False))
            log(f"  read {n} playlists")
    path.write_text(json.dumps(sv, ensure_ascii=False))
    # 4) full check with the site's own evidence rules; note unflagged songs whose artist has no
    #    audience off Spotify (not on Deezer, or under OUTSIDE_FANS fans there)
    dd = detect_data.load()
    ranked = sorted((p for p in sv["playlists"].values() if p["tracks"] >= 10), key=lambda p: -p["known_pct"])[:full_top]
    for n, p in enumerate(ranked, 1):
        if p.get("check_v") == CHECK_V:
            continue
        items = [{"key": f"spotify:{t}", "track_id": t, "fans": True} for t in p["track_ids"]]
        infos = {k: TrackInfo.from_json(v) for k, v in enrich_remote(session, enrich_url, items, parallel=4, log=lambda *_: None).items()}
        c, labels, cands = Counter(), Counter(), []
        for it in items:
            info = infos.get(it["key"])
            if not info or not info.artists:
                c["unmatched"] += 1
                continue
            sc = score_track(info, dd)
            stock, ai = sc.pfc.tier in ("confirmed", "likely"), sc.ai.tier in ("confirmed", "likely")
            c["stock"] += stock
            c["ai"] += ai
            fans = info.deezer_artist_fans
            if not stock and not ai and info.spotify_artist_ids and (fans is None or fans < OUTSIDE_FANS):
                cands.append(info.spotify_artist_ids[0])
                labels[info.label or "?"] += 1
        tot = len(items)
        p.update({"check_v": CHECK_V, "matched": tot - c["unmatched"], "stock_pct": _share(c["stock"], tot),
                  "ai_pct": _share(c["ai"], tot), "cands": cands, "cand_labels": dict(labels.most_common(8))})
        p.pop("untraceable_pct", None)
        p.pop("untraceable_labels", None)
        if n % 10 == 0:
            path.write_text(json.dumps(sv, ensure_ascii=False))
            log(f"  fully checked {n}/{len(ranked)}")
    path.write_text(json.dumps(sv, ensure_ascii=False))
    # 5) those artists' public pages: a playlist-only audience means many listeners, almost no followers
    profiles = sv.setdefault("profiles", {})
    pages = SpotifyPages(session)
    todo = []
    for p in sorted((p for p in sv["playlists"].values() if p.get("check_v") == CHECK_V), key=lambda p: -len(p["cands"])):
        todo += [a for a in dict.fromkeys(p["cands"]) if a not in profiles and a not in todo]
    todo = todo[:max_profiles]
    log(f"{len(todo)} artist pages to read")
    for n, aid in enumerate(todo, 1):
        pr = pages.profile(aid)
        profiles[aid] = [pr.get("monthly_listeners") or 0, pr.get("followers") or 0] if pr else None
        if n % 200 == 0:
            path.write_text(json.dumps(sv, ensure_ascii=False))
            log(f"  read {n}/{len(todo)} artist pages")
    for p in sv["playlists"].values():
        if p.get("check_v") == CHECK_V and all(a in profiles for a in p["cands"]):
            p["playlist_only_pct"] = _share(sum(_playlist_only(profiles[a]) for a in p["cands"]), len(p["track_ids"]))
    path.write_text(json.dumps(sv, ensure_ascii=False))
    worst = survey_worst(10)
    return {"mood_playlists": len(mood), "read": len(sv["playlists"]),
            "fully_checked": sum(p.get("check_v") == CHECK_V for p in sv["playlists"].values()),
            "worst": [(p["name"], p["stock_pct"], p.get("playlist_only_pct")) for p in worst]}


def _share(n: int, tot: int) -> float:
    return round(100 * n / tot, 1) if tot else 0.0


def _playlist_only(profile: list | None) -> bool:
    """Many monthly listeners but almost no followers: an audience that comes from playlists alone."""
    if not profile:
        return False
    listeners, followers = profile
    return listeners >= MIN_LISTENERS and listeners >= LISTENER_RATIO * max(followers, 1)


def parse_embed_py(html: str) -> dict | None:
    """Python twin of core/enrich.ts parseEmbed (playlist track lists)."""
    m = re.search(r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>', html, re.S)
    if not m:
        return None
    try:
        e = json.loads(m.group(1))["props"]["pageProps"]["state"]["data"]["entity"]
    except (ValueError, KeyError, TypeError):
        return None
    return {"name": e.get("name") or e.get("title"),
            "tracks": [{"id": t["uri"].rsplit(":", 1)[-1], "title": t.get("title", ""), "artist": t.get("subtitle", "")}
                       for t in e.get("trackList") or [] if str(t.get("uri", "")).startswith("spotify:track:")]}
