// End to end over real stdio against the installed CLI. Spends a little quota.
// Run: npm run smoke
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "smoke", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("../index.js", import.meta.url))], env: process.env }));
const { tools } = await client.listTools();
console.log(`schemas ${JSON.stringify(tools).length} chars, instructions ${client.getInstructions().length} chars`);

async function call(name, args = {}) {
  const t = Date.now();
  const res = await client.callTool({ name, arguments: args }, undefined, { timeout: 600_000 });
  const body = res.content[0].text;
  console.log(`\n--- ${name} ${JSON.stringify(args).slice(0, 110)} | ${body.length} chars, ${Date.now() - t}ms${res.isError ? " | isError" : ""}\n${body.slice(0, 1600)}`);
  return { body, isError: Boolean(res.isError) };
}
const PONG = "Reply with exactly the word: pong";

const caps = await call("codex_capabilities");
assert.ok(caps.body.length < 3000, "guide stays short");
const list = await call("codex_list_models");
for (const taskType of ["quick", "build", "hard", "visual"]) {
  const { body } = await call("codex_recommend_model", { taskType });
  assert.ok(list.body.includes(body.split("/")[0]), "pick is live");
}
// Runs are independent, so do them together.
const [auto, stale, alias] = await Promise.all([
  call("codex_run", { prompt: PONG, sandbox: "read-only" }),
  call("codex_run", { prompt: PONG, model: "gpt-0.1-none", effort: "low", sandbox: "read-only" }),
  call("codex_run", { prompt: PONG, model: "luna", effort: "low", sandbox: "read-only" }),
]);
assert.match(auto.body, /^pong\n\n\[.*auto: quick.*threadId /s);
assert.match(stale.body, /^pong[\s\S]*recovered: gpt-0\.1-none was rejected/);
assert.match(alias.body, /^pong[\s\S]*luna\/low \(your choice\)/);
const threadId = auto.body.match(/threadId ([\w-]+)/)[1];
assert.match((await call("codex_run", { threadId, prompt: "What word did you just reply with? Reply with only that word.", sandbox: "read-only" })).body, /^pong/i);
await call("codex_usage_report");
await client.close();
console.log("\nAll smoke assertions passed.");
