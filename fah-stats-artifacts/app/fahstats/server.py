"""HTTP server, JSON API and background snapshot collector. Standard library only."""

import json
import logging
import mimetypes
import os
import signal
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from . import config as config_mod
from .fah_api import FahApi, FahApiError
from .runs import run_deltas
from .schedule import next_run_time
from .store import Store

log = logging.getLogger("fahstats")


def _now():
    return datetime.now(timezone.utc)


def _iso(dt):
    return dt.isoformat(timespec="seconds") if dt else None


class App:
    def __init__(self, cfg, api=None, store=None):
        self.cfg = cfg
        self.api = api or FahApi(cfg.api_url)
        self.store = store or Store(cfg.db_path)
        self._team_lock = threading.Lock()
        self._team_cache = None  # (fetched_at, payload)
        self._donor_lock = threading.Lock()
        self._donor = None  # latest donor payload from the API
        self._donor_fetched_at = None
        self._last_error = None
        self._stop = threading.Event()

    # -- collector ---------------------------------------------------------

    def _fetch_donor(self):
        """Fetch the donor's current totals for the page. Raises FahApiError."""
        donor = self.api.donor(self.cfg.donor)
        with self._donor_lock:
            self._donor, self._donor_fetched_at = donor, _now()
        return donor

    def snapshot(self):
        """Record the donor's current totals. Returns True on success."""
        try:
            donor = self._fetch_donor()
        except FahApiError as exc:
            self._last_error = str(exc)
            log.warning("snapshot failed: %s", exc)
            return False
        self.store.add_snapshot(self.cfg.donor, donor.get("score", 0),
                                donor.get("wus", 0), donor.get("rank"))
        self._last_error = None
        log.info("snapshot %s score=%s wus=%s", self.cfg.donor,
                 donor.get("score"), donor.get("wus"))
        return True

    def run_collector(self):
        """Take a snapshot at every slot (see schedule.next_run_time).

        Only an empty database gets a snapshot at startup. Otherwise a restart
        waits for the next slot, so it never adds a run off the schedule.
        """
        interval = self.cfg.snapshot_interval
        if self.store.last_snapshot_time(self.cfg.donor) is None:
            self.snapshot()
        while True:
            slot = next_run_time(time.time(), interval)
            log.info("next collection run at %s",
                     datetime.fromtimestamp(slot, timezone.utc).isoformat(timespec="seconds"))
            # Loop in case the wait wakes a little before the slot.
            while (remaining := slot - time.time()) > 0:
                if self._stop.wait(remaining):
                    return
            self.snapshot()

    def stop(self):
        self._stop.set()

    # -- API payloads ------------------------------------------------------

    def team_payload(self):
        with self._team_lock:
            cached = self._team_cache
            if cached and time.monotonic() - cached[0] < self.cfg.team_cache_seconds:
                return cached[1]
            try:
                team = self.api.team(self.cfg.team_id)
                members = self.api.team_members(self.cfg.team_id)
            except FahApiError as exc:
                if cached:  # serve stale data rather than an error
                    log.warning("team refresh failed, serving cached data: %s", exc)
                    return cached[1]
                raise
            donor_pos = next((i + 1 for i, m in enumerate(members)
                              if m.get("name") == self.cfg.donor), None)
            payload = {
                "team": {k: team.get(k) for k in ("id", "name", "score", "wus", "rank")},
                "member_count": len(members),
                "top": [dict(m, position=i + 1) for i, m in enumerate(members[: self.cfg.top_n])],
                "donor": self.cfg.donor,
                "donor_position": donor_pos,
                "fetched_at": _iso(_now()),
            }
            self._team_cache = (time.monotonic(), payload)
            return payload

    def donor_payload(self):
        with self._donor_lock:
            donor, fetched_at = self._donor, self._donor_fetched_at
        if donor is None:
            # First page view after a restart: fetch the totals for the tiles,
            # but don't store them, so the chart stays on the run schedule.
            self._fetch_donor()
            with self._donor_lock:
                donor, fetched_at = self._donor, self._donor_fetched_at
        snaps = self.store.snapshots(self.cfg.donor)
        return {
            "donor": {k: donor.get(k) for k in
                      ("name", "id", "score", "wus", "rank", "users", "active_7", "active_50", "last")},
            "team_id": self.cfg.team_id,
            "timezone": str(self.cfg.timezone),
            "snapshot_count": len(snaps),
            "first_snapshot": _iso(snaps[0][0]) if snaps else None,
            "last_snapshot": _iso(snaps[-1][0]) if snaps else None,
            "snapshot_interval_seconds": self.cfg.snapshot_interval,
            "runs": run_deltas(snaps, self.cfg.snapshot_interval),
            "fetched_at": _iso(fetched_at),
            "last_error": self._last_error,
        }


def make_handler(app):
    static_root = os.path.realpath(app.cfg.static_dir)

    class Handler(BaseHTTPRequestHandler):
        server_version = "fah-stats"

        def log_message(self, fmt, *args):
            if not self.path.startswith("/healthz"):
                log.info("%s %s", self.address_string(), fmt % args)

        def _send(self, status, body, ctype, extra=None):
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Content-Type-Options", "nosniff")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _json(self, status, obj):
            self._send(status, json.dumps(obj).encode(), "application/json",
                       {"Cache-Control": "no-store"})

        def do_HEAD(self):
            self.do_GET()

        def do_GET(self):
            path = urlparse(self.path).path
            try:
                if path == "/healthz":
                    return self._send(200, b"ok\n", "text/plain")
                if path == "/api/team":
                    return self._json(200, app.team_payload())
                if path == "/api/donor":
                    return self._json(200, app.donor_payload())
                if path.startswith("/api/"):
                    return self._json(404, {"error": "not found"})
                return self._static(path)
            except FahApiError as exc:
                return self._json(502, {"error": str(exc)})
            except Exception:
                log.exception("error serving %s", path)
                return self._json(500, {"error": "internal error"})

        def _static(self, path):
            rel = "index.html" if path in ("", "/") else path.lstrip("/")
            full = os.path.realpath(os.path.join(static_root, rel))
            if not full.startswith(static_root + os.sep) or not os.path.isfile(full):
                return self._send(404, b"not found\n", "text/plain")
            ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype.endswith("javascript"):
                ctype += "; charset=utf-8"
            with open(full, "rb") as f:
                body = f.read()
            return self._send(200, body, ctype, {"Cache-Control": "no-cache"})

    return Handler


def main():
    logging.basicConfig(level=logging.INFO,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    cfg = config_mod.load()
    os.makedirs(os.path.dirname(cfg.db_path) or ".", exist_ok=True)
    app = App(cfg)
    collector = threading.Thread(target=app.run_collector, name="collector", daemon=True)
    collector.start()

    server = ThreadingHTTPServer((cfg.host, cfg.port), make_handler(app))
    server.daemon_threads = True

    def shutdown(signum, _frame):
        log.info("signal %s, shutting down", signum)
        app.stop()
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    log.info("serving on %s:%s (team %s, donor %s)", cfg.host, cfg.port, cfg.team_id, cfg.donor)
    server.serve_forever()
    app.store.close()


if __name__ == "__main__":
    main()
