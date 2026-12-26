/**
 * Validate TagPulse Chrome Extension Manifest V3 and build a Chrome Web Store ready ZIP archive.
 * Runs via Node.js (`node scripts/package-extension.mjs`) + Python stdlib zipfile builder.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const extDir = path.join(rootDir, "extension");
const distDir = path.join(rootDir, "dist");

const manifestPath = path.join(extDir, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

// 1. Validate MV3 & Chrome Web Store best practices (zero red flags)
if (manifest.manifest_version !== 3) {
  throw new Error(`Expected manifest_version 3, got ${manifest.manifest_version}`);
}

const CWS_MAX_DESCRIPTION_LENGTH = 132;
if (typeof manifest.description !== "string" || manifest.description.trim().length === 0) {
  throw new Error("manifest.json must define a non-empty description");
}
if (manifest.description.length > CWS_MAX_DESCRIPTION_LENGTH) {
  throw new Error(
    `manifest.json description exceeds Chrome Web Store ${CWS_MAX_DESCRIPTION_LENGTH}-char limit (${manifest.description.length} chars)`
  );
}

const forbiddenPerms = new Set([
  "<all_urls>",
  "tabs",
  "cookies",
  "debugger",
  "history",
  "browsingData",
  "webNavigation",
  "management",
]);
for (const perm of manifest.permissions || []) {
  if (forbiddenPerms.has(perm)) {
    throw new Error(`Red-flag permission found in manifest.json: ${perm}`);
  }
}

for (const hp of manifest.host_permissions || []) {
  if (hp === "<all_urls>" || hp === "*://*/*" || hp === "http://*/*" || hp === "https://*/*") {
    throw new Error(`Overly broad host_permission found in manifest.json: ${hp}`);
  }
}

// 2. Verify every referenced file & icon exists
const requiredFiles = [
  manifest.background?.service_worker,
  manifest.action?.default_popup,
  ...Object.values(manifest.icons || {}),
  ...Object.values(manifest.action?.default_icon || {}),
].filter(Boolean);

for (const rel of requiredFiles) {
  const full = path.join(extDir, rel);
  if (!fs.existsSync(full)) {
    throw new Error(`Manifest references missing file: ${rel}`);
  }
}

// 3. Collect strictly production files (exclude tests/ and dotfiles)
const includeFiles = [];
function walk(dir, relBase = "") {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "tests" || entry.name === "node_modules") {
      continue;
    }
    const full = path.join(dir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      walk(full, rel);
    } else {
      includeFiles.push(rel);
    }
  }
}
walk(extDir);

// 4. Verify production extension text assets have zero unowned/local development URLs
const textExts = new Set([".json", ".js", ".html", ".css"]);
const forbiddenPatterns = [
  /127\.0\.0\.1/,
  /localhost/i,
  new RegExp(["tagpulse", "\\.dev"].join(""), "i"),
  new RegExp(["buy\\.polar", "\\.sh"].join(""), "i"),
];
for (const rel of includeFiles) {
  if (!textExts.has(path.extname(rel).toLowerCase())) continue;
  const content = fs.readFileSync(path.join(extDir, rel), "utf8");
  for (const forbidden of forbiddenPatterns) {
    if (forbidden.test(content)) {
      throw new Error(`Forbidden URL/pattern (${forbidden}) detected in extension/${rel}`);
    }
  }
}

fs.mkdirSync(distDir, { recursive: true });
const zipName = `tagpulse-auditor-v${manifest.version}.zip`;
const zipPath = path.join(distDir, zipName);

// Create cross-platform standard ZIP with forward-slash paths and deterministic timestamps using Python stdlib zipfile
const pyScript = `
import json, os, sys, zipfile
ext_dir, zip_path, files_json = sys.argv[1], sys.argv[2], sys.argv[3]
files = json.loads(files_json)
with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for rel in sorted(files):
        full = os.path.join(ext_dir, rel)
        info = zipfile.ZipInfo(filename=rel, date_time=(2026, 12, 26, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o644 << 16
        with open(full, "rb") as fh:
            zf.writestr(info, fh.read())
print(f"Packaged {len(files)} files -> {zip_path}")
`;

const pythonBin = process.platform === "win32" ? "python" : "python3";
execFileSync(pythonBin, ["-c", pyScript, extDir, zipPath, JSON.stringify(includeFiles)], {
  stdio: "inherit",
});

const zipBytes = fs.readFileSync(zipPath);
const sha256 = crypto.createHash("sha256").update(zipBytes).digest("hex");
console.log(`Size: ${zipBytes.length} bytes`);
console.log(`SHA-256: ${sha256}`);
