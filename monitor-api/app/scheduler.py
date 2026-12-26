"""Standalone / cron-friendly periodic monitor execution loop for TagPulse Monitor."""

from __future__ import annotations

import logging
import time
from datetime import datetime, timedelta, timezone

from . import db
from .service import execute_monitor_run

logger = logging.getLogger("tagpulse.scheduler")


def is_monitor_due(monitor: dict) -> bool:
    if not monitor.get("enabled"):
        return False
    latest = monitor.get("latest_run")
    if not latest or not latest.get("finished_at"):
        return True
    try:
        finished = datetime.fromisoformat(latest["finished_at"])
        if finished.tzinfo is None:
            finished = finished.replace(tzinfo=timezone.utc)
        interval = timedelta(minutes=int(monitor.get("schedule_interval_minutes", 1440)))
        return datetime.now(timezone.utc) >= finished + interval
    except ValueError:
        return True


def run_due_monitors() -> list[dict]:
    db.init_db()
    executed = []
    for monitor in db.list_monitors():
        if is_monitor_due(monitor):
            logger.info("Running due monitor #%s (%s)", monitor["id"], monitor["url"])
            result = execute_monitor_run(monitor["id"])
            executed.append(result)
    return executed


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    logger.info("TagPulse scheduler started (poll interval: 60s)")
    while True:
        run_due_monitors()
        time.sleep(60)
