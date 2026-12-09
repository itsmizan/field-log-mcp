"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PORT = 8803;
const BASE = `http://127.0.0.1:${PORT}`;

async function waitForServer() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${BASE}/api/state`);
      if (res.ok) return res.json();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Server did not start.");
}

async function withServer(data, run) {
  const child = spawn(process.execPath, ["server.cjs"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), MILOG_DATA: data },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const state = await waitForServer();
    return await run(state, child);
  } finally {
    await new Promise((resolve) => {
      child.once("exit", resolve);
      child.kill("SIGTERM");
      setTimeout(resolve, 2000).unref();
    });
  }
}

test("a version 1 state file migrates without losing proof", async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "milog-migrate-"));
  const proof = {
    id: "old-proof",
    type: "link",
    url: "https://example.com/old",
    note: "kept",
    at: "2026-01-01T00:00:00.000Z",
    machine: false,
    verified: false,
    detail: "",
  };
  fs.writeFileSync(
    path.join(data, "state.json"),
    JSON.stringify({
      version: 1,
      updatedAt: "2026-01-01T00:00:00.000Z",
      items: {
        semgrep: { status: "active", startedAt: "2026-01-01T00:00:00.000Z", proofs: [proof] },
      },
    })
  );

  try {
    await withServer(data, async (state) => {
      assert.equal(state.meta.total, 50);
      assert.equal(state.meta.skipped, 16);
      assert.equal(state.meta.entries, 66);
      assert.equal(state.phases.length, 8);
      const semgrep = state.items.find((item) => item.id === "semgrep");
      assert.equal(semgrep.step, 3);
      assert.equal(semgrep.status, "attested");
      assert.equal(semgrep.proofs.length, 1);
      assert.equal(semgrep.proofs[0].url, "https://example.com/old");

      const saved = JSON.parse(fs.readFileSync(path.join(data, "state.json"), "utf8"));
      assert.equal(saved.version, 2);
      assert.equal(saved.roadmap.order.length, 66);
      assert.equal(saved.roadmap.order[2], "semgrep");
      assert.equal(saved.items.semgrep.proofs.length, 1);
    });

    await withServer(data, async (state) => {
      assert.equal(state.meta.total, 50);
      assert.equal(state.meta.skipped, 16);
      assert.equal(state.meta.entries, 66);
      assert.equal(state.phases.length, 8);
      const saved = JSON.parse(fs.readFileSync(path.join(data, "state.json"), "utf8"));
      assert.equal(saved.roadmap.order.length, 66);
      assert.equal(new Set(saved.roadmap.order).size, 66);
    });
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
  }
});
