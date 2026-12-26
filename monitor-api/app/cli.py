"""Command-line interface for running one-shot Playwright GA4 & Consent Mode v2 audits.

Exit codes:
  0 - Audit completed and all configured assertions passed.
  2 - Audit completed, but one or more tracking/consent assertions failed (CI regression gate).
  1 - Invalid URL (including SSRF-blocked target) or runtime execution error.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Sequence

from pydantic import ValidationError

from .assertions import evaluate_assertions
from .runner import run_playwright_audit
from .schemas import AssertionsConfig, InstantAuditRequest


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m app.cli",
        description="Run a real Chromium Playwright audit for GA4, Google Consent Mode v2 (gcs/gcd), GTM, and Meta Pixel.",
    )
    parser.add_argument("url", help="Target HTTP/HTTPS URL to audit.")
    parser.add_argument(
        "--consent-selector",
        default="",
        help="Optional CSS selector for a CMP accept button to test pre- vs post-consent gcd transitions.",
    )
    parser.add_argument(
        "--require-ga4",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Require at least one GA4 page_view event (default: enabled).",
    )
    parser.add_argument("--expected-ga4-id", default=None, help="Expected GA4 Measurement ID (e.g. G-XXXXXXXXXX).")
    parser.add_argument(
        "--require-consent-v2",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Require Google Consent Mode v2 gcd parameter with all 4 signals configured (default: enabled).",
    )
    parser.add_argument(
        "--require-eea-denied",
        action="store_true",
        default=False,
        help="Enforce strict EEA/UK default-denied Consent Mode v2 compliance.",
    )
    parser.add_argument("--require-gtm", action="store_true", default=False, help="Require at least one GTM container.")
    parser.add_argument("--expected-gtm-id", default=None, help="Expected GTM container ID (e.g. GTM-XXXXXXX).")
    parser.add_argument("--require-meta", action="store_true", default=False, help="Require Meta Pixel PageView.")
    parser.add_argument("--expected-meta-pixel-id", default=None, help="Expected Meta Pixel numeric ID.")
    parser.add_argument("--min-score", type=int, default=80, help="Minimum Health Score threshold 0-100 (default: 80).")
    parser.add_argument("--wait-ms", type=int, default=800, help="Post-load wait window in ms (default: 800).")
    parser.add_argument("--timeout-ms", type=int, default=25000, help="Navigation timeout in ms (default: 25000).")
    parser.add_argument("--json", action="store_true", dest="as_json", help="Print structured JSON output to stdout.")
    parser.add_argument("--out", default="", help="Optional file path to write the structured JSON audit report.")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    assertions_cfg = AssertionsConfig(
        require_ga4_pageview=args.require_ga4,
        expected_ga4_id=args.expected_ga4_id,
        require_consent_mode_v2=args.require_consent_v2,
        require_consent_default_denied=args.require_eea_denied,
        require_gtm=args.require_gtm,
        expected_gtm_id=args.expected_gtm_id,
        require_meta_pixel=args.require_meta,
        expected_meta_pixel_id=args.expected_meta_pixel_id,
        min_health_score=args.min_score,
    )

    try:
        validated = InstantAuditRequest(
            url=args.url,
            consent_click_selector=args.consent_selector,
            assertions=assertions_cfg,
        )
    except ValidationError as exc:
        print(f"[TagPulse CLI] Invalid request: {exc}", file=sys.stderr)
        return 1

    try:
        runner_res = run_playwright_audit(
            url=validated.url,
            consent_click_selector=validated.consent_click_selector or None,
            wait_after_load_ms=max(0, args.wait_ms),
            timeout_ms=max(1000, args.timeout_ms),
        )
    except Exception as exc:
        print(f"[TagPulse CLI] Audit execution failed: {exc}", file=sys.stderr)
        return 1

    audit = runner_res["audit"]
    assertions = evaluate_assertions(audit, assertions_cfg.model_dump())
    payload = {
        "audit": audit,
        "assertions": assertions,
        "duration_ms": runner_res["duration_ms"],
        "captured_request_count": runner_res["captured_request_count"],
    }

    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    if args.as_json:
        print(json.dumps(payload, indent=2))
    else:
        consent = audit.get("consent") or {}
        gcd_raw = (consent.get("gcd") or {}).get("raw") or "missing"
        init_gcd = (consent.get("initialGcd") or {}).get("raw") or gcd_raw
        verdict = "PASS" if assertions["all_passed"] else "FAIL"
        print(
            f"[TagPulse] {verdict} | Score: {audit['healthScore']}/100 (Grade {audit['grade']}) | "
            f"Consent v2: {consent.get('status')} (initial={init_gcd}, final={gcd_raw}) | "
            f"Assertions: {assertions['passed_count']}/{assertions['total']} | {runner_res['duration_ms']}ms"
        )
        for item in assertions["results"]:
            if not item["passed"]:
                print(f"  - FAIL [{item['rule']}]: {item['message']}")

    return 0 if assertions["all_passed"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
