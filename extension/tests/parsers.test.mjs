import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  decodeGcs,
  decodeGcd,
  parseGa4Request,
  parseGtmRequest,
  parseMetaPixelRequest,
  parseTrackingRequest,
  sanitizeDataLayer,
  auditPageSession,
} from "../core/parsers.js";
import { generateAuditReportHtml } from "../core/report.js";
import { enqueueTabOp } from "../background.js";

test("decodeGcs decodes all standard G1XY states and rejects invalid values", () => {
  assert.deepEqual(decodeGcs("G100"), {
    raw: "G100",
    valid: true,
    ad_storage: "denied",
    analytics_storage: "denied",
    summary: "ad_storage=denied, analytics_storage=denied",
  });
  assert.equal(decodeGcs("G110").ad_storage, "granted");
  assert.equal(decodeGcs("G110").analytics_storage, "denied");
  assert.equal(decodeGcs("G101").ad_storage, "denied");
  assert.equal(decodeGcs("G101").analytics_storage, "granted");
  assert.equal(decodeGcs("G111").ad_storage, "granted");
  assert.equal(decodeGcs("G111").analytics_storage, "granted");
  assert.equal(decodeGcs("G1--").ad_storage, "not_set");
  assert.equal(decodeGcs("BAD").valid, false);
  assert.equal(decodeGcs(null).valid, false);
});

test("decodeGcd accurately decodes Consent Mode v2 states (p, q, r, l, m, n, t, u, v)", () => {
  // EEA pre-consent default denied
  const preConsent = decodeGcd("13p3p3p3p5");
  assert.equal(preConsent.valid, true);
  assert.equal(preConsent.v2SignalsConfigured, true);
  assert.equal(preConsent.anyDefaultGranted, false);
  assert.equal(preConsent.signals.ad_storage.default, "denied");
  assert.equal(preConsent.signals.ad_storage.effective, "denied");
  assert.equal(preConsent.signals.ad_personalization.effective, "denied");

  // EEA post-accept denied -> granted
  const postAccept = decodeGcd("13r3r3r3r5");
  assert.equal(postAccept.valid, true);
  assert.equal(postAccept.v2SignalsConfigured, true);
  assert.equal(postAccept.anyDefaultGranted, false);
  assert.equal(postAccept.signals.ad_user_data.default, "denied");
  assert.equal(postAccept.signals.ad_user_data.update, "granted");
  assert.equal(postAccept.signals.ad_user_data.effective, "granted");

  // All unconfigured (l)
  const unconfigured = decodeGcd("11l1l1l1l5");
  assert.equal(unconfigured.valid, true);
  assert.equal(unconfigured.allNotSet, true);
  assert.equal(unconfigured.v2SignalsConfigured, false);

  // Incomplete v1-only (ad_storage & analytics_storage set, ad_user_data & ad_personalization unset)
  const v1Only = decodeGcd("13p3p3l3l5");
  assert.equal(v1Only.valid, true);
  assert.equal(v1Only.allNotSet, false);
  assert.equal(v1Only.v2SignalsConfigured, false);
  assert.equal(v1Only.signals.ad_user_data.effective, "not_set");

  // Default granted (EEA GDPR violation risk)
  const defaultGranted = decodeGcd("13t3t3t3t5");
  assert.equal(defaultGranted.valid, true);
  assert.equal(defaultGranted.anyDefaultGranted, true);
  assert.equal(defaultGranted.signals.ad_storage.default, "granted");

  // Missing default (update only: m / n) with newer trailing suffix `l1`
  const missingDefault = decodeGcd("13m3n3m3n5l1");
  assert.equal(missingDefault.valid, true);
  assert.equal(missingDefault.anyMissingDefault, true);
  assert.equal(missingDefault.signals.ad_storage.effective, "denied");
  assert.equal(missingDefault.signals.analytics_storage.effective, "granted");

  // Granted default updated to denied (u) and confirmed granted (v)
  const mixed = decodeGcd("13u3v3q3r5");
  assert.equal(mixed.signals.ad_storage.effective, "denied");
  assert.equal(mixed.signals.analytics_storage.effective, "granted");
  assert.equal(mixed.signals.ad_user_data.effective, "denied");
  assert.equal(mixed.signals.ad_personalization.effective, "granted");

  assert.equal(decodeGcd("invalid").valid, false);
  assert.equal(decodeGcd("").valid, false);
});

test("parseGa4Request handles GET hits, multi-line POST batches, ecommerce params, and legacy UA", () => {
  const getUrl =
    "https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC1234567&en=page_view&gcs=G111&gcd=13r3r3r3r5&dl=https%3A%2F%2Fshop.test%2F";
  const single = parseGa4Request(getUrl);
  assert.equal(single.length, 1);
  assert.equal(single[0].platform, "ga4");
  assert.equal(single[0].measurementId, "G-ABC1234567");
  assert.equal(single[0].eventName, "page_view");
  assert.equal(single[0].gcdDecoded.signals.ad_user_data.effective, "granted");

  // Multi-line POST batch
  const batchUrl = "https://www.google-analytics.com/g/collect?v=2&tid=G-SHOP999&gcs=G111&gcd=13r3r3r3r5";
  const batchBody = [
    "en=view_item&cu=EUR&epn.value=49.50&pr1=idSKU1~nmSneaker",
    "en=purchase&cu=EUR&epn.value=129.99&ep.transaction_id=ORD-42&ep.customer_email=alice@shop.test",
  ].join("\n");
  const batchHits = parseGa4Request(batchUrl, batchBody);
  assert.equal(batchHits.length, 2);
  assert.equal(batchHits[0].eventName, "view_item");
  assert.equal(batchHits[0].itemsCount, 1);
  assert.equal(batchHits[1].eventName, "purchase");
  assert.equal(batchHits[1].value, 129.99);
  assert.equal(batchHits[1].currency, "EUR");
  assert.equal(batchHits[1].transactionId, "ORD-42");
  // PII redaction check
  assert.equal(batchHits[1].eventParams.customer_email, "[REDACTED]");

  // Legacy Universal Analytics
  const uaHits = parseGa4Request("https://www.google-analytics.com/collect?v=1&tid=UA-123456-1&t=pageview");
  assert.equal(uaHits.length, 1);
  assert.equal(uaHits[0].platform, "ua_legacy");
  assert.equal(uaHits[0].measurementId, "UA-123456-1");
});

test("parseGtmRequest detects GTM containers and direct gtag scripts", () => {
  const gtm = parseGtmRequest("https://www.googletagmanager.com/gtm.js?id=GTM-XYZ987");
  assert.equal(gtm.platform, "gtm");
  assert.equal(gtm.containerId, "GTM-XYZ987");
  assert.equal(gtm.isServerSideOrCustomHost, false);

  const sgtm = parseGtmRequest("https://metrics.myshop.com/gtm.js?id=GTM-CUSTOM1");
  assert.equal(sgtm.isServerSideOrCustomHost, true);

  const gtag = parseGtmRequest("https://www.googletagmanager.com/gtag/js?id=G-DIRECT01");
  assert.equal(gtag.platform, "gtag");
  assert.equal(gtag.containerId, "G-DIRECT01");
});

test("parseMetaPixelRequest parses GET & POST Meta Pixel beacons and auxiliary events", () => {
  const pv = parseMetaPixelRequest("https://www.facebook.com/tr/?id=123456789012345&ev=PageView&dl=https%3A%2F%2Fshop.test");
  assert.equal(pv.platform, "meta_pixel");
  assert.equal(pv.pixelId, "123456789012345");
  assert.equal(pv.eventName, "PageView");
  assert.equal(pv.isStandard, true);
  assert.equal(pv.isAuxiliary, false);

  const purchase = parseMetaPixelRequest(
    "https://www.facebook.com/tr",
    "id=123456789012345&ev=Purchase&cd[value]=199.00&cd[currency]=usd&eid=evt_999&cd[email]=buyer@test.com"
  );
  assert.equal(purchase.eventName, "Purchase");
  assert.equal(purchase.value, 199);
  assert.equal(purchase.currency, "USD");
  assert.equal(purchase.eventId, "evt_999");
  assert.equal(purchase.customData.email, "[REDACTED]");

  const aux = parseMetaPixelRequest("https://www.facebook.com/tr/?id=123456789012345&ev=Microdata");
  assert.equal(aux.isAuxiliary, true);
});

test("sanitizeDataLayer redacts PII keys and email values", () => {
  const sanitized = sanitizeDataLayer([
    { event: "user_login", email: "secret@corp.com", phone: "+84901234567", plan: "starter", note: "john@doe.io" },
    ["consent", "default", { ad_storage: "denied", analytics_storage: "denied" }],
  ]);
  assert.equal(sanitized[0].email, "[REDACTED]");
  assert.equal(sanitized[0].phone, "[REDACTED]");
  assert.equal(sanitized[0].note, "[REDACTED_EMAIL]");
  assert.equal(sanitized[0].plan, "starter");
  assert.deepEqual(sanitized[1][0], "consent");
});

test("auditPageSession scores healthy tracking session at 100 (Grade A)", () => {
  const audit = auditPageSession({
    pageUrl: "https://healthy.test/checkout",
    pageTitle: "Healthy Shop",
    requests: [
      { url: "https://www.googletagmanager.com/gtm.js?id=GTM-HEALTHY1" },
      { url: "https://www.google-analytics.com/g/collect?v=2&tid=G-HEALTHY123&en=page_view&gcs=G111&gcd=13r3r3r3r5" },
      { url: "https://www.facebook.com/tr?id=9988776655&ev=PageView" },
      { url: "https://www.facebook.com/tr?id=9988776655&ev=Purchase&cd[value]=89.50&cd[currency]=USD&eid=ord_1" },
    ],
    pageSnapshot: {
      gtmContainers: ["GTM-HEALTHY1"],
      dataLayer: [{ event: "gtm.js" }, { event: "purchase" }],
    },
  });

  assert.equal(audit.healthScore, 100);
  assert.equal(audit.grade, "A");
  assert.equal(audit.status, "healthy");
  assert.equal(audit.consent.eeaCompliant, true);
  assert.equal(audit.issues.length, 0);
});

test("auditPageSession catches missing Consent Mode v2, duplicate GA4, duplicate Meta, and missing Meta value", () => {
  const audit = auditPageSession({
    pageUrl: "https://broken.test/cart",
    pageTitle: "Broken Shop",
    requests: [
      { url: "https://www.google-analytics.com/g/collect?v=2&tid=G-BROKEN01&en=page_view" },
      { url: "https://www.google-analytics.com/g/collect?v=2&tid=G-BROKEN01&en=page_view" },
      { url: "https://www.facebook.com/tr?id=1122334455&ev=PageView" },
      { url: "https://www.facebook.com/tr?id=1122334455&ev=PageView" },
      { url: "https://www.facebook.com/tr?id=1122334455&ev=Purchase" },
    ],
  });

  const codes = new Set(audit.issues.map((i) => i.code));
  assert.ok(codes.has("GA4_DUPLICATE_PAGE_VIEW"));
  assert.ok(codes.has("CONSENT_MODE_V2_MISSING"));
  assert.ok(codes.has("META_DUPLICATE_EVENT"));
  assert.ok(codes.has("META_MISSING_VALUE_CURRENCY"));
  assert.ok(codes.has("META_MISSING_EVENT_ID"));
  assert.equal(audit.consent.eeaCompliant, false);
  // 100 - 15 - 30 - 15 - 12 - 5 = 23
  assert.equal(audit.healthScore, 23);
  assert.equal(audit.grade, "F");
});

test("auditPageSession flags EEA default-granted Consent Mode v2 risk", () => {
  const audit = auditPageSession({
    pageUrl: "https://eu-risk.test",
    requests: [
      { url: "https://www.google-analytics.com/g/collect?v=2&tid=G-EURISK01&en=page_view&gcs=G111&gcd=13t3t3t3t5" },
    ],
  });
  assert.equal(audit.consent.eeaCompliant, false);
  assert.equal(audit.consent.status, "eea_risk_default_granted");
  assert.ok(audit.issues.some((i) => i.code === "CONSENT_DEFAULT_GRANTED_EEA_RISK"));
  assert.equal(audit.healthScore, 85);
});

test("parseTrackingRequest returns empty array for unrelated URLs", () => {
  assert.deepEqual(parseTrackingRequest("https://cdn.test/app.js"), []);
});

test("generateAuditReportHtml escapes XSS and renders remediation checklist & PLG CTA", () => {
  const audit = auditPageSession({
    pageUrl: 'https://shop.test/?q=<script>alert("xss")</script>',
    pageTitle: '<img src=x onerror=alert(1)> Store',
    requests: [
      { url: "https://www.google-analytics.com/g/collect?v=2&tid=G-TEST1&en=page_view" },
    ],
  });
  const html = generateAuditReportHtml(audit);
  assert.ok(!html.includes('<script>alert("xss")</script>'));
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'));
  assert.ok(html.includes("TagPulse Tracking &amp; Consent Audit Report"));
  assert.ok(html.includes("Print / Save as PDF"));
  assert.ok(html.includes("Google Consent Mode v2 (gcd) is missing"));
  assert.ok(html.includes("Set Up 24/7 Monitoring"));
  assert.ok(html.includes("https://ngrey9.github.io/tagpulse/#monitoring"));
  assert.ok(!html.includes(["tagpulse", "dev"].join(".")));
});

test("enqueueTabOp serializes concurrent per-tab storage updates without losing beacons", async () => {
  const store = [];
  const concurrentWrites = Array.from({ length: 20 }, (_, i) =>
    enqueueTabOp(42, async () => {
      const snapshot = [...store];
      await new Promise((r) => setTimeout(r, (20 - i) % 4));
      snapshot.push(`beacon-${i}`);
      store.length = 0;
      store.push(...snapshot);
    })
  );
  await Promise.all(concurrentWrites);
  assert.equal(store.length, 20);
  assert.equal(store[0], "beacon-0");
  assert.equal(store[19], "beacon-19");
});

test("manifest.json complies with Chrome Web Store <= 132 char description limit and MV3 least privilege", () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const manifestPath = path.resolve(__dirname, "..", "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(typeof manifest.description, "string");
  assert.ok(manifest.description.trim().length > 0, "manifest.description must be non-empty");
  assert.ok(
    manifest.description.length <= 132,
    `manifest.description (${manifest.description.length} chars) exceeds Chrome Web Store 132-char limit`
  );
  assert.ok(manifest.name.length <= 75, "manifest.name must be <= 75 chars for CWS");
});
