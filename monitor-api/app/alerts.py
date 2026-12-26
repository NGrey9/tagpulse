"""Webhook alert payload builder and dispatcher (Slack / Discord / Generic JSON)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import httpx


def detect_webhook_format(webhook_url: str, explicit_format: str = "auto") -> str:
    fmt = (explicit_format or "auto").lower().strip()
    if fmt in ("slack", "discord", "generic"):
        return fmt
    lower = (webhook_url or "").lower()
    if "hooks.slack.com" in lower:
        return "slack"
    if "discord.com/api/webhooks" in lower or "discordapp.com/api/webhooks" in lower:
        return "discord"
    return "generic"


def build_alert_payload(
    monitor: dict[str, Any],
    run: dict[str, Any],
    audit: dict[str, Any],
    assertions: dict[str, Any],
    diff: dict[str, Any],
    webhook_format: str = "generic",
) -> dict[str, Any]:
    failed_assertions = [r for r in (assertions.get("results") or []) if not r.get("passed")]
    issues = audit.get("issues") or []
    score = audit.get("healthScore", 0)
    grade = audit.get("grade", "F")
    consent_status = (audit.get("consent") or {}).get("status", "missing")
    score_delta = diff.get("score_delta", 0)
    delta_str = f"{score_delta:+d}" if diff.get("has_previous") else "first run"

    headline = (
        f"[TagPulse Alert] {monitor['name']} FAILED — Score {score}/100 (Grade {grade}, {delta_str}) | "
        f"{len(failed_assertions)} failed assertion(s)"
    )

    bullet_lines = [f"- {r['rule']}: {r['message']}" for r in failed_assertions[:6]]
    if not bullet_lines and issues:
        bullet_lines = [f"- [{i['severity'].upper()}] {i['title']}" for i in issues[:6]]
    details_text = "\n".join(bullet_lines) if bullet_lines else "Run error or tracking anomaly detected."

    core_envelope = {
        "event": "tagpulse.monitor.failed",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "monitor": {
            "id": monitor["id"],
            "name": monitor["name"],
            "url": monitor["url"],
        },
        "run": {
            "id": run["id"],
            "status": run["status"],
            "health_score": score,
            "grade": grade,
            "consent_status": consent_status,
            "duration_ms": run.get("duration_ms"),
        },
        "diff": diff,
        "failed_assertions": failed_assertions,
        "issues": [
            {"code": i["code"], "severity": i["severity"], "title": i["title"], "remediation": i["remediation"]}
            for i in issues
        ],
    }

    if webhook_format == "slack":
        return {
            **core_envelope,
            "text": headline,
            "blocks": [
                {"type": "header", "text": {"type": "plain_text", "text": f"TagPulse Alert: {monitor['name']}"}},
                {
                    "type": "section",
                    "fields": [
                        {"type": "mrkdwn", "text": f"*Health Score:*\n{score}/100 (Grade {grade})"},
                        {"type": "mrkdwn", "text": f"*Consent Mode v2:*\n`{consent_status}`"},
                        {"type": "mrkdwn", "text": f"*URL:*\n{monitor['url']}"},
                        {"type": "mrkdwn", "text": f"*Delta:*\n{delta_str}"},
                    ],
                },
                {"type": "section", "text": {"type": "mrkdwn", "text": f"*Failures:*\n{details_text}"}},
            ],
        }

    if webhook_format == "discord":
        return {
            **core_envelope,
            "content": headline,
            "embeds": [
                {
                    "title": f"Tracking Alert: {monitor['name']}",
                    "description": details_text,
                    "color": 15158332,  # Red #e74c3c
                    "fields": [
                        {"name": "URL", "value": monitor["url"], "inline": False},
                        {"name": "Health Score", "value": f"{score}/100 (Grade {grade}, {delta_str})", "inline": True},
                        {"name": "Consent Mode v2", "value": consent_status, "inline": True},
                    ],
                }
            ],
        }

    # Generic JSON includes Slack/Discord top-level `text` convenience field too
    return {
        **core_envelope,
        "text": headline,
        "summary": details_text,
    }


def dispatch_webhook_alert(
    monitor: dict[str, Any],
    run: dict[str, Any],
    audit: dict[str, Any],
    assertions: dict[str, Any],
    diff: dict[str, Any],
    timeout_seconds: float = 8.0,
) -> dict[str, Any]:
    webhook_url = (monitor.get("webhook_url") or "").strip()
    fmt = detect_webhook_format(webhook_url, monitor.get("webhook_format", "auto"))
    payload = build_alert_payload(monitor, run, audit, assertions, diff, webhook_format=fmt)

    if not webhook_url:
        return {
            "status": "skipped",
            "webhook_url": "",
            "webhook_format": fmt,
            "http_status": None,
            "payload": payload,
            "error_message": "No webhook_url configured on monitor.",
        }

    try:
        resp = httpx.post(
            webhook_url,
            json=payload,
            headers={"Content-Type": "application/json", "User-Agent": "TagPulse-AlertBot/1.0"},
            timeout=timeout_seconds,
        )
        ok = 200 <= resp.status_code < 300
        return {
            "status": "sent" if ok else "failed",
            "webhook_url": webhook_url,
            "webhook_format": fmt,
            "http_status": resp.status_code,
            "payload": payload,
            "error_message": None if ok else f"Webhook returned HTTP {resp.status_code}: {resp.text[:200]}",
        }
    except Exception as exc:
        return {
            "status": "failed",
            "webhook_url": webhook_url,
            "webhook_format": fmt,
            "http_status": None,
            "payload": payload,
            "error_message": str(exc),
        }
