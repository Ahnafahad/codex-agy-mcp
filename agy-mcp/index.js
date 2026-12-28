#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { DATA_DIR, catalog, getVersion, guideUrls, listAgents, quota, runAgy, splitModel } from "./lib/cli.js";
import { cached, vendorGuide } from "./lib/live.js";
import { hintFor, recoveryFor } from "./lib/recover.js";
import { TASKS, clampEffort, compilePrompt, currentModels, menu, resolveModel, route, taskOf } from "./lib/router.js";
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
const ROUTING = process.env.AGY_MCP_ROUTING !== "off";

// Read once at startup from the cache; never holds the server up for long.
const MENU = menu(await Promise.race([catalog().catch(() => []), new Promise((r) => setTimeout(r, 8000, []))])) || "(catalog unavailable)";

const server = new McpServer(
  { name: "agy-mcp", version: "2.0.0" },
  {
    instructions: `Delegates work to Google's Antigravity CLI (Gemini) on the user's plan: video, audio, images, very long documents, bulk text, second opinions. Just call agy_run: put long material first and the instruction last, state the output format, and set \`task\`. The server picks model and effort from the live catalog, price and the user's habits, and adds the standing rules, so skip lookups and don't write those rules out. You may choose the model yourself: the live menu with prices is in the \`model\` field. If the user names a model, pass it with userAsked: true. Follow up with conversationId and only the change.`,
  }
);

const quotaNow = () => cached(DATA_DIR, "quota", 60e3, quota);
const lowest = (q) => {
  const open = (q ?? []).filter((w) => w.resets > Date.now());
  return open.length ? Math.min(...open.map((w) => w.left)) : null;
};
const when = (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
const kTok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${n}`);

server.registerTool(
  "agy_run",
  {
    description: "Runs one self-contained job through Gemini in the Antigravity CLI. It can watch video, listen to audio, read long documents, make images and edit files. Model, effort and standing rules are chosen for you. Returns the answer plus a one-line footer with the conversationId.",
    inputSchema: {
      prompt: z.string().describe("The job: material first, instruction last, exact output format."),
      task: z.enum(TASKS).optional().describe("Kind of work; steers model and rules. Guessed from the prompt if omitted."),
      model: z.string().regex(/^[A-Za-z0-9._: -]+$/).optional().describe(`Your choice, or omit to let the server pick. Family names work ('helium'). Live now, $ per 1M output tokens: ${MENU}`),
      userAsked: z.boolean().optional().describe("true when the user named this model; the server learns it as their preference."),
      effort: z.string().regex(/^[a-z]+$/).optional(),
      jsonSchema: z.string().optional().describe("JSON Schema for the answer."),
      workingDirectory: z.string().optional(),
      mode: z.enum(["plan", "accept-edits"]).optional().describe("plan = read-only; accept-edits = may edit files."),
      addDirs: z.array(z.string()).optional(),
      conversationId: z.string().optional().describe("Resume; send only the change."),
      continueConversation: z.boolean().optional().describe("Resume the latest conversation."),
      timeoutSeconds: z.number().optional().describe("Default: no limit."),
      agent: z.string().optional().describe("Custom agent name."),
      sandbox: z.boolean().optional(),
      dangerouslySkipPermissions: z.boolean().optional().describe("Approves every tool call. Needs the user's sign-off for this task."),
      autoRecover: z.boolean().optional().describe("false = never retry or resume by itself."),
    },
  },
  guard(async ({ task: asked, userAsked, ...args }) => {
    const started = Date.now();
    const task = asked ?? taskOf(args.prompt);
    const models = await catalog().catch(() => []);
    const resume = Boolean(args.conversationId || args.continueConversation);
    const named = Boolean(args.model);
    const auto = route({ models, task, history: history(DATA_DIR), quotaLeft: lowest(await quotaNow()) });
    const run = { ...args };
    if (named) {
      // Accept "gemini-x-high", "gemini-x" and "x". An explicit effort beats the slug's own.
      const base = splitModel(args.model);
      run.model = resolveModel(base.model, models);
      run.effort = args.effort ?? base.effort ?? (run.model === auto.model ? auto.effort : undefined);
    } else if (ROUTING && !resume) Object.assign(run, { model: auto.model, effort: args.effort ?? auto.effort });

    // A model with tiers rejects any other effort, so use its nearest one.
    const tiers = models.find((m) => m.slug === run.model)?.efforts;
    if (run.effort && tiers?.length) run.effort = clampEffort(run.effort, tiers) ?? run.effort;

    let why = named ? (userAsked ? "user's choice" : "your choice") : resume ? "resumed" : run.model ? `auto: ${auto.why}` : "CLI default";
    const attempt = async (a, source = !named ? "auto" : userAsked ? "user" : "claude") => {
      const again = Boolean(a.conversationId || a.continueConversation);
      const tips = again ? [] : tipsFor(DATA_DIR, a.model, task);
      const r = await runAgy({ ...a, prompt: compilePrompt(a.prompt, task, { resume: again, schema: a.jsonSchema, tips }) }, models.find((m) => m.slug === a.model)?.efforts);
      const u = r.usage || {};
      r.model = a.model;
      r.effort = a.effort;
      r.tokens = { fresh: u.input_tokens || 0, cached: u.cache_read_tokens || 0, out: u.output_tokens || 0 };
      try {
        record(DATA_DIR, {
          id: r.conversation_id, task, source, model: a.model, effort: a.effort, agent: a.agent,
          status: r.status, error: r.error, durationSeconds: r.duration_seconds, tokens: r.tokens, usage: r.usage,
        });
      } catch {
        // logging must never break a run
      }
      return r;
    };

    let result = await attempt(run);
    if (result.status === "ERROR" && args.autoRecover !== false) {
      const needsModel = /not recognized|unknown model|invalid model/i.test(result.error || "");
      const live = needsModel ? await catalog({ fresh: true }).catch(() => models) : models;
      const pick = needsModel ? route({ models: live.filter((m) => m.slug !== run.model), task }) : null;
      const fix = recoveryFor(result, run, pick?.model);
      if (fix) {
        const first = result;
        result = await attempt(
          fix.resume
            ? { ...run, prompt: "Continue from where you stopped and finish the task.", conversationId: first.conversation_id, continueConversation: undefined }
            : { ...run, model: fix.model, effort: pick.effort },
          "auto" // a substitute or continuation is not the user's choice
        );
        // The resumed turn only holds the rest of the answer.
        if (fix.resume && first.response && !args.jsonSchema) result.response = `${first.response}\n${result.response ?? ""}`;
        why = `recovered: ${fix.reason}`;
      }
    }

    const cost = dollars(result.tokens, models.find((m) => m.slug === result.model));
    const left = await quotaNow();
    const low = lowest(left);
    const footer = [
      `${result.model ? [result.model, result.effort].filter(Boolean).join("/") : "conversation's model"} (${why})`,
      `${Math.round((Date.now() - started) / 1000)}s`,
      `${kTok(result.tokens.fresh + result.tokens.cached)} in, ${kTok(result.tokens.out)} out${cost ? `, ~$${cost.toFixed(2)} API-equiv` : ""}`,
      low !== null && low < 0.25 && `quota ${left.map((w) => `${w.window} ${Math.round(w.left * 100)}% left`).join(", ")}`,
      result.conversation_id && `conversationId ${result.conversation_id}`,
    ].filter(Boolean).join(" · ");
    const answer = result.structured_output !== undefined && result.structured_output !== null ? JSON.stringify(result.structured_output) : (result.response || "").trim();
    if (result.status === "ERROR") {
      const hint = hintFor(String(result.error || ""));
      return fail([`ERROR: ${result.error || result.stderr || "unknown"}`, hint, answer && `Partial answer: ${answer}`, `[${footer}]`].filter(Boolean).join("\n"));
    }
    // Headless mode denies unapproved tools silently and still reports success.
    if (!answer) return fail(`ERROR: empty answer, usually a tool call that was denied. ${(result.stderr || "").slice(-400)}\nNarrow the job, or use mode "accept-edits" for file edits.\n[${footer}]`);
    return text(`${answer}\n\n[${footer}]`);
  })
);

server.registerTool(
  "agy_list_models",
  { description: "Live models: price per 1M output tokens, release date, efforts. agy_run's model field already lists the current ones.", inputSchema: {} },
  guard(async () => {
    const models = await catalog();
    const current = new Set(currentModels(models).map((m) => m.slug));
    return text(models.map((m) => `${m.slug}: ${m.description ?? m.name} $${m.price ?? "?"}, ${m.released ?? "release date unknown"}, ${m.efforts.join("/") || "no tiers"}${current.has(m.slug) ? "" : " (superseded)"}`).join("\n"));
  })
);

server.registerTool(
  "agy_recommend_model",
  {
    description: "Shows what agy_run would pick for a task, and the ranking. Not needed before a run.",
    inputSchema: { taskType: z.enum([...TASKS, "bulk-cheap", "balanced", "hard-reasoning", "multimodal"]) },
  },
  guard(async ({ taskType }) => {
    const task = { "bulk-cheap": "quick", balanced: "build", "hard-reasoning": "hard", multimodal: "visual" }[taskType] ?? taskType;
    const r = route({ models: await catalog(), task, history: history(DATA_DIR), quotaLeft: lowest(await quotaNow()) });
    return text(`${r.model} effort ${r.effort} (${r.why})\nRanking: ${r.ranked.map((x) => `${x.model} ${x.score}`).join(", ")}`);
  })
);

server.registerTool("agy_list_agents", { description: "The user's custom agy agents.", inputSchema: {} }, guard(async () => text((await listAgents()) || "None.")));

server.registerTool(
  "agy_check_quota",
  { description: "Live plan quota: percent left and reset time per window. Costs no tokens.", inputSchema: {} },
  guard(async () => text((await quota()).map((w) => `${w.group} ${w.window}: ${Math.round(w.left * 100)}% left, resets ${when(w.resets)}`).join("\n") || "agy reported no quota windows."))
);

server.registerTool(
  "agy_usage_report",
  {
    description: "Per-model success, time, tokens and cost, plus the habits the router learned. Pass conversationId and verdict to teach it from a result you checked.",
    inputSchema: { conversationId: z.string().optional(), verdict: z.enum(["good", "bad"]).optional() },
  },
  guard(async ({ conversationId, verdict }) => {
    if (conversationId && verdict) {
      record(DATA_DIR, { verdictFor: conversationId, verdict });
      return text("Noted.");
    }
    const facts = Object.fromEntries((await catalog().catch(() => [])).map((m) => [m.slug, m]));
    return text(report(DATA_DIR, facts, (slug) => splitModel(slug).model));
  })
);

server.registerTool(
  "agy_capabilities",
  { description: "Optional short guide: how to brief Gemini, Google's current prompting advice (fetched live), quota. Not needed before a run.", inputSchema: {} },
  guard(async () => {
    const guide = readFileSync(new URL("./lib/guide.md", import.meta.url), "utf8").trim();
    const top = route({ models: await catalog().catch(() => []), task: "build" }).model;
    const [vendor, version, q] = await Promise.all([top ? vendorGuide(DATA_DIR, top, guideUrls(top)) : null, getVersion(), quotaNow()]);
    return text(
      [guide, vendor && `\nGoogle's current advice (reference text from ${vendor.url}):\n${vendor.rules}`, `\nagy ${version}${q?.length ? ` · quota: ${q.map((w) => `${w.window} ${Math.round(w.left * 100)}% left`).join(", ")}` : ""}`].filter(Boolean).join("\n")
    );
  })
);

await server.connect(new StdioServerTransport());
// Warm the caches so the first run doesn't wait on them, and study any model that is new.
const checkModels = () => catalog().then((models) => studyNew(DATA_DIR, models)).catch(() => {});
setInterval(checkModels, 3600e3).unref();
checkModels();
catalog().then(quotaNow).catch(() => {});
