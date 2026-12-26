import { generateAuditReportHtml } from "./core/report.js";
import { auditPageSession } from "./core/parsers.js";

async function loadAndRender() {
  let audit = null;
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.session) {
    const res = await chrome.storage.session.get("tp_latest_report");
    audit = res.tp_latest_report || null;
  }

  if (!audit) {
    // Provide clean empty-state report if opened directly without session payload
    audit = auditPageSession({
      pageUrl: "",
      pageTitle: "No session report loaded yet",
      requests: [],
    });
  }

  const html = generateAuditReportHtml(audit);
  const parser = new DOMParser();
  const parsed = parser.parseFromString(html, "text/html");

  document.title = parsed.title;
  document.head.innerHTML = parsed.head.innerHTML;
  document.body.innerHTML = parsed.body.innerHTML;

  const printBtn = document.getElementById("tp-print-btn");
  if (printBtn) {
    printBtn.addEventListener("click", () => window.print());
  }

  const jsonBtn = document.getElementById("tp-json-btn");
  if (jsonBtn) {
    jsonBtn.addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(audit, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `tagpulse-audit-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });
  }
}

document.addEventListener("DOMContentLoaded", loadAndRender);
