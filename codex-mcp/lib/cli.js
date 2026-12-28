import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { cached, markSeen, modelFacts, store } from "./live.js";

export const DATA_DIR = process.env.DELEGATE_DATA_DIR || join(homedir(), ".codex-mcp");
export const README = join(import.meta.dirname, "..", "README.md");
export const RUN_TOOL = "codex-mcp__codex_run";
export const splitModel = (slug) => ({ model: slug, effort: undefined });
export const guideUrls = (slug) => [`https://developers.openai.com/api/docs/guides/latest-model/${slug}.md`, "https://developers.openai.com/api/docs/guides/latest-model.md"];

// On Windows, npm installs codex as a .cmd shim, which spawn can only start
// through a shell, and a shell would re-parse caller-supplied arguments. So run
// the shim's JS entry point with node directly instead. Never use shell: true here.
function resolveCodex() {
  if (process.env.CODEX_PATH) return [process.env.CODEX_PATH, []];
  if (process.platform === "win32") {
    for (const dir of (process.env.PATH || "").split(delimiter)) {
      const js = join(dir, "node_modules", "@openai", "codex", "bin", "codex.js");
      if (existsSync(js)) return [process.execPath, [js]];
    }
    return ["codex.exe", []];
  }
  return ["codex", []];
}
const [CODEX_BIN, CODEX_PRE] = resolveCodex();
export const CODEX_PATH = [CODEX_BIN, ...CODEX_PRE].join(" ");

// Runs codex with `input` on stdin (so prompts aren't bound by the Windows
// command-line length limit) and collects stdout/stderr.
function exec(args, { input, cwd, timeoutSeconds } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(CODEX_BIN, [...CODEX_PRE, ...args], {
      windowsHide: true,
      env: process.env,
      cwd: cwd || undefined,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = timeoutSeconds
      ? setTimeout(() => {
          timedOut = true;
          child.kill();
        }, timeoutSeconds * 1000)
      : null;
    // Decode as a stream: a multi-byte character can straddle two chunks.
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    child.on("error", (err) =>
      reject(new Error(`Failed to launch codex at "${CODEX_PATH}". The Codex CLI is missing, or was installed after this server started. Guide the user through Setup in ${README}, then have them restart Claude Code. (${err.message})`))
    );
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    // The CLI may exit before reading a long prompt. That EPIPE must not take the server
    // (and every parallel run) down; the close handler reports the real reason.
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

const STOPPED = "Codex stopped before finishing";

// Folds `codex exec --json` JSONL events into one result object.
export function parseEvents(stdout) {
  const result = { status: "SUCCESS", threadId: null, response: "", worked: false, warnings: [], error: null, usage: null };
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith("{")) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type === "thread.started") result.threadId = ev.thread_id;
    else if (ev.type === "turn.completed") result.usage = ev.usage;
    else if (ev.type === "turn.failed") {
      result.status = "ERROR";
      result.error = unwrapError(ev.error?.message);
    } else if (ev.type === "error") result.error ??= unwrapError(ev.message);
    else if (ev.type === "item.completed" && ev.item) {
      if (ev.item.type !== "error" && ev.item.type !== "reasoning") result.worked = true;
      if (ev.item.type === "agent_message") result.response = ev.item.text;
      else if (ev.item.type === "error") result.warnings.push(ev.item.message);
    }
  }
  if (result.error && result.status === "SUCCESS" && !result.response) result.status = "ERROR";
  // A killed or crashed run can leave a plausible last message. Only turn.completed means done.
  if (result.status === "SUCCESS" && !result.usage) {
    result.status = "ERROR";
    result.error ??= STOPPED;
  }
  return result;
}

// API errors arrive as JSON-in-a-string; surface just the human message.
function unwrapError(message) {
  try {
    return JSON.parse(message).error?.message ?? message;
  } catch {
    return message ?? null;
  }
}

// Headless runs layer $CODEX_HOME/<profile>.config.toml (default "lean": no UI plugins or
// startup-heavy MCP servers) when that file exists. CODEX_MCP_PROFILE=none turns it off.
const PROFILE = process.env.CODEX_MCP_PROFILE ?? "lean";
const CODEX_HOME = process.env.CODEX_HOME || join(homedir(), ".codex");
export const PROFILE_ARGS =
  PROFILE !== "none" && existsSync(join(CODEX_HOME, `${PROFILE}.config.toml`)) ? ["-p", PROFILE] : [];

// The lean profile turns features.image_generation off to save tokens, so a run that must
// create images opts back in per call (a later -c overrides the profile).
export function buildExecArgs({ model, effort, sandbox, threadId, images, imageGeneration, schemaFile }) {
  const args = ["exec", ...PROFILE_ARGS];
  if (threadId) args.push("resume", threadId);
  args.push("--json", "--skip-git-repo-check");
  if (model) args.push("-c", `model="${model}"`);
  if (effort) args.push("-c", `model_reasoning_effort="${effort}"`);
  if (sandbox) args.push("-c", `sandbox_mode="${sandbox}"`);
  if (imageGeneration) args.push("-c", "features.image_generation=true");
  for (const img of images || []) args.push("-i", img);
  if (schemaFile) args.push("--output-schema", schemaFile);
  args.push("-");
  return args;
}

export async function runCodex({ prompt, workingDirectory, outputSchema, timeoutSeconds, ...opts }) {
  let schemaFile;
  if (outputSchema) {
    schemaFile = join(mkdtempSync(join(tmpdir(), "codex-mcp-")), "schema.json");
    writeFileSync(schemaFile, outputSchema);
  }
  const args = buildExecArgs({ ...opts, schemaFile });
  const out = await exec(args, { input: prompt, cwd: workingDirectory, timeoutSeconds });
  const result = parseEvents(out.stdout);
  if (out.timedOut) {
    result.status = "ERROR";
    result.error = `timed out after ${timeoutSeconds}s`;
  } else if (!result.threadId && out.code !== 0) {
    result.status = "ERROR";
    const said = out.stderr.trim().split(/\r?\n/).slice(-5).join("\n");
    if (said && (!result.error || result.error === STOPPED)) result.error = said;
  }
  result.exitCode = out.code;
  return result;
}

// The CLI takes either a target flag or a prompt, never both. With focus areas, the target
// goes into the prompt instead.
export function buildReviewArgs({ instructions, uncommitted, base, commit, model }) {
  const args = ["review", ...(model ? ["-c", `model="${model}"`] : [])];
  const flag = commit ? ["--commit", commit] : base ? ["--base", base] : uncommitted || !instructions ? ["--uncommitted"] : [];
  if (!instructions) return { args: [...args, ...flag], input: "" };
  const target = commit ? `the changes in commit ${commit}` : base ? `the changes on this branch against ${base}` : "the staged, unstaged and untracked changes";
  return { args: [...args, "-"], input: `Review ${target}. Focus: ${instructions}` };
}

export async function runReview({ instructions, uncommitted, base, commit, workingDirectory, model, timeoutSeconds }) {
  const { args, input } = buildReviewArgs({ instructions, uncommitted, base, commit, model });
  const out = await exec(args, { input, cwd: workingDirectory, timeoutSeconds });
  const review = out.stdout.trim();
  if (out.code !== 0 || !review) throw new Error(out.timedOut ? `timed out after ${timeoutSeconds}s` : out.stderr.trim().split(/\r?\n/).slice(-5).join("\n") || `codex review exited ${out.code}`);
  return review;
}

// Live catalog straight from the installed CLI, plus public price and release date.
// Cached for an hour; `fresh` forces a re-read after a model is rejected.
export async function catalog({ fresh = false } = {}) {
  const [models, facts] = await Promise.all([
    fresh ? listModels().then((m) => store(DATA_DIR, "catalog", m)) : cached(DATA_DIR, "catalog", 3600e3, listModels),
    modelFacts(DATA_DIR, "openai"),
  ]);
  return markSeen(DATA_DIR, models ?? []).map((m) => ({ ...m, ...facts[m.slug], description: m.description }));
}

async function listModels({ includeHidden = false } = {}) {
  const out = await exec(["debug", "models"]);
  if (out.code !== 0) throw new Error(`codex debug models exited ${out.code}: ${out.stderr.trim().slice(-500)}`);
  return JSON.parse(out.stdout)
    .models.filter((m) => includeHidden || m.visibility === "list")
    .map((m) => ({
      slug: m.slug,
      name: m.display_name,
      description: m.description,
      priority: m.priority,
      defaultEffort: m.default_reasoning_level,
      efforts: (m.supported_reasoning_levels || []).map((e) => e.effort),
      contextWindow: m.context_window,
      inputModalities: m.input_modalities,
    }))
    .sort((a, b) => a.priority - b.priority);
}

// What a finished run really used (model, effort) and the plan's remaining quota. Codex
// writes both to its own session file, so reading them costs nothing.
export function sessionFacts(threadId, home = CODEX_HOME) {
  try {
    const root = join(home, "sessions");
    const days = readdirSync(root, { recursive: true }).filter((f) => f.endsWith(`${threadId}.jsonl`));
    const out = { model: null, effort: null, quota: [] };
    for (const line of readFileSync(join(root, days[0]), "utf8").split("\n")) {
      if (!/"turn_context"|"rate_limits"/.test(line)) continue;
      const { type, payload } = JSON.parse(line);
      if (type === "turn_context") Object.assign(out, { model: payload.model, effort: payload.effort ?? out.effort });
      const r = payload.rate_limits;
      if (r) {
        out.quota = [r.primary, r.secondary].filter(Boolean).map((w) => ({
          window: w.window_minutes >= 1440 ? `${Math.round(w.window_minutes / 1440)}d` : `${Math.round(w.window_minutes / 60)}h`,
          left: 1 - w.used_percent / 100,
          resets: w.resets_at * 1000,
        }));
      }
    }
    return out;
  } catch {
    return null;
  }
}

export async function getVersion() {
  return (await exec(["--version"])).stdout.trim().replace(/^codex-cli\s*/, "");
}
