"""Per-track AI / PFC scoring. Mirrors web/src/score.ts; both are checked against data/fixtures."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field

from .detect_data import DetectionData, LabelEntry
from .enrich import TrackInfo
from .ingest import norm

TIERS = ("confirmed", "likely", "possible", "none")


@dataclass
class Reason:
    signal: str
    detail: str
    weight: float
    strong: bool = False
    sources: list[str] = field(default_factory=list)
    facts: dict = field(default_factory=dict)  # structured details for human-readable explanations


@dataclass
class Verdict:
    score: float = 0.0
    tier: str = "none"
    reasons: list[Reason] = field(default_factory=list)


@dataclass
class TrackScore:
    key: str
    ai: Verdict
    pfc: Verdict

    def to_json(self) -> dict:
        return asdict(self)


def _contains(haystack: str, needle: str) -> bool:
    return f" {needle} " in f" {norm(haystack)} "


def _match_label(texts: list[str], entries: list[LabelEntry]) -> tuple[LabelEntry, str] | None:
    for e in entries:
        for t in texts:
            if any(_contains(t, p) for p in e.patterns):
                return e, t
    return None


def _via(info: TrackInfo, text: str) -> str:
    """Whether a label match came from this release itself or from the artist's other releases."""
    return "release" if text in (info.label, *info.p_lines) else "artist"


def _verb(info: TrackInfo, text: str) -> str:
    return "Released via" if _via(info, text) == "release" else "Artist also releases via"


def _finish(reasons: list[Reason], tiers: dict) -> Verdict:
    miss = 1.0
    for r in reasons:
        miss *= 1.0 - r.weight
    score = round(1.0 - miss, 4)
    if any(r.strong for r in reasons):
        tier = "confirmed"
    elif score >= tiers["likely"]:
        tier = "likely"
    elif score >= tiers["possible"]:
        tier = "possible"
    else:
        tier = "none"
    return Verdict(score=score, tier=tier, reasons=reasons)


def score_track(info: TrackInfo, dd: DetectionData) -> TrackScore:
    R = dd.rules
    th = R["thresholds"]
    pfc: list[Reason] = []
    ai: list[Reason] = []

    def add(bucket, cat, signal, detail, sources=(), **facts):
        spec = R[cat][signal]
        bucket.append(
            Reason(signal, detail, spec["weight"], bool(spec.get("strong")), list(sources), facts)
        )

    artists = [a for a in info.artists if a]
    label_texts = [t for t in [info.label, *info.p_lines, *info.artist_labels] if t]

    obscure = info.deezer_artist_fans is not None and info.deezer_artist_fans < th["obscure_fans"]
    m = _match_label(label_texts, dd.pfc_labels)

    # --- PFC -----------------------------------------------------------------
    for a in artists:
        e = dd.pfc_artists.get(norm(a))
        # Names shared with real acts only count with corroboration.
        if e and (not e.ambiguous or obscure or m):
            who = e.producer or e.company
            detail = f"{a} is reported as a pseudonym" + (f" of {who}" if who else "")
            if e.confidence != "high":
                detail = f"{a} was named as an alleged fake artist"
            add(pfc, "pfc", "alias" if e.confidence == "high" else "alias_medium", detail, e.sources,
                artist=a, producer=e.producer, company=e.company, note=e.note)
            break

    if m:
        e, text = m
        sig = "label_high" if e.confidence == "high" else "label_medium"
        add(pfc, "pfc", sig, f"{_verb(info, text)} {e.name} (“{text}”)", e.sources,
            company=e.name, matched=text, note=e.note, via=_via(info, text))
    elif info.isrc:
        isrc = info.isrc.upper().replace("-", "")
        for e in dd.pfc_labels:
            if any(isrc.startswith(p) for p in e.isrc_prefixes):
                add(pfc, "pfc", "isrc_prefix", f"ISRC {info.isrc} registered by {e.name}", e.sources,
                    company=e.name, isrc=info.isrc, note=e.note)
                break

    moody = any(_contains(g, mg) for g in info.genres for mg in R["mood_genres"])
    if moody and obscure:
        add(pfc, "pfc", "mood_genre", f"Mood/background genre ({', '.join(info.genres)})", genres=list(info.genres))
        add(pfc, "pfc", "obscure_artist", f"Artist has only {info.deezer_artist_fans} fans on Deezer",
            fans=info.deezer_artist_fans)

    # --- AI ------------------------------------------------------------------
    hit = next((dd.ai_by_id[i] for i in info.spotify_artist_ids if i in dd.ai_by_id), None)
    if hit:
        add(ai, "ai", "list_id", f"{hit.name} is on a community AI-artist list", hit.sources, artist=hit.name)
    else:
        for a in artists:
            e = dd.ai_by_name.get(norm(a))
            # If we know the Spotify ids and the listed id differs, it's a namesake: skip.
            if e and not (e.spotify_id and info.spotify_artist_ids):
                add(ai, "ai", "list_name", f"{a} matches a community AI-artist list by name", e.sources, artist=a)
                break

    m = _match_label(label_texts, dd.ai_labels)
    if m:
        e, text = m
        add(ai, "ai", "label", f"{_verb(info, text)} {e.name} (“{text}”)", e.sources,
            company=e.name, matched=text, note=e.note, via=_via(info, text))

    year = int(info.release_date[:4]) if info.release_date and info.release_date[:4].isdigit() else None
    if (
        info.deezer_artist_albums is not None
        and info.deezer_artist_albums >= th["prolific_albums"]
        and year is not None
        and year >= th["new_release_year"]
        and obscure
    ):
        add(
            ai, "ai", "prolific_new_artist",
            f"{info.deezer_artist_albums} releases, {info.deezer_artist_fans} fans, new since {year}",
            albums=info.deezer_artist_albums, fans=info.deezer_artist_fans, year=year,
        )
        add(ai, "ai", "obscure_artist", f"Artist has only {info.deezer_artist_fans} fans on Deezer",
            fans=info.deezer_artist_fans)

    return TrackScore(info.key, _finish(ai, R["tiers"]), _finish(pfc, R["tiers"]))


def score_all(infos: dict[str, TrackInfo], dd: DetectionData) -> dict[str, TrackScore]:
    return {k: score_track(v, dd) for k, v in infos.items()}
