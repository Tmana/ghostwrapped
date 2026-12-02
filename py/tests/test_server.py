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
    {"key": "k", "artist": "A"},
])
def test_rejects_history_and_junk(item):
    with pytest.raises(ValueError):
        validate({"items": [item]})


def test_batch_limit():
    with pytest.raises(ValueError):
        validate({"items": [{"key": "k", "artist": "a", "title": "b"}] * 501})
