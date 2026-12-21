"""Turn cumulative snapshots into the credit earned between collection runs."""


def run_deltas(snapshots, interval_seconds):
    """Return one entry per collection run after the first.

    snapshots:        (aware datetime, score, wus) tuples, oldest first.
    interval_seconds: the configured time between runs.

    Each entry holds the score and work units credited since the previous run,
    the run's time and the seconds since the previous run. `gap` marks a run
    that covers more than twice the usual interval, for example after the app
    was down, so its bar holds more than one run's worth of credit.
    """
    out = []
    for (t0, s0, w0), (t1, s1, w1) in zip(snapshots, snapshots[1:]):
        secs = int((t1 - t0).total_seconds())
        out.append({
            "t": t1.isoformat(timespec="seconds"),
            "secs": secs,
            # Totals only grow; clamp in case the API ever revises one down.
            "score": max(0, s1 - s0),
            "wus": max(0, w1 - w0),
            "gap": secs > 2 * interval_seconds,
        })
    return out
