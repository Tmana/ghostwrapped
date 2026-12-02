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


def _post(session: requests.Session, url: str, body: dict, log=print) -> dict | None:
    """POST with retries; None if the service keeps failing (the caller splits or skips the batch)."""
    status = "?"
    for attempt in range(3):
        try:
            r = session.post(url, json=body, timeout=90)
            status = str(r.status_code)
            if r.status_code < 500:
                r.raise_for_status()
                return r.json()
        except requests.RequestException as e:
            status = type(e).__name__
        time.sleep(2 ** attempt)
    log(f"  batch of {len(body.get('items') or body.get('links') or [])} failed ({status})")
    return None


def expand_playlist(session: requests.Session, enrich_url: str, playlist_id: str, log=print) -> list[dict]:
    expand_url = enrich_url.rsplit("/enrich", 1)[0] + "/expand"
    lists = (_post(session, expand_url, {"links": [{"kind": "playlist", "id": playlist_id}]}, log) or {}).get("lists") or []
    return lists[0]["tracks"] if lists else []


def collect(enrich_url: str, data_dir: Path, session: requests.Session, log=print) -> list[dict]:
    items: dict[str, dict] = {}
    for pl in yaml.safe_load((data_dir / "warm.yaml").read_text())["playlists"]:
        tracks = expand_playlist(session, enrich_url, pl["id"], log)
        log(f"  {pl['name']}: {len(tracks)} tracks")
        for t in tracks:
            items.setdefault(f"spotify:{t['id']}", {"key": f"spotify:{t['id']}", "track_id": t["id"]})
    for a in yaml.safe_load((data_dir / "pfc_artists.yaml").read_text()):
        k = f"artist:{norm(a['name'])}"
        items.setdefault(k, {"key": k, "artist": a["name"], "fans": True})
    return list(items.values())


def enrich_remote(session: requests.Session, enrich_url: str, items: list[dict], parallel: int = 2,
                  log=print) -> dict[str, dict]:
    """Look items up through the public API (batches, deferred re-sends, split-and-skip on failure)."""
    tries: dict[str, int] = {}
    queue = [items[i:i + BATCH] for i in range(0, len(items), BATCH)]
    out: dict[str, dict] = {}
    skipped = 0
    t0 = time.time()
    while queue:
        rounds, queue = queue[:parallel], queue[parallel:]
        with ThreadPoolExecutor(parallel) as pool:
            results = list(pool.map(lambda b: (b, _post(session, enrich_url, {"items": b}, log)), rounds))
        retry: list[dict] = []
        for batch, res in results:
            if res is None:  # keep failing: halve the batch to isolate a bad item, then skip it
                if len(batch) > 1:
                    half = len(batch) // 2
                    queue.extend([batch[:half], batch[half:]])
                else:
                    skipped += 1
                continue
            by_key = {it["key"]: it for it in batch}
            out.update(res.get("tracks") or {})
            for k in res.get("deferred") or []:
                tries[k] = tries.get(k, 0) + 1
                if tries[k] < MAX_TRIES:
                    retry.append(by_key[k])
        if retry:
            queue.extend(retry[i:i + BATCH] for i in range(0, len(retry), BATCH))
        log(f"  {len(out)}/{len(items)} done, {len(retry)} deferred, {skipped} skipped, {time.time() - t0:.0f}s")
    return out


def session_for() -> requests.Session:
    session = requests.Session()
    session.headers["User-Agent"] = "ghostwrapped/0.1 (+https://github.com/Tmana/ghostwrapped)"
    return session


def warm(enrich_url: str, data_dir: Path, parallel: int = 2, log=print) -> dict:
    session = session_for()
    items = collect(enrich_url, data_dir, session, log)
    log(f"warming {len(items)} items")
    t0 = time.time()
    out = enrich_remote(session, enrich_url, items, parallel, log)
    found = sum(bool(v.get("sources")) for v in out.values())
    return {"items": len(items), "done": len(out), "found": found, "seconds": round(time.time() - t0)}
