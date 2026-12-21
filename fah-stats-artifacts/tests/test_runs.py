import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))

from fahstats.runs import run_deltas  # noqa: E402

T0 = datetime(2026, 12, 21, 0, 25, tzinfo=timezone.utc)


def at(minutes):
    return T0 + timedelta(minutes=minutes)


class RunDeltasTest(unittest.TestCase):
    def test_empty_and_single(self):
        self.assertEqual(run_deltas([], 1800), [])
        self.assertEqual(run_deltas([(T0, 10, 1)], 1800), [])

    def test_one_entry_per_run_after_the_first(self):
        snaps = [(at(0), 1000, 10), (at(30), 1500, 12), (at(60), 1500, 12), (at(90), 1700, 13)]
        out = run_deltas(snaps, 1800)
        self.assertEqual([(r["score"], r["wus"]) for r in out], [(500, 2), (0, 0), (200, 1)])
        self.assertEqual([r["t"] for r in out],
                         ["2026-12-21T00:55:00+00:00", "2026-12-21T01:25:00+00:00",
                          "2026-12-21T01:55:00+00:00"])
        self.assertEqual({r["secs"] for r in out}, {1800})
        self.assertFalse(any(r["gap"] for r in out))

    def test_long_interval_is_a_gap(self):
        out = run_deltas([(at(0), 0, 0), (at(30), 10, 1), (at(150), 90, 4)], 1800)
        self.assertEqual([r["gap"] for r in out], [False, True])
        self.assertEqual(out[1]["secs"], 7200)

    def test_never_negative(self):
        out = run_deltas([(at(0), 500, 5), (at(30), 400, 4)], 1800)
        self.assertEqual((out[0]["score"], out[0]["wus"]), (0, 0))


if __name__ == "__main__":
    unittest.main()
