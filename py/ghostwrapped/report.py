"""Render stats into a self-contained, Wrapped-style HTML story."""

from __future__ import annotations

from pathlib import Path

from jinja2 import Environment, PackageLoader, select_autoescape

REASONS = {
    "trackdone": "the previous song ended",
    "autoplay": "autoplay",
    "clickrow": "you picked it",
    "playbtn": "you pressed play",
    "fwdbtn": "you skipped to it",
    "backbtn": "you went back to it",
    "appload": "the app opened",
    "remote": "another device",
    "trackerror": "a playback error",
}
DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


def _hour(h: int) -> str:
    return f"{(h % 12) or 12}{'am' if h < 12 else 'pm'}"


def _range(pct: dict) -> str:
    lo, hi = pct["low"], pct["high"]
    fmt = lambda v: f"{v:.1f}".rstrip("0").rstrip(".") if v < 10 else f"{v:.0f}"
    return f"{fmt(lo)}%" if abs(hi - lo) < 0.05 else f"{fmt(lo)}–{fmt(hi)}%"


def render(stats: dict) -> str:
    env = Environment(loader=PackageLoader("ghostwrapped", "templates"), autoescape=select_autoescape())
    env.filters["hour"] = _hour
    env.filters["range"] = _range
    env.filters["reason"] = lambda r: REASONS.get(r, r)
    return env.get_template("report.html.j2").render(s=stats, days=DAYS)


def write(stats: dict, path: str | Path) -> None:
    Path(path).write_text(render(stats), encoding="utf-8")
