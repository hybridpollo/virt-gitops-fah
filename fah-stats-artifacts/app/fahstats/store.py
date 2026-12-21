"""SQLite storage for the donor's snapshots.

The FAH API reports only running totals, never history, so the app records the
totals on a schedule and works out per-day numbers from the differences.

The database lives on a PersistentVolume that may be NFS. SQLite's WAL mode does
not work over NFS, so this keeps the default rollback journal and only one
process (this app) ever opens the file.
"""

import sqlite3
import threading
from datetime import datetime, timezone

SCHEMA = """
CREATE TABLE IF NOT EXISTS donor_snapshot (
    ts     TEXT    NOT NULL,  -- UTC, ISO 8601
    donor  TEXT    NOT NULL,
    score  INTEGER NOT NULL,
    wus    INTEGER NOT NULL,
    rank   INTEGER,
    PRIMARY KEY (donor, ts)
);
"""


class Store:
    def __init__(self, path):
        self._conn = sqlite3.connect(path, check_same_thread=False, timeout=30)
        self._lock = threading.Lock()
        with self._lock, self._conn:
            self._conn.executescript(SCHEMA)

    def add_snapshot(self, donor, score, wus, rank, ts=None):
        ts = ts or datetime.now(timezone.utc)
        with self._lock, self._conn:
            self._conn.execute(
                "INSERT OR REPLACE INTO donor_snapshot (ts, donor, score, wus, rank) "
                "VALUES (?, ?, ?, ?, ?)",
                (ts.isoformat(timespec="seconds"), donor, int(score), int(wus), rank),
            )

    def snapshots(self, donor):
        """All snapshots for the donor, oldest first, as (datetime, score, wus)."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT ts, score, wus FROM donor_snapshot WHERE donor = ? ORDER BY ts",
                (donor,),
            ).fetchall()
        return [(datetime.fromisoformat(ts), score, wus) for ts, score, wus in rows]

    def last_snapshot_time(self, donor):
        """Time of the donor's latest snapshot, or None if there are none."""
        with self._lock:
            row = self._conn.execute(
                "SELECT MAX(ts) FROM donor_snapshot WHERE donor = ?", (donor,)
            ).fetchone()
        return datetime.fromisoformat(row[0]) if row and row[0] else None

    def close(self):
        self._conn.close()
