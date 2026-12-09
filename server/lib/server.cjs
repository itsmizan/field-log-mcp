"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { PHASES, ITEMS, PROOF_TYPES, SEED_ORDER_VERSION } = require("./lib/roadmap");
const CRITERIA = require("./lib/criteria");
const { createMcp } = require("./lib/mcp");

const ROOT = __dirname;
const PUBLIC_DIR =
  process.env.MILOG_PUBLIC ||
  (fs.existsSync(path.join(ROOT, "public"))
    ? path.join(ROOT, "public")
    : path.join(ROOT, "..", "milog"));
const DATA_DIR = process.env.MILOG_DATA || path.join(ROOT, "..", "milog-data");
const PROOFS_DIR = path.join(DATA_DIR, "proofs");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");

const MAX_BODY = 6 * 1024 * 1024;
const MAX_IMAGE = 3 * 1024 * 1024;

fs.mkdirSync(PROOFS_DIR, { recursive: true });

/* ---------- config / token ---------- */

function writeConfig(config) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(CONFIG_FILE, 0o600);
  } catch {}
}

function loadConfig() {
  let config = null;
  try {
    config = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch {}
  if (!config || typeof config !== "object" || Array.isArray(config)) config = {};
  let changed = false;
  if (!config.adminToken) {
    config.adminToken = crypto.randomBytes(24).toString("hex");
    changed = true;
    console.error("[milog] generated admin token in config.json");
  }
  if (!config.mcpToken) {
    config.mcpToken = crypto.randomBytes(24).toString("hex");
    changed = true;
    console.error("[milog] generated MCP token in config.json");
  }
  if (changed) writeConfig(config);
  return config;
}

const config = loadConfig();
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || config.adminToken;
let MCP_TOKEN = process.env.MCP_TOKEN || config.mcpToken;

/* ---------- state ---------- */

const BASE_ITEMS = new Map(ITEMS.map((item) => [item.id, item]));

function blankEntry() {
  return { status: "queued", startedAt: null, completedAt: null, proofs: [] };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function seedRoadmap() {
  return {
    seedVersion: SEED_ORDER_VERSION,
    order: ITEMS.map((item) => item.id),
    custom: {},
    edits: {},
    deleted: [],
    audit: [],
  };
}

// Phase 8 "Skip": scored, deliberately not run. Excluded from the progress
// counter, stats, and next-trial coaching; proof/start are refused.
const SKIP_PHASE_ID = (PHASES.find((p) => p.name === "Skip") || {}).id ?? 8;
const SKIP_PHASE = PHASES.find((p) => p.id === SKIP_PHASE_ID) || null;
function isSkipped(item) {
  return Boolean(item) && item.phase === SKIP_PHASE_ID;
}

function seedState() {
  const roadmap = seedRoadmap();
  return {
    version: 2,
    updatedAt: new Date().toISOString(),
    roadmap,
    items: Object.fromEntries(roadmap.order.map((id) => [id, blankEntry()])),
  };
}

function normalizeRoadmap(stateObj) {
  if (!isPlainObject(stateObj.roadmap)) stateObj.roadmap = seedRoadmap();
  const roadmap = stateObj.roadmap;

  if (!Array.isArray(roadmap.order)) roadmap.order = ITEMS.map((item) => item.id);
  if (!isPlainObject(roadmap.custom)) roadmap.custom = {};
  if (!isPlainObject(roadmap.edits)) roadmap.edits = {};
  if (!Array.isArray(roadmap.deleted)) roadmap.deleted = [];
  if (!Array.isArray(roadmap.audit)) roadmap.audit = [];

  roadmap.deleted = [...new Set(roadmap.deleted.filter((id) => typeof id === "string"))];
  let deleted = new Set(roadmap.deleted);

  // A ranked rebuild bumps SEED_ORDER_VERSION: adopt the seed order wholesale
  // (status/proofs stay keyed by id) instead of inserting items one by one.
  if (roadmap.seedVersion !== SEED_ORDER_VERSION) {
    roadmap.order = ITEMS.map((item) => item.id);
    roadmap.deleted = [];
    deleted = new Set();
    roadmap.seedVersion = SEED_ORDER_VERSION;
  }

  for (const id of Object.keys(roadmap.custom)) {
    if (BASE_ITEMS.has(id) || deleted.has(id)) delete roadmap.custom[id];
  }
  for (const id of Object.keys(roadmap.edits)) {
    if (!BASE_ITEMS.has(id) || deleted.has(id)) delete roadmap.edits[id];
  }

  const seen = new Set();
  roadmap.order = roadmap.order.filter((id) => {
    if (typeof id !== "string" || seen.has(id) || deleted.has(id)) return false;
    if (!BASE_ITEMS.has(id) && !isPlainObject(roadmap.custom[id])) return false;
    seen.add(id);
    return true;
  });

  // A new base trial shipped in code is inserted at its default position.
  // A base trial the owner deleted stays deleted.
  for (const item of ITEMS) {
    if (seen.has(item.id) || deleted.has(item.id)) continue;
    let index = roadmap.order.length;
    for (let i = ITEMS.indexOf(item) + 1; i < ITEMS.length; i += 1) {
      const found = roadmap.order.indexOf(ITEMS[i].id);
      if (found !== -1) {
        index = found;
        break;
      }
    }
    roadmap.order.splice(index, 0, item.id);
    seen.add(item.id);
  }

  return roadmap;
}

function resolveProofTypes(item) {
  const requested = Array.isArray(item.proofTypes)
    ? new Set(item.proofTypes.filter((id) => typeof id === "string"))
    : null;
  return PROOF_TYPES.filter((type) => {
    if (item.id === "mas" && type.id === "repo") return false;
    return !requested || requested.has(type.id);
  });
}

function computeItems(stateObj) {
  const deleted = new Set(stateObj.roadmap.deleted);
  const order = stateObj.roadmap.order.filter((id) => !deleted.has(id));
  // Global rank by score among main (non-Skip) trials; ties keep roadmap order.
  const rankOf = new Map();
  order
    .map((id) => BASE_ITEMS.get(id))
    .filter((item) => item && !isSkipped(item))
    .sort((a, b) => b.score - a.score)
    .forEach((item, i) => rankOf.set(item.id, i + 1));
  return order
    .map((id, index) => {
      const base = BASE_ITEMS.get(id) || {};
      const edit = stateObj.roadmap.edits[id] || {};
      const custom = stateObj.roadmap.custom[id] || {};
      const merged = { ...base, ...edit, ...custom, id };
      return {
        ...merged,
        step: index + 1,
        links: Array.isArray(merged.links) ? merged.links : [],
        warning: merged.warning || null,
        score: Number.isFinite(merged.score) ? merged.score : 0,
        tier: merged.tier || "C",
        time: merged.time || "1 hour",
        bestProof: merged.bestProof || "repo",
        doneWhen:
          merged.doneWhen ||
          CRITERIA[id] ||
          `Attach a ${merged.bestProof || "repo"} proof.`,
        rank: rankOf.get(id) || null,
        skipped: isSkipped(merged),
        proofTypes: resolveProofTypes(merged),
      };
    });
}

function allItems() {
  return computeItems(state);
}

function loadState() {
  let loaded;
  try {
    loaded = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch {
    loaded = seedState();
  }
  if (!isPlainObject(loaded) || !isPlainObject(loaded.items)) loaded = seedState();
  const roadmapBefore = JSON.stringify(loaded.roadmap || null);
  migrationPending = loaded.version !== 2 || !isPlainObject(loaded.roadmap);
  normalizeRoadmap(loaded);
  loaded.version = 2;
  if (!migrationPending && JSON.stringify(loaded.roadmap) !== roadmapBefore) {
    migrationPending = true;
  }
  for (const item of computeItems(loaded)) {
    if (!isPlainObject(loaded.items[item.id])) loaded.items[item.id] = blankEntry();
    loaded.items[item.id].proofs = Array.isArray(loaded.items[item.id].proofs)
      ? loaded.items[item.id].proofs
      : [];
  }
  return loaded;
}

let migrationPending = false;
let state = loadState();

function saveState() {
  state.updatedAt = new Date().toISOString();
  const tmp = `${STATE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, STATE_FILE);
}

if (migrationPending) saveState();

/* ---------- derived views ---------- */

function deriveStatus(entry) {
  if (!entry) return "queued";
  const proofs = entry.proofs || [];
  if (proofs.some((p) => p.machine && p.verified)) return "verified";
  if (proofs.length > 0) return "attested";
  if (entry.status === "active") return "active";
  return "queued";
}

function publicState() {
  const items = allItems().map((item) => {
    const entry = state.items[item.id] || {};
    return {
      ...item,
      status: deriveStatus(entry),
      startedAt: entry.startedAt || null,
      completedAt: entry.completedAt || null,
      proofs: (entry.proofs || []).map((p) => ({
        id: p.id,
        type: p.type,
        url: p.url || null,
        note: p.note || "",
        at: p.at,
        machine: !!p.machine,
        verified: !!p.verified,
        detail: p.detail || "",
      })),
    };
  });

  const main = items.filter((i) => !i.skipped);
  const skipped = items.length - main.length;
  const done = main.filter((i) => i.status === "verified" || i.status === "attested").length;
  const verified = main.filter((i) => i.status === "verified").length;
  const attested = main.filter((i) => i.status === "attested").length;
  const active = main.filter((i) => i.status === "active").length;

  return {
    meta: {
      owner: "itsmizan",
      repoRoot: "https://github.com/itsmizan",
      total: main.length,
      skipped,
      entries: items.length,
      updatedAt: state.updatedAt,
    },
    stats: { done, verified, attested, active, queued: main.length - done - active },
    phases: PHASES,
    proofTypes: PROOF_TYPES,
    items,
  };
}

/* ---------- helpers ---------- */

function json(res, code, body) {
  const payload = JSON.stringify(body);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("Body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function bearer(req) {
  const header = req.headers.authorization || "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

function tokenMatches(token, expected) {
  if (!token || !expected) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function authorized(req) {
  return tokenMatches(bearer(req), ADMIN_TOKEN);
}

function authorizedToken(token) {
  return tokenMatches(token, MCP_TOKEN) || tokenMatches(token, ADMIN_TOKEN);
}

function clientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.socket.remoteAddress || "unknown";
}

const buckets = new Map();
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket || now - bucket.start > windowMs) {
    bucket = { start: now, count: 0 };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  if (buckets.size > 5000) {
    for (const [bucketKey, value] of buckets) {
      if (now - value.start > windowMs) buckets.delete(bucketKey);
    }
  }
  return bucket.count <= limit;
}

function publicBase(req) {
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/+$/, "");
  const host = String(req.headers.host || "");
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return `http://${host}`;
  return "https://milog.hamizan.my.id";
}

function isHttpUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

async function verifyRepo(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, detail: "Not a valid URL." };
  }
  if (u.hostname !== "github.com" && u.hostname !== "www.github.com") {
    return { ok: false, detail: "Repository proof must be a github.com URL." };
  }
  const parts = u.pathname.split("/").filter(Boolean);
  if (parts.length !== 2) {
    return { ok: false, detail: "Point to the repository root, not a file or issue." };
  }
  const [owner, repoRaw] = parts;
  const repo = repoRaw.replace(/\.git$/, "");
  if (owner.toLowerCase() !== "itsmizan") {
    return { ok: false, detail: `Owner must be itsmizan, not ${owner}.` };
  }
  if (repo.toLowerCase() === "itsmizan") {
    return { ok: false, detail: "Point to a repository, not the profile." };
  }
  try {
    const res = await fetch(`https://github.com/${owner}/${repo}`, {
      method: "HEAD",
      redirect: "follow",
      signal: AbortSignal.timeout(9000),
      headers: { "User-Agent": "milog/1.2" },
    });
    if (!res.ok) {
      return { ok: false, detail: `GitHub returned ${res.status} for ${owner}/${repo}.` };
    }
    return { ok: true, detail: `github.com/${owner}/${repo}` };
  } catch {
    return { ok: false, detail: "Could not reach GitHub to verify. Try again." };
  }
}

function saveImage(dataUrl) {
  const match = /^data:(image\/(png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl || "");
  if (!match) {
    const err = new Error("Image must be a PNG, JPEG or WebP data URL.");
    err.status = 400;
    throw err;
  }
  const ext = match[2] === "jpeg" ? "jpg" : match[2];
  const buffer = Buffer.from(match[3].replace(/\s/g, ""), "base64");
  if (buffer.length > MAX_IMAGE) {
    const err = new Error("Image is larger than 3 MB.");
    err.status = 413;
    throw err;
  }
  const name = `${crypto.randomUUID()}.${ext}`;
  fs.writeFileSync(path.join(PROOFS_DIR, name), buffer);
  return `/proofs/${name}`;
}

function deleteProofImage(url) {
  if (!url || !url.startsWith("/proofs/")) return;
  const name = path.basename(url);
  if (!/^[a-f0-9-]+\.(png|jpg|webp)$/i.test(name)) return;
  try {
    fs.rmSync(path.join(PROOFS_DIR, name), { force: true });
  } catch {}
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

function serveFile(res, filePath, { cache = "no-cache" } = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Content-Length": stat.size,
    "Cache-Control": cache,
  });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

/* ---------- writes ---------- */

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function getPublicItem(id) {
  return publicState().items.find((item) => item.id === id) || null;
}

function findItem(id) {
  return allItems().find((item) => item.id === id) || null;
}

function setStatus(id, status) {
  const item = findItem(id);
  if (!item) throw httpError(404, "Unknown item.");
  if (isSkipped(item) && status === "active") {
    throw httpError(400, "Skipped items are not run. This trial lives in the Skip bench.");
  }
  const entry = state.items[item.id];
  if (!entry) throw httpError(404, "Unknown item.");
  if (status === "active") {
    entry.status = "active";
    entry.startedAt = entry.startedAt || new Date().toISOString();
  } else if (status === "queued") {
    if (entry.proofs.length === 0) {
      entry.status = "queued";
      entry.startedAt = null;
    }
  } else if (status === "reset") {
    for (const proof of entry.proofs) deleteProofImage(proof.url);
    entry.status = "queued";
    entry.startedAt = null;
    entry.completedAt = null;
    entry.proofs = [];
  } else {
    throw httpError(400, "Unknown status.");
  }
  saveState();
  return getPublicItem(item.id);
}

async function addProof(id, body) {
  const item = findItem(id);
  if (!item) throw httpError(404, "Unknown item.");
  if (item.id === "mas" && body.type === "repo") {
    throw httpError(400, "MAS is a documented refusal: no repo proof.");
  }
  if (isSkipped(item)) {
    throw httpError(400, "Skipped items do not take proof. This trial lives in the Skip bench.");
  }
  if (!item.proofTypes.some((type) => type.id === body.type)) {
    throw httpError(400, `Proof type ${body.type} is not allowed for this trial.`);
  }

  const note = String(body.note || "").slice(0, 600);
  let proofUrl = body.url ? String(body.url).slice(0, 500) : "";
  if (proofUrl && !isHttpUrl(proofUrl)) {
    throw httpError(400, "Proof URL must start with http or https.");
  }

  const proof = {
    id: crypto.randomUUID(),
    type: body.type,
    url: proofUrl || null,
    note,
    at: new Date().toISOString(),
    machine: body.type === "repo",
    verified: false,
    detail: "",
  };

  if (body.type === "repo") {
    if (!proofUrl) throw httpError(400, "Repository URL required.");
    const check = await verifyRepo(proofUrl);
    if (!check.ok) throw httpError(400, check.detail);
    proof.verified = true;
    proof.detail = check.detail;
  }

  if (body.type === "screenshot") {
    if (body.image) {
      proofUrl = saveImage(body.image);
      proof.url = proofUrl;
    }
    if (!proof.url) throw httpError(400, "Upload an image or paste an image URL.");
  }

  if (body.type === "opencode" && !note && !proof.url) {
    throw httpError(400, "Paste the session id or a link.");
  }

  if (body.type === "link" && !proof.url) {
    throw httpError(400, "Public link required.");
  }

  const entry = state.items[item.id];
  entry.proofs.push(proof);
  entry.status = "done";
  entry.completedAt = entry.completedAt || new Date().toISOString();
  if (!entry.startedAt) entry.startedAt = entry.completedAt;
  saveState();

  return { proof, item: getPublicItem(item.id) };
}

function removeProof(id, proofId) {
  const entry = state.items[id];
  if (!entry) throw httpError(404, "Unknown item.");
  const removed = entry.proofs.find((proof) => proof.id === proofId);
  if (!removed) return { removed: false, item: getPublicItem(id) };
  deleteProofImage(removed.url);
  entry.proofs = entry.proofs.filter((proof) => proof.id !== proofId);
  if (entry.proofs.length === 0) {
    entry.status = "active";
    entry.completedAt = null;
  }
  saveState();
  return { removed: true, item: getPublicItem(id) };
}

/* ---------- roadmap writes ---------- */

const TRIAL_TEXT_FIELDS = {
  name: 80,
  tagline: 120,
  what: 800,
  why: 800,
  time: 40,
  doneWhen: 400,
};

function normalizeTrialFields(input, { requireAll = false } = {}) {
  const out = {};
  const has = (key) =>
    Object.prototype.hasOwnProperty.call(input, key) &&
    input[key] !== undefined &&
    input[key] !== null &&
    input[key] !== "";

  for (const [key, max] of Object.entries(TRIAL_TEXT_FIELDS)) {
    if (!has(key)) {
      if (requireAll) throw httpError(400, `${key} is required.`);
      continue;
    }
    const value = String(input[key]).trim();
    if (!value) throw httpError(400, `${key} is required.`);
    if (value.length > max) throw httpError(400, `${key} is too long.`);
    out[key] = value;
  }

  if (Object.prototype.hasOwnProperty.call(input, "warning")) {
    const warning = String(input.warning || "").trim();
    if (warning.length > 300) throw httpError(400, "warning is too long.");
    out.warning = warning;
  }

  if (has("phase")) {
    const phase = Number(input.phase);
    if (!Number.isInteger(phase) || !PHASES.some((p) => p.id === phase)) {
      throw httpError(400, `phase must be 1 to ${PHASES.length}.`);
    }
    out.phase = phase;
  } else if (requireAll) {
    throw httpError(400, "phase is required.");
  }

  if (has("score")) {
    const score = Number(input.score);
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      throw httpError(400, "score must be 0 to 100.");
    }
    out.score = Math.round(score * 10) / 10;
  } else if (requireAll) {
    throw httpError(400, "score is required.");
  }

  if (has("tier")) {
    if (!["S", "A", "B", "C"].includes(input.tier)) {
      throw httpError(400, "tier must be S, A, B or C.");
    }
    out.tier = input.tier;
  } else if (requireAll) {
    throw httpError(400, "tier is required.");
  }

  if (has("bestProof")) {
    if (!PROOF_TYPES.some((type) => type.id === input.bestProof)) {
      throw httpError(400, "bestProof must be repo, screenshot, opencode or link.");
    }
    out.bestProof = input.bestProof;
  } else if (requireAll) {
    throw httpError(400, "bestProof is required.");
  }

  if (has("links")) {
    if (!Array.isArray(input.links)) throw httpError(400, "links must be an array.");
    if (input.links.length > 8) throw httpError(400, "links is limited to 8 entries.");
    out.links = input.links.map((link) => {
      if (!isPlainObject(link)) throw httpError(400, "Each link must be an object.");
      const label = String(link.label || "").trim();
      const url = String(link.url || "").trim();
      if (!label || label.length > 40) {
        throw httpError(400, "Each link needs a label of 40 characters or fewer.");
      }
      if (!url || url.length > 500 || !isHttpUrl(url)) {
        throw httpError(400, "Each link needs an http or https URL.");
      }
      return { label, url };
    });
  }

  if (has("proofTypes")) {
    if (!Array.isArray(input.proofTypes) || input.proofTypes.length < 1 || input.proofTypes.length > 4) {
      throw httpError(400, "proofTypes must be an array of 1 to 4 ids.");
    }
    const ids = [...new Set(input.proofTypes)];
    if (ids.some((id) => !PROOF_TYPES.some((type) => type.id === id))) {
      throw httpError(400, "proofTypes contains an unknown id.");
    }
    out.proofTypes = ids;
  }

  return out;
}

function auditRoadmap(action, id, fields) {
  state.roadmap.audit.push({
    at: new Date().toISOString(),
    action,
    id,
    fields: Object.keys(fields || {}),
  });
  if (state.roadmap.audit.length > 200) {
    state.roadmap.audit.splice(0, state.roadmap.audit.length - 200);
  }
}

function phaseRange(phase) {
  const indexes = [];
  state.roadmap.order.forEach((id, index) => {
    const item = findItem(id);
    if (item && item.phase === phase) indexes.push(index);
  });
  return indexes.length ? [indexes[0], indexes[indexes.length - 1]] : null;
}

function insertionIndexForCreate(phase, step) {
  const order = state.roadmap.order;
  if (step != null) {
    if (!Number.isInteger(step) || step < 1 || step > order.length + 1) {
      throw httpError(400, `step must be 1 to ${order.length + 1}.`);
    }
    const index = step - 1;
    const prev = order[index - 1] ? findItem(order[index - 1]) : null;
    const next = order[index] ? findItem(order[index]) : null;
    if (prev && next && prev.phase !== phase && next.phase !== phase) {
      throw httpError(
        400,
        `Step ${step} sits between phase ${prev.phase} and phase ${next.phase}. Choose one of those phases.`
      );
    }
    if (prev && !next && prev.phase !== phase) {
      throw httpError(
        400,
        `Step ${step} is after phase ${prev.phase}. Append to that phase or choose an earlier step.`
      );
    }
    if (!prev && next && next.phase !== phase) {
      throw httpError(
        400,
        `Step ${step} is before phase ${next.phase}. Choose phase ${next.phase} or a later step.`
      );
    }
    return index;
  }

  const range = phaseRange(phase);
  if (range) return range[1] + 1;

  for (let i = 0; i < order.length; i += 1) {
    const item = findItem(order[i]);
    if (item && item.phase > phase) return i;
  }
  return order.length;
}

function createTrial(input) {
  const id = String(input.id || "").trim().toLowerCase();
  if (id.length < 2 || id.length > 60 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) {
    throw httpError(400, "id must be a lowercase slug, 2 to 60 characters.");
  }
  if (BASE_ITEMS.has(id) || state.roadmap.order.includes(id) || state.roadmap.custom[id]) {
    throw httpError(409, `A trial with id ${id} already exists.`);
  }

  const fields = normalizeTrialFields(input, { requireAll: true });
  const step = input.step == null ? null : Number(input.step);
  const index = insertionIndexForCreate(fields.phase, step);

  state.roadmap.order.splice(index, 0, id);
  state.roadmap.custom[id] = fields;
  state.items[id] = blankEntry();
  auditRoadmap("create", id, fields);
  saveState();
  return getPublicItem(id);
}

function reorderTrial(id, stepInput, phaseInput) {
  const item = findItem(id);
  if (!item) throw httpError(404, `Unknown trial: ${id}.`);
  const order = state.roadmap.order;
  const step = Number(stepInput);
  if (!Number.isInteger(step) || step < 1 || step > order.length) {
    throw httpError(400, `step must be 1 to ${order.length}.`);
  }
  const phase = phaseInput == null ? item.phase : Number(phaseInput);
  if (!Number.isInteger(phase) || !PHASES.some((p) => p.id === phase)) {
    throw httpError(400, `phase must be 1 to ${PHASES.length}.`);
  }

  const current = order.indexOf(id);
  const nextOrder = order.slice();
  nextOrder.splice(current, 1);
  const index = step - 1;
  const prev = nextOrder[index - 1] ? findItem(nextOrder[index - 1]) : null;
  const next = nextOrder[index] ? findItem(nextOrder[index]) : null;
  if (prev && next && prev.phase !== phase && next.phase !== phase) {
    throw httpError(
      400,
      `Step ${step} sits between phase ${prev.phase} and phase ${next.phase}. Pass one of those phases.`
    );
  }
  if (prev && !next && prev.phase !== phase) {
    throw httpError(
      400,
      `Step ${step} is in phase ${prev.phase}. Pass phase ${prev.phase} or choose an earlier step.`
    );
  }
  if (!prev && next && next.phase !== phase) {
    throw httpError(
      400,
      `Step ${step} is in phase ${next.phase}. Pass phase ${next.phase} or choose a later step.`
    );
  }
  nextOrder.splice(index, 0, id);
  state.roadmap.order = nextOrder;

  if (phase !== item.phase) {
    if (BASE_ITEMS.has(id)) {
      state.roadmap.edits[id] = { ...(state.roadmap.edits[id] || {}), phase };
    } else {
      state.roadmap.custom[id] = { ...(state.roadmap.custom[id] || {}), phase };
    }
  }
  auditRoadmap("reorder", id, { step, phase });
  saveState();
  return getPublicItem(id);
}

function updateTrial(id, input) {
  const item = findItem(id);
  if (!item) throw httpError(404, `Unknown trial: ${id}.`);
  if (input.phase !== undefined || input.step !== undefined) {
    throw httpError(400, "Use milog_reorder_trial to change step or phase.");
  }
  const fields = normalizeTrialFields(input);
  if (!Object.keys(fields).length) throw httpError(400, "No fields to update.");
  if (BASE_ITEMS.has(id)) {
    state.roadmap.edits[id] = { ...(state.roadmap.edits[id] || {}), ...fields };
  } else {
    state.roadmap.custom[id] = { ...(state.roadmap.custom[id] || {}), ...fields };
  }
  auditRoadmap("update", id, fields);
  saveState();
  return getPublicItem(id);
}

function deleteTrial(id, confirm) {
  const item = findItem(id);
  if (!item) throw httpError(404, `Unknown trial: ${id}.`);
  if (confirm !== id) throw httpError(400, `Set confirm to "${id}" to delete this trial.`);
  const index = state.roadmap.order.indexOf(id);
  if (index === -1) throw httpError(404, `Unknown trial: ${id}.`);
  state.roadmap.order.splice(index, 1);
  const entry = state.items[id];
  if (entry) {
    for (const proof of entry.proofs || []) deleteProofImage(proof.url);
  }
  delete state.items[id];
  delete state.roadmap.custom[id];
  delete state.roadmap.edits[id];
  if (BASE_ITEMS.has(id) && !state.roadmap.deleted.includes(id)) {
    state.roadmap.deleted.push(id);
  }
  auditRoadmap("delete", id, {});
  saveState();
  return { id, deleted: true };
}

/* ---------- API ---------- */

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/state") {
    return json(res, 200, publicState());
  }

  if (req.method === "POST" && url.pathname === "/api/auth") {
    if (!rateLimit(`auth:${clientIp(req)}`, 20, 60_000)) {
      return json(res, 429, { ok: false, error: "Too many attempts. Wait a minute." });
    }
    const body = await readBody(req);
    if (!tokenMatches(String(body.token || ""), ADMIN_TOKEN)) {
      return json(res, 401, { ok: false, error: "Wrong token." });
    }
    return json(res, 200, { ok: true });
  }

  if (req.method === "GET" && url.pathname === "/api/mcp-access") {
    if (!authorized(req)) return json(res, 401, { ok: false, error: "Owner token required." });
    return json(res, 200, {
      ok: true,
      endpoint: `${publicBase(req)}/mcp`,
      token: MCP_TOKEN,
      source: process.env.MCP_TOKEN ? "env" : "config",
    });
  }

  if (req.method === "POST" && url.pathname === "/api/mcp-access/rotate") {
    if (!authorized(req)) return json(res, 401, { ok: false, error: "Owner token required." });
    if (process.env.MCP_TOKEN) {
      return json(res, 409, { ok: false, error: "MCP_TOKEN is set in the environment. Rotate it there." });
    }
    MCP_TOKEN = crypto.randomBytes(24).toString("hex");
    config.mcpToken = MCP_TOKEN;
    writeConfig(config);
    return json(res, 200, { ok: true, endpoint: `${publicBase(req)}/mcp`, token: MCP_TOKEN });
  }

  if (req.method === "POST" && url.pathname === "/api/item") {
    if (!authorized(req)) return json(res, 401, { ok: false, error: "Owner token required." });
    const body = await readBody(req);
    const item = setStatus(body.id, body.status);
    return json(res, 200, { ok: true, item });
  }

  if (req.method === "POST" && url.pathname === "/api/proof") {
    if (!authorized(req)) return json(res, 401, { ok: false, error: "Owner token required." });
    const body = await readBody(req);
    const out = await addProof(body.id, body);
    return json(res, 200, { ok: true, proof: out.proof, item: out.item });
  }

  if (req.method === "DELETE" && url.pathname === "/api/proof") {
    if (!authorized(req)) return json(res, 401, { ok: false, error: "Owner token required." });
    const body = await readBody(req);
    const out = removeProof(body.id, body.proofId);
    return json(res, 200, { ok: true, item: out.item });
  }

  return json(res, 404, { ok: false, error: "Unknown endpoint." });
}

const mcp = createMcp({
  phases: PHASES,
  proofTypes: PROOF_TYPES,
  publicState,
  addProof,
  removeProof,
  setStatus,
  createTrial,
  reorderTrial,
  updateTrial,
  deleteTrial,
  authorized: authorizedToken,
  rateLimit,
});

/* ---------- server ---------- */

const server = http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data: https:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
  );

  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const host = String(req.headers.host || "").toLowerCase().split(":")[0];
  const legacyHost = host === "proof-log.hamizan.my.id" || host === "www.proof-log.hamizan.my.id";

  if (
    legacyHost &&
    (req.method === "GET" || req.method === "HEAD") &&
    !url.pathname.startsWith("/api/") &&
    url.pathname !== "/mcp"
  ) {
    res.writeHead(301, {
      Location: `https://milog.hamizan.my.id${url.pathname}${url.search}`,
      "Cache-Control": "public, max-age=3600",
    });
    res.end();
    return;
  }

  try {
    if (url.pathname === "/mcp") {
      return await mcp.handle(req, res);
    }

    if (url.pathname.startsWith("/api/")) {
      return await handleApi(req, res, url);
    }

    if (url.pathname.startsWith("/proofs/")) {
      const name = path.basename(url.pathname);
      if (!/^[a-f0-9-]+\.(png|jpg|webp)$/i.test(name)) {
        return json(res, 404, { ok: false, error: "Not found." });
      }
      const served = serveFile(res, path.join(PROOFS_DIR, name), {
        cache: "public, max-age=31536000, immutable",
      });
      if (!served) json(res, 404, { ok: false, error: "Not found." });
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      return json(res, 405, { ok: false, error: "Method not allowed." });
    }

    const relative = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
    const filePath = path.resolve(PUBLIC_DIR, relative);
    if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== path.join(PUBLIC_DIR, "index.html")) {
      return json(res, 403, { ok: false, error: "Forbidden." });
    }
    if (serveFile(res, filePath)) return;

    // SPA-ish fallback for item deep links only.
    const first = url.pathname.split("/").filter(Boolean)[0];
    if (allItems().some((item) => item.id === first)) {
      if (serveFile(res, path.join(PUBLIC_DIR, "index.html"))) return;
    }
    json(res, 404, { ok: false, error: "Not found." });
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) console.error("[milog]", error);
    if (!res.headersSent) json(res, status, { ok: false, error: error.message || "Server error." });
    else res.end();
  }
});

const port = Number(process.env.PORT) || 3000;
server.listen(port, () => {
  console.log(`[milog] listening on :${port}`);
});

module.exports = server;
