// Codex adapter: arguments, event parsing, recovery. Offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExecArgs, buildReviewArgs, parseEvents, sessionFacts } from "../lib/cli.js";
import { hintFor, recoveryFor } from "../lib/recover.js";

test("rejected model recovers once; other errors don't", () => {
  const error = "The 'gpt-5.3-codex' model is not supported when using Codex with a ChatGPT account.";
  assert.equal(recoveryFor({ error }, { model: "gpt-5.3-codex" }, "gpt-6.2-sol").model, "gpt-6.2-sol");
  assert.equal(recoveryFor({ error: "boom" }, {}, "gpt-6.2-sol"), null);
  assert.equal(recoveryFor({ error: "You've hit your usage limit" }, { model: "a" }, "b"), null);
});

test("a run that already did work is never repeated", () => {
  const r = parseEvents('{"type":"item.completed","item":{"type":"file_change"}}\n{"type":"turn.failed","error":{"message":"model x is not supported"}}');
  assert.equal(r.worked, true);
  assert.equal(recoveryFor(r, { model: "x" }, "y"), null);
  assert.equal(recoveryFor({ error: "operation not supported" }, { model: "x" }, "y"), null);
});

test("review never mixes a target flag with a prompt", () => {
  assert.deepEqual(buildReviewArgs({ uncommitted: true }), { args: ["review", "--uncommitted"], input: "" });
  assert.deepEqual(buildReviewArgs({ base: "main" }).args, ["review", "--base", "main"]);
  const both = buildReviewArgs({ commit: "abc", instructions: "races" });
  assert.deepEqual(both.args, ["review", "-"]);
  assert.match(both.input, /commit abc.*races/);
});

test("hints", () => {
  assert.match(hintFor("401 Unauthorized"), /codex login/);
  assert.match(hintFor("timed out after 5s"), /threadId/);
  assert.match(hintFor("You've hit your usage limit"), /limit/);
});

test("parseEvents keeps the final message only", () => {
  const r = parseEvents([
    '{"type":"thread.started","thread_id":"t1"}',
    "2026 ERROR some log line",
    '{"type":"item.completed","item":{"type":"error","message":"Exceeded skills context budget."}}',
    '{"type":"item.completed","item":{"type":"agent_message","text":"working"}}',
    '{"type":"item.completed","item":{"type":"agent_message","text":"pong"}}',
    '{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":1}}',
  ].join("\n"));
  assert.deepEqual([r.status, r.threadId, r.response, r.warnings.length, r.messages], ["SUCCESS", "t1", "pong", 1, undefined]);
  const failed = parseEvents('{"type":"turn.failed","error":{"message":"{\\"error\\":{\\"message\\":\\"bad model\\"}}"}}');
  assert.deepEqual([failed.status, failed.error], ["ERROR", "bad model"]);
});

test("a run killed midway is an error, not a success", () => {
  const r = parseEvents('{"type":"thread.started","thread_id":"t"}\n{"type":"item.completed","item":{"type":"agent_message","text":"All done soon"}}');
  assert.deepEqual([r.status, r.response], ["ERROR", "All done soon"]);
  assert.match(hintFor(r.error), /threadId/);
});

test("imageGeneration opts back into the image tool after the profile", () => {
  const on = buildExecArgs({ model: "m", imageGeneration: true, images: ["a.png"] });
  const at = on.indexOf("features.image_generation=true");
  assert.ok(at > on.indexOf("exec") && on[at - 1] === "-c" && at < on.indexOf("-i"));
  assert.equal(on.at(-1), "-");
  assert.ok(!buildExecArgs({ model: "m" }).includes("features.image_generation=true"));
});

test("sessionFacts reads the model actually used and the plan quota", () => {
  const home = mkdtempSync(join(tmpdir(), "codex-home-"));
  mkdirSync(join(home, "sessions", "2026"), { recursive: true });
  writeFileSync(join(home, "sessions", "2026", "rollout-abc.jsonl"), [
    '{"type":"turn_context","payload":{"model":"gpt-x","effort":"high"}}',
    '{"type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":8,"window_minutes":300,"resets_at":2},"secondary":{"used_percent":76,"window_minutes":10080,"resets_at":3}}}}',
  ].join("\n"));
  const f = sessionFacts("abc", home);
  assert.deepEqual([f.model, f.effort, f.quota.map((q) => q.window), f.quota[1].left.toFixed(2), f.quota[1].resets], ["gpt-x", "high", ["5h", "7d"], "0.24", 3000]);
  assert.equal(sessionFacts("missing", home), null);
});
