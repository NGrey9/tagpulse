/**
 * TagPulse Client PDF Audit Report HTML Generator
 * Produces a clean, print-ready (`window.print()`) executive audit report with
 * Health Score, Consent Mode v2 breakdown, prioritized fix checklist, and subtle PLG CTA.
 */

import { CONSENT_SIGNALS } from "./parsers.js";

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function scoreColor(score) {
  if (score >= 90) return "#10b981";
  if (score >= 75) return "#0ea5e9";
  if (score >= 50) return "#f59e0b";
  return "#ef4444";
}

function severityBadge(severity) {
  const styles = {
    critical: "background:#fee2e2;color:#991b1b;border:1px solid #fecaca;",
    warning: "background:#fef3c7;color:#92400e;border:1px solid #fde68a;",
    info: "background:#e0f2fe;color:#075985;border:1px solid #bae6fd;",
  };
  return `<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;text-transform:uppercase;${styles[severity] || styles.info}">${escapeHtml(severity)}</span>`;
}

function signalBadge(state) {
  if (state === "granted") {
    return `<span style="background:#dcfce7;color:#166534;padding:2px 8px;border-radius:999px;font-weight:600;font-size:12px;">granted</span>`;
  }
  if (state === "denied") {
    return `<span style="background:#fef3c7;color:#92400e;padding:2px 8px;border-radius:999px;font-weight:600;font-size:12px;">denied</span>`;
  }
  return `<span style="background:#fee2e2;color:#991b1b;padding:2px 8px;border-radius:999px;font-weight:600;font-size:12px;">${escapeHtml(state || "not_set")}</span>`;
}

export function generateAuditReportHtml(audit, options = {}) {
  const safeAudit = audit || {};
  const monitorUrl = options.monitorUrl || "https://ngrey9.github.io/tagpulse/#monitoring";
  const color = scoreColor(safeAudit.healthScore ?? 0);
  const issues = Array.isArray(safeAudit.issues) ? safeAudit.issues : [];
  const ga4 = safeAudit.ga4 || { measurementIds: [], events: [] };
  const consent = safeAudit.consent || { status: "missing", eeaCompliant: false };
  const gtm = safeAudit.gtm || { containers: [], dataLayerEvents: [] };
  const meta = safeAudit.meta || { pixelIds: [], events: [] };

  const consentRows = CONSENT_SIGNALS.map((sig) => {
    const info = consent.signals && consent.signals[sig];
    if (!info) {
      return `<tr><td><code>${escapeHtml(sig)}</code></td><td>${signalBadge("not_set")}</td><td>—</td><td>—</td><td>Missing gcd parameter</td></tr>`;
    }
    return `<tr>
      <td><code>${escapeHtml(sig)}</code></td>
      <td>${signalBadge(info.effective)}</td>
      <td><code>${escapeHtml(info.default)}</code></td>
      <td><code>${escapeHtml(info.update)}</code></td>
      <td>${escapeHtml(info.label)} (<code>${escapeHtml(info.code)}</code>)</td>
    </tr>`;
  }).join("");

  const checklistHtml =
    issues.length === 0
      ? `<div class="ok-box"><strong>All tracking checks passed!</strong> GA4, Google Consent Mode v2, GTM, and Meta Pixel beacons look clean on this page snapshot.</div>`
      : issues
          .map(
            (issue, idx) => `
          <div class="issue-card">
            <div class="issue-head">
              <div>
                <span class="check-box">☐</span>
                <strong>${idx + 1}. ${escapeHtml(issue.title)}</strong>
              </div>
              <div>${severityBadge(issue.severity)} <span class="pts">-${escapeHtml(issue.points)} pts</span></div>
            </div>
            <p class="issue-detail">${escapeHtml(issue.detail)}</p>
            <div class="issue-fix"><strong>Recommended Fix:</strong> ${escapeHtml(issue.remediation)}</div>
          </div>`
          )
          .join("");

  const ga4Rows =
    ga4.events.length === 0
      ? `<tr><td colspan="5" class="muted">No GA4 events captured.</td></tr>`
      : ga4.events
          .map(
            (ev) => `<tr>
            <td><code>${escapeHtml(ev.measurementId || "—")}</code></td>
            <td><strong>${escapeHtml(ev.eventName)}</strong></td>
            <td><code>${escapeHtml(ev.gcs || "—")}</code> / <code>${escapeHtml(ev.gcd || "—")}</code></td>
            <td>${ev.value !== null && ev.value !== undefined ? `${escapeHtml(ev.value)} ${escapeHtml(ev.currency || "")}` : "—"}</td>
            <td><code>${escapeHtml(ev.transactionId || "—")}</code></td>
          </tr>`
          )
          .join("");

  const metaRows =
    meta.events.length === 0
      ? `<tr><td colspan="5" class="muted">No Meta Pixel beacons captured.</td></tr>`
      : meta.events
          .map(
            (ev) => `<tr>
            <td><code>${escapeHtml(ev.pixelId || "—")}</code></td>
            <td><strong>${escapeHtml(ev.eventName)}</strong>${ev.isAuxiliary ? ' <span class="aux">(auto)</span>' : ""}</td>
            <td>${ev.value !== null && ev.value !== undefined ? escapeHtml(ev.value) : "—"}</td>
            <td>${escapeHtml(ev.currency || "—")}</td>
            <td><code>${escapeHtml(ev.eventId || "—")}</code></td>
          </tr>`
          )
          .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>TagPulse Tracking Audit Report — ${escapeHtml(safeAudit.pageUrl || "Website")}</title>
  <style>
    :root { --ink:#0f172a; --muted:#475569; --line:#e2e8f0; --bg:#f8fafc; --accent:#4f46e5; }
    * { box-sizing: border-box; }
    body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color:var(--ink); background:var(--bg); line-height:1.5; }
    .toolbar { background:#0f172a; color:#fff; padding:12px 24px; display:flex; justify-content:space-between; align-items:center; position:sticky; top:0; z-index:10; }
    .toolbar-actions { display:flex; gap:10px; }
    .btn { border:none; border-radius:8px; padding:8px 16px; font-weight:600; font-size:13px; cursor:pointer; }
    .btn-primary { background:#10b981; color:#fff; }
    .btn-secondary { background:#334155; color:#fff; }
    .page { max-width:960px; margin:24px auto 48px; background:#fff; border:1px solid var(--line); border-radius:14px; padding:36px; box-shadow:0 6px 24px rgba(15,23,42,.06); }
    .header { display:flex; justify-content:space-between; align-items:flex-start; border-bottom:2px solid var(--line); padding-bottom:20px; margin-bottom:24px; gap:20px; }
    .brand { font-size:13px; font-weight:700; color:var(--accent); letter-spacing:.06em; text-transform:uppercase; }
    h1 { margin:6px 0; font-size:24px; }
    .meta-line { color:var(--muted); font-size:13px; word-break:break-all; }
    .score-box { text-align:center; min-width:130px; padding:14px 18px; border-radius:12px; border:2px solid ${color}; background:#fff; }
    .score-val { font-size:38px; font-weight:800; color:${color}; line-height:1; }
    .score-grade { font-size:13px; font-weight:700; margin-top:4px; color:var(--ink); }
    .kpi-grid { display:grid; grid-template-columns:repeat(4,1fr); gap:12px; margin-bottom:28px; }
    .kpi { border:1px solid var(--line); border-radius:10px; padding:14px; background:#f8fafc; }
    .kpi-label { font-size:11px; text-transform:uppercase; color:var(--muted); font-weight:700; }
    .kpi-value { font-size:20px; font-weight:800; margin-top:4px; }
    .kpi-sub { font-size:12px; color:var(--muted); margin-top:2px; }
    h2 { font-size:16px; margin:28px 0 12px; padding-bottom:6px; border-bottom:1px solid var(--line); }
    table { width:100%; border-collapse:collapse; font-size:13px; margin-bottom:16px; }
    th, td { text-align:left; padding:9px 10px; border-bottom:1px solid var(--line); }
    th { background:#f1f5f9; font-size:11px; text-transform:uppercase; color:var(--muted); }
    code { background:#f1f5f9; padding:2px 5px; border-radius:4px; font-size:12px; }
    .issue-card { border:1px solid var(--line); border-left:4px solid #ef4444; border-radius:8px; padding:14px 16px; margin-bottom:12px; page-break-inside:avoid; }
    .issue-head { display:flex; justify-content:space-between; align-items:center; gap:10px; }
    .check-box { font-size:16px; margin-right:6px; color:var(--muted); }
    .pts { font-size:12px; font-weight:700; color:#b91c1c; margin-left:6px; }
    .issue-detail { margin:8px 0 6px; font-size:13px; color:var(--muted); }
    .issue-fix { background:#f8fafc; border-radius:6px; padding:8px 10px; font-size:13px; }
    .ok-box { background:#ecfdf5; border:1px solid #a7f3d0; color:#065f46; padding:14px 16px; border-radius:8px; font-size:14px; }
    .muted { color:var(--muted); text-align:center; padding:14px; }
    .aux { color:var(--muted); font-size:11px; }
    .cta-footer { margin-top:32px; padding:18px 22px; border-radius:10px; background:linear-gradient(135deg,#0f172a,#1e1b4b); color:#fff; display:flex; justify-content:space-between; align-items:center; gap:16px; }
    .cta-footer h3 { margin:0 0 4px; font-size:15px; }
    .cta-footer p { margin:0; font-size:12.5px; color:#cbd5e1; }
    .cta-link { background:#10b981; color:#fff; text-decoration:none; padding:9px 16px; border-radius:8px; font-weight:700; font-size:13px; white-space:nowrap; }
    @media print {
      body { background:#fff; }
      .toolbar { display:none !important; }
      .page { margin:0; border:none; box-shadow:none; padding:12px; }
      .cta-footer { background:#f8fafc !important; color:#0f172a !important; border:1px solid #cbd5e1; }
      .cta-footer p { color:#334155 !important; }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <div><strong>TagPulse Auditor</strong> · Client PDF Audit Report</div>
    <div class="toolbar-actions">
      <button id="tp-print-btn" class="btn btn-primary" type="button">Print / Save as PDF</button>
      <button id="tp-json-btn" class="btn btn-secondary" type="button">Download JSON</button>
    </div>
  </div>
  <main class="page">
    <div class="header">
      <div>
        <div class="brand">TagPulse Tracking &amp; Consent Audit Report</div>
        <h1>${escapeHtml(safeAudit.pageTitle || safeAudit.pageUrl || "Website Audit")}</h1>
        <div class="meta-line"><strong>URL:</strong> ${escapeHtml(safeAudit.pageUrl || "N/A")}</div>
        <div class="meta-line"><strong>Audited At:</strong> ${escapeHtml(safeAudit.auditedAt || "")} · <strong>Privacy:</strong> Local audit (Zero PII collected)</div>
      </div>
      <div class="score-box">
        <div class="score-val">${escapeHtml(safeAudit.healthScore ?? 0)}</div>
        <div class="score-grade">Grade ${escapeHtml(safeAudit.grade || "F")} · /100</div>
      </div>
    </div>

    <section class="kpi-grid">
      <div class="kpi">
        <div class="kpi-label">GA4 Tracking</div>
        <div class="kpi-value">${escapeHtml(ga4.events.length)} events</div>
        <div class="kpi-sub">${escapeHtml(ga4.measurementIds.join(", ") || "None detected")}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Consent Mode v2</div>
        <div class="kpi-value">${consent.eeaCompliant ? "EEA Pass" : "Action Needed"}</div>
        <div class="kpi-sub">${escapeHtml(consent.gcd ? consent.gcd.raw : consent.status)}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Google Tag Manager</div>
        <div class="kpi-value">${escapeHtml(gtm.containers.length)} container(s)</div>
        <div class="kpi-sub">${escapeHtml(gtm.containers.join(", ") || "Direct / None")} · ${escapeHtml(gtm.dataLayerCount ?? 0)} dataLayer pushes</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Meta Pixel</div>
        <div class="kpi-value">${escapeHtml(meta.events.filter((e) => !e.isAuxiliary).length)} events</div>
        <div class="kpi-sub">${escapeHtml(meta.pixelIds.join(", ") || "None detected")}</div>
      </div>
    </section>

    <h2>1. Prioritized Remediation Checklist (${issues.length})</h2>
    ${checklistHtml}

    <h2>2. Google Consent Mode v2 Inspection (EEA / UK Readiness)</h2>
    <p class="meta-line" style="margin-bottom:10px;">
      Raw <code>gcs</code>: <code>${escapeHtml(consent.gcs ? consent.gcs.raw : "missing")}</code> ·
      Raw <code>gcd</code>: <code>${escapeHtml(consent.gcd ? consent.gcd.raw : "missing")}</code> ·
      Status: <strong>${escapeHtml(consent.status || "missing")}</strong>
    </p>
    <table>
      <thead><tr><th>Consent Signal</th><th>Effective</th><th>Default</th><th>Update</th><th>Decoded State</th></tr></thead>
      <tbody>${consentRows}</tbody>
    </table>

    <h2>3. GA4 Event Beacons (${ga4.events.length})</h2>
    <table>
      <thead><tr><th>Measurement ID</th><th>Event</th><th>Consent (gcs / gcd)</th><th>Value / Currency</th><th>Transaction ID</th></tr></thead>
      <tbody>${ga4Rows}</tbody>
    </table>

    <h2>4. Meta Pixel Beacons (${meta.events.length})</h2>
    <table>
      <thead><tr><th>Pixel ID</th><th>Event</th><th>Value</th><th>Currency</th><th>Event ID (CAPI)</th></tr></thead>
      <tbody>${metaRows}</tbody>
    </table>

    <div class="cta-footer">
      <div>
        <h3>Audited by TagPulse — Prevent Silent Tracking Outages 24/7</h3>
        <p>Theme updates and CMP changes break GA4 &amp; Consent Mode v2 on weekends. Self-host the MIT Playwright Monitor or request managed B2B analytics QA setup via VeriStack Studio.</p>
      </div>
      <a class="cta-link" href="${escapeHtml(monitorUrl)}" target="_blank" rel="noopener noreferrer">Set Up 24/7 Monitoring →</a>
    </div>
  </main>
</body>
</html>`;
}
