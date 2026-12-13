# codex-mcp

MCP server that lets Claude Code (or any MCP client) delegate tasks to OpenAI's [Codex CLI](https://github.com/openai/codex). It works with ChatGPT-plan logins as well as API keys.

Why another Codex MCP? Existing wrappers hardcode model names and force one onto every call. On a ChatGPT-plan login that breaks as soon as OpenAI renames models (`400 … model is not supported when using Codex with a ChatGPT account`). This one hardcodes nothing:

- **Live model catalog.** Models come from `codex debug models`: OpenAI's own priority order, descriptions, effort levels, context window and modalities.
- **Self-updating recommendations.** `codex_recommend_model` picks by OpenAI's priority and the model descriptions (workhorse / frontier / fast), so new releases are used automatically.
- **Automatic error recovery.** A rejected model or effort triggers one retry with a live substitute, reported in `recovered`. Other failures come back with a `hint` (login, usage limit, timeout, skill overload).
- **Prompting built in.** The server sends OpenAI's Codex prompting rules (XML block contracts, one job per run, contract over effort) as MCP instructions, and `codex_capabilities` has the full guide with templates.
- **No prompt-length limit.** Prompts go over stdin, not the command line.
- **Learns from use.** `codex_usage_report` shows per-model success rate, average duration and tokens per call.

## Tools

| Tool | What it does |
|---|---|
| `codex_run` | Run a task (`codex exec`). Options: model, effort, sandbox, working directory, resume by `threadId`, images, image generation (`imageGeneration: true`), JSON output schema, timeout. |
| `codex_review` | Built-in code review of uncommitted changes, a base branch, or a commit. |
| `codex_list_models` | Live catalog. |
| `codex_recommend_model` | Model and effort for `balanced`, `frontier`, `fast`. |
| `codex_usage_report` | Local per-model stats. |
| `codex_capabilities` | Prompting guide, model roles, cost trade-offs, sandbox modes, plus the live catalog and CLI version. |

## Setup

1. Install the Codex CLI and sign in (`codex login`).
2. Install this server:

   ```bash
   git clone https://github.com/Ahnafahad/codex-mcp.git && cd codex-mcp && npm install
   claude mcp add codex-mcp -s user -- node /absolute/path/to/codex-mcp/index.js
   ```

3. Restart Claude Code.

Set `CODEX_PATH` if `codex` isn't on PATH.

## Development

```bash
npm test        # offline unit tests (catalog routing, recovery, event parsing)
npm run smoke   # end-to-end over stdio against your real codex (uses a little quota)
```

## License

MIT
