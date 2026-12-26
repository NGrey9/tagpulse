/**
 * TagPulse Core Tracking Parsers & Audit Engine
 * Pure ES module (zero browser/DOM dependencies) — shared by Chrome Extension & Node unit tests.
 *
 * Covers:
 * - GA4 Measurement Protocol v2 (GET + multi-line batched POST `/g/collect`)
 * - Google Consent Mode v2 (`gcs` + `gcd` exact state decoding & EEA/UK compliance check)
 * - Google Tag Manager (`GTM-*` containers + sanitized `dataLayer` inspection)
 * - Meta Pixel (`facebook.com/tr` GET/POST beacons, duplicate & revenue parameter checks)
 * - Deterministic Health Score (0-100) with actionable remediation checklist
 */

export const CONSENT_SIGNALS = [
  "ad_storage",
  "analytics_storage",
  "ad_user_data",
  "ad_personalization",
];

/**
 * Google Consent Mode v2 `gcd` single-letter state encoding (gtag.js spec).
 * Encoding maps (defaultState, updateState) across 9 valid letters:
 * l: unset/unset, m: unset/denied, n: unset/granted,
 * p: denied/unset, q: denied/denied, r: denied/granted,
 * t: granted/unset, u: granted/denied, v: granted/granted
 */
export const GCD_CODE_MAP = Object.freeze({
  l: { default: "not_set", update: "not_set", effective: "not_set", label: "Not Set (Unconfigured)" },
  m: { default: "not_set", update: "denied", effective: "denied", label: "Denied (Missing Default)" },
  n: { default: "not_set", update: "granted", effective: "granted", label: "Granted (Missing Default)" },
  p: { default: "denied", update: "not_set", effective: "denied", label: "Denied by Default" },
  q: { default: "denied", update: "denied", effective: "denied", label: "Denied (Default + Update)" },
  r: { default: "denied", update: "granted", effective: "granted", label: "Denied Default -> Granted" },
  t: { default: "granted", update: "not_set", effective: "granted", label: "Granted by Default" },
  u: { default: "granted", update: "denied", effective: "denied", label: "Granted Default -> Denied" },
  v: { default: "granted", update: "granted", effective: "granted", label: "Granted (Default + Update)" },
  e: { default: "unknown", update: "unknown", effective: "unknown", label: "Unknown / Error" },
});

export const META_STANDARD_EVENTS = new Set([
  "PageView",
  "ViewContent",
  "Search",
  "AddToCart",
  "AddToWishlist",
  "InitiateCheckout",
  "AddPaymentInfo",
  "Purchase",
  "Lead",
  "CompleteRegistration",
  "Contact",
  "CustomizeProduct",
  "Donate",
  "FindLocation",
  "Schedule",
  "StartTrial",
  "SubmitApplication",
  "Subscribe",
]);

export const META_REVENUE_EVENTS = new Set([
  "Purchase",
  "AddToCart",
  "InitiateCheckout",
]);

export const META_AUXILIARY_EVENTS = new Set([
  "Microdata",
  "SubscribedButtonClick",
  "AutomaticMatching",
]);

export const GA4_ECOMMERCE_REVENUE_EVENTS = new Set([
  "purchase",
  "add_to_cart",
  "begin_checkout",
]);

const PII_KEY_PATTERN = /(email|e-mail|phone|tel|mobile|password|passwd|pwd|secret|token|jwt|auth|ssn|credit|card|cvv|address|street|first_?name|last_?name|full_?name|user_?name|dob|birth)/i;
const EMAIL_VALUE_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Safely parse a URL string. Returns null on invalid URL.
 */
function safeParseUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

/**
 * Parse URL-encoded query string into a plain object (last key wins for simple keys).
 */
function parseFormParams(raw) {
  const out = {};
  if (!raw || typeof raw !== "string") return out;
  const sp = new URLSearchParams(raw.trim());
  for (const [k, v] of sp.entries()) {
    out[k] = v;
  }
  return out;
}

/**
 * Decode Google Consent Mode `gcs` parameter (e.g., G100, G110, G101, G111).
 */
export function decodeGcs(gcs) {
  if (!gcs || typeof gcs !== "string") {
    return {
      raw: null,
      valid: false,
      ad_storage: "not_set",
      analytics_storage: "not_set",
      summary: "Missing gcs parameter",
    };
  }
  const trimmed = gcs.trim();
  const match = /^G1([01-])([01-])$/.exec(trimmed);
  if (!match) {
    return {
      raw: trimmed,
      valid: false,
      ad_storage: "unknown",
      analytics_storage: "unknown",
      summary: `Malformed gcs value (${trimmed})`,
    };
  }
  const mapDigit = (d) => (d === "1" ? "granted" : d === "0" ? "denied" : "not_set");
  const adStorage = mapDigit(match[1]);
  const analyticsStorage = mapDigit(match[2]);
  return {
    raw: trimmed,
    valid: true,
    ad_storage: adStorage,
    analytics_storage: analyticsStorage,
    summary: `ad_storage=${adStorage}, analytics_storage=${analyticsStorage}`,
  };
}

/**
 * Decode Google Consent Mode v2 `gcd` parameter (e.g., 13p3p3p3p5, 13r3r3r3r5, 11l1l1l1l5, 13q3p3q3q5l1).
 */
export function decodeGcd(gcd) {
  if (!gcd || typeof gcd !== "string") {
    return {
      raw: null,
      valid: false,
      version: null,
      signals: null,
      v2SignalsConfigured: false,
      anyDefaultGranted: false,
      anyMissingDefault: false,
      allNotSet: false,
      summary: "Missing gcd parameter (Consent Mode v2 not active)",
    };
  }
  const trimmed = gcd.trim();
  // Format: 1<digit><c1><digit><c2><digit><c3><digit><c4><trailing...>
  const match = /^1([0-9])([a-z])[0-9]([a-z])[0-9]([a-z])[0-9]([a-z])[0-9].*$/i.exec(trimmed);
  if (!match) {
    return {
      raw: trimmed,
      valid: false,
      version: null,
      signals: null,
      v2SignalsConfigured: false,
      anyDefaultGranted: false,
      anyMissingDefault: false,
      allNotSet: false,
      summary: `Malformed gcd value (${trimmed})`,
    };
  }

  const codes = [
    match[2].toLowerCase(),
    match[3].toLowerCase(),
    match[4].toLowerCase(),
    match[5].toLowerCase(),
  ];

  const signals = {};
  for (let i = 0; i < CONSENT_SIGNALS.length; i += 1) {
    const signalName = CONSENT_SIGNALS[i];
    const code = codes[i];
    const info = GCD_CODE_MAP[code] || {
      default: "unknown",
      update: "unknown",
      effective: "unknown",
      label: `Unknown (${code})`,
    };
    signals[signalName] = { code, ...info };
  }

  const allNotSet = CONSENT_SIGNALS.every((s) => signals[s].effective === "not_set");
  const v2SignalsConfigured =
    signals.ad_user_data.effective !== "not_set" &&
    signals.ad_personalization.effective !== "not_set" &&
    signals.ad_storage.effective !== "not_set" &&
    signals.analytics_storage.effective !== "not_set";

  const adRelatedSignals = ["ad_storage", "ad_user_data", "ad_personalization"];
  const anyDefaultGranted = adRelatedSignals.some((s) => signals[s].default === "granted");
  const anyMissingDefault = CONSENT_SIGNALS.some(
    (s) => signals[s].default === "not_set" && signals[s].update !== "not_set"
  );

  return {
    raw: trimmed,
    valid: true,
    version: "v2",
    signals,
    v2SignalsConfigured,
    anyDefaultGranted,
    anyMissingDefault,
    allNotSet,
    summary: CONSENT_SIGNALS.map((s) => `${s}=${signals[s].effective}(${signals[s].code})`).join(", "),
  };
}

/**
 * Determine if URL is a GA4 or Universal Analytics collect endpoint.
 * Supports standard Google domains AND Server-Side GTM custom domains using `/g/collect?v=2&tid=G-...`.
 */
export function isGaCollectUrl(rawUrl) {
  const u = safeParseUrl(rawUrl);
  if (!u) return false;
  const host = u.hostname.toLowerCase();
  const path = u.pathname.toLowerCase();

  const isGoogleAnalyticsHost =
    host.endsWith("google-analytics.com") ||
    host.endsWith("analytics.google.com") ||
    host.endsWith("doubleclick.net");

  if (isGoogleAnalyticsHost && (path.includes("/g/collect") || path.endsWith("/collect") || path.includes("/j/collect"))) {
    return true;
  }

  // Server-Side GTM or local mock endpoint serving `/g/collect` with GA4 parameters
  if (path.endsWith("/g/collect") && (u.searchParams.get("v") === "2" || /^G-[A-Z0-9]+$/i.test(u.searchParams.get("tid") || ""))) {
    return true;
  }

  return false;
}

/**
 * Parse a GA4 (or legacy UA) collect request.
 * Returns an array of parsed hit objects (1 per event in a multi-line POST batch).
 */
export function parseGa4Request(rawUrl, body = "", timestamp = Date.now()) {
  const u = safeParseUrl(rawUrl);
  if (!u || !isGaCollectUrl(rawUrl)) return [];

  const baseParams = {};
  for (const [k, v] of u.searchParams.entries()) {
    baseParams[k] = v;
  }

  // GA4 supports newline-delimited event batches in POST body
  const lines =
    typeof body === "string" && body.trim().length > 0
      ? body
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      : [""];

  const hits = [];
  for (const line of lines) {
    const lineParams = line ? parseFormParams(line) : {};
    const params = { ...baseParams, ...lineParams };

    const tid = params.tid || "";
    const version = params.v || (tid.toUpperCase().startsWith("G-") ? "2" : tid.toUpperCase().startsWith("UA-") ? "1" : "unknown");
    const isLegacyUa = version === "1" || tid.toUpperCase().startsWith("UA-");
    const eventName = isLegacyUa ? params.t || "pageview" : params.en || "(unknown)";

    // Collect key event parameters (ep.* and epn.*) & ecommerce metadata
    const eventParams = {};
    const items = [];
    for (const [k, v] of Object.entries(params)) {
      if (k.startsWith("ep.")) {
        const cleanKey = k.slice(3);
        eventParams[cleanKey] = PII_KEY_PATTERN.test(cleanKey) || EMAIL_VALUE_PATTERN.test(v) ? "[REDACTED]" : v;
      } else if (k.startsWith("epn.")) {
        const cleanKey = k.slice(4);
        const num = Number(v);
        eventParams[cleanKey] = Number.isFinite(num) ? num : v;
      } else if (/^pr\d+$/.test(k)) {
        items.push(v);
      }
    }

    const currency = params.cu || eventParams.currency || null;
    const rawValue = eventParams.value ?? params.value ?? null;
    const numericValue = rawValue !== null && rawValue !== "" && Number.isFinite(Number(rawValue)) ? Number(rawValue) : null;
    const transactionId = eventParams.transaction_id || params.ti || null;

    hits.push({
      platform: isLegacyUa ? "ua_legacy" : "ga4",
      measurementId: tid || null,
      version,
      eventName,
      currency,
      value: numericValue,
      transactionId,
      itemsCount: items.length,
      gcs: params.gcs || null,
      gcd: params.gcd || null,
      gcsDecoded: params.gcs ? decodeGcs(params.gcs) : null,
      gcdDecoded: params.gcd ? decodeGcd(params.gcd) : null,
      npa: params.npa ?? null,
      dma: params.dma ?? null,
      debugMode: params._dbg === "1",
      pageLocation: params.dl || null,
      sessionId: params.sid || null,
      eventParams,
      timestamp,
      url: rawUrl,
    });
  }

  return hits;
}

/**
 * Parse Google Tag Manager (`gtm.js`) or direct `gtag/js` container script requests.
 */
export function parseGtmRequest(rawUrl, timestamp = Date.now()) {
  const u = safeParseUrl(rawUrl);
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  const path = u.pathname.toLowerCase();
  const id = u.searchParams.get("id") || "";

  const isGtmPath = path.endsWith("/gtm.js") || path.endsWith("/gtag/js");
  if (!isGtmPath) return null;

  const isGtmContainer = /^GTM-[A-Z0-9]+$/i.test(id);
  const isGtagId = /^(G|AW|GT|DC)-[A-Z0-9]+$/i.test(id);
  if (!isGtmContainer && !isGtagId) return null;

  const isGoogleHost = host.endsWith("googletagmanager.com");
  return {
    platform: isGtmContainer ? "gtm" : "gtag",
    containerId: id.toUpperCase(),
    isServerSideOrCustomHost: !isGoogleHost,
    timestamp,
    url: rawUrl,
  };
}

/**
 * Determine if URL is a Meta Pixel tracking endpoint (`facebook.com/tr` or mock `/tr?id=...&ev=...`).
 */
export function isMetaPixelUrl(rawUrl) {
  const u = safeParseUrl(rawUrl);
  if (!u) return false;
  const host = u.hostname.toLowerCase();
  const path = u.pathname.toLowerCase();

  if ((host === "facebook.com" || host.endsWith(".facebook.com")) && (path === "/tr" || path === "/tr/")) {
    return true;
  }
  // Support local fixture/proxy endpoints matching `/tr` with numeric `id` and `ev`
  if ((path === "/tr" || path === "/tr/") && /^\d{5,20}$/.test(u.searchParams.get("id") || "") && u.searchParams.has("ev")) {
    return true;
  }
  return false;
}

/**
 * Parse Meta Pixel (`facebook.com/tr`) GET or POST beacon.
 */
export function parseMetaPixelRequest(rawUrl, body = "", timestamp = Date.now()) {
  const u = safeParseUrl(rawUrl);
  if (!u || !isMetaPixelUrl(rawUrl)) return null;

  const params = {};
  for (const [k, v] of u.searchParams.entries()) {
    params[k] = v;
  }
  if (typeof body === "string" && body.trim().length > 0) {
    Object.assign(params, parseFormParams(body));
  }

  const pixelId = params.id || null;
  const eventName = params.ev || "(unknown)";
  const eventId = params.eid || null;

  const customData = {};
  for (const [k, v] of Object.entries(params)) {
    const cdMatch = /^cd\[(.+)\]$/.exec(k);
    if (cdMatch) {
      const cdKey = cdMatch[1];
      customData[cdKey] = PII_KEY_PATTERN.test(cdKey) || EMAIL_VALUE_PATTERN.test(v) ? "[REDACTED]" : v;
    }
  }

  const rawVal = customData.value ?? params.value ?? null;
  const numericValue = rawVal !== null && rawVal !== "" && Number.isFinite(Number(rawVal)) ? Number(rawVal) : null;
  const currency = customData.currency || params.currency || null;

  const isAuxiliary = META_AUXILIARY_EVENTS.has(eventName);
  const isStandard = META_STANDARD_EVENTS.has(eventName);

  return {
    platform: "meta_pixel",
    pixelId,
    eventName,
    eventId,
    isStandard,
    isAuxiliary,
    value: numericValue,
    currency: currency ? String(currency).toUpperCase() : null,
    customData,
    dataProcessingOptions: params.dpo || null,
    timestamp,
    url: rawUrl,
  };
}

/**
 * Unified request router returning an array of parsed tracking records.
 */
export function parseTrackingRequest(rawUrl, method = "GET", body = "", timestamp = Date.now()) {
  const gaHits = parseGa4Request(rawUrl, body, timestamp);
  if (gaHits.length > 0) return gaHits;

  const gtmHit = parseGtmRequest(rawUrl, timestamp);
  if (gtmHit) return [gtmHit];

  const metaHit = parseMetaPixelRequest(rawUrl, body, timestamp);
  if (metaHit) return [metaHit];

  return [];
}

/**
 * Deeply sanitize dataLayer entries to guarantee Zero PII exposure in UI & exported PDF reports.
 */
export function sanitizeValue(val, depth = 0) {
  if (depth > 4) return "[truncated]";
  if (val === null || val === undefined) return val;
  if (typeof val === "string") {
    if (EMAIL_VALUE_PATTERN.test(val.trim())) return "[REDACTED_EMAIL]";
    return val.length > 180 ? `${val.slice(0, 180)}...` : val;
  }
  if (typeof val === "number" || typeof val === "boolean") return val;
  if (Array.isArray(val)) {
    return val.slice(0, 20).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof val === "object") {
    const out = {};
    const entries = Object.entries(val).slice(0, 25);
    for (const [k, v] of entries) {
      if (PII_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(val);
}

export function sanitizeDataLayer(rawDataLayer) {
  if (!Array.isArray(rawDataLayer)) return [];
  return rawDataLayer.slice(0, 50).map((entry) => sanitizeValue(entry, 0));
}

/**
 * Extract Consent Mode commands pushed into `dataLayer` (e.g., `["consent", "default", {...}]`).
 */
function extractDataLayerConsentCommands(dataLayer) {
  const commands = [];
  for (const entry of dataLayer) {
    if (Array.isArray(entry) && entry[0] === "consent" && (entry[1] === "default" || entry[1] === "update")) {
      commands.push({ action: entry[1], params: entry[2] && typeof entry[2] === "object" ? entry[2] : {} });
    } else if (entry && typeof entry === "object" && entry["0"] === "consent" && (entry["1"] === "default" || entry["1"] === "update")) {
      commands.push({ action: entry["1"], params: entry["2"] && typeof entry["2"] === "object" ? entry["2"] : {} });
    }
  }
  return commands;
}

/**
 * Run a complete page tracking & Consent Mode v2 audit.
 */
export function auditPageSession({
  pageUrl = "",
  pageTitle = "",
  requests = [],
  pageSnapshot = {},
  auditedAt = new Date().toISOString(),
} = {}) {
  const ga4Events = [];
  const legacyUaIds = new Set();
  const gtmLoads = [];
  const gtagIds = new Set();
  const metaEvents = [];

  for (const req of requests) {
    const parsed = parseTrackingRequest(req.url, req.method || "GET", req.body || "", req.timestamp || Date.now());
    for (const item of parsed) {
      if (item.platform === "ga4") {
        ga4Events.push(item);
      } else if (item.platform === "ua_legacy") {
        if (item.measurementId) legacyUaIds.add(item.measurementId);
      } else if (item.platform === "gtm") {
        gtmLoads.push(item);
      } else if (item.platform === "gtag") {
        gtagIds.add(item.containerId);
      } else if (item.platform === "meta_pixel") {
        metaEvents.push(item);
      }
    }
  }

  // Merge DOM pageSnapshot data (GTM containers, sanitized dataLayer)
  const snapshotGtmIds = Array.isArray(pageSnapshot.gtmContainers) ? pageSnapshot.gtmContainers : [];
  const gtmCountMap = new Map();
  for (const load of gtmLoads) {
    gtmCountMap.set(load.containerId, (gtmCountMap.get(load.containerId) || 0) + 1);
  }
  for (const id of snapshotGtmIds) {
    const upper = String(id).toUpperCase();
    if (/^GTM-[A-Z0-9]+$/.test(upper) && !gtmCountMap.has(upper)) {
      gtmCountMap.set(upper, 1);
    }
  }
  // Script tag duplicate count from DOM snapshot if provided
  if (Array.isArray(pageSnapshot.gtmScriptIds)) {
    const scriptCounts = new Map();
    for (const id of pageSnapshot.gtmScriptIds) {
      const upper = String(id).toUpperCase();
      if (/^GTM-[A-Z0-9]+$/.test(upper)) {
        scriptCounts.set(upper, (scriptCounts.get(upper) || 0) + 1);
      }
    }
    for (const [id, cnt] of scriptCounts.entries()) {
      gtmCountMap.set(id, Math.max(gtmCountMap.get(id) || 0, cnt));
    }
  }

  const gtmContainers = [...gtmCountMap.keys()];
  const duplicateGtmContainers = [...gtmCountMap.entries()]
    .filter(([, count]) => count > 1)
    .map(([containerId, count]) => ({ containerId, count }));

  const sanitizedDl = sanitizeDataLayer(pageSnapshot.dataLayer || []);
  const dlEvents = sanitizedDl
    .filter((e) => e && typeof e === "object" && !Array.isArray(e) && typeof e.event === "string")
    .map((e) => e.event);
  const consentCommands = extractDataLayerConsentCommands(sanitizedDl);

  // GA4 analysis
  const ga4Ids = [...new Set(ga4Events.map((e) => e.measurementId).filter(Boolean))];
  const ga4EventCounts = new Map();
  for (const ev of ga4Events) {
    const key = `${ev.measurementId || "unknown"}::${ev.eventName}`;
    ga4EventCounts.set(key, (ga4EventCounts.get(key) || 0) + 1);
  }
  const ga4DuplicatePageViews = [];
  const ga4DuplicateConversions = [];
  for (const [key, count] of ga4EventCounts.entries()) {
    if (count > 1) {
      const [measurementId, eventName] = key.split("::");
      if (eventName === "page_view") {
        ga4DuplicatePageViews.push({ measurementId, eventName, count });
      } else if (eventName === "purchase" || eventName === "add_to_cart") {
        ga4DuplicateConversions.push({ measurementId, eventName, count });
      }
    }
  }

  const ga4MissingEcommerceParams = ga4Events
    .filter((e) => GA4_ECOMMERCE_REVENUE_EVENTS.has(e.eventName))
    .filter((e) => e.value === null || e.value <= 0 || !e.currency || (e.eventName === "purchase" && !e.transactionId))
    .map((e) => ({
      measurementId: e.measurementId,
      eventName: e.eventName,
      missing: [
        ...(e.value === null || e.value <= 0 ? ["value"] : []),
        ...(!e.currency ? ["currency"] : []),
        ...(e.eventName === "purchase" && !e.transactionId ? ["transaction_id"] : []),
      ],
    }));

  // Consent Mode v2 analysis across all GA4 hits (track both first hit & latest hit!)
  const hitsWithGcd = ga4Events.filter((e) => e.gcdDecoded && e.gcdDecoded.valid);
  const hitsWithGcs = ga4Events.filter((e) => e.gcsDecoded && e.gcsDecoded.valid);
  const latestGcdHit = hitsWithGcd.length > 0 ? hitsWithGcd[hitsWithGcd.length - 1] : null;
  const firstGcdHit = hitsWithGcd.length > 0 ? hitsWithGcd[0] : null;
  const latestGcsHit = hitsWithGcs.length > 0 ? hitsWithGcs[hitsWithGcs.length - 1] : null;

  const consentWarnings = [];
  let consentStatus = "missing";
  let eeaCompliant = false;

  if (ga4Events.length === 0) {
    if (consentCommands.length > 0) {
      consentStatus = "configured_no_hits";
      eeaCompliant = consentCommands.some((c) => c.action === "default");
    } else {
      consentStatus = "not_applicable";
      eeaCompliant = false;
    }
  } else if (!latestGcdHit) {
    consentStatus = latestGcsHit ? "v1_only" : "missing";
    eeaCompliant = false;
    consentWarnings.push(
      latestGcsHit
        ? "Only legacy Consent Mode v1 (gcs) detected; mandatory v2 gcd parameter (ad_user_data, ad_personalization) is missing."
        : "No Google Consent Mode v2 (gcd) parameter detected on GA4 hits. EEA/UK remarketing & conversion modeling will fail."
    );
  } else {
    const decoded = latestGcdHit.gcdDecoded;
    if (decoded.allNotSet) {
      consentStatus = "unconfigured";
      eeaCompliant = false;
      consentWarnings.push(
        `gcd=${decoded.raw} indicates all 4 consent signals are 'not_set' (l). Call gtag('consent', 'default', ...) before tags fire.`
      );
    } else if (!decoded.v2SignalsConfigured) {
      consentStatus = "incomplete_v2";
      eeaCompliant = false;
      consentWarnings.push(
        `gcd=${decoded.raw} is missing mandatory v2 signals (ad_user_data / ad_personalization).`
      );
    } else if (decoded.anyDefaultGranted) {
      consentStatus = "eea_risk_default_granted";
      eeaCompliant = false;
      consentWarnings.push(
        `Ad consent signals default to 'granted' (${decoded.raw}) before user opt-in — high GDPR / ePrivacy risk in EEA/UK.`
      );
    } else if (decoded.anyMissingDefault) {
      consentStatus = "missing_default";
      eeaCompliant = false;
      consentWarnings.push(
        `Consent update fired without an initial default state (${decoded.raw}) — race condition may fire tags prior to consent.`
      );
    } else {
      consentStatus = "compliant";
      eeaCompliant = true;
    }
  }

  // Meta Pixel analysis
  const metaPixelIds = [...new Set(metaEvents.map((e) => e.pixelId).filter(Boolean))];
  const metaPrimaryEvents = metaEvents.filter((e) => !e.isAuxiliary);
  const metaCounts = new Map();
  for (const ev of metaPrimaryEvents) {
    const key = `${ev.pixelId || "unknown"}::${ev.eventName}`;
    metaCounts.set(key, (metaCounts.get(key) || 0) + 1);
  }
  const metaDuplicateEvents = [];
  for (const [key, count] of metaCounts.entries()) {
    if (count > 1) {
      const [pixelId, eventName] = key.split("::");
      // Duplicate if standard event fired >1 times (unless every event has a distinct non-null eventId)
      const matching = metaPrimaryEvents.filter((e) => `${e.pixelId || "unknown"}::${e.eventName}` === key);
      const uniqueEids = new Set(matching.map((e) => e.eventId).filter(Boolean));
      if (uniqueEids.size < matching.length || eventName === "PageView") {
        metaDuplicateEvents.push({ pixelId, eventName, count });
      }
    }
  }

  const metaMissingValueEvents = metaPrimaryEvents
    .filter((e) => META_REVENUE_EVENTS.has(e.eventName))
    .filter((e) => e.value === null || e.value <= 0 || !e.currency)
    .map((e) => ({
      pixelId: e.pixelId,
      eventName: e.eventName,
      missing: [
        ...(e.value === null || e.value <= 0 ? ["value"] : []),
        ...(!e.currency ? ["currency"] : []),
      ],
    }));

  const metaPurchaseMissingEid = metaPrimaryEvents.filter(
    (e) => e.eventName === "Purchase" && !e.eventId
  );

  // Scoring & Issues Generation
  let score = 100;
  const issues = [];
  const addIssue = ({ code, severity, category, points, title, detail, remediation }) => {
    score -= points;
    issues.push({ code, severity, category, points, title, detail, remediation });
  };

  const totalTags = ga4Events.length + gtmContainers.length + metaPrimaryEvents.length;
  if (totalTags === 0) {
    addIssue({
      code: "NO_TAGS_DETECTED",
      severity: "critical",
      category: "ga4",
      points: 60,
      title: "No analytics or marketing tags detected",
      detail: "Zero GA4, GTM, or Meta Pixel hits were observed on this page.",
      remediation: "Verify GTM/gtag.js/Meta Pixel installation, check ad-blocker interference, and confirm tags are published in your live container.",
    });
  } else {
    // GA4 checks
    if (ga4Events.length === 0) {
      addIssue({
        code: "GA4_MISSING",
        severity: "warning",
        category: "ga4",
        points: 20,
        title: "No GA4 events fired",
        detail: "Other tracking tags are present, but no GA4 (/g/collect v2) requests were observed.",
        remediation: "Verify your GA4 Configuration / Google Tag (G-XXXXXXXXXX) trigger fires on Initialization or All Pages in GTM.",
      });
    } else if (!ga4Events.some((e) => e.eventName === "page_view")) {
      addIssue({
        code: "GA4_NO_PAGE_VIEW",
        severity: "warning",
        category: "ga4",
        points: 15,
        title: "GA4 active but missing page_view event",
        detail: `GA4 Measurement ID(s) ${ga4Ids.join(", ")} fired ${ga4Events.length} event(s), but none were 'page_view'.`,
        remediation: "Enable 'Send a page view event when this configuration loads' in your Google Tag or trigger an explicit page_view event.",
      });
    }

    if (ga4DuplicatePageViews.length > 0) {
      addIssue({
        code: "GA4_DUPLICATE_PAGE_VIEW",
        severity: "critical",
        category: "ga4",
        points: 15,
        title: "Duplicate GA4 page_view detected",
        detail: ga4DuplicatePageViews
          .map((d) => `${d.measurementId} fired page_view ${d.count}x`)
          .join("; "),
      remediation: "Remove hardcoded gtag.js snippet if GA4 is already deployed via GTM, or disable duplicate Enhanced Measurement / SPA history triggers.",
      });
    }

    if (ga4DuplicateConversions.length > 0) {
      addIssue({
        code: "GA4_DUPLICATE_EVENT",
        severity: "warning",
        category: "ga4",
        points: 10,
        title: "Duplicate GA4 conversion event detected",
        detail: ga4DuplicateConversions
          .map((d) => `${d.measurementId} fired ${d.eventName} ${d.count}x`)
          .join("; "),
        remediation: "Deduplicate conversion triggers and ensure thank-you page reloads do not re-push the same transaction_id.",
      });
    }

    if (ga4MissingEcommerceParams.length > 0) {
      addIssue({
        code: "GA4_ECOMMERCE_MISSING_PARAMS",
        severity: "warning",
        category: "ga4",
        points: 10,
        title: "GA4 e-commerce event missing required revenue parameters",
        detail: ga4MissingEcommerceParams
          .map((m) => `${m.eventName} (${m.measurementId}) missing: ${m.missing.join(", ")}`)
          .join("; "),
        remediation: "Pass numeric 'value', 3-letter ISO 'currency', and unique 'transaction_id' (for purchase) in GA4 event parameters.",
      });
    }

    if (legacyUaIds.size > 0) {
      addIssue({
        code: "LEGACY_UA_DETECTED",
        severity: "info",
        category: "ga4",
        points: 5,
        title: "Deprecated Universal Analytics (UA) tag still firing",
        detail: `Legacy property ID(s) detected: ${[...legacyUaIds].join(", ")}.`,
        remediation: "Remove sunsetted Universal Analytics tags to reduce page payload bloat and console warnings.",
      });
    }

    // Consent Mode v2 checks
    if (ga4Events.length > 0) {
      if (consentStatus === "missing" || consentStatus === "v1_only") {
        addIssue({
          code: "CONSENT_MODE_V2_MISSING",
          severity: "critical",
          category: "consent",
          points: 30,
          title: "Google Consent Mode v2 (gcd) is missing",
          detail: consentWarnings[0] || "No gcd parameter was found on GA4 hits.",
          remediation: "Deploy a Google-certified CMP (Cookiebot, OneTrust, Pandectes, Shopify Privacy) or call gtag('consent', 'default', { ad_storage: 'denied', analytics_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' }) before GTM loads.",
        });
      } else if (consentStatus === "unconfigured" || consentStatus === "incomplete_v2") {
        addIssue({
          code: "CONSENT_MODE_V2_INCOMPLETE",
          severity: "critical",
          category: "consent",
          points: 25,
          title: "Google Consent Mode v2 is incomplete / unconfigured",
          detail: consentWarnings[0],
          remediation: "Configure all 4 mandatory Consent Mode v2 parameters (ad_storage, analytics_storage, ad_user_data, ad_personalization) on Consent Initialization before any Google tags fire.",
        });
      } else if (consentStatus === "eea_risk_default_granted") {
        addIssue({
          code: "CONSENT_DEFAULT_GRANTED_EEA_RISK",
          severity: "warning",
          category: "consent",
          points: 15,
          title: "Consent Mode v2 defaults to GRANTED (EEA/UK GDPR risk)",
          detail: consentWarnings[0],
          remediation: "Set default consent states for ad_storage, ad_user_data, and ad_personalization to 'denied' for EEA/UK visitors until explicit banner opt-in.",
        });
      } else if (consentStatus === "missing_default") {
        addIssue({
          code: "CONSENT_MISSING_DEFAULT",
          severity: "warning",
          category: "consent",
          points: 10,
          title: "Consent Mode update fired without a default state",
          detail: consentWarnings[0],
          remediation: "Ensure gtag('consent', 'default', ...) executes synchronously in <head> before GTM/gtag.js loads.",
        });
      }
    }

    // GTM checks
    if (duplicateGtmContainers.length > 0) {
      addIssue({
        code: "GTM_DUPLICATE_CONTAINER",
        severity: "warning",
        category: "gtm",
        points: 10,
        title: "Duplicate GTM container loaded",
        detail: duplicateGtmContainers.map((d) => `${d.containerId} loaded ${d.count}x`).join("; "),
        remediation: "Remove the duplicate GTM <script> snippet from your theme header or plugin settings to avoid double-counting every tag.",
      });
    }

    // Meta Pixel checks
    if (metaDuplicateEvents.length > 0) {
      addIssue({
        code: "META_DUPLICATE_EVENT",
        severity: "critical",
        category: "meta",
        points: 15,
        title: "Duplicate Meta Pixel event firing",
        detail: metaDuplicateEvents
          .map((d) => `Pixel ${d.pixelId} fired ${d.eventName} ${d.count}x`)
          .join("; "),
        remediation: "Ensure Meta Pixel base code & event calls are not duplicated across Shopify native Facebook channel, GTM, and theme code.",
      });
    }

    if (metaMissingValueEvents.length > 0) {
      addIssue({
        code: "META_MISSING_VALUE_CURRENCY",
        severity: "warning",
        category: "meta",
        points: 12,
        title: "Meta Pixel revenue event missing value or currency",
        detail: metaMissingValueEvents
          .map((m) => `${m.eventName} (Pixel ${m.pixelId}) missing: ${m.missing.join(", ")}`)
          .join("; "),
        remediation: "Include numeric 'value' (> 0) and 3-letter ISO 'currency' (e.g. USD, EUR) in fbq('track', 'Purchase', { value, currency }) so Meta ROAS bidding works accurately.",
      });
    }

    if (metaPurchaseMissingEid.length > 0) {
      addIssue({
        code: "META_MISSING_EVENT_ID",
        severity: "info",
        category: "meta",
        points: 5,
        title: "Meta Purchase event missing eventID (CAPI deduplication)",
        detail: `${metaPurchaseMissingEid.length} Purchase hit(s) lacked an 'eid' parameter.`,
        remediation: "Pass { eventID: order_id } as the 4th argument to fbq('track', 'Purchase', {...}, { eventID }) to deduplicate against Meta Conversions API (CAPI).",
      });
    }
  }

  score = Math.max(0, Math.min(100, score));
  const grade = score >= 90 ? "A" : score >= 75 ? "B" : score >= 50 ? "C" : "F";
  const status = score >= 90 ? "healthy" : score >= 75 ? "good" : score >= 50 ? "warning" : "critical";

  return {
    pageUrl,
    pageTitle,
    auditedAt,
    healthScore: score,
    grade,
    status,
    summary: {
      ga4Events: ga4Events.length,
      ga4Properties: ga4Ids.length,
      gtmContainers: gtmContainers.length,
      dataLayerEntries: sanitizedDl.length,
      metaEvents: metaPrimaryEvents.length,
      metaPixels: metaPixelIds.length,
      issuesCount: issues.length,
      criticalCount: issues.filter((i) => i.severity === "critical").length,
      warningCount: issues.filter((i) => i.severity === "warning").length,
      infoCount: issues.filter((i) => i.severity === "info").length,
    },
    ga4: {
      measurementIds: ga4Ids,
      events: ga4Events,
      duplicatePageViews: ga4DuplicatePageViews,
      duplicateConversions: ga4DuplicateConversions,
      missingEcommerceParams: ga4MissingEcommerceParams,
      legacyUaIds: [...legacyUaIds],
    },
    consent: {
      present: Boolean(latestGcdHit || latestGcsHit),
      version: latestGcdHit ? "v2" : latestGcsHit ? "v1" : null,
      status: consentStatus,
      eeaCompliant,
      gcs: latestGcsHit ? latestGcsHit.gcsDecoded : null,
      gcd: latestGcdHit ? latestGcdHit.gcdDecoded : null,
      initialGcd: firstGcdHit ? firstGcdHit.gcdDecoded : null,
      signals: latestGcdHit ? latestGcdHit.gcdDecoded.signals : null,
      warnings: consentWarnings,
      dataLayerConsentCommands: consentCommands,
    },
    gtm: {
      containers: gtmContainers,
      gtagIds: [...gtagIds],
      duplicateContainers: duplicateGtmContainers,
      dataLayerCount: sanitizedDl.length,
      dataLayerEvents: dlEvents,
      dataLayerSample: sanitizedDl.slice(0, 15),
    },
    meta: {
      pixelIds: metaPixelIds,
      events: metaEvents,
      duplicateEvents: metaDuplicateEvents,
      missingValueEvents: metaMissingValueEvents,
    },
    issues,
  };
}
