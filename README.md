# milog-mcp

A zero-dependency stdio bridge for the [miLog](https://milog.hamizan.my.id) remote MCP server.

Some MCP clients speak stdio only: Claude Desktop, Cursor, and other desktop apps. The miLog server speaks Streamable HTTP. This package sits between them, forwarding each JSON-RPC line from stdin to the remote endpoint and writing the response to stdout.

This repository holds both sides of miLog:

- the stdio bridge at the repository root (`bin/`, `lib/`)
- the HTTP server and static site under [`server/`](server/)

The old `field-log-mcp` package name and `FIELD_LOG_*` environment variables still work. The GitHub repository redirect keeps old install commands alive, but new configs should use `milog-mcp`.

## Quick start

```bash
npx -y github:itsmizan/milog-mcp --check
```

Expected output:

```
miLog MCP: milog 1.2.0
Protocol: 2025-06-18
Endpoint: https://milog.hamizan.my.id/mcp
Auth: read-only
Tools: 12
miLog: 0/50 complete, 0 machine-verified, 0 in progress.
```

## Use in a client

Claude Desktop, `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "milog": {
      "command": "npx",
      "args": ["-y", "github:itsmizan/milog-mcp"]
    }
  }
}
```

Cursor, `~/.cursor/mcp.json` or `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "milog": {
      "command": "npx",
      "args": ["-y", "github:itsmizan/milog-mcp"]
    }
  }
}
```

Add writes by passing the owner token:

```json
{
  "mcpServers": {
    "milog": {
      "command": "npx",
      "args": [
        "-y",
        "github:itsmizan/milog-mcp",
        "--token",
        "<token>"
      ]
    }
  }
}
```

Restart the client after editing the config. Reads are public; the token only unlocks write tools.

## CLI

```
milog-mcp [options]

--url <url>       MCP endpoint. Default: https://milog.hamizan.my.id/mcp
--token <token>   Owner token for writes.
--check           Connect, list tools, print progress.
--help, -h        Show help.
--version, -v     Show the version.
```

Environment variables:

- `MILOG_URL`: same as `--url`.
- `MILOG_TOKEN`: same as `--token`.
- `FIELD_LOG_URL`, `FIELD_LOG_TOKEN`: legacy aliases.

## What it does

- Reads one JSON-RPC message per line from stdin.
- POSTs each message to the endpoint with `Accept: application/json, text/event-stream`.
- Writes the JSON response to stdout.
- Handles HTTP 202 for notifications without writing a response.
- Parses `text/event-stream` responses if a server sends them.
- Returns a JSON-RPC error to the client when the endpoint is unreachable.

It buffers requests in order and does not add logging to stdout, so it is safe inside a stdio MCP client.

## miLog

The log tracks 50 trials in roadmap order, ranked by score within each phase, plus a 16-item Skip bench (Phase ✕) of scored rejects that is excluded from progress and next-trial. A trial is verified only when a public repository at `github.com/itsmizan/<repo>` passes the server check. Screenshots, OpenCode sessions, and public links are attested, not machine-verified.

Tools: `milog_progress`, `milog_list_trials`, `milog_get_trial`, `milog_next_trial`, `milog_start_trial`, `milog_attach_proof`, `milog_remove_proof`, `milog_reset_trial`, `milog_create_trial`, `milog_reorder_trial`, `milog_update_trial`, `milog_delete_trial`.

The server still accepts the old `field_log_*` names as aliases for older clients. They are not listed in `tools/list`.

Agent skills for the same server: `npx skills add itsmizan/milog-skills`.

## Server and site

The server that answers at `https://milog.hamizan.my.id/mcp` lives in [`server/`](server/): the HTTP API, MCP endpoint, token auth, proof storage, GitHub repo check, and the static site. It has no runtime dependencies — only Node's built-in `http`, `fs` and `crypto`.

```bash
cd server
MILOG_DATA=/tmp/milog-data PORT=8787 npm start
```

```bash
cd server
npm test
```

The deployment layout, cPanel/Passenger configuration, and design notes are in [`server/README.md`](server/README.md).

## Troubleshooting

- **`--check` fails with HTTP 401**: the token is wrong or was rotated. Reveal the current token in the site's Connect sheet.
- **Client shows no tools**: confirm the config path and restart the client. Run `--check` with the same arguments.
- **`fetch failed`**: check the URL and network. The bridge uses Node's global `fetch`, so Node 20 or newer is required.
- **Tool names are prefixed**: some clients prefix tools with the server name. Match on the `milog_` suffix.

## License

MIT. See [LICENSE](LICENSE).
