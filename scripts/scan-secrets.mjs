#!/usr/bin/env node
/**
 * Zero-dependency secret scanner for commits, pushes and full-history audits.
 *
 * Modes:
 *   node scripts/scan-secrets.mjs             scan the working tree (tracked + untracked, honouring .gitignore)
 *   node scripts/scan-secrets.mjs --staged    scan staged content only (pre-commit hook)
 *   node scripts/scan-secrets.mjs --pre-push  scan objects introduced by the push (pre-push hook, reads git stdin)
 *   node scripts/scan-secrets.mjs --history   scan every blob reachable from any local ref
 *
 * Findings print only the rule, path and line number — never the matched text.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const MAX_BYTES = 2 * 1024 * 1024;
const mode = process.argv.includes("--staged")
  ? "staged"
  : process.argv.includes("--pre-push")
    ? "pre-push"
    : process.argv.includes("--history")
      ? "history"
      : "working";

const ALLOWED_ENV_FILES = new Set([".env.example", ".env.sample", ".env.template"]);
const SENSITIVE_FILE_RE =
  /^(?:\.env(?:\..+)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|[^/]+\.(?:pem|key|p12|pfx|jks|keystore)|credentials\.json|service-account[^/]*\.json)$/i;

function isForbiddenPath(filePath) {
  const base = path.posix.basename(filePath);
  if (ALLOWED_ENV_FILES.has(base)) return false;
  return SENSITIVE_FILE_RE.test(base);
}

const SIMPLE_RULES = [
  { id: "private-key", re: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/ },
  { id: "github-token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/ },
  { id: "aws-access-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: "slack-token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: "stripe-key", re: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/ },
  { id: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: "llm-api-key", re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}\b/ },
  { id: "upstash-token", re: /\bgQAAAA[A-Za-z0-9_=-]{20,}\b/ },
  { id: "supabase-access-token", re: /\bsbp_[A-Za-z0-9]{20,}\b/ },
  { id: "jwt", re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/ },
];

const URL_RE = /\b(?:postgres(?:ql)?|rediss?|mongodb(?:\+srv)?|mysql|mariadb|amqps?|https?|ftps?):\/\/[^\s"'`<>|)\]]+/gi;
const GENERIC_ASSIGN_RE =
  /\b([A-Za-z][A-Za-z0-9_.-]{0,48})\s*(?::=|[:=])\s*["'`]?([A-Za-z0-9_\-+=./@%]{16,})["'`]?/g;
const GENERIC_KEY_RE =
  /(?:password|passwd|pwd|secret|token|api[-_]?key|apikey|private[-_]?key|access[-_]?key|client[-_]?secret|auth[-_]?token|signing[-_]?key|encryption[-_]?key|webhook[-_]?url|connection[-_]?string|database[-_]?url|redis[-_]?url)/i;
const PLACEHOLDER_RE =
  /(?:example|sample|placeholder|change[-_]?me|redacted|dummy|fake|not[-_]?secret|your[-_]|replace[-_]|insert[-_]|xxxxx|todo|test[-_]?token|test[-_]?secret|test[-_]?pass|steward-test|local[-_]?dev|localhost|not-a-secret)/i;

function isPlaceholder(value) {
  const v = String(value ?? "").trim().replace(/^["'`]|["'`]$/g, "");
  if (!v) return true;
  if (PLACEHOLDER_RE.test(v)) return true;
  if (/^(?:process\.env|import\.meta\.env|env\.|os\.environ|config\.|opts\.|options\.|this\.)/.test(v)) return true;
  if (/^<[^>]*>$|^\$\{[^}]*\}$|^\$[A-Z_][A-Z0-9_]*$/.test(v)) return true;
  // Dotted identifier chains without digits (e.g. req.body.sessionToken) are code, not credentials.
  if (/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+$/.test(v) && !/[0-9]/.test(v)) return true;
  return false;
}

function isSecretUrl(raw) {
  const cleaned = raw.replace(/[.,;:]+$/, "");
  let url;
  try {
    url = new URL(cleaned);
  } catch {
    return false;
  }
  if (!url.password) return false;
  let decoded;
  try {
    decoded = decodeURIComponent(url.password);
  } catch {
    decoded = url.password;
  }
  if (!decoded) return false;
  const host = url.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local") ||
    host.endsWith(".example") ||
    host === "example.com"
  ) {
    return false;
  }
  if (isPlaceholder(decoded)) return false;
  if (/^(?:password|passwd|secret|token|redacted|changeme|change_me|example|sample)$/i.test(decoded)) return false;
  return true;
}

function scanLine(line) {
  const hits = new Set();
  for (const rule of SIMPLE_RULES) {
    if (rule.re.test(line)) hits.add(rule.id);
  }
  URL_RE.lastIndex = 0;
  for (let m = URL_RE.exec(line); m; m = URL_RE.exec(line)) {
    if (isSecretUrl(m[0])) hits.add("connection-url-with-password");
  }
  GENERIC_ASSIGN_RE.lastIndex = 0;
  for (let m = GENERIC_ASSIGN_RE.exec(line); m; m = GENERIC_ASSIGN_RE.exec(line)) {
    const key = m[1];
    const value = m[2];
    if (!GENERIC_KEY_RE.test(key)) continue;
    if (isPlaceholder(value)) continue;
    hits.add("credential-assignment");
  }
  return [...hits];
}

function scanText(text) {
  const findings = [];
  if (!text) return findings;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const hits = scanLine(lines[i]);
    for (const rule of hits) findings.push({ rule, line: i + 1 });
  }
  return findings;
}

function git(args, options = {}) {
  return execFileSync("git", args, {
    encoding: options.buffer ? "buffer" : "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
    ...(options.input !== undefined ? { input: options.input } : {}),
  });
}

const findings = new Map();
function addFinding(rule, filePath, line) {
  const key = `${rule}|${filePath}|${line}`;
  if (!findings.has(key)) findings.set(key, { rule, path: filePath, line });
}

function scanBuffer(buffer, filePath) {
  if (!buffer || buffer.length === 0 || buffer.length > MAX_BYTES) return;
  if (buffer.includes(0)) return; // binary
  if (isForbiddenPath(filePath)) addFinding("sensitive-filename", filePath, 0);
  const text = buffer.toString("utf8");
  for (const finding of scanText(text)) addFinding(finding.rule, filePath, finding.line);
}

function readWorkingTree() {
  const listed = git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  const files = [...new Set(listed.split("\0").filter(Boolean))];
  for (const file of files) {
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > MAX_BYTES) continue;
      scanBuffer(fs.readFileSync(file), file);
    } catch {
      /* deleted in worktree or unreadable */
    }
  }
  if (isForbiddenLocalState()) {
    for (const file of [".env", ".env.local", ".env.staging.local"]) {
      // Only flag these if they are actually tracked in the index.
      try {
        const tracked = git(["ls-files", "--error-unmatch", file]);
        if (tracked) addFinding("sensitive-filename", file, 0);
      } catch {
        /* untracked/ignored files are expected for local env files */
      }
    }
  }
}

function isForbiddenLocalState() {
  return true;
}

function readStaged() {
  const listed = git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]);
  for (const file of [...new Set(listed.split("\0").filter(Boolean))]) {
    if (isForbiddenPath(file)) {
      addFinding("sensitive-filename", file, 0);
      continue;
    }
    try {
      const buffer = git(["show", `:${file}`], { buffer: true });
      scanBuffer(buffer, file);
    } catch {
      /* path missing from index or unreadable */
    }
  }
}

function parseRevObjects(output) {
  const records = [];
  for (const line of output.split("\n")) {
    if (!line) continue;
    const space = line.indexOf(" ");
    const sha = space === -1 ? line : line.slice(0, space);
    const filePath = space === -1 ? "" : line.slice(space + 1);
    if (/^[0-9a-f]{40}$/.test(sha)) records.push({ sha, path: filePath });
  }
  const unique = new Map();
  for (const record of records) {
    if (!unique.has(record.sha)) unique.set(record.sha, record.path);
    else if (!unique.get(record.sha) && record.path) unique.set(record.sha, record.path);
  }
  if (unique.size === 0) return [];
  const input = [...unique.entries()].map(([sha, p]) => (p ? `${sha} ${p}` : sha)).join("\n") + "\n";
  const checked = git(
    ["cat-file", "--batch-check=%(objecttype) %(objectsize) %(objectname) %(rest)"],
    { input },
  );
  const blobs = [];
  for (const line of checked.split("\n")) {
    const match = /^(blob) (\d+) ([0-9a-f]{40})(?: (.*))?$/.exec(line);
    if (!match) continue;
    const size = Number(match[2]);
    if (size <= 0 || size > MAX_BYTES) continue;
    blobs.push({ sha: match[3], size, path: match[4] || "" });
  }
  return blobs;
}

function scanObjects(revArgs) {
  const output = git(["rev-list", "--objects", ...revArgs]);
  const blobs = parseRevObjects(output);
  const seenBlob = new Map();
  for (const blob of blobs) {
    if (blob.path && isForbiddenPath(blob.path)) addFinding("sensitive-filename", blob.path, 0);
    if (seenBlob.has(blob.sha)) {
      const cached = seenBlob.get(blob.sha);
      for (const finding of cached) addFinding(finding.rule, blob.path || "(unknown path)", finding.line);
      continue;
    }
    let buffer;
    try {
      buffer = git(["cat-file", "blob", blob.sha], { buffer: true });
    } catch {
      continue;
    }
    if (!buffer || buffer.includes(0)) continue;
    const found = scanText(buffer.toString("utf8"));
    seenBlob.set(blob.sha, found);
    for (const finding of found) addFinding(finding.rule, blob.path || "(unknown path)", finding.line);
  }
  return new Set(seenBlob.keys());
}

function scanAllObjects(scannedBlobs) {
  const listed = git(["cat-file", "--batch-all-objects", "--batch-check=%(objecttype) %(objectname) %(objectsize)"]);
  for (const line of listed.split("\n")) {
    const match = /^blob ([0-9a-f]{40}) (\d+)$/.exec(line);
    if (!match) continue;
    const sha = match[1];
    const size = Number(match[2]);
    if (size <= 0 || size > MAX_BYTES || scannedBlobs.has(sha)) continue;
    let buffer;
    try {
      buffer = git(["cat-file", "blob", sha], { buffer: true });
    } catch {
      continue;
    }
    if (!buffer || buffer.includes(0)) continue;
    const found = scanText(buffer.toString("utf8"));
    for (const finding of found) {
      addFinding(finding.rule, `(git object ${sha.slice(0, 12)})`, finding.line);
    }
  }
}

function readHistory() {
  const scanned = scanObjects(["--all"]);
  // Also inspect dangling/unreachable blobs so a pre-cleanup leak cannot hide in the object database.
  scanAllObjects(scanned);
}

function isCommit(sha) {
  try {
    git(["cat-file", "-e", `${sha}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

function readPrePush() {
  let input = "";
  try {
    if (!process.stdin.isTTY) input = fs.readFileSync(0, "utf8");
  } catch {
    input = "";
  }
  const lines = input.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) {
    // Manual invocation without ref data: audit everything reachable.
    scanObjects(["--all"]);
    return;
  }
  const zero = /^0+$/;
  const scanned = new Set();
  for (const line of lines) {
    const [localRef, localSha, remoteRef, remoteSha] = line.split(/\s+/);
    if (!localSha || zero.test(localSha) || !localRef?.startsWith("refs/")) continue;
    if (!isCommit(localSha)) continue;
    const revArgs = [localSha];
    if (remoteSha && !zero.test(remoteSha) && isCommit(remoteSha)) revArgs.push("--not", remoteSha);
    const key = revArgs.join(" ");
    if (scanned.has(key)) continue;
    scanned.add(key);
    scanObjects(revArgs);
  }
}

try {
  if (mode === "staged") readStaged();
  else if (mode === "history") readHistory();
  else if (mode === "pre-push") readPrePush();
  else readWorkingTree();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Secret scan could not run: ${message.split("\n")[0]}`);
  process.exit(2);
}

if (findings.size > 0) {
  const list = [...findings.values()];
  console.error(`Secret scan failed — ${list.length} potential secret finding${list.length === 1 ? "" : "s"} (values hidden):`);
  for (const finding of list.slice(0, 80)) {
    const location = finding.line > 0 ? `${finding.path}:${finding.line}` : finding.path;
    console.error(` - [${finding.rule}] ${location}`);
  }
  if (list.length > 80) console.error(` … and ${list.length - 80} more`);
  console.error("Remove the secret, rotate it if it was ever exposed, and retry.");
  process.exit(1);
}
const labels = {
  staged: "staged changes",
  "pre-push": "commits being pushed",
  history: "all local history and git objects",
  working: "working tree",
};
console.log(`Secret scan passed: no secrets detected in ${labels[mode]}.`);
