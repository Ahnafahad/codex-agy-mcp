// End-to-end over real stdio against the installed Codex CLI. Spends a little quota.
// Run: npm run smoke
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const serverPath = join(dirname(fileURLToPath(import.meta.url)), "..", "index.js");
const client = new Client({ name: "smoke-test", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [serverPath] }));

assert.match(client.getInstructions() ?? "", /XML blocks/, "server ships prompting instructions");

async function call(name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  const body = res.content?.[0]?.text ?? "";
  console.log(`\n--- ${name} ${JSON.stringify(args).slice(0, 80)} ---\n${body.slice(0, 500)}`);
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

const caps = await call("codex_capabilities");
assert.match(caps, /LIVE MODEL CATALOG[\s\S]*priority 1/);

const models = await call("codex_list_models");
const rec = await call("codex_recommend_model", { taskType: "fast" });
assert.ok(models.some((m) => m.slug === rec.recommended));

const pong = await call("codex_run", { prompt: "<task>Reply with exactly: pong</task>", effort: "low", sandbox: "read-only" });
assert.equal(pong.status, "SUCCESS");
assert.match(pong.response, /pong/i);
assert.ok(pong.threadId);

const resumed = await call("codex_run", { prompt: "Now reply with exactly: ping", threadId: pong.threadId, effort: "low" });
assert.match(resumed.response, /ping/i, "resume works");

const stale = await call("codex_run", { prompt: "<task>Reply with exactly: pong</task>", model: "gpt-5.3-codex", effort: "low", sandbox: "read-only" });
assert.equal(stale.status, "SUCCESS", "rejected model auto-recovers");
assert.equal(stale.recovered.from, "gpt-5.3-codex");

const usage = await call("codex_usage_report");
assert.ok(usage.allTime.calls >= 3);

await client.close();
console.log("\nAll smoke assertions passed.");
process.exit(0);
