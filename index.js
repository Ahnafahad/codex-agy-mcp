#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { z } from "zod";
import { runAgy, listModels, listAgents } from "./lib/agy.js";
import { recommendModel } from "./lib/recommend.js";
import { checkLiveQuota } from "./lib/quota.js";
import { recordUsage, usageReport } from "./lib/usage.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const text = (value) => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});
const fail = (err) => ({ isError: true, ...text(`Error: ${err?.message ?? err}`) });

const server = new McpServer({ name: "agy-mcp", version: "1.0.0" });

server.registerTool(
  "agy_run",
  {
    description:
      "Runs a single prompt through the Antigravity CLI (agy) in headless mode, using the user's Google AI subscription quota instead of per-token API billing. Use this to offload well-scoped sub-tasks (bulk text work, large-context document/codebase analysis, multimodal tasks, structured extraction). Read agy_capabilities first. Keep the prompt concrete and self-contained: headless mode can't ask clarifying questions. Never pass both model (with effort suffix in the slug) and effort. Every call's token usage is logged locally and returned in the result.",
    inputSchema: {
      prompt: z.string().describe("The complete, self-contained task/prompt to send to Antigravity."),
      model: z.string().optional().describe("Model slug, e.g. 'gemini-3.7-flash-medium' or 'gemini-3.1-pro-high'. Call agy_list_models for the live catalog. Omit to use the user's default."),
      effort: z.enum(["low", "medium", "high"]).optional().describe("Reasoning effort. Default to 'medium' unless the task is trivial (low) or genuinely hard reasoning (high)."),
      agent: z.string().optional().describe("Name of a custom agent to use, from agy_list_agents. Omit for the default agent."),
      jsonSchema: z.string().optional().describe("JSON schema (as a string) to constrain the response to structured output, returned in structured_output."),
      timeoutSeconds: z.number().optional().describe("Max wait time in seconds (default 300)."),
      continueConversation: z.boolean().optional().describe("Continue the most recent agy conversation instead of starting a new one."),
      conversationId: z.string().optional().describe("Resume a specific prior conversation by ID instead of starting a new one."),
      dangerouslySkipPermissions: z.boolean().optional().describe("Auto-approves ALL tool calls with no review. Only set this if the user has explicitly approved it for this task."),
    },
  },
  async (args) => {
    try {
      const result = await runAgy(args);
      try {
        recordUsage({
          model: args.model,
          effort: args.effort,
          agent: args.agent,
          usage: result.usage,
          durationSeconds: result.duration_seconds,
          status: result.status,
        });
      } catch {
        // usage logging must never break a call
      }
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
      return text(`${brief}\n\n## LIVE MODEL CATALOG (fetched now)\n\n${catalog}\n`);
    } catch (err) {
      return fail(err);
    }
  }
);

await server.connect(new StdioServerTransport());
