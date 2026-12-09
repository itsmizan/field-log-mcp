"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "milog-test-"));

let child;
let adminToken;
let mcpToken;

function rpc(body, token) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(`${BASE}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function callTool(name, args, token) {
  const res = await rpc(
    { jsonrpc: "2.0", id: Math.floor(Math.random() * 100000), method: "tools/call", params: { name, arguments: args } },
    token
  );
  return res.json();
}

const PROBE = {
  id: "probe-trial",
  phase: 1,
  step: 3,
  name: "Probe trial",
  tagline: "A temporary row used by the test suite.",
  what: "A throwaway trial created through the owner write API.",
  why: "It proves insert, reorder, update and delete keep the order stable.",
  time: "5 min",
  score: 50,
  tier: "C",
  bestProof: "link",
  doneWhen: "A public link is attached.",
};

async function waitForServer() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${BASE}/api/state`);
      if (res.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Server did not start.");
}

test.before(async () => {
  child = spawn(process.execPath, ["server.cjs"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), MILOG_DATA: DATA },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitForServer();
  const config = JSON.parse(fs.readFileSync(path.join(DATA, "config.json"), "utf8"));
  adminToken = config.adminToken;
  mcpToken = config.mcpToken;
});

test.after(() => {
  if (child) child.kill("SIGTERM");
  fs.rmSync(DATA, { recursive: true, force: true });
});

test("initialize negotiates the protocol", async () => {
  const res = await rpc({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.result.protocolVersion, "2025-06-18");
  assert.equal(body.result.serverInfo.name, "milog");
  assert.equal(body.result.capabilities.tools.listChanged, false);
});

test("notifications return 202", async () => {
  const res = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(res.status, 202);
  assert.equal(await res.text(), "");
});

test("tools and resources are listed", async () => {
  const tools = await (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
  assert.equal(tools.result.tools.length, 12);
  const names = tools.result.tools.map((tool) => tool.name);
  assert.ok(names.includes("milog_attach_proof"));
  assert.ok(names.includes("milog_progress"));
  assert.ok(names.includes("milog_create_trial"));
  assert.ok(names.includes("milog_reorder_trial"));
  assert.ok(names.includes("milog_update_trial"));
  assert.ok(names.includes("milog_delete_trial"));

  const resources = await (await rpc({ jsonrpc: "2.0", id: 3, method: "resources/list" })).json();
  assert.ok(resources.result.resources.some((item) => item.uri === "milog://progress"));
  const templates = await (
    await rpc({ jsonrpc: "2.0", id: 4, method: "resources/templates/list" })
  ).json();
  assert.equal(templates.result.resourceTemplates[0].uriTemplate, "milog://trial/{id}");
});

test("progress reads without a token", async () => {
  const body = await (
    await rpc({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "milog_progress", arguments: {} },
    })
  ).json();
  assert.match(body.result.content[0].text, /0\/50 complete/);
  assert.equal(body.result.structuredContent.stats.queued, 50);
  assert.equal(body.result.structuredContent.meta.skipped, 16);
  assert.equal(body.result.structuredContent.meta.entries, 66);
  assert.equal(body.result.structuredContent.phases.length, 8);
  assert.equal(body.result.structuredContent.phases[7].name, "Skip");
});

test("legacy field_log names still work", async () => {
  const tool = await callTool("field_log_progress", {});
  assert.equal(tool.result.isError, false);
  assert.match(tool.result.content[0].text, /0\/50 complete/);

  const resource = await (
    await rpc({
      jsonrpc: "2.0",
      id: 55,
      method: "resources/read",
      params: { uri: "field-log://progress" },
    })
  ).json();
  assert.equal(resource.result.contents[0].uri, "field-log://progress");
  assert.match(resource.result.contents[0].text, /"total": 50/);
});

test("a resource returns one trial", async () => {
  const body = await (
    await rpc({
      jsonrpc: "2.0",
      id: 6,
      method: "resources/read",
      params: { uri: "milog://trial/3" },
    })
  ).json();
  const trial = JSON.parse(body.result.contents[0].text);
  assert.equal(trial.id, "semgrep");
  assert.match(trial.doneWhen, /github\.com\/itsmizan/);
});

test("prompts include the trial brief", async () => {
  const body = await (
    await rpc({
      jsonrpc: "2.0",
      id: 7,
      method: "prompts/get",
      params: { name: "trial_brief", arguments: { trial: "3" } },
    })
  ).json();
  assert.match(body.result.messages[0].content.text, /Coach me through miLog trial 03/);
  assert.match(body.result.messages[0].content.text, /Done when:/);
});

test("writes reject missing and invalid tokens", async () => {
  const missing = await (
    await rpc({
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: { name: "milog_start_trial", arguments: { id: "semgrep" } },
    })
  ).json();
  assert.equal(missing.result.isError, true);
  assert.match(missing.result.content[0].text, /Owner token required/);

  const invalid = await rpc({ jsonrpc: "2.0", id: 9, method: "ping" }, "nope");
  assert.equal(invalid.status, 401);
});

test("the mcp token can start and reset a trial", async () => {
  const start = await (
    await rpc(
      {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "milog_start_trial", arguments: { id: "semgrep" } },
      },
      mcpToken
    )
  ).json();
  assert.equal(start.result.isError, false);
  assert.equal(start.result.structuredContent.trial.status, "active");

  const reset = await (
    await rpc(
      {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "milog_reset_trial", arguments: { id: "semgrep", confirm: "semgrep" } },
      },
      mcpToken
    )
  ).json();
  assert.equal(reset.result.structuredContent.trial.status, "queued");
});

test("a link proof attests and a removal returns it to active", async () => {
  const attached = await (
    await rpc(
      {
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: {
          name: "milog_attach_proof",
          arguments: { id: "semgrep", type: "link", url: "https://example.com/proof", note: "test" },
        },
      },
      adminToken
    )
  ).json();
  assert.equal(attached.result.structuredContent.trial.status, "attested");
  const proofId = attached.result.structuredContent.proof.id;

  const removed = await (
    await rpc(
      {
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: { name: "milog_remove_proof", arguments: { id: "semgrep", proofId } },
      },
      adminToken
    )
  ).json();
  assert.equal(removed.result.structuredContent.trial.status, "active");
});

test("mas rejects repository proof", async () => {
  const body = await (
    await rpc(
      {
        jsonrpc: "2.0",
        id: 14,
        method: "tools/call",
        params: {
          name: "milog_attach_proof",
          arguments: { id: "mas", type: "repo", url: "https://github.com/other/repo" },
        },
      },
      adminToken
    )
  ).json();
  assert.equal(body.result.isError, true);
  assert.match(body.result.content[0].text, /documented refusal/);
});

test("skip bench items are flagged, refuse to start, and are never next", async () => {
  const got = await callTool("milog_get_trial", { id: "uizze" });
  assert.equal(got.result.isError, false);
  assert.equal(got.result.structuredContent.trial.skipped, true);
  assert.equal(got.result.structuredContent.trial.rank, null);
  assert.match(got.result.content[0].text, /Skip bench/);

  const started = await callTool("milog_start_trial", { id: "uizze" }, adminToken);
  assert.equal(started.result.isError, true);
  assert.match(started.result.content[0].text, /Skipped items are not run/);

  const next = await callTool("milog_next_trial", {});
  assert.equal(next.result.isError, false);
  assert.equal(next.result.structuredContent.trial.skipped, false);
  assert.notEqual(next.result.structuredContent.trial.id, "uizze");

  const ranked = await callTool("milog_get_trial", { id: "impeccable" });
  assert.equal(ranked.result.structuredContent.trial.rank, 4);
});

test("owner can create, reorder, update and delete a trial", async () => {
  const created = await callTool("milog_create_trial", PROBE, mcpToken);
  assert.equal(created.result.isError, false);
  assert.equal(created.result.structuredContent.trial.step, 3);
  assert.equal(created.result.structuredContent.total, 51);
  assert.equal(
    created.result.structuredContent.stats.queued + created.result.structuredContent.stats.active,
    51
  );

  const shifted = await callTool("milog_get_trial", { id: "semgrep" });
  assert.equal(shifted.result.structuredContent.trial.step, 4);

  const attached = await callTool(
    "milog_attach_proof",
    { id: PROBE.id, type: "link", url: "https://example.com/probe", note: "probe proof" },
    mcpToken
  );
  assert.equal(attached.result.isError, false);
  assert.equal(attached.result.structuredContent.trial.status, "attested");
  const proofId = attached.result.structuredContent.proof.id;

  const moved = await callTool("milog_reorder_trial", { id: PROBE.id, step: 6 }, mcpToken);
  assert.equal(moved.result.isError, false);
  assert.equal(moved.result.structuredContent.trial.step, 6);
  assert.equal(moved.result.structuredContent.trial.phase.id, 1);
  assert.equal(moved.result.structuredContent.trial.proofs[0].id, proofId);
  assert.equal(moved.result.structuredContent.trial.status, "attested");

  const updated = await callTool(
    "milog_update_trial",
    { id: PROBE.id, tagline: "An edited row.", score: 61.5 },
    mcpToken
  );
  assert.equal(updated.result.isError, false);
  assert.equal(updated.result.structuredContent.trial.tagline, "An edited row.");
  assert.equal(updated.result.structuredContent.trial.score, 61.5);
  assert.equal(updated.result.structuredContent.trial.proofs.length, 1);

  const wrong = await callTool(
    "milog_delete_trial",
    { id: PROBE.id, confirm: "not-the-id" },
    mcpToken
  );
  assert.equal(wrong.result.isError, true);

  const removed = await callTool(
    "milog_delete_trial",
    { id: PROBE.id, confirm: PROBE.id },
    mcpToken
  );
  assert.equal(removed.result.isError, false);
  assert.equal(removed.result.structuredContent.total, 50);

  const restored = await callTool("milog_get_trial", { id: "semgrep" });
  assert.equal(restored.result.structuredContent.trial.step, 3);
});

test("roadmap writes validate ids, phases, steps, links and proof types", async () => {
  const duplicate = await callTool("milog_create_trial", { ...PROBE, id: "semgrep" }, mcpToken);
  assert.equal(duplicate.result.isError, true);
  assert.match(duplicate.result.content[0].text, /already exists/);

  const badPhase = await callTool("milog_create_trial", { ...PROBE, phase: 9 }, mcpToken);
  assert.equal(badPhase.error.code, -32602);

  const badStep = await callTool(
    "milog_create_trial",
    { ...PROBE, id: "probe-2", step: 80 },
    mcpToken
  );
  assert.equal(badStep.result.isError, true);
  assert.match(badStep.result.content[0].text, /step must be/);

  const badProof = await callTool(
    "milog_create_trial",
    { ...PROBE, id: "probe-3", bestProof: "vibes" },
    mcpToken
  );
  assert.equal(badProof.error.code, -32602);

  const badLink = await callTool(
    "milog_create_trial",
    { ...PROBE, id: "probe-4", links: [{ label: "x", url: "ftp://example.com" }] },
    mcpToken
  );
  assert.equal(badLink.error.code, -32602);

  const badField = await callTool(
    "milog_update_trial",
    { id: "semgrep", step: 4 },
    mcpToken
  );
  assert.equal(badField.error.code, -32602);

  const anonymous = await callTool("milog_create_trial", { ...PROBE, id: "probe-5" });
  assert.equal(anonymous.result.isError, true);
  assert.match(anonymous.result.content[0].text, /Owner token required/);
});

test("bad json and wrong methods are rejected", async () => {
  const bad = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{nope",
  });
  assert.equal(bad.status, 400);
  const get = await fetch(`${BASE}/mcp`);
  assert.equal(get.status, 405);
  const unknown = await (
    await rpc({ jsonrpc: "2.0", id: 15, method: "nope" })
  ).json();
  assert.equal(unknown.error.code, -32601);
});
