"""Real Chromium MV3 Extension loading, manifest audit, Chrome Web Store ZIP & GitHub Pages docs verification."""

from __future__ import annotations

import json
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
    fake_polar = "buy." + "polar.sh"
    index_html = (docs_dir / "index.html").read_text(encoding="utf-8")
    assert "https://github.com/NGrey9/tagpulse" in index_html
    assert "https://ngrey9.github.io/veristack-studio/#contact" in index_html
    assert "nguyennhanqng123@gmail.com" in index_html
    assert "./privacy.html" in index_html
    assert "./terms.html" in index_html
    assert "./refund.html" in index_html
    assert unowned_domain not in index_html
    assert fake_polar not in index_html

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


def test_docs_pages_render_in_chromium_with_interactive_decoder_and_zero_errors():
    """Render docs/index.html and docs/privacy.html in real Chromium, verifying interactive decoder & zero errors."""
    docs_dir = REPO_ROOT / "docs"
    with sync_playwright() as p:
        launch_kwargs = {"headless": True}
        default_exe = p.chromium.executable_path
        if not default_exe or not Path(default_exe).is_file():
            resolved = resolve_chromium_executable()
            assert resolved is not None, "No Chromium binary available"
            launch_kwargs["executable_path"] = resolved

        browser = p.chromium.launch(**launch_kwargs)
        try:
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            errors: list[str] = []
            page.on("pageerror", lambda err: errors.append(str(err)))
            page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)

            page.goto((docs_dir / "index.html").resolve().as_uri(), wait_until="domcontentloaded")
            assert page.locator("#decoder-tbody tr").count() == 4
            assert "EEA/UK COMPLIANT" in page.locator("#decoder-status").inner_text()

            # Click GDPR risk preset (13t3t3t3t5) and verify live DOM-safe update
            page.locator('[data-preset-gcd="13t3t3t3t5"]').click()
            assert "EEA/UK GDPR RISK" in page.locator("#decoder-status").inner_text()
            assert "Granted by Default" in page.locator("#decoder-tbody").inner_text()

            # Check mobile viewport has zero horizontal overflow across all 4 docs pages
            for page_name in ("index.html", "privacy.html", "terms.html", "refund.html"):
                page.set_viewport_size({"width": 1440, "height": 900})
                page.goto((docs_dir / page_name).resolve().as_uri(), wait_until="domcontentloaded")
                overflow_desktop = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth")
                assert overflow_desktop is False, f"docs/{page_name} overflows on 1440px desktop viewport"

                page.set_viewport_size({"width": 390, "height": 844})
                overflow_mobile = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth")
                assert overflow_mobile is False, f"docs/{page_name} overflows on 390px mobile viewport"

            page.goto((docs_dir / "privacy.html").resolve().as_uri(), wait_until="domcontentloaded")
            assert "Chrome Web Store User Data Policy" in page.content()
            assert errors == [], f"Browser errors on docs pages: {errors}"
        finally:
            browser.close()
