"""Local enrichment server for the web app (same contract as server/supabase/functions/enrich).

POST /enrich  {"items": [{"key", "artist", "title", "track_id"}...]}  ->  {"tracks": {key: TrackInfo}}

Only catalog identifiers are accepted; timestamps or play counts are rejected so the
privacy promise ("your history never leaves the browser") is enforced, not just stated.
"""

from __future__ import annotations

import json
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .enrich import Enricher, to_jsonable

MAX_ITEMS = 500
ALLOWED = {"key", "artist", "title", "track_id", "artist_id"}
TRACK_ID_RE = re.compile(r"^[A-Za-z0-9]{22}$")


def validate(body: dict) -> list[tuple[str, str | None, str | None, str | None, str | None]]:
    items = body.get("items")
    if not isinstance(items, list) or not items or len(items) > MAX_ITEMS:
        raise ValueError(f"items must be a list of 1..{MAX_ITEMS}")
    out = []
    for it in items:
        if not isinstance(it, dict) or set(it) - ALLOWED or not isinstance(it.get("key"), str):
            raise ValueError(f"each item may only contain {sorted(ALLOWED)}")
        tid, aid = it.get("track_id"), it.get("artist_id")
        for v, name in ((tid, "track_id"), (aid, "artist_id")):
            if v is not None and not (isinstance(v, str) and TRACK_ID_RE.match(v)):
                raise ValueError(f"bad {name}")
        artist, title = it.get("artist"), it.get("title")
        if not tid and not aid and not isinstance(artist, str):
            raise ValueError("need track_id, artist_id or artist")
        out.append((it["key"][:600], (artist or "")[:300] or None, (title or "")[:300] or None, tid, aid))
    return out


def make_handler(enricher: Enricher, allow_origin: str):
    class H(BaseHTTPRequestHandler):
        def _cors(self):
            self.send_header("Access-Control-Allow-Origin", allow_origin)
            self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")

        def _json(self, code: int, obj) -> None:
            data = json.dumps(obj).encode()
            self.send_response(code)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_OPTIONS(self):
            self.send_response(204)
            self._cors()
            self.end_headers()

        def do_POST(self):
            if self.path.rstrip("/") != "/enrich":
                return self._json(404, {"error": "not found"})
            try:
                n = int(self.headers.get("Content-Length") or 0)
                if n > 1_000_000:
                    raise ValueError("body too large")
                items = validate(json.loads(self.rfile.read(n)))
            except (ValueError, json.JSONDecodeError) as e:
                return self._json(400, {"error": str(e)})
            infos = enricher.enrich_many(items)
            self._json(200, {"tracks": to_jsonable(infos)})

        def log_message(self, fmt, *args):  # keep request lines out of logs (they hold track names)
            pass

    return H


def serve(host: str = "127.0.0.1", port: int = 8787, allow_origin: str = "*", use_spotify: bool = True) -> None:
    httpd = ThreadingHTTPServer((host, port), make_handler(Enricher(use_spotify=use_spotify), allow_origin))
    print(f"ghostwrapped enrichment server on http://{host}:{port}/enrich")
    httpd.serve_forever()
