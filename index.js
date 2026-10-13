#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { z } from "zod";
import { runAgy, listModels, listAgents, getVersion, getEffortLevels, getChangelogSince } from "./lib/agy.js";
import { recommendModel } from "./lib/recommend.js";
import { checkLiveQuota } from "./lib/quota.js";
import { recordUsage, usageReport } from "./lib/usage.js";
import { recoveryFor, hintFor } from "./lib/recover.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const text = (value) => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});
const fail = (err) => ({ isError: true, ...text(`Error: ${err?.message ?? err}`) });

const INSTRUCTIONS = `Delegates work to Google's Antigravity CLI (agy) on the user's Google AI subscription quota.
Before the first agy_run in a session, read agy_capabilities (prompting guide, quota mechanics, live catalog, CLI changes).
Prompting rules (Google's Gemini guidance):
- One scoped task per run, self-contained (headless can't ask questions). Vague goals fan out into subagents and burn quota.
- Put context first and the instruction last ("Based on the above, ..."). Delimit constraints with one style (XML tags or Markdown headers).
- State the output format and length exactly; use jsonSchema for anything you parse. Use 1-2 few-shot examples for format-sensitive work.
- Don't ask for step-by-step reasoning in the output; raise effort instead. Start at low/medium.
- Never guess model slugs: use agy_recommend_model. Set workingDirectory so the project's .agents/ skills load.`;

const server = new McpServer({ name: "agy-mcp", version: "1.1.0" }, { instructions: INSTRUCTIONS });
const EFFORTS = await getEffortLevels().catch(() => ["low", "medium", "high"]);

server.registerTool(
  "agy_run",
  {
    description:
      "Runs a single prompt through the Antigravity CLI (agy) in headless mode, using the user's Google AI subscription quota instead of per-token API billing. Use this to offload well-scoped sub-tasks (bulk text work, large-context document/codebase analysis, multimodal tasks, structured extraction). Read agy_capabilities first. Keep the prompt concrete and self-contained: headless mode can't ask clarifying questions. Never pass both model (with effort suffix in the slug) and effort. Every call's token usage is logged locally and returned in the result.",
    inputSchema: {
      prompt: z.string().describe("The complete, self-contained task/prompt to send to Antigravity."),
      model: z.string().optional().describe("Model slug from agy_list_models / agy_recommend_model (the catalog changes often; don't reuse slugs from memory). Omit to use the user's default."),
      effort: z.enum(EFFORTS).optional().describe(`Reasoning effort (levels read live from the installed CLI: ${EFFORTS.join(", ")}). Token saver: 'low' for mechanical work, 'medium' default, higher only for genuinely hard reasoning.`),
      agent: z.string().optional().describe("Name of a custom agent to use, from agy_list_agents. Omit for the default agent."),
      jsonSchema: z.string().optional().describe("JSON schema (as a string) to constrain the response to structured output, returned in structured_output."),
      timeoutSeconds: z.number().optional().describe("Max wait time in seconds (default 300)."),
      continueConversation: z.boolean().optional().describe("Continue the most recent agy conversation instead of starting a new one."),
      conversationId: z.string().optional().describe("Resume a specific prior conversation by ID instead of starting a new one."),
      dangerouslySkipPermissions: z.boolean().optional().describe("Auto-approves ALL tool calls with no review. Only set this if the user has explicitly approved it for this task."),
      workingDirectory: z.string().optional().describe("Directory agy runs in. Its workspace skills/rules/agents (.agents/ folders) load from here. Defaults to this server's cwd."),
      mode: z.enum(["plan", "accept-edits"]).optional().describe("'plan' = read-only planning, no edits. 'accept-edits' = auto-approve file edits only."),
      addDirs: z.array(z.string()).optional().describe("Extra directories to add to agy's workspace."),
      sandbox: z.boolean().optional().describe("Run with terminal restrictions enabled."),
      autoRecover: z.boolean().optional().describe("Retry once on a recoverable failure (stale model slug, exhausted quota) with a live-catalog substitute. Default true."),
    },
  },
  async (args) => {
    const log = (a, result) => {
      try {
        recordUsage({
          model: a.model,
          effort: a.effort,
          agent: a.agent,
          usage: result.usage,
          durationSeconds: result.duration_seconds,
          status: result.status,
          error: result.error,
        });
      } catch {
        // usage logging must never break a call
      }
    };
    try {
      let result = await runAgy(args);
      log(args, result);
      if (result.status === "ERROR" && args.autoRecover !== false) {
        const fix = recoveryFor(result, args, await listModels().catch(() => []));
        if (fix) {
          const { reason, ...override } = fix;
          const retryArgs = { ...args, ...override };
          const retry = await runAgy(retryArgs);
          log(retryArgs, retry);
          result = { ...retry, recovered: { from: args.model ?? null, to: fix.model, reason, originalError: result.error } };
        }
      }
      if (result.status === "ERROR") result.hint = hintFor(String(result.error || ""));
      return text(result);
    } catch (err) {
      return fail(err);
    }
  }
);

server.registerTool(
  "agy_list_models",
  { description: "Live model catalog from `agy models` (never hardcoded).", inputSchema: {} },
  async () => {
    try {
      return text(await listModels());
    } catch (err) {
      return fail(err);
    }
  }
);

server.registerTool(
  "agy_recommend_model",
  {
    description:
      "Picks the best current model slug for a task category by parsing the live catalog, so it tracks new Google releases automatically.",
    inputSchema: {
      taskType: z
        .enum(["bulk-cheap", "balanced", "hard-reasoning", "multimodal", "third-party"])
        .describe("Kind of task to pick a model for."),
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
  "agy_list_agents",
  { description: "Live list of the user's configured custom agy agents.", inputSchema: {} },
  async () => {
    try {
      return text(await listAgents());
    } catch (err) {
      return fail(err);
    }
  }
);

server.registerTool(
  "agy_check_quota",
  {
    description:
      "Real, live plan/quota data (plan tier, credits, per-model remaining % and reset time) via agy's local RPC companion. Zero LLM token cost. Needs an agy process to be currently running.",
    inputSchema: {},
  },
  async () => {
    try {
      return text(await checkLiveQuota());
    } catch (err) {
      return fail(err);
    }
  }
);

server.registerTool(
  "agy_usage_report",
  {
    description: "Local fallback: cumulative token usage tallied from calls made through this MCP only.",
    inputSchema: {},
  },
  async () => {
    try {
      return text(usageReport());
    } catch (err) {
      return fail(err);
    }
  }
);

server.registerTool(
  "agy_capabilities",
  {
    description:
      "Knowledge brief on the Antigravity CLI (quota mechanics, effort levels, skills/subagents/plugins, headless permissions, model trade-offs, prompting tips) plus a live model catalog fetched fresh on every call. Read before the first agy_run in a session.",
    inputSchema: {},
  },
  async () => {
    try {
      const brief = readFileSync(join(__dirname, "lib", "capabilities.md"), "utf8");
      let catalog;
      try {
        const models = await listModels();
        catalog = models.map((m) => `- ${m.slug}${m.label && m.label !== m.slug ? ` — ${m.label}` : ""}`).join("\n");
      } catch (err) {
        catalog = `(could not fetch live catalog: ${err.message})`;
      }
      // The brief records which CLI version it was checked against; anything the
      // CLI changed since then is pulled from its own changelog, so the brief
      // never silently goes stale.
      let drift = "";
      try {
        const verified = brief.match(/Antigravity CLI v(\d+\.\d+\.\d+)/)?.[1];
        const installed = await getVersion();
        if (verified && installed !== verified) {
          // ponytail: keyword filter on changelog bullets; summarise with a model if it misses things.
          const relevant = (await getChangelogSince(verified, installed)).filter((l) =>
            /^\d+\.\d+\.\d+:|--print|-p\b|headless|--model|--effort|json|quota|--agent|flag|skill|plugin|error/i.test(l)
          );
          const joined = relevant.join("\n");
          const capped = joined.length > 6000 ? `${joined.slice(0, 6000)}\n… (truncated; run \`agy changelog\` for the rest)` : joined;
          drift = `\n\n## CHANGES SINCE THIS BRIEF (verified v${verified}, installed v${installed})\n\nThe live CLI changelog below overrides anything above that it conflicts with.\n\n${capped}\n`;
        }
      } catch (err) {
        drift = `\n\n(could not check CLI version drift: ${err.message})\n`;
      }
      return text(`${brief}\n\n## LIVE MODEL CATALOG (fetched now)\n\n${catalog}\n${drift}`);
    } catch (err) {
      return fail(err);
    }
  }
);

await server.connect(new StdioServerTransport());
