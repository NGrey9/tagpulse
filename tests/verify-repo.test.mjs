import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const DOCS_DIR = path.join(ROOT, "docs");
const DIST_ZIP = path.join(ROOT, "dist", "tagpulse-auditor-v1.0.0.zip");

const HTML_FILES = ["index.html", "privacy.html", "terms.html", "refund.html"];
const ALL_DOCS_FILES = [...HTML_FILES, "styles.css", "app.js"];
const POLAR_TAGPULSE_INDIE = "https://buy.polar.sh/polar_cl_yLtimau3JayAkoPGq2BPqwxjpGMI7pCitlBWC2eZezF";
const POLAR_TAGPULSE_AGENCY = "https://buy.polar.sh/polar_cl_PBHQyF7ZSez45sKAUj06dDtk0m89eWWzRX3ok1ukK6J";
const ALLOWED_POLAR_CHECKOUT_URLS = new Set([POLAR_TAGPULSE_INDIE, POLAR_TAGPULSE_AGENCY]);
const PRO_ZIP_SHA256 = "72f20d65c34f1f5b6475893510ef3df58a4751819e720d6360880f6a6b5ea5ab";

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const BINARY_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".ico", ".zip", ".webp", ".woff2"]);

function walkTrackedTextFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === ".git" ||
      entry.name === "__pycache__" ||
      entry.name === ".pytest_cache" ||
      entry.name === "node_modules" ||
      entry.name === "data"
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTrackedTextFiles(full, out);
    } else if (entry.isFile()) {
      if (BINARY_EXTS.has(path.extname(entry.name).toLowerCase())) continue;
      out.push(full);
    }
  }
  return out;
}

function inspectHtmlDocument(html, fileLabel) {
  assert.match(html, /^<!DOCTYPE html>/i, `${fileLabel}: missing <!DOCTYPE html>`);
  assert.match(html, /<html\b[^>]*\blang="en"/i, `${fileLabel}: missing <html lang="en">`);
  assert.match(html, /<meta\b[^>]*charset="UTF-8"/i, `${fileLabel}: missing UTF-8 charset meta`);
  assert.match(html, /<meta\b[^>]*name="viewport"/i, `${fileLabel}: missing viewport meta`);
  assert.match(html, /<title>[^<]+<\/title>/i, `${fileLabel}: missing <title>`);

  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "<script></script>")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "<style></style>");

  const stack = [];
  const tagRegex = /<\/?([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>]*?)?\/?>/g;
  let match;
  while ((match = tagRegex.exec(cleaned)) !== null) {
    const full = match[0];
    const tag = match[1].toLowerCase();
    if (VOID_TAGS.has(tag) || full.endsWith("/>")) {
      continue;
    }
    if (full.startsWith("</")) {
      assert.ok(stack.length > 0, `${fileLabel}: unexpected closing tag </${tag}>`);
      const popped = stack.pop();
      assert.equal(popped, tag, `${fileLabel}: mismatched closing tag </${tag}>, expected </${popped}>`);
    } else {
      stack.push(tag);
    }
  }
  assert.deepEqual(stack, [], `${fileLabel}: unclosed HTML tags remaining: ${stack.join(", ")}`);

  const h1Matches = cleaned.match(/<h1\b/gi) || [];
  assert.equal(h1Matches.length, 1, `${fileLabel}: expected exactly one <h1>, found ${h1Matches.length}`);

  const ids = new Set();
  const idRegex = /\bid="([^"]+)"/g;
  while ((match = idRegex.exec(cleaned)) !== null) {
    const id = match[1];
    assert.ok(!ids.has(id), `${fileLabel}: duplicate id="${id}"`);
    ids.add(id);
  }

  const refs = [];
  const refRegex = /\b(href|src)="([^"]+)"/g;
  while ((match = refRegex.exec(cleaned)) !== null) {
    refs.push({ attr: match[1], value: match[2] });
  }

  return { ids, refs };
}

test("OpenSSF governance, CI workflow, MV3 extension, Playwright monitor, ZIP & docs/.nojekyll exist", () => {
  const requiredFiles = [
    "LICENSE",
    "README.md",
    "SECURITY.md",
    "CONTRIBUTING.md",
    "CHANGELOG.md",
    ".gitignore",
    ".github/workflows/ci.yml",
    "extension/manifest.json",
    "extension/background.js",
    "extension/popup.html",
    "extension/popup.js",
    "extension/core/parsers.js",
    "extension/core/report.js",
    "extension/tests/parsers.test.mjs",
    "monitor-api/.env.example",
    "monitor-api/Dockerfile",
    "monitor-api/requirements.txt",
    "monitor-api/app/cli.py",
    "monitor-api/app/main.py",
    "monitor-api/app/parsers.py",
    "monitor-api/app/runner.py",
    "monitor-api/app/schemas.py",
    "scripts/package-extension.mjs",
    "dist/tagpulse-auditor-v1.0.0.zip",
    "docs/.nojekyll",
    "docs/index.html",
    "docs/privacy.html",
    "docs/terms.html",
    "docs/refund.html",
    "docs/styles.css",
    "docs/app.js",
  ];

  for (const rel of requiredFiles) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing required repository file: ${rel}`);
  }

  assert.equal(fs.statSync(path.join(DOCS_DIR, ".nojekyll")).size, 0, "docs/.nojekyll must be 0 bytes");

  const license = fs.readFileSync(path.join(ROOT, "LICENSE"), "utf8");
  assert.ok(license.includes("MIT License"), "LICENSE must be MIT");
  assert.ok(license.includes("Nguyen Thanh Nhan"), "LICENSE must credit Nguyen Thanh Nhan");
  assert.ok(license.includes("VeriStack Studio"), "LICENSE must credit VeriStack Studio");

  execFileSync(process.execPath, ["--check", path.join(DOCS_DIR, "app.js")], { stdio: "pipe" });
  execFileSync(process.execPath, ["--check", path.join(ROOT, "scripts/package-extension.mjs")], { stdio: "pipe" });
});

test("GitHub Pages docs/ HTML pages have balanced tags, subpath-safe links, zero CDNs, and zero XSS sinks", () => {
  const parsedByFile = new Map();

  for (const file of HTML_FILES) {
    const content = fs.readFileSync(path.join(DOCS_DIR, file), "utf8");
    const parsed = inspectHtmlDocument(content, `docs/${file}`);
    assert.ok(parsed.ids.has("nav-toggle"), `docs/${file}: missing #nav-toggle`);
    assert.ok(parsed.ids.has("primary-nav"), `docs/${file}: missing #primary-nav`);
    parsedByFile.set(file, parsed);

    assert.doesNotMatch(content, /\bon[a-z]+\s*=/i, `docs/${file}: inline event handler forbidden`);
    assert.doesNotMatch(content, /\bstyle\s*=/i, `docs/${file}: inline style attribute forbidden`);
    assert.doesNotMatch(content, /\binnerHTML\b/i, `docs/${file}: innerHTML forbidden`);
    assert.doesNotMatch(content, /<script\b[^>]*src="https?:/i, `docs/${file}: external script CDN forbidden`);
    assert.doesNotMatch(content, /<link\b[^>]*href="https?:/i, `docs/${file}: external stylesheet/font CDN forbidden`);
    assert.match(
      content,
      /<meta\s+http-equiv="Content-Security-Policy"\s+content="[^"]*default-src 'none'[^"]*script-src 'self'[^"]*connect-src 'none'[^"]*"\s*\/>/i,
      `docs/${file}: missing Strict CSP meta policy`
    );
  }

  const appJs = fs.readFileSync(path.join(DOCS_DIR, "app.js"), "utf8");
  for (const sink of [/\binnerHTML\b/i, /\bouterHTML\b/i, /\binsertAdjacentHTML\s*\(/i, /\beval\s*\(/, /\bnew\s+Function\s*\(/]) {
    assert.doesNotMatch(appJs, sink, `docs/app.js matched forbidden sink ${sink}`);
  }

  for (const file of ALL_DOCS_FILES) {
    const content = fs.readFileSync(path.join(DOCS_DIR, file), "utf8");
    for (const cdn of [
      /fonts\.googleapis\.com/i,
      /cdn\.jsdelivr\.net/i,
      /unpkg\.com/i,
      /cdnjs\.cloudflare\.com/i,
      /(?:src|href)\s*=\s*["'][^"']*googletagmanager\.com/i,
      /@import\s+url\(/i,
    ]) {
      assert.doesNotMatch(content, cdn, `docs/${file}: external CDN/tracker forbidden (${cdn})`);
    }
  }

  for (const [file, { ids, refs }] of parsedByFile.entries()) {
    for (const { attr, value } of refs) {
      assert.ok(!value.startsWith("http://"), `docs/${file}: insecure http:// link ${value}`);
      assert.ok(!value.startsWith("javascript:"), `docs/${file}: forbidden javascript: link ${value}`);
      assert.ok(!value.startsWith("/"), `docs/${file}: root-absolute link breaks /tagpulse/ subpath: ${attr}="${value}"`);

      if (value.startsWith("mailto:")) {
        assert.match(value, /^mailto:nguyennhanqng123@gmail\.com(\?.*)?$/, `docs/${file}: unexpected mailto ${value}`);
        continue;
      }
      if (value.startsWith("https://")) {
        const u = new URL(value);
        if (u.hostname === "buy.polar.sh") {
          assert.ok(
            ALLOWED_POLAR_CHECKOUT_URLS.has(value),
            `docs/${file}: unauthorized Polar.sh checkout URL ${value}`
          );
        }
        assert.ok(
          ![["example", "com"].join("."), ["tagpulse", "dev"].join(".")].includes(u.hostname),
          `docs/${file}: unowned/placeholder host ${u.hostname}`
        );
        continue;
      }
      if (value.startsWith("#")) {
        assert.ok(ids.has(value.slice(1)), `docs/${file}: broken in-page anchor ${value}`);
        continue;
      }
      assert.ok(value.startsWith("./"), `docs/${file}: local ref must start with ./ (${value})`);
      const [targetRelWithDot] = value.split("#");
      assert.ok(fs.existsSync(path.join(DOCS_DIR, targetRelWithDot.slice(2))), `docs/${file}: missing local target ${value}`);
    }
  }
});

test("Zero local paths, zero placeholders, zero pro-pack leaks, exact 2/2 live Polar links, zero secrets & verified ZIP SHA-256", () => {
  // Commercial Pro Pack must remain completely separate from the public MIT repository
  assert.equal(fs.existsSync(path.join(ROOT, "pro-pack")), false, "pro-pack/ must not exist in public MIT repo");
  for (const name of fs.readdirSync(path.join(ROOT, "dist"))) {
    assert.equal(/pro/i.test(name), false, `Commercial Pro archive must not exist in dist/: ${name}`);
  }

  const files = walkTrackedTextFiles(ROOT);
  const forbiddenPatterns = [
    { name: "local workspace slug", re: new RegExp(["Make", "Moneyv2"].join(""), "i") },
    { name: "Windows user path", re: new RegExp(["C:", "\\\\", "Users"].join(""), "i") },
    { name: "Local projects path", re: new RegExp(["d:", "\\\\", "projects"].join(""), "i") },
    { name: "placeholder token", re: new RegExp("\\b" + ["YO", "UR_"].join("") + "[A-Z0-9_]+") },
    { name: "unfinished marker", re: new RegExp("\\b(?:" + ["TO", "DO"].join("") + "|" + ["FIX", "ME"].join("") + ")\\b") },
    { name: "placeholder domain", re: new RegExp(["example", "\\.com"].join(""), "i") },
    { name: "unowned product domain", re: new RegExp(["tagpulse", "\\.dev"].join(""), "i") },
    { name: "internal swarm note", re: new RegExp(["@coord", "inator|@veri", "fier|swarm_", "wait|read_", "board"].join(""), "i") },
    { name: "private key / token secret", re: /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY|ghp_[A-Za-z0-9]{20,}|sk_live_[A-Za-z0-9]{20,}|sk-proj-[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|xoxb-\d{10,}-\d{10,}-[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{35}/ },
  ];

  const polarUrlRe = /https:\/\/buy\.polar\.sh\/[^\s"')>]+/g;
  for (const filePath of files) {
    const content = fs.readFileSync(filePath, "utf8");
    const rel = path.relative(ROOT, filePath);
    for (const { name, re } of forbiddenPatterns) {
      assert.doesNotMatch(content, re, `${rel}: forbidden pattern "${name}" found`);
    }
    for (const match of content.matchAll(polarUrlRe)) {
      assert.ok(
        ALLOWED_POLAR_CHECKOUT_URLS.has(match[0]),
        `${rel}: unauthorized Polar.sh checkout URL ${match[0]}`
      );
    }
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "extension", "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(
    typeof manifest.description === "string" && manifest.description.trim().length > 0 && manifest.description.length <= 132,
    `extension/manifest.json description (${manifest.description?.length}) exceeds Chrome Web Store 132-char limit`
  );

  // Verify prebuilt CWS ZIP SHA-256 matches documented checksums in README.md, docs/index.html & CHANGELOG.md
  const zipSha256 = crypto.createHash("sha256").update(fs.readFileSync(DIST_ZIP)).digest("hex");
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  const indexHtml = fs.readFileSync(path.join(DOCS_DIR, "index.html"), "utf8");
  const changelog = fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8");
  const termsHtml = fs.readFileSync(path.join(DOCS_DIR, "terms.html"), "utf8");
  const refundHtml = fs.readFileSync(path.join(DOCS_DIR, "refund.html"), "utf8");
  const privacyHtml = fs.readFileSync(path.join(DOCS_DIR, "privacy.html"), "utf8");

  assert.ok(readme.includes(zipSha256), `README.md missing verified ZIP SHA-256 ${zipSha256}`);
  assert.ok(indexHtml.includes(zipSha256), `docs/index.html missing verified ZIP SHA-256 ${zipSha256}`);
  assert.ok(changelog.includes(zipSha256), `CHANGELOG.md missing verified ZIP SHA-256 ${zipSha256}`);

  // Verify exact 2/2 live Polar.sh checkout links & Pro bundle SHA-256 metadata
  const foundIndexPolar = new Set([...indexHtml.matchAll(polarUrlRe)].map((m) => m[0]));
  assert.deepEqual(foundIndexPolar, ALLOWED_POLAR_CHECKOUT_URLS, "docs/index.html must expose exact 2 live TagPulse Pro Polar.sh links");
  for (const url of ALLOWED_POLAR_CHECKOUT_URLS) {
    assert.ok(readme.includes(url), `README.md missing live Polar.sh URL ${url}`);
    const anchorRe = new RegExp(`<a\\b[^>]*href="${url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*>`, "g");
    const anchors = [...indexHtml.matchAll(anchorRe)];
    assert.ok(anchors.length >= 1, `docs/index.html missing <a> for ${url}`);
    for (const [tag] of anchors) {
      assert.match(tag, /\btarget="_blank"/, `Polar anchor missing target="_blank": ${tag}`);
      assert.match(tag, /\brel="[^"]*noopener[^"]*noreferrer[^"]*"/, `Polar anchor missing rel="noopener noreferrer": ${tag}`);
    }
  }
  for (const [label, text] of [["docs/index.html", indexHtml], ["README.md", readme], ["CHANGELOG.md", changelog], ["docs/terms.html", termsHtml]]) {
    assert.ok(text.includes(PRO_ZIP_SHA256), `${label} missing verified Pro bundle SHA-256 ${PRO_ZIP_SHA256}`);
    assert.ok(text.includes("94,648"), `${label} missing verified Pro bundle size (94,648 B)`);
    assert.ok(text.includes("tagpulse-pro-v1.0.0.zip"), `${label} missing tagpulse-pro-v1.0.0.zip reference`);
  }
  assert.ok(termsHtml.includes("Polar.sh") && refundHtml.includes("Polar.sh") && privacyHtml.includes("Polar.sh"), "Legal pages must document Polar.sh Merchant of Record");

  for (const required of [
    "https://github.com/NGrey9/tagpulse",
    "https://github.com/NGrey9/tagpulse/releases/tag/v1.0.0",
    "https://ngrey9.github.io/veristack-studio/#contact",
    "https://ngrey9.github.io/veristack-studio/",
    "nguyennhanqng123@gmail.com",
    "enqueueTabOp",
    "SSRF",
    'data-preset="eea-compliant"',
    'data-preset="gdpr-violation"',
    'data-preset="double-fire-purchase"',
    'id="btn-export-json"',
    'id="btn-export-html"',
  ]) {
    assert.ok(indexHtml.includes(required), `docs/index.html missing required reference: ${required}`);
  }
});
