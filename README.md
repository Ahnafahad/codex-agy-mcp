# agy-mcp

MCP server that lets Claude Code delegate tasks to Google's [Antigravity CLI](https://antigravity.google/docs/cli/) (`agy`) — using the user's **Google AI subscription quota** (Free/Pro/Ultra) instead of separate per-token API billing.

## Why this exists

The `@rlabs-inc/gemini-mcp` route calls the raw Gemini API, which Google bills separately from a Google AI Pro/Ultra subscription. `agy` authenticates with a Google account directly and draws on that account's Antigravity plan quota instead — so it's the only way to actually spend subscription quota rather than API tokens.

## Tools

| Tool | What it does |
|---|---|
| `agy_run` | Delegate a task/prompt to `agy` headlessly. Returns response + token usage. |
| `agy_list_models` | Live model catalog (`agy models`) — never hardcoded, always current. |
| `agy_recommend_model` | Picks the best current model slug for a task category (`bulk-cheap`, `balanced`, `hard-reasoning`, `multimodal`, `third-party`) by parsing the live catalog — auto-tracks new Google releases. |
| `agy_list_agents` | Live list of the user's configured custom agents. |
| `agy_check_quota` | **Real, live** plan/quota data (plan tier, credits, per-model remaining % + reset time) via `agy`'s local Connect RPC companion — zero LLM token cost. Requires an `agy` process to be currently running. |
| `agy_usage_report` | Local fallback: cumulative token usage tallied from calls made through this MCP only. |
| `agy_capabilities` | Knowledge brief: models, quota mechanics, effort levels, skills/subagents/plugins, permission behavior, prompting best practices, plugin ecosystem pointers. |

## Setup

Requires Antigravity CLI installed and authenticated (`irm https://antigravity.google/cli/install.ps1 | iex` on Windows, then run `agy` once interactively to log in with the Google account holding the subscription).

```bash
npm install
```

Registered globally for Claude Code (all projects):

```bash
claude mcp add agy-mcp -s user -- node "D:\Projects\agy-mcp\index.js"
```

Restart Claude Code sessions to pick up newly (re)registered MCP servers.

If `agy` isn't at the default Windows install path (`%LOCALAPPDATA%\agy\bin\agy.exe`), set `AGY_PATH` to its full path.

## Notes / known limitations

- `agy_check_quota` only works while an `agy` process is alive (interactive session, or shortly after an `agy_run` call) — its RPC server exits with the process.
- `agy_run` never sets `--dangerously-skip-permissions` on its own; that flag auto-approves every tool call (file writes, shell exec) and should only be set when the user has explicitly signed off for a given task.
- `agy_capabilities` is a point-in-time snapshot (dated in the file). Model rosters and quota mechanics change often — Claude is instructed to WebFetch antigravity.google/docs if something looks stale.

## Dev

```bash
node test/smoke.mjs   # end-to-end tool smoke test over real stdio transport
```
