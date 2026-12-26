"""SQLite persistence layer for TagPulse Monitor API."""

from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from .assertions import merge_assertions

DEFAULT_DB_PATH = Path(__file__).resolve().parent.parent / "data" / "tagpulse.db"


def get_db_path() -> Path:
    env_path = os.environ.get("TAGPULSE_DB_PATH")
    return Path(env_path) if env_path else DEFAULT_DB_PATH


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def get_conn(db_path: Path | None = None) -> Iterator[sqlite3.Connection]:
    path = db_path or get_db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db(db_path: Path | None = None) -> None:
    with get_conn(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS monitors (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                url TEXT NOT NULL,
                schedule_interval_minutes INTEGER NOT NULL DEFAULT 1440,
                webhook_url TEXT NOT NULL DEFAULT '',
                webhook_format TEXT NOT NULL DEFAULT 'auto',
                assertions_json TEXT NOT NULL DEFAULT '{}',
                consent_click_selector TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                monitor_id INTEGER NOT NULL,
                status TEXT NOT NULL,
                health_score INTEGER NOT NULL DEFAULT 0,
                grade TEXT NOT NULL DEFAULT 'F',
                duration_ms INTEGER NOT NULL DEFAULT 0,
                audit_json TEXT NOT NULL DEFAULT '{}',
                assertions_json TEXT NOT NULL DEFAULT '{}',
                diff_json TEXT NOT NULL DEFAULT '{}',
                error_message TEXT,
                started_at TEXT NOT NULL,
                finished_at TEXT NOT NULL,
                FOREIGN KEY (monitor_id) REFERENCES monitors(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_runs_monitor_id ON runs(monitor_id, id DESC);

            CREATE TABLE IF NOT EXISTS alert_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                monitor_id INTEGER NOT NULL,
                run_id INTEGER NOT NULL,
                webhook_url TEXT NOT NULL DEFAULT '',
                webhook_format TEXT NOT NULL DEFAULT 'generic',
                status TEXT NOT NULL,
                http_status INTEGER,
                payload_json TEXT NOT NULL DEFAULT '{}',
                error_message TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY (monitor_id) REFERENCES monitors(id) ON DELETE CASCADE,
                FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_alerts_monitor_id ON alert_logs(monitor_id, id DESC);
            """
        )


def _row_to_monitor(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "url": row["url"],
        "schedule_interval_minutes": row["schedule_interval_minutes"],
        "webhook_url": row["webhook_url"],
        "webhook_format": row["webhook_format"],
        "assertions": merge_assertions(json.loads(row["assertions_json"] or "{}")),
        "consent_click_selector": row["consent_click_selector"],
        "enabled": bool(row["enabled"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _row_to_run(row: sqlite3.Row, include_full_audit: bool = True) -> dict[str, Any]:
    audit = json.loads(row["audit_json"] or "{}")
    assertions = json.loads(row["assertions_json"] or "{}")
    diff = json.loads(row["diff_json"] or "{}")
    base: dict[str, Any] = {
        "id": row["id"],
        "monitor_id": row["monitor_id"],
        "status": row["status"],
        "health_score": row["health_score"],
        "grade": row["grade"],
        "duration_ms": row["duration_ms"],
        "error_message": row["error_message"],
        "started_at": row["started_at"],
        "finished_at": row["finished_at"],
        "summary": audit.get("summary", {}),
        "consent_status": (audit.get("consent") or {}).get("status"),
        "consent_eea_compliant": (audit.get("consent") or {}).get("eeaCompliant"),
        "assertions_summary": {
            "all_passed": assertions.get("all_passed"),
            "passed_count": assertions.get("passed_count", 0),
            "failed_count": assertions.get("failed_count", 0),
            "total": assertions.get("total", 0),
        },
        "diff": diff,
    }
    if include_full_audit:
        base["audit"] = audit
        base["assertions"] = assertions
    return base


def _row_to_alert(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "monitor_id": row["monitor_id"],
        "run_id": row["run_id"],
        "webhook_url": row["webhook_url"],
        "webhook_format": row["webhook_format"],
        "status": row["status"],
        "http_status": row["http_status"],
        "payload": json.loads(row["payload_json"] or "{}"),
        "error_message": row["error_message"],
        "created_at": row["created_at"],
    }


def create_monitor(data: dict[str, Any], db_path: Path | None = None) -> dict[str, Any]:
    now = _utc_now()
    assertions = merge_assertions(data.get("assertions"))
    with get_conn(db_path) as conn:
        cur = conn.execute(
            """
            INSERT INTO monitors (
                name, url, schedule_interval_minutes, webhook_url, webhook_format,
                assertions_json, consent_click_selector, enabled, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                data["name"],
                data["url"],
                int(data.get("schedule_interval_minutes", 1440)),
                data.get("webhook_url", "") or "",
                data.get("webhook_format", "auto") or "auto",
                json.dumps(assertions),
                data.get("consent_click_selector", "") or "",
                1 if data.get("enabled", True) else 0,
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM monitors WHERE id = ?", (cur.lastrowid,)).fetchone()
        return _row_to_monitor(row)


def list_monitors(db_path: Path | None = None) -> list[dict[str, Any]]:
    with get_conn(db_path) as conn:
        rows = conn.execute("SELECT * FROM monitors ORDER BY id DESC").fetchall()
        monitors: list[dict[str, Any]] = []
        for row in rows:
            m = _row_to_monitor(row)
            latest = conn.execute(
                "SELECT * FROM runs WHERE monitor_id = ? ORDER BY id DESC LIMIT 1",
                (m["id"],),
            ).fetchone()
            m["latest_run"] = _row_to_run(latest, include_full_audit=False) if latest else None
            monitors.append(m)
        return monitors


def get_monitor(monitor_id: int, db_path: Path | None = None) -> dict[str, Any] | None:
    with get_conn(db_path) as conn:
        row = conn.execute("SELECT * FROM monitors WHERE id = ?", (monitor_id,)).fetchone()
        if not row:
            return None
        m = _row_to_monitor(row)
        latest = conn.execute(
            "SELECT * FROM runs WHERE monitor_id = ? ORDER BY id DESC LIMIT 1",
            (monitor_id,),
        ).fetchone()
        m["latest_run"] = _row_to_run(latest, include_full_audit=False) if latest else None
        return m


def update_monitor(monitor_id: int, updates: dict[str, Any], db_path: Path | None = None) -> dict[str, Any] | None:
    existing = get_monitor(monitor_id, db_path)
    if not existing:
        return None

    name = updates.get("name", existing["name"])
    url = updates.get("url", existing["url"])
    interval = int(updates.get("schedule_interval_minutes", existing["schedule_interval_minutes"]))
    webhook_url = updates.get("webhook_url", existing["webhook_url"]) or ""
    webhook_format = updates.get("webhook_format", existing["webhook_format"]) or "auto"
    assertions = merge_assertions(updates["assertions"] if "assertions" in updates else existing["assertions"])
    selector = updates.get("consent_click_selector", existing["consent_click_selector"]) or ""
    enabled = updates.get("enabled", existing["enabled"])

    with get_conn(db_path) as conn:
        conn.execute(
            """
            UPDATE monitors
            SET name = ?, url = ?, schedule_interval_minutes = ?, webhook_url = ?,
                webhook_format = ?, assertions_json = ?, consent_click_selector = ?,
                enabled = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                name,
                url,
                interval,
                webhook_url,
                webhook_format,
                json.dumps(assertions),
                selector,
                1 if enabled else 0,
                _utc_now(),
                monitor_id,
            ),
        )
    return get_monitor(monitor_id, db_path)


def delete_monitor(monitor_id: int, db_path: Path | None = None) -> bool:
    with get_conn(db_path) as conn:
        cur = conn.execute("DELETE FROM monitors WHERE id = ?", (monitor_id,))
        return cur.rowcount > 0


def get_latest_run(monitor_id: int, db_path: Path | None = None) -> dict[str, Any] | None:
    with get_conn(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM runs WHERE monitor_id = ? ORDER BY id DESC LIMIT 1",
            (monitor_id,),
        ).fetchone()
        return _row_to_run(row, include_full_audit=True) if row else None


def save_run(
    monitor_id: int,
    status: str,
    health_score: int,
    grade: str,
    duration_ms: int,
    audit: dict[str, Any],
    assertions: dict[str, Any],
    diff: dict[str, Any],
    started_at: str,
    finished_at: str,
    error_message: str | None = None,
    db_path: Path | None = None,
) -> dict[str, Any]:
    with get_conn(db_path) as conn:
        cur = conn.execute(
            """
            INSERT INTO runs (
                monitor_id, status, health_score, grade, duration_ms,
                audit_json, assertions_json, diff_json, error_message, started_at, finished_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                monitor_id,
                status,
                health_score,
                grade,
                duration_ms,
                json.dumps(audit),
                json.dumps(assertions),
                json.dumps(diff),
                error_message,
                started_at,
                finished_at,
            ),
        )
        row = conn.execute("SELECT * FROM runs WHERE id = ?", (cur.lastrowid,)).fetchone()
        return _row_to_run(row, include_full_audit=True)


def list_runs(monitor_id: int, limit: int = 30, db_path: Path | None = None) -> list[dict[str, Any]]:
    with get_conn(db_path) as conn:
        rows = conn.execute(
            "SELECT * FROM runs WHERE monitor_id = ? ORDER BY id DESC LIMIT ?",
            (monitor_id, limit),
        ).fetchall()
        return [_row_to_run(r, include_full_audit=False) for r in rows]


def get_run(run_id: int, db_path: Path | None = None) -> dict[str, Any] | None:
    with get_conn(db_path) as conn:
        row = conn.execute("SELECT * FROM runs WHERE id = ?", (run_id,)).fetchone()
        if not row:
            return None
        run_obj = _row_to_run(row, include_full_audit=True)
        alert_rows = conn.execute("SELECT * FROM alert_logs WHERE run_id = ? ORDER BY id DESC", (run_id,)).fetchall()
        run_obj["alerts"] = [_row_to_alert(a) for a in alert_rows]
        return run_obj


def save_alert_log(
    monitor_id: int,
    run_id: int,
    alert_result: dict[str, Any],
    db_path: Path | None = None,
) -> dict[str, Any]:
    with get_conn(db_path) as conn:
        cur = conn.execute(
            """
            INSERT INTO alert_logs (
                monitor_id, run_id, webhook_url, webhook_format, status,
                http_status, payload_json, error_message, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                monitor_id,
                run_id,
                alert_result.get("webhook_url", ""),
                alert_result.get("webhook_format", "generic"),
                alert_result.get("status", "skipped"),
                alert_result.get("http_status"),
                json.dumps(alert_result.get("payload", {})),
                alert_result.get("error_message"),
                _utc_now(),
            ),
        )
        row = conn.execute("SELECT * FROM alert_logs WHERE id = ?", (cur.lastrowid,)).fetchone()
        return _row_to_alert(row)


def list_alerts(monitor_id: int, limit: int = 20, db_path: Path | None = None) -> list[dict[str, Any]]:
    with get_conn(db_path) as conn:
        rows = conn.execute(
            "SELECT * FROM alert_logs WHERE monitor_id = ? ORDER BY id DESC LIMIT ?",
            (monitor_id, limit),
        ).fetchall()
        return [_row_to_alert(r) for r in rows]
