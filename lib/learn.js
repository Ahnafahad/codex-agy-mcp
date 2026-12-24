// `npm run learn`: seeds the router from past Claude Code sessions on this machine.
// Reads ~/.claude/projects locally and stores only time, task type, model, effort and
// status. Never prompt text; nothing leaves the machine. Run by hand, never automatically.
// This file is identical in codex-mcp and agy-mcp.
import { createReadStream, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { taskOf } from "./router.js";
import { history } from "./usage.js";
import { DATA_DIR, RUN_TOOL, splitModel } from "./cli.js";

const root = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
const files = readdirSync(root, { recursive: true }).filter((f) => f.endsWith(".jsonl"));
const firstOwn = history(DATA_DIR).find((h) => h.id)?.timestamp ?? "9999";
const rows = new Map();

async function scan(file) {
  const open = new Map();
  for await (const line of createInterface({ input: createReadStream(join(root, file)), crlfDelay: Infinity })) {
    if (!line.includes(RUN_TOOL) && !(open.size && line.includes("tool_result"))) continue;
    let d;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    for (const b of Array.isArray(d.message?.content) ? d.message.content : []) {
      if (b.type === "tool_use" && b.name?.endsWith(RUN_TOOL) && b.input?.model) open.set(b.id, { at: d.timestamp, input: b.input });
      else if (b.type === "tool_result" && open.has(b.tool_use_id)) {
        const { at, input } = open.get(b.tool_use_id);
        open.delete(b.tool_use_id);
        const text = JSON.stringify(b.content ?? "");
        if (!at || at >= firstOwn || /user doesn't want|Permission for this action|cannot determine the safety/.test(text)) continue;
        const { model, effort } = splitModel(input.model);
        rows.set(b.tool_use_id, { timestamp: at, task: taskOf(input.prompt, input), model, effort: input.effort ?? effort, source: "named", status: /status\W+ERROR/.test(text) ? "ERROR" : "SUCCESS" });
      }
    }
  }
}
for (let i = 0; i < files.length; i += 16) await Promise.all(files.slice(i, i + 16).map(scan));
mkdirSync(DATA_DIR, { recursive: true });
writeFileSync(join(DATA_DIR, "learned.jsonl"), [...rows.values()].map((r) => JSON.stringify(r) + "\n").join(""));
console.log(`Learned from ${rows.size} past runs in ${files.length} session files.`);
