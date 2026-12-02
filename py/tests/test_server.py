import pytest

from ghostwrapped.server import validate


def test_accepts_catalog_ids_only():
    items = validate({"items": [{"key": "spotify:4uLU6hMCjMI75M1A2tKUQC", "track_id": "4uLU6hMCjMI75M1A2tKUQC"},
                                {"key": "name:a\x1fb", "artist": "A", "title": "B"}]})
    assert items[0][3] == "4uLU6hMCjMI75M1A2tKUQC" and items[1][1:3] == ("A", "B")


@pytest.mark.parametrize("item", [
    {"key": "k", "track_id": "4uLU6hMCjMI75M1A2tKUQC", "ts": "2025-01-01T00:00:00Z"},  # history fields refused
    {"key": "k", "artist": "A", "title": "B", "ms_played": 1000},
    {"key": "k", "track_id": "../../etc"},
    {"key": "k", "title": "B"},
    {"key": "k", "artist_id": "nope"},
])
def test_rejects_history_and_junk(item):
    with pytest.raises(ValueError):
        validate({"items": [item]})


def test_batch_limit():
    with pytest.raises(ValueError):
        validate({"items": [{"key": "k", "artist": "a", "title": "b"}] * 501})


def test_artist_checks():
    items = validate({"items": [{"key": "a", "artist_id": "0C0XlULifJtAgn6ZNCW2eu"}, {"key": "b", "artist": "Maya \u00c5str\u00f6m"}]})
    assert items[0][4] == "0C0XlULifJtAgn6ZNCW2eu" and items[1][1] == "Maya \u00c5str\u00f6m"
