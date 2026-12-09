"use strict";

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST_PROTOCOL = PROTOCOL_VERSIONS[0];
const MAX_BODY = 1024 * 1024;
const SERVER_INFO = {
  name: "milog",
  title: "miLog",
  version: "1.2.0",
  websiteUrl: "https://milog.hamizan.my.id",
  icons: [
    {
      src: "https://milog.hamizan.my.id/favicon.svg",
      mimeType: "image/svg+xml",
      sizes: ["any"],
    },
  ],
};

const INSTRUCTIONS = [
  "miLog is a public record of trials, run in roadmap order.",
  "Read milog://progress first, then milog_next_trial.",
  "A trial is verified only when a repository proof at github.com/itsmizan/<repo> exists.",
  "Screenshots, OpenCode sessions, and public links are attested, not machine-verified.",
  "Never claim a trial is complete without a proof. Write tools need the owner bearer token.",
].join(" ");

class RpcError extends Error {
  constructor(code, message, data) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const TRIAL_FIELDS = {
  name: { type: "string", minLength: 1, maxLength: 80, description: "Trial name." },
  tagline: { type: "string", minLength: 1, maxLength: 120, description: "One-line summary." },
  what: { type: "string", minLength: 1, maxLength: 800, description: "What the trial is." },
  why: {
    type: "string",
    minLength: 1,
    maxLength: 800,
    description: "Why the trial sits at this point in the order.",
  },
  time: {
    type: "string",
    minLength: 1,
    maxLength: 40,
    description: "Time box, for example 45 min or 1 hour.",
  },
  score: { type: "number", minimum: 0, maximum: 100, description: "Roadmap score, 0 to 100." },
  tier: { type: "string", enum: ["S", "A", "B", "C"], description: "Score tier." },
  bestProof: {
    type: "string",
    enum: ["repo", "screenshot", "opencode", "link"],
    description: "Strongest proof type for this trial.",
  },
  doneWhen: {
    type: "string",
    minLength: 1,
    maxLength: 400,
    description: "Acceptance criterion.",
  },
  warning: { type: "string", maxLength: 300, description: "Optional caution." },
  links: {
    type: "array",
    maxItems: 8,
    description: "Reference links.",
    items: {
      type: "object",
      properties: {
        label: { type: "string", minLength: 1, maxLength: 40 },
        url: { type: "string", minLength: 1, maxLength: 500, pattern: "^https?://" },
      },
      required: ["label", "url"],
      additionalProperties: false,
    },
  },
  proofTypes: {
    type: "array",
    minItems: 1,
    maxItems: 4,
    description: "Accepted proof types. Defaults to all four.",
    items: { type: "string", enum: ["repo", "screenshot", "opencode", "link"] },
  },
};

const TOOL_DEFS = [
  {
    name: "milog_progress",
    title: "Read miLog progress",
    description:
      "Read the whole log at once: totals, per-phase progress, active trials, and the next trial in roadmap order. Start here.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: "milog_list_trials",
    title: "List trials",
    description:
      "List the trials with id, status, phase, score, time box, and proof count. Filter by phase, status, or text. Use milog_get_trial for the full brief.",
    inputSchema: {
      type: "object",
      properties: {
        phase: { type: "integer", minimum: 1, maximum: 8, description: "Phase number, 1 to 8. Phase 8 is the Skip bench." },
        status: {
          type: "string",
          enum: ["queued", "active", "attested", "verified"],
          description: "Only return trials with this derived status.",
        },
        query: {
          type: "string",
          minLength: 1,
          maxLength: 80,
          description: "Case-insensitive text match on name, id, tagline, what, and why.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Maximum rows to return. Defaults to the full roadmap.",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "milog_get_trial",
    title: "Read one trial",
    description:
      "Read one trial in full: what it is, why it sits at this point in the order, links, time box, acceptance criteria, proof rules, and every attached proof.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1, maxLength: 60, description: "Trial id from list_trials, or its step number." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "milog_next_trial",
    title: "Get the next trial",
    description:
      "Return the active trial if one is open. Otherwise return the next queued trial in roadmap order. If everything has proof, say so.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: "milog_start_trial",
    title: "Start a trial",
    description:
      "Mark a trial in progress. Owner token required. This does not complete the trial and does not attach proof.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1, maxLength: 60, description: "Trial id or step number." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "milog_attach_proof",
    title: "Attach proof",
    description:
      "Attach proof to a trial and complete it. A repository proof must be https://github.com/itsmizan/<repo> and is machine-verified. Screenshot, opencode, and link proofs are attested. Owner token required.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1, maxLength: 60, description: "Trial id or step number." },
        type: {
          type: "string",
          enum: ["repo", "screenshot", "opencode", "link"],
          description:
            "repo: public GitHub repo under itsmizan. screenshot: public image URL. opencode: session URL or session id in note. link: any public URL.",
        },
        url: { type: "string", maxLength: 500, description: "Public http or https URL. Required for repo, screenshot, and link." },
        note: { type: "string", maxLength: 600, description: "One line explaining what the proof shows." },
      },
      required: ["id", "type"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "milog_remove_proof",
    title: "Remove proof",
    description:
      "Remove one proof by id. If it was the last proof, the trial returns to in progress. Owner token required.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1, maxLength: 60, description: "Trial id or step number." },
        proofId: { type: "string", minLength: 1, maxLength: 80, description: "Proof id from milog_get_trial." },
      },
      required: ["id", "proofId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "milog_reset_trial",
    title: "Reset a trial",
    description:
      "Delete every proof and reset a trial to queued. Set confirm to the trial id. Destructive. Owner token required.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1, maxLength: 60, description: "Trial id or step number." },
        confirm: { type: "string", minLength: 1, maxLength: 60, description: "Must equal the trial id." },
      },
      required: ["id", "confirm"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "milog_create_trial",
    title: "Create a trial",
    description:
      "Add a trial to the roadmap. Insert it at a step or append it to its phase. Phase order stays contiguous. Owner token required.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          minLength: 2,
          maxLength: 60,
          pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
          description: "Stable lowercase slug.",
        },
        phase: { type: "integer", minimum: 1, maximum: 8, description: "Phase number, 1 to 8. Phase 8 is the Skip bench." },
        step: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Optional insert position. Omit to append to the phase.",
        },
        ...TRIAL_FIELDS,
      },
      required: [
        "id",
        "phase",
        "name",
        "tagline",
        "what",
        "why",
        "time",
        "score",
        "tier",
        "bestProof",
        "doneWhen",
      ],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "milog_reorder_trial",
    title: "Reorder a trial",
    description:
      "Move a trial to a new step. Pass phase when the move crosses a phase boundary. Owner token required.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1, maxLength: 60, description: "Trial id." },
        step: { type: "integer", minimum: 1, maximum: 200, description: "Final step number." },
        phase: {
          type: "integer",
          minimum: 1,
          maximum: 8,
          description: "Optional destination phase when crossing a boundary. Phase 8 is the Skip bench.",
        },
      },
      required: ["id", "step"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "milog_update_trial",
    title: "Update a trial",
    description:
      "Edit a trial's fields. Does not change its id, step, or phase. Owner token required.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1, maxLength: 60, description: "Trial id." },
        ...TRIAL_FIELDS,
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "milog_delete_trial",
    title: "Delete a trial",
    description:
      "Delete a trial and its proofs. Set confirm to the trial id. Owner token required. Destructive.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1, maxLength: 60, description: "Trial id." },
        confirm: { type: "string", minLength: 1, maxLength: 60, description: "Must equal the trial id." },
      },
      required: ["id", "confirm"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
];

const WRITE_TOOLS = new Set([
  "milog_start_trial",
  "milog_attach_proof",
  "milog_remove_proof",
  "milog_reset_trial",
  "milog_create_trial",
  "milog_reorder_trial",
  "milog_update_trial",
  "milog_delete_trial",
]);

const LEGACY_TOOL_PREFIX = "field_log_";
const LEGACY_URI_PREFIX = "field-log://";

function canonicalToolName(name) {
  if (typeof name === "string" && name.startsWith(LEGACY_TOOL_PREFIX)) {
    return `milog_${name.slice(LEGACY_TOOL_PREFIX.length)}`;
  }
  return name;
}

function canonicalUri(uri) {
  if (typeof uri === "string" && uri.startsWith(LEGACY_URI_PREFIX)) {
    return `milog://${uri.slice(LEGACY_URI_PREFIX.length)}`;
  }
  return uri;
}

const RESOURCES = [
  {
    uri: "milog://progress",
    name: "progress",
    title: "miLog progress",
    description: "Totals, per-phase progress, active trials, and the next trial.",
    mimeType: "application/json",
  },
  {
    uri: "milog://roadmap",
    name: "roadmap",
    title: "miLog roadmap",
    description: "All trials in order with scores, time boxes, links, and acceptance criteria.",
    mimeType: "application/json",
  },
];

const RESOURCE_TEMPLATES = [
  {
    uriTemplate: "milog://trial/{id}",
    name: "trial",
    title: "One trial",
    description: "Full detail for one trial. Use a trial id or step number.",
    mimeType: "application/json",
  },
];

const PROMPTS = [
  {
    name: "next_trial",
    title: "Coach the next trial",
    description: "Open the next trial in order and turn it into a time-boxed plan with a proof gate.",
    arguments: [],
  },
  {
    name: "trial_brief",
    title: "Brief one trial",
    description: "Read one trial and coach it end to end.",
    arguments: [{ name: "trial", description: "Trial id or step number.", required: true }],
  },
  {
    name: "weekly_review",
    title: "Weekly review",
    description: "Review progress, proof quality, and the next three moves.",
    arguments: [],
  },
];

function createMcp(ctx) {
  const phaseById = new Map(ctx.phases.map((phase) => [phase.id, phase]));

  function stateItem(id) {
    return ctx.publicState().items.find((item) => item.id === id);
  }

  function resolveTrial(value) {
    const raw = String(value == null ? "" : value).trim();
    if (!raw) throw new Error("Trial id required.");
    const items = ctx.publicState().items;
    const direct = items.find((item) => item.id === raw || item.id === raw.toLowerCase());
    if (direct) return direct;
    if (/^\d{1,3}$/.test(raw)) {
      const item = items.find((entry) => entry.step === Number(raw));
      if (item) return item;
    }
    throw new Error(`Unknown trial: ${raw}. Use milog_list_trials for ids.`);
  }

  function summary(item) {
    const phase = phaseById.get(item.phase);
    return {
      id: item.id,
      step: item.step,
      name: item.name,
      phase: phase ? phase.code : null,
      phaseName: phase ? phase.name : null,
      status: item.status,
      score: item.score,
      tier: item.tier,
      rank: item.rank ?? null,
      skipped: item.phase === SKIP_PHASE_ID,
      time: item.time,
      proofCount: item.proofs.length,
    };
  }

  function full(item) {
    const phase = phaseById.get(item.phase);
    return {
      id: item.id,
      step: item.step,
      name: item.name,
      tagline: item.tagline,
      phase: phase
        ? { id: phase.id, code: phase.code, name: phase.name, weeks: phase.weeks }
        : null,
      status: item.status,
      time: item.time,
      score: item.score,
      tier: item.tier,
      rank: item.rank ?? null,
      skipped: item.phase === SKIP_PHASE_ID,
      bestProof: item.bestProof,
      doneWhen: item.doneWhen,
      what: item.what,
      why: item.why,
      warning: item.warning || null,
      links: item.links,
      startedAt: item.startedAt,
      completedAt: item.completedAt,
      proofs: item.proofs,
      proofTypes: item.proofTypes || ctx.proofTypes,
    };
  }

  const SKIP_PHASE_ID = (ctx.phases.find((p) => p.name === "Skip") || {}).id ?? 8;

  function nextOf(items) {
    const runnable = items.filter((item) => item.phase !== SKIP_PHASE_ID);
    return runnable.find((item) => item.status === "active") || runnable.find((item) => item.status === "queued") || null;
  }

  function progressPayload() {
    const state = ctx.publicState();
    const phases = state.phases.map((phase) => {
      const items = state.items.filter((item) => item.phase === phase.id);
      return {
        id: phase.id,
        code: phase.code,
        name: phase.name,
        weeks: phase.weeks,
        thesis: phase.thesis,
        total: items.length,
        done: items.filter((item) => item.status === "attested" || item.status === "verified").length,
        verified: items.filter((item) => item.status === "verified").length,
        active: items.filter((item) => item.status === "active").length,
      };
    });
    const active = state.items.filter((item) => item.status === "active");
    const next = nextOf(state.items);
    return {
      meta: state.meta,
      stats: state.stats,
      phases,
      active: active.map(full),
      next: next ? full(next) : null,
    };
  }

  function progressText(payload) {
    const lines = [
      `miLog: ${payload.stats.done}/${payload.meta.total} complete, ${payload.stats.verified} machine-verified, ${payload.stats.active} in progress.`,
    ];
    for (const phase of payload.phases) {
      lines.push(`${phase.code} ${phase.name}: ${phase.done}/${phase.total} complete, ${phase.verified} verified.`);
    }
    if (payload.meta.skipped) {
      lines.push(`${payload.meta.skipped} items sit in the Skip bench (Phase ✕) — scored and deliberately not run; excluded from progress and next-trial.`);
    }
    if (payload.active.length) {
      lines.push(`Active: ${payload.active.map((item) => `${item.step} ${item.name} [${item.id}]`).join(", ")}.`);
    }
    if (payload.next) {
      const where = payload.active.length ? "Current" : "Next";
      lines.push(
        `${where}: ${String(payload.next.step).padStart(2, "0")} ${payload.next.name} [${payload.next.id}], ${payload.next.time}, best proof ${payload.next.bestProof}.`
      );
    } else {
      lines.push("Every trial has proof. Nothing is queued.");
    }
    return lines.join("\n");
  }

  function roadmapPayload() {
    const state = ctx.publicState();
    return {
      meta: state.meta,
      phases: state.phases,
      items: state.items.map((item) => ({
        ...summary(item),
        what: item.what,
        why: item.why,
        doneWhen: item.doneWhen,
        bestProof: item.bestProof,
        warning: item.warning || null,
        links: item.links,
      })),
    };
  }

  function trialText(item) {
    const phase = phaseById.get(item.phase);
    const total = ctx.publicState().meta.total;
    const links = item.links.length
      ? item.links.map((link) => `- ${link.label}: ${link.url}`).join("\n")
      : "- No links.";
    const proofs = item.proofs.length
      ? item.proofs
          .map((proof) => `- ${proof.type}${proof.verified ? " (verified)" : ""}: ${proof.url || proof.note || proof.id}`)
          .join("\n")
      : "- None yet.";
    if (item.phase === SKIP_PHASE_ID) {
      return [
        `Skip bench: ${item.name} [${item.id}]`,
        `Phase ✕ (Skip), score ${item.score} (${item.tier}). Scored and deliberately not run — excluded from progress and next-trial.`,
        `Status: skipped. No proof required; do not start this trial.`,
        "",
        `What it is: ${item.what}`,
        `Why it is skipped: ${item.why}`,
        item.warning ? `Careful: ${item.warning}` : "",
        "",
        "Links:",
        links,
      ]
        .filter((line) => line !== "")
        .join("\n");
    }
    return [
      `Trial ${String(item.step).padStart(2, "0")}/${total}: ${item.name} [${item.id}]`,
      `Phase ${phase ? phase.code : "?"} (${phase ? phase.name : "unknown"}), time box ${item.time}, score ${item.score} (${item.tier}${item.rank ? `, rank ${item.rank} of ${total} by score` : ""}).`,
      `Status: ${item.status}. Best proof: ${item.bestProof}.`,
      "",
      `What it is: ${item.what}`,
      `Why here: ${item.why}`,
      `Done when: ${item.doneWhen}`,
      item.warning ? `Careful: ${item.warning}` : "",
      "",
      "Links:",
      links,
      "",
      "Proof attached:",
      proofs,
    ]
      .filter((line) => line !== "")
      .join("\n");
  }

  function coachPrompt(item) {
    if (item.phase === SKIP_PHASE_ID) {
      return `Skip bench item — do not coach this as a trial.\n\n${trialText(item)}\n\nExplain the skip reason in one or two sentences and suggest the nearest main trial instead.`;
    }
    const phase = phaseById.get(item.phase);
    const total = ctx.publicState().meta.total;
    const types = (item.proofTypes || ctx.proofTypes)
      .map(
        (type) =>
          `- ${type.label} (${type.machine ? "machine-verified" : "attested"}): ${type.hint}`
      )
      .join("\n");
    return [
      `Coach me through miLog trial ${String(item.step).padStart(2, "0")}/${total}: ${item.name} [${item.id}].`,
      `Phase ${phase ? phase.code : "?"} (${phase ? phase.name : "unknown"}). Time box: ${item.time}. Best proof: ${item.bestProof}. Current status: ${item.status}.`,
      "",
      `What it is: ${item.what}`,
      `Why it is here: ${item.why}`,
      `Done when: ${item.doneWhen}`,
      item.warning ? `Careful: ${item.warning}` : "",
      "",
      "Links:",
      item.links.map((link) => `- ${link.label}: ${link.url}`).join("\n"),
      "",
      "Proof rules:",
      types,
      "",
      "Start by asking what I have already done. Then give me a short plan for the time box, the exact artifact I should produce, and the proof I should attach. Do not mark the trial complete. I will confirm when the work is real.",
    ]
      .filter((line) => line !== "")
      .join("\n");
  }

  function weeklyPrompt() {
    const state = ctx.publicState();
    const done = state.items.filter((item) => item.status === "attested" || item.status === "verified");
    const active = state.items.filter((item) => item.status === "active");
    const next = nextOf(state.items);
    const list = (items) =>
      items.length
        ? items.map((item) => `- ${String(item.step).padStart(2, "0")} ${item.name} [${item.id}] (${item.status})`).join("\n")
        : "- None.";
    return [
      "Review this week of the miLog.",
      "",
      `Progress: ${state.stats.done}/${state.meta.total} complete, ${state.stats.verified} machine-verified, ${state.stats.active} in progress.`,
      "",
      "Trials with proof:",
      list(done),
      "",
      "In progress:",
      list(active),
      "",
      `Next in order: ${next ? `${String(next.step).padStart(2, "0")} ${next.name} [${next.id}]` : "nothing queued"}.`,
      "",
      "Read the log with the miLog tools before answering. Return: what actually moved, which proof is weakest, what to do next, and whether the roadmap order should change. Do not invent progress.",
    ].join("\n");
  }

  async function callTool(params, token) {
    if (!params || typeof params !== "object" || Array.isArray(params)) {
      throw new RpcError(-32602, "Tool call parameters must be an object.");
    }
    const name = canonicalToolName(params.name);
    if (typeof name !== "string" || !name) throw new RpcError(-32602, "Tool name required.");
    const def = TOOL_DEFS.find((tool) => tool.name === name);
    if (!def) throw new RpcError(-32602, `Unknown tool: ${name}.`);
    const args = validateArgs(def.inputSchema, params.arguments || {});
    if (WRITE_TOOLS.has(name) && !ctx.authorized(token)) {
      return toolError(
        "Owner token required. Add the bearer token to the MCP connection, then retry. Reads stay public."
      );
    }

    try {
      if (name === "milog_progress") {
        const payload = progressPayload();
        return toolResult(progressText(payload), payload);
      }

      if (name === "milog_list_trials") {
        const state = ctx.publicState();
        const query = args.query ? args.query.toLowerCase() : "";
        let items = state.items;
        if (args.phase) items = items.filter((item) => item.phase === args.phase);
        if (args.status) items = items.filter((item) => item.status === args.status);
        if (query) {
          items = items.filter((item) =>
            `${item.name} ${item.id} ${item.tagline} ${item.what} ${item.why}`.toLowerCase().includes(query)
          );
        }
        const total = items.length;
        const limit = args.limit || state.items.length;
        items = items.slice(0, limit);
        const text = items.length
          ? items
              .map(
                (item) =>
                  `${String(item.step).padStart(2, "0")} ${item.name} [${item.id}] ${item.status} · score ${item.score} · ${item.time} · ${item.proofs.length} proof${item.proofs.length === 1 ? "" : "s"}`
              )
              .join("\n")
          : "No trials match those filters.";
        return toolResult(text, { total, returned: items.length, items: items.map(summary) });
      }

      if (name === "milog_get_trial") {
        const item = stateItem(resolveTrial(args.id).id);
        if (!item) throw new Error(`Unknown trial: ${args.id}.`);
        return toolResult(trialText(item), { trial: full(item) });
      }

      if (name === "milog_next_trial") {
        const state = ctx.publicState();
        const item = nextOf(state.items);
        if (!item) {
          return toolResult("Every trial has proof. Nothing is queued.", { complete: true, trial: null });
        }
        const isActive = item.status === "active";
        const text = `${isActive ? "Current" : "Next"}: ${String(item.step).padStart(2, "0")} ${item.name} [${item.id}], ${item.time}, best proof ${item.bestProof}.\n\n${trialText(item)}`;
        return toolResult(text, { complete: false, active: isActive, trial: full(item) });
      }

      if (name === "milog_start_trial") {
        const item = resolveTrial(args.id);
        const updated = ctx.setStatus(item.id, "active");
        return toolResult(
          `Trial ${String(updated.step).padStart(2, "0")} ${updated.name} [${updated.id}] is in progress. Proof is still required.`,
          { trial: full(updated) }
        );
      }

      if (name === "milog_attach_proof") {
        const item = resolveTrial(args.id);
        const out = await ctx.addProof(item.id, {
          type: args.type,
          url: args.url || "",
          note: args.note || "",
        });
        const verdict = out.proof.verified ? "machine-verified" : "attested";
        const detail = out.proof.detail ? ` ${out.proof.detail}.` : "";
        return toolResult(
          `Proof attached to ${out.item.name} [${out.item.id}] and ${verdict}.${detail} Status: ${out.item.status}.`,
          { proof: out.proof, trial: full(out.item) }
        );
      }

      if (name === "milog_remove_proof") {
        const item = resolveTrial(args.id);
        const out = ctx.removeProof(item.id, args.proofId);
        if (!out.removed) {
          return toolError(`Proof ${args.proofId} was not found on ${item.name}.`);
        }
        return toolResult(
          `Proof removed from ${out.item.name} [${out.item.id}]. Status: ${out.item.status}.`,
          { removed: true, trial: full(out.item) }
        );
      }

      if (name === "milog_reset_trial") {
        const item = resolveTrial(args.id);
        if (args.confirm !== item.id) {
          return toolError(`Set confirm to "${item.id}" to reset this trial.`);
        }
        const updated = ctx.setStatus(item.id, "reset");
        return toolResult(`Trial ${updated.name} [${updated.id}] reset to queued. All proof was deleted.`, {
          trial: full(updated),
        });
      }

      if (name === "milog_create_trial") {
        const created = ctx.createTrial(args);
        const fresh = ctx.publicState();
        return toolResult(
          `Created trial ${String(created.step).padStart(2, "0")}/${fresh.meta.total}: ${created.name} [${created.id}] in phase ${created.phase}.`,
          { trial: full(created), step: created.step, total: fresh.meta.total, stats: fresh.stats }
        );
      }

      if (name === "milog_reorder_trial") {
        const target = resolveTrial(args.id);
        const moved = ctx.reorderTrial(target.id, args.step, args.phase);
        const fresh = ctx.publicState();
        return toolResult(
          `Moved ${moved.name} [${moved.id}] to step ${String(moved.step).padStart(2, "0")} in phase ${moved.phase}.`,
          { trial: full(moved), step: moved.step, total: fresh.meta.total, stats: fresh.stats }
        );
      }

      if (name === "milog_update_trial") {
        const target = resolveTrial(args.id);
        const updated = ctx.updateTrial(target.id, args);
        return toolResult(`Updated ${updated.name} [${updated.id}] at step ${updated.step}.`, {
          trial: full(updated),
        });
      }

      if (name === "milog_delete_trial") {
        const target = resolveTrial(args.id);
        if (args.confirm !== target.id) {
          return toolError(`Set confirm to "${target.id}" to delete this trial.`);
        }
        ctx.deleteTrial(target.id, args.confirm);
        const fresh = ctx.publicState();
        return toolResult(
          `Deleted ${target.name} [${target.id}]. The log now has ${fresh.meta.total} trials.`,
          { deleted: true, id: target.id, total: fresh.meta.total, stats: fresh.stats }
        );
      }
    } catch (error) {
      if (error instanceof RpcError) throw error;
      return toolError(error.message || "The tool call failed.");
    }

    throw new RpcError(-32602, `Unknown tool: ${name}.`);
  }

  function readResource(uri) {
    const key = canonicalUri(uri);
    if (key === "milog://progress") {
      const payload = progressPayload();
      return { uri, mimeType: "application/json", text: JSON.stringify(payload, null, 2) };
    }
    if (key === "milog://roadmap") {
      return { uri, mimeType: "application/json", text: JSON.stringify(roadmapPayload(), null, 2) };
    }
    const match = /^milog:\/\/trial\/([^/?#]+)$/.exec(key);
    if (match) {
      try {
        const item = stateItem(resolveTrial(decodeURIComponent(match[1])).id);
        if (!item) throw new Error(`Resource not found: ${uri}`);
        return { uri, mimeType: "application/json", text: JSON.stringify(full(item), null, 2) };
      } catch (error) {
        throw new RpcError(-32002, error.message, { uri });
      }
    }
    throw new RpcError(-32002, `Resource not found: ${uri}`, { uri });
  }

  async function route(method, params, token) {
    if (method === "initialize") {
      const requested = params && params.protocolVersion;
      const protocolVersion = PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL;
      return {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      };
    }

    if (method === "ping") return {};
    if (method === "notifications/initialized") return {};

    if (method === "tools/list") return { tools: TOOL_DEFS };
    if (method === "tools/call") return callTool(params, token);

    if (method === "resources/list") return { resources: RESOURCES };
    if (method === "resources/templates/list") return { resourceTemplates: RESOURCE_TEMPLATES };
    if (method === "resources/read") {
      if (!params || typeof params.uri !== "string") throw new RpcError(-32602, "Resource URI required.");
      return { contents: [readResource(params.uri)] };
    }

    if (method === "prompts/list") return { prompts: PROMPTS };
    if (method === "prompts/get") {
      if (!params || typeof params.name !== "string") throw new RpcError(-32602, "Prompt name required.");
      const args = params.arguments || {};
      if (params.name === "next_trial") {
        const state = ctx.publicState();
        const item = nextOf(state.items);
        if (!item) {
          return {
            description: "Every trial has proof.",
            messages: [{ role: "user", content: { type: "text", text: "Every trial has proof. Nothing is queued." } }],
          };
        }
        return {
          description: `Coach ${item.name}.`,
          messages: [{ role: "user", content: { type: "text", text: coachPrompt(item) } }],
        };
      }
      if (params.name === "trial_brief") {
        if (!args.trial) throw new RpcError(-32602, "Prompt argument trial is required.");
        try {
          const item = stateItem(resolveTrial(args.trial).id);
          if (!item) throw new Error(`Unknown trial: ${args.trial}.`);
          return {
            description: `Brief ${item.name}.`,
            messages: [{ role: "user", content: { type: "text", text: coachPrompt(item) } }],
          };
        } catch (error) {
          throw new RpcError(-32602, error.message);
        }
      }
      if (params.name === "weekly_review") {
        return {
          description: "Weekly review.",
          messages: [{ role: "user", content: { type: "text", text: weeklyPrompt() } }],
        };
      }
      throw new RpcError(-32602, `Unknown prompt: ${params.name}.`);
    }

    throw new RpcError(-32601, `Method not found: ${method}`);
  }

  async function dispatch(message, token) {
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      return rpcError(null, -32600, "Invalid Request");
    }
    const hasId = Object.prototype.hasOwnProperty.call(message, "id");
    if (!hasId) return null;
    if (typeof message.method !== "string" || !message.method) {
      return rpcError(message.id, -32600, "Invalid Request");
    }

    try {
      const result = await route(message.method, message.params || {}, token);
      return { jsonrpc: "2.0", id: message.id, result };
    } catch (error) {
      if (error instanceof RpcError) {
        return rpcError(message.id, error.code, error.message, error.data);
      }
      console.error("[mcp]", error);
      return rpcError(message.id, -32603, "Internal error.");
    }
  }

  async function handle(req, res) {
    if (req.method !== "POST") {
      return sendJson(res, 405, rpcError(null, -32600, "Only POST is supported."), { Allow: "POST" });
    }

    const origin = req.headers.origin;
    if (origin && !allowedOrigin(origin)) {
      return sendJson(res, 403, rpcError(null, -32600, "Origin not allowed."));
    }

    const accept = req.headers.accept || "*/*";
    if (!accept.includes("application/json") && !accept.includes("text/event-stream") && !accept.includes("*/*")) {
      return sendJson(res, 406, rpcError(null, -32600, "Accept must include application/json."));
    }

    const contentType = (req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (contentType !== "application/json") {
      return sendJson(res, 415, rpcError(null, -32600, "Content-Type must be application/json."));
    }

    const ip = clientIp(req);
    if (!ctx.rateLimit(`mcp:${ip}`, 120, 60_000)) {
      return sendJson(res, 429, rpcError(null, -32600, "Too many requests. Wait a minute."), {
        "Retry-After": "60",
      });
    }

    let body;
    try {
      body = await readJson(req);
    } catch (error) {
      return sendJson(res, error.status || 400, rpcError(null, -32700, error.message));
    }

    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (token && !ctx.authorized(token)) {
      return sendJson(res, 401, rpcError(null, -32001, "Invalid bearer token."), {
        "WWW-Authenticate": 'Bearer realm="milog"',
      });
    }

    if (Array.isArray(body)) {
      if (!body.length) return sendJson(res, 400, rpcError(null, -32600, "Empty batch."));
      const responses = [];
      for (const message of body) {
        const response = await dispatch(message, token);
        if (response) responses.push(response);
      }
      if (!responses.length) {
        res.writeHead(202, { "Cache-Control": "no-store" });
        return res.end();
      }
      return sendJson(res, 200, responses);
    }

    const response = await dispatch(body, token);
    if (!response) {
      res.writeHead(202, { "Cache-Control": "no-store" });
      return res.end();
    }
    return sendJson(res, 200, response);
  }

  return { handle };
}

function validateArgs(schema, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new RpcError(-32602, "Tool arguments must be an object.");
  }
  for (const key of schema.required || []) {
    if (!(key in args) || args[key] === "" || args[key] == null) {
      throw new RpcError(-32602, `Missing required argument: ${key}.`);
    }
  }
  for (const [key, value] of Object.entries(args)) {
    const prop = schema.properties && schema.properties[key];
    if (!prop) throw new RpcError(-32602, `Unknown argument: ${key}.`);
    if (value == null) continue;
    validateValue(key, value, prop, 0);
  }
  return args;
}

function validateValue(name, value, schema, depth) {
  if (depth > 4) throw new RpcError(-32602, `Argument ${name} is nested too deeply.`);

  if (schema.type === "string") {
    if (typeof value !== "string") throw new RpcError(-32602, `Argument ${name} must be a string.`);
    if (schema.minLength != null && value.length < schema.minLength) {
      throw new RpcError(-32602, `Argument ${name} is too short.`);
    }
    if (schema.maxLength != null && value.length > schema.maxLength) {
      throw new RpcError(-32602, `Argument ${name} is too long.`);
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      throw new RpcError(-32602, `Argument ${name} has an invalid format.`);
    }
  } else if (schema.type === "integer") {
    if (!Number.isInteger(value)) throw new RpcError(-32602, `Argument ${name} must be an integer.`);
  } else if (schema.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new RpcError(-32602, `Argument ${name} must be a number.`);
    }
  } else if (schema.type === "boolean") {
    if (typeof value !== "boolean") throw new RpcError(-32602, `Argument ${name} must be a boolean.`);
  } else if (schema.type === "array") {
    if (!Array.isArray(value)) throw new RpcError(-32602, `Argument ${name} must be an array.`);
    if (schema.minItems != null && value.length < schema.minItems) {
      throw new RpcError(-32602, `Argument ${name} needs at least ${schema.minItems} items.`);
    }
    if (schema.maxItems != null && value.length > schema.maxItems) {
      throw new RpcError(-32602, `Argument ${name} is limited to ${schema.maxItems} items.`);
    }
    value.forEach((entry, index) => {
      if (schema.items) validateValue(`${name}[${index}]`, entry, schema.items, depth + 1);
    });
  } else if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new RpcError(-32602, `Argument ${name} must be an object.`);
    }
    for (const key of schema.required || []) {
      if (!(key in value) || value[key] === "" || value[key] == null) {
        throw new RpcError(-32602, `Missing required argument: ${name}.${key}.`);
      }
    }
    for (const [key, entry] of Object.entries(value)) {
      const prop = schema.properties && schema.properties[key];
      if (!prop) {
        if (schema.additionalProperties === false) {
          throw new RpcError(-32602, `Unknown argument: ${name}.${key}.`);
        }
        continue;
      }
      if (entry == null) continue;
      validateValue(`${name}.${key}`, entry, prop, depth + 1);
    }
  }

  if (schema.enum && !schema.enum.includes(value)) {
    throw new RpcError(-32602, `Argument ${name} must be one of: ${schema.enum.join(", ")}.`);
  }
  if (schema.minimum != null && value < schema.minimum) {
    throw new RpcError(-32602, `Argument ${name} must be at least ${schema.minimum}.`);
  }
  if (schema.maximum != null && value > schema.maximum) {
    throw new RpcError(-32602, `Argument ${name} must be at most ${schema.maximum}.`);
  }
}

function toolResult(text, structured) {
  const result = { content: [{ type: "text", text }], isError: false };
  if (structured !== undefined) result.structuredContent = structured;
  return result;
}

function toolError(text) {
  return { content: [{ type: "text", text }], isError: true };
}

function rpcError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: "2.0", id: id == null ? null : id, error };
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, "Request body too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "Invalid JSON."));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

function allowedOrigin(origin) {
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    return (
      url.hostname === "milog.hamizan.my.id" ||
      url.hostname === "proof-log.hamizan.my.id" ||
      url.hostname === "localhost" ||
      url.hostname === "127.0.0.1" ||
      url.hostname === "::1"
    );
  } catch {
    return false;
  }
}

function clientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.socket.remoteAddress || "unknown";
}

module.exports = { createMcp };
