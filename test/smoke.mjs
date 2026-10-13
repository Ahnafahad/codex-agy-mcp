import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const serverPath = join(__dirname, "..", "index.js");

const transport = new StdioClientTransport({ command: process.execPath, args: [serverPath] });
const client = new Client({ name: "smoke-test", version: "1.0.0" });
await client.connect(transport);

const tools = await client.listTools();
console.log(
  "Registered tools:",
  tools.tools.map((t) => t.name)
);

async function call(name, args = {}) {
  console.log(`\n--- ${name} ---`);
  const res = await client.callTool({ name, arguments: args });
  const text = res.content?.[0]?.text ?? JSON.stringify(res);
  console.log(text.slice(0, 1500));
}

await call("agy_capabilities");
await call("agy_list_models");
await call("agy_recommend_model", { taskType: "bulk-cheap" });
await call("agy_check_quota");
await call("agy_usage_report");
await call("agy_run", { prompt: "Reply with exactly the word: pong", effort: "low" });
await call("agy_usage_report");

await client.close();
process.exit(0);
