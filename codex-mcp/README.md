# codex-mcp

Lets Claude Code (or any MCP client) hand work to OpenAI's [Codex CLI](https://github.com/openai/codex), a full coding agent. It runs on your existing ChatGPT plan, not a per-token API bill.

You say what you want done. The server picks the model and effort, adds the standing rules, runs the job, and returns the answer with a one-line footer.

```
codex_run({ prompt: "Add a dark mode toggle to settings.tsx. Done when npm test passes.", task: "build", workingDirectory: "…" })

→ Added the toggle in settings.tsx and a test. All 41 tests pass.

  [gpt-6.2-sol/medium (auto: build, your pick 27/54) · 78s · 77k in, 584 out, ~$0.04 API-equiv · threadId 01a2…]
```

## What it does for you

- **Costs Claude far fewer tokens.** No guide to read first, no model lookup, no duplicated answers, no JSON wrapper.
- **Stays current without updates.** Models come from the installed CLI, prices and release dates from [models.dev](https://models.dev), and prompting advice from OpenAI's own docs. No model name appears in the code, so a new or renamed model needs no release.
- **Learns how to prompt a new model.** When a model first appears in your CLI, a background job runs once: it reads OpenAI's prompting guide for it, turns that into a few one-line tips, and sits a set of exams with and without each one. A tip is added to later prompts only if it scores higher, then higher again on new questions. All testing runs on Gemini through the `agy` CLI, so it uses no Codex quota; that Gemini results carry over to a Codex model is an assumption. Without `agy`, nothing is added. Run it by hand with `npm run study -- <model>`; switch it off with `DELEGATE_STUDY=off`. Results are in `tips.json` in the data folder. First results, `gpt-6.2-sol` guide tested on Gemini, 25 December 2026: no tip kept. Coding and exact-text answers were already at full marks; on the hardest review exam one tip rose from 33% to 51%, then fell from 50% to 45% on new questions, so it was dropped.
- **Claude picks the model, unless you name one.** The live models and prices are in the tool description, so Claude can choose without a lookup, or leave it to the server. A model you name always wins, and only those picks are learned. The habit follows the family: ask for `sol` today and you get the next `sol` when it ships. A habit never pulls real work down to the cheapest model.
- **Watches cost.** Cheap models for mechanical work, the flagship for hard problems, and cheaper picks when your plan quota runs low.
- **Is honest about failures.** Retries are shown in the footer, a killed run is an error, and a job that already did work is never run twice.

## Measured

| | v1 | v2 |
|---|---|---|
| Text returned to Claude, 528 real calls to both servers replayed | 2.26M characters | 0.70M (**−69%**) |
| Same, not counting the answers themselves | 1.77M | 0.21M (**−88%**) |
| Everything, including the prompts Claude writes | 3.40M | 1.84M (**−46%**) |
| Live A/B on this server, 3 tasks with hidden checks | 15,735 characters, 3/3 passed | 2,043, 3/3 passed (**−87%**) |
| Quality: 5 harder jobs, 33 hidden checks (parser, async pool, bug hunt, messy ledger, web page) | 33/33, on the most expensive model | 33/33, on cheaper models |
| Default pick matches the family the user asked for, 120 past runs | 52% with learning off | **69% with learning on** |

One person's history, counted in characters rather than tokens. The replay covers the 528 of 709 calls that returned a result; the last text row adds the prompts and the other 181, which were denied or moved to the background. It assumes Claude still calls every helper tool as often as before. The router was replayed in time order, seeing only earlier runs; whether the user asked for a model is inferred from its name appearing in what they typed. Each quality job ran once per version, so read those scores as "no loss found", not "better".

## Tools

| Tool | What it does |
|---|---|
| `codex_run` | Run a job. `task` is `quick`, `build`, `hard`, `review`, `research` or `visual`; it is guessed if you leave it out. |
| `codex_review` | Built-in code review of uncommitted changes, a branch or a commit. |
| `codex_list_models` | Live models with price and release date. |
| `codex_recommend_model` | What the router would pick, and why. |
| `codex_usage_report` | Success, time, tokens and cost per model, plus learned habits. Pass `threadId` and a `verdict` to teach it. |
| `codex_capabilities` | Short briefing guide with OpenAI's current advice. |

## Setup

Paste this into Claude Code:

> Set up codex-mcp from https://github.com/Ahnafahad/codex-agy-mcp for me. Follow the Setup section of codex-mcp/README.md step by step, check each step before the next, and guide me through anything I have to do myself.

You need [Claude Code](https://claude.com/claude-code), Git, Node.js 20.11 or newer, and a ChatGPT account whose plan includes Codex. You don't need the Codex CLI yet; that is step 2.

### Steps (for Claude, or by hand)

Claude: run each check first and skip what is already done. Before you install anything, tell the user what it is and get their yes. Signing in is the user's part: never ask for a password, code or API key in the chat.

1. **Node and Git.** `node --version` must say 20.11 or higher, and `git --version` must work. If not, get them from [nodejs.org](https://nodejs.org) and [git-scm.com](https://git-scm.com).

2. **Codex CLI.** Check with `codex --version`. If it is missing:

   ```bash
   # macOS, Linux
   curl -fsSL https://chatgpt.com/codex/install.sh | sh
   ```

   ```powershell
   # Windows (PowerShell)
   powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"
   ```

   The command may not be found until a new terminal is opened. `npm install -g @openai/codex` works too, on any system.

3. **Sign in.** Check with `codex login status` (it says "Logged in"). If not signed in, ask the user to open a **new terminal window of their own** and run:

   ```bash
   codex login
   ```

   A browser opens. They sign in with their ChatGPT account, approve, and come back to say it's done. No browser on that machine (SSH, server)? Use `codex login --device-auth` instead: it prints a link to open on another device. Device code login must first be turned on in ChatGPT security settings. Run the check again, and go on only when it passes.

4. **This server.** Clone it somewhere permanent (once; both servers are in the same repo), because Claude Code runs it from that folder:

   ```bash
   git clone https://github.com/Ahnafahad/codex-agy-mcp.git
   cd codex-agy-mcp/codex-mcp
   npm install
   claude mcp add codex-mcp -s user -- node "/absolute/path/to/codex-agy-mcp/codex-mcp/index.js"
   ```

   Use the real absolute path; on Windows write it with forward slashes, like `C:/Users/you/codex-agy-mcp/codex-mcp/index.js`. Then `claude mcp list` should show `codex-mcp` as connected.

5. **Restart.** The user closes Claude Code and its terminal, opens a new terminal, and starts Claude Code again. The tools appear only after this.

6. **Try it.** The user says: *"Ask Codex to reply with the word ready."* An answer with a footer like `[model/effort · 5s · …]` means everything works.

### If something goes wrong

| What you see | What to do |
|---|---|
| `Failed to launch codex` | The CLI isn't installed, or Claude Code started before it was. Do step 2, then step 5. Still failing? Add `-e CODEX_PATH=/full/path/to/codex` (step 4) after `-s user`. |
| `Not logged in` | Step 3. |
| `claude mcp list` says failed to connect | Run `node index.js` in the server's folder and read the error. Usually `npm install` was skipped or Node is older than 20.11. |
| `claude mcp list` says not checked, folder not trusted | Not an error. Start `claude` in that folder once and accept the trust question, or just go on to step 5. |
| `already exists` from `claude mcp add` | `claude mcp remove codex-mcp -s user`, then add it again. |

Optional: `npm run learn` teaches the router from your past Claude Code sessions. It reads `~/.claude/projects` on your machine and stores only time, task type, model, effort and status.

## Settings

| Variable | Effect |
|---|---|
| `CODEX_MCP_ROUTING=off` | Use your CLI's default model unless one is named. |
| `DELEGATE_OFFLINE=1` | Never fetch prices or docs. |
| `CODEX_PATH` | Path to the CLI if it isn't found. |
| `DELEGATE_DATA_DIR` | Where the log and cache live (default `~/.codex-mcp`). |

## Privacy

The log stays on your machine and holds no prompts or answers. The only outside requests are plain downloads of public pages from models.dev and OpenAI, with nothing about you in them. Set `DELEGATE_OFFLINE=1` to stop those too.

## Good to know

- Costs are API-equivalent, for comparison. Plans meter usage their own way.
- Headless runs use `~/.codex/lean.config.toml` if it exists, a good place to turn off plugins a one-shot job doesn't need. `CODEX_MCP_PROFILE=none` disables that.
- With no `sandbox` set, your own Codex config decides what a run may touch.

## Development

```bash
npm test        # offline
npm run smoke   # end to end against your real CLI; uses a little quota
```

`lib/router.js`, `lib/live.js`, `lib/usage.js`, `lib/learn.js`, `lib/exam.js` and `lib/study.js` are identical in `codex-mcp` and `agy-mcp`. Change both; the tests on GitHub fail if they differ.

Not affiliated with Anthropic, OpenAI or Google. MIT.
