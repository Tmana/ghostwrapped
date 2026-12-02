import json

from ghostwrapped import explore


def test_parse_count():
    assert explore.parse_count("21.2", "M") == 21_200_000
    assert explore.parse_count("89.5", "K") == 89_500
    assert explore.parse_count("1,234", "") == 1234
    m = explore.LISTENERS_RE.search('content="Artist · 89.5K monthly listeners."')
    assert m and explore.parse_count(*m.groups()) == 89_500


def test_build_from_snapshot(tmp_path, monkeypatch):
    d = tmp_path / "explore"
    d.mkdir()
    (d / "deezer_ai_share.yaml").write_text("- { date: 2025-01-24, pct: 10, source: 'https://example.org' }\n")
    snap = {
        "date": "2026-12-02",
        "playlists": [{"id": "p", "name": "Deep Focus", "tracks": 100, "matched": 98, "ghost_pct": 40.0, "ai_pct": 2.0,
                       "ghost_confirmed": 30, "ghost_likely": 10, "ai_confirmed": 2, "ai_likely": 0}],
        "ghost_artists": [
            {"spotify_id": "a", "name": "Ghost A", "monthly_listeners": 500_000, "deezer_fans": 20, "label": "Overtone Studios",
             "release_dates": ["2019-01-01", "2020-05-01"], "evidence": "x", "source": "https://example.org", "playlists": ["Deep Focus"], "tier": "confirmed"},
            {"spotify_id": "b", "name": "Ghost B", "monthly_listeners": None, "label": "Overtone Studios"},
        ],
        "ai_artists": [
            {"spotify_id": "c", "name": "Bot C", "monthly_listeners": 2_000_000, "release_dates": ["2025-03-01"]},
            {"spotify_id": "d", "name": "Bot D", "monthly_listeners": 300, "release_dates": ["2025-03-09", "2025-06-01"]},
            {"spotify_id": "e", "name": "Bot E", "monthly_listeners": 50_000, "release_dates": ["2025-05-01"]},
        ],
        "ai_list_growth": [{"month": "2025-06", "artists": 900}],
        "ai_list_size": 11000,
        "ai_list_source": "https://github.com/CennoxX/spotify-ai-blocker",
    }
    (d / "latest.json").write_text(json.dumps(snap))
    explore._append_history(d, snap)
    explore._append_history(d, snap)  # same day twice: replaced, not duplicated
    monkeypatch.setattr(explore, "explore_dir", lambda: d)
    out = tmp_path / "explore.json"
    explore.build(out)
    r = json.loads(out.read_text())
    assert r["updated"] == "2026-12-02"
    assert [a["name"] for a in r["ghost"]["top"]] == ["Ghost A"]  # unmeasured artists left out of rankings
    assert r["ghost"]["by_label"] == [{"label": "Named in reporting", "artists": 2}]
    assert r["ghost"]["releases_by_year"] == [{"year": "2019", "releases": 1, "partial": False}, {"year": "2020", "releases": 1, "partial": False}]
    assert "deezer_fans" not in r["ai"]["top"][0]
    assert [a["name"] for a in r["ai"]["top"]] == ["Bot C", "Bot E", "Bot D"]
    assert {b["bucket"]: b["artists"] for b in r["ai"]["listener_buckets"]}["Under 1K"] == 1
    assert r["ai"]["debuts"] == [{"month": "2025-03", "new": 2, "total": 2}, {"month": "2025-04", "new": 0, "total": 2},
                                 {"month": "2025-05", "new": 1, "total": 3}]
    assert r["history"]["playlist_share"] == [{"date": "2026-12-02", "ghost_pct": 40.0, "ai_pct": 2.0}]
    assert "release_dates" not in r["ghost"]["top"][0]


def test_company_of():
    assert explore.company_of("Released via Overtone Studios (\u201cOvertone Studios\u201d)") == "Overtone Studios"
    assert explore.company_of("Artist also releases via Epidemic Sound (\u201cEpidemic Sound\u201d)") == "Epidemic Sound"
    assert explore.company_of("Maya \u00c5str\u00f6m is reported as a pseudonym of Johan R\u00f6hr") == "Johan R\u00f6hr"
    assert explore.company_of("X was named as an alleged fake artist") == "Named in reporting"
