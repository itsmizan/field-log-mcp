# miLog

A public ledger of 40 tools and ideas I set out to try, with the order I'm trying them in and the proof that each one happened.

Live: **https://milog.hamizan.my.id**

The rule is simple: an entry only moves out of *queued* when a proof artifact is attached. A repository under my own GitHub account is checked by the server; a screenshot, an OpenCode session, or a public link is timestamped and public but self-attested. The stamp on each entry says which.

The old host, `proof-log.hamizan.my.id`, redirects here. The server still answers `field_log_*` tool calls and `field-log://` resources as aliases so existing agent connections keep working.

## Stack

Zero runtime dependencies. Node's built-in `http`, `fs` and `crypto` only.

- `server.cjs`: HTTP server, JSON API, MCP endpoint, token auth, proof storage, GitHub repo check
- `lib/roadmap.js`: 8 phases — 50 ranked trials in order, plus the Phase ✕ Skip bench (16 scored rejects)
- `lib/mcp.js`: MCP protocol, tools, resources, prompts
- `lib/criteria.js`: acceptance criteria mirrored from the roadmap
- `public/`: the static site (editorial paper-and-ink design, no framework)

## Roadmap and the Skip bench

The 2026-12-10 rebuild merged two research sets — the original `_tryPlan` list (plus T3 Code, Semgrep replacing SonarQube) and the anti-slop/UI-screenshot findings — de-duplicated them, and scored every item on the same rubric (Impact = 0.35·Solo + 0.40·Business + 0.25·Community; Score = 100 × (0.55·Impact/5 + 0.25·(6−E)/5 + 0.20·(6−R)/5)). The two container trials ("Machina thread", "15 skills thread") were dissolved into their constituents.

Phases I–VII stay thematic and contiguous; within each phase, items are ordered by score descending. Each main trial also carries a global `rank` by score. Phase ✕ **Skip** holds the rejects: previous Tier C items (Explee, REA, Rune, BLA, MAS) and new verdict-skips (wrong bucket, duplicates, paid MCPs). Skip items are excluded from the progress counter (`meta.total` counts main trials only; `meta.skipped` counts the bench), from `milog_next_trial`, and refuse start/proof writes. Bumping `SEED_ORDER_VERSION` in `lib/roadmap.js` makes `normalizeRoadmap` adopt a rebuilt seed order on boot; status and proofs are keyed by trial id and survive.

## Data

Everything mutable lives outside the code and outside the docroot:

```
~/milog-data/
  config.json     admin token + MCP write token, generated on first boot, mode 600
  state.json      current status and proofs
  proofs/         uploaded screenshots
```

State writes are atomic (write to a temp file, then rename). Tokens are compared with `crypto.timingSafeEqual`. The MCP token is separate from the admin token, so an agent can be given write access without the owner password.

The cPanel deployment sets `MILOG_PUBLIC` to the docroot and `MILOG_DATA` to the data directory.

## API

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/state` | no | phases, items, stats |
| POST | `/api/auth` | body token | validate the admin token |
| POST | `/api/item` | Bearer | set `active`, `queued`, `reset` |
| POST | `/api/proof` | Bearer | attach repo / screenshot / opencode / link proof |
| DELETE | `/api/proof` | Bearer | remove a proof |
| GET | `/api/mcp-access` | Bearer | endpoint and current MCP write token |
| POST | `/api/mcp-access/rotate` | Bearer | replace the MCP write token |

A `repo` proof must be `https://github.com/itsmizan/<repo>` (repository root, no subpaths). The server does a `HEAD` request and rejects anything that does not exist. `mas` is a documented refusal: the UI and API both reject a repository proof for it.

## MCP server

`POST /mcp` implements MCP Streamable HTTP with JSON responses. Reads are public. Writes accept either the MCP token or the admin token as a bearer token.

Tools:

- `milog_progress`
- `milog_list_trials`
- `milog_get_trial`
- `milog_next_trial`
- `milog_start_trial`
- `milog_attach_proof`
- `milog_remove_proof`
- `milog_reset_trial`
- `milog_create_trial`
- `milog_reorder_trial`
- `milog_update_trial`
- `milog_delete_trial`

The `field_log_*` names are accepted as aliases for older clients. They are not listed in `tools/list`.

The roadmap itself is editable through the owner tools. `create_trial` inserts at a step or appends to a phase, `reorder_trial` moves a trial and updates its phase when the move crosses a boundary, `update_trial` edits fields without moving the row, and `delete_trial` removes the trial and its proofs. Steps are derived from the stored order, so inserting or moving a trial renumbers the rest automatically. Status and proofs are keyed by trial id and move with the trial.

Resources: `milog://progress`, `milog://roadmap`, `milog://trial/{id}`. The old `field-log://` URIs are read aliases.

Prompts: `next_trial`, `trial_brief`, `weekly_review`.

Connect from a client that speaks HTTP:

```bash
claude mcp add --transport http milog https://milog.hamizan.my.id/mcp
```

For stdio-only clients, use the bridge:

```bash
npx -y github:itsmizan/milog-mcp --check
```

Agent skills:

```bash
npx skills add itsmizan/milog-skills
```

The site header and Connect sheet show the same commands, the endpoint, and the write token after owner unlock.

## Run locally

```bash
MILOG_DATA=/tmp/milog-data PORT=8787 node server.cjs
```

On first boot it prints the generated admin token. Open `http://127.0.0.1:8787`, click **Owner**, paste the token. The MCP write token is generated at the same time and can be revealed in the Connect sheet.

## Tests

```bash
npm test
```

The suite starts a server on a temporary data directory and covers the MCP handshake, tool and resource listing, prompt rendering, read tools, token checks, write tools, proof removal, the MAS refusal, the legacy tool aliases, and malformed requests.

## Deploy (cPanel / CloudLinux Passenger)

The layout deliberately splits the app from the docroot:

```
~/milog-app/     server.cjs, lib/, package.json   (not web-reachable)
~/milog/         index.html, styles.css, app.js, og.png, favicon.svg
~/milog-data/    state + proofs                   (mode 700, not web-reachable)
```

`~/milog/.htaccess` points Passenger at `~/milog-app`, starts `server.cjs`, forces HTTPS and sends HSTS. `SetEnv MILOG_PUBLIC` tells the server where the static files are. Keep the two roots separate: LiteSpeed will serve anything left in the docroot as a plain file.

The cPanel Node selector entry (`~/.cl.selector/node-selector.json`) is registered as `milog` with `startup_file: server.cjs`. Editing the app through that UI can rewrite `.htaccess`; if that happens, restore the Passenger block above.

## Design

Paper stock, ink, one rust accent, hairline rules, a 40-tick spine, stamped statuses. No cards, no gradients, no icon soup. System serif for display, system sans for body, monospace for labels.
