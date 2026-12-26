const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

let monitorsCache = [];

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`HTTP ${res.status}: ${txt}`);
  }
  return res.json();
}

function scoreBadge(run) {
  if (!run) return `<span class="badge badge-pending">Not Run</span>`;
  const cls = run.status === "passed" ? "badge-pass" : "badge-fail";
  return `<span class="badge ${cls}">${esc(run.status)} · ${esc(run.health_score)}/100 (${esc(run.grade)})</span>`;
}

function renderKpis(monitors) {
  document.getElementById("kpi-total").textContent = String(monitors.length);
  const withRuns = monitors.filter((m) => m.latest_run);
  const passing = withRuns.filter((m) => m.latest_run.status === "passed").length;
  const failing = withRuns.filter((m) => m.latest_run.status !== "passed").length;
  const avg = withRuns.length
    ? Math.round(withRuns.reduce((s, m) => s + Number(m.latest_run.health_score || 0), 0) / withRuns.length)
    : "--";
  document.getElementById("kpi-passing").textContent = String(passing);
  document.getElementById("kpi-failing").textContent = String(failing);
  document.getElementById("kpi-avg").textContent = avg === "--" ? "--" : `${avg}/100`;
}

function renderMonitors(monitors) {
  monitorsCache = monitors;
  renderKpis(monitors);
  const root = document.getElementById("monitors-list");
  if (!monitors.length) {
    root.innerHTML = `<div class="empty">No monitors configured yet. Click <strong>+ Add Monitor</strong> to start 24/7 Playwright tracking verification.</div>`;
    return;
  }

  root.innerHTML = monitors
    .map((m) => {
      const r = m.latest_run;
      const consentBadge = r
        ? r.consent_eea_compliant
          ? `<span class="badge badge-pass">Consent v2: PASS</span>`
          : `<span class="badge badge-warn">Consent v2: ${esc(r.consent_status || "missing")}</span>`
        : "";
      return `
      <div class="monitor-card">
        <div class="monitor-main">
          <div class="monitor-title">
            <span>${esc(m.name)}</span>
            ${scoreBadge(r)}
            ${consentBadge}
          </div>
          <div class="monitor-url">${esc(m.url)}</div>
          <div class="monitor-meta">
            <span>Interval: every ${esc(m.schedule_interval_minutes)}m</span>
            <span>Min Score: ${esc(m.assertions.min_health_score)}</span>
            <span>Webhook: ${m.webhook_url ? esc(m.webhook_format) + " configured" : "none"}</span>
            ${r ? `<span>Last check: ${esc(r.finished_at.slice(0, 19).replace("T", " "))} UTC (${esc(r.duration_ms)}ms)</span>` : ""}
          </div>
        </div>
        <div class="monitor-actions">
          <button class="btn btn-emerald" data-action="run" data-id="${m.id}" type="button">▶ Run Now</button>
          <button class="btn btn-ghost" data-action="history" data-id="${m.id}" type="button">History &amp; Diff</button>
          <button class="btn btn-ghost" data-action="edit" data-id="${m.id}" type="button">Edit</button>
          <button class="btn btn-danger" data-action="delete" data-id="${m.id}" type="button">Delete</button>
        </div>
      </div>`;
    })
    .join("");
}

async function loadMonitors() {
  const monitors = await api("/api/monitors");
  renderMonitors(monitors);
}

function openMonitorModal(monitor = null) {
  document.getElementById("modal-title").textContent = monitor ? `Edit Monitor #${monitor.id}` : "New Monitor";
  document.getElementById("m-id").value = monitor ? monitor.id : "";
  document.getElementById("m-name").value = monitor ? monitor.name : "";
  document.getElementById("m-url").value = monitor ? monitor.url : "";
  document.getElementById("m-interval").value = monitor ? monitor.schedule_interval_minutes : 1440;
  document.getElementById("m-webhook").value = monitor ? monitor.webhook_url : "";
  document.getElementById("m-webhook-format").value = monitor ? monitor.webhook_format : "auto";
  document.getElementById("m-consent-sel").value = monitor ? monitor.consent_click_selector : "";

  const a = (monitor && monitor.assertions) || {};
  document.getElementById("m-min-score").value = a.min_health_score ?? 80;
  document.getElementById("m-ga4-id").value = a.expected_ga4_id || "";
  document.getElementById("a-ga4-pv").checked = a.require_ga4_pageview ?? true;
  document.getElementById("a-no-dup-ga4").checked = a.no_duplicate_ga4_pageview ?? true;
  document.getElementById("a-consent-v2").checked = a.require_consent_mode_v2 ?? true;
  document.getElementById("a-eea-denied").checked = a.require_consent_default_denied ?? false;
  document.getElementById("a-meta-pv").checked = a.require_meta_pixel ?? false;
  document.getElementById("a-no-dup-meta").checked = a.no_duplicate_meta_pixel ?? true;

  document.getElementById("monitor-modal").classList.remove("hidden");
}

function renderRunDetailHtml(run, alerts = []) {
  const audit = run.audit || {};
  const consent = audit.consent || {};
  const signals = consent.signals || {};
  const diff = run.diff || {};
  const assertions = (run.assertions && run.assertions.results) || [];
  const issues = audit.issues || [];

  const signalRows = ["ad_storage", "analytics_storage", "ad_user_data", "ad_personalization"]
    .map((sig) => {
      const info = signals[sig];
      return `<tr><td><code>${sig}</code></td><td><strong>${esc(info ? info.effective : "not_set")}</strong></td><td>${esc(info ? info.default : "—")}</td><td>${esc(info ? info.update : "—")}</td><td>${esc(info ? info.label : "Missing gcd")}</td></tr>`;
    })
    .join("");

  const assertRows = assertions
    .map(
      (r) =>
        `<tr><td><code>${esc(r.rule)}</code></td><td><span class="badge ${r.passed ? "badge-pass" : "badge-fail"}">${r.passed ? "PASS" : "FAIL"}</span></td><td>${esc(r.message)}</td></tr>`
    )
    .join("");

  const issueHtml = issues.length
    ? issues
        .map(
          (i) =>
            `<div style="border-left:4px solid #ef4444;padding:8px 10px;background:#fef2f2;margin-bottom:8px;border-radius:6px;">
              <strong>[${esc(i.severity.toUpperCase())}] ${esc(i.title)} (-${esc(i.points)})</strong>
              <div style="font-size:12.5px;color:#475569;margin-top:3px;">${esc(i.detail)}</div>
              <div style="font-size:12.5px;margin-top:4px;"><em>Fix:</em> ${esc(i.remediation)}</div>
            </div>`
        )
        .join("")
    : `<div style="padding:10px;background:#ecfdf5;border-radius:8px;color:#065f46;">No tracking issues detected.</div>`;

  const diffBanner = diff.has_previous
    ? `<div style="padding:10px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;margin-bottom:14px;">
        <strong>Diff vs Previous Run (#${esc(diff.previous_run_id)}):</strong>
        Score Delta: <strong>${diff.score_delta >= 0 ? "+" : ""}${esc(diff.score_delta)}</strong> ·
        New Issues: <code>${esc((diff.new_issues || []).join(", ") || "none")}</code> ·
        Resolved: <code>${esc((diff.resolved_issues || []).join(", ") || "none")}</code>
      </div>`
    : "";

  const alertSection = alerts.length
    ? `<h4>Webhook Alert Payloads (${alerts.length})</h4>
       <pre class="code-block">${esc(JSON.stringify(alerts[0], null, 2))}</pre>`
    : "";

  return `
    <div style="display:flex;gap:10px;align-items:center;margin-bottom:12px;flex-wrap:wrap;">
      ${scoreBadge(run)}
      <span>Duration: <strong>${esc(run.duration_ms)}ms</strong></span>
      <span>GA4 Events: <strong>${esc((audit.ga4 && audit.ga4.events.length) || 0)}</strong></span>
      <span>GTM: <strong>${esc((audit.gtm && audit.gtm.containers.join(", ")) || "none")}</strong></span>
      <span>Meta Events: <strong>${esc((audit.meta && audit.meta.events.length) || 0)}</strong></span>
    </div>
    ${diffBanner}
    <h4>Assertions (${assertions.length})</h4>
    <table class="detail-table"><thead><tr><th>Rule</th><th>Result</th><th>Message</th></tr></thead><tbody>${assertRows}</tbody></table>
    <h4>Consent Mode v2 (raw gcd: <code>${esc(consent.gcd ? consent.gcd.raw : "missing")}</code>, gcs: <code>${esc(consent.gcs ? consent.gcs.raw : "missing")}</code>)</h4>
    <table class="detail-table"><thead><tr><th>Signal</th><th>Effective</th><th>Default</th><th>Update</th><th>State</th></tr></thead><tbody>${signalRows}</tbody></table>
    <h4>Issues &amp; Fixes (${issues.length})</h4>
    ${issueHtml}
    ${alertSection}
  `;
}

async function openHistoryModal(monitorId) {
  const monitor = monitorsCache.find((m) => m.id === monitorId);
  document.getElementById("detail-title").textContent = `History & Diagnostics — ${monitor ? monitor.name : "#" + monitorId}`;
  const body = document.getElementById("detail-body");
  body.innerHTML = `<div class="empty">Loading run history...</div>`;
  document.getElementById("detail-modal").classList.remove("hidden");

  const runs = await api(`/api/monitors/${monitorId}/runs?limit=15`);
  if (!runs.length) {
    body.innerHTML = `<div class="empty">No runs yet. Click <strong>Run Now</strong> to execute a Playwright audit.</div>`;
    return;
  }

  const latestFull = await api(`/api/runs/${runs[0].id}`);
  const historyRows = runs
    .map(
      (r) =>
        `<tr>
          <td>#${r.id}</td>
          <td>${scoreBadge(r)}</td>
          <td>${esc(r.diff && r.diff.has_previous ? (r.diff.score_delta >= 0 ? "+" : "") + r.diff.score_delta : "—")}</td>
          <td>${esc(r.duration_ms)}ms</td>
          <td>${esc(r.finished_at.slice(0, 19).replace("T", " "))}</td>
          <td><button class="btn btn-ghost" data-view-run="${r.id}" type="button">Inspect</button></td>
        </tr>`
    )
    .join("");

  body.innerHTML = `
    <h4>Recent Runs</h4>
    <table class="detail-table">
      <thead><tr><th>ID</th><th>Status &amp; Score</th><th>Delta</th><th>Duration</th><th>Finished (UTC)</th><th></th></tr></thead>
      <tbody>${historyRows}</tbody>
    </table>
    <div id="run-inspector">${renderRunDetailHtml(latestFull, latestFull.alerts || [])}</div>
  `;

  body.querySelectorAll("[data-view-run]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const full = await api(`/api/runs/${btn.dataset.viewRun}`);
      document.getElementById("run-inspector").innerHTML = renderRunDetailHtml(full, full.alerts || []);
    });
  });
}

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("btn-new-monitor").addEventListener("click", () => openMonitorModal(null));
  document.getElementById("btn-refresh").addEventListener("click", loadMonitors);
  document.getElementById("btn-close-modal").addEventListener("click", () => document.getElementById("monitor-modal").classList.add("hidden"));
  document.getElementById("btn-cancel-modal").addEventListener("click", () => document.getElementById("monitor-modal").classList.add("hidden"));
  document.getElementById("btn-close-detail").addEventListener("click", () => document.getElementById("detail-modal").classList.add("hidden"));

  document.getElementById("monitor-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("m-id").value;
    const payload = {
      name: document.getElementById("m-name").value.trim(),
      url: document.getElementById("m-url").value.trim(),
      schedule_interval_minutes: Number(document.getElementById("m-interval").value || 1440),
      webhook_url: document.getElementById("m-webhook").value.trim(),
      webhook_format: document.getElementById("m-webhook-format").value,
      consent_click_selector: document.getElementById("m-consent-sel").value.trim(),
      assertions: {
        require_ga4_pageview: document.getElementById("a-ga4-pv").checked,
        expected_ga4_id: document.getElementById("m-ga4-id").value.trim() || null,
        no_duplicate_ga4_pageview: document.getElementById("a-no-dup-ga4").checked,
        require_consent_mode_v2: document.getElementById("a-consent-v2").checked,
        require_consent_default_denied: document.getElementById("a-eea-denied").checked,
        require_meta_pixel: document.getElementById("a-meta-pv").checked,
        no_duplicate_meta_pixel: document.getElementById("a-no-dup-meta").checked,
        require_meta_revenue_params: true,
        min_health_score: Number(document.getElementById("m-min-score").value || 80),
      },
    };
    if (id) {
      await api(`/api/monitors/${id}`, { method: "PUT", body: JSON.stringify(payload) });
    } else {
      await api("/api/monitors", { method: "POST", body: JSON.stringify(payload) });
    }
    document.getElementById("monitor-modal").classList.add("hidden");
    await loadMonitors();
  });

  document.getElementById("monitors-list").addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const action = btn.dataset.action;

    if (action === "run") {
      btn.disabled = true;
      btn.textContent = "Running Playwright...";
      try {
        await api(`/api/monitors/${id}/run`, { method: "POST" });
        await loadMonitors();
        await openHistoryModal(id);
      } catch (err) {
        alert(`Run failed: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = "▶ Run Now";
      }
    } else if (action === "history") {
      await openHistoryModal(id);
    } else if (action === "edit") {
      openMonitorModal(monitorsCache.find((m) => m.id === id));
    } else if (action === "delete") {
      if (confirm("Delete this monitor and its run history?")) {
        await api(`/api/monitors/${id}`, { method: "DELETE" });
        await loadMonitors();
      }
    }
  });

  document.getElementById("instant-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("btn-instant-run");
    const box = document.getElementById("instant-result");
    btn.disabled = true;
    btn.textContent = "Launching Chromium...";
    box.classList.remove("hidden");
    box.innerHTML = "Running live Playwright audit...";
    try {
      const res = await api("/api/audit/instant", {
        method: "POST",
        body: JSON.stringify({
          url: document.getElementById("instant-url").value.trim(),
          consent_click_selector: document.getElementById("instant-selector").value.trim(),
        }),
      });
      box.innerHTML = renderRunDetailHtml(
        {
          status: res.assertions.all_passed ? "passed" : "failed",
          health_score: res.audit.healthScore,
          grade: res.audit.grade,
          duration_ms: res.duration_ms,
          audit: res.audit,
          assertions: res.assertions,
          diff: { has_previous: false },
        },
        []
      );
    } catch (err) {
      box.innerHTML = `<span class="text-red">Audit failed: ${esc(err.message)}</span>`;
    } finally {
      btn.disabled = false;
      btn.textContent = "Run Instant Audit";
    }
  });

  loadMonitors();
});
