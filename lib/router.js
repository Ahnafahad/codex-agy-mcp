// Picks a model and effort from LIVE facts only: the installed CLI's catalog, a public
// price/release feed, and this user's own history. No model or family name appears in
// this file, so a release, rename or retirement needs no code change.
// This file is identical in codex-mcp and agy-mcp.

export const TASKS = ["quick", "build", "hard", "review", "research", "visual"];

// tier: 0 = cheapest live model, 1 = priciest, 0.5 = anything between.
const WANT = {
  quick: { tier: 0, effort: "low", cue: /fast|affordable|efficient|easier|high-volume|low-cost/i },
  build: { tier: 0.5, effort: "medium", cue: /coding|software|agentic/i },
  hard: { tier: 1, effort: "high", cue: /most capable|frontier|flagship|complex|hardest|deep/i },
  review: { tier: 0.5, effort: "high", cue: /coding|reasoning|software/i },
  research: { tier: 0.5, effort: "medium", cue: /everyday|knowledge|research|professional/i },
  visual: { tier: 0.5, effort: "medium", cue: /visual|image|multimodal|video/i },
};
const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high"]; // auto-routing never goes above high
const ALL_EFFORTS = [...EFFORT_ORDER, "xhigh", "max"];

const CUES = [
  ["review", /\b(review|audit|critique|judge|verify|grade|red.?team|second opinion|compare)\b/i],
  ["visual", /\b(image|video|screenshot|photo|audio|\w+\.(png|jpe?g|mp4|webp|mp3|wav))\b/i],
  ["research", /\b(research|sources?|look up|search the web|find .{0,40}(online|web)|investigate)\b/i],
  ["hard", /\b(root.?cause|architect\w*|race condition|prove|debug|concurrency|algorithm)\b/i],
  ["quick", /\b(classify|tag|extract|convert|reformat|rename|translate|list|reply with)\b/i],
];

// Best guess at the kind of work when the caller doesn't say. Reads the opening only.
export function taskOf(prompt = "", { images } = {}) {
  if (images?.length) return "visual";
  const head = prompt.replace(/<\/?[a-z_]+>/g, " ").slice(0, 500);
  return CUES.find(([, re]) => re.test(head))?.[0] ?? "build";
}

const tokens = (slug) => slug.toLowerCase().split("-");
// "gpt-6.2-sol" -> "gpt-sol": habits and track record carry over to the next release.
export const familyOf = (slug) => tokens(slug).filter((t) => !/^\d[\d.]*$/.test(t)).join("-");
const versionOf = (slug) => parseFloat(tokens(slug).find((t) => /^\d[\d.]*$/.test(t)) ?? "0");
const byDate = (a, b) => String(a.released ?? "").localeCompare(String(b.released ?? ""));
// Version numbers only mean something inside one family.
const newer = (a, b) => (familyOf(a.slug) === familyOf(b.slug) && versionOf(a.slug) - versionOf(b.slug)) || byDate(a, b);

// Keeps only the newest model of each family.
export function currentModels(models) {
  const best = new Map();
  for (const m of models) {
    const f = familyOf(m.slug);
    if (!best.has(f) || newer(m, best.get(f)) > 0) best.set(f, m);
  }
  return [...best.values()];
}

// "sol", "Gemini Helium" or a full slug -> live slug. Unknown names pass through
// untouched so the CLI, not this file, has the last word.
export function resolveModel(name, models) {
  if (!name || models.some((m) => m.slug === name)) return name;
  const want = tokens(name.trim().replace(/\s+/g, "-"));
  if (want.some((t) => /\d/.test(t))) return name; // an explicit version is never swapped
  const hits = models.filter((m) => want.every((t) => tokens(m.slug).includes(t)));
  return hits.sort(newer).at(-1)?.slug ?? name;
}

export function clampEffort(want, supported = []) {
  if (!supported.length || supported.includes(want)) return supported.length ? want : undefined;
  const at = ALL_EFFORTS.indexOf(want);
  const order = at > EFFORT_ORDER.indexOf("high") ? ALL_EFFORTS : EFFORT_ORDER; // only a caller asks for more than high
  return supported
    .filter((e) => order.includes(e))
    .sort((a, b) => Math.abs(order.indexOf(a) - at) - Math.abs(order.indexOf(b) - at))[0];
}

// Tuned on the first half of 163 real Codex runs and checked on the second.
const [HABIT, DECAY, PRIOR] = [1.6, 0.5, 0.5];

const INFRA = /usage limit|quota|rate.?limit|429|log ?in|unauthori[sz]ed|unknown agent|invalid model|not supported|cancel/i;

/**
 * models:  [{slug, description, efforts, price (USD per 1M output), released (YYYY-MM-DD),
 *           seen (when it first appeared in this machine's catalog, if after install)}]
 * history: [{timestamp, task, model, effort, source: "user"|"claude"|"auto", status, error, verdict}]
 * quotaLeft: lowest remaining fraction across plan windows, or null when unknown
 */
export function route({ models, task = "build", history = [], quotaLeft = null }) {
  const want = WANT[task] ?? WANT.build;
  const live = currentModels(models);
  if (!live.length) return { model: undefined, effort: undefined, why: "no live catalog; CLI default used", ranked: [] };

  const prices = [...new Set(live.map((m) => m.price).filter(Number.isFinite))].sort((a, b) => a - b);
  const [min, max] = [prices[0], prices.at(-1)];
  const tierOf = (p) => (!Number.isFinite(p) || min === max ? 0.5 : p === min ? 0 : p === max ? 1 : 0.5);
  const costOf = (p) => (!Number.isFinite(p) || min === max ? 0.5 : (Math.log1p(p) - Math.log1p(min)) / (Math.log1p(max) - Math.log1p(min)));
  const saving = quotaLeft !== null && quotaLeft < 0.15 && task !== "hard";

  const mine = history.filter((h) => h.task === task && h.model).slice(-60);
  // A pick is only evidence between models that both existed. When a brand-new family joins
  // a price tier, habits in that tier restart from its release, so a six-month habit can't
  // hide last week's model. A new version of a known family keeps the family's habit.
  const arrived = (m) => m.seen ?? m.released;
  const isNewFamily = (m) => arrived(m) && !models.some((o) => o !== m && familyOf(o.slug) === familyOf(m.slug));
  const since = (tier) => live.filter((m) => tierOf(m.price) === tier && isNewFamily(m)).map(arrived).sort().at(-1) ?? "";
  const score = (m) => {
    const fam = familyOf(m.slug);
    const from = since(tierOf(m.price));
    const picks = mine.filter((h) => h.source === "user" && h.timestamp >= from && !INFRA.test(h.error || ""));
    const chosen = picks.filter((h) => familyOf(h.model) === fam).length;
    // People work in streaks, so each older pick counts DECAY times the next.
    const weigh = (list) => list.reduce((n, h) => n + DECAY ** (picks.length - 1 - picks.indexOf(h)), 0);
    const share = weigh(picks.filter((h) => familyOf(h.model) === fam)) / (weigh(picks) + PRIOR);
    // Quality floor: a habit can't pull real work down to the cheapest model.
    const habit = task !== "quick" && min !== max && tierOf(m.price) === 0 ? 0 : HABIT * share;
    const runs = mine.filter((h) => familyOf(h.model) === fam && !INFRA.test(h.error || ""));
    const bad = runs.reduce((n, h) => n + (h.verdict === "bad" ? 3 : h.verdict !== "good" && h.status === "ERROR" ? 1 : 0), 0);
    const pass = 1 - bad / (runs.length + 10);
    return {
      m, chosen, of: picks.length, share, pass,
      total:
        -1.2 * Math.abs(tierOf(m.price) - want.tier) +
        (!saving && want.cue.test(m.description || "") ? 0.4 : 0) +
        habit +
        1.5 * (pass - 1) -
        (saving ? 0.9 : 0.15) * costOf(m.price) -
        (Number.isFinite(m.price) || !prices.length ? 0 : 0.2), // unpriced = unproven
    };
  };
  const ranked = live.map(score).sort((a, b) => b.total - a.total || newer(b.m, a.m));
  const top = ranked[0];

  // Reuse the effort this user settles on for this family and task once there is a pattern.
  // Quick jobs stay at low effort whatever the habit.
  const efforts = mine.filter((h) => h.source === "user" && h.effort && familyOf(h.model) === familyOf(top.m.slug)).map((h) => h.effort);
  const usual = task !== "quick" && efforts.length >= 3 ? [...efforts].sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b))[efforts.length >> 1] : null;
  const effort = clampEffort(EFFORT_ORDER.includes(usual) ? usual : want.effort, top.m.efforts);
  const why = [task, top.chosen >= 3 && `your pick ${top.chosen}/${top.of}`, saving && "saving low quota"].filter(Boolean).join(", ");
  return { model: top.m.slug, effort, why, ranked: ranked.map((r) => ({ model: r.m.slug, score: +r.total.toFixed(2) })) };
}

// Live one-line-per-model menu for the tool description, so the caller can choose without
// a lookup call.
export function menu(models) {
  const live = currentModels(models).sort((a, b) => (b.price ?? 0) - (a.price ?? 0));
  return live.map((m) => `${m.slug}${Number.isFinite(m.price) ? ` $${m.price}` : ""}: ${(m.description || m.name || "").split(/(?<=\.) |, with /)[0].slice(0, 110)}`).join(" | ");
}

const CONTRACT = {
  verify: ["verification_loop", "Run the relevant checks; fix and rerun until they pass. Name any check you could not run."],
  scope: ["action_safety", "Change only what the task needs. If one part is blocked, finish the rest and say what is missing. Never swap in a different result silently."],
  ground: ["grounding_rules", "Base claims on files or sources you opened; cite file:line or URL. Label guesses."],
  output: ["output_contract", "Final message: the result and any blockers only, no narration or recap."],
};
const BLOCKS = {
  quick: [], build: ["verify", "scope", "output"], hard: ["verify", "scope", "output"],
  review: ["ground", "output"], research: ["ground", "output"], visual: ["output"],
};
const COVERED = {
  verify: /<verification|\b(run|rerun) .{0,30}(tests?|checks?)\b/i,
  scope: /<action_safety|<constraints|\b(edit|touch|change) (only|nothing)\b|do not (edit|modify)/i,
  ground: /<grounding|cite /i,
  output: /<[a-z_]*(output|format)|\b(return|reply with|output) (only|exactly)\b/i,
};

// Adds the standing contracts the caller would otherwise write out every time, after the
// task (both vendors want instructions after context). Skips any the prompt already covers.
export function compilePrompt(prompt, task, { resume, schema, tips = [] } = {}) {
  if (resume) return prompt;
  const add = (BLOCKS[task] ?? []).filter((k) => !COVERED[k].test(prompt) && !(k === "output" && schema));
  if (!add.length && !tips.length) return prompt;
  const body = /^\s*</.test(prompt) ? prompt : `<task>\n${prompt}\n</task>`;
  return [body, ...tips.map((t) => `<tip>${t}</tip>`), ...add.map((k) => `<${CONTRACT[k][0]}>${CONTRACT[k][1]}</${CONTRACT[k][0]}>`)].join("\n");
}
