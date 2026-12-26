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

  function decodeGcs(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return { valid: false, summary: "gcs not provided" };
    const m = /^G1([01-])([01-])$/.exec(trimmed);
    if (!m) return { valid: false, summary: "Invalid gcs format (expected G100..G111)" };
    const mapDigit = function (d) {
      return d === "1" ? "granted" : d === "0" ? "denied" : "not_set";
    };
    return {
      valid: true,
      summary: "ad_storage=" + mapDigit(m[1]) + ", analytics_storage=" + mapDigit(m[2]),
    };
  }

  function decodeGcd(raw) {
    const trimmed = String(raw || "").trim();
    const m = /^1([0-9])([a-z])[0-9]([a-z])[0-9]([a-z])[0-9]([a-z])[0-9].*$/i.exec(trimmed);
    if (!m) return null;

    const codes = [m[2], m[3], m[4], m[5]].map(function (c) {
      return c.toLowerCase();
    });
    const rows = CONSENT_SIGNALS.map(function (signal, idx) {
      const code = codes[idx];
      const info = GCD_CODE_MAP[code] || {
        defaultState: "unknown",
        updateState: "unknown",
        effective: "unknown",
        label: "Unknown (" + code + ")",
      };
      return {
        signal: signal,
        code: code,
        defaultState: info.defaultState,
        updateState: info.updateState,
        effective: info.effective,
        label: info.label,
      };
    });

    const allNotSet = rows.every(function (r) {
      return r.effective === "not_set";
    });
    const v2Configured = rows.every(function (r) {
      return r.effective !== "not_set";
    });
    const anyDefaultGranted = rows.some(function (r) {
      return (
        (r.signal === "ad_storage" ||
          r.signal === "ad_user_data" ||
          r.signal === "ad_personalization") &&
        r.defaultState === "granted"
      );
    });
    const anyMissingDefault = rows.some(function (r) {
      return r.defaultState === "not_set" && r.updateState !== "not_set";
    });

    let tone = "pass";
    let verdict = "EEA/UK COMPLIANT — All 4 Consent Mode v2 signals default-denied before user opt-in.";
    if (allNotSet) {
      tone = "fail";
      verdict = "UNCONFIGURED (l) — All 4 signals are not_set. Call gtag('consent', 'default', ...) before tags fire.";
    } else if (!v2Configured) {
      tone = "fail";
      verdict = "INCOMPLETE v2 — Missing ad_user_data and/or ad_personalization signals required for EEA/UK.";
    } else if (anyDefaultGranted) {
      tone = "warn";
      verdict = "EEA/UK GDPR RISK — Ad signals default to granted before explicit banner opt-in.";
    } else if (anyMissingDefault) {
      tone = "warn";
      verdict = "MISSING DEFAULT — Consent update fired without an initial default state (race condition risk).";
    }

    return { rows: rows, tone: tone, verdict: verdict };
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

  function setupConsentDecoder() {
    const form = document.getElementById("decoder-form");
    const gcdInput = document.getElementById("gcd-input");
    const gcsInput = document.getElementById("gcs-input");
    const statusBox = document.getElementById("decoder-status");
    const tbody = document.getElementById("decoder-tbody");

    if (!form || !gcdInput || !gcsInput || !statusBox || !tbody) return;

    function render() {
      const decoded = decodeGcd(gcdInput.value);
      const gcs = decodeGcs(gcsInput.value);

      tbody.replaceChildren();

      if (!decoded) {
        statusBox.className = "decoder-status decoder-status-fail";
        statusBox.textContent =
          "Invalid gcd syntax. Expected Google Consent Mode v2 pattern such as 13p3p3p3p5 or 13r3r3r3r5.";
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 5;
        td.textContent = "Enter a valid gcd parameter or click a preset above to inspect all 4 consent signals.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
      }

      statusBox.className = "decoder-status decoder-status-" + decoded.tone;
      statusBox.textContent = decoded.verdict + " · gcs: " + gcs.summary;

      decoded.rows.forEach(function (row) {
        const tr = document.createElement("tr");
        tr.appendChild(createCodeCell(row.signal));
        tr.appendChild(createStateCell(row.effective));
        tr.appendChild(createCodeCell(row.defaultState));
        tr.appendChild(createCodeCell(row.updateState));

        const descTd = document.createElement("td");
        descTd.textContent = row.label + " (" + row.code + ")";
        tr.appendChild(descTd);

        tbody.appendChild(tr);
      });
    }

    form.addEventListener("submit", function (evt) {
      evt.preventDefault();
      render();
    });

    gcdInput.addEventListener("input", render);
    gcsInput.addEventListener("input", render);

    document.querySelectorAll("[data-preset-gcd]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        gcdInput.value = btn.getAttribute("data-preset-gcd") || "";
        gcsInput.value = btn.getAttribute("data-preset-gcs") || "";
        render();
      });
    });

    render();
  }

  function setupCopyButtons() {
    document.querySelectorAll("[data-copy-target]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const targetId = btn.getAttribute("data-copy-target");
        const el = targetId ? document.getElementById(targetId) : null;
        if (!el || !navigator.clipboard) return;
        const original = btn.textContent;
        navigator.clipboard
          .writeText(el.textContent || "")
          .then(function () {
            btn.textContent = "Copied";
            setTimeout(function () {
              btn.textContent = original;
            }, 1500);
          })
          .catch(function () {});
      });
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    setupMobileNav();
    setupConsentDecoder();
    setupCopyButtons();
  });
})();
