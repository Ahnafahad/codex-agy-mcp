# OpenAI Codex CLI (`codex`): Capabilities and Prompting Brief

Last verified: 2026-10-14, against Codex CLI v0.162.1. The live model
catalog (from `codex debug models`) and the installed CLI version are
appended below on every call. When they disagree with this text, trust them.

## What this is

`codex` is OpenAI's agentic coding CLI. On a ChatGPT-plan login it draws on
the plan's usage limits rather than a per-token API bill. It reads and edits
files, runs shell commands inside a sandbox, searches the web, and keeps
threads you can resume. Headless runs go through `codex exec`.

## Picking a model: never guess slugs

Model names change every few weeks, and ChatGPT-plan logins reject many
API-only names with `400 ... not supported when using Codex with a ChatGPT
account`. Call `codex_list_models` or `codex_recommend_model`. The catalog
is OpenAI's own ordering (`priority`: 1 = their recommended default) and
carries per-model descriptions, effort levels, context window and input
modalities. `codex_run` also recovers on its own: if a model is rejected,
it retries once with the current recommended model and reports
`recovered` in the result.

Rough roles, read from the catalog's descriptions rather than the names:
- **workhorse** ("workhorse", priority 1): default for coding and everyday work.
- **frontier** ("frontier", "most demanding"): the hardest reasoning,
  architecture, and subtle bugs. Slower, and uses more of the plan.
- **fast** ("fast", "affordable"): mechanical edits, bulk transforms,
  simple questions.

## Reasoning effort: the main cost dial

The levels come from the catalog (typically low, medium, high, xhigh, max,
and on some models `ultra`, which auto-delegates to subagents). Each model
has its own default. Token savers:
- Start at the model's default or `low`. Raise effort only after a run
  comes back shallow.
- OpenAI's own guidance: **tighten the prompt contract before raising
  effort.** "Think harder" in prose does nothing that `effort` doesn't do
  better.
- `xhigh`/`max`/`ultra` use a lot of quota. Reserve them for
  correctness-critical work.

## How to prompt Codex (OpenAI's guidance for GPT-5.x/6 Codex models)

Prompt it like an operator briefing a capable engineer, not like a chat.
Headless runs can't ask you clarifying questions, so the prompt has to
stand on its own.

1. **One job per run.** Split review, fix, and docs into separate runs.
   For follow-ups, resume the thread (`threadId`) and send only the delta.
2. **Say what done looks like.** Codex won't infer the end state.
3. **Use stable XML blocks** for structure. Add only the blocks the task
   needs:
   - `<task>`: always. The concrete job, the repo/failure context, and
     the expected end state.
   - `<structured_output_contract>` / `<compact_output_contract>`: when
     the shape of the answer matters (or use `outputSchema` for real JSON).
   - `<default_follow_through_policy>`: "Default to the most reasonable
     low-risk interpretation and keep going. Only stop when a missing
     detail changes correctness, safety, or an irreversible action."
   - `<completeness_contract>` + `<verification_loop>`: implementation
     and debugging. "Run the tests and revise if a check fails."
   - `<missing_context_gating>` / `<grounding_rules>`: review, research,
     root cause. "Do not guess repository facts; label hypotheses."
   - `<action_safety>`: write-capable runs. "Keep changes scoped; no
     unrelated refactors."
   - `<research_mode>` + `<citation_rules>`: comparisons and
     recommendations.
4. **Don't over-prompt.** Codex models are trained for agentic coding.
   Don't ask for a plan preamble or step-by-step narration, and don't
   repeat instructions. Contradictory instructions waste reasoning,
   because GPT-5+ follows instructions literally.
5. **Avoid shouting.** Absolute language ("ALWAYS", "be extremely
   thorough") makes these models over-use tools. Plain statements work.
6. **Point at files instead of pasting them.** Give paths and set
   `workingDirectory`. Codex reads the files itself, which is cheaper and
   more accurate than pasted excerpts.
7. **Persistent instructions belong in `AGENTS.md`** in the repo. Codex
   loads it automatically on every run.

Anti-patterns: "take a look and tell me what you think" (no task),
"investigate and report back" (no output contract), "think harder" (use
effort or a verification loop), and claims of certainty with no grounding
rules.

Minimal template:

```xml
<task>Fix the failing test in tests/test_parser.py::test_dates. Root-cause it; the fix must not change the public API.</task>
<completeness_contract>Resolve fully; check related edge cases.</completeness_contract>
<verification_loop>Run pytest tests/test_parser.py and revise until it passes.</verification_loop>
<action_safety>Touch only files needed for this fix.</action_safety>
<compact_output_contract>Return: root cause, files changed, test result.</compact_output_contract>
```

## Sandbox and permissions

`sandbox` on `codex_run`: `read-only` (analysis, review, safest),
`workspace-write` (edits inside the working directory, the normal choice
for implementation), `danger-full-access` (only with explicit user
sign-off). Default: whatever the user's `~/.codex/config.toml` says.

## What it's good for

- Implementation and refactors in a real repo, where it runs the tests itself.
- An independent second opinion: code review (`codex_review` on
  uncommitted changes, a branch, or a commit), and debugging diagnosis.
- Image input (`images`: screenshots of UI bugs, diagrams).
- Image generation: pass `imageGeneration: true`. Headless runs use the lean profile, which turns `image_gen` off; without the flag Codex says the tool is unavailable.
- Structured extraction (`outputSchema`: a JSON Schema string).
- Web-grounded research. Search is built in, so ask it to cite sources.

## Skills, plugins, AGENTS.md

Codex loads skills from `~/.agents/skills` and `~/.codex/skills`, plus
plugins (`codex plugin`). If the run result carries the warning
`Exceeded skills context budget`, the user has too many skills installed:
Codex drops the descriptions, skills stop working, and every call pays for
the overflow. Tell the user. Pruning skill folders fixes it.

## Result shape

`codex_run` returns `status` (SUCCESS/ERROR), `response` (final message),
`messages` (all agent messages), `threadId` (pass back to resume),
`usage` (input/cached/output/reasoning tokens), `warnings`, `error`,
and `hint`/`recovered` when they apply.
