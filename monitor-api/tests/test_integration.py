"""Real Playwright + Local Mock E-commerce Fixture Server + Webhook Sink Integration Tests."""

from __future__ import annotations

import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import cli, db
from app.main import app


class _FixtureState:
    def __init__(self) -> None:
        self.webhooks: list[dict[str, Any]] = []


def _build_fixture_handler(state: _FixtureState):
    class FixtureHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return  # Keep pytest output clean

        def do_GET(self) -> None:
            path = self.path.split("?", 1)[0]

            if path == "/healthy-shop":
                html = """<!doctype html>
<html>
<head>
  <title>Healthy E-Commerce Demo Store</title>
  <script>
    window.dataLayer = [
      ["consent", "default", { ad_storage: "denied", analytics_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" }],
      { event: "gtm.js", pageType: "checkout", email: "private@buyer.com" },
      { event: "purchase", ecommerce: { currency: "USD", value: 149.90, transaction_id: "ORD-1001" } }
    ];
    window.google_tag_manager = { "GTM-HEALTHY1": { dataLayer: {} } };
  </script>
  <script src="/gtm.js?id=GTM-HEALTHY1"></script>
</head>
<body>
  <h1>Healthy Shop Checkout</h1>
  <script>
    fetch('/g/collect?v=2&tid=G-HEALTHY123&en=page_view&gcs=G111&gcd=13r3r3r3r5&dl=' + encodeURIComponent(location.href));
    fetch('/g/collect?v=2&tid=G-HEALTHY123&en=purchase&cu=USD&epn.value=149.90&ep.transaction_id=ORD-1001&gcs=G111&gcd=13r3r3r3r5', { method: 'POST', body: '' });
    fetch('/tr?id=9988776655&ev=PageView');
    fetch('/tr?id=9988776655&ev=Purchase&cd[value]=149.90&cd[currency]=USD&eid=ORD-1001');
  </script>
</body>
</html>"""
                self._send(200, "text/html; charset=utf-8", html)
                return

            if path == "/broken-shop":
                html = """<!doctype html>
<html>
<head>
  <title>Broken Tracking Store</title>
  <script>window.dataLayer = [{ event: "gtm.js" }];</script>
</head>
<body>
  <h1>Broken Shop</h1>
  <script>
    // Duplicate GA4 page_view AND missing Consent Mode v2 (no gcd!)
    fetch('/g/collect?v=2&tid=G-BROKEN99&en=page_view');
    fetch('/g/collect?v=2&tid=G-BROKEN99&en=page_view');
    // Duplicate Meta Pixel PageView + Purchase missing value & currency
    fetch('/tr?id=1122334455&ev=PageView');
    fetch('/tr?id=1122334455&ev=PageView');
    fetch('/tr?id=1122334455&ev=Purchase');
  </script>
</body>
</html>"""
                self._send(200, "text/html; charset=utf-8", html)
                return

            if path == "/consent-banner-shop":
                html = """<!doctype html>
<html>
<head>
  <title>EU Consent Banner Store</title>
  <script>
    window.dataLayer = [
      ["consent", "default", { ad_storage: "denied", analytics_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" }]
    ];
  </script>
</head>
<body>
  <h1>EU Store</h1>
  <button id="accept-consent" type="button">Accept All Cookies</button>
  <script>
    // Initial hit: EEA default denied (p)
    fetch('/g/collect?v=2&tid=G-EUSHOP01&en=page_view&gcs=G100&gcd=13p3p3p3p5');
    document.getElementById('accept-consent').addEventListener('click', () => {
      window.dataLayer.push(["consent", "update", { ad_storage: "granted", analytics_storage: "granted", ad_user_data: "granted", ad_personalization: "granted" }]);
      // Post-consent hit: denied default -> updated granted (r)
      fetch('/g/collect?v=2&tid=G-EUSHOP01&en=user_engagement&gcs=G111&gcd=13r3r3r3r5');
    });
  </script>
</body>
</html>"""
                self._send(200, "text/html; charset=utf-8", html)
                return

            if path == "/gtm.js":
                self._send(200, "application/javascript", "/* mock gtm container */")
                return

            if path in ("/g/collect", "/tr"):
                self._send(204, "text/plain", "")
                return

            self._send(404, "text/plain", "not found")

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            raw_body = self.rfile.read(length).decode("utf-8", errors="replace") if length > 0 else ""
            path = self.path.split("?", 1)[0]

            if path == "/webhook-sink":
                try:
                    payload = json.loads(raw_body)
                except json.JSONDecodeError:
                    payload = {"raw": raw_body}
                state.webhooks.append(payload)
                self._send(200, "application/json", '{"received": true}')
                return

            if path in ("/g/collect", "/tr"):
                self._send(204, "text/plain", "")
                return

            self._send(404, "text/plain", "not found")

        def _send(self, code: int, content_type: str, body: str) -> None:
            encoded = body.encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            if encoded:
                self.wfile.write(encoded)

    return FixtureHandler


@pytest.fixture(scope="module")
def fixture_server():
    state = _FixtureState()
    server = ThreadingHTTPServer(("127.0.0.1", 0), _build_fixture_handler(state))
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{port}", state
    server.shutdown()
    server.server_close()


@pytest.fixture()
def api_client(tmp_path, monkeypatch):
    db_file = tmp_path / "test_tagpulse.db"
    monkeypatch.setenv("TAGPULSE_DB_PATH", str(db_file))
    db.init_db(db_file)
    with TestClient(app) as client:
        yield client


def test_dashboard_and_health_endpoints(api_client):
    h = api_client.get("/api/health")
    assert h.status_code == 200
    assert h.json()["status"] == "ok"

    dash = api_client.get("/")
    assert dash.status_code == 200
    assert "TagPulse" in dash.text
    assert "Instant Playwright Audit" in dash.text


def test_monitor_url_validation_rejects_unsafe_schemes(api_client):
    bad = api_client.post("/api/monitors", json={"name": "Bad", "url": "javascript:alert(1)"})
    assert bad.status_code == 422


def test_monitor_full_crud_lifecycle(api_client):
    created = api_client.post(
        "/api/monitors",
        json={"name": "CRUD Shop", "url": "https://shop.test/", "schedule_interval_minutes": 360},
    )
    assert created.status_code == 201
    mid = created.json()["id"]

    listed = api_client.get("/api/monitors")
    assert listed.status_code == 200
    assert any(m["id"] == mid for m in listed.json())

    fetched = api_client.get(f"/api/monitors/{mid}")
    assert fetched.status_code == 200
    assert fetched.json()["name"] == "CRUD Shop"

    updated = api_client.put(f"/api/monitors/{mid}", json={"name": "CRUD Shop v2", "enabled": False})
    assert updated.status_code == 200
    assert updated.json()["name"] == "CRUD Shop v2"
    assert updated.json()["enabled"] is False

    deleted = api_client.delete(f"/api/monitors/{mid}")
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True

    missing = api_client.get(f"/api/monitors/{mid}")
    assert missing.status_code == 404


def test_playwright_end_to_end_healthy_broken_regression_and_webhook(api_client, fixture_server):
    base_url, state = fixture_server
    state.webhooks.clear()

    # 1. Create monitor pointing at HEALTHY store + real local webhook sink
    create_resp = api_client.post(
        "/api/monitors",
        json={
            "name": "Acme Checkout Monitor",
            "url": f"{base_url}/healthy-shop",
            "webhook_url": f"{base_url}/webhook-sink",
            "webhook_format": "slack",
            "assertions": {
                "require_ga4_pageview": True,
                "expected_ga4_id": "G-HEALTHY123",
                "no_duplicate_ga4_pageview": True,
                "require_consent_mode_v2": True,
                "require_consent_default_denied": True,
                "require_gtm": True,
                "expected_gtm_id": "GTM-HEALTHY1",
                "require_meta_pixel": True,
                "expected_meta_pixel_id": "9988776655",
                "no_duplicate_meta_pixel": True,
                "require_meta_revenue_params": True,
                "min_health_score": 90,
            },
        },
    )
    assert create_resp.status_code == 201
    monitor_id = create_resp.json()["id"]

    # 2. Trigger real Playwright run on /healthy-shop
    run1_resp = api_client.post(f"/api/monitors/{monitor_id}/run")
    assert run1_resp.status_code == 200
    run1 = run1_resp.json()

    assert run1["status"] == "passed"
    assert run1["health_score"] == 100
    assert run1["grade"] == "A"
    assert run1["assertions"]["all_passed"] is True
    assert run1["audit"]["consent"]["eeaCompliant"] is True
    assert run1["audit"]["consent"]["gcd"]["raw"] == "13r3r3r3r5"
    assert "GTM-HEALTHY1" in run1["audit"]["gtm"]["containers"]
    # Confirm PII redaction in dataLayer snapshot
    dl_sample = run1["audit"]["gtm"]["dataLayerSample"]
    assert dl_sample[1]["email"] == "[REDACTED]"
    # Healthy run must NOT fire failure alerts
    assert run1["alert"] is None
    assert len(state.webhooks) == 0

    # 3. Point same monitor to /broken-shop (simulates a weekend theme/CMP regression!)
    upd = api_client.put(f"/api/monitors/{monitor_id}", json={"url": f"{base_url}/broken-shop"})
    assert upd.status_code == 200

    run2_resp = api_client.post(f"/api/monitors/{monitor_id}/run")
    assert run2_resp.status_code == 200
    run2 = run2_resp.json()

    assert run2["status"] == "failed"
    assert run2["health_score"] < 50
    assert run2["grade"] == "F"
    assert run2["assertions"]["all_passed"] is False

    issue_codes = {i["code"] for i in run2["audit"]["issues"]}
    assert "CONSENT_MODE_V2_MISSING" in issue_codes
    assert "GA4_DUPLICATE_PAGE_VIEW" in issue_codes
    assert "META_DUPLICATE_EVENT" in issue_codes
    assert "META_MISSING_VALUE_CURRENCY" in issue_codes

    # Verify run-to-run regression diff!
    diff = run2["diff"]
    assert diff["has_previous"] is True
    assert diff["status_changed"] is True
    assert diff["score_delta"] < -50
    assert "CONSENT_MODE_V2_MISSING" in diff["new_issues"]
    assert "G-HEALTHY123" in diff["missing_ga4_ids"]

    # Verify REAL Webhook HTTP POST arrived at /webhook-sink AND was persisted in alert_logs!
    assert run2["alert"] is not None
    assert run2["alert"]["status"] == "sent"
    assert run2["alert"]["http_status"] == 200
    assert len(state.webhooks) == 1
    webhook_payload = state.webhooks[0]
    assert webhook_payload["event"] == "tagpulse.monitor.failed"
    assert webhook_payload["monitor"]["name"] == "Acme Checkout Monitor"
    assert "blocks" in webhook_payload  # Slack Block Kit format
    assert len(webhook_payload["failed_assertions"]) >= 4

    # Verify history & alert endpoints
    hist = api_client.get(f"/api/monitors/{monitor_id}/runs")
    assert hist.status_code == 200
    assert len(hist.json()) == 2

    alerts = api_client.get(f"/api/monitors/{monitor_id}/alerts")
    assert alerts.status_code == 200
    assert len(alerts.json()) == 1


def test_playwright_consent_banner_click_transition(api_client, fixture_server):
    base_url, _state = fixture_server
    resp = api_client.post(
        "/api/audit/instant",
        json={
            "url": f"{base_url}/consent-banner-shop",
            "consent_click_selector": "#accept-consent",
            "assertions": {
                "require_ga4_pageview": True,
                "require_consent_mode_v2": True,
                "require_consent_default_denied": True,
                "min_health_score": 90,
            },
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    audit = body["audit"]
    # Initial hit had EEA default denied `13p3p3p3p5`, post-click hit had `13r3r3r3r5`!
    assert audit["consent"]["initialGcd"]["raw"] == "13p3p3p3p5"
    assert audit["consent"]["gcd"]["raw"] == "13r3r3r3r5"
    assert audit["consent"]["eeaCompliant"] is True
    assert audit["healthScore"] == 100
    assert body["assertions"]["all_passed"] is True


def test_cli_end_to_end_healthy_broken_consent_and_ssrf_guard(fixture_server, tmp_path, capsys):
    base_url, _state = fixture_server

    # 1. Healthy storefront with JSON output file -> exit 0
    out_file = tmp_path / "healthy-report.json"
    rc_ok = cli.main(
        [
            f"{base_url}/healthy-shop",
            "--expected-ga4-id",
            "G-HEALTHY123",
            "--require-eea-denied",
            "--require-gtm",
            "--expected-gtm-id",
            "GTM-HEALTHY1",
            "--require-meta",
            "--expected-meta-pixel-id",
            "9988776655",
            "--min-score",
            "90",
            "--out",
            str(out_file),
        ]
    )
    assert rc_ok == 0
    assert out_file.is_file()
    saved = json.loads(out_file.read_text(encoding="utf-8"))
    assert saved["audit"]["healthScore"] == 100
    assert saved["assertions"]["all_passed"] is True

    # 2. Broken storefront -> CI failure gate exit 2
    rc_fail = cli.main([f"{base_url}/broken-shop", "--min-score", "80"])
    assert rc_fail == 2
    captured = capsys.readouterr()
    assert "FAIL" in captured.out

    # 3. EEA CMP banner transition via CLI -> exit 0
    rc_cmp = cli.main(
        [
            f"{base_url}/consent-banner-shop",
            "--consent-selector",
            "#accept-consent",
            "--require-eea-denied",
            "--json",
        ]
    )
    assert rc_cmp == 0
    cmp_json = json.loads(capsys.readouterr().out)
    assert cmp_json["audit"]["consent"]["initialGcd"]["raw"] == "13p3p3p3p5"
    assert cmp_json["audit"]["consent"]["gcd"]["raw"] == "13r3r3r3r5"

    # 4. Cloud metadata SSRF target rejected before browser launch -> exit 1
    rc_ssrf = cli.main(["http://169.254.169.254/latest/meta-data/"])
    assert rc_ssrf == 1
    assert "SSRF" in capsys.readouterr().err
