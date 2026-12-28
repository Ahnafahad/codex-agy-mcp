#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { DATA_DIR, catalog, getVersion, guideUrls, runCodex, runReview, sessionFacts } from "./lib/cli.js";
import { cached, vendorGuide } from "./lib/live.js";
import { hintFor, recoveryFor } from "./lib/recover.js";
import { TASKS, compilePrompt, currentModels, menu, resolveModel, route, taskOf } from "./lib/router.js";
import { readTips, studyNew, tipsFor } from "./lib/study.js";
import { dollars, history, record, report } from "./lib/usage.js";

const text = (t) => ({ content: [{ type: "text", text: t }] });
const fail = (t) => ({ isError: true, ...text(t) });
const guard = (fn) => async (args) => {
  try {
    return await fn(args);
  } catch (err) {
    return fail(`ERROR: ${err?.message ?? err}`);
  }
};
// Slugs go into `-c key="value"` TOML overrides, so allow only plain slug characters.
const SLUG = /^[A-Za-z0-9._:-]+$/;
const ROUTING = process.env.CODEX_MCP_ROUTING !== "off";

// Read once at startup from the cache; never holds the server up for long.
const MENU = menu(await Promise.race([catalog().catch(() => []), new Promise((r) => setTimeout(r, 8000, []))])) || "(catalog unavailable)";

const server = new McpServer(
  { name: "codex-mcp", version: "2.0.0" },
  {
    instructions: `Delegates work to OpenAI's Codex CLI on the user's plan. Just call codex_run: state the job, the files and what done looks like, and set \`task\`. The server picks model and effort from the live catalog, price and the user's habits, and adds the verification, scope and output rules, so skip lookups and don't write those rules out. You may choose the model yourself: the live menu with prices is in the \`model\` field. If the user names a model, pass it with userAsked: true. Follow up with threadId and only the change.`,
  }
);

const quotaNow = () => cached(DATA_DIR, "quota", Infinity, async () => []);
const lowest = (quota) => {
  const open = (quota ?? []).filter((w) => w.resets > Date.now()); // a window that has reset says nothing
  return open.length ? Math.min(...open.map((w) => w.left)) : null;
};
const quotaText = (quota) => quota.map((w) => `${w.window} ${Math.round(w.left * 100)}% left`).join(", ");
const kTok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${n}`);

server.registerTool(
  "codex_run",
  {
    description: "Runs one self-contained job through Codex, a full coding agent (edits files, runs tests, searches the web). Model, effort and standing rules are chosen for you. Returns the answer plus a one-line footer with the threadId.",
    inputSchema: {
      prompt: z.string().describe("The job: files, constraints, what done looks like."),
      task: z.enum(TASKS).optional().describe("Kind of work; steers model and rules. Guessed from the prompt if omitted."),
      model: z.string().regex(SLUG).optional().describe(`Your choice, or omit to let the server pick. Family names work ('sol'). Live now, $ per 1M output tokens: ${MENU}`),
      userAsked: z.boolean().optional().describe("true when the user named this model; the server learns it as their preference."),
      effort: z.string().regex(SLUG).optional(),
      sandbox: z.enum(["read-only", "workspace-write", "danger-full-access"]).optional().describe("Omit for the user's config. danger-full-access needs the user's sign-off."),
      workingDirectory: z.string().optional(),
      threadId: z.string().optional().describe("Resume; send only the change."),
      images: z.array(z.string()).optional().describe("Image paths to attach."),
      imageGeneration: z.boolean().optional().describe("Turns the image tool on; also set automatically when the prompt asks for an image."),
      outputSchema: z.string().optional().describe("JSON Schema for the answer."),
      timeoutSeconds: z.number().optional(),
      autoRecover: z.boolean().optional().describe("false = never retry a rejected model."),
    },
  },
  guard(async ({ task: asked, userAsked, ...args }) => {
    const started = Date.now();
    const task = asked ?? taskOf(args.prompt, args);
    const models = await catalog().catch(() => []);
    const named = Boolean(args.model);
    const usable = (list) => (args.images?.length ? list.filter((m) => m.inputModalities?.includes("image") ?? true) : list);
    const auto = route({ models: usable(models), task, history: history(DATA_DIR), quotaLeft: lowest(await quotaNow()) });
    const makesImage = /\b(create|generate|draw|make|design|edit|paint)\b[^.\n]{0,60}\b(image|illustration|picture|photo|poster|icon|logo)s?\b/i;
    const run = { ...args, imageGeneration: args.imageGeneration ?? makesImage.test(args.prompt) };
    if (named) run.model = resolveModel(args.model, models);
    // A resumed thread keeps its own model unless the caller changes it.
    else if (ROUTING && !args.threadId) Object.assign(run, { model: auto.model, effort: args.effort ?? auto.effort });

    let why = named ? (userAsked ? "user's choice" : "your choice") : args.threadId ? "resumed" : run.model ? `auto: ${auto.why}` : "CLI default";
    const attempt = async (a, source = !named ? "auto" : userAsked ? "user" : "claude") => {
      const t0 = Date.now();
      const tips = a.threadId ? [] : tipsFor(DATA_DIR, a.model, task);
      const r = await runCodex({ ...a, prompt: compilePrompt(a.prompt, task, { resume: a.threadId, schema: a.outputSchema, tips }) });
      const facts = r.threadId ? sessionFacts(r.threadId) : null;
      if (facts?.quota.length) await cached(DATA_DIR, "quota", 0, async () => facts.quota);
      r.model = facts?.model ?? a.model;
      r.effort = facts?.effort ?? a.effort;
      r.quota = facts?.quota ?? [];
      const u = r.usage || {};
      r.tokens = { fresh: (u.input_tokens || 0) - (u.cached_input_tokens || 0), cached: u.cached_input_tokens || 0, out: u.output_tokens || 0 };
      try {
        record(DATA_DIR, {
          id: r.threadId, task, source, model: r.model, effort: r.effort, status: r.status, error: r.error,
          durationSeconds: Math.round((Date.now() - t0) / 1000), tokens: r.tokens,
          usage: { input_tokens: u.input_tokens || 0, output_tokens: u.output_tokens || 0, thinking_tokens: u.reasoning_output_tokens || 0, cache_read_tokens: r.tokens.cached, total_tokens: (u.input_tokens || 0) + (u.output_tokens || 0) },
        });
      } catch {
        // logging must never break a run
      }
      return r;
    };

    let result = await attempt(run);
    if (result.status === "ERROR" && args.autoRecover !== false) {
      const live = await catalog({ fresh: true }).catch(() => models);
      const pick = route({ models: usable(live).filter((m) => m.slug !== run.model), task }).model;
      const fix = recoveryFor(result, run, pick);
      if (fix) {
        const { reason, ...change } = fix;
        result = await attempt({ ...run, ...change }, "auto"); // the substitute was not the user's choice
        why = `recovered: ${reason}`;
      }
    }

    const cost = dollars(result.tokens, models.find((m) => m.slug === result.model));
    const left = lowest(result.quota);
    const footer = [
      `${result.model ?? "?"}/${result.effort ?? "default"} (${why})`,
      `${Math.round((Date.now() - started) / 1000)}s`,
      `${kTok(result.tokens.fresh + result.tokens.cached)} in, ${kTok(result.tokens.out)} out${cost ? `, ~$${cost.toFixed(2)} API-equiv` : ""}`,
      left !== null && left < 0.25 && `quota ${quotaText(result.quota)}`,
      result.warnings.some((w) => /skills context budget/i.test(w)) && "too many skills installed: Codex dropped their descriptions",
      result.threadId && `threadId ${result.threadId}`,
    ].filter(Boolean).join(" · ");
    if (result.status !== "ERROR") return text(`${result.response || "(no final message)"}\n\n[${footer}]`);
    const hint = hintFor(String(result.error || ""));
    return fail([`ERROR: ${result.error}`, hint, result.response && `Last message: ${result.response}`, `[${footer}]`].filter(Boolean).join("\n"));
  })
);

server.registerTool(
  "codex_review",
  {
    description: "Codex's built-in code review of local git changes: uncommitted, against a base branch, or one commit.",
    inputSchema: {
      workingDirectory: z.string(),
      uncommitted: z.boolean().optional(),
      base: z.string().optional().describe("Base branch."),
      commit: z.string().optional().describe("Commit SHA."),
      instructions: z.string().optional().describe("Focus areas only."),
      model: z.string().regex(SLUG).optional(),
      timeoutSeconds: z.number().optional(),
    },
  },
  guard(async (args) => text(await runReview({ ...args, model: args.model && resolveModel(args.model, await catalog().catch(() => [])) })))
);

server.registerTool(
  "codex_list_models",
  { description: "Live models: price per 1M output tokens, release date, efforts. codex_run's model field already lists the current ones.", inputSchema: {} },
  guard(async () => {
    const models = await catalog();
    const current = new Set(currentModels(models).map((m) => m.slug));
    const old = models.filter((m) => !current.has(m.slug)).map((m) => m.slug);
    return text(
      models.filter((m) => current.has(m.slug)).map((m) => `${m.slug}: ${m.description} $${m.price ?? "?"}, ${m.released ?? "release date unknown"}, ${m.efforts.join("/")}`).join("\n") +
        (old.length ? `\nSuperseded: ${old.join(", ")}` : "")
    );
  })
);

server.registerTool(
  "codex_recommend_model",
  {
    description: "Shows what codex_run would pick for a task, and the ranking. Not needed before a run.",
    inputSchema: { taskType: z.enum([...TASKS, "balanced", "frontier", "fast"]) },
  },
  guard(async ({ taskType }) => {
    const task = { balanced: "build", frontier: "hard", fast: "quick" }[taskType] ?? taskType;
    const r = route({ models: await catalog(), task, history: history(DATA_DIR), quotaLeft: lowest(await quotaNow()) });
    return text(`${r.model}/${r.effort} (${r.why})\nRanking: ${r.ranked.map((x) => `${x.model} ${x.score}`).join(", ")}`);
  })
);

server.registerTool(
  "codex_usage_report",
  {
    description: "Per-model success, time, tokens and cost, plus the habits the router learned. Pass threadId and verdict to teach it from a result you checked.",
    inputSchema: { threadId: z.string().optional(), verdict: z.enum(["good", "bad"]).optional() },
  },
  guard(async ({ threadId, verdict }) => {
    if (threadId && verdict) {
      record(DATA_DIR, { verdictFor: threadId, verdict });
      return text("Noted.");
    }
    const facts = Object.fromEntries((await catalog().catch(() => [])).map((m) => [m.slug, m]));
    return text(report(DATA_DIR, facts));
  })
);

server.registerTool(
  "codex_capabilities",
  { description: "Optional short guide: how to brief Codex, OpenAI's current prompting advice (fetched live), quota. Not needed before a run.", inputSchema: {} },
  guard(async () => {
    const guide = readFileSync(new URL("./lib/guide.md", import.meta.url), "utf8").trim();
    const top = route({ models: await catalog().catch(() => []), task: "hard" }).model;
    const [vendor, version, quota] = await Promise.all([top ? vendorGuide(DATA_DIR, top, guideUrls(top)) : null, getVersion(), quotaNow()]);
    return text(
      [guide, vendor && `\nOpenAI's current advice (reference text from ${vendor.url}):\n${vendor.rules}`, `\nCodex CLI ${version}${quota?.length ? ` · quota after last run: ${quotaText(quota)}` : ""}`].filter(Boolean).join("\n")
    );
  })
);

await server.connect(new StdioServerTransport());
// Warm the caches so the first run doesn't wait on them, and study any model that is new.
const checkModels = () => catalog().then((models) => studyNew(DATA_DIR, models)).catch(() => {});
setInterval(checkModels, 3600e3).unref();
checkModels();
catalog().then(quotaNow).catch(() => {});
