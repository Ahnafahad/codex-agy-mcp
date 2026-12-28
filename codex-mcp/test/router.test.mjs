// Routing, prompt contracts, live-page parsing and the log. Offline. Identical in both repos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TASKS, clampEffort, compilePrompt, currentModels, familyOf, menu, resolveModel, route, taskOf } from "../lib/router.js";
import { cached, extractRules, markSeen } from "../lib/live.js";
import { dollars, history, record, report } from "../lib/usage.js";

const E = ["low", "medium", "high", "xhigh", "max"];
const m = (slug, price, released, description = "") => ({ slug, price, released, description, efforts: E });
// Real catalogs as of 2026-12-24.
const codex = [
  m("gpt-6.3-astra", 40, "2026-12-11", "Our most capable and intuitive model."),
  m("gpt-6.2-astra", 40, "2026-11-17", "Previous generation model for complex coding and professional work."),
  m("gpt-6.2-sol", 10, "2026-11-17", "Fast, go-to model for coding and everyday work."),
  m("gpt-reserve", undefined, undefined, "Fast and affordable agentic coding model."),
  m("gpt-6.1-terra", 5, "2026-10-26", "Efficient model that excels at visual understanding and computer use."),
  m("gpt-6.1-sol", 10, "2026-09-29", "Previous generation model for coding and everyday work."),
  m("gpt-6-luna", 0.5, "2026-09-22", "Fast and affordable model for easier tasks."),
];
const gemini = [
  m("gemini-helium", 7.5, "2026-12-18", "Google's fast, efficient Gemini model for high-volume workloads"),
  m("gemini-4-hydrogen", 7.5, "2026-11-12", "Google's Gemini 4 model for everyday coding and agentic workflows"),
];
const pick = (models, task, history = [], quotaLeft = null) => route({ models, task, history, quotaLeft });
const habit = (n, model, task, timestamp, extra = {}) => Array.from({ length: n }, () => ({ model, task, timestamp, source: "user", status: "SUCCESS", effort: "high", ...extra }));

test("today's Codex catalog: cheap for quick, workhorse for build, flagship for hard", () => {
  assert.equal(pick(codex, "quick").model, "gpt-6-luna");
  assert.equal(pick(codex, "quick").effort, "low");
  assert.equal(pick(codex, "build").model, "gpt-6.2-sol");
  assert.equal(pick(codex, "hard").model, "gpt-6.3-astra");
  assert.equal(pick(codex, "visual").model, "gpt-6.1-terra");
});

test("today's Gemini catalog always yields a live model", () => {
  for (const t of TASKS) assert.ok(gemini.some((x) => x.slug === pick(gemini, t).model), t);
});

test("evergreen: invented families and schemes still route", () => {
  const future = [m("zeta-ultra-9", 90, "2029-01-01", "Flagship for the hardest problems"), m("zeta-core-9", 12, "2029-01-01", "Everyday coding"), m("zeta-dust-9", 0.2, "2029-01-01", "Affordable")];
  assert.equal(pick(future, "quick").model, "zeta-dust-9");
  assert.equal(pick(future, "build").model, "zeta-core-9");
  assert.equal(pick(future, "hard").model, "zeta-ultra-9");
  // No price, no description, no efforts: still a valid pick, never null.
  const bare = [{ slug: "mystery-one", efforts: [] }, { slug: "mystery-two" }];
  for (const t of TASKS) assert.match(pick(bare, t).model, /^mystery/);
  assert.equal(pick([], "build").model, undefined);
});

test("a new version replaces the old one and inherits the habit", () => {
  const next = [...codex, m("gpt-7-sol", 10, "2027-02-01", "Go-to model for coding.")];
  assert.ok(!currentModels(next).some((x) => x.slug === "gpt-6.2-sol"));
  const h = habit(20, "gpt-6.2-sol", "review", "2026-12-20T00:00:00Z");
  const r = pick(next, "review", h);
  assert.equal(r.model, "gpt-7-sol");
  assert.match(r.why, /your pick 20\/20/);
});

test("habits steer the pick, per task", () => {
  const h = habit(20, "gpt-6.1-terra", "build", "2026-12-20T00:00:00Z");
  assert.equal(pick(codex, "build", h).model, "gpt-6.1-terra");
  assert.equal(pick(codex, "build", h).effort, "high", "usual effort reused");
  assert.equal(pick(codex, "review", h).model, "gpt-6.2-sol", "other tasks unaffected");
});

test("the latest streak wins: two picks teach a new user, four overturn a long habit", () => {
  const old = habit(20, "gpt-6.2-sol", "build", "2026-12-20T00:00:00Z");
  const now = habit(4, "gpt-6.3-astra", "build", "2026-12-21T00:00:00Z");
  assert.equal(pick(codex, "build", now.slice(0, 2)).model, "gpt-6.3-astra");
  assert.equal(pick(codex, "build", [...old, now[0]]).model, "gpt-6.2-sol");
  assert.equal(pick(codex, "build", [...old, ...now]).model, "gpt-6.3-astra");
});

test("a habit from before a release doesn't bury the new model", () => {
  const cued = gemini.map((x) => ({ ...x, description: "everyday coding" }));
  const before = habit(40, "gemini-4-hydrogen", "build", "2026-12-01T00:00:00Z");
  const after = habit(10, "gemini-helium", "build", "2026-12-20T00:00:00Z");
  assert.equal(pick(cued, "build", [...before, ...after]).model, "gemini-helium");
});

test("the habit window starts when the model reached this machine, not when it was announced", () => {
  const h = habit(20, "gemini-4-hydrogen", "build", "2026-12-20T00:00:00Z");
  assert.equal(pick(gemini, "build", h).model, "gemini-4-hydrogen");
  const late = gemini.map((x) => (x.slug === "gemini-helium" ? { ...x, seen: "2026-12-24T00:00:00Z", description: "everyday coding" } : x));
  assert.equal(pick(late, "build", h).model, "gemini-helium");
  const dir = mkdtempSync(join(tmpdir(), "seen-"));
  assert.equal(markSeen(dir, [{ slug: "a" }])[0].seen, undefined);
  const [a, b] = markSeen(dir, [{ slug: "a" }, { slug: "b" }]);
  assert.equal(a.seen, undefined);
  assert.ok(b.seen);
});

test("ties go to the newer release, not the bigger version number", () => {
  const same = gemini.map((x) => ({ ...x, description: "" }));
  assert.equal(pick(same, "hard").model, "gemini-helium");
});

test("auto picks are not counted as the user's preference", () => {
  const h = habit(30, "gpt-6-luna", "build", "2026-12-20T00:00:00Z", { source: "auto" });
  assert.equal(pick(codex, "build", h).model, "gpt-6.2-sol");
});

test("bad results push a model down; plan limits and logins don't", () => {
  const bad = habit(12, "gpt-6.2-sol", "build", "2026-12-20T00:00:00Z", { source: "auto", verdict: "bad" });
  assert.notEqual(pick(codex, "build", bad).model, "gpt-6.2-sol");
  const limit = habit(12, "gpt-6.2-sol", "build", "2026-12-20T00:00:00Z", { source: "auto", status: "ERROR", error: "You've hit your usage limit" });
  assert.equal(pick(codex, "build", limit).model, "gpt-6.2-sol");
});

test("low quota shifts to cheaper models, except for hard work", () => {
  const price = (r) => codex.find((x) => x.slug === r.model).price;
  assert.ok(price(pick(codex, "build", [], 0.05)) < 10);
  assert.equal(pick(codex, "hard", [], 0.05).model, "gpt-6.3-astra");
});

test("auto-routing never exceeds high effort", () => {
  const h = habit(10, "gpt-6.2-sol", "build", "2026-12-20T00:00:00Z", { effort: "max" });
  assert.ok(["low", "medium", "high"].includes(pick(codex, "build", h).effort));
});

test("names resolve to live slugs; explicit versions are never swapped", () => {
  assert.equal(resolveModel("sol", codex), "gpt-6.2-sol");
  assert.equal(resolveModel("Gemini Helium", gemini), "gemini-helium");
  assert.equal(resolveModel("gpt-6.1-sol", codex), "gpt-6.1-sol");
  assert.equal(resolveModel("gpt-5.3-codex", codex), "gpt-5.3-codex");
  assert.equal(familyOf("gemini-4-hydrogen"), "gemini-hydrogen");
});

test("a free model doesn't break cost ranking", () => {
  const free = [m("a-free", 0, "2026-01-01", "affordable"), m("a-mid", 5, "2026-02-01", "coding"), m("a-top", 40, "2026-03-01", "flagship")];
  assert.equal(pick(free, "quick").model, "a-free");
  assert.ok(pick(free, "build").ranked.every((r) => Number.isFinite(r.score)));
});

test("log survives hostile names, and a verdict marks only the latest turn", () => {
  const dir = mkdtempSync(join(tmpdir(), "log2-"));
  record(dir, { id: "t", task: "build", source: "user", model: "__proto__", status: "ERROR", error: "x" });
  record(dir, { id: "t", task: "build", source: "auto", model: "a-mid", status: "SUCCESS" });
  record(dir, { verdictFor: "t", verdict: "bad" });
  record(dir, { id: "t", task: "build", source: "auto", model: "a-mid", status: "SUCCESS" });
  assert.deepEqual(history(dir).map((r) => r.verdict), [undefined, "bad", undefined]);
  assert.match(report(dir, {}), /__proto__: 1 runs/);
});

test("effort clamps to what the model supports", () => {
  assert.equal(clampEffort("low", ["high", "xhigh"]), "high");
  assert.equal(clampEffort("max", ["low", "xhigh"]), "xhigh");
  assert.equal(clampEffort("high", ["low", "medium", "max"]), "medium");
  assert.equal(clampEffort("low", []), undefined);
});

test("Claude's own choices don't become the user's habit, and habits respect the quality floor", () => {
  const mine = habit(20, "gpt-6.3-astra", "build", "2026-12-20T00:00:00Z", { source: "claude" });
  assert.equal(pick(codex, "build", mine).model, "gpt-6.2-sol");
  const cheap = habit(20, "gpt-6-luna", "visual", "2026-12-20T00:00:00Z");
  assert.notEqual(pick(codex, "visual", cheap).model, "gpt-6-luna");
  const quick = pick(codex, "quick", cheap.map((h) => ({ ...h, task: "quick", effort: "high" })));
  assert.deepEqual([quick.model, quick.effort], ["gpt-6-luna", "low"]);
});

test("menu lists current models with prices", () => {
  assert.match(menu(codex), /^gpt-6\.3-astra \$40: Our most capable.* \| .*gpt-6-luna \$0\.5/);
  assert.doesNotMatch(menu(codex), /6\.1-sol/);
});

test("task guess", () => {
  assert.equal(taskOf("<task>Review the diff for bugs</task>"), "review");
  assert.equal(taskOf("Watch call.mp4 and list requests"), "visual");
  assert.equal(taskOf("Root-cause the failing login"), "hard");
  assert.equal(taskOf("Classify each row"), "quick");
  assert.equal(taskOf("Add a dark mode toggle"), "build");
  assert.equal(taskOf("x", { images: ["a.png"] }), "visual");
});

test("contracts are added once and never over the caller's own", () => {
  const p = compilePrompt("Add a toggle", "build");
  assert.match(p, /^<task>\nAdd a toggle\n<\/task>\n<verification_loop>/);
  assert.match(p, /<action_safety>.*<output_contract>/s);
  assert.equal(compilePrompt("Reply with exactly: pong", "quick"), "Reply with exactly: pong");
  assert.equal(compilePrompt("now blue", "build", { resume: true }), "now blue");
  const own = "<task>x</task><verification_loop>a</verification_loop><constraints>b</constraints><output_format>c</output_format>";
  assert.equal(compilePrompt(own, "build"), own);
  assert.doesNotMatch(compilePrompt("Do it", "build", { schema: "{}" }), /output_contract/);
});

test("vendor pages become short rules", () => {
  const openai = "# X\n## Prompting best practices\nIntro.\n### Task completion\nDefine how to verify. More.\n```text\ncode\n```\n### Writing\nState the audience.\n## Next\n### No\nskip";
  assert.equal(extractRules(openai), "- Task completion: Define how to verify.\n- Writing: State the audience.");
  const google = "## Topic-specific prompt guides {#g}\n\nLinks only.\n\n## Structure\n### Core prompting principles {#c}\n\n*   **Be precise:** State your goal. Avoid fluff.\n*   **Anchor:** Use a\n    transition.\n\n### Other\n*   **No:** skip.";
  assert.equal(extractRules(google), "- Be precise: State your goal.\n- Anchor: Use a transition.");
  assert.equal(extractRules("# nothing here"), null);
  assert.equal(extractRules(null), null);
});

test("cache serves stale at once, refreshes behind, survives failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cache-"));
  assert.equal(await cached(dir, "k", 1e6, async () => 1), 1);
  assert.equal(await cached(dir, "k", 0, async () => 2), 1);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(await cached(dir, "k", 1e6, async () => 3), 2);
  assert.equal(await cached(dir, "k", 0, async () => { throw new Error("offline"); }), 2);
  assert.equal(await cached(dir, "none", 0, async () => { throw new Error("offline"); }), null);
});

test("log: verdicts attach, cost is computed, report is readable", () => {
  const dir = mkdtempSync(join(tmpdir(), "log-"));
  const fact = { price: 10, inPrice: 2, cachePrice: 0.1 };
  const tokens = { fresh: 1e6, cached: 1e6, out: 1e5 };
  assert.ok(Math.abs(dollars(tokens, fact) - 3.1) < 1e-9);
  assert.equal(dollars(tokens, {}), null);
  record(dir, { id: "t1", task: "build", source: "user", model: "gpt-6.2-sol", status: "SUCCESS", tokens, usage: { total_tokens: 5 } });
  record(dir, { verdictFor: "t1", verdict: "bad" });
  appendFileSync(join(dir, "learned.jsonl"), '{"task":"build","model":"x"}\nnot json\n');
  assert.equal(history(dir).length, 1, "rows without a time are ignored");
  assert.equal(history(dir)[0].verdict, "bad");
  assert.match(report(dir, { "gpt-6.2-sol": fact }), /gpt-6\.2-sol: 1 runs, 100% ok.*\$3\.10.*\n[\s\S]*build: gpt-sol 1/);
});
