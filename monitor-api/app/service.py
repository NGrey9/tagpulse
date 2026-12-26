"""Orchestration service connecting Playwright runner, assertions, diffing, SQLite, and webhook alerts."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from . import db
from .alerts import dispatch_webhook_alert
from .assertions import compute_run_diff, evaluate_assertions
from .runner import run_playwright_audit


def execute_monitor_run(monitor_id: int) -> dict[str, Any]:
    monitor = db.get_monitor(monitor_id)
    if not monitor:
        raise KeyError(f"Monitor {monitor_id} not found")

    previous_run = db.get_latest_run(monitor_id)
    started_at = datetime.now(timezone.utc).isoformat()
    error_message: str | None = None

    try:
        runner_res = run_playwright_audit(
            url=monitor["url"],
            consent_click_selector=monitor.get("consent_click_selector") or None,
        )
        audit = runner_res["audit"]
        duration_ms = runner_res["duration_ms"]
        assertions = evaluate_assertions(audit, monitor.get("assertions"))
        status = "passed" if assertions["all_passed"] else "failed"
    except Exception as exc:
        error_message = str(exc)
        duration_ms = 0
        audit = {
            "pageUrl": monitor["url"],
            "pageTitle": "",
            "auditedAt": started_at,
            "healthScore": 0,
            "grade": "F",
            "status": "critical",
            "summary": {"issuesCount": 1, "criticalCount": 1, "warningCount": 0, "infoCount": 0},
            "ga4": {"measurementIds": [], "events": []},
            "consent": {"present": False, "status": "error", "eeaCompliant": False, "warnings": [error_message]},
            "gtm": {"containers": [], "dataLayerCount": 0, "dataLayerEvents": []},
            "meta": {"pixelIds": [], "events": []},
            "issues": [
                {
                    "code": "MONITOR_EXECUTION_ERROR",
                    "severity": "critical",
                    "category": "ga4",
                    "points": 100,
                    "title": "Playwright monitor run failed",
                    "detail": error_message,
                    "remediation": "Verify target URL is publicly reachable and responds within timeout.",
                }
            ],
        }
        assertions = {
            "all_passed": False,
            "total": 1,
            "passed_count": 0,
            "failed_count": 1,
            "results": [
                {
                    "rule": "page_reachable",
                    "passed": False,
                    "severity": "critical",
                    "message": error_message,
                    "expected": "HTTP 200 reachable page",
                    "actual": "error",
                }
            ],
        }
        status = "error"

    finished_at = datetime.now(timezone.utc).isoformat()
    diff = compute_run_diff(previous_run, audit, assertions, status)

    saved_run = db.save_run(
        monitor_id=monitor_id,
        status=status,
        health_score=int(audit.get("healthScore", 0)),
        grade=str(audit.get("grade", "F")),
        duration_ms=duration_ms,
        audit=audit,
        assertions=assertions,
        diff=diff,
        started_at=started_at,
        finished_at=finished_at,
        error_message=error_message,
    )

    alert_log: dict[str, Any] | None = None
    if status in ("failed", "error"):
        alert_result = dispatch_webhook_alert(
            monitor=monitor,
            run=saved_run,
            audit=audit,
            assertions=assertions,
            diff=diff,
        )
        alert_log = db.save_alert_log(monitor_id=monitor_id, run_id=saved_run["id"], alert_result=alert_result)

    saved_run["alert"] = alert_log
    return saved_run
