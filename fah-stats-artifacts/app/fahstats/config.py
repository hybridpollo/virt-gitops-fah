"""Settings, all read from environment variables."""

import os
from dataclasses import dataclass


def _int(name, default):
    value = os.environ.get(name)
    return int(value) if value else default


@dataclass(frozen=True)
class Config:
    team_id: int
    donor: str
    api_url: str
    db_path: str
    snapshot_interval: int
    team_cache_seconds: int
    top_n: int
    timezone: str
    host: str
    port: int
    static_dir: str


def load():
    here = os.path.dirname(os.path.abspath(__file__))
    return Config(
        team_id=_int("FAH_TEAM_ID", 11812),
        donor=os.environ.get("FAH_DONOR", "hybridpollo_alberto"),
        api_url=os.environ.get("FAH_API_URL", "https://api.foldingathome.org").rstrip("/"),
        db_path=os.environ.get("DB_PATH", "/data/fah-stats.db"),
        # Runs land on whole multiples of this since the Unix epoch; 3600 means
        # the top of every hour. The charts group runs into hours and days.
        snapshot_interval=_int("SNAPSHOT_INTERVAL_SECONDS", 3600),
        team_cache_seconds=_int("TEAM_CACHE_SECONDS", 600),
        top_n=_int("TOP_N", 50),
        # The time zone the charts use for their time axis and tooltips.
        timezone=os.environ.get("STATS_TIMEZONE", "UTC"),
        host=os.environ.get("HOST", "0.0.0.0"),
        port=_int("PORT", 8080),
        static_dir=os.environ.get("STATIC_DIR", os.path.join(os.path.dirname(here), "static")),
    )
