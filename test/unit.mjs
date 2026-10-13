// Offline checks for the routing/recovery logic. Run: node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { recommendModel } from "../lib/recommend.js";
import { recoveryFor, hintFor } from "../lib/recover.js";

const catalog = [
  "gemini-3.8-flash-high",
  "gemini-3.8-flash-medium",
  "gemini-3.8-flash-low",
  "gemini-3.1-flash-medium",
  "claude-sonnet-4-6",
  "claude-opus-4-6-thinking",
  "gpt-oss-120b-medium",
].map((slug) => ({ slug, label: slug }));

test("recommend picks newest flash generation and the right tier", () => {
  assert.equal(recommendModel(catalog, "bulk-cheap").recommended, "gemini-3.8-flash-low");
  assert.equal(recommendModel(catalog, "balanced").recommended, "gemini-3.8-flash-medium");
});

test("hard-reasoning falls back to flash-high when no Pro is on the plan", () => {
  assert.equal(recommendModel(catalog, "hard-reasoning").recommended, "gemini-3.8-flash-high");
});

test("third-party prefers opus", () => {
  assert.equal(recommendModel(catalog, "third-party").recommended, "claude-opus-4-6-thinking");
});

test("stale model slug recovers to a live one", () => {
  const fix = recoveryFor(
    { error: 'model gemini-3.1-pro-high is not recognized as a known model' },
    { model: "gemini-3.1-pro-high" },
    catalog
  );
  assert.equal(fix.model, "gemini-3.8-flash-medium");
  const tiered = recoveryFor({ error: "is not recognized" }, { model: "gemini-0.1-pro-high", effort: "low" }, catalog);
  assert.equal(tiered.model, "gemini-3.8-flash-low");
  assert.ok("effort" in tiered && tiered.effort === undefined);
});

test("slug + conflicting effort drops the effort flag", () => {
  const fix = recoveryFor({ error: "--model x conflicts with --effort=low" }, { model: "gemini-3.8-flash-medium", effort: "low" }, catalog);
  assert.equal(fix.model, "gemini-3.8-flash-medium");
  assert.equal(fix.effort, undefined);
});

test("quota exhaustion switches model family", () => {
  const fix = recoveryFor({ error: "RESOURCE_EXHAUSTED: quota" }, { model: "gemini-3.8-flash-high" }, catalog);
  assert.ok(!fix.model.startsWith("gemini"));
});

test("unrecoverable errors are not retried", () => {
  assert.equal(recoveryFor({ error: "unknown agent \"x\"" }, { agent: "x" }, catalog), null);
  assert.equal(recoveryFor({ error: "boom" }, {}, []), null);
});

test("hints", () => {
  assert.match(hintFor("Authentication expired. Please log back in."), /sign in/);
  assert.match(hintFor('unknown agent "x"'), /agy_list_agents/);
  assert.equal(hintFor("something else"), undefined);
});
