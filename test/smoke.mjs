// End-to-end over real stdio against the installed agy CLI. Spends a little quota.
// Run: node test/smoke.mjs
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const serverPath = join(__dirname, "..", "index.js");

const transport = new StdioClientTransport({ command: process.execPath, args: [serverPath] });
const client = new Client({ name: "smoke-test", version: "1.0.0" });
await client.connect(transport);

const { tools } = await client.listTools();
console.log("Registered tools:", tools.map((t) => t.name));

async function call(name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  const body = res.content?.[0]?.text ?? "";
  console.log(`\n--- ${name} ${JSON.stringify(args).slice(0, 80)} ---\n${body.slice(0, 600)}`);
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

const efforts = tools.find((t) => t.name === "agy_run").inputSchema.properties.effort.enum;
assert.ok(efforts.includes("low") && efforts.length >= 3, "effort levels read from CLI");

const caps = await call("agy_capabilities");
assert.match(caps, /LIVE MODEL CATALOG/);

const models = await call("agy_list_models");
assert.ok(models.length > 0, "live catalog not empty");

const rec = await call("agy_recommend_model", { taskType: "balanced" });
assert.ok(models.some((m) => m.slug === rec.recommended), "recommendation is in the live catalog");

const pong = await call("agy_run", { prompt: "Reply with exactly the word: pong", effort: "low" });
assert.equal(pong.status, "SUCCESS");
assert.match(pong.response, /pong/i);

const stale = await call("agy_run", { prompt: "Reply with exactly the word: pong", model: "gemini-0.1-pro-high", effort: "low" });
assert.equal(stale.status, "SUCCESS", "stale model slug auto-recovers");
assert.equal(stale.recovered.from, "gemini-0.1-pro-high");

const badAgent = await call("agy_run", { prompt: "hi", agent: "no-such-agent-xyz" });
assert.equal(badAgent.status, "ERROR");
assert.match(badAgent.hint, /agy_list_agents/);

await call("agy_check_quota");
const usage = await call("agy_usage_report");
assert.ok(usage.allTime.calls > 0);

await client.close();
console.log("\nAll smoke assertions passed.");
process.exit(0);
