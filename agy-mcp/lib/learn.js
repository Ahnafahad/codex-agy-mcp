// `npm run learn`: seeds the router from past Claude Code sessions on this machine.
// Reads ~/.claude/projects locally and stores only time, task type, model, effort and
// status. Never prompt text; nothing leaves the machine. Run by hand, never automatically.
// This file is identical in codex-mcp and agy-mcp.
import { createReadStream, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { familyOf, taskOf } from "./router.js";
import { history } from "./usage.js";
import { DATA_DIR, RUN_TOOL, splitModel } from "./cli.js";

const root = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
const files = readdirSync(root, { recursive: true }).filter((f) => f.endsWith(".jsonl"));
const firstOwn = history(DATA_DIR).find((h) => h.id)?.timestamp ?? "9999";
const rows = new Map();

// A model counts as the person's own pick only if they typed its family name first.
// Words every model of the vendor shares ("gpt", "gemini") don't count.
const byUser = (slug, heard) => familyOf(splitModel(slug).model).split("-").slice(1).some((w) => heard.has(w));
const said = (text) => new Set((text.length < 6000 ? text : "").toLowerCase().match(/[a-z][a-z0-9]+/g) ?? []);

async function scan(file) {
  const open = new Map();
  const heard = new Set(); // words the person typed so far in this session
  for await (const line of createInterface({ input: createReadStream(join(root, file)), crlfDelay: Infinity })) {
    if (!line.includes(RUN_TOOL) && !line.includes('"type":"user"') && !(open.size && line.includes("tool_result"))) continue;
    let d;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    if (d.type === "user" && !d.isMeta && !d.isSidechain) {
      const c = d.message?.content;
      const typed = typeof c === "string" ? c : (Array.isArray(c) ? c : []).map((b) => (b.type === "text" ? b.text : "")).join(" ");
      for (const w of said(typed)) heard.add(w);
    }
    for (const b of Array.isArray(d.message?.content) ? d.message.content : []) {
      if (b.type === "tool_use" && b.name?.endsWith(RUN_TOOL) && b.input?.model) open.set(b.id, { at: d.timestamp, input: b.input, asked: byUser(b.input.model, heard) });
      else if (b.type === "tool_result" && open.has(b.tool_use_id)) {
        const { at, input, asked } = open.get(b.tool_use_id);
        open.delete(b.tool_use_id);
        const text = JSON.stringify(b.content ?? "");
        if (!at || at >= firstOwn || /user doesn't want|Permission for this action|cannot determine the safety/.test(text)) continue;
        const { model, effort } = splitModel(input.model);
        rows.set(b.tool_use_id, { timestamp: at, task: taskOf(input.prompt, input), model, effort: input.effort ?? effort, source: asked ? "user" : "claude", status: /status\W+ERROR/.test(text) ? "ERROR" : "SUCCESS" });
      }
    }
  }
}
for (let i = 0; i < files.length; i += 16) await Promise.all(files.slice(i, i + 16).map(scan));
mkdirSync(DATA_DIR, { recursive: true });
writeFileSync(join(DATA_DIR, "learned.jsonl"), [...rows.values()].map((r) => JSON.stringify(r) + "\n").join(""));
console.log(`Learned from ${rows.size} past runs in ${files.length} session files.`);
