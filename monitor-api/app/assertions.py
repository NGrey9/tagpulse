"""Assertion evaluation and run-to-run regression diff engine for TagPulse Monitor."""

from __future__ import annotations

from typing import Any

DEFAULT_ASSERTIONS: dict[str, Any] = {
    "require_ga4_pageview": True,
    "expected_ga4_id": None,
    "no_duplicate_ga4_pageview": True,
    "require_consent_mode_v2": True,
    "require_consent_default_denied": False,
    "require_gtm": False,
    "expected_gtm_id": None,
    "require_meta_pixel": False,
    "expected_meta_pixel_id": None,
    "no_duplicate_meta_pixel": True,
    "require_meta_revenue_params": True,
    "min_health_score": 80,
}


def merge_assertions(custom: dict[str, Any] | None) -> dict[str, Any]:
    merged = dict(DEFAULT_ASSERTIONS)
    if isinstance(custom, dict):
        for k, v in custom.items():
            if k in merged:
                merged[k] = v
    return merged


def evaluate_assertions(audit: dict[str, Any], rules: dict[str, Any] | None = None) -> dict[str, Any]:
    cfg = merge_assertions(rules)
    results: list[dict[str, Any]] = []

    ga4 = audit.get("ga4") or {}
    ga4_events = ga4.get("events") or []
    ga4_ids = ga4.get("measurementIds") or []
    consent = audit.get("consent") or {}
    gtm = audit.get("gtm") or {}
    meta = audit.get("meta") or {}
    meta_events = [e for e in (meta.get("events") or []) if not e.get("isAuxiliary")]

    def record(rule: str, passed: bool, severity: str, message: str, expected: Any, actual: Any) -> None:
        results.append(
            {
                "rule": rule,
                "passed": passed,
                "severity": severity,
                "message": message,
                "expected": expected,
                "actual": actual,
            }
        )

    if cfg.get("require_ga4_pageview"):
        pv_count = sum(1 for e in ga4_events if e.get("eventName") == "page_view")
        record(
            "require_ga4_pageview",
            pv_count >= 1,
            "critical",
            "GA4 page_view fired." if pv_count >= 1 else "Expected at least one GA4 page_view event, found 0.",
            ">= 1 GA4 page_view",
            pv_count,
        )

    if cfg.get("expected_ga4_id"):
        target_id = str(cfg["expected_ga4_id"]).strip().upper()
        found = any(str(mid).upper() == target_id for mid in ga4_ids)
        record(
            "expected_ga4_id",
            found,
            "critical",
            f"GA4 Measurement ID {target_id} detected." if found else f"Expected GA4 ID {target_id}, detected: {ga4_ids or 'none'}.",
            target_id,
            ga4_ids,
        )

    if cfg.get("no_duplicate_ga4_pageview"):
        dups = ga4.get("duplicatePageViews") or []
        record(
            "no_duplicate_ga4_pageview",
            len(dups) == 0,
            "critical",
            "No duplicate GA4 page_view firing." if not dups else f"Duplicate GA4 page_view detected: {dups}",
            0,
            len(dups),
        )

    if cfg.get("require_consent_mode_v2"):
        gcd = consent.get("gcd")
        ok = bool(gcd and gcd.get("valid") and gcd.get("v2SignalsConfigured"))
        record(
            "require_consent_mode_v2",
            ok,
            "critical",
            f"Consent Mode v2 active (gcd={gcd['raw']})."
            if ok
            else f"Consent Mode v2 gcd missing or incomplete (status={consent.get('status')}).",
            "valid v2 gcd with all 4 signals configured",
            gcd["raw"] if gcd else consent.get("status"),
        )

    if cfg.get("require_consent_default_denied"):
        gcd = consent.get("gcd")
        ok = bool(gcd and gcd.get("valid") and gcd.get("v2SignalsConfigured") and not gcd.get("anyDefaultGranted") and not gcd.get("anyMissingDefault"))
        record(
            "require_consent_default_denied",
            ok,
            "critical",
            "EEA/UK default-denied Consent Mode v2 passed."
            if ok
            else f"Consent Mode v2 failed EEA/UK default-denied check (status={consent.get('status')}).",
            "eea_compliant=true",
            consent.get("status"),
        )

    if cfg.get("require_gtm"):
        containers = gtm.get("containers") or []
        record(
            "require_gtm",
            len(containers) >= 1,
            "warning",
            f"GTM container(s) loaded: {', '.join(containers)}." if containers else "Expected at least one GTM-* container.",
            ">= 1 GTM-* container",
            containers,
        )

    if cfg.get("expected_gtm_id"):
        target_gtm = str(cfg["expected_gtm_id"]).strip().upper()
        containers = gtm.get("containers") or []
        found = any(str(c).upper() == target_gtm for c in containers)
        record(
            "expected_gtm_id",
            found,
            "critical",
            f"GTM container {target_gtm} detected." if found else f"Expected GTM {target_gtm}, found: {containers or 'none'}.",
            target_gtm,
            containers,
        )

    if cfg.get("require_meta_pixel"):
        pv_meta = [e for e in meta_events if e.get("eventName") == "PageView"]
        record(
            "require_meta_pixel",
            len(pv_meta) >= 1,
            "critical",
            f"Meta Pixel PageView fired ({len(pv_meta)})." if pv_meta else "Expected Meta Pixel PageView event, found 0.",
            ">= 1 Meta PageView",
            len(pv_meta),
        )

    if cfg.get("expected_meta_pixel_id"):
        target_px = str(cfg["expected_meta_pixel_id"]).strip()
        pids = meta.get("pixelIds") or []
        found = target_px in [str(p) for p in pids]
        record(
            "expected_meta_pixel_id",
            found,
            "critical",
            f"Meta Pixel {target_px} detected." if found else f"Expected Meta Pixel {target_px}, found: {pids or 'none'}.",
            target_px,
            pids,
        )

    if cfg.get("no_duplicate_meta_pixel"):
        dups = meta.get("duplicateEvents") or []
        record(
            "no_duplicate_meta_pixel",
            len(dups) == 0,
            "critical",
            "No duplicate Meta Pixel events." if not dups else f"Duplicate Meta Pixel event(s): {dups}",
            0,
            len(dups),
        )

    if cfg.get("require_meta_revenue_params"):
        missing = meta.get("missingValueEvents") or []
        record(
            "require_meta_revenue_params",
            len(missing) == 0,
            "warning",
            "Meta Pixel revenue events include value & currency."
            if not missing
            else f"Meta Pixel revenue event missing value/currency: {missing}",
            0,
            len(missing),
        )

    min_score = cfg.get("min_health_score")
    if min_score is not None:
        actual_score = int(audit.get("healthScore", 0))
        record(
            "min_health_score",
            actual_score >= int(min_score),
            "critical",
            f"Health score {actual_score} meets threshold >= {min_score}."
            if actual_score >= int(min_score)
            else f"Health score {actual_score} dropped below threshold {min_score}.",
            f">= {min_score}",
            actual_score,
        )

    failed = [r for r in results if not r["passed"]]
    return {
        "all_passed": len(failed) == 0,
        "total": len(results),
        "passed_count": len(results) - len(failed),
        "failed_count": len(failed),
        "results": results,
    }


def compute_run_diff(previous_run: dict[str, Any] | None, current_audit: dict[str, Any], current_assertions: dict[str, Any], current_status: str) -> dict[str, Any]:
    """Compare current run against previous run to highlight regressions and fixes."""
    if not previous_run:
        return {
            "has_previous": False,
            "score_delta": 0,
            "status_changed": False,
            "previous_status": None,
            "current_status": current_status,
            "new_issues": [i["code"] for i in current_audit.get("issues") or []],
            "resolved_issues": [],
            "new_failed_assertions": [r["rule"] for r in current_assertions.get("results") or [] if not r["passed"]],
            "resolved_assertions": [],
            "missing_ga4_ids": [],
            "missing_meta_pixels": [],
        }

    prev_audit = previous_run.get("audit") or {}
    prev_assertions = previous_run.get("assertions") or {}

    prev_score = int(previous_run.get("health_score", 0))
    curr_score = int(current_audit.get("healthScore", 0))

    prev_issue_codes = {i["code"] for i in prev_audit.get("issues") or []}
    curr_issue_codes = {i["code"] for i in current_audit.get("issues") or []}

    prev_failed_rules = {r["rule"] for r in prev_assertions.get("results") or [] if not r.get("passed")}
    curr_failed_rules = {r["rule"] for r in current_assertions.get("results") or [] if not r.get("passed")}

    prev_ga4_ids = set((prev_audit.get("ga4") or {}).get("measurementIds") or [])
    curr_ga4_ids = set((current_audit.get("ga4") or {}).get("measurementIds") or [])

    prev_meta_ids = set((prev_audit.get("meta") or {}).get("pixelIds") or [])
    curr_meta_ids = set((current_audit.get("meta") or {}).get("pixelIds") or [])

    return {
        "has_previous": True,
        "previous_run_id": previous_run.get("id"),
        "score_delta": curr_score - prev_score,
        "status_changed": previous_run.get("status") != current_status,
        "previous_status": previous_run.get("status"),
        "current_status": current_status,
        "new_issues": sorted(curr_issue_codes - prev_issue_codes),
        "resolved_issues": sorted(prev_issue_codes - curr_issue_codes),
        "new_failed_assertions": sorted(curr_failed_rules - prev_failed_rules),
        "resolved_assertions": sorted(prev_failed_rules - curr_failed_rules),
        "missing_ga4_ids": sorted(prev_ga4_ids - curr_ga4_ids),
        "missing_meta_pixels": sorted(prev_meta_ids - curr_meta_ids),
    }
