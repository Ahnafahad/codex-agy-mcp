import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const CODEX_PATH = process.env.CODEX_PATH || "codex";

// Runs codex with `input` on stdin (so prompts aren't bound by the Windows
// command-line length limit) and collects stdout/stderr.
function exec(args, { input, cwd, timeoutSeconds } = {}) {
  return new Promise((resolve, reject) => {
    // shell: codex is an npm .cmd shim on Windows, which spawn can't start directly.
    const child = spawn(CODEX_PATH, args, {
      windowsHide: true,
      env: process.env,
      cwd: cwd || undefined,
      shell: process.platform === "win32",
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
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (err) =>
      reject(new Error(`Failed to launch codex at "${CODEX_PATH}". Is the Codex CLI installed and on PATH? (${err.message})`))
    );
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.stdin.end(input ?? "");
  });
}

// Folds `codex exec --json` JSONL events into one result object.
export function parseEvents(stdout) {
  const result = { status: "SUCCESS", threadId: null, response: "", messages: [], warnings: [], error: null, usage: null };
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
      if (ev.item.type === "agent_message") result.messages.push(ev.item.text);
      else if (ev.item.type === "error") result.warnings.push(ev.item.message);
    }
  }
  result.response = result.messages.at(-1) ?? "";
  if (result.error && result.status === "SUCCESS" && !result.response) result.status = "ERROR";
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

export async function runCodex({ prompt, model, effort, sandbox, workingDirectory, threadId, images, outputSchema, timeoutSeconds }) {
  const args = ["exec"];
  if (threadId) args.push("resume", threadId);
  args.push("--json", "--skip-git-repo-check");
  if (model) args.push("-c", `model="${model}"`);
  if (effort) args.push("-c", `model_reasoning_effort="${effort}"`);
  if (sandbox) args.push("-c", `sandbox_mode="${sandbox}"`);
  for (const img of images || []) args.push("-i", img);
  if (outputSchema) {
    const file = join(mkdtempSync(join(tmpdir(), "codex-mcp-")), "schema.json");
    writeFileSync(file, outputSchema);
    args.push("--output-schema", file);
  }
  args.push("-");
  const out = await exec(args, { input: prompt, cwd: workingDirectory, timeoutSeconds });
  const result = parseEvents(out.stdout);
  if (out.timedOut) {
    result.status = "ERROR";
    result.error = `timed out after ${timeoutSeconds}s`;
  } else if (!result.threadId && out.code !== 0) {
    result.status = "ERROR";
    result.error ??= out.stderr.trim().split(/\r?\n/).slice(-5).join("\n");
  }
  result.exitCode = out.code;
  return result;
}

export async function runReview({ instructions, uncommitted, base, commit, workingDirectory, model, timeoutSeconds }) {
  const args = ["review"];
  if (model) args.push("-c", `model="${model}"`);
  if (uncommitted) args.push("--uncommitted");
  if (base) args.push("--base", base);
  if (commit) args.push("--commit", commit);
  args.push("-");
  const out = await exec(args, { input: instructions || "", cwd: workingDirectory, timeoutSeconds });
  return { exitCode: out.code, review: out.stdout.trim(), stderrTail: out.stderr.trim().split(/\r?\n/).slice(-5).join("\n") || undefined };
}

// Live catalog straight from the installed CLI: slugs, descriptions, effort
// levels and OpenAI's own priority order. Nothing hardcoded.
export async function listModels({ includeHidden = false } = {}) {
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

export async function getVersion() {
  return (await exec(["--version"])).stdout.trim().replace(/^codex-cli\s*/, "");
}
