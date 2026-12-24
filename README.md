# agy-mcp

MCP server that lets Claude Code (or any MCP client) delegate tasks to Google's [Antigravity CLI](https://antigravity.google/docs/cli/) (`agy`). Calls draw on your **Google AI subscription quota** (Free/Pro/Ultra) instead of per-token API billing.

Install it once and it keeps itself current:

- **Live model catalog.** Models come from `agy models` on every call, and `agy_recommend_model` picks by family, version and tier. When Google ships a new Gemini, it's used automatically.
- **Live CLI options.** Effort levels are read from the installed CLI's `--help`, so new levels (`xhigh`, `max`, …) appear without an update.
- **Drift detection.** The knowledge brief records the CLI version it was verified against. When `agy` updates, `agy_capabilities` appends the relevant entries from `agy changelog`, so the client knows what changed.
- **Automatic error recovery.** A retired model slug, a slug that conflicts with `--effort`, or exhausted quota triggers one retry with a live substitute. The result says what was swapped (`recovered`). Unrecoverable errors come back with a `hint`.
- **Prompting built in.** The server sends Google's Gemini prompting rules as MCP instructions, and `agy_capabilities` has the full guide.
- **Learns from use.** `agy_usage_report` shows per-model success rate, average duration and tokens per call, logged locally.

## Tools

| Tool | What it does |
|---|---|
| `agy_run` | Run a task headlessly. Options: model, effort, agent, JSON schema, working directory (loads that project's `.agents/` skills), `plan`/`accept-edits` mode, sandbox, extra dirs, resume. |
| `agy_list_models` | Live model catalog. |
| `agy_recommend_model` | Best current slug for `bulk-cheap`, `balanced`, `hard-reasoning`, `multimodal`, `third-party`. |
| `agy_list_agents` | Your custom agents. |
| `agy_check_quota` | Live plan/quota (remaining % and reset time per model) via agy's local RPC. No token cost. Needs a running `agy` process. |
| `agy_usage_report` | Local per-model stats for calls made through this server. |
| `agy_capabilities` | Prompting guide, quota mechanics, live catalog, and CLI changes since the brief was verified. |

## Setup

1. Install the Antigravity CLI and sign in once interactively (run `agy`).
2. Install this server:

   ```bash
   git clone https://github.com/Ahnafahad/agy-mcp.git && cd agy-mcp && npm install
   claude mcp add agy-mcp -s user -- node /absolute/path/to/agy-mcp/index.js
   ```

3. Restart Claude Code.

If `agy` isn't on PATH or at its default install location, set `AGY_PATH`.

## Safety

`agy_run` never auto-approves tools on its own. `dangerouslySkipPermissions` approves everything, including shell commands, so only set it with the user's explicit sign-off. `mode: "plan"` and `sandbox: true` are the safer options.

## Development

```bash
npm test        # offline unit tests (routing, recovery, hints)
npm run smoke   # end-to-end over stdio against your real agy (uses a little quota)
```

## Known limits

- `agy_check_quota` only works while an `agy` process is alive.
- Prompts are passed on the command line, so on Windows keep very large inputs in files and reference their paths.

## License

MIT
