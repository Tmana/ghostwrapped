"""ghostwrapped CLI.

  ghostwrapped analyze my_spotify_data.zip --report wrapped.html
  ghostwrapped refresh-ai-list
"""

from __future__ import annotations

import argparse
import os
import json
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from . import detect_data, ingest, report, stats
from .enrich import Enricher, TrackInfo, to_jsonable
from .score import score_all


def _local_tz():
    return datetime.now().astimezone().tzinfo


def _progress(i: int, n: int) -> None:
    if i == n or i % 25 == 0:
        sys.stderr.write(f"\r  enriching tracks {i}/{n}")
        if i == n:
            sys.stderr.write("\n")
        sys.stderr.flush()


def cmd_analyze(a) -> int:
    tz = ZoneInfo(a.tz) if a.tz else _local_tz()
    exp = ingest.load_export(a.export)
    year = None if a.all else (a.year or ingest.latest_year(exp.plays, tz))
    plays = ingest.filter_year(exp.plays, year, tz)
    dd = detect_data.load()
    print(f"Loaded {len(exp.plays)} plays ({exp.format} export); {len(plays)} in {year or 'all years'}.",
          file=sys.stderr)
    print(f"Detection data: {dd.summary()}", file=sys.stderr)

    # One lookup per unique track, most-listened first; skip never-really-played tracks.
    ms_by_key: Counter = Counter()
    first: dict[str, ingest.Play] = {}
    for p in plays:
        if p.kind == "music" and p.key:
            ms_by_key[p.key] += p.ms_played
            first.setdefault(p.key, p)
    keys = [k for k, ms in ms_by_key.most_common() if ms >= dd.rules["min_play_ms"]]
    if a.max_tracks:
        keys = keys[: a.max_tracks]
    items = [(k, first[k].artist, first[k].track, first[k].track_id) for k in keys]

    if a.offline:
        infos = {k: TrackInfo(key=k, title=t, artists=[ar] if ar else []) for k, ar, t, _ in items}
    else:
        enr = Enricher(use_spotify=not a.no_spotify)
        if not enr.spotify:
            print("  (no SPOTIFY_CLIENT_ID/SECRET: using Deezer name search only)", file=sys.stderr)
        infos = enr.enrich_many(items, workers=a.workers, progress=_progress)
    # Tracks below the lookup threshold still get name-based list matching.
    for k, p in first.items():
        infos.setdefault(k, TrackInfo(key=k, title=p.track, artists=[p.artist] if p.artist else []))

    scores = score_all(infos, dd)
    result = stats.compute(plays, scores, infos, dd, tz, year, exp.format)

    if a.json:
        with open(a.json, "w") as f:
            json.dump(result, f, indent=2, default=str)
    if a.dump_tracks:
        with open(a.dump_tracks, "w") as f:
            json.dump(
                {k: {"info": to_jsonable({k: infos[k]})[k], "score": scores[k].to_json(), "ms": ms_by_key[k]}
                 for k in ms_by_key},
                f, indent=2,
            )
    if a.report:
        report.write(result, a.report)
        print(f"Report written to {a.report}", file=sys.stderr)
    _print_summary(result)
    return 0


def _print_summary(r: dict) -> None:
    t = r["totals"]
    print(f"\n{r['year'] or 'All time'}: {t['minutes']:,} minutes, {t['tracks']:,} tracks, {t['artists']:,} artists")
    print(f"Catalog match: {r['coverage']['matched_pct']}% of minutes, label known for {r['coverage']['label_pct']}%")
    for cat, name in (("ai", "AI-generated"), ("pfc", "Ghost artists / PFC")):
        c = r[cat]
        print(f"\n{name}: {c['pct']['low']}% confirmed, {c['pct']['mid']}% best estimate, up to {c['pct']['high']}%")
        for row in c["top_tracks"][:5]:
            print(f"  [{row['tier']:9}] {row['artist']} – {row['track']} ({row['minutes']} min)")


def cmd_refresh_ai_list(a) -> int:
    from .curate import ai_list

    n = ai_list.refresh(detect_data.data_dir() / "ai_artists.csv")
    print(f"Wrote {n} AI artists")
    return 0


def cmd_build_data(a) -> int:
    src = Path(a.src) if a.src else None
    bundle = detect_data.to_bundle(detect_data.load(src))
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(json.dumps(bundle, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {a.out}: {detect_data.load(src).summary()}")
    return 0


def cmd_warm(a) -> int:
    from .curate.warm import warm

    url = a.url or os.environ.get("ENRICH_URL")
    if not url:
        print("Set --url or ENRICH_URL (e.g. https://ghostwrapped-enrich.<account>.workers.dev/enrich)", file=sys.stderr)
        return 2
    print(warm(url, detect_data.data_dir(), parallel=a.parallel))
    return 0


def cmd_explore(a) -> int:
    from . import explore

    if a.action == "collect":
        url = a.url or os.environ.get("ENRICH_URL")
        if not url:
            print("Set --url or ENRICH_URL", file=sys.stderr)
            return 2
        print(explore.collect(url, ai_sample=a.ai_sample))
    elif a.action == "crawl":
        url = a.url or os.environ.get("ENRICH_URL")
        if not url:
            print("Set --url or ENRICH_URL", file=sys.stderr)
            return 2
        print(explore.crawl(url, max_candidates=a.max_candidates))
    elif a.action == "verify-musicbrainz":
        url = a.url or os.environ.get("ENRICH_URL")
        if not url:
            print("Set --url or ENRICH_URL", file=sys.stderr)
            return 2
        print(explore.verify_musicbrainz(url))
    elif a.action == "survey":
        url = a.url or os.environ.get("ENRICH_URL")
        if not url:
            print("Set --url or ENRICH_URL", file=sys.stderr)
            return 2
        print(explore.survey(url))
    else:
        out = Path(a.out) if a.out else Path(__file__).resolve().parents[2] / "web/public/explore.json"
        print(explore.build(out))
    return 0


def cmd_curate_discogs(a) -> int:
    from .curate import discogs

    print(discogs.build(Path(a.releases), Path(a.artists) if a.artists else None))
    return 0


def cmd_curate_musicbrainz(a) -> int:
    from .curate import musicbrainz

    print(musicbrainz.build())
    return 0


def cmd_serve(a) -> int:
    from .server import serve

    serve(a.host, a.port, a.allow_origin, use_spotify=not a.no_spotify)
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="ghostwrapped", description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)

    an = sub.add_parser("analyze", help="analyse a Spotify privacy export (.zip or folder)")
    an.add_argument("export")
    g = an.add_mutually_exclusive_group()
    g.add_argument("--year", type=int, help="calendar year (default: latest in the export)")
    g.add_argument("--all", action="store_true", help="analyse every year in the export")
    an.add_argument("--tz", help="IANA timezone for hour/month stats (default: system)")
    an.add_argument("--offline", action="store_true", help="name-list matching only, no network")
    an.add_argument("--no-spotify", action="store_true", help="skip Spotify API even if credentials are set")
    an.add_argument("--max-tracks", type=int, help="only look up the N most-played tracks")
    an.add_argument("--workers", type=int, default=6)
    an.add_argument("--report", help="write a Wrapped-style HTML report here")
    an.add_argument("--json", help="write aggregate stats JSON here")
    an.add_argument("--dump-tracks", help="write per-track info + scores (for curation) here")
    an.set_defaults(fn=cmd_analyze)

    rf = sub.add_parser("refresh-ai-list", help="rebuild data/ai_artists.csv from community lists")
    rf.set_defaults(fn=cmd_refresh_ai_list)

    bd = sub.add_parser("build-data", help="bundle detection data as JSON for the web app")
    bd.add_argument("--src", help="detection data dir (default: repo data/)")
    bd.add_argument("--out", default=str(Path(__file__).resolve().parents[2] / "web/src/generated/detection.json"))
    bd.set_defaults(fn=cmd_build_data)

    wm = sub.add_parser("warm", help="pre-load the shared lookup cache with mood playlists + known ghost artists")
    wm.add_argument("--url", help="enrichment endpoint (default: $ENRICH_URL)")
    wm.add_argument("--parallel", type=int, default=2)
    wm.set_defaults(fn=cmd_warm)

    ex = sub.add_parser("explore", help="weekly ghost/AI artist stats for the site's Explore section")
    ex.add_argument("action", choices=["collect", "build", "crawl", "verify-musicbrainz", "survey"])
    ex.add_argument("--max-candidates", type=int, default=1500)
    ex.add_argument("--url", help="enrichment endpoint for collect (default: $ENRICH_URL)")
    ex.add_argument("--ai-sample", type=int, default=250)
    ex.add_argument("--out", help="build output (default: web/public/explore.json)")
    ex.set_defaults(fn=cmd_explore)

    cd = sub.add_parser("curate-discogs", help="artists on supplier labels from Discogs data dumps (CC0)")
    cd.add_argument("--releases", required=True, help="discogs_YYYYMMDD_releases.xml.gz")
    cd.add_argument("--artists", help="discogs_YYYYMMDD_artists.xml.gz (adds real names and aliases)")
    cd.set_defaults(fn=cmd_curate_discogs)

    cm = sub.add_parser("curate-musicbrainz", help="artists on supplier labels from MusicBrainz (CC0), with Spotify links")
    cm.set_defaults(fn=cmd_curate_musicbrainz)

    sv = sub.add_parser("serve", help="run the enrichment API used by the web app")
    sv.add_argument("--host", default="127.0.0.1")
    sv.add_argument("--port", type=int, default=8787)
    sv.add_argument("--allow-origin", default="*")
    sv.add_argument("--no-spotify", action="store_true")
    sv.set_defaults(fn=cmd_serve)

    a = ap.parse_args(argv)
    return a.fn(a)


if __name__ == "__main__":
    raise SystemExit(main())
