// Antigravity adapter: slug parsing, arguments, quota, recovery. Offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildArgs, parseModels, parseQuota, splitModel } from "../lib/cli.js";
import { hintFor, recoveryFor } from "../lib/recover.js";

test("catalog groups tiers under one model, whatever the family is called", () => {
  const models = parseModels("Fetching available models...\ngemini-helium-high\tGemini Helium (High)\ngemini-helium-xhigh\tGemini Helium (XHigh)\r\nclaude-opus-9-thinking\tClaude\nnext-thing-low\tNext\n");
  assert.deepEqual(models.map((m) => [m.slug, m.efforts]), [["gemini-helium", ["high", "xhigh"]], ["claude-opus-9-thinking", []], ["next-thing", ["low"]]]);
  assert.deepEqual(splitModel("gemini-4-hydrogen-medium"), { model: "gemini-4-hydrogen", effort: "medium" });
});

test("effort goes into the slug, never into a conflicting flag", () => {
  const tiers = ["low", "high"];
  assert.deepEqual(buildArgs({ prompt: "p", model: "g", effort: "high" }, tiers), ["--output-format", "json", "--model", "g-high", "--print", "p"]);
  assert.deepEqual(buildArgs({ prompt: "p", model: "g", effort: "max" }, tiers).slice(2), ["--model", "g", "--effort", "max", "--print", "p"]);
  assert.ok(!buildArgs({ prompt: "p", model: "g-low", effort: "high" }).includes("--effort"));
  assert.equal(buildArgs({ prompt: "p", sandbox: true, mode: "plan" }).at(-2), "--print");
});

test("quota windows", () => {
  const q = parseQuota({ command: { data: { groups: [{ name: "Gemini Models", buckets: [{ window: "weekly", remaining_fraction: 0.7, reset_time: "2026-12-29T14:41:08Z" }, { window: "5h" }] }] } } });
  assert.deepEqual(q, [{ group: "Gemini Models", window: "weekly", left: 0.7, resets: Date.parse("2026-12-29T14:41:08Z") }]);
  assert.deepEqual(parseQuota({}), []);
});

test("recovery: stale model, cut-off and interruption; never on spent quota", () => {
  assert.equal(recoveryFor({ error: 'model x is not recognized as a known model' }, { model: "x" }, "y").model, "y");
  assert.equal(recoveryFor({ error: "The stream was interrupted.", conversation_id: "c" }, {}).resume, true);
  assert.equal(recoveryFor({ error: "exceeded the output token limit", conversation_id: "c" }, {}).resume, true);
  assert.equal(recoveryFor({ error: "The stream was interrupted." }, {}), null);
  assert.equal(recoveryFor({ error: "RESOURCE_EXHAUSTED quota", conversation_id: "c" }, { model: "x" }, "y"), null);
});

test("hints", () => {
  assert.match(hintFor("unknown agent"), /agy_list_agents/);
  assert.match(hintFor("print timeout after 10m0s"), /conversationId/);
  assert.match(hintFor("quota exhausted"), /agy_check_quota/);
});
