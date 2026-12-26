/**
 * TagPulse Auditor — Manifest V3 Background Service Worker
 *
 * Privacy guarantee (Zero PII):
 * - Observes only scoped tracking collector requests (GA4, GTM, Meta Pixel, TikTok Pixel).
 * - Stores parsed, sanitized hit metadata strictly in ephemeral `chrome.storage.session`
 *   (in-memory only, automatically wiped when browser closes; never transmitted off-device).
 *
 * Concurrency guarantee:
 * - All per-tab storage reads/writes/clears are serialized via `enqueueTabOp(tabId, fn)` so
 *   simultaneous beacons (GA4 sendBeacon + GTM + Meta Pixel in the same millisecond) never
 *   overwrite each other in `chrome.storage.session`.
 */

import { parseTrackingRequest, auditPageSession } from "./core/parsers.js";

const STORAGE_PREFIX = "tp_tab_";
const MAX_REQUESTS_PER_TAB = 200;

/** @type {Map<number, Promise<unknown>>} */
const tabQueues = new Map();

function tabStorageKey(tabId) {
  return `${STORAGE_PREFIX}${tabId}`;
}

/**
 * Serialize async operations per tabId to prevent read-modify-write race conditions.
 */
export function enqueueTabOp(tabId, fn) {
  const prev = tabQueues.get(tabId) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(() => fn());
  tabQueues.set(tabId, next);
  // Clean up reference once the tail settles so idle tabs do not retain promises
  next.finally(() => {
    if (tabQueues.get(tabId) === next) {
      tabQueues.delete(tabId);
    }
  });
  return next;
}

function decodeRequestBody(requestBody) {
  if (!requestBody) return "";
  if (requestBody.formData && typeof requestBody.formData === "object") {
    const params = new URLSearchParams();
    for (const [k, values] of Object.entries(requestBody.formData)) {
      if (Array.isArray(values)) {
        for (const v of values) params.append(k, String(v));
      }
    }
    return params.toString();
  }
  if (Array.isArray(requestBody.raw) && requestBody.raw.length > 0) {
    try {
      const decoder = new TextDecoder("utf-8");
      return requestBody.raw
        .map((chunk) => (chunk.bytes ? decoder.decode(chunk.bytes) : ""))
        .join("");
    } catch {
      return "";
    }
  }
  return "";
}

async function getTabBuffer(tabId) {
  const key = tabStorageKey(tabId);
  const data = await chrome.storage.session.get(key);
  return Array.isArray(data[key]) ? data[key] : [];
}

async function saveTabBuffer(tabId, records) {
  const key = tabStorageKey(tabId);
  const trimmed = records.slice(-MAX_REQUESTS_PER_TAB);
  await chrome.storage.session.set({ [key]: trimmed });
  return trimmed;
}

async function updateTabBadge(tabId, requests) {
  if (tabId < 0) return;
  try {
    if (!requests || requests.length === 0) {
      await chrome.action.setBadgeText({ tabId, text: "" });
      return;
    }
    const audit = auditPageSession({ requests });
    const score = audit.healthScore;
    const color =
      score >= 90 ? "#10b981" : score >= 75 ? "#0ea5e9" : score >= 50 ? "#f59e0b" : "#ef4444";
    await chrome.action.setBadgeText({ tabId, text: String(score) });
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
  } catch {
    // Tab may have closed before badge update completed
  }
}

const hasChrome = typeof chrome !== "undefined";

// Track collector network requests in real time (GET + POST payloads), serialized per tabId
if (hasChrome && chrome.webRequest && chrome.webRequest.onBeforeRequest) {
  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (details.tabId < 0) return;
      const body = decodeRequestBody(details.requestBody);
      const timestamp = Date.now();
      const parsed = parseTrackingRequest(details.url, details.method, body, timestamp);
      if (parsed.length === 0) return;

      enqueueTabOp(details.tabId, async () => {
        const buf = await getTabBuffer(details.tabId);
        buf.push({
          url: details.url,
          method: details.method || "GET",
          body,
          timestamp,
        });
        const updated = await saveTabBuffer(details.tabId, buf);
        await updateTabBadge(details.tabId, updated);
      }).catch(() => {});
    },
    {
      urls: [
        "https://*.google-analytics.com/*",
        "https://*.analytics.google.com/*",
        "https://*.googletagmanager.com/*",
        "https://*.doubleclick.net/*",
        "https://*.facebook.com/tr*",
        "https://connect.facebook.net/*",
        "https://analytics.tiktok.com/*",
      ],
    },
    ["requestBody"]
  );
}

// Clear ephemeral tab buffer when tab starts loading a fresh navigation or closes
if (hasChrome && chrome.tabs && chrome.tabs.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === "loading") {
      enqueueTabOp(tabId, async () => {
        await chrome.storage.session.remove(tabStorageKey(tabId));
        await updateTabBadge(tabId, []);
      }).catch(() => {});
    }
  });
}

if (hasChrome && chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    enqueueTabOp(tabId, async () => {
      await chrome.storage.session.remove(tabStorageKey(tabId));
    }).catch(() => {});
  });
}

// Message handler for Popup & Report pages
if (hasChrome && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== "string") return false;

    if (msg.type === "GET_TAB_REQUESTS") {
      enqueueTabOp(msg.tabId, () => getTabBuffer(msg.tabId))
        .then((requests) => sendResponse({ ok: true, requests }))
        .catch((err) => sendResponse({ ok: false, error: String(err), requests: [] }));
      return true;
    }

    if (msg.type === "CLEAR_TAB_REQUESTS") {
      enqueueTabOp(msg.tabId, async () => {
        await chrome.storage.session.remove(tabStorageKey(msg.tabId));
        await updateTabBadge(msg.tabId, []);
      })
        .then(() => sendResponse({ ok: true }))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }

    if (msg.type === "OPEN_REPORT") {
      chrome.storage.session
        .set({ tp_latest_report: msg.audit })
        .then(() => chrome.tabs.create({ url: chrome.runtime.getURL("report.html") }))
        .then(() => sendResponse({ ok: true }))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }

    return false;
  });
}
