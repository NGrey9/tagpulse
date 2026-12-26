/**
 * TagPulse Auditor Popup Controller
 * Combines real-time MV3 webRequest records with an on-demand activeTab MAIN-world snapshot
 * (GTM containers, sanitized dataLayer, and PerformanceResourceTiming fallback for sGTM).
 */

import { auditPageSession, CONSENT_SIGNALS } from "./core/parsers.js";
import { escapeHtml } from "./core/report.js";

let currentAudit = null;
let currentTabId = null;
let activeTabName = "overview";

const RING_CIRCUMFERENCE = 2 * Math.PI * 36; // ~226.19

/**
 * Injected into activeTab MAIN world on user popup click only (activeTab + scripting).
 * Never extracts PII inputs or cookies; collects only tracking tag structure & performance URLs.
 */
function capturePageTrackingSnapshot() {
  const gtmContainers = [];
  if (window.google_tag_manager && typeof window.google_tag_manager === "object") {
    for (const key of Object.keys(window.google_tag_manager)) {
      if (/^GTM-[A-Z0-9]+$/i.test(key)) gtmContainers.push(key.toUpperCase());
    }
  }

  const gtmScriptIds = [];
  const scripts = document.querySelectorAll("script[src]");
  for (const s of scripts) {
    const src = s.getAttribute("src") || "";
    const m = /[?&]id=(GTM-[A-Z0-9]+)/i.exec(src);
    if (m) gtmScriptIds.push(m[1].toUpperCase());
  }

  // Safely clone up to 40 dataLayer entries into plain JSON-serializable structures
  const rawDl = Array.isArray(window.dataLayer) ? window.dataLayer.slice(0, 40) : [];
  const safeDl = rawDl.map((entry) => {
    try {
      if (entry && typeof entry === "object" && typeof entry.length === "number" && !Array.isArray(entry)) {
        // Handle gtag Arguments objects (`arguments` pushed via gtag())
        return Array.from(entry);
      }
      return JSON.parse(JSON.stringify(entry));
    } catch {
      return { event: entry && entry.event ? String(entry.event) : "[unserializable]" };
    }
  });

  // Resource timing URLs catch Server-Side GTM custom domains & hits that fired prior to SW wakeup
  const resourceUrls = [];
  try {
    const entries = performance.getEntriesByType("resource") || [];
    for (const e of entries) {
      if (typeof e.name === "string" && /(g\/collect|\/collect\?|gtm\.js|gtag\/js|facebook\.com\/tr|\/tr\?id=)/i.test(e.name)) {
        resourceUrls.push({ url: e.name, method: "GET", body: "", timestamp: Math.round(performance.timeOrigin + e.startTime) });
      }
    }
  } catch {
    // Ignore performance API restrictions
  }

  return {
    pageTitle: document.title || "",
    gtmContainers,
    gtmScriptIds,
    dataLayer: safeDl,
    resourceUrls,
  };
}

function mergeRequests(webRequests, resourceRequests) {
  const seen = new Set();
  const merged = [];
  for (const r of webRequests) {
    const sig = `${r.url}::${r.body || ""}`;
    seen.add(sig);
    merged.push(r);
  }
  for (const r of resourceRequests) {
    // Only add resource timing entry if not already captured by webRequest
    const alreadyCaptured = [...seen].some((sig) => sig.startsWith(`${r.url}::`));
    if (!alreadyCaptured) {
      merged.push(r);
    }
  }
  return merged;
}

function renderHero(audit) {
  const ring = document.getElementById("gauge-ring");
  const scoreEl = document.getElementById("score-number");
  const gradeEl = document.getElementById("score-grade");
  const statusPill = document.getElementById("status-pill");
  const summaryEl = document.getElementById("hero-summary");

  const score = audit.healthScore;
  const color = score >= 90 ? "#10b981" : score >= 75 ? "#0ea5e9" : score >= 50 ? "#f59e0b" : "#ef4444";
  const offset = RING_CIRCUMFERENCE * (1 - score / 100);
  ring.style.stroke = color;
  ring.style.strokeDashoffset = String(offset);

  scoreEl.textContent = String(score);
  scoreEl.style.color = color;
  gradeEl.textContent = `Grade ${audit.grade}`;

  statusPill.className = `status-pill status-${audit.status}`;
  const labels = {
    healthy: "Healthy Tracking",
    good: "Good · Minor Tips",
    warning: "Issues Found",
    critical: "Critical Tracking Gaps",
  };
  statusPill.textContent = labels[audit.status] || audit.status;

  summaryEl.textContent =
    audit.issues.length === 0
      ? "All GA4, Consent Mode v2, GTM & Meta Pixel checks passed."
      : `${audit.summary.criticalCount} critical, ${audit.summary.warningCount} warning, ${audit.summary.infoCount} info issue(s) found.`;

  const pillGa4 = document.getElementById("pill-ga4");
  pillGa4.textContent = `GA4: ${audit.summary.ga4Events}`;
  pillGa4.className = `mini-pill ${audit.summary.ga4Events > 0 && audit.ga4.duplicatePageViews.length === 0 ? "ok" : audit.ga4.duplicatePageViews.length > 0 ? "bad" : "warn"}`;

  const pillConsent = document.getElementById("pill-consent");
  pillConsent.textContent = audit.consent.eeaCompliant ? "Consent v2: PASS" : `Consent v2: ${audit.consent.status.replace(/_/g, " ")}`;
  pillConsent.className = `mini-pill ${audit.consent.eeaCompliant ? "ok" : audit.summary.ga4Events > 0 ? "bad" : ""}`;

  const pillGtm = document.getElementById("pill-gtm");
  pillGtm.textContent = `GTM: ${audit.summary.gtmContainers}`;
  pillGtm.className = `mini-pill ${audit.gtm.duplicateContainers.length > 0 ? "warn" : audit.summary.gtmContainers > 0 ? "ok" : ""}`;

  const pillMeta = document.getElementById("pill-meta");
  pillMeta.textContent = `Meta: ${audit.summary.metaEvents}`;
  pillMeta.className = `mini-pill ${audit.meta.duplicateEvents.length > 0 ? "bad" : audit.meta.missingValueEvents.length > 0 ? "warn" : audit.summary.metaEvents > 0 ? "ok" : ""}`;
}

function renderActiveTab() {
  const container = document.getElementById("panel-content");
  if (!currentAudit) {
    container.innerHTML = `<div class="empty-state">No audit data available yet. Reload the page or click ↻ to scan.</div>`;
    return;
  }

  if (activeTabName === "overview") {
    if (currentAudit.issues.length === 0) {
      container.innerHTML = `
        <div class="card card-ok">
          <div class="card-head"><span>✓ Clean Tracking Implementation</span><span class="badge badge-granted">100%</span></div>
          <div class="card-meta">GA4, Google Consent Mode v2 (EEA/UK), GTM, and Meta Pixel signals look healthy on this page.</div>
        </div>`;
      return;
    }
    container.innerHTML = currentAudit.issues
      .map(
        (issue) => `
      <div class="card card-${escapeHtml(issue.severity)}">
        <div class="card-head">
          <span>${escapeHtml(issue.title)}</span>
          <span class="badge badge-${escapeHtml(issue.severity)}">-${escapeHtml(issue.points)}</span>
        </div>
        <div class="card-meta">${escapeHtml(issue.detail)}</div>
        <div class="card-fix"><strong>Fix:</strong> ${escapeHtml(issue.remediation)}</div>
      </div>`
      )
      .join("");
    return;
  }

  if (activeTabName === "ga4") {
    const { measurementIds, events, legacyUaIds } = currentAudit.ga4;
    if (events.length === 0 && legacyUaIds.length === 0) {
      container.innerHTML = `<div class="empty-state">No GA4 (/g/collect) requests captured on this tab yet. Try reloading the page.</div>`;
      return;
    }
    const headerCard = `<div class="card">
      <div class="card-head"><span>Measurement IDs (${measurementIds.length})</span></div>
      <div class="kv-line">${measurementIds.map((id) => `<code>${escapeHtml(id)}</code>`).join("") || '<span class="card-meta">None</span>'}</div>
      ${legacyUaIds.length > 0 ? `<div class="card-meta">Legacy UA detected: ${legacyUaIds.map((id) => `<code>${escapeHtml(id)}</code>`).join(", ")}</div>` : ""}
    </div>`;

    const eventCards = events
      .map(
        (ev) => `
      <div class="card">
        <div class="card-head">
          <span>${escapeHtml(ev.eventName)}</span>
          <code>${escapeHtml(ev.measurementId || "unknown")}</code>
        </div>
        <div class="kv-line">
          <span>gcs: <code>${escapeHtml(ev.gcs || "—")}</code></span>
          <span>gcd: <code>${escapeHtml(ev.gcd || "—")}</code></span>
          ${ev.value !== null ? `<span>value: <code>${escapeHtml(ev.value)} ${escapeHtml(ev.currency || "")}</code></span>` : ""}
          ${ev.transactionId ? `<span>tx: <code>${escapeHtml(ev.transactionId)}</code></span>` : ""}
        </div>
      </div>`
      )
      .join("");

    container.innerHTML = headerCard + eventCards;
    return;
  }

  if (activeTabName === "consent") {
    const c = currentAudit.consent;
    const rows = CONSENT_SIGNALS.map((sig) => {
      const info = c.signals && c.signals[sig];
      const eff = info ? info.effective : "not_set";
      const def = info ? info.default : "—";
      const upd = info ? info.update : "—";
      return `<tr>
        <td><code>${escapeHtml(sig)}</code></td>
        <td><span class="badge badge-${escapeHtml(eff)}">${escapeHtml(eff)}</span></td>
        <td><code>${escapeHtml(def)}</code></td>
        <td><code>${escapeHtml(upd)}</code></td>
      </tr>`;
    }).join("");

    container.innerHTML = `
      <div class="card ${c.eeaCompliant ? "card-ok" : "card-critical"}">
        <div class="card-head">
          <span>EEA / UK Consent Mode v2</span>
          <span class="badge ${c.eeaCompliant ? "badge-granted" : "badge-critical"}">${c.eeaCompliant ? "COMPLIANT" : "ACTION NEEDED"}</span>
        </div>
        <div class="kv-line">
          <span>gcs: <code>${escapeHtml(c.gcs ? c.gcs.raw : "missing")}</code></span>
          <span>gcd: <code>${escapeHtml(c.gcd ? c.gcd.raw : "missing")}</code></span>
        </div>
        ${c.warnings.length > 0 ? `<div class="card-meta">${escapeHtml(c.warnings.join(" "))}</div>` : ""}
      </div>
      <div class="card">
        <table class="signal-table">
          <thead><tr><th>Signal</th><th>Effective</th><th>Default</th><th>Update</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
    return;
  }

  if (activeTabName === "gtm") {
    const g = currentAudit.gtm;
    container.innerHTML = `
      <div class="card">
        <div class="card-head"><span>GTM Containers (${g.containers.length})</span></div>
        <div class="kv-line">${g.containers.map((id) => `<code>${escapeHtml(id)}</code>`).join("") || '<span class="card-meta">No GTM-* container detected</span>'}</div>
        ${g.gtagIds.length > 0 ? `<div class="card-meta">Direct gtag.js IDs: ${g.gtagIds.map((id) => `<code>${escapeHtml(id)}</code>`).join(", ")}</div>` : ""}
      </div>
      <div class="card">
        <div class="card-head"><span>dataLayer Snapshot (${g.dataLayerCount} pushes · PII redacted)</span></div>
        <div class="kv-line">${g.dataLayerEvents.slice(0, 12).map((e) => `<code>${escapeHtml(e)}</code>`).join("") || '<span class="card-meta">No named events in dataLayer</span>'}</div>
        <pre class="dl-pre">${escapeHtml(JSON.stringify(g.dataLayerSample, null, 2))}</pre>
      </div>`;
    return;
  }

  if (activeTabName === "meta") {
    const m = currentAudit.meta;
    if (m.events.length === 0) {
      container.innerHTML = `<div class="empty-state">No Meta Pixel (facebook.com/tr) beacons captured on this tab yet.</div>`;
      return;
    }
    const head = `<div class="card">
      <div class="card-head"><span>Pixel IDs (${m.pixelIds.length})</span></div>
      <div class="kv-line">${m.pixelIds.map((id) => `<code>${escapeHtml(id)}</code>`).join("")}</div>
    </div>`;
    const list = m.events
      .map(
        (ev) => `
      <div class="card">
        <div class="card-head">
          <span>${escapeHtml(ev.eventName)}${ev.isAuxiliary ? " (auto)" : ""}</span>
          <code>${escapeHtml(ev.pixelId || "unknown")}</code>
        </div>
        <div class="kv-line">
          ${ev.value !== null ? `<span>value: <code>${escapeHtml(ev.value)}</code></span>` : ""}
          ${ev.currency ? `<span>currency: <code>${escapeHtml(ev.currency)}</code></span>` : ""}
          ${ev.eventId ? `<span>eid: <code>${escapeHtml(ev.eventId)}</code></span>` : ""}
        </div>
      </div>`
      )
      .join("");
    container.innerHTML = head + list;
  }
}

async function scanActiveTab() {
  const hostEl = document.getElementById("site-host");
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (!tab || tab.id === undefined) {
      hostEl.textContent = "No active tab";
      return;
    }
    currentTabId = tab.id;
    const pageUrl = tab.url || "";
    try {
      hostEl.textContent = pageUrl ? new URL(pageUrl).hostname || pageUrl : "Current Tab";
    } catch {
      hostEl.textContent = pageUrl || "Current Tab";
    }

    const bgResp = await chrome.runtime.sendMessage({ type: "GET_TAB_REQUESTS", tabId: tab.id });
    const webRequests = (bgResp && bgResp.requests) || [];

    let pageSnapshot = { pageTitle: tab.title || "", gtmContainers: [], gtmScriptIds: [], dataLayer: [], resourceUrls: [] };
    if (pageUrl.startsWith("http://") || pageUrl.startsWith("https://")) {
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: "MAIN",
          func: capturePageTrackingSnapshot,
        });
        if (results && results[0] && results[0].result) {
          pageSnapshot = results[0].result;
        }
      } catch {
        // Restricted chrome:// or sandboxed page — fall back gracefully to webRequest hits only
      }
    }

    const combinedRequests = mergeRequests(webRequests, pageSnapshot.resourceUrls || []);
    currentAudit = auditPageSession({
      pageUrl,
      pageTitle: pageSnapshot.pageTitle || tab.title || "",
      requests: combinedRequests,
      pageSnapshot,
    });
    renderHero(currentAudit);
    renderActiveTab();
  } catch (err) {
    hostEl.textContent = "Audit ready";
    // Fallback preview if opened directly outside an active http(s) tab (e.g. test inspection)
    currentAudit = auditPageSession({ pageUrl: "", pageTitle: "No active website", requests: [] });
    renderHero(currentAudit);
    document.getElementById("panel-content").innerHTML = `<div class="empty-state">Open any http(s) website to inspect live GA4, Consent Mode v2, GTM &amp; Meta Pixel beacons.<br/><small>${escapeHtml(err && err.message ? err.message : "")}</small></div>`;
  }
}

document.addEventListener("DOMContentLoaded", () => {
  for (const btn of document.querySelectorAll(".tab")) {
    btn.addEventListener("click", () => {
      for (const t of document.querySelectorAll(".tab")) t.classList.remove("active");
      btn.classList.add("active");
      activeTabName = btn.dataset.tab;
      renderActiveTab();
    });
  }

  document.getElementById("btn-rescan").addEventListener("click", () => {
    scanActiveTab();
  });

  document.getElementById("btn-clear").addEventListener("click", async () => {
    if (currentTabId !== null && chrome.runtime && chrome.runtime.sendMessage) {
      await chrome.runtime.sendMessage({ type: "CLEAR_TAB_REQUESTS", tabId: currentTabId });
    }
    await scanActiveTab();
  });

  document.getElementById("btn-export-pdf").addEventListener("click", async () => {
    if (!currentAudit) return;
    if (chrome.runtime && chrome.runtime.sendMessage) {
      await chrome.runtime.sendMessage({ type: "OPEN_REPORT", audit: currentAudit });
    }
  });

  scanActiveTab();
});
