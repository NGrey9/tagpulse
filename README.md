# TagPulse — Chrome MV3 Extension & Playwright GA4 / Google Consent Mode v2 Regression Auditor

**TagPulse** is an open-source (MIT) analytics QA and consent verification toolkit combining a **100% local-first Chrome Manifest V3 extension** with an automated **Playwright Chromium CLI & 24/7 FastAPI monitoring backend**.

- **Live Zero-Install GA4 Consent Mode v2 & Ecommerce Audit Workbench:** [https://ngrey9.github.io/tagpulse/](https://ngrey9.github.io/tagpulse/)
- **Live Polar.sh USD Checkout (Instant License Key + `tagpulse-pro-v1.0.0.zip` `94,648 B` & `.sha256` · [14-Day Refund Policy](https://ngrey9.github.io/tagpulse/refund.html)):**
  - **[Buy TagPulse Pro Indie (`$49` USD one-time)](https://buy.polar.sh/polar_cl_yLtimau3JayAkoPGq2BPqwxjpGMI7pCitlBWC2eZezF)** · **[Buy TagPulse Pro Agency (`$149` USD one-time)](https://buy.polar.sh/polar_cl_PBHQyF7ZSez45sKAUj06dDtk0m89eWWzRX3ok1ukK6J)**
- **GitHub Repository & CWS Privacy Policy:** [https://github.com/NGrey9/tagpulse](https://github.com/NGrey9/tagpulse) · [Zero-PII Privacy Policy](https://ngrey9.github.io/tagpulse/privacy.html)
- **Maintainer:** Nguyen Thanh Nhan ([NGrey9](https://github.com/NGrey9) · [VeriStack Studio](https://ngrey9.github.io/veristack-studio/)) — `nguyennhanqng123@gmail.com`

---

## What TagPulse Audits

Both the Chrome MV3 extension (`extension/core/parsers.js`) and the Playwright Python engine (`monitor-api/app/parsers.py`) implement **100% deterministic parser & scoring parity**:

- **GA4 Measurement Protocol v2 (`/g/collect`):** GET hits and multi-line batched POST payloads, duplicate `page_view` / conversion detection, missing e-commerce `value` / `currency` / `transaction_id`, Server-Side GTM custom endpoint detection, and deprecated Universal Analytics (`UA-*`) warnings.
- **Google Consent Mode v2 (`gcs` & `gcd`):** Full decoding of legacy `gcs` (`G100`–`G111`) and all 9 `gcd` bitmask states (`l, m, n, p, q, r, t, u, v`) across `ad_storage`, `analytics_storage`, `ad_user_data`, and `ad_personalization`, flagging EEA/UK GDPR risks (missing `gcd`, unconfigured `l`, default-granted `t/u/v`, or missing-default `m/n`).
- **Google Tag Manager (`GTM-*` & `dataLayer`):** Container load & duplicate snippet detection plus automatic PII-redacted `dataLayer` snapshotting.
- **Meta Pixel (`facebook.com/tr`):** Standard vs. auxiliary event classification, duplicate firing detection, missing revenue `value`/`currency`, and Conversions API (CAPI) `eid` deduplication checks.
- **Client PDF Audit Reports & Regression Webhooks:** One-click printable Client PDF reports (`window.print()`) in the browser extension, CI/CD exit codes in the CLI (`0` pass / `2` regression / `1` error), SQLite WAL run-to-run diffing, and Slack Block Kit / Discord Embed / generic JSON webhook alerts.

---

## Repository Layout

```text
tagpulse/
├── extension/                    # Chrome Extension Manifest V3 (least-privilege, zero build step)
│   ├── manifest.json             # MV3: webRequest, activeTab, storage, scripting + scoped host_permissions
│   ├── background.js             # Serialized per-tab capture worker (`enqueueTabOp`) + chrome.storage.session
│   ├── popup.html / .css / .js   # Health Score gauge, 5 inspection tabs, PDF report export
│   ├── report.html / .js         # Printable Client PDF Audit Report + JSON export
│   ├── core/parsers.js           # Pure ES module tracking decoders & deterministic Health Score (0-100)
│   ├── core/report.js            # XSS-escaped printable HTML report generator
│   ├── icons/                    # Anti-aliased PNG icons (16, 32, 48, 128 px)
│   └── tests/parsers.test.mjs    # Node.js built-in test runner (`node --test`)
├── monitor-api/                  # Playwright Chromium Auditor CLI + FastAPI Monitoring Server
│   ├── app/cli.py                # One-shot CI/CD CLI (`python -m app.cli <url>`)
│   ├── app/main.py               # REST API (CRUD monitors, instant audit, runs, alerts) + Web Dashboard
│   ├── app/runner.py             # Real headless Chromium Playwright runner + CMP banner click support
│   ├── app/parsers.py            # Python parser engine (exact parity with extension/core/parsers.js)
│   ├── app/assertions.py         # Assertion rules & run-to-run regression diff engine
│   ├── app/alerts.py             # Slack Block Kit, Discord Embed, and generic JSON webhook dispatcher
│   ├── app/schemas.py            # Pydantic v2 URL & SSRF validation
│   ├── app/db.py                 # SQLite WAL persistence (parameterized queries)
│   ├── app/scheduler.py          # Periodic monitor execution loop
│   ├── app/static/               # Self-hosted Web Dashboard UI (`/`)
│   ├── tests/                    # Pytest unit, Playwright E2E, CLI, and real Chromium MV3 extension tests
│   ├── .env.example              # Documented runtime configuration variables
│   ├── Dockerfile                # Production Playwright container (SSRF strict mode enabled by default)
│   └── requirements.txt
├── docs/                         # GitHub Pages site (index, CWS privacy policy, terms, refund, live decoder)
├── scripts/
│   ├── generate-icons.py         # Reproducible Pillow icon generator
│   └── package-extension.mjs     # MV3 manifest red-flag check + deterministic CWS ZIP builder
├── dist/
│   └── tagpulse-auditor-v1.0.0.zip # Prebuilt clean Chrome Web Store package
└── tests/
    └── verify-repo.test.mjs      # Zero-dependency repository governance, docs, hygiene & ZIP tests
```

---

## Quickstart

### 1. Install the Chrome MV3 Extension (`TagPulse Auditor`)

**Option A — Load Unpacked (Local Checkout):**
1. Clone this repository:
   ```bash
   git clone https://github.com/NGrey9/tagpulse.git
   ```
2. Open Chrome or Edge and go to `chrome://extensions/`.
3. Enable **Developer mode**, click **Load unpacked**, and select the `extension/` folder.
4. Visit any storefront or marketing landing page and click the **TagPulse** toolbar icon to inspect GA4, Consent Mode v2 (`gcs`/`gcd`), GTM `dataLayer`, and Meta Pixel, or click **Export Client PDF Audit Report**.

**Option B — Prebuilt Release Package (`v1.0.0`):**
- Download `dist/tagpulse-auditor-v1.0.0.zip` from [GitHub Releases](https://github.com/NGrey9/tagpulse/releases/tag/v1.0.0) (40,752 bytes, 13 production files, zero test files or junk).
- Verify integrity:
  ```text
  SHA-256: 3d545602144ed78387e731ba3348e67cdf64fc89626bc08c3fdede258cc75fbe
  ```
- Rebuild deterministically at any time with:
  ```bash
  node scripts/package-extension.mjs
  ```

### 2. Run Playwright GA4 & EEA Consent Mode v2 Audits (CLI & API)

```bash
cd monitor-api
pip install -r requirements.txt
playwright install chromium
```

**One-Shot CLI Audit (CI/CD Regression Gate):**
```bash
# Verify GA4 page_view + EEA/UK pre-consent -> post-accept Consent Mode v2 transition
python -m app.cli https://storefront.test/ \
  --consent-selector "#accept-cookies" \
  --require-eea-denied \
  --min-score 90 \
  --out ./audit-report.json
```
- Exit `0`: all tracking and Consent Mode v2 assertions passed.
- Exit `2`: one or more assertions failed (fails your CI pipeline on regressions).
- Exit `1`: invalid URL (including SSRF-blocked target) or browser execution error.

**Self-Hosted 24/7 Monitoring API & Web Dashboard:**
```bash
python -m uvicorn app.main:app --host 127.0.0.1 --port 8787
```
- Web Dashboard: `http://127.0.0.1:8787/`
- OpenAPI / Swagger Docs: `http://127.0.0.1:8787/docs`
- Optional periodic scheduler (in a second terminal): `python -m app.scheduler`

**Docker Deployment (Strict Production SSRF Guard Enabled):**
```bash
docker build -t tagpulse-monitor ./monitor-api
docker run -d -p 8787:8787 -v tagpulse_data:/app/data --name tagpulse-monitor tagpulse-monitor
```

---

## Architecture & Security Engineering

```mermaid
flowchart LR
    subgraph Browser["Chrome MV3 Extension (100% Local · Zero PII)"]
        WR["chrome.webRequest\n(Scoped Analytics Hosts)"] --> Q["enqueueTabOp(tabId)\nPer-Tab Async Queue"]
        Q --> SS["chrome.storage.session\n(Ephemeral In-Memory)"]
        AT["activeTab + scripting\n(On Toolbar Click Only)"] --> PJS["extension/core/parsers.js\nGA4 · Consent v2 · GTM · Meta"]
        SS --> PJS
        PJS --> UI["Popup UI & Printable PDF Report\n(XSS-Escaped · script-src 'self')"]
    end

    subgraph Backend["Playwright Monitor CLI & API (Python 3.11+)"]
        IN["CLI / FastAPI Input"] --> SSRF["schemas.py SSRF Guard\n(Blocks Metadata + Prod Private IPs)"]
        SSRF --> PW["Playwright Headless Chromium\n(Network Capture + Optional CMP Click)"]
        PW --> PPY["app/parsers.py\n(Exact JS Parser Parity)"]
        PPY --> AS["assertions.py + Run-to-Run Diff"]
        AS --> DB["SQLite WAL\n(monitors · runs · alert_logs)"]
        AS --> WH["alerts.py\n(Slack · Discord · JSON Webhooks)"]
    end
```

### Race-Condition Guard (`enqueueTabOp`)
Modern storefronts routinely fire GA4 `sendBeacon`, GTM container loads, and Meta Pixel beacons within the same millisecond. In Manifest V3 service workers, concurrent `chrome.storage.session.get` → modify → `set` operations otherwise overwrite each other and silently drop hits. `extension/background.js` serializes every read, append, badge update, and navigation clear per `tabId` through `enqueueTabOp(tabId, fn)` and releases settled tail promises so idle tabs retain zero memory.

### SSRF Defense (`monitor-api/app/schemas.py`)
- **Always blocked (dev & production):** non-HTTP(S) schemes (`javascript:`, `file:`, `ftp:`), cloud instance metadata hosts (`169.254.169.254`, `metadata.google.internal`, `metadata.goog`, `metadata.azure.internal`), unspecified (`0.0.0.0`, `::`), and link-local IP ranges on both target URLs and webhook URLs.
- **Production strict mode (`TAGPULSE_ENV=production` or `TAGPULSE_BLOCK_PRIVATE_URLS=1`, enabled by default in `monitor-api/Dockerfile`):** automatically rejects `localhost`, `*.localhost`, `*.local`, `*.internal`, loopback (`127.0.0.0/8`, `::1`), and RFC1918/RFC4193 private networks.

### Chrome Web Store Least Privilege & Zero PII
- `extension/manifest.json` requests only `webRequest`, `activeTab`, `storage`, and `scripting`, with `host_permissions` narrowly scoped to analytics collector domains (no `<all_urls>`, `cookies`, `history`, or `tabs`).
- Sensitive keys (`email`, `phone`, `password`, `token`, `jwt`, `address`, `first_name`, `last_name`) and email-formatted values are automatically redacted to `[REDACTED]` before rendering UI or PDF reports.
- Full Chrome Web Store privacy disclosures are published at [https://ngrey9.github.io/tagpulse/privacy.html](https://ngrey9.github.io/tagpulse/privacy.html).

---

## Verification & Test Suite

Run all JavaScript, repository governance, CWS packaging, Python unit, Playwright E2E, CLI, and real Chromium MV3 extension tests locally:

```bash
# 1. Chrome Extension parser, Consent Mode v2, PDF XSS & enqueueTabOp concurrency tests
node --test extension/tests/parsers.test.mjs

# 2. Repository governance, GitHub Pages HTML/XSS/link hygiene & ZIP integrity tests
node --test tests/verify-repo.test.mjs

# 3. Validate manifest.json and deterministically package Chrome Web Store ZIP
node scripts/package-extension.mjs

# 4. Python unit tests, Playwright E2E fixture server + webhook sink + CLI + real Chromium MV3 test
cd monitor-api
pytest -v
```

---

## AI-Assisted Development Transparency

TagPulse was engineered by **Nguyen Thanh Nhan (VeriStack Studio / NGrey9)** using human-directed, AI-assisted software development workflows. Every parser rule, security boundary (`enqueueTabOp`, SSRF validator, PII redaction, MV3 least-privilege manifest), and legal/privacy disclosure was reviewed, verified against automated Node.js and real Chromium Playwright test suites, and inspected prior to release. See [CONTRIBUTING.md](./CONTRIBUTING.md) and [SECURITY.md](./SECURITY.md) for contribution and disclosure standards.

---

## TagPulse Pro (`v1.2.0` — Live Polar.sh USD Checkouts) & B2B Analytics QA Services

TagPulse Core (`extension/`, `monitor-api/`, `docs/`) is free and open-source forever (`$0`) under the [MIT License](./LICENSE).

For analytics engineers, DTC merchants, and multi-client performance agencies, **TagPulse Pro** is available via **Polar.sh (Merchant of Record)** with instant License Key delivery plus private digital delivery of `tagpulse-pro-v1.0.0.zip` (**94,648 bytes**, SHA-256 `72f20d65c34f1f5b6475893510ef3df58a4751819e720d6360880f6a6b5ea5ab`) & `.sha256` checksum — kept 100% separate from this public MIT repository (`0` `pro-pack/` directories, `0` commercial Pro `.zip` archives in public Git):

| Tier | Price (USD) | License Key & Activations | Polar.sh Live Checkout |
| :--- | :---: | :--- | :--- |
| **TagPulse Pro — Indie** | **`$49` One-Time** | `TAGPULSE-...` (`3` activations) + `tagpulse-pro-v1.0.0.zip` (`94,648 B`) & `.sha256` | [Buy Indie Pro ($49)](https://buy.polar.sh/polar_cl_yLtimau3JayAkoPGq2BPqwxjpGMI7pCitlBWC2eZezF) |
| **TagPulse Pro — Agency** | **`$149` One-Time** | `TAGPULSE-AGENCY-...` (`15` activations) + `tagpulse-pro-v1.0.0.zip` (`94,648 B`) & `.sha256` | [Buy Agency Pro ($149)](https://buy.polar.sh/polar_cl_PBHQyF7ZSez45sKAUj06dDtk0m89eWWzRX3ok1ukK6J) |

- **Commercial Pro Bundle Verification (`tagpulse-pro-v1.0.0.zip`, `94,648 B`):**
  ```text
  72f20d65c34f1f5b6475893510ef3df58a4751819e720d6360880f6a6b5ea5ab  tagpulse-pro-v1.0.0.zip
  ```
- **Merchant of Record & Guarantee:** Checkout, global VAT/GST/Sales Tax compliance, and receipts are processed by **Polar.sh**, covered by our [14-Day Refund Policy](https://ngrey9.github.io/tagpulse/refund.html).
- **Custom B2B Analytics QA & Consent Regression Wedge (`$600–$1,200` fixed-scope milestone):** turnkey Playwright checkout funnel assertions, EEA/UK CMP banner transition tests, GitHub Actions CI gating, and Slack/Discord alerts with 100% client IP ownership.

Contact **VeriStack Studio** directly at [https://ngrey9.github.io/veristack-studio/#contact](https://ngrey9.github.io/veristack-studio/#contact) or email `nguyennhanqng123@gmail.com`.
