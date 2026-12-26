"""TagPulse Core Tracking Parsers & Audit Engine (Python parity with extension/core/parsers.js).

Covers:
- GA4 Measurement Protocol v2 (GET + multi-line batched POST `/g/collect`)
- Google Consent Mode v2 (`gcs` & `gcd` decoding + EEA/UK compliance evaluation)
- Google Tag Manager (`GTM-*` containers + sanitized `dataLayer`)
- Meta Pixel (`facebook.com/tr` GET/POST beacons, duplicate & revenue parameter checks)
- Deterministic Health Score (0-100) with remediation guidance
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any
from urllib.parse import parse_qsl, urlparse

CONSENT_SIGNALS = (
    "ad_storage",
    "analytics_storage",
    "ad_user_data",
    "ad_personalization",
)

GCD_CODE_MAP: dict[str, dict[str, str]] = {
    "l": {"default": "not_set", "update": "not_set", "effective": "not_set", "label": "Not Set (Unconfigured)"},
    "m": {"default": "not_set", "update": "denied", "effective": "denied", "label": "Denied (Missing Default)"},
    "n": {"default": "not_set", "update": "granted", "effective": "granted", "label": "Granted (Missing Default)"},
    "p": {"default": "denied", "update": "not_set", "effective": "denied", "label": "Denied by Default"},
    "q": {"default": "denied", "update": "denied", "effective": "denied", "label": "Denied (Default + Update)"},
    "r": {"default": "denied", "update": "granted", "effective": "granted", "label": "Denied Default -> Granted"},
    "t": {"default": "granted", "update": "not_set", "effective": "granted", "label": "Granted by Default"},
    "u": {"default": "granted", "update": "denied", "effective": "denied", "label": "Granted Default -> Denied"},
    "v": {"default": "granted", "update": "granted", "effective": "granted", "label": "Granted (Default + Update)"},
    "e": {"default": "unknown", "update": "unknown", "effective": "unknown", "label": "Unknown / Error"},
}

META_STANDARD_EVENTS = {
    "PageView",
    "ViewContent",
    "Search",
    "AddToCart",
    "AddToWishlist",
    "InitiateCheckout",
    "AddPaymentInfo",
    "Purchase",
    "Lead",
    "CompleteRegistration",
    "Contact",
    "CustomizeProduct",
    "Donate",
    "FindLocation",
    "Schedule",
    "StartTrial",
    "SubmitApplication",
    "Subscribe",
}

META_REVENUE_EVENTS = {"Purchase", "AddToCart", "InitiateCheckout"}
META_AUXILIARY_EVENTS = {"Microdata", "SubscribedButtonClick", "AutomaticMatching"}
GA4_ECOMMERCE_REVENUE_EVENTS = {"purchase", "add_to_cart", "begin_checkout"}

_GCS_RE = re.compile(r"^G1([01-])([01-])$")
_GCD_RE = re.compile(r"^1([0-9])([a-z])[0-9]([a-z])[0-9]([a-z])[0-9]([a-z])[0-9].*$", re.IGNORECASE)
_GA4_TID_RE = re.compile(r"^G-[A-Z0-9]+$", re.IGNORECASE)
_GTM_ID_RE = re.compile(r"^GTM-[A-Z0-9]+$", re.IGNORECASE)
_GTAG_ID_RE = re.compile(r"^(G|AW|GT|DC)-[A-Z0-9]+$", re.IGNORECASE)
_PIXEL_ID_RE = re.compile(r"^\d{5,20}$")
_CD_KEY_RE = re.compile(r"^cd\[(.+)\]$")
_PR_KEY_RE = re.compile(r"^pr\d+$")
_PII_KEY_RE = re.compile(
    r"(email|e-mail|phone|tel|mobile|password|passwd|pwd|secret|token|jwt|auth|ssn|credit|card|cvv|address|street|first_?name|last_?name|full_?name|user_?name|dob|birth)",
    re.IGNORECASE,
)
_EMAIL_VAL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


def _safe_parse_url(raw_url: str | None):
    if not raw_url or not isinstance(raw_url, str):
        return None
    try:
        parsed = urlparse(raw_url)
        if not parsed.scheme or not parsed.netloc:
            return None
        return parsed
    except ValueError:
        return None


def _parse_form_params(raw: str | None) -> dict[str, str]:
    if not raw or not isinstance(raw, str):
        return {}
    return dict(parse_qsl(raw.strip(), keep_blank_values=True))


def _to_float(raw: Any) -> float | None:
    if raw is None or raw == "":
        return None
    try:
        val = float(raw)
        if val != val or val in (float("inf"), float("-inf")):
            return None
        return val
    except (TypeError, ValueError):
        return None


def decode_gcs(gcs: str | None) -> dict[str, Any]:
    if not gcs or not isinstance(gcs, str):
        return {
            "raw": None,
            "valid": False,
            "ad_storage": "not_set",
            "analytics_storage": "not_set",
            "summary": "Missing gcs parameter",
        }
    trimmed = gcs.strip()
    m = _GCS_RE.match(trimmed)
    if not m:
        return {
            "raw": trimmed,
            "valid": False,
            "ad_storage": "unknown",
            "analytics_storage": "unknown",
            "summary": f"Malformed gcs value ({trimmed})",
        }
    digit_map = {"1": "granted", "0": "denied", "-": "not_set"}
    ad_storage = digit_map[m.group(1)]
    analytics_storage = digit_map[m.group(2)]
    return {
        "raw": trimmed,
        "valid": True,
        "ad_storage": ad_storage,
        "analytics_storage": analytics_storage,
        "summary": f"ad_storage={ad_storage}, analytics_storage={analytics_storage}",
    }


def decode_gcd(gcd: str | None) -> dict[str, Any]:
    if not gcd or not isinstance(gcd, str):
        return {
            "raw": None,
            "valid": False,
            "version": None,
            "signals": None,
            "v2SignalsConfigured": False,
            "anyDefaultGranted": False,
            "anyMissingDefault": False,
            "allNotSet": False,
            "summary": "Missing gcd parameter (Consent Mode v2 not active)",
        }
    trimmed = gcd.strip()
    m = _GCD_RE.match(trimmed)
    if not m:
        return {
            "raw": trimmed,
            "valid": False,
            "version": None,
            "signals": None,
            "v2SignalsConfigured": False,
            "anyDefaultGranted": False,
            "anyMissingDefault": False,
            "allNotSet": False,
            "summary": f"Malformed gcd value ({trimmed})",
        }

    codes = [m.group(2).lower(), m.group(3).lower(), m.group(4).lower(), m.group(5).lower()]
    signals: dict[str, dict[str, str]] = {}
    for sig_name, code in zip(CONSENT_SIGNALS, codes):
        info = GCD_CODE_MAP.get(
            code,
            {"default": "unknown", "update": "unknown", "effective": "unknown", "label": f"Unknown ({code})"},
        )
        signals[sig_name] = {"code": code, **info}

    all_not_set = all(signals[s]["effective"] == "not_set" for s in CONSENT_SIGNALS)
    v2_configured = all(signals[s]["effective"] != "not_set" for s in CONSENT_SIGNALS)
    any_default_granted = any(
        signals[s]["default"] == "granted" for s in ("ad_storage", "ad_user_data", "ad_personalization")
    )
    any_missing_default = any(
        signals[s]["default"] == "not_set" and signals[s]["update"] != "not_set" for s in CONSENT_SIGNALS
    )

    return {
        "raw": trimmed,
        "valid": True,
        "version": "v2",
        "signals": signals,
        "v2SignalsConfigured": v2_configured,
        "anyDefaultGranted": any_default_granted,
        "anyMissingDefault": any_missing_default,
        "allNotSet": all_not_set,
        "summary": ", ".join(f"{s}={signals[s]['effective']}({signals[s]['code']})" for s in CONSENT_SIGNALS),
    }


def is_ga_collect_url(raw_url: str | None) -> bool:
    u = _safe_parse_url(raw_url)
    if not u:
        return False
    host = (u.hostname or "").lower()
    path = u.path.lower()
    query = dict(parse_qsl(u.query, keep_blank_values=True))

    is_google_host = (
        host.endswith("google-analytics.com")
        or host.endswith("analytics.google.com")
        or host.endswith("doubleclick.net")
    )
    if is_google_host and ("/g/collect" in path or path.endswith("/collect") or "/j/collect" in path):
        return True

    if path.endswith("/g/collect") and (query.get("v") == "2" or bool(_GA4_TID_RE.match(query.get("tid", "")))):
        return True

    return False


def parse_ga4_request(raw_url: str, body: str = "", timestamp: int = 0) -> list[dict[str, Any]]:
    u = _safe_parse_url(raw_url)
    if not u or not is_ga_collect_url(raw_url):
        return []

    base_params = dict(parse_qsl(u.query, keep_blank_values=True))
    lines = [ln.strip() for ln in body.splitlines() if ln.strip()] if isinstance(body, str) and body.strip() else [""]

    hits: list[dict[str, Any]] = []
    for line in lines:
        line_params = _parse_form_params(line) if line else {}
        params = {**base_params, **line_params}

        tid = params.get("tid", "")
        version = params.get("v") or (
            "2" if tid.upper().startswith("G-") else "1" if tid.upper().startswith("UA-") else "unknown"
        )
        is_legacy_ua = version == "1" or tid.upper().startswith("UA-")
        event_name = params.get("t", "pageview") if is_legacy_ua else params.get("en", "(unknown)")

        event_params: dict[str, Any] = {}
        items: list[str] = []
        for k, v in params.items():
            if k.startswith("ep."):
                clean_key = k[3:]
                event_params[clean_key] = (
                    "[REDACTED]" if (_PII_KEY_RE.search(clean_key) or _EMAIL_VAL_RE.match(v)) else v
                )
            elif k.startswith("epn."):
                clean_key = k[4:]
                num = _to_float(v)
                event_params[clean_key] = num if num is not None else v
            elif _PR_KEY_RE.match(k):
                items.append(v)

        currency = params.get("cu") or event_params.get("currency") or None
        raw_val = event_params.get("value") if "value" in event_params else params.get("value")
        numeric_value = _to_float(raw_val)
        transaction_id = event_params.get("transaction_id") or params.get("ti") or None

        gcs_raw = params.get("gcs") or None
        gcd_raw = params.get("gcd") or None

        hits.append(
            {
                "platform": "ua_legacy" if is_legacy_ua else "ga4",
                "measurementId": tid or None,
                "version": version,
                "eventName": event_name,
                "currency": str(currency).upper() if currency else None,
                "value": numeric_value,
                "transactionId": transaction_id,
                "itemsCount": len(items),
                "gcs": gcs_raw,
                "gcd": gcd_raw,
                "gcsDecoded": decode_gcs(gcs_raw) if gcs_raw else None,
                "gcdDecoded": decode_gcd(gcd_raw) if gcd_raw else None,
                "npa": params.get("npa"),
                "dma": params.get("dma"),
                "debugMode": params.get("_dbg") == "1",
                "pageLocation": params.get("dl"),
                "sessionId": params.get("sid"),
                "eventParams": event_params,
                "timestamp": timestamp,
                "url": raw_url,
            }
        )

    return hits


def parse_gtm_request(raw_url: str, timestamp: int = 0) -> dict[str, Any] | None:
    u = _safe_parse_url(raw_url)
    if not u:
        return None
    host = (u.hostname or "").lower()
    path = u.path.lower()
    if not (path.endswith("/gtm.js") or path.endswith("/gtag/js")):
        return None

    query = dict(parse_qsl(u.query, keep_blank_values=True))
    cid = query.get("id", "")
    is_gtm = bool(_GTM_ID_RE.match(cid))
    is_gtag = bool(_GTAG_ID_RE.match(cid))
    if not is_gtm and not is_gtag:
        return None

    return {
        "platform": "gtm" if is_gtm else "gtag",
        "containerId": cid.upper(),
        "isServerSideOrCustomHost": not host.endswith("googletagmanager.com"),
        "timestamp": timestamp,
        "url": raw_url,
    }


def is_meta_pixel_url(raw_url: str | None) -> bool:
    u = _safe_parse_url(raw_url)
    if not u:
        return False
    host = (u.hostname or "").lower()
    path = u.path.lower()
    query = dict(parse_qsl(u.query, keep_blank_values=True))

    if (host == "facebook.com" or host.endswith(".facebook.com")) and path in ("/tr", "/tr/"):
        return True
    if path in ("/tr", "/tr/") and _PIXEL_ID_RE.match(query.get("id", "")) and "ev" in query:
        return True
    return False


def parse_meta_pixel_request(raw_url: str, body: str = "", timestamp: int = 0) -> dict[str, Any] | None:
    u = _safe_parse_url(raw_url)
    if not u or not is_meta_pixel_url(raw_url):
        return None

    params = dict(parse_qsl(u.query, keep_blank_values=True))
    if isinstance(body, str) and body.strip():
        params.update(_parse_form_params(body))

    pixel_id = params.get("id") or None
    event_name = params.get("ev") or "(unknown)"
    event_id = params.get("eid") or None

    custom_data: dict[str, Any] = {}
    for k, v in params.items():
        m = _CD_KEY_RE.match(k)
        if m:
            cd_key = m.group(1)
            custom_data[cd_key] = "[REDACTED]" if (_PII_KEY_RE.search(cd_key) or _EMAIL_VAL_RE.match(v)) else v

    raw_val = custom_data.get("value") if "value" in custom_data else params.get("value")
    numeric_value = _to_float(raw_val)
    currency = custom_data.get("currency") or params.get("currency") or None

    return {
        "platform": "meta_pixel",
        "pixelId": pixel_id,
        "eventName": event_name,
        "eventId": event_id,
        "isStandard": event_name in META_STANDARD_EVENTS,
        "isAuxiliary": event_name in META_AUXILIARY_EVENTS,
        "value": numeric_value,
        "currency": str(currency).upper() if currency else None,
        "customData": custom_data,
        "dataProcessingOptions": params.get("dpo"),
        "timestamp": timestamp,
        "url": raw_url,
    }


def parse_tracking_request(raw_url: str, method: str = "GET", body: str = "", timestamp: int = 0) -> list[dict[str, Any]]:
    ga_hits = parse_ga4_request(raw_url, body, timestamp)
    if ga_hits:
        return ga_hits

    gtm_hit = parse_gtm_request(raw_url, timestamp)
    if gtm_hit:
        return [gtm_hit]

    meta_hit = parse_meta_pixel_request(raw_url, body, timestamp)
    if meta_hit:
        return [meta_hit]

    return []


def sanitize_value(val: Any, depth: int = 0) -> Any:
    if depth > 4:
        return "[truncated]"
    if val is None or isinstance(val, (bool, int, float)):
        return val
    if isinstance(val, str):
        if _EMAIL_VAL_RE.match(val.strip()):
            return "[REDACTED_EMAIL]"
        return f"{val[:180]}..." if len(val) > 180 else val
    if isinstance(val, list):
        return [sanitize_value(item, depth + 1) for item in val[:20]]
    if isinstance(val, dict):
        out: dict[str, Any] = {}
        for idx, (k, v) in enumerate(val.items()):
            if idx >= 25:
                break
            key_str = str(k)
            out[key_str] = "[REDACTED]" if _PII_KEY_RE.search(key_str) else sanitize_value(v, depth + 1)
        return out
    return str(val)


def sanitize_data_layer(raw_dl: Any) -> list[Any]:
    if not isinstance(raw_dl, list):
        return []
    return [sanitize_value(entry, 0) for entry in raw_dl[:50]]


def _extract_datalayer_consent_commands(data_layer: list[Any]) -> list[dict[str, Any]]:
    commands: list[dict[str, Any]] = []
    for entry in data_layer:
        if isinstance(entry, list) and len(entry) >= 2 and entry[0] == "consent" and entry[1] in ("default", "update"):
            params = entry[2] if len(entry) >= 3 and isinstance(entry[2], dict) else {}
            commands.append({"action": entry[1], "params": params})
        elif isinstance(entry, dict) and entry.get("0") == "consent" and entry.get("1") in ("default", "update"):
            params = entry.get("2") if isinstance(entry.get("2"), dict) else {}
            commands.append({"action": entry["1"], "params": params})
    return commands


def audit_page_session(
    page_url: str = "",
    page_title: str = "",
    requests: list[dict[str, Any]] | None = None,
    page_snapshot: dict[str, Any] | None = None,
    audited_at: str | None = None,
) -> dict[str, Any]:
    requests = requests or []
    page_snapshot = page_snapshot or {}
    audited_at = audited_at or datetime.now(timezone.utc).isoformat()

    ga4_events: list[dict[str, Any]] = []
    legacy_ua_ids: set[str] = set()
    gtm_loads: list[dict[str, Any]] = []
    gtag_ids: set[str] = set()
    meta_events: list[dict[str, Any]] = []

    for req in requests:
        parsed = parse_tracking_request(
            req.get("url", ""),
            req.get("method", "GET"),
            req.get("body", "") or "",
            int(req.get("timestamp", 0) or 0),
        )
        for item in parsed:
            plat = item["platform"]
            if plat == "ga4":
                ga4_events.append(item)
            elif plat == "ua_legacy":
                if item.get("measurementId"):
                    legacy_ua_ids.add(item["measurementId"])
            elif plat == "gtm":
                gtm_loads.append(item)
            elif plat == "gtag":
                gtag_ids.add(item["containerId"])
            elif plat == "meta_pixel":
                meta_events.append(item)

    # GTM containers
    gtm_counts: dict[str, int] = {}
    for load in gtm_loads:
        cid = load["containerId"]
        gtm_counts[cid] = gtm_counts.get(cid, 0) + 1

    for cid in page_snapshot.get("gtmContainers") or []:
        upper = str(cid).upper()
        if _GTM_ID_RE.match(upper) and upper not in gtm_counts:
            gtm_counts[upper] = 1

    script_counts: dict[str, int] = {}
    for cid in page_snapshot.get("gtmScriptIds") or []:
        upper = str(cid).upper()
        if _GTM_ID_RE.match(upper):
            script_counts[upper] = script_counts.get(upper, 0) + 1
    for cid, cnt in script_counts.items():
        gtm_counts[cid] = max(gtm_counts.get(cid, 0), cnt)

    gtm_containers = list(gtm_counts.keys())
    duplicate_gtm = [{"containerId": k, "count": v} for k, v in gtm_counts.items() if v > 1]

    sanitized_dl = sanitize_data_layer(page_snapshot.get("dataLayer") or [])
    dl_events = [e["event"] for e in sanitized_dl if isinstance(e, dict) and isinstance(e.get("event"), str)]
    consent_commands = _extract_datalayer_consent_commands(sanitized_dl)

    # GA4 analysis
    ga4_ids = list(dict.fromkeys(e["measurementId"] for e in ga4_events if e.get("measurementId")))
    ga4_counts: dict[tuple[str, str], int] = {}
    for ev in ga4_events:
        key = (ev.get("measurementId") or "unknown", ev["eventName"])
        ga4_counts[key] = ga4_counts.get(key, 0) + 1

    ga4_dup_pageviews = [
        {"measurementId": mid, "eventName": en, "count": cnt}
        for (mid, en), cnt in ga4_counts.items()
        if cnt > 1 and en == "page_view"
    ]
    ga4_dup_conversions = [
        {"measurementId": mid, "eventName": en, "count": cnt}
        for (mid, en), cnt in ga4_counts.items()
        if cnt > 1 and en in ("purchase", "add_to_cart")
    ]

    ga4_missing_ecom: list[dict[str, Any]] = []
    for ev in ga4_events:
        if ev["eventName"] in GA4_ECOMMERCE_REVENUE_EVENTS:
            missing: list[str] = []
            if ev["value"] is None or ev["value"] <= 0:
                missing.append("value")
            if not ev.get("currency"):
                missing.append("currency")
            if ev["eventName"] == "purchase" and not ev.get("transactionId"):
                missing.append("transaction_id")
            if missing:
                ga4_missing_ecom.append(
                    {"measurementId": ev.get("measurementId"), "eventName": ev["eventName"], "missing": missing}
                )

    # Consent Mode v2 evaluation
    hits_with_gcd = [e for e in ga4_events if e.get("gcdDecoded") and e["gcdDecoded"]["valid"]]
    hits_with_gcs = [e for e in ga4_events if e.get("gcsDecoded") and e["gcsDecoded"]["valid"]]
    latest_gcd_hit = hits_with_gcd[-1] if hits_with_gcd else None
    first_gcd_hit = hits_with_gcd[0] if hits_with_gcd else None
    latest_gcs_hit = hits_with_gcs[-1] if hits_with_gcs else None

    consent_warnings: list[str] = []
    consent_status = "missing"
    eea_compliant = False

    if not ga4_events:
        if consent_commands:
            consent_status = "configured_no_hits"
            eea_compliant = any(c["action"] == "default" for c in consent_commands)
        else:
            consent_status = "not_applicable"
            eea_compliant = False
    elif not latest_gcd_hit:
        consent_status = "v1_only" if latest_gcs_hit else "missing"
        eea_compliant = False
        consent_warnings.append(
            "Only legacy Consent Mode v1 (gcs) detected; mandatory v2 gcd parameter (ad_user_data, ad_personalization) is missing."
            if latest_gcs_hit
            else "No Google Consent Mode v2 (gcd) parameter detected on GA4 hits. EEA/UK remarketing & conversion modeling will fail."
        )
    else:
        decoded = latest_gcd_hit["gcdDecoded"]
        if decoded["allNotSet"]:
            consent_status = "unconfigured"
            eea_compliant = False
            consent_warnings.append(
                f"gcd={decoded['raw']} indicates all 4 consent signals are 'not_set' (l). Call gtag('consent', 'default', ...) before tags fire."
            )
        elif not decoded["v2SignalsConfigured"]:
            consent_status = "incomplete_v2"
            eea_compliant = False
            consent_warnings.append(
                f"gcd={decoded['raw']} is missing mandatory v2 signals (ad_user_data / ad_personalization)."
            )
        elif decoded["anyDefaultGranted"]:
            consent_status = "eea_risk_default_granted"
            eea_compliant = False
            consent_warnings.append(
                f"Ad consent signals default to 'granted' ({decoded['raw']}) before user opt-in — high GDPR / ePrivacy risk in EEA/UK."
            )
        elif decoded["anyMissingDefault"]:
            consent_status = "missing_default"
            eea_compliant = False
            consent_warnings.append(
                f"Consent update fired without an initial default state ({decoded['raw']}) — race condition may fire tags prior to consent."
            )
        else:
            consent_status = "compliant"
            eea_compliant = True

    # Meta Pixel analysis
    meta_pixel_ids = list(dict.fromkeys(e["pixelId"] for e in meta_events if e.get("pixelId")))
    meta_primary = [e for e in meta_events if not e.get("isAuxiliary")]
    meta_counts: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for ev in meta_primary:
        key = (ev.get("pixelId") or "unknown", ev["eventName"])
        meta_counts.setdefault(key, []).append(ev)

    meta_duplicates: list[dict[str, Any]] = []
    for (pid, en), matching in meta_counts.items():
        if len(matching) > 1:
            unique_eids = {m["eventId"] for m in matching if m.get("eventId")}
            if len(unique_eids) < len(matching) or en == "PageView":
                meta_duplicates.append({"pixelId": pid, "eventName": en, "count": len(matching)})

    meta_missing_value: list[dict[str, Any]] = []
    for ev in meta_primary:
        if ev["eventName"] in META_REVENUE_EVENTS:
            missing = []
            if ev["value"] is None or ev["value"] <= 0:
                missing.append("value")
            if not ev.get("currency"):
                missing.append("currency")
            if missing:
                meta_missing_value.append({"pixelId": ev.get("pixelId"), "eventName": ev["eventName"], "missing": missing})

    meta_purchase_missing_eid = [e for e in meta_primary if e["eventName"] == "Purchase" and not e.get("eventId")]

    # Score & Issues
    score = 100
    issues: list[dict[str, Any]] = []

    def add_issue(code: str, severity: str, category: str, points: int, title: str, detail: str, remediation: str) -> None:
        nonlocal score
        score -= points
        issues.append(
            {
                "code": code,
                "severity": severity,
                "category": category,
                "points": points,
                "title": title,
                "detail": detail,
                "remediation": remediation,
            }
        )

    total_tags = len(ga4_events) + len(gtm_containers) + len(meta_primary)
    if total_tags == 0:
        add_issue(
            "NO_TAGS_DETECTED",
            "critical",
            "ga4",
            60,
            "No analytics or marketing tags detected",
            "Zero GA4, GTM, or Meta Pixel hits were observed on this page.",
            "Verify GTM/gtag.js/Meta Pixel installation, check ad-blocker interference, and confirm tags are published in your live container.",
        )
    else:
        if not ga4_events:
            add_issue(
                "GA4_MISSING",
                "warning",
                "ga4",
                20,
                "No GA4 events fired",
                "Other tracking tags are present, but no GA4 (/g/collect v2) requests were observed.",
                "Verify your GA4 Configuration / Google Tag (G-XXXXXXXXXX) trigger fires on Initialization or All Pages in GTM.",
            )
        elif not any(e["eventName"] == "page_view" for e in ga4_events):
            add_issue(
                "GA4_NO_PAGE_VIEW",
                "warning",
                "ga4",
                15,
                "GA4 active but missing page_view event",
                f"GA4 Measurement ID(s) {', '.join(ga4_ids)} fired {len(ga4_events)} event(s), but none were 'page_view'.",
                "Enable 'Send a page view event when this configuration loads' in your Google Tag or trigger an explicit page_view event.",
            )

        if ga4_dup_pageviews:
            add_issue(
                "GA4_DUPLICATE_PAGE_VIEW",
                "critical",
                "ga4",
                15,
                "Duplicate GA4 page_view detected",
                "; ".join(f"{d['measurementId']} fired page_view {d['count']}x" for d in ga4_dup_pageviews),
                "Remove hardcoded gtag.js snippet if GA4 is already deployed via GTM, or disable duplicate Enhanced Measurement / SPA history triggers.",
            )

        if ga4_dup_conversions:
            add_issue(
                "GA4_DUPLICATE_EVENT",
                "warning",
                "ga4",
                10,
                "Duplicate GA4 conversion event detected",
                "; ".join(f"{d['measurementId']} fired {d['eventName']} {d['count']}x" for d in ga4_dup_conversions),
                "Deduplicate conversion triggers and ensure thank-you page reloads do not re-push the same transaction_id.",
            )

        if ga4_missing_ecom:
            add_issue(
                "GA4_ECOMMERCE_MISSING_PARAMS",
                "warning",
                "ga4",
                10,
                "GA4 e-commerce event missing required revenue parameters",
                "; ".join(f"{m['eventName']} ({m['measurementId']}) missing: {', '.join(m['missing'])}" for m in ga4_missing_ecom),
                "Pass numeric 'value', 3-letter ISO 'currency', and unique 'transaction_id' (for purchase) in GA4 event parameters.",
            )

        if legacy_ua_ids:
            add_issue(
                "LEGACY_UA_DETECTED",
                "info",
                "ga4",
                5,
                "Deprecated Universal Analytics (UA) tag still firing",
                f"Legacy property ID(s) detected: {', '.join(sorted(legacy_ua_ids))}.",
                "Remove sunsetted Universal Analytics tags to reduce page payload bloat and console warnings.",
            )

        if ga4_events:
            if consent_status in ("missing", "v1_only"):
                add_issue(
                    "CONSENT_MODE_V2_MISSING",
                    "critical",
                    "consent",
                    30,
                    "Google Consent Mode v2 (gcd) is missing",
                    consent_warnings[0] if consent_warnings else "No gcd parameter was found on GA4 hits.",
                    "Deploy a Google-certified CMP (Cookiebot, OneTrust, Pandectes, Shopify Privacy) or call gtag('consent', 'default', { ad_storage: 'denied', analytics_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' }) before GTM loads.",
                )
            elif consent_status in ("unconfigured", "incomplete_v2"):
                add_issue(
                    "CONSENT_MODE_V2_INCOMPLETE",
                    "critical",
                    "consent",
                    25,
                    "Google Consent Mode v2 is incomplete / unconfigured",
                    consent_warnings[0],
                    "Configure all 4 mandatory Consent Mode v2 parameters (ad_storage, analytics_storage, ad_user_data, ad_personalization) on Consent Initialization before any Google tags fire.",
                )
            elif consent_status == "eea_risk_default_granted":
                add_issue(
                    "CONSENT_DEFAULT_GRANTED_EEA_RISK",
                    "warning",
                    "consent",
                    15,
                    "Consent Mode v2 defaults to GRANTED (EEA/UK GDPR risk)",
                    consent_warnings[0],
                    "Set default consent states for ad_storage, ad_user_data, and ad_personalization to 'denied' for EEA/UK visitors until explicit banner opt-in.",
                )
            elif consent_status == "missing_default":
                add_issue(
                    "CONSENT_MISSING_DEFAULT",
                    "warning",
                    "consent",
                    10,
                    "Consent Mode update fired without a default state",
                    consent_warnings[0],
                    "Ensure gtag('consent', 'default', ...) executes synchronously in <head> before GTM/gtag.js loads.",
                )

        if duplicate_gtm:
            add_issue(
                "GTM_DUPLICATE_CONTAINER",
                "warning",
                "gtm",
                10,
                "Duplicate GTM container loaded",
                "; ".join(f"{d['containerId']} loaded {d['count']}x" for d in duplicate_gtm),
                "Remove the duplicate GTM <script> snippet from your theme header or plugin settings to avoid double-counting every tag.",
            )

        if meta_duplicates:
            add_issue(
                "META_DUPLICATE_EVENT",
                "critical",
                "meta",
                15,
                "Duplicate Meta Pixel event firing",
                "; ".join(f"Pixel {d['pixelId']} fired {d['eventName']} {d['count']}x" for d in meta_duplicates),
                "Ensure Meta Pixel base code & event calls are not duplicated across Shopify native Facebook channel, GTM, and theme code.",
            )

        if meta_missing_value:
            add_issue(
                "META_MISSING_VALUE_CURRENCY",
                "warning",
                "meta",
                12,
                "Meta Pixel revenue event missing value or currency",
                "; ".join(f"{m['eventName']} (Pixel {m['pixelId']}) missing: {', '.join(m['missing'])}" for m in meta_missing_value),
                "Include numeric 'value' (> 0) and 3-letter ISO 'currency' (e.g. USD, EUR) in fbq('track', 'Purchase', { value, currency }) so Meta ROAS bidding works accurately.",
            )

        if meta_purchase_missing_eid:
            add_issue(
                "META_MISSING_EVENT_ID",
                "info",
                "meta",
                5,
                "Meta Purchase event missing eventID (CAPI deduplication)",
                f"{len(meta_purchase_missing_eid)} Purchase hit(s) lacked an 'eid' parameter.",
                "Pass { eventID: order_id } as the 4th argument to fbq('track', 'Purchase', {...}, { eventID }) to deduplicate against Meta Conversions API (CAPI).",
            )

    score = max(0, min(100, score))
    grade = "A" if score >= 90 else "B" if score >= 75 else "C" if score >= 50 else "F"
    status = "healthy" if score >= 90 else "good" if score >= 75 else "warning" if score >= 50 else "critical"

    return {
        "pageUrl": page_url,
        "pageTitle": page_title,
        "auditedAt": audited_at,
        "healthScore": score,
        "grade": grade,
        "status": status,
        "summary": {
            "ga4Events": len(ga4_events),
            "ga4Properties": len(ga4_ids),
            "gtmContainers": len(gtm_containers),
            "dataLayerEntries": len(sanitized_dl),
            "metaEvents": len(meta_primary),
            "metaPixels": len(meta_pixel_ids),
            "issuesCount": len(issues),
            "criticalCount": sum(1 for i in issues if i["severity"] == "critical"),
            "warningCount": sum(1 for i in issues if i["severity"] == "warning"),
            "infoCount": sum(1 for i in issues if i["severity"] == "info"),
        },
        "ga4": {
            "measurementIds": ga4_ids,
            "events": ga4_events,
            "duplicatePageViews": ga4_dup_pageviews,
            "duplicateConversions": ga4_dup_conversions,
            "missingEcommerceParams": ga4_missing_ecom,
            "legacyUaIds": sorted(legacy_ua_ids),
        },
        "consent": {
            "present": bool(latest_gcd_hit or latest_gcs_hit),
            "version": "v2" if latest_gcd_hit else "v1" if latest_gcs_hit else None,
            "status": consent_status,
            "eeaCompliant": eea_compliant,
            "gcs": latest_gcs_hit["gcsDecoded"] if latest_gcs_hit else None,
            "gcd": latest_gcd_hit["gcdDecoded"] if latest_gcd_hit else None,
            "initialGcd": first_gcd_hit["gcdDecoded"] if first_gcd_hit else None,
            "signals": latest_gcd_hit["gcdDecoded"]["signals"] if latest_gcd_hit else None,
            "warnings": consent_warnings,
            "dataLayerConsentCommands": consent_commands,
        },
        "gtm": {
            "containers": gtm_containers,
            "gtagIds": sorted(gtag_ids),
            "duplicateContainers": duplicate_gtm,
            "dataLayerCount": len(sanitized_dl),
            "dataLayerEvents": dl_events,
            "dataLayerSample": sanitized_dl[:15],
        },
        "meta": {
            "pixelIds": meta_pixel_ids,
            "events": meta_events,
            "duplicateEvents": meta_duplicates,
            "missingValueEvents": meta_missing_value,
        },
        "issues": issues,
    }
