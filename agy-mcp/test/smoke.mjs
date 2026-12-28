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

const caps = await call("agy_capabilities");
assert.ok(caps.body.length < 3000, "guide stays short");
const list = await call("agy_list_models");
for (const taskType of ["quick", "build", "hard", "visual"]) {
  const { body } = await call("agy_recommend_model", { taskType });
  assert.ok(list.body.includes(body.split(" ")[0]), "pick is live");
}
assert.match((await call("agy_check_quota")).body, /% left/);
const filler = "The quick brown fox jumps over the lazy dog. ".repeat(800); // longer than a Windows command line
// Three at a time: more and the CLI slows to a crawl.
const [auto, stale, long] = await Promise.all([
  call("agy_run", { prompt: PONG }),
  call("agy_run", { prompt: PONG, model: "gemini-0.1-pro-high", effort: "low" }),
  call("agy_run", { prompt: `${filler}\nSECRET=heron42\n${filler}\nBased on the text above, reply with only the value of SECRET.`, task: "quick" }),
]);
const [alias, badAgent, json] = await Promise.all([
  call("agy_run", { prompt: PONG, model: "hydrogen", effort: "low" }),
  call("agy_run", { prompt: "hi", agent: "no-such-agent-xyz" }),
  call("agy_run", { prompt: "Capital of France?", task: "quick", jsonSchema: '{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}' }),
]);
assert.match(auto.body, /^pong\n\n\[.*auto: quick.*conversationId /s);
assert.match(stale.body, /^pong[\s\S]*recovered: /);
assert.match(alias.body, /^pong[\s\S]*hydrogen\/low \(your choice\)/);
assert.ok(badAgent.isError);
assert.match(badAgent.body, /agy_list_agents/);
assert.match(json.body, /^\{"city":"Paris"\}/);
assert.match(long.body, /heron42/);
await call("agy_usage_report");
await client.close();
console.log("\nAll smoke assertions passed.");
