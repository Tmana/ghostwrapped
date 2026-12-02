import json
import zipfile
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from ghostwrapped import cli, detect_data, ingest, report, stats
from ghostwrapped.enrich import TrackInfo
from ghostwrapped.score import score_all

FIX = Path(__file__).resolve().parents[2] / "data" / "fixtures"
TZ = ZoneInfo("Europe/Stockholm")


@pytest.fixture(scope="module")
def dd():
    return detect_data.load(FIX / "detect")


@pytest.fixture(scope="module")
def infos():
    return {k: TrackInfo.from_json(v) for k, v in json.loads((FIX / "tracks.json").read_text()).items()}


def test_extended_ingest():
    exp = ingest.load_export(FIX / "extended")
    assert exp.format == "extended"
    kinds = {p.kind for p in exp.plays}
    assert kinds == {"music", "podcast", "unknown"}
    music = [p for p in exp.plays if p.kind == "music"]
    assert all(p.track_id and p.key.startswith("spotify:") for p in music)
    assert ingest.latest_year(exp.plays, TZ) == 2025
    assert len(ingest.filter_year(exp.plays, 2025, TZ)) == len(exp.plays) - 1


def test_basic_ingest_and_zip(tmp_path):
    z = tmp_path / "my_spotify_data.zip"
    with zipfile.ZipFile(z, "w") as zf:
        for f in (FIX / "basic").iterdir():
            zf.write(f, f"Spotify Account Data/{f.name}")
    exp = ingest.load_export(z)
    assert exp.format == "basic"
    assert {p.kind for p in exp.plays} == {"music", "podcast"}
    assert all(p.key.startswith("name:") for p in exp.plays if p.kind == "music")


def test_extended_preferred_over_basic(tmp_path):
    for sub in ("extended", "basic"):
        for f in (FIX / sub).iterdir():
            (tmp_path / f.name).write_bytes(f.read_bytes())
    assert ingest.load_export(tmp_path).format == "extended"


def test_no_history_is_a_clear_error(tmp_path):
    (tmp_path / "Userdata.json").write_text("{}")
    with pytest.raises(ValueError, match="No Spotify streaming history"):
        ingest.load_export(tmp_path)


def test_scores_match_golden(dd, infos):
    got = {k: s.to_json() for k, s in score_all(infos, dd).items()}
    assert got == json.loads((FIX / "expected_scores.json").read_text())


def test_scoring_semantics(dd, infos):
    s = score_all(infos, dd)
    assert s["spotify:t07"].ai.tier == "confirmed"  # id match
    assert s["spotify:t10"].ai.tier == "none"  # same name, different Spotify id: namesake
    assert s["spotify:t06"].pfc.tier == "possible"  # heuristics alone never confirm
    assert s["spotify:t01"].ai.tier == s["spotify:t01"].pfc.tier == "none"
    assert s["spotify:t12"].pfc.tier == "none"  # ambiguous alias, popular namesake
    assert s["spotify:t13"].pfc.tier == "likely"  # ambiguous alias, corroborated by obscurity
    # without ids, the namesake can only be a name match
    k = "name:synthia vale\x1fnamesake human"
    assert s[k].ai.tier == "likely"


@pytest.mark.parametrize("fmt", ["extended", "basic"])
def test_stats_match_golden(dd, infos, fmt):
    exp = ingest.load_export(FIX / fmt)
    plays = ingest.filter_year(exp.plays, 2025, TZ)
    got = stats.compute(plays, score_all(infos, dd), infos, dd, TZ, 2025, exp.format)
    got = json.loads(json.dumps(got))  # tuples/sets -> json types, as on disk
    assert got == json.loads((FIX / f"expected_stats_{fmt}.json").read_text())


def test_report_renders(dd, infos):
    st = json.loads((FIX / "expected_stats_extended.json").read_text())
    html = report.render(st)
    assert "Anna Example" in html and "Fjordlight Ensemble" in html
    assert "<script" not in html.lower()


def test_report_handles_nothing_flagged(dd):
    exp = ingest.load_export(FIX / "extended")
    plays = ingest.filter_year(exp.plays, 2025, TZ)
    st = stats.compute(plays, {}, {}, dd, TZ, 2025, "extended")
    assert "Clean ears" in report.render(st)


def test_cli_offline(tmp_path, monkeypatch):
    monkeypatch.setenv("GHOSTWRAPPED_DATA", str(FIX / "detect"))
    out = tmp_path / "r.html"
    js = tmp_path / "s.json"
    assert cli.main(["analyze", str(FIX / "extended"), "--offline", "--tz", "Europe/Stockholm",
                     "--report", str(out), "--json", str(js)]) == 0
    st = json.loads(js.read_text())
    assert st["year"] == 2025
    assert st["pfc"]["tracks_flagged"] == 2  # offline: only alias matches
    assert st["ai"]["pct"]["low"] == 0 and st["ai"]["pct"]["mid"] > 0  # offline name matches are only "likely"
    assert out.read_text().startswith("<!doctype html>")
