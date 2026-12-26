(function () {
  "use strict";

  const CONSENT_SIGNALS = [
    "ad_storage",
    "analytics_storage",
    "ad_user_data",
    "ad_personalization",
  ];

  const GCD_CODE_MAP = Object.freeze({
    l: { defaultState: "not_set", updateState: "not_set", effective: "not_set", label: "Not Set (Unconfigured)" },
    m: { defaultState: "not_set", updateState: "denied", effective: "denied", label: "Denied (Missing Default)" },
    n: { defaultState: "not_set", updateState: "granted", effective: "granted", label: "Granted (Missing Default)" },
    p: { defaultState: "denied", updateState: "not_set", effective: "denied", label: "Denied by Default" },
    q: { defaultState: "denied", updateState: "denied", effective: "denied", label: "Denied (Default + Update)" },
    r: { defaultState: "denied", updateState: "granted", effective: "granted", label: "Denied Default -> Granted" },
    t: { defaultState: "granted", updateState: "not_set", effective: "granted", label: "Granted by Default" },
    u: { defaultState: "granted", updateState: "denied", effective: "denied", label: "Granted Default -> Denied" },
    v: { defaultState: "granted", updateState: "granted", effective: "granted", label: "Granted (Default + Update)" },
    e: { defaultState: "unknown", updateState: "unknown", effective: "unknown", label: "Unknown / Error" },
  });

  const GA4_ECOMMERCE_REVENUE_EVENTS = new Set(["purchase", "add_to_cart", "begin_checkout"]);
  const PII_KEY_PATTERN = /(email|e-mail|phone|tel|mobile|password|passwd|pwd|secret|token|jwt|auth|ssn|credit|card|cvv|address|street|first_?name|last_?name|full_?name|user_?name|dob|birth)/i;
  const EMAIL_VALUE_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  const CONSENT_DEFAULT_PATCH = [
    "<!-- Place BEFORE gtm.js / gtag.js loads -->",
    "<script>",
    "  window.dataLayer = window.dataLayer || [];",
    "  function gtag(){ dataLayer.push(arguments); }",
    "  gtag('consent', 'default', {",
    "    ad_storage: 'denied',",
    "    analytics_storage: 'denied',",
    "    ad_user_data: 'denied',",
    "    ad_personalization: 'denied',",
    "    wait_for_update: 500",
    "  });",
    "</script>",
  ].join("\n");

  const GTM_PURCHASE_DEDUP_PATCH = [
    "// 1. GTM Tag -> Advanced Settings -> Tag firing options: 'Once per event'",
    "// 2. Remove duplicate hardcoded gtag('event', 'purchase', ...) if GTM fires purchase",
    "// 3. Deduplicate thank-you page reloads by transaction_id before dataLayer.push:",
    "function pushUniquePurchase(order) {",
    "  const key = 'tp_sent_txn_' + order.transaction_id;",
    "  if (window.sessionStorage.getItem(key)) return;",
    "  window.sessionStorage.setItem(key, '1');",
    "  window.dataLayer = window.dataLayer || [];",
    "  window.dataLayer.push({ ecommerce: null });",
    "  window.dataLayer.push({",
    "    event: 'purchase',",
    "    ecommerce: {",
    "      transaction_id: order.transaction_id,",
    "      value: order.value,",
    "      currency: order.currency",
    "    }",
    "  });",
    "}",
  ].join("\n");

  const WORKBENCH_PRESETS = Object.freeze({
    "eea-compliant": {
      label: "EEA Compliant Consent Mode v2",
      payload: [
        "https://region1.google-analytics.com/g/collect?v=2&tid=G-EEA842109&en=page_view&gcs=G100&gcd=13p3p3p3p5&dl=https%3A%2F%2Fstorefront.test%2Fcheckout",
        "https://region1.google-analytics.com/g/collect?v=2&tid=G-EEA842109&en=purchase&gcs=G111&gcd=13r3r3r3r5&ep.transaction_id=ORD-2026-8841&epn.value=189.00&cu=EUR&dl=https%3A%2F%2Fstorefront.test%2Fthank-you",
      ].join("\n"),
    },
    "gdpr-violation": {
      label: "GDPR Pre-Consent Violation",
      payload: [
        "https://region1.google-analytics.com/g/collect?v=2&tid=G-EUWARN404&en=page_view&gcs=G100&gcd=13p3p3t3t5&dl=https%3A%2F%2Fstorefront.test%2F",
        "https://region1.google-analytics.com/g/collect?v=2&tid=G-EUWARN404&en=view_item&gcs=G100&gcd=13p3p3t3t5&cu=EUR&epn.value=129.00&dl=https%3A%2F%2Fstorefront.test%2Fproduct%2Fpro-kit",
      ].join("\n"),
    },
    "double-fire-purchase": {
      label: "Double-Fire Purchase Inflation",
      payload: [
        "https://region1.google-analytics.com/g/collect?v=2&tid=G-ECOM90210&en=page_view&gcs=G111&gcd=13r3r3r3r5&dl=https%3A%2F%2Fstorefront.test%2Forder-confirmed",
        "https://region1.google-analytics.com/g/collect?v=2&tid=G-ECOM90210&en=purchase&gcs=G111&gcd=13r3r3r3r5&ep.transaction_id=ORD-2026-99421&epn.value=249.50&cu=USD&dl=https%3A%2F%2Fstorefront.test%2Forder-confirmed",
        "https://region1.google-analytics.com/g/collect?v=2&tid=G-ECOM90210&en=purchase&gcs=G111&gcd=13r3r3r3r5&ep.transaction_id=ORD-2026-99421&epn.value=249.50&cu=USD&dl=https%3A%2F%2Fstorefront.test%2Forder-confirmed",
      ].join("\n"),
    },
  });

  function setupMobileNav() {
    const toggle = document.getElementById("nav-toggle");
    const nav = document.getElementById("primary-nav");
    if (!toggle || !nav) return;

    toggle.addEventListener("click", function () {
      const open = nav.classList.toggle("is-open");
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    });

    nav.querySelectorAll("a").forEach(function (link) {
      link.addEventListener("click", function () {
        nav.classList.remove("is-open");
        toggle.setAttribute("aria-expanded", "false");
      });
    });
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function decodeGcs(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) {
      return {
        raw: null,
        valid: false,
        ad_storage: "not_set",
        analytics_storage: "not_set",
        summary: "gcs not provided",
      };
    }
    const m = /^G1([01-])([01-])$/.exec(trimmed);
    if (!m) {
      return {
        raw: trimmed,
        valid: false,
        ad_storage: "unknown",
        analytics_storage: "unknown",
        summary: "Invalid gcs format (" + trimmed + ")",
      };
    }
    const mapDigit = function (d) {
      return d === "1" ? "granted" : d === "0" ? "denied" : "not_set";
    };
    const adStorage = mapDigit(m[1]);
    const analyticsStorage = mapDigit(m[2]);
    return {
      raw: trimmed,
      valid: true,
      ad_storage: adStorage,
      analytics_storage: analyticsStorage,
      summary: "ad_storage=" + adStorage + ", analytics_storage=" + analyticsStorage,
    };
  }

  function decodeGcd(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return null;
    const m = /^1([0-9])([a-z])[0-9]([a-z])[0-9]([a-z])[0-9]([a-z])[0-9].*$/i.exec(trimmed);
    if (!m) return null;

    const codes = [m[2], m[3], m[4], m[5]].map(function (c) {
      return c.toLowerCase();
    });

    const signals = {};
    const rows = CONSENT_SIGNALS.map(function (signal, idx) {
      const code = codes[idx];
      const info = GCD_CODE_MAP[code] || {
        defaultState: "unknown",
        updateState: "unknown",
        effective: "unknown",
        label: "Unknown (" + code + ")",
      };
      const row = {
        signal: signal,
        code: code,
        defaultState: info.defaultState,
        updateState: info.updateState,
        effective: info.effective,
        label: info.label,
      };
      signals[signal] = row;
      return row;
    });

    const allNotSet = rows.every(function (r) {
      return r.effective === "not_set";
    });
    const v2Configured = rows.every(function (r) {
      return r.effective !== "not_set" && r.effective !== "unknown";
    });
    const defaultGrantedAdSignals = rows
      .filter(function (r) {
        return (
          (r.signal === "ad_storage" ||
            r.signal === "ad_user_data" ||
            r.signal === "ad_personalization") &&
          r.defaultState === "granted"
        );
      })
      .map(function (r) {
        return r.signal;
      });
    const anyDefaultGranted = defaultGrantedAdSignals.length > 0;
    const anyMissingDefault = rows.some(function (r) {
      return r.defaultState === "not_set" && r.updateState !== "not_set";
    });
    const allDefaultDenied = rows.every(function (r) {
      return r.defaultState === "denied";
    });

    return {
      raw: trimmed,
      valid: true,
      rows: rows,
      signals: signals,
      allNotSet: allNotSet,
      v2Configured: v2Configured,
      anyDefaultGranted: anyDefaultGranted,
      defaultGrantedAdSignals: defaultGrantedAdSignals,
      anyMissingDefault: anyMissingDefault,
      allDefaultDenied: allDefaultDenied,
    };
  }

  function parseQueryPairs(rawQuery) {
    const out = {};
    const sp = new URLSearchParams(rawQuery);
    sp.forEach(function (val, key) {
      out[key] = val;
    });
    return out;
  }

  function extractParamsFromLine(rawLine) {
    const trimmed = rawLine.trim();
    if (!trimmed) return null;

    // Bare gcd string support (e.g. "13r3r3r3r5")
    if (/^1[0-9][a-z][0-9][a-z][0-9][a-z][0-9][a-z][0-9].*$/i.test(trimmed) && !trimmed.includes("=") && !trimmed.includes(" ")) {
      return { kind: "hit", params: { v: "2", gcd: trimmed, en: "(gcd_probe)" }, source: trimmed };
    }

    // Bare gcs string support (e.g. "G111")
    if (/^G1[01-][01-]$/.test(trimmed)) {
      return { kind: "hit", params: { v: "2", gcs: trimmed, en: "(gcs_probe)" }, source: trimmed };
    }

    // Full HTTP(S) URL
    if (/^https?:\/\//i.test(trimmed)) {
      try {
        const u = new URL(trimmed);
        const params = parseQueryPairs(u.search);
        if (Object.keys(params).length === 0) {
          return { kind: "invalid", raw: trimmed };
        }
        const isBaseOnly = !params.en && (params.v === "2" || Boolean(params.tid) || Boolean(params.gcd) || Boolean(params.gcs));
        return { kind: isBaseOnly ? "base_or_hit" : "hit", params: params, source: trimmed };
      } catch (_err) {
        return { kind: "invalid", raw: trimmed };
      }
    }

    // Relative collect URL such as "collect?v=2&gcs=G111&gcd=13r3r3r3r5" or "/g/collect?..."
    if (/^\/?(?:[a-z]\/)?collect\?/i.test(trimmed)) {
      const qIndex = trimmed.indexOf("?");
      const params = parseQueryPairs(trimmed.slice(qIndex + 1));
      if (Object.keys(params).length === 0) {
        return { kind: "invalid", raw: trimmed };
      }
      const isBaseOnly = !params.en && (params.v === "2" || Boolean(params.tid) || Boolean(params.gcd) || Boolean(params.gcs));
      return { kind: isBaseOnly ? "base_or_hit" : "hit", params: params, source: trimmed };
    }

    // Raw query string or GA4 POST batch line (must contain recognized GA4 parameter keys)
    const stripped = trimmed.startsWith("?") ? trimmed.slice(1) : trimmed;
    if (stripped.includes("=")) {
      const params = parseQueryPairs(stripped);
      const recognized = Boolean(
        params.en ||
          params.tid ||
          params.gcd ||
          params.gcs ||
          params.v === "2" ||
          Object.keys(params).some(function (k) {
            return k.startsWith("ep.") || k.startsWith("epn.");
          })
      );
      if (recognized) {
        const isBatchLine = Boolean(params.en) && !params.tid && !params.v && !params.gcd && !params.gcs;
        return { kind: isBatchLine ? "batch_line" : "hit", params: params, source: trimmed };
      }
    }

    return { kind: "invalid", raw: trimmed };
  }

  function buildHitRecord(params, index) {
    const eventParams = {};
    const piiRedactedKeys = [];

    Object.keys(params).forEach(function (k) {
      const rawVal = params[k];
      if (k.startsWith("ep.")) {
        const cleanKey = k.slice(3);
        if (PII_KEY_PATTERN.test(cleanKey) || EMAIL_VALUE_PATTERN.test(String(rawVal || "").trim())) {
          eventParams[cleanKey] = "[REDACTED]";
          piiRedactedKeys.push(cleanKey);
        } else {
          eventParams[cleanKey] = rawVal;
        }
      } else if (k.startsWith("epn.")) {
        const cleanKey = k.slice(4);
        const num = Number(rawVal);
        eventParams[cleanKey] = Number.isFinite(num) ? num : rawVal;
      } else if (PII_KEY_PATTERN.test(k) || EMAIL_VALUE_PATTERN.test(String(rawVal || "").trim())) {
        piiRedactedKeys.push(k);
      }
    });

    const tid = params.tid || "(unspecified)";
    const eventName = params.en || "(unspecified)";
    const gcsRaw = params.gcs || null;
    const gcdRaw = params.gcd || null;
    const gcsDecoded = gcsRaw ? decodeGcs(gcsRaw) : null;
    const gcdDecoded = gcdRaw ? decodeGcd(gcdRaw) : null;
    const currency = (params.cu || eventParams.currency || "").trim().toUpperCase() || null;
    const rawValue = eventParams.value !== undefined ? eventParams.value : params.value;
    const numericValue =
      rawValue !== undefined && rawValue !== null && String(rawValue).trim() !== "" && Number.isFinite(Number(rawValue))
        ? Number(rawValue)
        : null;
    const transactionId =
      eventParams.transaction_id ||
      params.ti ||
      (params["ep.transaction_id"] && !PII_KEY_PATTERN.test("transaction_id") ? params["ep.transaction_id"] : null) ||
      null;

    return {
      index: index,
      measurementId: tid,
      eventName: eventName,
      gcs: gcsRaw,
      gcd: gcdRaw,
      gcsDecoded: gcsDecoded,
      gcdDecoded: gcdDecoded,
      transactionId: transactionId,
      value: numericValue,
      currency: currency,
      pageLocation: params.dl || null,
      piiRedactedKeys: piiRedactedKeys,
      flags: [],
    };
  }

  function parseWorkbenchInput(rawText) {
    const lines = String(rawText || "")
      .split(/\r?\n/)
      .map(function (l) {
        return l.trim();
      })
      .filter(Boolean);

    const hits = [];
    const invalidLines = [];
    let pendingBase = null;

    lines.forEach(function (line) {
      const parsed = extractParamsFromLine(line);
      if (!parsed) return;
      if (parsed.kind === "invalid") {
        invalidLines.push(parsed.raw);
        return;
      }
      if (parsed.kind === "base_or_hit") {
        if (pendingBase && !pendingBase.consumed) {
          hits.push(buildHitRecord(pendingBase.params, hits.length + 1));
        }
        pendingBase = { params: parsed.params, consumed: false };
        return;
      }
      if (parsed.kind === "batch_line" && pendingBase) {
        const merged = Object.assign({}, pendingBase.params, parsed.params);
        pendingBase.consumed = true;
        hits.push(buildHitRecord(merged, hits.length + 1));
        return;
      }
      if (pendingBase && !pendingBase.consumed) {
        hits.push(buildHitRecord(pendingBase.params, hits.length + 1));
        pendingBase = null;
      }
      hits.push(buildHitRecord(parsed.params, hits.length + 1));
    });

    if (pendingBase && !pendingBase.consumed) {
      hits.push(buildHitRecord(pendingBase.params, hits.length + 1));
    }

    return { hits: hits, invalidLines: invalidLines };
  }

  function formatMoney(amount, currency) {
    const fixed = Number(amount || 0).toFixed(2);
    if (currency === "USD") return "$" + fixed + " USD";
    if (currency === "EUR") return "€" + fixed + " EUR";
    if (currency === "GBP") return "£" + fixed + " GBP";
    return currency ? fixed + " " + currency : fixed;
  }

  function runAudit(rawText) {
    const parsed = parseWorkbenchInput(rawText);
    const hits = parsed.hits;
    const invalidLines = parsed.invalidLines;
    const auditedAt = new Date().toISOString();

    if (hits.length === 0) {
      return {
        auditedAt: auditedAt,
        validInput: false,
        hits: [],
        invalidLines: invalidLines,
        measurementIds: [],
        healthScore: 0,
        grade: "F",
        tone: "fail",
        verdict:
          invalidLines.length > 0
            ? "No valid GA4 /g/collect beacons parsed (" + invalidLines.length + " unrecognized line(s)). Paste a collect?v=2 URL or select one of the 3 presets above."
            : "Paste a GA4 /g/collect?v=2&gcs=...&gcd=... URL or choose a preset above to run an instant audit.",
        consent: {
          status: "missing",
          label: "NO BEACONS",
          eeaCompliant: false,
          gcs: null,
          gcd: null,
          transitionNote: null,
        },
        revenue: {
          hasPurchases: false,
          purchaseCount: 0,
          uniqueTxnCount: 0,
          duplicateTransactions: [],
          trueRevenue: 0,
          reportedRevenue: 0,
          overcountRevenue: 0,
          inflationMultiplier: 1,
          inflationPct: 0,
          currency: "USD",
        },
        issues: [],
      };
    }

    let score = 100;
    const issues = [];
    const addIssue = function (issue) {
      score -= issue.points;
      issues.push(issue);
    };

    const measurementIds = [];
    hits.forEach(function (h) {
      if (h.measurementId && h.measurementId !== "(unspecified)" && measurementIds.indexOf(h.measurementId) === -1) {
        measurementIds.push(h.measurementId);
      }
    });

    // 1. Consent Mode v2 analysis across all hits
    const hitsWithGcd = hits.filter(function (h) {
      return h.gcdDecoded && h.gcdDecoded.valid;
    });
    const hitsWithGcs = hits.filter(function (h) {
      return h.gcsDecoded && h.gcsDecoded.valid;
    });
    const firstGcdHit = hitsWithGcd.length > 0 ? hitsWithGcd[0] : null;
    const latestGcdHit = hitsWithGcd.length > 0 ? hitsWithGcd[hitsWithGcd.length - 1] : null;
    const latestGcsHit = hitsWithGcs.length > 0 ? hitsWithGcs[hitsWithGcs.length - 1] : null;

    const violatingHits = hitsWithGcd.filter(function (h) {
      return h.gcdDecoded.anyDefaultGranted;
    });
    const unconfiguredHits = hitsWithGcd.filter(function (h) {
      return h.gcdDecoded.allNotSet || !h.gcdDecoded.v2Configured;
    });
    const missingDefaultHits = hitsWithGcd.filter(function (h) {
      return h.gcdDecoded.anyMissingDefault;
    });

    let consentStatus = "missing";
    let consentLabel = "MISSING v2";
    let eeaCompliant = false;
    let transitionNote = null;

    if (
      firstGcdHit &&
      latestGcdHit &&
      firstGcdHit.gcd !== latestGcdHit.gcd &&
      firstGcdHit.gcdDecoded.allDefaultDenied &&
      latestGcdHit.gcdDecoded.allDefaultDenied &&
      !violatingHits.length
    ) {
      transitionNote =
        "Verified compliant EEA consent transition across captured hits: " +
        firstGcdHit.gcd +
        " (pre-consent default denied) -> " +
        latestGcdHit.gcd +
        " (post-consent update granted).";
    }

    if (hitsWithGcd.length === 0) {
      consentStatus = latestGcsHit ? "v1_only" : "missing";
      consentLabel = latestGcsHit ? "LEGACY v1 ONLY" : "MISSING v2";
      eeaCompliant = false;
      hits.forEach(function (h) {
        h.flags.push("NO_GCD");
      });
      addIssue({
        code: "CONSENT_MODE_V2_MISSING",
        severity: "critical",
        points: 30,
        title: "Google Consent Mode v2 (gcd) parameter is missing",
        detail: latestGcsHit
          ? "Only legacy v1 gcs=" + latestGcsHit.gcs + " was observed; mandatory v2 gcd (ad_user_data, ad_personalization) is absent."
          : "None of the pasted GA4 beacons include a valid gcd Consent Mode v2 parameter.",
        impact:
          "Google Ads DMA enforcement disables EEA/UK remarketing audiences, Customer Match, and conversion modeling when Consent Mode v2 signals are missing.",
        remediation:
          "Initialize gtag('consent', 'default', ...) with all 4 signals denied before loading GTM or gtag.js, and wire your CMP to fire gtag('consent', 'update', ...) after opt-in.",
        patchCode: CONSENT_DEFAULT_PATCH,
      });
    } else if (violatingHits.length > 0) {
      consentStatus = "gdpr_pre_consent_violation";
      consentLabel = "GDPR VIOLATION";
      eeaCompliant = false;

      const violatedSignalsSet = new Set();
      violatingHits.forEach(function (h) {
        h.flags.push("PRE_CONSENT_VIOLATION");
        h.gcdDecoded.defaultGrantedAdSignals.forEach(function (sig) {
          violatedSignalsSet.add(sig);
        });
      });
      const violatedSignals = Array.from(violatedSignalsSet);
      const sampleHit = violatingHits[0];
      const maskedByV1 =
        sampleHit.gcsDecoded &&
        sampleHit.gcsDecoded.valid &&
        sampleHit.gcsDecoded.ad_storage === "denied" &&
        (violatedSignalsSet.has("ad_user_data") || violatedSignalsSet.has("ad_personalization"));

      addIssue({
        code: "GDPR_PRE_CONSENT_VIOLATION",
        severity: "critical",
        points: 35,
        title:
          "GDPR Pre-Consent Violation: " +
          violatedSignals.join(" & ") +
          " active before user consent",
        detail:
          "Detected gcd=" +
          sampleHit.gcd +
          " (" +
          violatingHits.length +
          " hit(s)) where " +
          violatedSignals.join(", ") +
          " default to 'granted' (code t/u/v) prior to explicit banner opt-in." +
          (maskedByV1
            ? " Note: legacy gcs=" + sampleHit.gcs + " masks this leak because gcs does not carry v2 ad_user_data/ad_personalization flags."
            : ""),
        impact:
          "EEA Regulatory & Ad Spend Risk: Firing ad_user_data / ad_personalization before consent violates GDPR Art. 6(1)(a) & ePrivacy Directive (supervisory fine exposure up to €20M / 4% global turnover under Art. 83(5)) and triggers Google Ads EEA remarketing audience & Smart Bidding loss.",
        remediation:
          "Set all 4 Consent Mode v2 signals to 'denied' by default BEFORE GTM/gtag.js executes, and only grant ad_user_data and ad_personalization after explicit CMP consent.",
        patchCode: CONSENT_DEFAULT_PATCH,
      });
    } else if (unconfiguredHits.length > 0) {
      consentStatus = "incomplete_v2";
      consentLabel = "INCOMPLETE v2";
      eeaCompliant = false;
      unconfiguredHits.forEach(function (h) {
        h.flags.push("INCOMPLETE_V2");
      });
      addIssue({
        code: "CONSENT_MODE_V2_INCOMPLETE",
        severity: "critical",
        points: 25,
        title: "Consent Mode v2 signals are unconfigured (not_set / l)",
        detail:
          "Detected gcd=" +
          unconfiguredHits[0].gcd +
          " with one or more signals left 'not_set'. All 4 signals (ad_storage, analytics_storage, ad_user_data, ad_personalization) must be configured.",
        impact:
          "Unconfigured v2 signals break EEA remarketing audiences and degrade Google Ads conversion modeling accuracy.",
        remediation:
          "Configure your CMP template or default consent snippet to declare explicit default states for all 4 Consent Mode v2 signals.",
        patchCode: CONSENT_DEFAULT_PATCH,
      });
    } else if (missingDefaultHits.length > 0) {
      consentStatus = "missing_default";
      consentLabel = "MISSING DEFAULT";
      eeaCompliant = false;
      missingDefaultHits.forEach(function (h) {
        h.flags.push("MISSING_DEFAULT");
      });
      addIssue({
        code: "CONSENT_MISSING_DEFAULT",
        severity: "warning",
        points: 15,
        title: "Consent update fired without initial default state (race condition)",
        detail:
          "Detected gcd=" +
          missingDefaultHits[0].gcd +
          " using code m/n (update without default). Tags can fire prior to CMP load.",
        impact:
          "Asynchronous CMP race conditions allow tracking hits to escape before user preferences are evaluated.",
        remediation:
          "Add an inline gtag('consent', 'default', ...) command with wait_for_update: 500 above your GTM container script.",
        patchCode: CONSENT_DEFAULT_PATCH,
      });
    } else {
      consentStatus = "compliant";
      consentLabel = "EEA PASS (4/4)";
      eeaCompliant = true;
    }

    // 2. Ecommerce Purchase Double-Fire & ROAS Inflation analysis
    const purchaseHits = hits.filter(function (h) {
      return h.eventName === "purchase";
    });
    const txnGroups = new Map();
    purchaseHits.forEach(function (h) {
      if (h.transactionId) {
        const key = h.measurementId + "::" + h.transactionId;
        if (!txnGroups.has(key)) txnGroups.set(key, []);
        txnGroups.get(key).push(h);
      }
    });

    const duplicateTransactions = [];
    let trueRevenue = 0;
    let reportedRevenue = 0;
    let primaryCurrency = null;

    purchaseHits.forEach(function (h) {
      if (!primaryCurrency && h.currency) primaryCurrency = h.currency;
      if (h.value !== null) reportedRevenue += h.value;
    });

    txnGroups.forEach(function (group) {
      const firstVal = group[0].value !== null ? group[0].value : 0;
      trueRevenue += firstVal;
      if (group.length > 1) {
        group.forEach(function (h) {
          h.flags.push("DUPLICATE_TXN");
        });
        const groupReported = group.reduce(function (acc, item) {
          return acc + (item.value !== null ? item.value : 0);
        }, 0);
        duplicateTransactions.push({
          measurementId: group[0].measurementId,
          transactionId: group[0].transactionId,
          count: group.length,
          unitValue: firstVal,
          reportedValue: groupReported,
          overcount: Math.max(0, groupReported - firstVal),
          currency: group[0].currency || primaryCurrency || "USD",
        });
      }
    });

    // Include purchases without transaction_id in trueRevenue baseline so math never underflows
    purchaseHits
      .filter(function (h) {
        return !h.transactionId;
      })
      .forEach(function (h) {
        if (h.value !== null) trueRevenue += h.value;
      });

    const overcountRevenue = Math.max(0, reportedRevenue - trueRevenue);
    const inflationMultiplier = trueRevenue > 0 ? reportedRevenue / trueRevenue : purchaseHits.length > 1 ? purchaseHits.length : 1;
    const inflationPct = trueRevenue > 0 ? ((reportedRevenue - trueRevenue) / trueRevenue) * 100 : 0;
    const revenueCurrency = primaryCurrency || "USD";

    if (duplicateTransactions.length > 0) {
      const summaryParts = duplicateTransactions.map(function (d) {
        return (
          "transaction_id=" +
          d.transactionId +
          " fired " +
          d.count +
          "x (" +
          formatMoney(d.unitValue, d.currency) +
          " true -> " +
          formatMoney(d.reportedValue, d.currency) +
          " reported)"
        );
      });
      addIssue({
        code: "GA4_DUPLICATE_PURCHASE_TRANSACTION",
        severity: "critical",
        points: 30,
        title:
          "Double-Fire Purchase Inflation: " +
          inflationMultiplier.toFixed(2) +
          "× ROAS distortion detected",
        detail:
          summaryParts.join("; ") +
          ". Total revenue inflated by +" +
          formatMoney(overcountRevenue, revenueCurrency) +
          " (+" +
          inflationPct.toFixed(1) +
          "%).",
        impact:
          "Google Ads tROAS / Performance Max Smart Bidding ingests 2× inflated conversion values, aggressively over-bidding CPCs and distorting finance attribution reports.",
        remediation:
          "Set the GA4 Purchase tag firing option to 'Once per event' in GTM, remove any duplicate hardcoded gtag('event', 'purchase') snippet, and guard thank-you page reloads with transaction_id deduplication.",
        patchCode: GTM_PURCHASE_DEDUP_PATCH,
      });
    }

    // 3. Duplicate page_view check (only when same tid + same gcd fires >1x)
    const pvMap = new Map();
    hits
      .filter(function (h) {
        return h.eventName === "page_view";
      })
      .forEach(function (h) {
        const key = h.measurementId + "::" + (h.gcd || "") + "::" + (h.pageLocation || "");
        if (!pvMap.has(key)) pvMap.set(key, []);
        pvMap.get(key).push(h);
      });
    const dupPageViews = [];
    pvMap.forEach(function (group) {
      if (group.length > 1) {
        group.forEach(function (h) {
          h.flags.push("DUPLICATE_PV");
        });
        dupPageViews.push({ measurementId: group[0].measurementId, count: group.length });
      }
    });
    if (dupPageViews.length > 0) {
      addIssue({
        code: "GA4_DUPLICATE_PAGE_VIEW",
        severity: "warning",
        points: 15,
        title: "Duplicate GA4 page_view beacon detected",
        detail: dupPageViews
          .map(function (d) {
            return d.measurementId + " fired page_view " + d.count + "x under the same consent state";
          })
          .join("; "),
        impact: "Artificially depresses bounce rate and inflates session pageviews by 2×.",
        remediation:
          "Remove hardcoded gtag.js when GA4 is already deployed via GTM, or disable duplicate Enhanced Measurement history change triggers.",
        patchCode: null,
      });
    }

    // 4. Missing required ecommerce parameters
    const missingEcom = hits
      .filter(function (h) {
        return GA4_ECOMMERCE_REVENUE_EVENTS.has(h.eventName);
      })
      .map(function (h) {
        const missing = [];
        if (h.value === null || h.value <= 0) missing.push("epn.value");
        if (!h.currency) missing.push("cu (currency)");
        if (h.eventName === "purchase" && !h.transactionId) missing.push("ep.transaction_id");
        if (missing.length > 0) h.flags.push("MISSING_ECOM_PARAMS");
        return { hit: h, missing: missing };
      })
      .filter(function (item) {
        return item.missing.length > 0;
      });

    if (missingEcom.length > 0) {
      addIssue({
        code: "GA4_ECOMMERCE_MISSING_PARAMS",
        severity: "warning",
        points: 10,
        title: "GA4 ecommerce event missing required revenue parameters",
        detail: missingEcom
          .map(function (m) {
            return m.hit.eventName + " (hit #" + m.hit.index + ") missing: " + m.missing.join(", ");
          })
          .join("; "),
        impact: "GA4 Monetization reports and Google Ads value-based bidding drop incomplete ecommerce hits.",
        remediation: "Pass numeric epn.value, ISO-4217 cu (e.g. USD/EUR), and unique ep.transaction_id on every purchase event.",
        patchCode: null,
      });
    }

    // 5. PII leak warning (redacted locally)
    const piiHits = hits.filter(function (h) {
      return h.piiRedactedKeys.length > 0;
    });
    if (piiHits.length > 0) {
      piiHits.forEach(function (h) {
        h.flags.push("PII_REDACTED");
      });
      addIssue({
        code: "GA4_PII_IN_BEACON",
        severity: "critical",
        points: 20,
        title: "Potential PII detected in GA4 query parameters (auto-redacted locally)",
        detail:
          "Detected sensitive key(s) or email pattern on " +
          piiHits.length +
          " hit(s): " +
          piiHits
            .map(function (h) {
              return "#" + h.index + " (" + h.piiRedactedKeys.join(", ") + ")";
            })
            .join("; ") +
          ". Values were redacted to [REDACTED] before display.",
        impact: "Sending unhashed PII (email, phone, name) to Google Analytics violates Google Analytics Terms of Service and risks GA4 property suspension.",
        remediation: "Strip email/phone/PII query parameters in GTM before GA4 tags fire, or use Google Enhanced Conversions SHA-256 hashing.",
        patchCode: null,
      });
    }

    // 6. Unrecognized extra lines info
    if (invalidLines.length > 0) {
      addIssue({
        code: "UNRECOGNIZED_INPUT_LINES",
        severity: "info",
        points: 0,
        title: invalidLines.length + " unrecognized line(s) skipped",
        detail: "Non-GA4 lines were safely ignored without execution.",
        impact: "Only valid GA4 Measurement Protocol v2 lines were scored.",
        remediation: "Paste complete /g/collect?v=2... URLs or remove stray log lines.",
        patchCode: null,
      });
    }

    const finalScore = Math.max(0, Math.min(100, score));
    const grade =
      finalScore >= 90 ? "A" : finalScore >= 80 ? "B" : finalScore >= 70 ? "C" : finalScore >= 60 ? "D" : "F";
    const tone = issues.some(function (i) {
      return i.severity === "critical";
    })
      ? "fail"
      : issues.some(function (i) {
          return i.severity === "warning";
        })
      ? "warn"
      : "pass";

    let verdict = "ALL CHECKS PASSED (0 ERRORS) — EEA Consent Mode v2 & Ecommerce tracking look clean.";
    if (consentStatus === "gdpr_pre_consent_violation") {
      verdict =
        "CRITICAL GDPR / DMA VIOLATION — ad_user_data / ad_personalization active before consent (" +
        violatingHits[0].gcd +
        "). High EEA fine & remarketing audience loss risk.";
    } else if (duplicateTransactions.length > 0) {
      verdict =
        "CRITICAL ROAS INFLATION — Duplicate purchase transaction_id (" +
        duplicateTransactions[0].transactionId +
        ") inflating reported revenue " +
        inflationMultiplier.toFixed(2) +
        "× (+" +
        formatMoney(overcountRevenue, revenueCurrency) +
        ").";
    } else if (issues.length > 0) {
      verdict =
        issues.length +
        " tracking issue(s) detected (Health Score " +
        finalScore +
        "/100). Review prioritized fixes below.";
    }

    return {
      auditedAt: auditedAt,
      validInput: true,
      hits: hits,
      invalidLines: invalidLines,
      measurementIds: measurementIds,
      healthScore: finalScore,
      grade: grade,
      tone: tone,
      verdict: verdict,
      consent: {
        status: consentStatus,
        label: consentLabel,
        eeaCompliant: eeaCompliant,
        gcs: latestGcsHit ? latestGcsHit.gcsDecoded : null,
        gcd: (violatingHits[0] || latestGcdHit) ? (violatingHits[0] || latestGcdHit).gcdDecoded : null,
        transitionNote: transitionNote,
      },
      revenue: {
        hasPurchases: purchaseHits.length > 0,
        purchaseCount: purchaseHits.length,
        uniqueTxnCount: txnGroups.size,
        duplicateTransactions: duplicateTransactions,
        trueRevenue: trueRevenue,
        reportedRevenue: reportedRevenue,
        overcountRevenue: overcountRevenue,
        inflationMultiplier: inflationMultiplier,
        inflationPct: inflationPct,
        currency: revenueCurrency,
      },
      issues: issues,
    };
  }

  function buildPrintableHtmlReport(audit) {
    const score = audit.healthScore;
    const scoreColor = score >= 90 ? "#059669" : score >= 75 ? "#0284c7" : score >= 60 ? "#d97706" : "#dc2626";
    const consent = audit.consent || {};
    const gcd = consent.gcd;
    const gcs = consent.gcs;
    const rev = audit.revenue || {};

    const consentRowsHtml = CONSENT_SIGNALS.map(function (sig) {
      const row = gcd && gcd.signals ? gcd.signals[sig] : null;
      if (!row) {
        return (
          "<tr><td><code>" +
          escapeHtml(sig) +
          "</code></td><td><strong>not_set</strong></td><td>—</td><td>—</td><td>Missing gcd parameter</td></tr>"
        );
      }
      return (
        "<tr><td><code>" +
        escapeHtml(row.signal) +
        "</code></td><td><strong>" +
        escapeHtml(row.effective) +
        "</strong></td><td><code>" +
        escapeHtml(row.defaultState) +
        "</code></td><td><code>" +
        escapeHtml(row.updateState) +
        "</code></td><td>" +
        escapeHtml(row.label) +
        " (<code>" +
        escapeHtml(row.code) +
        "</code>)</td></tr>"
      );
    }).join("");

    const findingsHtml =
      audit.issues.length === 0
        ? '<div class="ok-box"><strong>0 Errors — All GA4 Consent Mode v2 &amp; Ecommerce checks passed.</strong></div>'
        : audit.issues
            .map(function (issue, idx) {
              const patchHtml = issue.patchCode
                ? "<pre>" + escapeHtml(issue.patchCode) + "</pre>"
                : "";
              return (
                '<div class="issue-card">' +
                '<div class="issue-head"><strong>' +
                escapeHtml(String(idx + 1)) +
                ". " +
                escapeHtml(issue.title) +
                '</strong><span class="badge">' +
                escapeHtml(issue.severity.toUpperCase()) +
                " (-" +
                escapeHtml(String(issue.points)) +
                " pts)</span></div>" +
                "<p><strong>Evidence:</strong> " +
                escapeHtml(issue.detail) +
                "</p>" +
                "<p><strong>Business / Compliance Impact:</strong> " +
                escapeHtml(issue.impact) +
                "</p>" +
                "<p><strong>Recommended Fix:</strong> " +
                escapeHtml(issue.remediation) +
                "</p>" +
                patchHtml +
                "</div>"
              );
            })
            .join("");

    const hitsRowsHtml =
      audit.hits.length === 0
        ? '<tr><td colspan="7">No valid GA4 beacons parsed.</td></tr>'
        : audit.hits
            .map(function (h) {
              const valueText = h.value !== null ? formatMoney(h.value, h.currency) : "—";
              const flagsText = h.flags.length > 0 ? h.flags.join(", ") : "CLEAN";
              return (
                "<tr>" +
                "<td>" +
                escapeHtml(String(h.index)) +
                "</td>" +
                "<td><code>" +
                escapeHtml(h.measurementId) +
                "</code></td>" +
                "<td><strong>" +
                escapeHtml(h.eventName) +
                "</strong></td>" +
                "<td><code>" +
                escapeHtml(h.gcs || "—") +
                "</code> / <code>" +
                escapeHtml(h.gcd || "—") +
                "</code></td>" +
                "<td><code>" +
                escapeHtml(h.transactionId || "—") +
                "</code></td>" +
                "<td>" +
                escapeHtml(valueText) +
                "</td>" +
                "<td><code>" +
                escapeHtml(flagsText) +
                "</code></td>" +
                "</tr>"
              );
            })
            .join("");

    const roasBlockHtml = rev.hasPurchases
      ? "<h2>Ecommerce Revenue &amp; ROAS Integrity</h2>" +
        "<p><strong>Unique Orders:</strong> " +
        escapeHtml(String(rev.uniqueTxnCount)) +
        " · <strong>Purchase Hits:</strong> " +
        escapeHtml(String(rev.purchaseCount)) +
        " · <strong>True Revenue:</strong> " +
        escapeHtml(formatMoney(rev.trueRevenue, rev.currency)) +
        " · <strong>Reported GA4 Revenue:</strong> " +
        escapeHtml(formatMoney(rev.reportedRevenue, rev.currency)) +
        " · <strong>Overcount:</strong> +" +
        escapeHtml(formatMoney(rev.overcountRevenue, rev.currency)) +
        " (" +
        escapeHtml(rev.inflationMultiplier.toFixed(2)) +
        "×)</p>"
      : "";

    return (
      "<!DOCTYPE html>\n" +
      '<html lang="en">\n' +
      "<head>\n" +
      '  <meta charset="UTF-8" />\n' +
      '  <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n' +
      "  <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; script-src 'none'; base-uri 'none'; form-action 'none';\" />\n" +
      "  <title>TagPulse GA4 Consent Mode v2 &amp; Ecommerce Audit Report</title>\n" +
      "  <style>\n" +
      "    body{margin:0;padding:28px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;background:#fff;line-height:1.55;}\n" +
      "    .sheet{max-width:960px;margin:0 auto;}\n" +
      "    .top{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;border-bottom:2px solid #e2e8f0;padding-bottom:16px;margin-bottom:20px;}\n" +
      "    .kicker{font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#4f46e5;}\n" +
      "    h1{margin:4px 0 6px;font-size:24px;}\n" +
      "    h2{margin:24px 0 10px;font-size:16px;border-bottom:1px solid #e2e8f0;padding-bottom:6px;}\n" +
      "    .meta{font-size:13px;color:#475569;}\n" +
      "    .score{text-align:center;min-width:128px;padding:12px 16px;border-radius:10px;border:2px solid " +
      scoreColor +
      ";}\n" +
      "    .score-num{font-size:34px;font-weight:800;color:" +
      scoreColor +
      ";line-height:1;}\n" +
      "    .verdict{padding:12px 14px;border-radius:8px;background:#f8fafc;border:1px solid #cbd5e1;font-weight:600;margin-bottom:18px;}\n" +
      "    .ok-box{padding:12px 14px;border-radius:8px;background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;}\n" +
      "    .issue-card{border:1px solid #e2e8f0;border-left:4px solid #dc2626;border-radius:8px;padding:12px 14px;margin-bottom:12px;page-break-inside:avoid;}\n" +
      "    .issue-head{display:flex;justify-content:space-between;gap:10px;margin-bottom:6px;}\n" +
      "    .badge{font-size:11px;font-weight:700;background:#fee2e2;color:#991b1b;padding:2px 8px;border-radius:999px;white-space:nowrap;}\n" +
      "    pre{background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;overflow-x:auto;font-size:12px;}\n" +
      "    table{width:100%;border-collapse:collapse;font-size:13px;}\n" +
      "    th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #e2e8f0;}\n" +
      "    th{background:#f1f5f9;font-size:11px;text-transform:uppercase;color:#475569;}\n" +
      "    code{background:#f1f5f9;padding:2px 5px;border-radius:4px;font-size:12px;}\n" +
      "    .footer{margin-top:28px;padding-top:14px;border-top:1px solid #e2e8f0;font-size:12.5px;color:#475569;}\n" +
      "  </style>\n" +
      "</head>\n" +
      "<body>\n" +
      '  <main class="sheet">\n' +
      '    <div class="top">\n' +
      "      <div>\n" +
      '        <div class="kicker">TagPulse Zero-Install Tag Audit Report</div>\n' +
      "        <h1>GA4 Consent Mode v2 &amp; Ecommerce Audit</h1>\n" +
      '        <div class="meta">Generated: ' +
      escapeHtml(audit.auditedAt) +
      " · Measurement IDs: " +
      escapeHtml(audit.measurementIds.join(", ") || "None") +
      " · 100% Client-Side (Zero PII)</div>\n" +
      "      </div>\n" +
      '      <div class="score"><div class="score-num">' +
      escapeHtml(String(score)) +
      "</div><div>Grade " +
      escapeHtml(audit.grade) +
      " / 100</div></div>\n" +
      "    </div>\n" +
      '    <div class="verdict">' +
      escapeHtml(audit.verdict) +
      "</div>\n" +
      roasBlockHtml +
      "\n    <h2>1. Prioritized Findings &amp; Remediation Patches (" +
      escapeHtml(String(audit.issues.length)) +
      ")</h2>\n" +
      findingsHtml +
      "\n    <h2>2. Google Consent Mode v2 (gcs / gcd) Signal Matrix</h2>\n" +
      '    <p class="meta">Raw gcs: <code>' +
      escapeHtml(gcs ? gcs.raw : "missing") +
      "</code> · Raw gcd: <code>" +
      escapeHtml(gcd ? gcd.raw : "missing") +
      "</code> · Status: <strong>" +
      escapeHtml(consent.label || "missing") +
      "</strong></p>\n" +
      "    <table><thead><tr><th>Consent Signal</th><th>Effective</th><th>Default</th><th>Update</th><th>Decoded Meaning</th></tr></thead><tbody>" +
      consentRowsHtml +
      "</tbody></table>\n" +
      "    <h2>3. Parsed GA4 Beacons (" +
      escapeHtml(String(audit.hits.length)) +
      ")</h2>\n" +
      "    <table><thead><tr><th>#</th><th>Measurement ID</th><th>Event</th><th>Consent (gcs/gcd)</th><th>Transaction ID</th><th>Value</th><th>Flags</th></tr></thead><tbody>" +
      hitsRowsHtml +
      "</tbody></table>\n" +
      '    <div class="footer">Generated locally by <strong>TagPulse</strong> (MIT Open Source · <a href="https://github.com/NGrey9/tagpulse">github.com/NGrey9/tagpulse</a>) · Need automated Playwright checkout &amp; CMP CI monitoring? Visit <a href="https://ngrey9.github.io/veristack-studio/">VeriStack Studio</a>.</div>\n' +
      "  </main>\n" +
      "</body>\n" +
      "</html>\n"
    );
  }

  function triggerFileDownload(filename, mimeType, content) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function createCodeCell(text) {
    const td = document.createElement("td");
    const code = document.createElement("code");
    code.textContent = text;
    td.appendChild(code);
    return td;
  }

  function createStateCell(state) {
    const td = document.createElement("td");
    const pill = document.createElement("span");
    pill.className = "state-pill state-" + state;
    pill.textContent = state;
    td.appendChild(pill);
    return td;
  }

  function copyTextWithFeedback(button, text) {
    if (!navigator.clipboard) return;
    const original = button.textContent;
    navigator.clipboard
      .writeText(text)
      .then(function () {
        button.textContent = "Copied";
        setTimeout(function () {
          button.textContent = original;
        }, 1500);
      })
      .catch(function () {});
  }

  function setupWorkbench() {
    const form = document.getElementById("workbench-form");
    const textarea = document.getElementById("workbench-input");
    const statusBox = document.getElementById("workbench-status");
    const kpiScore = document.getElementById("kpi-score");
    const kpiGrade = document.getElementById("kpi-grade");
    const kpiScoreSub = document.getElementById("kpi-score-sub");
    const kpiConsent = document.getElementById("kpi-consent");
    const kpiConsentSub = document.getElementById("kpi-consent-sub");
    const kpiHits = document.getElementById("kpi-hits");
    const kpiHitsSub = document.getElementById("kpi-hits-sub");
    const kpiRevenue = document.getElementById("kpi-revenue");
    const kpiRevenueSub = document.getElementById("kpi-revenue-sub");
    const roasPanel = document.getElementById("roas-panel");
    const roasTitle = document.getElementById("roas-title");
    const roasBadge = document.getElementById("roas-badge");
    const roasMetrics = document.getElementById("roas-metrics");
    const findingsCount = document.getElementById("findings-count");
    const findingsList = document.getElementById("findings-list");
    const consentMeta = document.getElementById("consent-meta");
    const consentTransition = document.getElementById("consent-transition-note");
    const consentTbody = document.getElementById("consent-tbody");
    const hitsCount = document.getElementById("hits-count");
    const hitsTbody = document.getElementById("hits-tbody");
    const clearBtn = document.getElementById("btn-clear-input");
    const exportJsonBtn = document.getElementById("btn-export-json");
    const exportHtmlBtn = document.getElementById("btn-export-html");
    const printBtn = document.getElementById("btn-print-report");
    const presetButtons = Array.from(document.querySelectorAll("[data-preset]"));

    if (!form || !textarea || !statusBox || !consentTbody || !hitsTbody || !findingsList) {
      return;
    }

    let latestAudit = null;

    function setActivePreset(presetKey) {
      presetButtons.forEach(function (btn) {
        const active = btn.getAttribute("data-preset") === presetKey;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      });
    }

    function renderRoasPanel(audit) {
      const rev = audit.revenue;
      roasMetrics.replaceChildren();
      if (!rev.hasPurchases) {
        roasPanel.classList.add("is-hidden");
        return;
      }

      roasPanel.classList.remove("is-hidden");
      const isInflated = rev.duplicateTransactions.length > 0;
      roasPanel.classList.toggle("roas-panel-danger", isInflated);
      roasPanel.classList.toggle("roas-panel-clean", !isInflated);
      roasTitle.textContent = isInflated
        ? "Double-Fire Purchase Inflation Detected"
        : "Ecommerce Purchase Revenue Verified Clean";
      roasBadge.className = "severity-pill " + (isInflated ? "severity-critical" : "severity-pass");
      roasBadge.textContent = isInflated
        ? rev.inflationMultiplier.toFixed(2) + "× ROAS Inflation (+" + rev.inflationPct.toFixed(0) + "%)"
        : "1.00× Clean · 0 Duplicates";

      const stats = [
        { label: "True Unique Revenue", val: formatMoney(rev.trueRevenue, rev.currency) },
        { label: "Reported GA4 Revenue", val: formatMoney(rev.reportedRevenue, rev.currency) },
        {
          label: "Revenue Discrepancy",
          val: (rev.overcountRevenue > 0 ? "+" : "") + formatMoney(rev.overcountRevenue, rev.currency),
        },
        {
          label: "Purchase Hits / Unique Orders",
          val: String(rev.purchaseCount) + " hits / " + String(rev.uniqueTxnCount) + " unique ID(s)",
        },
      ];

      stats.forEach(function (item) {
        const card = document.createElement("div");
        card.className = "roas-stat";
        const lbl = document.createElement("div");
        lbl.className = "roas-stat-label";
        lbl.textContent = item.label;
        const val = document.createElement("div");
        val.className = "roas-stat-val";
        val.textContent = item.val;
        card.appendChild(lbl);
        card.appendChild(val);
        roasMetrics.appendChild(card);
      });
    }

    function renderFindings(audit) {
      findingsList.replaceChildren();
      findingsCount.textContent = String(audit.issues.length) + (audit.issues.length === 1 ? " finding" : " findings");

      if (!audit.validInput) {
        const box = document.createElement("div");
        box.className = "empty-box";
        box.textContent =
          "No valid GA4 beacons loaded yet. Paste a collect?v=2 URL above or click one of the 3 presets.";
        findingsList.appendChild(box);
        return;
      }

      if (audit.issues.length === 0) {
        const ok = document.createElement("div");
        ok.className = "ok-finding-box";
        const strong = document.createElement("strong");
        strong.textContent = "0 Errors — EEA Consent Mode v2 & Ecommerce Checks Passed.";
        const desc = document.createElement("p");
        desc.textContent =
          "All 4 Consent Mode v2 signals (ad_storage, analytics_storage, ad_user_data, ad_personalization) are properly configured without pre-consent leaks, and all transaction IDs are unique.";
        ok.appendChild(strong);
        ok.appendChild(desc);
        findingsList.appendChild(ok);
        return;
      }

      audit.issues.forEach(function (issue, idx) {
        const card = document.createElement("article");
        card.className = "finding-card finding-" + issue.severity;

        const head = document.createElement("div");
        head.className = "finding-head";

        const title = document.createElement("h4");
        title.textContent = String(idx + 1) + ". " + issue.title;

        const meta = document.createElement("div");
        meta.className = "finding-meta";
        const sev = document.createElement("span");
        sev.className = "severity-pill severity-" + issue.severity;
        sev.textContent = issue.severity.toUpperCase();
        meta.appendChild(sev);

        if (issue.points > 0) {
          const pts = document.createElement("span");
          pts.className = "pts-deduct";
          pts.textContent = "-" + String(issue.points) + " pts";
          meta.appendChild(pts);
        }

        head.appendChild(title);
        head.appendChild(meta);
        card.appendChild(head);

        const detailP = document.createElement("p");
        detailP.className = "finding-line";
        const detailLbl = document.createElement("strong");
        detailLbl.textContent = "Evidence: ";
        detailP.appendChild(detailLbl);
        detailP.appendChild(document.createTextNode(issue.detail));
        card.appendChild(detailP);

        const impactP = document.createElement("p");
        impactP.className = "finding-line";
        const impactLbl = document.createElement("strong");
        impactLbl.textContent = "Risk & Business Impact: ";
        impactP.appendChild(impactLbl);
        impactP.appendChild(document.createTextNode(issue.impact));
        card.appendChild(impactP);

        const fixP = document.createElement("p");
        fixP.className = "finding-fix";
        const fixLbl = document.createElement("strong");
        fixLbl.textContent = "Recommended Fix: ";
        fixP.appendChild(fixLbl);
        fixP.appendChild(document.createTextNode(issue.remediation));
        card.appendChild(fixP);

        if (issue.patchCode) {
          const patchWrap = document.createElement("div");
          patchWrap.className = "patch-box";

          const patchHead = document.createElement("div");
          patchHead.className = "patch-head";
          const patchLabel = document.createElement("span");
          patchLabel.textContent =
            issue.code === "GA4_DUPLICATE_PURCHASE_TRANSACTION"
              ? "GTM Trigger & Transaction Deduplication Patch"
              : "Consent Mode v2 Pre-GTM Default Patch";
          const copyBtn = document.createElement("button");
          copyBtn.type = "button";
          copyBtn.className = "copy-btn";
          copyBtn.textContent = "Copy Patch";
          copyBtn.addEventListener("click", function () {
            copyTextWithFeedback(copyBtn, issue.patchCode);
          });
          patchHead.appendChild(patchLabel);
          patchHead.appendChild(copyBtn);

          const pre = document.createElement("pre");
          pre.textContent = issue.patchCode;

          patchWrap.appendChild(patchHead);
          patchWrap.appendChild(pre);
          card.appendChild(patchWrap);
        }

        findingsList.appendChild(card);
      });
    }

    function renderConsentMatrix(audit) {
      consentTbody.replaceChildren();
      const gcd = audit.consent.gcd;
      const gcs = audit.consent.gcs;

      consentMeta.textContent =
        "gcs: " + (gcs ? gcs.raw : "—") + " · gcd: " + (gcd ? gcd.raw : "missing");

      if (audit.consent.transitionNote) {
        consentTransition.classList.remove("is-hidden");
        consentTransition.textContent = audit.consent.transitionNote;
      } else {
        consentTransition.classList.add("is-hidden");
        consentTransition.textContent = "";
      }

      if (!gcd) {
        CONSENT_SIGNALS.forEach(function (signal) {
          const tr = document.createElement("tr");
          tr.appendChild(createCodeCell(signal));
          tr.appendChild(createStateCell("not_set"));
          tr.appendChild(createCodeCell("not_set"));
          tr.appendChild(createCodeCell("not_set"));
          const desc = document.createElement("td");
          desc.textContent = "Missing gcd parameter";
          tr.appendChild(desc);
          consentTbody.appendChild(tr);
        });
        return;
      }

      gcd.rows.forEach(function (row) {
        const tr = document.createElement("tr");
        tr.appendChild(createCodeCell(row.signal));
        tr.appendChild(createStateCell(row.effective));
        tr.appendChild(createCodeCell(row.defaultState));
        tr.appendChild(createCodeCell(row.updateState));
        const descTd = document.createElement("td");
        descTd.textContent = row.label + " (" + row.code + ")";
        tr.appendChild(descTd);
        consentTbody.appendChild(tr);
      });
    }

    function renderHitsTable(audit) {
      hitsTbody.replaceChildren();
      hitsCount.textContent = String(audit.hits.length) + (audit.hits.length === 1 ? " beacon" : " beacons");

      if (audit.hits.length === 0) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 7;
        td.textContent = "No GA4 beacons parsed. Paste a /g/collect?v=2 URL or choose a preset above.";
        tr.appendChild(td);
        hitsTbody.appendChild(tr);
        return;
      }

      audit.hits.forEach(function (h) {
        const tr = document.createElement("tr");

        const idxTd = document.createElement("td");
        idxTd.textContent = String(h.index);
        tr.appendChild(idxTd);

        tr.appendChild(createCodeCell(h.measurementId));

        const evTd = document.createElement("td");
        const strong = document.createElement("strong");
        strong.textContent = h.eventName;
        evTd.appendChild(strong);
        tr.appendChild(evTd);

        const consentTd = document.createElement("td");
        const gcsCode = document.createElement("code");
        gcsCode.textContent = h.gcs || "—";
        const sep = document.createTextNode(" / ");
        const gcdCode = document.createElement("code");
        gcdCode.textContent = h.gcd || "—";
        consentTd.appendChild(gcsCode);
        consentTd.appendChild(sep);
        consentTd.appendChild(gcdCode);
        tr.appendChild(consentTd);

        tr.appendChild(createCodeCell(h.transactionId || "—"));

        const valTd = document.createElement("td");
        valTd.textContent = h.value !== null ? formatMoney(h.value, h.currency) : "—";
        tr.appendChild(valTd);

        const flagTd = document.createElement("td");
        if (h.flags.length === 0) {
          const okPill = document.createElement("span");
          okPill.className = "state-pill state-granted";
          okPill.textContent = "CLEAN";
          flagTd.appendChild(okPill);
        } else {
          h.flags.forEach(function (flag) {
            const flagPill = document.createElement("span");
            flagPill.className = "state-pill state-not_set flag-gap";
            flagPill.textContent = flag;
            flagTd.appendChild(flagPill);
          });
        }
        tr.appendChild(flagTd);

        hitsTbody.appendChild(tr);
      });
    }

    function render() {
      const audit = runAudit(textarea.value);
      latestAudit = audit;

      statusBox.className = "decoder-status decoder-status-" + audit.tone;
      statusBox.textContent = audit.verdict;

      kpiScore.textContent = String(audit.healthScore);
      kpiGrade.textContent = "GRADE " + audit.grade;
      kpiGrade.className = "grade-pill grade-" + audit.grade.toLowerCase();
      kpiScoreSub.textContent =
        audit.issues.length === 0
          ? "0 issues detected"
          : String(audit.issues.length) + " issue(s) requiring review";

      kpiConsent.textContent = audit.consent.label;
      kpiConsentSub.textContent =
        "gcs=" +
        (audit.consent.gcs ? audit.consent.gcs.raw : "—") +
        " · gcd=" +
        (audit.consent.gcd ? audit.consent.gcd.raw : "missing");

      kpiHits.textContent = String(audit.hits.length) + (audit.hits.length === 1 ? " hit" : " hits");
      kpiHitsSub.textContent =
        audit.measurementIds.length > 0 ? audit.measurementIds.join(", ") : "No measurement IDs";

      if (audit.revenue.duplicateTransactions.length > 0) {
        kpiRevenue.textContent = audit.revenue.inflationMultiplier.toFixed(2) + "× Inflated";
        kpiRevenueSub.textContent =
          "+" + formatMoney(audit.revenue.overcountRevenue, audit.revenue.currency) + " overcounted";
      } else if (audit.revenue.hasPurchases) {
        kpiRevenue.textContent = "Clean (1.00×)";
        kpiRevenueSub.textContent =
          formatMoney(audit.revenue.trueRevenue, audit.revenue.currency) + " verified unique";
      } else {
        kpiRevenue.textContent = "No Purchases";
        kpiRevenueSub.textContent = "0 duplicate transactions";
      }

      renderRoasPanel(audit);
      renderFindings(audit);
      renderConsentMatrix(audit);
      renderHitsTable(audit);
    }

    form.addEventListener("submit", function (evt) {
      evt.preventDefault();
      setActivePreset("");
      render();
    });

    textarea.addEventListener("input", function () {
      setActivePreset("");
      render();
    });

    presetButtons.forEach(function (btn) {
      btn.addEventListener("click", function () {
        const key = btn.getAttribute("data-preset");
        const preset = key ? WORKBENCH_PRESETS[key] : null;
        if (!preset) return;
        textarea.value = preset.payload;
        setActivePreset(key);
        render();
      });
    });

    if (clearBtn) {
      clearBtn.addEventListener("click", function () {
        textarea.value = "";
        setActivePreset("");
        render();
        textarea.focus();
      });
    }

    if (exportJsonBtn) {
      exportJsonBtn.addEventListener("click", function () {
        if (!latestAudit) return;
        const jsonPayload = JSON.stringify(latestAudit, null, 2);
        triggerFileDownload("tagpulse-audit-report.json", "application/json;charset=utf-8", jsonPayload);
      });
    }

    if (exportHtmlBtn) {
      exportHtmlBtn.addEventListener("click", function () {
        if (!latestAudit) return;
        const htmlPayload = buildPrintableHtmlReport(latestAudit);
        triggerFileDownload("tagpulse-audit-report.html", "text/html;charset=utf-8", htmlPayload);
      });
    }

    if (printBtn) {
      printBtn.addEventListener("click", function () {
        window.print();
      });
    }

    // Load default EEA Compliant preset on initial render
    textarea.value = WORKBENCH_PRESETS["eea-compliant"].payload;
    setActivePreset("eea-compliant");
    render();
  }

  function setupCopyButtons() {
    document.querySelectorAll("[data-copy-target]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const targetId = btn.getAttribute("data-copy-target");
        const el = targetId ? document.getElementById(targetId) : null;
        if (!el) return;
        copyTextWithFeedback(btn, el.textContent || "");
      });
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    setupMobileNav();
    setupWorkbench();
    setupCopyButtons();
  });
})();
