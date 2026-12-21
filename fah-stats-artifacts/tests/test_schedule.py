import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))

from fahstats.schedule import next_run_time  # noqa: E402


def epoch(h, m, s=0):
    return datetime(2026, 12, 21, h, m, s, tzinfo=timezone.utc).timestamp()


def clock(ts):
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%H:%M:%S")


class NextRunTimeTest(unittest.TestCase):
    def test_half_hour_slots(self):
        self.assertEqual(clock(next_run_time(epoch(14, 25, 42), 1800)), "14:30:00")
        self.assertEqual(clock(next_run_time(epoch(14, 30, 1), 1800)), "15:00:00")

    def test_exactly_on_a_slot_moves_to_the_next(self):
        # Prevents a second run in the same slot when the wait wakes on time.
        self.assertEqual(clock(next_run_time(epoch(15, 0), 1800)), "15:30:00")

    def test_other_intervals(self):
        self.assertEqual(clock(next_run_time(epoch(14, 7), 900)), "14:15:00")
        self.assertEqual(clock(next_run_time(epoch(14, 7), 3600)), "15:00:00")


if __name__ == "__main__":
    unittest.main()
