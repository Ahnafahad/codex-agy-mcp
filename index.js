#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { z } from "zod";
import { runCodex, runReview, listModels, getVersion } from "./lib/codex.js";
import { recommendModel, recoveryFor, hintFor } from "./lib/recommend.js";
import { recordUsage, usageReport } from "./lib/usage.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const text = (value) => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});
// Slugs go into `-c key="value"` TOML overrides, so allow only plain slug characters.
const SLUG = /^[A-Za-z0-9._:-]+$/;
const fail = (err) => ({ isError: true, ...text(`Error: ${err?.message ?? err}`) });

const INSTRUCTIONS = `Delegates work to OpenAI's Codex CLI on the user's ChatGPT plan.
Before the first codex_run in a session, read codex_capabilities (prompting guide + live catalog).
Prompting rules (OpenAI guidance for Codex models):
- One job per run; say what "done" looks like. Headless runs can't ask questions, so make the prompt self-contained.
- Structure with XML blocks: <task> always; add <completeness_contract>/<verification_loop> for code, <grounding_rules> for review/research, <action_safety> for write runs, an output contract when shape matters.
- Point at file paths and set workingDirectory instead of pasting code.
- Tighten the prompt before raising effort. No "think harder", no ALL-CAPS absolutes.
- Never guess model slugs: use codex_recommend_model. Resume with threadId and send only the delta.`;

const server = new McpServer({ name: "codex-mcp", version: "1.0.0" }, { instructions: INSTRUCTIONS });

// codex reports usage in its own field names; store them in the shared shape.
const normalizeUsage = (u) =>
  u && {
    input_tokens: u.input_tokens || 0,
    output_tokens: u.output_tokens || 0,
    thinking_tokens: u.reasoning_output_tokens || 0,
    cache_read_tokens: u.cached_input_tokens || 0,
    total_tokens: (u.input_tokens || 0) + (u.output_tokens || 0),
  };

server.registerTool(
  "codex_run",
  {
    description:
      "Runs one task through the Codex CLI headlessly (codex exec) on the user's ChatGPT plan. Codex is a full coding agent: it reads and edits files, runs tests, and searches the web. Read codex_capabilities first for the prompting guide. Can generate images with imageGeneration: true. Returns response, threadId (to resume), token usage. Recovers automatically from rejected model names.",
    inputSchema: {
      prompt: z.string().describe("Self-contained task, ideally XML-structured (<task>, output contract, verification). Sent over stdin, so length isn't limited by the command line."),
      model: z.string().regex(SLUG).optional().describe("Model slug from codex_list_models / codex_recommend_model. Omit to use the user's config default."),
      effort: z.string().regex(SLUG).optional().describe("Reasoning effort; valid values per model are in codex_list_models (typically low|medium|high|xhigh|max). Omit for the model's default."),
      sandbox: z.enum(["read-only", "workspace-write", "danger-full-access"]).optional().describe("read-only for analysis/review; workspace-write for edits; danger-full-access only with explicit user sign-off. Omit for the user's config."),
      workingDirectory: z.string().optional().describe("Repo/folder Codex works in (its AGENTS.md and skills load from here)."),
      threadId: z.string().optional().describe("Resume a previous run's thread; send only the follow-up instruction."),
      images: z.array(z.string()).optional().describe("Image file paths to attach (screenshots, diagrams)."),
      imageGeneration: z.boolean().optional().describe("Set true when the task must create or edit images (Codex's image_gen tool). Headless runs use a lean profile with image generation off, so without this Codex reports the tool as unavailable."),
      outputSchema: z.string().optional().describe("JSON Schema (as a string) the final response must follow."),
      timeoutSeconds: z.number().optional().describe("Kill the run after this many seconds. Default: no limit."),
      autoRecover: z.boolean().optional().describe("Retry once on a recoverable failure (rejected model or effort). Default true."),
    },
  },
  async (args) => {
    const log = (a, r) => {
      try {
        recordUsage({ model: a.model, effort: a.effort, usage: normalizeUsage(r.usage), status: r.status, error: r.error });
      } catch {
        // usage logging must never break a call
      }
    };
    try {
      const started = Date.now();
      let result = await runCodex(args);
      log(args, result);
      if (result.status === "ERROR" && args.autoRecover !== false) {
        const fix = recoveryFor(result, args, await listModels().catch(() => []));
        if (fix) {
          const { reason, ...override } = fix;
          const retryArgs = { ...args, ...override };
          const retry = await runCodex(retryArgs);
          log(retryArgs, retry);
          result = { ...retry, recovered: { from: args.model ?? null, to: retryArgs.model ?? null, reason, originalError: result.error } };
        }
      }
      if (result.status === "ERROR") result.hint = hintFor(String(result.error || ""));
      if (result.warnings.some((w) => /skills context budget/i.test(w))) {
        result.hint = [result.hint, "Too many skills installed: Codex dropped all skill descriptions. Prune ~/.agents/skills or ~/.codex/skills."].filter(Boolean).join(" ");
      }
      result.durationSeconds = Math.round((Date.now() - started) / 1000);
      return text(result);
    } catch (err) {
      return fail(err);
    }
  }
);

server.registerTool(
  "codex_review",
  {
    description: "Codex's built-in code review of local git changes (uncommitted, against a base branch, or a single commit). Review contract is built in; add instructions only for focus areas.",
    inputSchema: {
      workingDirectory: z.string().describe("Git repository to review."),
      uncommitted: z.boolean().optional().describe("Review staged, unstaged and untracked changes."),
      base: z.string().optional().describe("Review changes against this base branch."),
      commit: z.string().optional().describe("Review the changes introduced by this commit SHA."),
      instructions: z.string().optional().describe("Optional focus, e.g. 'concurrency and error paths only'."),
      model: z.string().regex(SLUG).optional().describe("Model slug; omit for config default."),
      timeoutSeconds: z.number().optional(),
    },
  },
  async (args) => {
    try {
      return text(await runReview(args));
    } catch (err) {
      return fail(err);
    }
  }
);

server.registerTool(
  "codex_list_models",
  {
    description: "Live model catalog from the installed Codex CLI (codex debug models): slug, description, OpenAI's priority order, effort levels, context window. Never hardcoded.",
    inputSchema: { includeHidden: z.boolean().optional().describe("Include models OpenAI hides from the picker.") },
  },
  async ({ includeHidden }) => {
    try {
      return text(await listModels({ includeHidden }));
    } catch (err) {
      return fail(err);
    }
  }
);

server.registerTool(
  "codex_recommend_model",
  {
    description: "Picks a model and effort for a task type from the live catalog, using OpenAI's own priority order and model descriptions, so it tracks new releases automatically.",
    inputSchema: {
      taskType: z.enum(["balanced", "frontier", "fast"]).describe("balanced = everyday coding (default); frontier = hardest reasoning; fast = mechanical/bulk work."),
    },
  },
  async ({ taskType }) => {
    try {
      return text(recommendModel(await listModels(), taskType));
    } catch (err) {
      return fail(err);
    }
  }
);

server.registerTool(
  "codex_usage_report",
  { description: "Token usage, success rate and average cost per model for calls made through this MCP (local log).", inputSchema: {} },
  async () => {
    try {
      return text(usageReport());
    } catch (err) {
      return fail(err);
    }
  }
);

server.registerTool(
  "codex_capabilities",
  {
    description: "Prompting guide (OpenAI's guidance for Codex models), model roles, effort/cost trade-offs, sandbox modes, plus the live model catalog and CLI version. Read before the first codex_run in a session.",
    inputSchema: {},
  },
  async () => {
    try {
      const brief = readFileSync(join(__dirname, "lib", "capabilities.md"), "utf8");
      let live;
      try {
        const [models, version] = await Promise.all([listModels(), getVersion()]);
        const verified = brief.match(/Codex CLI v(\S+?)\./)?.[1];
        const drift =
          verified && verified !== version
            ? `\n\nNote: brief verified on v${verified}; installed v${version}. Prefer the live catalog and \`codex --help\` where they differ.`
            : "";
        live =
          `CLI v${version}${drift}\n\n` +
          models
            .map((m) => `- ${m.slug} (priority ${m.priority}): ${m.description} Efforts: ${m.efforts.join("/")}, default ${m.defaultEffort}.`)
            .join("\n");
      } catch (err) {
        live = `(could not fetch live catalog: ${err.message})`;
      }
      return text(`${brief}\n\n## LIVE MODEL CATALOG (fetched now)\n\n${live}\n`);
    } catch (err) {
      return fail(err);
    }
  }
);

await server.connect(new StdioServerTransport());
