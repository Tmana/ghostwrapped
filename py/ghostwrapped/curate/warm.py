"""Pre-load the shared lookup cache (the Cloudflare Worker's D1) with likely-to-be-pasted tracks:
Spotify mood playlists (data/warm.yaml) and every curated ghost-artist alias.

Runs against the public API exactly like the web app does, so it respects the per-request call
budget and re-sends `deferred` keys. Safe to re-run: cached items cost nothing.
"""

from __future__ import annotations

import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests
import yaml

from ..ingest import norm

BATCH = 50
MAX_TRIES = 6


def _post(session: requests.Session, url: str, body: dict) -> dict:
    for attempt in range(4):
        try:
            r = session.post(url, json=body, timeout=90)
            if r.status_code < 500:
                r.raise_for_status()
                return r.json()
        except requests.RequestException:
            pass
        time.sleep(2 ** attempt)
    raise RuntimeError(f"{url} kept failing")


def collect(enrich_url: str, data_dir: Path, session: requests.Session, log=print) -> list[dict]:
    expand_url = enrich_url.rsplit("/enrich", 1)[0] + "/expand"
    items: dict[str, dict] = {}
    for pl in yaml.safe_load((data_dir / "warm.yaml").read_text())["playlists"]:
        lists = _post(session, expand_url, {"links": [{"kind": "playlist", "id": pl["id"]}]}).get("lists") or []
        tracks = lists[0]["tracks"] if lists else []
        log(f"  {pl['name']}: {len(tracks)} tracks")
        for t in tracks:
            items.setdefault(f"spotify:{t['id']}", {"key": f"spotify:{t['id']}", "track_id": t["id"]})
    for a in yaml.safe_load((data_dir / "pfc_artists.yaml").read_text()):
        k = f"artist:{norm(a['name'])}"
        items.setdefault(k, {"key": k, "artist": a["name"], "fans": True})
    return list(items.values())


def warm(enrich_url: str, data_dir: Path, parallel: int = 2, log=print) -> dict:
    session = requests.Session()
    session.headers["User-Agent"] = "ghostwrapped-warm/0.1 (+https://github.com/Tmana/ghostwrapped)"
    items = collect(enrich_url, data_dir, session, log)
    log(f"warming {len(items)} items")
    tries: dict[str, int] = {}
    queue = [items[i:i + BATCH] for i in range(0, len(items), BATCH)]
    found = done = 0
    t0 = time.time()
    while queue:
        rounds, queue = queue[:parallel], queue[parallel:]
        with ThreadPoolExecutor(parallel) as pool:
            results = list(pool.map(lambda b: (b, _post(session, enrich_url, {"items": b})), rounds))
        retry: list[dict] = []
        for batch, res in results:
            by_key = {it["key"]: it for it in batch}
            for k, v in (res.get("tracks") or {}).items():
                done += 1
                found += bool(v.get("sources"))
            for k in res.get("deferred") or []:
                tries[k] = tries.get(k, 0) + 1
                if tries[k] < MAX_TRIES:
                    retry.append(by_key[k])
        if retry:
            queue.extend(retry[i:i + BATCH] for i in range(0, len(retry), BATCH))
        log(f"  {done}/{len(items)} done, {len(retry)} deferred, {time.time() - t0:.0f}s")
    return {"items": len(items), "done": done, "found": found, "seconds": round(time.time() - t0)}
