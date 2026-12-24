// The server starts and lists its tools, even with no CLI and no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("starts and offers codex_run with a model menu", async () => {
  const env = { ...process.env, DELEGATE_OFFLINE: "1", DELEGATE_DATA_DIR: mkdtempSync(join(tmpdir(), "start-")), CODEX_PATH: process.execPath };
  const client = new Client({ name: "start", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("../index.js", import.meta.url))], env }));
  const { tools } = await client.listTools();
  const run = tools.find((t) => t.name === "codex_run");
  assert.match(run.inputSchema.properties.model.description, /Live now/);
  assert.ok(run.inputSchema.properties.userAsked);
  await client.close();
});
