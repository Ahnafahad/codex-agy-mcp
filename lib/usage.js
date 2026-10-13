import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DATA_DIR = join(homedir(), ".codex-mcp");
const LOG_PATH = join(DATA_DIR, "usage-log.jsonl");

function ensureDataDir() {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
}

export function recordUsage({ model, effort, agent, usage, durationSeconds, status, error }) {
  ensureDataDir();
  const record = {
    timestamp: new Date().toISOString(),
    model: model || null,
    effort: effort || null,
    agent: agent || null,
    status: status || null,
    durationSeconds: durationSeconds ?? null,
    usage: usage || null,
    error: error ? String(error).slice(0, 300) : undefined,
  };
  appendFileSync(LOG_PATH, JSON.stringify(record) + "\n", "utf8");
}

function readLog() {
  if (!existsSync(LOG_PATH)) return [];
  return readFileSync(LOG_PATH, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

export function usageReport() {
  const records = readLog();
  const totals = { calls: 0, input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 };
  const byModel = {};
  const todayKey = new Date().toISOString().slice(0, 10);
  const today = { calls: 0, total_tokens: 0 };

  for (const r of records) {
    totals.calls += 1;
    const u = r.usage || {};
    for (const key of ["input_tokens", "output_tokens", "thinking_tokens", "cache_read_tokens", "total_tokens"]) {
      totals[key] += u[key] || 0;
    }
    const modelKey = r.model || "unspecified";
    if (!byModel[modelKey]) {
      byModel[modelKey] = { calls: 0, errors: 0, total_tokens: 0, totalSeconds: 0, recentErrors: [] };
    }
    const b = byModel[modelKey];
    b.calls += 1;
    b.total_tokens += u.total_tokens || 0;
    b.totalSeconds += r.durationSeconds || 0;
    if (r.status && r.status !== "SUCCESS") {
      b.errors += 1;
      if (r.error) b.recentErrors = [...b.recentErrors, r.error].slice(-3);
    }

    if (r.timestamp && r.timestamp.slice(0, 10) === todayKey) {
      today.calls += 1;
      today.total_tokens += u.total_tokens || 0;
    }
  }

  for (const b of Object.values(byModel)) {
    b.successRate = Math.round(((b.calls - b.errors) / b.calls) * 100) + "%";
    b.avgSeconds = Math.round(b.totalSeconds / b.calls);
    b.avgTokensPerCall = Math.round(b.total_tokens / b.calls);
    delete b.totalSeconds;
  }

  return {
    note:
      "These are token counts locally tracked from calls made through codex-mcp only, and " +
      "won't reflect usage from other codex sessions. For the real remaining-quota percentage " +
      "and reset time, use the `codex` interactive /status command instead.",
    logPath: LOG_PATH,
    allTime: totals,
    today,
    byModel,
  };
}
