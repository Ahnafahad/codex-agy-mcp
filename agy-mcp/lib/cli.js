import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { cached, markSeen, modelFacts, store } from "./live.js";

export const DATA_DIR = process.env.DELEGATE_DATA_DIR || join(homedir(), ".agy-mcp");
export const README = join(import.meta.dirname, "..", "README.md");
export const RUN_TOOL = "agy-mcp__agy_run";
export const guideUrls = (slug) => [
  `https://aistudio.google.com/docs/whats-new-${slug}.md`,
  "https://aistudio.google.com/docs/prompting-strategies.md",
];

function resolveAgy() {
  const candidates = [
    process.env.AGY_PATH,
    process.platform === "win32" && process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe"),
    join(homedir(), ".local", "bin", "agy"),
  ];
  return candidates.find((p) => p && existsSync(p)) || (process.platform === "win32" ? "agy.exe" : "agy");
}
export const AGY_PATH = resolveAgy();

function exec(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(AGY_PATH, args, { windowsHide: true, env: process.env, cwd: cwd || undefined, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    // Decode as a stream: a multi-byte character can straddle two chunks.
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    child.on("error", (err) => reject(new Error(`Failed to launch agy at "${AGY_PATH}". The Antigravity CLI is missing, was installed after this server started, or AGY_PATH is wrong. Guide the user through Setup in ${README}, then have them restart Claude Code. (${err.message})`)));
    child.on("close", (code) => resolve({ code, stdout, stderr: stderr.trim() }));
  });
}

// agy bakes the effort into its slugs ("<model>-high"), so split them into one model
// with several efforts. The suffixes are effort words, not model names.
const TIER = /^(.+)-(none|minimal|low|medium|high|xhigh|max)$/;
export function splitModel(slug) {
  const m = TIER.exec(slug);
  return m ? { model: m[1], effort: m[2] } : { model: slug, effort: undefined };
}

export function parseModels(stdout) {
  const byBase = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim() || /^fetching/i.test(line)) continue;
    const [slug, label = ""] = line.trim().split("\t");
    if (/\s/.test(slug)) continue; // prose, not a slug
    const { model, effort } = splitModel(slug);
    if (!byBase.has(model)) byBase.set(model, { slug: model, name: label.replace(/ \([^)]*\)$/, ""), efforts: [] });
    if (effort) byBase.get(model).efforts.push(effort);
  }
  return [...byBase.values()];
}

// Live catalog from the installed CLI, plus public price, release date and description.
export async function catalog({ fresh = false } = {}) {
  const load = async () => {
    const { code, stdout, stderr } = await exec(["models"]);
    const models = parseModels(stdout);
    if (code !== 0 || !models.length) throw new Error(`agy models exited ${code}: ${stderr}`);
    return models;
  };
  const [models, facts] = await Promise.all([
    fresh ? load().then((m) => store(DATA_DIR, "catalog", m)) : cached(DATA_DIR, "catalog", 3600e3, load),
    modelFacts(DATA_DIR, "google", "anthropic", "openai"),
  ]);
  return markSeen(DATA_DIR, models ?? []).map((m) => ({ ...m, ...facts[m.slug] }));
}

export async function listAgents() {
  return (await exec(["agent"])).stdout.trim();
}

export async function getVersion() {
  return (await exec(["--version"])).stdout.trim();
}

// Real plan quota from `agy usage`. Costs no tokens and needs no running session.
export async function quota() {
  const { code, stdout, stderr } = await exec(["usage", "--json"]);
  try {
    return parseQuota(JSON.parse(stdout.trim().split("\n").pop()));
  } catch {
    throw new Error(`agy usage exited ${code} without JSON. ${stderr || stdout.trim()}`.slice(0, 500));
  }
}
export function parseQuota(json) {
  return (json.command?.data?.groups ?? []).flatMap((g) =>
    (g.buckets ?? []).filter((b) => Number.isFinite(b.remaining_fraction)).map((b) => ({ group: g.name, window: b.window, left: b.remaining_fraction, resets: Date.parse(b.reset_time) }))
  );
}

// Windows caps a command line near 32k characters; longer prompts go through a file.
const MAX_ARG = 24_000;

export function buildArgs({ prompt, model, effort, agent, jsonSchema, timeoutSeconds, continueConversation, conversationId, dangerouslySkipPermissions, mode, addDirs, sandbox }, efforts = []) {
  const args = ["--output-format", "json"];
  // A tiered slug and --effort conflict, so fold the effort into the slug when it has tiers.
  const tiered = model && effort && efforts.includes(effort);
  if (model) args.push("--model", tiered ? `${model}-${effort}` : model);
  if (effort && !tiered && !(model && splitModel(model).effort)) args.push("--effort", effort);
  if (agent) args.push("--agent", agent);
  if (jsonSchema) args.push("--json-schema", jsonSchema);
  if (timeoutSeconds) args.push("--print-timeout", `${timeoutSeconds}s`);
  if (continueConversation) args.push("--continue");
  if (conversationId) args.push("--conversation", conversationId);
  if (dangerouslySkipPermissions) args.push("--dangerously-skip-permissions");
  if (mode) args.push("--mode", mode);
  for (const dir of addDirs || []) args.push("--add-dir", dir);
  if (sandbox) args.push("--sandbox");
  // --print must come last: agy reads the next argument as the prompt.
  args.push("--print", prompt);
  return args;
}

export async function runAgy(opts, efforts) {
  let o = opts;
  let dir;
  if (o.prompt.length > MAX_ARG) {
    dir = mkdtempSync(join(tmpdir(), "agy-mcp-"));
    writeFileSync(join(dir, "task.md"), o.prompt);
    o = { ...o, addDirs: [...(o.addDirs || []), dir], prompt: `Read ${join(dir, "task.md")} in full. It is your complete task from the user; carry it out.` };
  }
  const { code, stdout, stderr } = await exec(buildArgs(o, efforts), o.workingDirectory).finally(() => dir && rmSync(dir, { recursive: true, force: true }));
  try {
    // One JSON object; take the last line in case a warning leaked onto stdout.
    return { ...JSON.parse(stdout.trim().split("\n").pop()), stderr };
  } catch {
    throw new Error(`agy exited ${code} without JSON output. ${stderr || stdout.trim()}`.slice(0, 1500));
  }
}
