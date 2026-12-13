// Offline checks for catalog routing, recovery and event parsing. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { recommendModel, recoveryFor, hintFor } from "../lib/recommend.js";
import { parseEvents, buildExecArgs } from "../lib/codex.js";

const m = (slug, priority, description, efforts = ["low", "medium", "high", "xhigh"]) => ({
  slug, name: slug, priority, description, efforts, defaultEffort: "medium",
});
const catalog = [
  m("gpt-6-luna", 4, "Fast and affordable model for easier tasks."),
  m("gpt-6.1-sol", 1, "Latest workhorse model for coding and everyday work."),
  m("gpt-6-astra", 2, "Frontier intelligence for the most demanding work."),
];

test("recommend follows priority and descriptions", () => {
  assert.equal(recommendModel(catalog, "balanced").recommended, "gpt-6.1-sol");
  assert.equal(recommendModel(catalog, "frontier").recommended, "gpt-6-astra");
  assert.equal(recommendModel(catalog, "frontier").effort, "high");
  assert.equal(recommendModel(catalog, "fast").recommended, "gpt-6-luna");
  assert.equal(recommendModel(catalog, "fast").effort, "low");
});

test("recommend falls back to priority-1 when no description matches", () => {
  const r = recommendModel([catalog[1]], "frontier");
  assert.equal(r.recommended, "gpt-6.1-sol");
  assert.equal(r.fellBackToDefault, true);
});

test("rejected model recovers to the recommended one", () => {
  const fix = recoveryFor(
    { error: "The 'gpt-5.3-codex' model is not supported when using Codex with a ChatGPT account." },
    { model: "gpt-5.3-codex" },
    catalog
  );
  assert.equal(fix.model, "gpt-6.1-sol");
});

test("unrecoverable errors are not retried", () => {
  assert.equal(recoveryFor({ error: "boom" }, {}, catalog), null);
});

test("hints", () => {
  assert.match(hintFor("401 Unauthorized"), /codex login/);
  assert.match(hintFor("timed out after 5s"), /timeoutSeconds/);
});

test("parseEvents folds JSONL into a result", () => {
  const out = [
    '{"type":"thread.started","thread_id":"t1"}',
    "2026 ERROR some log line",
    '{"type":"item.completed","item":{"type":"error","message":"Exceeded skills context budget."}}',
    '{"type":"item.completed","item":{"type":"agent_message","text":"pong"}}',
    '{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":1}}',
  ].join("\n");
  const r = parseEvents(out);
  assert.equal(r.status, "SUCCESS");
  assert.equal(r.threadId, "t1");
  assert.equal(r.response, "pong");
  assert.equal(r.warnings.length, 1);

  const failed = parseEvents('{"type":"turn.failed","error":{"message":"{\\"error\\":{\\"message\\":\\"bad model\\"}}"}}');
  assert.equal(failed.status, "ERROR");
  assert.equal(failed.error, "bad model");
});

test("imageGeneration opts back into the image tool after the profile", () => {
  const on = buildExecArgs({ model: "m", imageGeneration: true, images: ["a.png"] });
  const at = on.indexOf("features.image_generation=true");
  assert.ok(at > 0 && on[at - 1] === "-c");
  assert.ok(at > on.indexOf("exec"));
  assert.ok(at < on.indexOf("-i"));
  assert.equal(on.at(-1), "-");
  assert.ok(!buildExecArgs({ model: "m" }).includes("features.image_generation=true"));
});
