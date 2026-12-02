"""Regenerate data/fixtures (synthetic exports, enriched track infos, golden outputs).

All names, labels and ids here are fictional. Run after changing scoring/stats on purpose:
    uv run python tests/build_fixtures.py
The web app's tests compare against the same golden files.
"""

from __future__ import annotations

import json
import random
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2] / "data" / "fixtures"
TZ = "Europe/Stockholm"

# (track_id, artist, title, album, info overrides)
CATALOG = [
    ("t01", "The Real Band", "Actual Song", "Real Album",
     {"label": "Big Indie Records", "deezer_artist_fans": 250000, "deezer_artist_albums": 12, "genres": ["Rock"]}),
    ("t02", "Human Singer", "Feelings", "Feelings",
     {"label": "Human Singer", "deezer_artist_fans": 9000, "deezer_artist_albums": 4, "genres": ["Pop"]}),
    ("t03", "Fjordlight Ensemble", "Calm Waters", "Calm Waters",
     {"label": "Nebula Stock Music AB", "genres": ["Relaxation"], "deezer_artist_fans": 40}),
    ("t04", "Ilse Morrow", "Piano for Sleep", "Night Keys",
     {"label": "Ilse Morrow", "p_lines": ["℗ 2024 Quietwave Studios AB"], "genres": ["Classical"], "deezer_artist_fans": 15}),
    ("t05", "Kasper Lind", "Soft Focus", "Soft Focus",
     {"label": "Independent", "isrc": "SEQWV2400017", "genres": ["Ambient"], "deezer_artist_fans": 300}),
    ("t06", "Moss & Ember", "Low Light", "Low Light",
     {"label": "Moss & Ember", "genres": ["Chill Out/Trip-Hop/Lounge"], "deezer_artist_fans": 12}),
    ("t07", "Synthia Vale", "Neon Prompt", "Generated Dreams",
     {"spotify_artist_ids": ["AIVALE0001"], "label": "Synthia Vale", "deezer_artist_fans": 2000}),
    ("t08", "Velvet Circuit", "Model Love", "Model Love",
     {"label": "Velvet Circuit", "deezer_artist_fans": 800}),
    ("t09", "Prompt Kid", "Hyperreal", "Hyperreal",
     {"label": "Prompt Kid", "release_date": "2025-04-01", "deezer_artist_albums": 140, "deezer_artist_fans": 90}),
    ("t10", "Synthia Vale", "Namesake Human", "Different Person",
     {"spotify_artist_ids": ["HUMANVALE9"], "label": "Small Label", "deezer_artist_fans": 5000}),
    ("t11", "Echo Labs Artist", "Synthetic Sunrise", "Synthetic Sunrise",
     {"label": "Autotune Machines Ltd", "deezer_artist_fans": 300}),
    # ambiguous alleged alias: popular namesake must NOT be flagged, obscure one is
    ("t12", "Common Name", "Big Hit", "Big Hit",
     {"label": "Major Label", "deezer_artist_fans": 80000}),
    ("t13", "Lonely Alias", "Rain Loop", "Rain Loop",
     {"label": "Lonely Alias", "deezer_artist_fans": 20}),
    # track not found; only the artist's other albums are known
    ("t14", "Cover Ghost", "Famous Song", "Famous Song",
     {"label": None, "artist_labels": ["Cover Ghost", "Nebula Stock Music AB"], "deezer_artist_fans": 25,
      "sources": ["deezer-artist"]}),
]
# plays per track and typical ms played
WEIGHTS = {"t01": 120, "t02": 80, "t03": 40, "t04": 60, "t05": 25, "t06": 15, "t07": 30,
           "t08": 20, "t09": 10, "t10": 12, "t11": 8,
           "t12": 18, "t13": 9, "t14": 7}


def _info(tid, artist, title, over):
    d = {
        "key": f"spotify:{tid}", "title": title, "artists": [artist],
        "spotify_artist_ids": [f"SPA_{tid}"], "isrc": f"XX{tid.upper()}0000001",
        "label": None, "p_lines": [], "artist_labels": [], "release_date": "2020-01-01", "duration_s": 180,
        "genres": [], "deezer_artist_fans": None, "deezer_artist_albums": None,
        "sources": ["fixture"],
    }
    d.update(over)
    return d


def _plays():
    rng = random.Random(42)
    tz = ZoneInfo(TZ)
    start = datetime(2025, 1, 1, tzinfo=tz)
    rows = []
    for tid, artist, title, album, _ in CATALOG:
        for _ in range(WEIGHTS[tid]):
            day = rng.randrange(365)
            # sleep/focus music clusters at night and work hours; the rest in the evening
            if tid in ("t03", "t04", "t06"):
                hour = rng.choice([0, 1, 2, 23, 22])
            elif tid == "t05":
                hour = rng.choice([9, 10, 11, 14, 15])
            else:
                hour = rng.choice([8, 12, 17, 18, 19, 20])
            local = start + timedelta(days=day, hours=hour, minutes=rng.randrange(60))
            ms = rng.choice([180000, 175000, 90000, 12000])
            rows.append((local.astimezone(timezone.utc), ms, tid, artist, title, album,
                         rng.choice(["trackdone", "clickrow", "autoplay", "fwdbtn"]), rng.random() < .4))
    rows.sort()
    return rows


def main():
    if ROOT.exists():
        shutil.rmtree(ROOT)
    (ROOT / "extended").mkdir(parents=True)
    (ROOT / "basic").mkdir()
    (ROOT / "detect").mkdir()

    rows = _plays()
    ext = [{
        "ts": ts.strftime("%Y-%m-%dT%H:%M:%SZ"), "platform": "android", "ms_played": ms,
        "conn_country": "SE", "ip_addr": "0.0.0.0",
        "master_metadata_track_name": title, "master_metadata_album_artist_name": artist,
        "master_metadata_album_album_name": album, "spotify_track_uri": f"spotify:track:{tid}",
        "episode_name": None, "episode_show_name": None, "spotify_episode_uri": None,
        "reason_start": reason, "reason_end": "trackdone", "shuffle": shuffle, "skipped": False,
        "offline": False, "offline_timestamp": None, "incognito_mode": False,
        "some_future_field": "ignored",
    } for ts, ms, tid, artist, title, album, reason, shuffle in rows]
    ext.append({"ts": "2025-06-01T10:00:00Z", "ms_played": 1800000, "master_metadata_track_name": None,
                "master_metadata_album_artist_name": None, "spotify_track_uri": None,
                "episode_name": "Ep 1", "episode_show_name": "A Podcast",
                "spotify_episode_uri": "spotify:episode:p1"})
    ext.append({"ts": "2025-06-02T10:00:00Z", "ms_played": 60000, "master_metadata_track_name": None,
                "master_metadata_album_artist_name": None, "spotify_track_uri": None})
    ext.append({"ts": "2024-12-31T10:00:00Z", "ms_played": 200000, "master_metadata_track_name": "Actual Song",
                "master_metadata_album_artist_name": "The Real Band", "spotify_track_uri": "spotify:track:t01"})
    (ROOT / "extended" / "Streaming_History_Audio_2024-2025_0.json").write_text(json.dumps(ext, indent=1))

    basic = [{"endTime": ts.strftime("%Y-%m-%d %H:%M"), "artistName": artist, "trackName": title, "msPlayed": ms}
             for ts, ms, tid, artist, title, album, _, _ in rows]
    (ROOT / "basic" / "StreamingHistory_music_0.json").write_text(json.dumps(basic, indent=1))
    (ROOT / "basic" / "StreamingHistory_podcast_0.json").write_text(json.dumps(
        [{"endTime": "2025-06-01 10:00", "podcastName": "A Podcast", "episodeName": "Ep 1", "msPlayed": 1800000}]))

    infos = {f"spotify:{tid}": _info(tid, artist, title, over) for tid, artist, title, _, over in CATALOG}
    # basic export has no ids: same infos keyed by name, without Spotify artist ids
    from ghostwrapped.ingest import norm
    for tid, artist, title, _, over in CATALOG:
        k = f"name:{norm(artist)}\x1f{norm(title)}"
        d = _info(tid, artist, title, over)
        d["key"], d["spotify_artist_ids"] = k, []
        infos[k] = d
    (ROOT / "tracks.json").write_text(json.dumps(infos, indent=1, ensure_ascii=False))

    det = ROOT / "detect"
    shutil.copy(ROOT.parent / "rules.json", det / "rules.json")
    (det / "pfc_labels.yaml").write_text("""\
- id: nebula
  name: Nebula Stock Music
  patterns: ["Nebula Stock Music"]
  confidence: high
  sources: ["https://example.org/nebula"]
- id: quietwave
  name: Quietwave Studios
  patterns: ["Quietwave Studios"]
  isrc_prefixes: ["SEQWV"]
  confidence: medium
  sources: ["https://example.org/quietwave"]
""")
    (det / "pfc_artists.yaml").write_text("""\
- name: Fjordlight Ensemble
  producer: Anna Example
  company: Nebula Stock Music
  sources: ["https://example.org/anna"]
- name: Ilse Morrow
  producer: Anna Example
  sources: ["https://example.org/anna"]
- name: Common Name
  confidence: medium
  ambiguous: true
  sources: ["https://example.org/alleged"]
- name: Lonely Alias
  confidence: medium
  ambiguous: true
  sources: ["https://example.org/alleged"]
""")
    (det / "ai_artists.csv").write_text(
        "name,spotify_id,source\nSynthia Vale,AIVALE0001,https://example.org/ai\nVelvet Circuit,,https://example.org/ai\n")
    (det / "ai_labels.yaml").write_text("""\
- id: autotune-machines
  name: Autotune Machines
  patterns: ["Autotune Machines"]
  confidence: medium
  sources: ["https://example.org/aim"]
""")

    from ghostwrapped import detect_data, ingest, stats
    from ghostwrapped.enrich import TrackInfo
    from ghostwrapped.score import score_all

    dd = detect_data.load(det)
    (det / "detection.json").write_text(json.dumps(detect_data.to_bundle(dd), indent=1, ensure_ascii=False))
    tis = {k: TrackInfo.from_json(v) for k, v in infos.items()}
    scores = score_all(tis, dd)
    (ROOT / "expected_scores.json").write_text(
        json.dumps({k: s.to_json() for k, s in sorted(scores.items())}, indent=1, ensure_ascii=False))
    tz = ZoneInfo(TZ)
    for fmt in ("extended", "basic"):
        exp = ingest.load_export(ROOT / fmt)
        plays = ingest.filter_year(exp.plays, 2025, tz)
        res = stats.compute(plays, scores, tis, dd, tz, 2025, exp.format)
        (ROOT / f"expected_stats_{fmt}.json").write_text(json.dumps(res, indent=1, ensure_ascii=False))
    print(f"fixtures written to {ROOT}")


if __name__ == "__main__":
    main()
