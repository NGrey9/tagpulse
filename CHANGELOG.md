# Changelog

All notable changes to **TagPulse** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.0] - 2026-12-26

### Added
- **TagPulse Pro — Live Polar.sh USD Checkouts (`$49` Indie & `$149` Agency):**
  - Wired verified live Polar.sh Merchant of Record checkout links into `docs/index.html` and `README.md` with `target="_blank" rel="noopener noreferrer"`:
    - **Indie Pro (`$49` one-time):** `TAGPULSE-...` License Key (3 activations) + `tagpulse-pro-v1.0.0.zip` (`94,648` bytes, SHA-256 `72f20d65c34f1f5b6475893510ef3df58a4751819e720d6360880f6a6b5ea5ab`) & `.sha256`.
    - **Agency Pro (`$149` one-time):** `TAGPULSE-AGENCY-...` License Key (15 activations) + same verified Pro bundle & `.sha256`.
  - Commercial Pro Pack (`tagpulse-pro-v1.0.0.zip`) is delivered privately via Polar.sh and kept 100% separate from the public MIT repository (`0` `pro-pack/` directories, `0` commercial Pro `.zip` archives in public Git).
- **Legal & Verification Hardening:**
  - Updated `docs/terms.html`, `docs/refund.html`, and `docs/privacy.html` for Polar.sh Merchant of Record licensing and 14-day full refund guarantee while preserving MIT Free Core (`$0` forever), Chrome Web Store `125/132`-char `manifest.json`, and Strict CSP (`connect-src 'none'`, `0` CDNs, `0` `innerHTML`).
  - Upgraded `tests/verify-repo.test.mjs` with exact Polar.sh URL allowlist & Pro bundle separation checks, and added `tests/playwright-subpath-audit.py` verifying `/tagpulse/` (`polarLinksVerified: 2`, `0px` desktop/mobile overflow, active XSS probe `undefined`).

## [1.0.0] - 2026-12-26

### Added
- **Chrome MV3 Extension (`extension/` + `dist/tagpulse-auditor-v1.0.0.zip`):**
  - Least-privilege Manifest V3 extension (`webRequest`, `activeTab`, `storage`, `scripting` + scoped analytics `host_permissions`, `homepage_url` pointing to `https://ngrey9.github.io/tagpulse/`).
  - Real-time GA4 GET & multi-line batched POST `/g/collect` parsing, full Google Consent Mode v2 (`gcs` + `gcd`) decoding with EEA/UK default-denied validation, GTM container + PII-redacted `dataLayer` inspection, and Meta Pixel duplicate/revenue/CAPI `eid` auditing.
  - Per-tab serialized async storage queue (`enqueueTabOp`) preventing `chrome.storage.session` race conditions during concurrent beacon bursts.
  - XSS-escaped printable Client PDF Audit Report (`window.print()`) and JSON export.
  - Deterministic Chrome Web Store package `dist/tagpulse-auditor-v1.0.0.zip` (40,752 bytes, SHA-256 `3d545602144ed78387e731ba3348e67cdf64fc89626bc08c3fdede258cc75fbe`, Chrome Web Store `<= 132`-char manifest description verified by automated tests).
- **Playwright Chromium CLI & 24/7 Monitoring API (`monitor-api/`):**
  - One-shot CI/CD CLI (`python -m app.cli`) with deterministic exit codes (`0` pass, `2` regression failure, `1` validation/runtime error), optional CMP banner clicking (`--consent-selector`), and JSON report export (`--out`).
  - FastAPI REST API, SQLite WAL persistence, run-to-run regression diffing, Web Dashboard (`/`), periodic scheduler (`app/scheduler.py`), and Slack Block Kit / Discord Embed / generic JSON webhook alerts.
  - Hardened SSRF guard in `app/schemas.py` always blocking cloud metadata endpoints and automatically blocking private/loopback networks in production (`TAGPULSE_ENV=production` / `TAGPULSE_BLOCK_PRIVATE_URLS=1`).
  - Production `Dockerfile` built on `mcr.microsoft.com/playwright/python`.
- **GitHub Pages Zero-Install Audit Workbench, Chrome Web Store Privacy Policy & Governance (`docs/`, `.github/workflows/ci.yml`):**
  - Zero-CDN, Strict-CSP static GitHub Pages site (`docs/index.html`, `docs/privacy.html`, `docs/terms.html`, `docs/refund.html`, `docs/styles.css`, `docs/app.js`, `docs/.nojekyll`) featuring a 100% client-side GA4 Consent Mode v2 & Ecommerce Tag Audit Workbench (3 realistic presets: EEA Compliant v2, GDPR Pre-Consent Violation, Double-Fire Purchase ROAS Inflation + JSON / Printable HTML report exports) and Chrome Web Store Limited Use Privacy Policy.
  - OpenSSF governance files (`LICENSE`, `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`), cross-platform Ubuntu/Windows GitHub Actions CI, and full JS + Python + real Chromium Playwright test suites.
