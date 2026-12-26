"""Real Playwright Chromium Runner for TagPulse Automated Funnel Monitoring."""

from __future__ import annotations

import glob
import os
import time
from pathlib import Path
from typing import Any

from playwright.sync_api import sync_playwright

from .parsers import audit_page_session


def resolve_chromium_executable() -> str | None:
    """Resolve an available Chromium executable across Windows cached Playwright installs & Linux."""
    env_override = os.environ.get("TAGPULSE_CHROMIUM_PATH")
    if env_override and Path(env_override).is_file():
        return env_override

    candidates: list[str] = []
    local_app_data = os.environ.get("LOCALAPPDATA")
    if local_app_data:
        base = os.path.join(local_app_data, "ms-playwright")
        candidates.extend(sorted(glob.glob(os.path.join(base, "chromium-*", "chrome-win64", "chrome.exe")), reverse=True))
        candidates.extend(
            sorted(glob.glob(os.path.join(base, "chromium_headless_shell-*", "chrome-headless-shell-win64", "chrome-headless-shell.exe")), reverse=True)
        )

    home = str(Path.home())
    linux_base = os.path.join(home, ".cache", "ms-playwright")
    candidates.extend(sorted(glob.glob(os.path.join(linux_base, "chromium-*", "chrome-linux", "chrome")), reverse=True))

    for path in candidates:
        if Path(path).is_file():
            return path
    return None


_SNAPSHOT_JS = """
() => {
  const gtmContainers = [];
  if (window.google_tag_manager && typeof window.google_tag_manager === 'object') {
    for (const key of Object.keys(window.google_tag_manager)) {
      if (/^GTM-[A-Z0-9]+$/i.test(key)) gtmContainers.push(key.toUpperCase());
    }
  }
  const gtmScriptIds = [];
  for (const s of document.querySelectorAll('script[src]')) {
    const src = s.getAttribute('src') || '';
    const m = /[?&]id=(GTM-[A-Z0-9]+)/i.exec(src);
    if (m) gtmScriptIds.push(m[1].toUpperCase());
  }
  const rawDl = Array.isArray(window.dataLayer) ? window.dataLayer.slice(0, 40) : [];
  const safeDl = rawDl.map((entry) => {
    try {
      if (entry && typeof entry === 'object' && typeof entry.length === 'number' && !Array.isArray(entry)) {
        return Array.from(entry);
      }
      return JSON.parse(JSON.stringify(entry));
    } catch {
      return { event: entry && entry.event ? String(entry.event) : '[unserializable]' };
    }
  });
  return {
    pageTitle: document.title || '',
    gtmContainers,
    gtmScriptIds,
    dataLayer: safeDl,
  };
}
"""


def run_playwright_audit(
    url: str,
    consent_click_selector: str | None = None,
    wait_after_load_ms: int = 800,
    timeout_ms: int = 25000,
) -> dict[str, Any]:
    """Launch real headless Chromium via Playwright, capture tracking requests & DOM snapshot, and audit."""
    started = time.perf_counter()
    captured_requests: list[dict[str, Any]] = []
    page_snapshot: dict[str, Any] = {}
    final_url = url

    with sync_playwright() as p:
        launch_kwargs: dict[str, Any] = {"headless": True}
        default_exe = p.chromium.executable_path
        if not default_exe or not Path(default_exe).is_file():
            resolved = resolve_chromium_executable()
            if resolved:
                launch_kwargs["executable_path"] = resolved

        browser = p.chromium.launch(**launch_kwargs)
        try:
            context = browser.new_context(
                viewport={"width": 1366, "height": 900},
                user_agent=(
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 TagPulseMonitor/1.0"
                ),
            )
            page = context.new_page()

            def on_request(req) -> None:
                try:
                    body = req.post_data or ""
                except Exception:
                    body = ""
                captured_requests.append(
                    {
                        "url": req.url,
                        "method": req.method,
                        "body": body,
                        "timestamp": int(time.time() * 1000),
                    }
                )

            page.on("request", on_request)
            page.goto(url, wait_until="networkidle", timeout=timeout_ms)
            if wait_after_load_ms > 0:
                page.wait_for_timeout(wait_after_load_ms)

            # Optional CMP consent banner click to verify pre-consent vs post-consent transitions
            if consent_click_selector and consent_click_selector.strip():
                locator = page.locator(consent_click_selector.strip()).first
                if locator.count() > 0:
                    locator.click(timeout=5000)
                    page.wait_for_timeout(600)

            final_url = page.url
            page_snapshot = page.evaluate(_SNAPSHOT_JS)
        finally:
            browser.close()

    duration_ms = int((time.perf_counter() - started) * 1000)
    audit = audit_page_session(
        page_url=final_url,
        page_title=page_snapshot.get("pageTitle", ""),
        requests=captured_requests,
        page_snapshot=page_snapshot,
    )
    return {
        "audit": audit,
        "duration_ms": duration_ms,
        "captured_request_count": len(captured_requests),
    }
