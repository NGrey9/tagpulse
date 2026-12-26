# Contributing to TagPulse

Thank you for helping improve open-source GA4, Google Consent Mode v2, GTM, and Meta Pixel auditing and regression testing.

## Prerequisites

- **Node.js `>= 20`** (tested on Node.js 24 LTS with built-in `node --test`)
- **Python `>= 3.11`** (tested on Python 3.13) with **Playwright Chromium**
- **Git**

## Engineering Principles

1. **Strict JS / Python Parser Parity:** Any scoring rule, `gcs`/`gcd` decoding change, or PII redaction pattern updated in `extension/core/parsers.js` must be mirrored identically in `monitor-api/app/parsers.py` with matching unit tests in both suites.
2. **Chrome Web Store Zero-Red-Flag Policy:** Never add broad permissions (`<all_urls>`, `tabs`, `cookies`, `history`, `debugger`), remote scripts, or outbound telemetry to `extension/`.
3. **Zero PII & Security Regressions:** Changes touching URL validation/SSRF (`monitor-api/app/schemas.py`), per-tab concurrency (`extension/background.js`), HTML escaping (`extension/core/report.js`), or `docs/` must include automated regression tests.
4. **Clean Public Repository Hygiene:** Never commit secrets, `.env` files, SQLite databases (`*.db*`), `__pycache__/`, `.pytest_cache/`, hardcoded local machine paths, or fabricated checkout links.
5. **AI-Assisted Contributions:** AI-assisted contributions are welcome provided the contributor has personally reviewed every changed line, verified all tests locally, and disclosed material AI assistance in the pull request description.

## Local Verification Workflow

Before opening a pull request, run the complete verification suite:

```bash
# 1. Chrome Extension JS unit, PDF XSS & enqueueTabOp concurrency tests
node --test extension/tests/parsers.test.mjs

# 2. Repository governance, docs HTML/XSS/link hygiene & ZIP integrity tests
node --test tests/verify-repo.test.mjs

# 3. Validate manifest.json & deterministically rebuild Chrome Web Store ZIP
node scripts/package-extension.mjs

# 4. Python unit, Playwright E2E, CLI & real Chromium MV3 extension tests
cd monitor-api
pip install -r requirements.txt
playwright install chromium
pytest -v
```

## Pull Request Process

1. Fork [https://github.com/NGrey9/tagpulse](https://github.com/NGrey9/tagpulse) and branch from `main`.
2. Keep pull requests focused with descriptive commit messages.
3. Confirm CI passes across both `ubuntu-latest` and `windows-latest`.
4. Update `README.md`, `docs/`, or `CHANGELOG.md` for any user-visible changes.

## Licensing

By contributing to TagPulse, you agree that your contributions will be licensed under the [MIT License](./LICENSE).

## Security Issues

If you find a security issue, please follow [SECURITY.md](./SECURITY.md) instead of opening a public GitHub Issue.
