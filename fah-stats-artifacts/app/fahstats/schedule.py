"""When collection runs happen."""


def next_run_time(now, interval):
    """The first run slot strictly after `now` (Unix seconds).

    Slots are whole multiples of `interval` counted from the Unix epoch, so a
    1800-second interval runs at :00 and :30 past every hour, in any time zone
    whose offset from UTC is a whole number of hours, and the slots stay the
    same across restarts.
    """
    return (int(now // interval) + 1) * interval
