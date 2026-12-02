"""Wrapped-style aggregates over scored plays. Mirrors web/src/stats.ts."""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import tzinfo

from .detect_data import DetectionData
from .enrich import TrackInfo
from .ingest import Play, norm
from .score import TrackScore

CATS = ("ai", "pfc")
RANK = {"confirmed": 3, "likely": 2, "possible": 1, "none": 0}
BENCHMARKS = {
    "ai_stream_share": {
        "text": "Deezer reports fully AI-generated tracks make up roughly 1–3% of all streams",
        "low": 1.0,
        "high": 3.0,
        "source": "https://techcrunch.com/2026/07/21/music-streamer-deezer-says-more-than-50-of-daily-uploads-are-ai-generated/",
    }
}


# Integer half-up rounding so the TypeScript port (web/src/stats.ts) gets bit-identical results.
def _pct(part: int, whole: int) -> float:
    """Percentage to 2 decimals."""
    return ((20000 * part + whole) // (2 * whole)) / 100 if whole else 0.0


def _min(ms: int) -> int:
    return (ms + 30000) // 60000


def _min1(ms: int) -> float:
    """Minutes to 1 decimal."""
    return ((ms + 3000) // 6000) / 10


def _tier(score: TrackScore | None, cat: str) -> str:
    return getattr(score, cat).tier if score else "none"


def compute(
    plays: list[Play],
    scores: dict[str, TrackScore],
    infos: dict[str, TrackInfo],
    dd: DetectionData,
    tz: tzinfo,
    year: int | None,
    export_format: str,
) -> dict:
    min_ms = dd.rules["min_play_ms"]
    music = [p for p in plays if p.kind == "music" and p.key]
    total_ms = sum(p.ms_played for p in music)
    streams = [p for p in music if p.ms_played >= min_ms]

    out: dict = {
        "year": year,
        "format": export_format,
        "totals": {
            "minutes": _min(total_ms),
            "streams": len(streams),
            "tracks": len({p.key for p in music}),
            "artists": len({norm(p.artist) for p in music if p.artist}),
            "podcast_minutes": _min(sum(p.ms_played for p in plays if p.kind == "podcast")),
        },
        "coverage": _coverage(music, infos, total_ms),
        "benchmarks": BENCHMARKS,
    }

    for cat in CATS:
        out[cat] = _category(cat, music, scores, infos, dd, tz, total_ms, export_format)
    out["pfc"]["composers"] = _composers(music, scores, dd)
    return out


def _coverage(music: list[Play], infos: dict[str, TrackInfo], total_ms: int) -> dict:
    found = sum(p.ms_played for p in music if infos.get(p.key) and infos[p.key].sources)
    labelled = sum(
        p.ms_played for p in music if infos.get(p.key) and (infos[p.key].label or infos[p.key].p_lines or infos[p.key].artist_labels)
    )
    return {"matched_pct": _pct(found, total_ms), "label_pct": _pct(labelled, total_ms)}


def _category(cat, music, scores, infos, dd, tz, total_ms, fmt) -> dict:
    by_tier_ms: Counter = Counter()
    by_tier_streams: Counter = Counter()
    track_ms: Counter = Counter()
    artist_ms: Counter = Counter()
    artist_name: dict[str, str] = {}
    month_all: Counter = Counter()
    month_hit: Counter = Counter()
    hour_all: Counter = Counter()
    hour_hit: Counter = Counter()
    grid = defaultdict(lambda: [0, 0])  # (weekday, hour) -> [hit_ms, all_ms]
    reason_hit: Counter = Counter()
    reason_all: Counter = Counter()
    sample: dict[str, Play] = {}
    min_ms = dd.rules["min_play_ms"]

    for p in music:
        tier = _tier(scores.get(p.key), cat)
        local = p.ts.astimezone(tz)
        m = local.strftime("%Y-%m")
        hit = RANK[tier] >= RANK["likely"]  # "best estimate" = confirmed + likely
        by_tier_ms[tier] += p.ms_played
        if p.ms_played >= min_ms:
            by_tier_streams[tier] += 1
        month_all[m] += p.ms_played
        hour_all[local.hour] += p.ms_played
        cell = grid[(local.weekday(), local.hour)]
        cell[1] += p.ms_played
        if fmt == "extended" and p.reason_start:
            reason_all[p.reason_start] += p.ms_played
        if tier != "none":
            track_ms[p.key] += p.ms_played
            sample.setdefault(p.key, p)
            if p.artist:
                artist_ms[norm(p.artist)] += p.ms_played
                artist_name.setdefault(norm(p.artist), p.artist)
        if hit:
            month_hit[m] += p.ms_played
            hour_hit[local.hour] += p.ms_played
            cell[0] += p.ms_played
            if fmt == "extended" and p.reason_start:
                reason_hit[p.reason_start] += p.ms_played

    conf = by_tier_ms["confirmed"]
    likely = conf + by_tier_ms["likely"]
    high = likely + by_tier_ms["possible"]

    def top_tracks(n=10):
        rows = []
        for key, ms in track_ms.most_common(n):
            sc = getattr(scores[key], cat)
            p = sample[key]
            rows.append({
                "track": p.track, "artist": p.artist, "minutes": _min1(ms),
                "tier": sc.tier, "reasons": [r.__dict__ for r in sc.reasons],
            })
        return rows

    # Peak hour: the hour where the flagged share is highest, ignoring hours with
    # under 1% of total listening so one 3am play doesn't read as "100% at 3am".
    peak = None
    for h, all_ms in hour_all.items():
        if all_ms < 0.01 * total_ms:
            continue
        share = _pct(hour_hit[h], all_ms)
        if peak is None or share > peak["pct"]:
            peak = {"hour": h, "pct": share, "minutes": _min(hour_hit[h])}

    reasons = None
    if reason_hit:
        hit_total = sum(reason_hit.values())
        reasons = {
            r: {"flagged_pct": _pct(ms, hit_total), "overall_pct": _pct(reason_all[r], sum(reason_all.values()))}
            for r, ms in reason_hit.most_common(6)
        }

    return {
        "minutes": {t: _min(by_tier_ms[t]) for t in ("confirmed", "likely", "possible")},
        "streams": {t: by_tier_streams[t] for t in ("confirmed", "likely", "possible")},
        "pct": {"low": _pct(conf, total_ms), "mid": _pct(likely, total_ms), "high": _pct(high, total_ms)},
        "tracks_flagged": len(track_ms),
        "artists_flagged": len(artist_ms),
        "top_tracks": top_tracks(),
        "top_artists": [
            {"artist": artist_name[a], "minutes": _min1(ms)} for a, ms in artist_ms.most_common(10)
        ],
        "months": [
            {"month": m, "pct": _pct(month_hit[m], month_all[m]), "minutes": _min(month_hit[m])}
            for m in sorted(month_all)
        ],
        "heatmap": [
            [_pct(grid[(d, h)][0], grid[(d, h)][1]) if grid[(d, h)][1] else None for h in range(24)]
            for d in range(7)
        ],
        "peak_hour": peak,
        "reason_start": reasons,
    }


def _composers(music: list[Play], scores: dict[str, TrackScore], dd: DetectionData) -> list[dict]:
    """Group the listener's ghost artists by the real producer behind them, when reported."""
    groups: dict[str, dict] = {}
    for p in music:
        if not p.artist or _tier(scores.get(p.key), "pfc") == "none":
            continue
        e = dd.pfc_artists.get(norm(p.artist))
        who = e and (e.producer or e.company)
        if not who:
            continue
        g = groups.setdefault(who, {"producer": who, "aliases": set(), "ms": 0, "sources": e.sources})
        g["aliases"].add(p.artist)
        g["ms"] += p.ms_played
    rows = sorted(groups.values(), key=lambda g: -g["ms"])
    return [
        {"producer": g["producer"], "aliases": sorted(g["aliases"]), "minutes": _min(g["ms"]),
         "sources": g["sources"]}
        for g in rows
    ]
