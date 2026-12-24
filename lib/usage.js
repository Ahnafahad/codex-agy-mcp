// Append-only local log. Holds no prompt or response text.
// This file is identical in codex-mcp and agy-mcp.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { familyOf } from "./router.js";

const read = (path) =>
  !existsSync(path) ? [] : readFileSync(path, "utf8").split("\n").flatMap((l) => {
    try {
      return l ? [JSON.parse(l)] : [];
    } catch {
      return [];
    }
  });

export function record(dir, entry) {
  mkdirSync(dir, { recursive: true });
  const row = { timestamp: new Date().toISOString(), ...entry, error: entry.error ? String(entry.error).slice(0, 300) : undefined };
  appendFileSync(join(dir, "usage-log.jsonl"), JSON.stringify(row) + "\n");
}

// Rows the router can learn from: runs with a known task, plus what `npm run learn` imported.
export function history(dir) {
  const log = read(join(dir, "usage-log.jsonl"));
  // A verdict is about the reply just read: the thread's latest run, not every turn in it.
  const last = new Map();
  for (const r of log) {
    if (r.verdictFor) Object.assign(last.get(r.verdictFor) ?? {}, { verdict: r.verdict });
    else if (r.id) last.set(r.id, r);
  }
  return [...read(join(dir, "learned.jsonl")), ...log.filter((r) => r.task)]
    .filter((r) => r.timestamp) // some old transcript lines carry no time
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

// API-equivalent dollars. A proxy: plan quota isn't billed per token.
export function dollars(usage, fact) {
  if (!usage || !Number.isFinite(fact?.price) || !Number.isFinite(fact.inPrice)) return null;
  const { fresh = 0, cached = 0, out = 0 } = usage;
  return (fresh * fact.inPrice + cached * (fact.cachePrice ?? fact.inPrice) + out * fact.price) / 1e6;
}

export function report(dir, facts, baseOf = (s) => s) {
  const rows = read(join(dir, "usage-log.jsonl")).filter((r) => !r.verdictFor);
  const by = Object.create(null); // model names come from callers
  for (const r of rows) {
    const model = r.model ? baseOf(r.model) : "(CLI default)";
    const b = (by[model] ??= { runs: 0, failed: 0, secs: 0, timed: 0, tok: 0, usd: 0, tasks: Object.create(null) });
    const u = r.usage || {};
    b.runs++;
    if (r.status !== "SUCCESS") b.failed++;
    if (r.durationSeconds) b.timed++, (b.secs += r.durationSeconds);
    b.tok += u.total_tokens || 0;
    b.usd += dollars(r.tokens, facts[model]) ?? 0;
    if (r.task) b.tasks[r.task] = (b.tasks[r.task] || 0) + 1;
  }
  const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}k`);
  const lines = Object.entries(by).sort((a, b) => b[1].runs - a[1].runs).map(([model, b]) => {
    const tasks = Object.entries(b.tasks).sort((x, y) => y[1] - x[1]).map(([t, n]) => `${t} ${n}`).join(", ");
    return `${model}: ${b.runs} runs, ${Math.round((1 - b.failed / b.runs) * 100)}% ok, avg ${b.timed ? Math.round(b.secs / b.timed) : "?"}s, ${k(b.tok / b.runs)} tok/run${b.usd ? `, ~$${b.usd.toFixed(2)} API-equivalent` : ""}${tasks ? ` (${tasks})` : ""}`;
  });
  const learned = Object.create(null);
  for (const h of history(dir)) if (h.source === "user") (learned[h.task] ??= Object.create(null))[familyOf(h.model)] = (learned[h.task]?.[familyOf(h.model)] || 0) + 1;
  const habits = Object.entries(learned).map(([t, f]) => `${t}: ${Object.entries(f).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, c]) => `${n} ${c}`).join(", ")}`);
  return [...lines, habits.length ? `\nModels you asked for, by task\n${habits.join("\n")}` : ""].join("\n").trim() || "No runs logged yet.";
}
