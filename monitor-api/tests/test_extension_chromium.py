"""Real Chromium MV3 Extension loading, manifest audit, Chrome Web Store ZIP & GitHub Pages docs verification."""

from __future__ import annotations

import http.server
import json
import re
import threading
import zipfile
from pathlib import Path

from playwright.sync_api import sync_playwright

from app.runner import resolve_chromium_executable

REPO_ROOT = Path(__file__).resolve().parents[2]
EXT_DIR = REPO_ROOT / "extension"
DIST_ZIP = REPO_ROOT / "dist" / "tagpulse-auditor-v1.0.0.zip"


def test_manifest_v3_least_privilege_and_cws_zip():
    manifest = json.loads((EXT_DIR / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["manifest_version"] == 3
    assert 0 < len(manifest["description"]) <= 132, f"CWS description too long: {len(manifest['description'])}"
    assert manifest["homepage_url"] == "https://ngrey9.github.io/tagpulse/"
    assert set(manifest["permissions"]) == {"webRequest", "activeTab", "storage", "scripting"}

    # Zero overly broad host permissions (zero CWS red flags)
    for hp in manifest["host_permissions"]:
        assert hp not in ("<all_urls>", "*://*/*", "http://*/*", "https://*/*")

    # Verify packaged Chrome Web Store ZIP exists and contains all required assets cleanly
    assert DIST_ZIP.is_file(), f"Missing packaged extension ZIP: {DIST_ZIP}"
    with zipfile.ZipFile(DIST_ZIP, "r") as zf:
        assert zf.testzip() is None
        names = set(zf.namelist())
        assert "manifest.json" in names
        assert "background.js" in names
        assert "popup.html" in names
        assert "popup.js" in names
        assert "report.html" in names
        assert "core/parsers.js" in names
        assert "core/report.js" in names
        for size in (16, 32, 48, 128):
            assert f"icons/icon{size}.png" in names
        # Ensure test files & junk are excluded from CWS distribution ZIP
        assert not any(n.startswith("tests/") or "__pycache__" in n or ".DS_Store" in n for n in names)

        zip_manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        assert zip_manifest["manifest_version"] == 3
        assert 0 < len(zip_manifest["description"]) <= 132
        unowned_domain = "tagpulse" + ".dev"
        zip_popup = zf.read("popup.html").decode("utf-8")
        assert unowned_domain not in zip_popup
        assert "https://ngrey9.github.io/tagpulse/" in zip_popup
        zip_report = zf.read("core/report.js").decode("utf-8")
        assert unowned_domain not in zip_report


def test_load_mv3_extension_in_real_chromium(tmp_path):
    """Load unpacked MV3 extension in real Chromium, confirm live service worker and zero UI runtime errors."""
    user_data_dir = tmp_path / "chrome-profile"
    ext_path = str(EXT_DIR.resolve())

    with sync_playwright() as p:
        launch_kwargs = {
            "headless": True,
            "args": [
                "--headless=new",
                f"--disable-extensions-except={ext_path}",
                f"--load-extension={ext_path}",
            ],
        }
        default_exe = p.chromium.executable_path
        if not default_exe or not Path(default_exe).is_file():
            resolved = resolve_chromium_executable()
            assert resolved is not None, "No Chromium binary available"
            launch_kwargs["executable_path"] = resolved

        context = p.chromium.launch_persistent_context(str(user_data_dir), **launch_kwargs)
        try:
            # Wait for MV3 background service worker to initialize
            sw = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker", timeout=10000)
            assert sw.url.startswith("chrome-extension://")
            assert sw.url.endswith("/background.js")
            extension_id = sw.url.split("/")[2]

            # Open popup.html directly in extension origin and confirm zero runtime errors
            popup_errors: list[str] = []
            popup_page = context.new_page()
            popup_page.on("pageerror", lambda err: popup_errors.append(str(err)))
            popup_page.goto(f"chrome-extension://{extension_id}/popup.html", wait_until="domcontentloaded")
            popup_page.wait_for_timeout(400)
            assert popup_errors == [], f"Popup page errors: {popup_errors}"
            assert "TagPulse Auditor" in popup_page.content()
            assert popup_page.locator("#btn-export-pdf").is_visible()

            # Open report.html directly in extension origin and confirm PDF report renders cleanly
            report_errors: list[str] = []
            report_page = context.new_page()
            report_page.on("pageerror", lambda err: report_errors.append(str(err)))
            report_page.goto(f"chrome-extension://{extension_id}/report.html", wait_until="domcontentloaded")
            report_page.wait_for_timeout(400)
            assert report_errors == [], f"Report page errors: {report_errors}"
            assert "TagPulse Tracking" in report_page.content()
            assert report_page.locator("#tp-print-btn").is_visible()
        finally:
            context.close()


def test_docs_site_and_cws_privacy_readiness():
    """Verify GitHub Pages docs/ & legal pages contain mandatory Chrome Web Store disclosures and zero fake links."""
    docs_dir = REPO_ROOT / "docs"
    required_files = [
        ".nojekyll",
        "index.html",
        "privacy.html",
        "terms.html",
        "refund.html",
        "styles.css",
        "app.js",
    ]
    for name in required_files:
        assert (docs_dir / name).is_file(), f"Missing docs asset: {name}"
    assert (docs_dir / ".nojekyll").stat().st_size == 0

    unowned_domain = "tagpulse" + ".dev"
    expected_polar_links = {
        "https://buy.polar.sh/polar_cl_yLtimau3JayAkoPGq2BPqwxjpGMI7pCitlBWC2eZezF",
        "https://buy.polar.sh/polar_cl_PBHQyF7ZSez45sKAUj06dDtk0m89eWWzRX3ok1ukK6J",
    }
    index_html = (docs_dir / "index.html").read_text(encoding="utf-8")
    assert "https://github.com/NGrey9/tagpulse" in index_html
    assert "https://ngrey9.github.io/veristack-studio/#contact" in index_html
    assert "nguyennhanqng123@gmail.com" in index_html
    assert "./privacy.html" in index_html
    assert "./terms.html" in index_html
    assert "./refund.html" in index_html
    assert unowned_domain not in index_html
    found_polar_links = set(re.findall(r"https://buy\.polar\.sh/[A-Za-z0-9_-]+", index_html))
    assert found_polar_links == expected_polar_links, f"Expected exact 2 live Polar.sh links, got {found_polar_links}"

    privacy_html = (docs_dir / "privacy.html").read_text(encoding="utf-8")
    assert "Chrome Web Store User Data Policy" in privacy_html
    assert "Limited Use" in privacy_html
    assert "Zero-PII" in privacy_html or "Zero PII" in privacy_html
    assert "nguyennhanqng123@gmail.com" in privacy_html
    assert "Nguyen Thanh Nhan" in privacy_html
    for perm in ("webRequest", "activeTab", "storage", "scripting"):
        assert perm in privacy_html

    terms_html = (docs_dir / "terms.html").read_text(encoding="utf-8")
    assert "MIT License" in terms_html
    assert "Acceptable Use" in terms_html
    assert "nguyennhanqng123@gmail.com" in terms_html

    refund_html = (docs_dir / "refund.html").read_text(encoding="utf-8")
    assert "14-Day Money-Back Guarantee" in refund_html
    assert "14 calendar days" in refund_html
    assert "nguyennhanqng123@gmail.com" in refund_html

    # Confirm zero localhost or unowned domain links remain inside extension/ production files
    popup_html = (EXT_DIR / "popup.html").read_text(encoding="utf-8")
    assert "127.0.0.1" not in popup_html
    assert "localhost" not in popup_html
    assert unowned_domain not in popup_html


def _start_subpath_docs_server(docs_dir: Path):
    """Serve docs/ under the exact GitHub Pages subpath `/tagpulse/` on an ephemeral localhost port."""

    class SubpathHandler(http.server.SimpleHTTPRequestHandler):
        def translate_path(self, path: str) -> str:
            clean = path.split("?", 1)[0].split("#", 1)[0]
            if clean == "/tagpulse" or clean == "/tagpulse/":
                rel = "index.html"
            elif clean.startswith("/tagpulse/"):
                rel = clean[len("/tagpulse/") :]
            else:
                return str(docs_dir / "__not_found__")
            return str((docs_dir / rel).resolve())

        def log_message(self, format: str, *args) -> None:
            return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), SubpathHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{server.server_port}"


def test_docs_pages_render_in_chromium_with_interactive_workbench_xss_and_subpath_audit():
    """Subpath-audit /tagpulse/ and /tagpulse/privacy.html in real Chromium across desktop/mobile, presets, exports & XSS."""
    docs_dir = REPO_ROOT / "docs"
    server, base_origin = _start_subpath_docs_server(docs_dir)
    try:
        with sync_playwright() as p:
            launch_kwargs = {"headless": True}
            default_exe = p.chromium.executable_path
            if not default_exe or not Path(default_exe).is_file():
                resolved = resolve_chromium_executable()
                assert resolved is not None, "No Chromium binary available"
                launch_kwargs["executable_path"] = resolved

            browser = p.chromium.launch(**launch_kwargs)
            try:
                context = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
                page = context.new_page()
                console_errors: list[str] = []
                page_errors: list[str] = []
                failed_requests: list[str] = []
                external_requests: list[str] = []

                page.on("pageerror", lambda err: page_errors.append(str(err)))
                page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
                page.on("requestfailed", lambda req: failed_requests.append(f"{req.url}: {req.failure}"))
                page.on(
                    "request",
                    lambda req: external_requests.append(req.url)
                    if not req.url.startswith((base_origin, "blob:", "data:"))
                    else None,
                )

                # 1. Load /tagpulse/ subpath and verify Preset 1 (EEA Compliant Consent Mode v2)
                resp = page.goto(f"{base_origin}/tagpulse/", wait_until="networkidle")
                assert resp is not None and resp.status == 200
                assert page.locator("#consent-tbody tr").count() == 4
                assert page.locator("#hits-tbody tr").count() == 2
                assert "ALL CHECKS PASSED" in page.locator("#workbench-status").inner_text()
                assert page.locator("#kpi-score").inner_text().strip() == "100"

                # 2. Switch to Preset 2 (GDPR Pre-Consent Violation)
                page.locator('[data-preset="gdpr-violation"]').click()
                status_gdpr = page.locator("#workbench-status").inner_text()
                findings_gdpr = page.locator("#findings-list").inner_text()
                assert "GDPR" in status_gdpr
                assert "ad_user_data" in findings_gdpr and "ad_personalization" in findings_gdpr
                assert "remarketing" in findings_gdpr.lower()

                # 3. Switch to Preset 3 (Double-Fire Purchase Inflation) & test JSON + Printable HTML downloads
                page.locator('[data-preset="double-fire-purchase"]').click()
                assert "2.00" in page.locator("#workbench-status").inner_text()
                assert "$249.50 USD" in page.locator("#roas-panel").inner_text()
                assert "$499.00 USD" in page.locator("#roas-panel").inner_text()
                assert "pushUniquePurchase" in page.locator("#findings-list").inner_text()

                with page.expect_download() as dl_json_info:
                    page.locator("#btn-export-json").click()
                json_text = Path(dl_json_info.value.path()).read_text(encoding="utf-8")
                parsed_json = json.loads(json_text)
                assert parsed_json["revenue"]["inflationMultiplier"] == 2
                assert parsed_json["revenue"]["overcountRevenue"] == 249.5

                with page.expect_download() as dl_html_info:
                    page.locator("#btn-export-html").click()
                exported_html = Path(dl_html_info.value.path()).read_text(encoding="utf-8")
                assert "script-src 'none'" in exported_html
                assert "ORD-2026-99421" in exported_html

                # 4. XSS Injection Audit (raw payload + embedded in collect?v=2 URL)
                xss_payload = "<img src=x onerror=window.__xss=1>"
                page.locator("#workbench-input").fill(xss_payload)
                page.locator("#btn-run-audit").click()
                assert page.evaluate("() => window.__xss") is None

                xss_url = (
                    "collect?v=2&tid=G-XSS123&en="
                    + xss_payload
                    + "&gcs=G111&gcd=13r3r3r3r5&ep.transaction_id="
                    + xss_payload
                )
                page.locator("#workbench-input").fill(xss_url)
                page.locator("#btn-run-audit").click()
                assert page.evaluate("() => window.__xss") is None
                assert xss_payload in page.locator("#hits-tbody").inner_text()

                with page.expect_download() as dl_xss_html_info:
                    page.locator("#btn-export-html").click()
                xss_exported_html = Path(dl_xss_html_info.value.path()).read_text(encoding="utf-8")
                assert xss_payload not in xss_exported_html
                assert "&lt;img src=x onerror=window.__xss=1&gt;" in xss_exported_html

                # Restore clean preset before viewport overflow audit
                page.locator('[data-preset="eea-compliant"]').click()

                # 5. Desktop 1440x900 & Mobile 390x844 overflow checks across subpath pages
                for route in ("/tagpulse/", "/tagpulse/privacy.html", "/tagpulse/terms.html", "/tagpulse/refund.html"):
                    page.set_viewport_size({"width": 1440, "height": 900})
                    r_d = page.goto(f"{base_origin}{route}", wait_until="networkidle")
                    assert r_d is not None and r_d.status == 200
                    assert page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth") is False, (
                        f"{route} overflows on 1440x900"
                    )

                    page.set_viewport_size({"width": 390, "height": 844})
                    r_m = page.goto(f"{base_origin}{route}", wait_until="networkidle")
                    assert r_m is not None and r_m.status == 200
                    assert page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth") is False, (
                        f"{route} overflows on 390x844"
                    )

                page.goto(f"{base_origin}/tagpulse/privacy.html", wait_until="networkidle")
                assert "Chrome Web Store User Data Policy" in page.content()
                assert console_errors == [], f"Console errors: {console_errors}"
                assert page_errors == [], f"Page errors: {page_errors}"
                assert failed_requests == [], f"Failed network requests: {failed_requests}"
                assert external_requests == [], f"Unexpected external requests: {external_requests}"
            finally:
                browser.close()
    finally:
        server.shutdown()
        server.server_close()
