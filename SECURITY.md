# Security Policy

## Supported Versions

Security fixes are actively maintained for the latest `1.x` release line:

| Version | Supported |
| :--- | :---: |
| `1.0.x` | Yes |
| `< 1.0.0` | No |

## Reporting a Vulnerability

Please **do not** disclose security vulnerabilities publicly in GitHub Issues, Discussions, or Pull Requests before coordinated triage is complete.

Report vulnerabilities privately through either channel:

1. **GitHub Private Vulnerability Reporting (Preferred):**
   [https://github.com/NGrey9/tagpulse/security/advisories/new](https://github.com/NGrey9/tagpulse/security/advisories/new)
2. **Direct Maintainer Security Email:**
   `nguyennhanqng123@gmail.com` (subject prefix: `[TagPulse Security]`)

Please include:
- Affected component (`extension/`, `monitor-api/`, `scripts/`, or `docs/`) and commit SHA or release tag.
- Concrete reproduction steps, minimal proof-of-concept URL/payload, and observed vs. expected behavior.
- Potential security impact (e.g., SSRF bypass, XSS/CSP escape in PDF reports or popup UI, PII redaction bypass, MV3 permission escalation, or webhook abuse).

## Response & Remediation SLA

- **Initial Acknowledgement:** Within **48 hours** of report receipt.
- **Triage & Severity Classification:** Within **5 business days**, confirming reproducibility and remediation target.
- **Critical / Actively Exploited Issues:** Emergency advisory and patch prioritized within **24–72 hours**.
- **Coordinated Disclosure Window:** **90 calendar days** from initial report, or earlier upon mutual agreement once a verified patch and regression test ship.

## Tested Security Invariants

TagPulse enforces and regression-tests the following security controls:

- **Chrome MV3 Least Privilege (`extension/manifest.json`):** No `<all_urls>`, `cookies`, `history`, `tabs`, or `debugger` permissions; strict `script-src 'self'; object-src 'self'` CSP; ephemeral `chrome.storage.session` only; zero remote code execution or external telemetry.
- **Concurrency Safety (`extension/background.js`):** Per-tab `enqueueTabOp(tabId, fn)` serializes `chrome.storage.session` operations so concurrent `sendBeacon` hits cannot corrupt or drop state.
- **Automatic PII Redaction (`extension/core/parsers.js` & `monitor-api/app/parsers.py`):** Redacts sensitive keys (`email`, `phone`, `password`, `token`, `jwt`, `auth`, `address`, `first_name`, `last_name`) and email-formatted values to `[REDACTED]` before UI rendering or PDF/JSON export.
- **XSS Escaping (`extension/core/report.js`, `extension/popup.js`, `docs/app.js`):** All untrusted page titles, URLs, and beacon parameters are HTML-escaped; the GitHub Pages site (`docs/`) enforces zero `innerHTML`, zero inline `on*` handlers, and zero external CDN scripts.
- **SSRF Defense (`monitor-api/app/schemas.py`):** Always blocks non-HTTP(S) schemes, cloud metadata hosts (`169.254.169.254`, `metadata.google.internal`, `metadata.goog`, `metadata.azure.internal`), `0.0.0.0`, `::`, and link-local IP ranges. Setting `TAGPULSE_ENV=production` or `TAGPULSE_BLOCK_PRIVATE_URLS=1` (default in `monitor-api/Dockerfile`) blocks loopback and private RFC1918/RFC4193 addresses across both audit targets and webhook URLs. Operators running public multi-tenant deployments should additionally apply egress firewall policies and authentication in front of the FastAPI server to mitigate DNS rebinding and unauthorized API access.
