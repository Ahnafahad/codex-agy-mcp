# Antigravity CLI (`agy`) — Capabilities Brief

Last verified: 2026-10-14, against Antigravity CLI v1.3.4, official docs at
antigravity.google/docs/cli/*, and live testing on this machine. Model
rosters and quota mechanics change often — if something here looks stale,
WebFetch antigravity.google/docs/cli/reference/ and
antigravity.google/docs/cli/headless/ before trusting this file blindly.

## What this is

`agy` is Google's agentic coding CLI. It authenticates with a Google
account (not a per-token API key) and draws on that account's Antigravity
plan quota — Free, Google AI Pro, or Google AI Ultra. That is the whole
point of routing work through it instead of a raw Gemini API key: cost is
governed by subscription quota refresh windows, not by a per-token bill.

It is a full agent, not just a chat model: it can read/write files, run
shell commands, spin up subagents, and use Agent Skills/Hooks/Plugins —
all gated behind a permission system.

## Models available — LIVE, appended below at call time

This tool fetches `agy models` fresh on every call and appends the current
catalog after this document (see "LIVE MODEL CATALOG" below) — so the
model list you're reading is never a stale hardcoded snapshot, even as
Google ships new point releases. Don't trust any model-name examples
elsewhere in this document's prose as exhaustive; always check the live
block. The `{high,medium,low}` suffix on Gemini slugs is a baked-in
reasoning-effort preset, separate from (but overlapping) the `--effort`
flag on `agy_run`.

## Model family comparison — which model for which job

Grounded in Gemini 3.x family benchmarks/pricing (Flash vs Pro trade-off
is stable across point releases even as version numbers climb — apply
this pattern to whatever the live catalog's newest versions are):

| Family | Strengths | Weaknesses | Use for |
|---|---|---|---|
| **Flash** (any version, `low`/`medium` effort) | ~3-4x faster output throughput, far cheaper, still strong at coding/agent/tool-calling benchmarks | Less reliable on deep multi-step reasoning, smaller effective context before quality degrades | Default choice: bulk work, high-volume calls, coding assistance, agent/tool loops, anything latency-sensitive |
| **Flash** (`high` effort) | Meaningfully better reasoning than low/medium at modest extra cost | Still not Pro-level on the hardest problems | Medium-difficulty tasks that don't justify Pro |
| **Pro** (`high` effort) | Best-in-class abstract reasoning, largest context window (up to ~2M tokens on some releases), highest benchmark scores | Slower (roughly 1/3 the throughput of Flash), several times more expensive per token | Deep research, complex multi-step reasoning, algorithm/architecture work, massive-document synthesis, correctness-critical tasks |
| **Claude** (Sonnet/Opus, Ultra plan only) | Different training lineage — useful as a genuine second opinion, strong general reasoning/writing | Counts against the same combined Antigravity quota | Cross-checking a Gemini result, tasks where you specifically want non-Gemini judgment |
| **GPT-OSS** (Ultra plan only) | Another independent lineage for diversity of opinion | Less established benchmark track record in this pipeline | Same second-opinion use case as Claude, or when the user asks for it by name |

**Escalation pattern** (recommended default): try Flash first — `medium`
effort for anything non-trivial — and only escalate to Pro `high` when
the task is genuinely hard reasoning, needs the largest context window,
or Flash's result looks weak on inspection. This mirrors how production
Gemini deployments are architected (Flash as the front door, Pro as the
escalation tier) and is exactly what `agy_recommend_model` encodes.

## Quota mechanics — read this before batching tasks

- **Free**: modest quota, refreshed weekly.
- **Google AI Pro**: generous quota, refreshed every 5 hours, until a
  weekly cap is hit.
- **Google AI Ultra**: highest quota, 5-hour refresh, highest weekly cap,
  and exclusive access to third-party models (Claude, GPT-OSS).
- Consumption is **work-scaled, not per-prompt**: a simple one-shot answer
  costs little; a task that triggers multi-step tool use, file reads, or
  **subagents** can burn quota fast — subagents run in parallel and each
  one is its own chain of model calls. Real-world reports describe
  5-hour-window lockouts after only a couple of heavy prompts. Default to
  narrow, single-purpose prompts rather than open-ended "go figure it out"
  goals when quota matters.
- **Real quota IS checkable headlessly — use `agy_check_quota`, not
  guesswork.** The interactive `/usage` slash command doesn't resolve
  specially in `--print` mode (it gets treated as a literal prompt that
  tries to read a file, gets auto-denied, and returns empty) — but `agy`
  ships a local Connect RPC companion process (HTTPS on a loopback port,
  self-signed cert) that `/usage` itself reads from:
  `GetUserStatus` on `127.0.0.1:<port>`. `agy_check_quota` finds the port
  by matching listening sockets to running `agy.exe` processes and POSTs
  to that endpoint directly — a plain HTTP call, **zero LLM tokens**. It
  returns plan tier, prompt/flow credit balances, and per-model remaining
  quota fraction + reset time. This only works while at least one `agy`
  process is alive (its RPC server dies when the process exits), so call
  it while an interactive session is open or shortly after an `agy_run`
  call. Technique credit: community plugin
  `tanaikech/antigravity-cli-check-usage-plugin`, building on
  `skainguyen1412/antigravity-usage`'s reverse-engineering of the
  endpoint — same idea, reimplemented natively in this MCP instead of
  shelling out to their Python/Bash hook scripts.
- `agy_usage_report` is a secondary, locally-tracked token tally (only
  counts calls made through this MCP) — use it as a fallback when no agy
  process is running for `agy_check_quota` to query, not as the primary
  source.

## Effort levels (`--effort`; the live list is in `agy_run`'s schema)

`agy_run` reads the levels from the installed CLI's `--help` at startup
(as of v1.3.4: low, medium, high, xhigh, max). Gemini slugs already carry a
tier (`-low/-medium/-high`), so don't pass both a tiered slug and a
different `effort`: the CLI rejects the combination. Since v1.3.4 a base
model name without a tier is accepted and gets the model's default level.
`xhigh`/`max` burn quota fast; only use them for the hardest problems.

- `low` — fastest, cheapest, least reasoning. Good for: formatting,
  simple lookups, short rewrites, boilerplate.
- `medium` — balanced default for most delegated tasks.
- `high` — deep reasoning, multi-step planning. Use for genuinely hard
  problems only; it costs more quota and time. Don't default to `high`
  just because a task "seems important" — reserve it for tasks that
  actually need multi-step reasoning or careful correctness (e.g. subtle
  bugs, architecture tradeoffs, math/logic-heavy work).

## Skills, Subagents, Hooks, Plugins

- **Agent Skills**: packaged instructions loaded at local (workspace) or
  global scope, browsable interactively via `/skills`. Workspace skills,
  rules and agents load from `.agents/` folders between the working
  directory and the workspace root, so pass `workingDirectory` on
  `agy_run` to give a run that project's skills. Plugins (bundles of
  skills, MCP servers, subagents, rules, hooks) are managed with
  `agy plugin install|list --json`; `agy plugin import claude` imports
  Claude Code plugins. There's still no headless command that lists
  skills.
- **Subagents**: background tasks the main agent can spin up, monitored
  via `/agents` in an interactive session. These are the main quota-burn
  risk — a single vague instruction can fan out into 10+ model calls.
  When delegating via `agy_run`, prefer one clear, scoped ask over a broad
  goal that invites the agent to spawn subagents on its own.
- **Custom agents**: selectable via `--agent <name>` on `agy_run`, listed
  by `agy_list_agents`. Empty by default until the user configures one.
- **Hooks / Plugins**: pre-flight/post-format script hooks and
  slash-command plugins; configured by the user, not something this MCP
  manages.

## Permissions in headless mode — why some `agy_run` calls come back empty

Headless mode can't show interactive approval prompts. Behavior:
- File reads/writes **inside the workspace** are generally auto-allowed.
- Shell commands and anything outside the workspace default to
  soft-deny: the run finishes with `status: "SUCCESS"` but an **empty**
  `response`, plus a `jetski: ... auto-denied` note on stderr.
- Fix by either scoping the prompt so it doesn't need denied tools, or
  (only with explicit user sign-off, since it approves *everything*
  including shell exec) passing `dangerouslySkipPermissions: true` to
  `agy_run`.
- Safer middle grounds on `agy_run`: `mode: "plan"` (read-only planning)
  or `mode: "accept-edits"` (auto-approves file edits, not shell), and
  `sandbox: true` for terminal restrictions.
- If a response comes back empty, check `stderr` in the tool result
  before assuming the model just had nothing to say — it's very likely a
  silently-denied tool call.

## What Gemini (via Antigravity) is good for

- **Large-context work**: long documents, big codebases, multi-file
  analysis — Gemini's context window is a real strength over
  smaller-context alternatives.
- **Multimodal tasks**: image/video/audio understanding, image
  generation (Nano Banana Pro on Pro models), YouTube video analysis,
  document/PDF/table extraction — things Claude Code itself can't do
  natively.
- **Bulk/parallelizable text work**: summarization, extraction,
  structured-JSON output (`--json-schema`), translation, boilerplate
  generation, code review passes on isolated files — good candidates to
  offload so Claude's own budget is spent on orchestration and judgment
  calls instead.
- **Web-grounded lookups**: Google Search grounding for current-events or
  fact-checking style queries (when the underlying tool/skill is enabled).
- **Second-opinion / brainstorming**: useful as an independent model to
  sanity-check a plan or catch blind spots before committing.

## What it's not good for (here)

- **Precise multi-step orchestration across a whole task** — that's what
  you (Claude, the caller) should keep doing; use `agy_run` for
  well-defined sub-tasks, not as a drop-in replacement for your own
  planning.
- **Anything needing a hard latency/quota guarantee** — 5-hour windows and
  work-scaled consumption mean a heavy task can lock out further calls
  until refresh, with no headless way to check how close to the edge you
  are. Budget conservatively; prefer several small `agy_run` calls with
  `low`/`medium` effort over one enormous `high`-effort ask.
- **Tasks requiring shell/file access outside the workspace** without the
  user explicitly approving `dangerouslySkipPermissions` — don't set that
  flag on your own judgment call.
- **Anything where you need the real remaining-quota number** — not
  exposed headlessly (see above); ask the user to check interactively.

## How to prompt it well (this is the actual skill)

1. **Be concrete and scoped.** One clear task per `agy_run` call. Vague
   goals invite tool exploration and subagent fan-out, which burns quota
   fast for little gain.
2. **Give it everything it needs up front** — relevant file paths,
   context, constraints, and the exact output shape you want — since it
   can't ask you clarifying questions mid-run in headless mode.
3. **Ask for structured output** (`jsonSchema`) when you need to parse the
   result programmatically, instead of scraping prose.
4. **Match effort to difficulty.** Default `medium`; drop to `low` for
   trivial asks; reserve `high` for genuinely hard reasoning.
5. **State the model explicitly** when it matters. Get the slug from
   `agy_recommend_model` (Pro-class for hard reasoning or multimodal work
   when the plan has one, a low Flash tier for bulk/cheap work, Claude/GPT-OSS
   for a second opinion). Never reuse a slug from memory: they get retired.
6. **Treat it as a worker, not a peer** — you (Claude) own the plan,
   decide what to delegate, write the prompt, and validate what comes
   back. Don't hand off ambiguous "figure this out" tasks; decompose
   first, then delegate the well-defined pieces.
7. **Check `usage` on every result.** `agy_check_quota` gives live
   remaining quota while an agy process is up. `agy_usage_report` shows
   per-model success rate, average duration and tokens, so use it to learn
   which models actually finish on this machine.
8. **Apply the Gemini-specific techniques below** (context ordering,
   delimiters, few-shot, output format) on top of this general strategy —
   they're what actually moves quality/speed for Gemini specifically,
   not generic prompt-engineering advice.

## Gemini-specific prompting techniques (not generic LLM advice)

These come from Google's own Gemini prompting-strategies guidance and are
specific to how Gemini models actually behave — use them in every
`agy_run` prompt you write, not just general "be clear" advice:

1. **Front-load context, put the actual question last.** For any prompt
   with substantial context (a document, file contents, background),
   supply all of it first, then the instruction/question at the very end,
   optionally anchored with a transition like "Based on the information
   above, ...". Gemini attends better to instructions placed after the
   context than before it.
2. **Put critical constraints in a clearly delimited block**, not buried
   in prose — use consistent delimiters (either XML-style tags like
   `<task>`/`<constraints>`/`<output_format>`, or Markdown headers) and
   stick to one style per prompt. Don't mix.
3. **State the output format explicitly.** Gemini 3 models default to
   terse output — if you want prose, tables, a specific JSON shape, or a
   particular length, say so, or use `jsonSchema` for anything you'll
   parse programmatically rather than asking for JSON in prose.
4. **Don't ask for step-by-step reasoning explicitly** — Gemini 3 models
   already do internal "thinking" (visible as `thinking_tokens` in the
   usage object); asking it to "think step by step" out loud in the
   visible response mostly just adds verbosity and cost. If a task needs
   more reasoning depth, raise `effort` instead, or add a short nudge
   like "think carefully before answering" rather than requesting a full
   written-out chain of thought.
5. **Use few-shot examples for anything format-sensitive.** One or two
   examples with exactly the format you want (consistent delimiters,
   consistent whitespace) reliably beats a prose description of the
   format. Don't mix inconsistent example formatting — it confuses
   pattern-matching more than it helps.
6. **Break compound tasks into one instruction per call.** A prompt doing
   three unrelated things at once degrades quality on all three; either
   issue separate `agy_run` calls or make the task list explicit and
   numbered within one prompt.
7. **Cap `max_output_tokens`-equivalent scope by asking for exactly what
   you need** ("a 3-bullet summary", "just the corrected code block, no
   explanation") — unbounded prompts get unbounded (slower, costlier)
   responses.
8. **Don't lower the model's temperature/creativity settings if you have
   access to them** — for Gemini 3.x, Google explicitly recommends
   leaving sampling params at defaults; forcing near-zero temperature can
   cause looping or degraded reasoning rather than more reliable output.
   (This CLI doesn't expose temperature directly — `--effort` is the
   relevant lever here.)
9. **If a response seems evasive or safety-filtered**, don't assume the
   task is impossible — rephrasing, reordering the prompt's components,
   or reframing as a narrower/more concrete ask often resolves it.

## Picking a model — don't guess, ask `agy_recommend_model`

Google ships new Gemini point releases often (this catalog has already
seen 3.6, 3.7, 3.8 Flash and 3.1 Pro show up in quick succession). Never
hardcode a model slug from memory or from this document — call
`agy_list_models` (or `agy_recommend_model` with a task type) to get the
live catalog and let version-number parsing pick the newest generation
automatically. `agy_recommend_model` does exactly this: it pattern-matches
`gemini-{version}-{flash,pro}-{effort}` / `claude-*` / `gpt-oss-*` slugs,
sorts by version, and returns the best current pick per task category
(`bulk-cheap`, `balanced`, `hard-reasoning`, `multimodal`, `third-party`)
— so recommendations stay correct as new models ship, with no maintenance
needed on this file.

## Wider `agy` plugin/skill ecosystem (for context, not bundled here)

Antigravity CLI has a native plugin system (`agy plugin install <git-url>`)
and a real community around it, worth knowing about when a task might be
better served by an existing plugin than a raw `agy_run` prompt:
- **Skills managers**: `rmyndharis/antigravity-skills`,
  `sickn33/antigravity-awesome-skills` — curated/installable skill packs
  (skills land in `~/.gemini/antigravity-cli/skills/`, one markdown file
  per skill, becomes a `/command`).
- **Package managers**: `ZaunEkko/agy-plugins-cli` — manages plugin
  marketplaces, hooks, and MCP config merges on top of the native
  installer.
- **Claude Code bridges**: `simplybychris/antigravity-plugin-cc` and
  `yuting0624/antigravity-for-claude-code` — Claude Code plugins that add
  `/agy:ask`, `/agy:delegate`, `/agy:research` style slash commands,
  conceptually similar to what this MCP does natively as tools instead of
  slash commands.
- **Hooks**: `ChernegaSergiy/antigravity-hooks` (lifecycle event hooks),
  and the quota-warning plugin cited above.

These are the user's to install if wanted (`agy plugin install <url>`
inside an interactive session) — this MCP doesn't manage them, but
`agy_list_agents` and an interactive `/skills`/`/mcp` check will reveal
what's currently installed if it matters for a task.

## Source docs (fetch live if this file feels stale)

- antigravity.google/docs/cli/reference/ — slash commands, keybindings,
  settings.json
- antigravity.google/docs/cli/headless/ — print/headless mode, flags,
  output formats, exit codes
- antigravity.google/docs/plans/ — Free/Pro/Ultra quota and model access
- antigravity.google/changelog?tab=cli — CLI changelog
- ai.google.dev/gemini-api/docs/prompting-strategies — Google's own
  Gemini prompting best practices (source for the techniques section
  above; re-check if Gemini's behavior around a technique seems to have
  changed)
