import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function resolveAgyPath() {
  if (process.env.AGY_PATH && existsSync(process.env.AGY_PATH)) {
    return process.env.AGY_PATH;
  }
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    const candidate = join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe");
    if (existsSync(candidate)) return candidate;
  }
  const candidate = join(homedir(), ".local", "bin", "agy");
  if (existsSync(candidate)) return candidate;
  // Fall back to relying on PATH resolution by the OS.
  return process.platform === "win32" ? "agy.exe" : "agy";
}

export const AGY_PATH = resolveAgyPath();

/**
 * Runs the agy CLI in headless (print) mode and returns its parsed JSON result.
 * `--print`/`-p` must be the last flag, immediately followed by the prompt text,
 * otherwise agy's parser can swallow the next flag as the prompt (documented quirk).
 */
export function runAgy({
  prompt,
  model,
  effort,
  agent,
  jsonSchema,
  timeoutSeconds,
  continueConversation,
  conversationId,
  dangerouslySkipPermissions,
} = {}) {
  const args = ["--output-format", "json"];
  if (model) args.push("--model", model);
  if (effort) args.push("--effort", effort);
  if (agent) args.push("--agent", agent);
  if (jsonSchema) args.push("--json-schema", jsonSchema);
  if (timeoutSeconds) args.push("--print-timeout", `${timeoutSeconds}s`);
  if (continueConversation) args.push("--continue");
  if (conversationId) args.push("--conversation", conversationId);
  if (dangerouslySkipPermissions) args.push("--dangerously-skip-permissions");
  args.push("--print", prompt);

  return new Promise((resolve, reject) => {
    const child = spawn(AGY_PATH, args, {
      windowsHide: true,
      env: process.env,
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));

    child.on("error", (err) => {
      reject(
        new Error(
          `Failed to launch agy at "${AGY_PATH}". Is Antigravity CLI installed and is AGY_PATH correct? (${err.message})`
        )
      );
    });

    child.on("close", (code) => {
      const trimmed = stdout.trim();
      let parsed = null;
      // Output should be exactly one JSON object; take the last line in case
      // any warnings leaked onto stdout.
      const lastLine = trimmed.split("\n").filter(Boolean).pop();
      if (lastLine) {
        try {
          parsed = JSON.parse(lastLine);
        } catch {
          // fall through, parsed stays null
        }
      }
      if (!parsed) {
        reject(
          new Error(
            `agy exited ${code} without parseable JSON output.\nstdout: ${trimmed}\nstderr: ${stderr.trim()}`
          )
        );
        return;
      }
      resolve({ ...parsed, exitCode: code, stderr: stderr.trim() || undefined });
    });
  });
}

export function listModels() {
  return new Promise((resolve, reject) => {
    const child = spawn(AGY_PATH, ["models"], { windowsHide: true, env: process.env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`agy models exited ${code}: ${stderr.trim()}`));
        return;
      }
      const models = stdout
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.toLowerCase().startsWith("fetching"))
        .map((line) => {
          const [slug, ...rest] = line.split("\t");
          return { slug: slug.trim(), label: rest.join("\t").trim() || slug.trim() };
        });
      resolve(models);
    });
  });
}

export function listAgents() {
  return new Promise((resolve, reject) => {
    const child = spawn(AGY_PATH, ["agent"], { windowsHide: true, env: process.env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`agy agent exited ${code}: ${stderr.trim()}`));
        return;
      }
      const lines = stdout
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      resolve(lines);
    });
  });
}
