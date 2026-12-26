"""Unit tests for TagPulse Python tracking parsers, Consent Mode v2 decoder, Health Score, assertions, and alerts."""

from __future__ import annotations

import pytest

from pydantic import ValidationError

from app.alerts import build_alert_payload, detect_webhook_format
from app.assertions import compute_run_diff, evaluate_assertions
from app.parsers import (
    audit_page_session,
    decode_gcd,
    decode_gcs,
    parse_ga4_request,
    parse_gtm_request,
    parse_meta_pixel_request,
    sanitize_data_layer,
)
from app.schemas import InstantAuditRequest, MonitorCreate


def test_decode_gcs_all_variants():
    assert decode_gcs("G100")["ad_storage"] == "denied"
    assert decode_gcs("G100")["analytics_storage"] == "denied"
    assert decode_gcs("G110")["ad_storage"] == "granted"
    assert decode_gcs("G110")["analytics_storage"] == "denied"
    assert decode_gcs("G101")["ad_storage"] == "denied"
    assert decode_gcs("G101")["analytics_storage"] == "granted"
    assert decode_gcs("G111")["ad_storage"] == "granted"
    assert decode_gcs("G111")["analytics_storage"] == "granted"
    assert decode_gcs("G1--")["ad_storage"] == "not_set"
    assert decode_gcs("INVALID")["valid"] is False
    assert decode_gcs(None)["valid"] is False


@pytest.mark.parametrize(
    "gcd_str,expected_v2,expected_default_granted,expected_missing_default,expected_all_not_set",
    [
        ("13p3p3p3p5", True, False, False, False),
        ("13q3q3q3q5", True, False, False, False),
        ("13r3r3r3r5", True, False, False, False),
        ("11l1l1l1l5", False, False, False, True),
        ("13p3p3l3l5", False, False, False, False),
        ("13t3t3t3t5", True, True, False, False),
        ("13m3n3m3n5l1", True, False, True, False),
    ],
)
def test_decode_gcd_matrix(gcd_str, expected_v2, expected_default_granted, expected_missing_default, expected_all_not_set):
    res = decode_gcd(gcd_str)
    assert res["valid"] is True
    assert res["v2SignalsConfigured"] is expected_v2
    assert res["anyDefaultGranted"] is expected_default_granted
    assert res["anyMissingDefault"] is expected_missing_default
    assert res["allNotSet"] is expected_all_not_set


def test_parse_ga4_get_and_batched_post():
    single = parse_ga4_request(
        "https://region1.google-analytics.com/g/collect?v=2&tid=G-TEST1234&en=page_view&gcs=G111&gcd=13r3r3r3r5"
    )
    assert len(single) == 1
    assert single[0]["measurementId"] == "G-TEST1234"
    assert single[0]["eventName"] == "page_view"
    assert single[0]["gcdDecoded"]["signals"]["ad_personalization"]["effective"] == "granted"

    batch = parse_ga4_request(
        "https://www.google-analytics.com/g/collect?v=2&tid=G-SHOP99&gcs=G111&gcd=13r3r3r3r5",
        body="en=add_to_cart&cu=usd&epn.value=49.5\nen=purchase&cu=usd&epn.value=199.0&ep.transaction_id=TX-7&ep.email=a@b.com",
    )
    assert len(batch) == 2
    assert batch[0]["eventName"] == "add_to_cart"
    assert batch[0]["value"] == 49.5
    assert batch[1]["eventName"] == "purchase"
    assert batch[1]["transactionId"] == "TX-7"
    assert batch[1]["currency"] == "USD"
    assert batch[1]["eventParams"]["email"] == "[REDACTED]"


def test_parse_gtm_and_meta_pixel():
    gtm = parse_gtm_request("https://www.googletagmanager.com/gtm.js?id=GTM-TAG999")
    assert gtm is not None
    assert gtm["containerId"] == "GTM-TAG999"
    assert gtm["isServerSideOrCustomHost"] is False

    meta = parse_meta_pixel_request(
        "https://www.facebook.com/tr",
        body="id=1234567890&ev=Purchase&cd[value]=88.5&cd[currency]=eur&eid=ord_88&cd[phone]=0901234567",
    )
    assert meta is not None
    assert meta["pixelId"] == "1234567890"
    assert meta["value"] == 88.5
    assert meta["currency"] == "EUR"
    assert meta["eventId"] == "ord_88"
    assert meta["customData"]["phone"] == "[REDACTED]"


def test_sanitize_data_layer_redacts_pii():
    dl = sanitize_data_layer(
        [
            {"event": "checkout", "email": "user@domain.com", "first_name": "Jane", "cart_total": 120},
            {"event": "contact", "raw": "hello@storefront.test"},
        ]
    )
    assert dl[0]["email"] == "[REDACTED]"
    assert dl[0]["first_name"] == "[REDACTED]"
    assert dl[0]["cart_total"] == 120
    assert dl[1]["raw"] == "[REDACTED_EMAIL]"


def test_health_score_parity_healthy_vs_broken():
    healthy = audit_page_session(
        page_url="https://healthy.test",
        requests=[
            {"url": "https://www.googletagmanager.com/gtm.js?id=GTM-HEALTHY1"},
            {"url": "https://www.google-analytics.com/g/collect?v=2&tid=G-HEALTHY123&en=page_view&gcs=G111&gcd=13r3r3r3r5"},
            {"url": "https://www.facebook.com/tr?id=9988776655&ev=PageView"},
            {"url": "https://www.facebook.com/tr?id=9988776655&ev=Purchase&cd[value]=89.50&cd[currency]=USD&eid=ord_1"},
        ],
    )
    assert healthy["healthScore"] == 100
    assert healthy["grade"] == "A"
    assert healthy["consent"]["eeaCompliant"] is True

    broken = audit_page_session(
        page_url="https://broken.test",
        requests=[
            {"url": "https://www.google-analytics.com/g/collect?v=2&tid=G-BROKEN01&en=page_view"},
            {"url": "https://www.google-analytics.com/g/collect?v=2&tid=G-BROKEN01&en=page_view"},
            {"url": "https://www.facebook.com/tr?id=1122334455&ev=PageView"},
            {"url": "https://www.facebook.com/tr?id=1122334455&ev=PageView"},
            {"url": "https://www.facebook.com/tr?id=1122334455&ev=Purchase"},
        ],
    )
    # Exact parity with extension/tests/parsers.test.mjs: 100 - 15 - 30 - 15 - 12 - 5 = 23
    assert broken["healthScore"] == 23
    assert broken["grade"] == "F"
    codes = {i["code"] for i in broken["issues"]}
    assert {
        "GA4_DUPLICATE_PAGE_VIEW",
        "CONSENT_MODE_V2_MISSING",
        "META_DUPLICATE_EVENT",
        "META_MISSING_VALUE_CURRENCY",
        "META_MISSING_EVENT_ID",
    }.issubset(codes)


def test_assertions_diff_and_alert_formats():
    healthy = audit_page_session(
        page_url="https://shop.test",
        requests=[
            {"url": "https://www.google-analytics.com/g/collect?v=2&tid=G-AAA111&en=page_view&gcs=G111&gcd=13r3r3r3r5"},
        ],
    )
    a1 = evaluate_assertions(healthy, {"require_ga4_pageview": True, "require_consent_mode_v2": True, "min_health_score": 90})
    assert a1["all_passed"] is True

    broken = audit_page_session(
        page_url="https://shop.test",
        requests=[
            {"url": "https://www.google-analytics.com/g/collect?v=2&tid=G-AAA111&en=page_view"},
        ],
    )
    a2 = evaluate_assertions(broken, {"require_ga4_pageview": True, "require_consent_mode_v2": True, "min_health_score": 90})
    assert a2["all_passed"] is False

    prev_run = {"id": 1, "status": "passed", "health_score": 100, "audit": healthy, "assertions": a1}
    diff = compute_run_diff(prev_run, broken, a2, "failed")
    assert diff["score_delta"] == -30
    assert diff["status_changed"] is True
    assert "CONSENT_MODE_V2_MISSING" in diff["new_issues"]

    assert detect_webhook_format("https://hooks.slack.com/services/T/B/X") == "slack"
    assert detect_webhook_format("https://discord.com/api/webhooks/123/abc") == "discord"
    assert detect_webhook_format("https://webhook.test/hook") == "generic"

    slack_payload = build_alert_payload(
        monitor={"id": 1, "name": "Demo Shop", "url": "https://shop.test"},
        run={"id": 2, "status": "failed", "duration_ms": 500},
        audit=broken,
        assertions=a2,
        diff=diff,
        webhook_format="slack",
    )
    assert "blocks" in slack_payload
    assert "Demo Shop" in slack_payload["text"]

    discord_payload = build_alert_payload(
        monitor={"id": 1, "name": "Demo Shop", "url": "https://shop.test"},
        run={"id": 2, "status": "failed", "duration_ms": 500},
        audit=broken,
        assertions=a2,
        diff=diff,
        webhook_format="discord",
    )
    assert "embeds" in discord_payload
    assert "content" in discord_payload


def test_ssrf_protection_metadata_always_blocked_and_private_ips_in_production(monkeypatch):
    # Cloud metadata & link-local URLs are ALWAYS rejected (even in local dev mode)
    monkeypatch.delenv("TAGPULSE_BLOCK_PRIVATE_URLS", raising=False)
    monkeypatch.delenv("TAGPULSE_ENV", raising=False)
    for bad_url in (
        "http://169.254.169.254/latest/meta-data/",
        "http://metadata.google.internal/computeMetadata/v1/",
        "http://0.0.0.0:8080/",
    ):
        with pytest.raises(ValidationError):
            MonitorCreate(name="SSRF Test", url=bad_url)
        with pytest.raises(ValidationError):
            MonitorCreate(name="SSRF Hook", url="https://shop.test/", webhook_url=bad_url)
        with pytest.raises(ValidationError):
            InstantAuditRequest(url=bad_url)

    # Local dev allows 127.0.0.1 fixture server
    dev_ok = MonitorCreate(name="Local Fixture", url="http://127.0.0.1:9999/healthy-shop")
    assert dev_ok.url.startswith("http://127.0.0.1")

    # Production / TAGPULSE_BLOCK_PRIVATE_URLS=1 blocks loopback & RFC1918 private networks
    monkeypatch.setenv("TAGPULSE_BLOCK_PRIVATE_URLS", "1")
    for private_url in (
        "http://127.0.0.1:8787/",
        "http://localhost:8000/",
        "http://10.0.0.5/admin",
        "http://172.16.0.10/internal",
        "http://192.168.1.1/",
        "http://[::1]:8080/",
        "http://service.internal/hook",
    ):
        with pytest.raises(ValidationError):
            MonitorCreate(name="Private SSRF", url=private_url)
        with pytest.raises(ValidationError):
            MonitorCreate(name="Private Hook", url="https://shop.test/", webhook_url=private_url)

    # Public HTTPS sites still pass in production mode
    prod_ok = MonitorCreate(
        name="Public Store",
        url="https://shop.test/checkout",
        webhook_url="https://hooks.slack.com/services/T00/B00/XXX",
    )
    assert prod_ok.url == "https://shop.test/checkout"

    # Also verify TAGPULSE_ENV=production enables the same guard
    monkeypatch.delenv("TAGPULSE_BLOCK_PRIVATE_URLS", raising=False)
    monkeypatch.setenv("TAGPULSE_ENV", "production")
    with pytest.raises(ValidationError):
        MonitorCreate(name="Prod Loopback", url="http://127.0.0.1:8080/")
