"use strict";

const readline = require("node:readline");
const { version } = require("../package.json");

const DEFAULT_URL = "https://milog.hamizan.my.id/mcp";
const USER_AGENT = `milog-mcp/${version}`;

const HELP = `milog-mcp ${version}

Bridge a stdio MCP client to the miLog remote MCP server.

Usage
  milog-mcp [options]

Options
  --url <url>       MCP endpoint. Default: ${DEFAULT_URL}
  --token <token>   Owner token for writes. Reads work without it.
  --check           Connect, list tools, and print progress.
  --help, -h        Show this help.
  --version, -v     Show the version.

Environment
  MILOG_URL         Same as --url.
  MILOG_TOKEN       Same as --token.
  FIELD_LOG_URL     Legacy alias for MILOG_URL.
  FIELD_LOG_TOKEN   Legacy alias for MILOG_TOKEN.

Examples
  milog-mcp --check
  milog-mcp --url https://milog.hamizan.my.id/mcp
  MILOG_TOKEN=... milog-mcp

Claude Desktop and Cursor config
  {
    "mcpServers": {
      "milog": {
        "command": "npx",
        "args": ["-y", "github:itsmizan/milog-mcp", "--url", "${DEFAULT_URL}"]
      }
    }
  }

Add "--token", "<token>" to args for writes. Keep the token out of public files.
`;

function parseArgs(argv) {
  const options = {
    url: process.env.MILOG_URL || process.env.FIELD_LOG_URL || DEFAULT_URL,
    token: process.env.MILOG_TOKEN || process.env.FIELD_LOG_TOKEN || "",
    check: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--url" || arg === "-u") {
      options.url = argv[++i] || "";
    } else if (arg.startsWith("--url=")) {
      options.url = arg.slice("--url=".length);
    } else if (arg === "--token" || arg === "-t") {
      options.token = argv[++i] || "";
    } else if (arg.startsWith("--token=")) {
      options.token = arg.slice("--token=".length);
    } else if (arg === "--check") {
      options.check = true;
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--version" || arg === "-v") {
      options.version = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!options.help && !options.version) {
    let parsed;
    try {
      parsed = new URL(options.url);
    } catch {
      throw new Error(`Invalid URL: ${options.url}`);
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("The MCP URL must start with https:// or http://.");
    }
    options.url = parsed.href;
  }

  return options;
}

function headers(options) {
  const result = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "User-Agent": USER_AGENT,
  };
  if (options.token) result.Authorization = `Bearer ${options.token}`;
  return result;
}

async function post(options, payload) {
  const response = await fetch(options.url, {
    method: "POST",
    headers: headers(options),
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  return response;
}

async function request(options, payload) {
  const response = await post(options, payload);
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`miLog returned HTTP ${response.status}. ${text.slice(0, 200)}`);
  }
  if (!text.trim()) return null;
  return JSON.parse(text);
}

function sseMessages(text) {
  const messages = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("\n");
    if (data) messages.push(data);
  }
  return messages;
}

function errorFor(message, reason) {
  if (Array.isArray(message)) {
    return JSON.stringify(
      message
        .filter((item) => item && Object.prototype.hasOwnProperty.call(item, "id"))
        .map((item) => ({
          jsonrpc: "2.0",
          id: item.id,
          error: { code: -32000, message: reason },
        }))
    );
  }
  if (message && typeof message === "object" && Object.prototype.hasOwnProperty.call(message, "id")) {
    return JSON.stringify({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32000, message: reason },
    });
  }
  return null;
}

function writeLine(text) {
  return new Promise((resolve) => {
    process.stdout.write(`${text}\n`, resolve);
  });
}

async function runLine(line, options) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    await writeLine(
      JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } })
    );
    return;
  }

  try {
    const response = await post(options, line);
    if (response.status === 202 || response.status === 204) return;
    const text = await response.text();
    if (!response.ok) {
      const output = errorFor(message, `miLog returned HTTP ${response.status}. ${text.slice(0, 200)}`);
      if (output) await writeLine(output);
      return;
    }
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("text/event-stream")) {
      for (const data of sseMessages(text)) await writeLine(data);
      return;
    }
    if (!text.trim()) return;
    const parsed = JSON.parse(text);
    await writeLine(JSON.stringify(parsed));
  } catch (error) {
    const output = errorFor(message, `Cannot reach miLog: ${error.message}`);
    if (output) await writeLine(output);
    else process.stderr.write(`[milog-mcp] ${error.message}\n`);
  }
}

function startBridge(options) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    chain = chain.then(() => runLine(trimmed, options));
  });

  rl.on("close", () => {
    chain.finally(() => {
      process.exitCode = 0;
    });
  });

  process.on("SIGINT", () => {
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    process.exit(0);
  });
}

async function check(options) {
  const init = await request(options, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "milog-mcp-check", version },
    },
  });
  if (!init || init.error) throw new Error(init && init.error ? init.error.message : "No initialize response.");

  await post(options, { jsonrpc: "2.0", method: "notifications/initialized" });

  const tools = await request(options, { jsonrpc: "2.0", id: 2, method: "tools/list" });
  if (!tools || tools.error) throw new Error(tools && tools.error ? tools.error.message : "No tools response.");

  const progress = await request(options, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "milog_progress", arguments: {} },
  });
  if (!progress || progress.error) throw new Error(progress && progress.error ? progress.error.message : "No progress response.");

  const text = progress.result && progress.result.content && progress.result.content[0] && progress.result.content[0].text;
  const server = init.result.serverInfo || {};
  process.stdout.write(`miLog MCP: ${server.name || "milog"} ${server.version || ""}\n`);
  process.stdout.write(`Protocol: ${init.result.protocolVersion}\n`);
  process.stdout.write(`Endpoint: ${options.url}\n`);
  process.stdout.write(`Auth: ${options.token ? "write token present" : "read-only"}\n`);
  process.stdout.write(`Tools: ${tools.result.tools.length}\n`);
  if (text) process.stdout.write(`${text.split("\n")[0]}\n`);
}

async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`milog-mcp: ${error.message}\n`);
    process.exit(2);
  }

  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  if (options.version) {
    process.stdout.write(`${version}\n`);
    return;
  }
  if (options.check) {
    try {
      await check(options);
    } catch (error) {
      process.stderr.write(`milog-mcp: ${error.message}\n`);
      process.exit(1);
    }
    return;
  }

  startBridge(options);
}

module.exports = { main, parseArgs };
