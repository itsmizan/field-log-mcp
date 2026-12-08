# field-log-mcp

A zero-dependency stdio bridge for the [Field Log](https://proof-log.hamizan.my.id) remote MCP server.

Some MCP clients speak stdio only: Claude Desktop, Cursor, and other desktop apps. The Field Log server speaks Streamable HTTP. This package sits between them, forwarding each JSON-RPC line from stdin to the remote endpoint and writing the response to stdout.

## Quick start

```bash
npx -y github:itsmizan/field-log-mcp --check
```

Expected output:

```
Field Log MCP: field-log 1.1.0
Protocol: 2025-06-18
Endpoint: https://proof-log.hamizan.my.id/mcp
Auth: read-only
Tools: 12
Field Log: 0/40 complete, 0 machine-verified, 0 in progress.
```

## Use in a client

Claude Desktop, `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "field-log": {
      "command": "npx",
      "args": ["-y", "github:itsmizan/field-log-mcp"]
    }
  }
}
```

Cursor, `~/.cursor/mcp.json` or `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "field-log": {
      "command": "npx",
      "args": ["-y", "github:itsmizan/field-log-mcp"]
    }
  }
}
```

Add writes by passing the owner token:

```json
{
  "mcpServers": {
    "field-log": {
      "command": "npx",
      "args": [
        "-y",
        "github:itsmizan/field-log-mcp",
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
field-log-mcp [options]

--url <url>       MCP endpoint. Default: https://proof-log.hamizan.my.id/mcp
--token <token>   Owner token for writes.
--check           Connect, list tools, print progress.
--help, -h        Show help.
--version, -v     Show the version.
```

Environment variables:

- `FIELD_LOG_URL`: same as `--url`.
- `FIELD_LOG_TOKEN`: same as `--token`.

## What it does

- Reads one JSON-RPC message per line from stdin.
- POSTs each message to the endpoint with `Accept: application/json, text/event-stream`.
- Writes the JSON response to stdout.
- Handles HTTP 202 for notifications without writing a response.
- Parses `text/event-stream` responses if a server sends them.
- Returns a JSON-RPC error to the client when the endpoint is unreachable.

It buffers requests in order and does not add logging to stdout, so it is safe inside a stdio MCP client.

## Field Log

The log tracks 40 trials in roadmap order. A trial is verified only when a public repository at `github.com/itsmizan/<repo>` passes the server check. Screenshots, OpenCode sessions, and public links are attested, not machine-verified.

Tools: `field_log_progress`, `field_log_list_trials`, `field_log_get_trial`, `field_log_next_trial`, `field_log_start_trial`, `field_log_attach_proof`, `field_log_remove_proof`, `field_log_reset_trial`, `field_log_create_trial`, `field_log_reorder_trial`, `field_log_update_trial`, `field_log_delete_trial`.

Agent skills for the same server: `npx skills add itsmizan/field-log-skills`.

## Troubleshooting

- **`--check` fails with HTTP 401**: the token is wrong or was rotated. Reveal the current token in the site's Connect sheet.
- **Client shows no tools**: confirm the config path and restart the client. Run `--check` with the same arguments.
- **`fetch failed`**: check the URL and network. The bridge uses Node's global `fetch`, so Node 20 or newer is required.
- **Tool names are prefixed**: some clients prefix tools with the server name. Match on the `field_log_` suffix.

## License

MIT. See [LICENSE](LICENSE).
