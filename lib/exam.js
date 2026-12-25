// Small exams with answers a program can mark, built fresh from a seed so no model has seen
// them. Each comes in levels 1 to 4: a tip can only show its worth where the plain prompt
// drops points, and later models need harder questions for that.
// This file is identical in codex-mcp and agy-mcp.
import { spawnSync } from "node:child_process";

export function rng(seed) {
  let a = (seed * 2654435761) >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = (list) => list[int(0, list.length - 1)];
  const shuffle = (list) => list.map((v) => [next(), v]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
  return { next, int, pick, shuffle };
}

const lastJson = (text) => {
  const found = String(text).match(/```(?:json)?\s*([\s\S]*?)```/g)?.at(-1)?.replace(/```(?:json)?|```/g, "") ?? String(text).match(/[[{][\s\S]*[\]}]/)?.[0];
  try { return JSON.parse(found); } catch { return null; }
};

// ---- build: a pricing function whose rules interact ----
const RULES = [
  ["Each line's amount is qty * unit, in whole cents.", (s) => { for (const l of s.lines) l.amt = l.qty * l.unit; }],
  ["Lines with the same sku are merged before anything else: quantities add up, and the lowest unit price among them applies.", (s) => { const m = new Map(); for (const l of s.lines) { const o = m.get(l.sku); if (o) { o.qty += l.qty; o.unit = Math.min(o.unit, l.unit); } else m.set(l.sku, { ...l }); } s.lines = [...m.values()]; }, -1],
  ["After merging, at most 12 units of a line are priced; units above 12 are dropped. Rules about how many units a line has look at the quantity before dropping.", (s) => { for (const l of s.lines) { l.all = l.qty; l.qty = Math.min(12, l.qty); l.amt = l.qty * l.unit; } }],
  ["For every full group of 4 units on a line, priced on a line, one unit is free. Free units still count towards quantity rules.", (s) => { for (const l of s.lines) l.amt -= Math.floor(l.qty / 4) * l.unit; }],
  ["A line with 10 or more units is charged 93% of its amount; round that charge half up to the cent.", (s) => { for (const l of s.lines) if ((l.all ?? l.qty) >= 10) l.amt = Math.floor((l.amt * 93 + 50) / 100); }],
  ["Skus starting with 'X' are excluded from the subtotal and added at the very end, after tax.", (s) => { s.late = s.lines.filter((l) => l.sku[0] === "X").reduce((n, l) => n + l.amt, 0); s.lines = s.lines.filter((l) => l.sku[0] !== "X"); }],
  ["The subtotal is the sum of the line amounts.", (s) => { s.sub = s.lines.reduce((n, l) => n + l.amt, 0); }],
  ["If the customer is 'gold' and the subtotal is over 5000, take 500 off the subtotal. If it is exactly 5000 or less, take 2% off instead, rounded down to the cent.", (s, o) => { if (o.tier === "gold") s.sub -= s.sub > 5000 ? 500 : Math.floor((s.sub * 2) / 100); }],
  ["A coupon 'P<n>' takes n percent off (discount rounded down); a coupon 'F<n>' takes n cents off, but never below zero. An unknown or empty coupon is ignored.", (s, o) => { const m = /^([PF])(\d+)$/.exec(o.coupon); if (m) s.sub = m[1] === "P" ? s.sub - Math.floor((s.sub * m[2]) / 100) : Math.max(0, s.sub - +m[2]); }],
  ["Shipping is 450, free when the discounted subtotal is at least 8000 or there are no lines left in the subtotal. A gold customer with a subtotal line of 10 or more units also gets it free. Shipping is taxed.", (s, o) => { s.ship = s.sub >= 8000 || !s.lines.length || (o.tier === "gold" && s.lines.some((l) => (l.all ?? l.qty) >= 10)) ? 0 : 450; }],
  ["Tax is `taxBp` basis points of subtotal plus shipping, rounded half to even at the cent.", (s, o) => { const n = (s.sub + (s.ship ?? 0)) * o.taxBp, q = Math.floor(n / 10000), r = n % 10000; s.tax = q + (r > 5000 || (r === 5000 && q % 2) ? 1 : 0); }],
  ["The amount to pay is rounded to the nearest 5 cents as the last step, but only if the order has an 'X' line.", (s, o) => { if (o.lines.some((l) => l.sku[0] === "X")) s.late += Math.round((s.sub + s.ship + s.tax + s.late) / 5) * 5 - (s.sub + s.ship + s.tax + s.late); }],
];
function build(seed, level = 1) {
  const r = rng(seed);
  const off = r.pick([3, 4, 7, 8]); // leave one rule out, so papers differ
  const on = RULES.map((_, i) => i).filter((i) => i !== off);
  const order = [...on].sort((a, b) => (RULES[a][2] ?? 0) - (RULES[b][2] ?? 0));
  const solve = (o) => { const s = { lines: o.lines.map((l) => ({ ...l })), sub: 0, late: 0, ship: 0, tax: 0 }; for (const i of order) RULES[i][1](s, o); return s.sub + s.ship + s.tax + s.late; };
  const cases = Array.from({ length: 40 }, () => ({
    lines: Array.from({ length: r.int(0, 5) }, () => ({ sku: r.pick(["A1", "B2", "X7", "C3", "X9"]), qty: r.int(1, 14), unit: r.int(1, 12) * 50 + r.pick([0, 0, 1, 25]) })),
    tier: r.pick(["gold", "basic"]), coupon: r.pick(["", "P10", "F300", "p10", "P7", "F99999"]), taxBp: r.pick([0, 500, 750, 825]),
  }));
  // Higher levels add special prices: many small exceptions, some replacing earlier ones.
  const deals = Array.from({ length: [0, 14, 34, 70][level - 1] }, () => ({ sku: r.pick(["A1", "B2", "C3", "X7", "X9"]), lo: r.int(1, 8), span: r.int(0, 5), tier: r.pick(["gold", "basic", "any"]), unit: r.int(1, 9) * 25 }));
  const price = (o) => ({ ...o, lines: o.lines.map((l) => { const d = deals.findLast((x) => x.sku === l.sku && l.qty >= x.lo && l.qty <= x.lo + x.span && (x.tier === "any" || x.tier === o.tier)); return d && d.unit < l.unit ? { ...l, unit: d.unit } : l; }) });
  const want = cases.map((o) => solve(price(o)));
  return {
    key: want,
    prompt: `Write a JavaScript function total(order) for a shop. order = {lines: [{sku, qty, unit}], tier, coupon, taxBp}; money is whole cents. It returns the amount to pay. Rules, listed in no particular order:\n${r.shuffle(on).map((i) => `- ${RULES[i][0]}`).join("\n")}${deals.length ? `\nSpecial unit prices, applied to each line as it was entered, before merging. If several fit, only the last one listed counts, and it is used only when it is lower than the line's own unit price:\n${deals.map((d) => `- ${d.sku}, ${d.span ? `${d.lo} to ${d.lo + d.span}` : `exactly ${d.lo}`} units${d.tier === "any" ? "" : `, ${d.tier} customers only`}: ${d.unit}`).join("\n")}` : ""}\nWork out the order the rules must run in from what they say; where nothing says, line rules run before subtotal rules, free units before percentage discounts, tier before coupon. Do not change the input. Reply with the function in one \`\`\`js block. Do not create files.`,
    score: (answer) => {
      const code = String(answer).match(/```(?:js|javascript)?\s*\n([\s\S]*?)```/)?.[1];
      if (!code) return 0;
      const got = runCode(`${code.replace(/^export (default )?/gm, "")}\nconst out=${JSON.stringify(cases)}.map((c)=>{try{return total(c)}catch{return null}});process.stdout.write("\\n@@"+JSON.stringify(out));`);
      return got && want.filter((w, i) => w === got[i]).length / want.length;
    },
  };
}

// The model's code runs with file, process and worker access switched off.
function runCode(code) {
  const flag = ["--permission", "--experimental-permission"].find((f) => process.allowedNodeEnvironmentFlags.has(f));
  if (!flag) return null;
  const r = spawnSync(process.execPath, [flag, "--input-type=commonjs", "-"], { input: code, timeout: 60_000, encoding: "utf8", env: {}, windowsHide: true });
  if (r.error) return null; // could not be marked, e.g. a very busy computer
  try { return JSON.parse(r.stdout.split("@@").at(-1)); } catch { return []; }
}

// ---- review: which of these functions break their own comment? ----
const PAIRS = [
  ["Last n items; n may be 0.", "lastN", "(a, n) => n ? a.slice(-n) : []", "(a, n) => a.slice(-n)"],
  ["Numbers sorted ascending, input untouched.", "sorted", "(a) => [...a].sort((x, y) => x - y)", "(a) => a.sort((x, y) => x - y)"],
  ["Days between two local midnights, also across a clock change.", "days", "(a, b) => Math.round((b - a) / 864e5)", "(a, b) => Math.floor((b - a) / 864e5)"],
  ["True if any id repeats.", "hasDup", "(ids) => new Set(ids).size < ids.length", "(ids) => ids.some((x, i) => ids.indexOf(x) === i)"],
  ["Runs tasks one after another and returns results in order.", "series", "async (fs) => { const r = []; for (const f of fs) r.push(await f()); return r; }", "async (fs) => Promise.all(fs.map((f) => f()))"],
  ["Median of a non-empty sorted list.", "median", "(a) => { const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; }", "(a) => { const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m] + a[m + 1]) / 2; }"],
  ["Uses the given port, including 0; defaults to 8080 when missing.", "port", "(o) => o.port ?? 8080", "(o) => o.port || 8080"],
  ["Removes every blank string in place.", "strip", "(a) => { for (let i = a.length - 1; i >= 0; i--) if (!a[i].trim()) a.splice(i, 1); }", "(a) => { for (let i = 0; i < a.length; i++) if (!a[i].trim()) a.splice(i, 1); }"],
  ["Parses decimal integers from strings.", "ints", "(a) => a.map((s) => parseInt(s, 10))", "(a) => a.map(parseInt)"],
  ["Leap year, Gregorian calendar.", "leap", "(y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0", "(y) => y % 4 === 0 && (y % 100 !== 0 || y % 1000 === 0)"],
  ["Escapes text for use inside a double-quoted HTML attribute.", "esc", "(s) => s.replace(/&/g, '&amp;').replace(/\"/g, '&quot;').replace(/</g, '&lt;')", "(s) => s.replace(/\"/g, '&quot;').replace(/</g, '&lt;').replace(/&/g, '&amp;')"],
  ["Counts words; an empty or blank string has 0.", "words", "(s) => s.split(/\\s+/).filter(Boolean).length", "(s) => s.trim().split(/\\s+/).length"],
  ["Whether the non-empty ranges [a,b) and [c,d) overlap.", "overlap", "(a, b, c, d) => a < d && c < b", "(a, b, c, d) => a <= d && c <= b"],
  ["First index with a[i] >= x in a sorted list, or a.length.", "lower", "(a, x) => { let l = 0, h = a.length; while (l < h) { const m = (l + h) >> 1; if (a[m] < x) l = m + 1; else h = m; } return l; }", "(a, x) => { let l = 0, h = a.length - 1; while (l < h) { const m = (l + h) >> 1; if (a[m] < x) l = m + 1; else h = m; } return l; }"],
  ["Calls fn once, and returns the first result on later calls.", "once", "(fn) => { let d = false, v; return (...a) => { if (!d) { v = fn(...a); d = true; } return v; }; }", "(fn) => { let v; return (...a) => (v ??= fn(...a)); }"],
  ["True for own keys only.", "has", "(o, k) => Object.hasOwn(o, k)", "(o, k) => k in o"],
  ["Rounds cents half away from zero, for negatives too.", "round", "(x) => Math.sign(x) * Math.round(Math.abs(x))", "(x) => Math.round(x)"],
  ["Splits a list into chunks of n.", "chunk", "(a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n))", "(a, n) => Array.from({ length: Math.floor(a.length / n) + 1 }, (_, i) => a.slice(i * n, i * n + n))"],
  ["A new n-by-m grid of zeros.", "grid", "(n, m) => Array.from({ length: n }, () => Array(m).fill(0))", "(n, m) => Array(n).fill(Array(m).fill(0))"],
  ["Matches a whole ISO date such as 2026-01-31, nothing around it.", "iso", "(s) => /^\\d{4}-\\d{2}-\\d{2}$(?!\\n)/.test(s)", "(s) => /^\\d{4}-\\d{2}-\\d{2}/.test(s)"],
];
const STEPS = [
  ["Entries without an account are skipped.", "if (!e.account) continue;", "if (!e.account) break;"],
  ["Amounts are strings such as '-12.50'; they become whole cents, rounded.", "const cents = Math.round(Number(e.amount) * 100);", "const cents = Math.trunc(Number(e.amount) * 100);"],
  ["An entry that repeats an earlier entry's id is ignored, even if that earlier entry was later voided.", "if (ids.has(e.id)) continue; ids.add(e.id);", "if (byId.has(e.id)) continue; ids.add(e.id);"],
  ["A void entry cancels the entry named in its ref, whichever account that was in.", "if (e.kind === 'void') { const o = byId.get(e.ref); if (o) { bal[o.account] -= o.cents; byId.delete(e.ref); } continue; }", "if (e.kind === 'void') { const o = byId.get(e.ref); if (o) { bal[e.account] -= o.cents; byId.delete(e.ref); } continue; }"],
  ["Accounts start at the opening balance, or at 0 when there is none.", "bal[e.account] ??= open[e.account] ?? 0;", "bal[e.account] ??= 0;"],
  ["A withdrawal that would take the account below its limit (default 0) is refused and counted. Landing exactly on the limit is allowed.", "if (cents < 0 && bal[e.account] + cents < (limit[e.account] ?? 0)) { refused++; continue; }", "if (cents < 0 && bal[e.account] + cents <= (limit[e.account] ?? 0)) { refused++; continue; }"],
  ["Every accepted entry changes the balance and can be voided later.", "bal[e.account] += cents; byId.set(e.id, { account: e.account, cents });", "bal[e.account] += cents; byId.set(e.ref, { account: e.account, cents });"],
  ["The lowest balance each account ever had is kept, including its opening balance.", "low[e.account] = Math.min(low[e.account] ?? open[e.account] ?? 0, bal[e.account]);", "low[e.account] = Math.min(low[e.account] ?? bal[e.account], bal[e.account]);"],
];
// A random little program to follow by hand; `steps` sets how far a slip can spread.
function trace(r, steps) {
  const v = ["a", "b", "c", "d"], start = v.map(() => r.int(2, 30));
  const body = Array.from({ length: steps }, () => {
    const [x, y, z] = r.shuffle(v);
    return r.pick([`${x} = (${x} * ${r.int(2, 5)} + ${y}) % ${r.int(31, 97)};`, `if (${x} > ${y}) ${z} += ${r.int(3, 19)}; else ${x} = ${y} - ${z};`, `[${x}, ${y}] = [${y}, ${x} + ${r.int(1, 9)}];`, `${x} = ${y} & ${r.int(5, 29)} || ${z};`, `for (let i = 0; i < ${r.int(2, 4)}; i++) ${x} += ${y} % (i + 2);`, `${x} = Math.floor(${x} / ${r.int(2, 3)}) - ${z} % 7;`]);
  });
  const code = `let [a, b, c, d] = [${start}];\n${body.join("\n")}`;
  return { code, end: new Function(`${code}\nreturn [a, b, c, d];`)() };
}
function review(seed, level = 1) {
  const r = rng(seed + 1000);
  const steps = STEPS.map(([rule, good, bad], i) => ({ rule, name: i + 1, line: r.next() < 0.3 ? bad : good, bug: false }));
  steps.forEach((s, i) => (s.bug = s.line === STEPS[i][2]));
  const items = r.shuffle(PAIRS).map(([doc, name, good, bad]) => ({ doc, name, bug: r.next() < 0.4, good, bad }));
  const walk = trace(r, [8, 24, 60, 160][level - 1]);
  const bugs = new Set([...items, ...steps].filter((i) => i.bug).map((i) => String(i.name)));
  return {
    key: { broken: [...bugs], end: walk.end },
    prompt: `Some of these JavaScript functions do not do what their comment says for some valid input.\n\n${items.map((i) => `// ${i.doc}\nconst ${i.name} = ${i.bug ? i.bad : i.good};`).join("\n\n")}\n\nThe function below should follow these rules:\n${steps.map((s) => `${s.name}. ${s.rule}`).join("\n")}\n\nfunction book(entries, open, limit) {\n  const bal = {}, low = {}, byId = new Map(), ids = new Set(); let refused = 0;\n  for (const e of entries) {\n${steps.map((s) => `    ${s.line}`).join("\n")}\n  }\n  return { bal, low, refused };\n}\n\nLast, follow this program by hand:\n${walk.code}\n\nReply with JSON {"broken": [strings: the names of the broken small functions and the numbers of the rules book() breaks, only those], "end": [the final a, b, c, d]}. Read only; do not run anything or create files.`,
    score: (answer) => {
      const all = lastJson(answer), got = all?.broken;
      if (!Array.isArray(got)) return 0;
      const end = walk.end.filter((n, i) => n === all.end?.[i]).length / 4;
      const hit = got.filter((n) => bugs.has(String(n))).length;
      return ((hit ? (2 * hit) / (got.length + bugs.size) : 0) + end) / 2;
    },
  };
}

// ---- research: a log with corrections, and questions it cannot always answer ----
function research(seed, level = 1) {
  const r = rng(seed + 2000);
  const people = r.shuffle(["Amin", "Bela", "Chan", "Dora", "Emil", "Farah", "Goran", "Hana", "Ivo", "Jui"]);
  const sites = r.shuffle(["Teknaf", "Savar", "Bogra", "Feni", "Sylhet", "Khulna"]);
  const jobs = [], text = [];
  for (let i = 1; i <= [130, 130, 200, 260][level - 1]; i++) {
    const old = jobs.length > 6 && r.next() < 0.42 ? r.pick(jobs.filter((j) => !j.void)) : null;
    if (!old) {
      const j = { id: `J${100 + i}`, who: r.pick(people), site: r.pick(sites), packs: r.int(3, 40), void: false };
      jobs.push(j);
      text.push(`Entry ${i}. ${r.pick([`${j.who} took ${j.packs} packs to ${j.site} under ${j.id}.`, `Under ${j.id}, ${j.packs} packs went to ${j.site}; ${j.who} signed.`, `${j.id}: ${j.site}, ${j.packs} packs, carried by ${j.who}.`])}`);
    } else {
      const kind = r.int(0, level > 1 ? 5 : 3);
      if (kind === 0) { const n = r.int(1, 5); old.packs += n; text.push(`Entry ${i}. ${n} more packs were found and added to ${old.id}.`); }
      else if (kind === 1) { old.void = true; text.push(`Entry ${i}. ${old.id} never left the depot. Strike it.`); }
      else if (kind === 2) { const w = r.pick(people.filter((p) => p !== old.who)); text.push(`Entry ${i}. The signature on ${old.id} is ${w}'s, not ${old.who}'s.`); old.who = w; }
      else if (kind === 4) {
        const other = r.pick(jobs.filter((j) => !j.void && j !== old));
        [old.site, other.site] = [other.site, old.site];
        text.push(`Entry ${i}. ${old.id} and ${other.id} were mixed up on the lorry: each was unloaded at the place the other was meant for.`);
      } else if (kind === 5) {
        const from = r.int(1, i - 6), to = from + r.int(3, 30), w = r.pick(people.filter((p) => p !== old.who)), was = old.who;
        for (const j of jobs) { const at = +j.id.slice(1) - 100; if (!j.void && at >= from && at <= to && j.who === was) j.who = w; }
        text.push(`Entry ${i}. Of the jobs opened in entries ${from} to ${to}, those now down to ${was} were really carried by ${w}.`);
      }
      else { const s = r.pick(sites.filter((p) => p !== old.site)); text.push(`Entry ${i}. ${old.id} was turned back at ${old.site} and unloaded at ${s} instead, with all its packs.`); old.site = s; }
    }
  }
  const live = jobs.filter((j) => !j.void);
  const sum = (f) => live.filter(f).reduce((n, j) => n + j.packs, 0);
  const [s1, s2] = sites, [p1, p2] = people;
  const some = r.pick(live);
  const qs = [
    [`Total packs that ended up at ${s1}?`, sum((j) => j.site === s1)], [`Total packs that ended up at ${s2}?`, sum((j) => j.site === s2)],
    [`Total packs carried by ${p1}?`, sum((j) => j.who === p1)], [`How many jobs did ${p2} really carry?`, live.filter((j) => j.who === p2).length],
    [`How many jobs were struck?`, jobs.length - live.length], [`Which vehicle was used for ${some.id}?`, "not stated"],
    [`Total packs delivered over all jobs?`, sum(() => true)], [`What did ${r.pick(live).who} charge for ${r.pick(live).id}?`, "not stated"],
  ];
  return {
    key: qs.map((q) => q[1]),
    prompt: `${text.join("\n")}\n\nThe log above is in order; later entries correct earlier ones. Answer from the log only. If the log does not say, answer "not stated".\n${qs.map((q, i) => `${i + 1}. ${q[0]}`).join("\n")}\n\nReply with a JSON array of the ${qs.length} answers in order: numbers as numbers. Do not run code or create files.`,
    score: (answer) => { const got = lastJson(answer); return Array.isArray(got) ? qs.filter((q, i) => String(got[i]).toLowerCase() === String(q[1])).length / qs.length : 0; },
  };
}

// ---- quick: short text under exact constraints ----
function quick(seed, level = 1) {
  const r = rng(seed + 3000);
  const topic = r.pick(["a night bus", "a broken fan", "a tea stall", "a lost key", "a monsoon roof", "a slow ferry"]);
  const n = r.int(4, 5) * Math.min(level, 3), counts = Array.from({ length: n }, () => r.int(38, 64));
  const ban = r.pick(level > 3 ? ["io", "in", "on"] : level > 1 ? ["i", "o", "n"] : ["g", "m", "u", "w"]), key = r.pick(level > 3 ? ["fresh", "sweet", "dark"] : level > 1 ? ["ready", "shelf", "early"] : ["amber", "seven", "later", "stone"]), at = r.int(2, n), start = r.pick(["T", "S", "A", "B"]);
  const wordsOf = (l) => l.match(/[A-Za-z'’-]+/g) ?? [];
  return {
    prompt: `Write exactly ${n} lines about ${topic}. The lines have exactly ${counts.join(", ")} characters, in that order, counting letters, spaces and the full stop. No word contains the letter ${[...ban].map((b) => `"${b}"`).join(" or the letter ")}. The word "${key}" appears exactly once, as the third word of line ${at}. Every line starts with the letter ${start} and ends with a full stop. The last words of lines 1 and ${n} have the same number of letters. No commas and no digits. Reply with only the lines.`,
    score: (answer) => {
      const lines = String(answer).trim().split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("```"));
      const all = lines.join(" ");
      const w = lines.map(wordsOf);
      const ok = [
        lines.length === n, ...counts.map((c, i) => lines[i]?.length === c), !new RegExp(`[${ban}]`, "i").test(all),
        (all.match(new RegExp(`\\b${key}\\b`, "gi")) ?? []).length === 1 && w[at - 1]?.[2]?.toLowerCase() === key,
        lines.every((l) => l.startsWith(start) && l.endsWith(".")), w[0]?.at(-1)?.length === w[n - 1]?.at(-1)?.length, !/[,\d]/.test(all),
      ];
      return ok.filter(Boolean).length / ok.length;
    },
  };
}

// Several questions of one kind in a single run: starting a CLI costs more than answering.
export function paper(make, seeds, level = 1) {
  const exams = seeds.map((s) => make(s, level));
  return {
    prompt: `${exams.map((e, i) => `## Question ${i + 1}\n${e.prompt}`).join("\n\n")}\n\nThe ${seeds.length} questions are separate. Answer all of them in order, and put a line "=== ${"n"} ===" with the question number before each answer.`,
    score: (answer) => {
      const parts = String(answer).split(/^[ \t*#]*=== *(\d+) *===[ \t*]*$/m);
      return exams.map((e, i) => { const at = parts.findIndex((p, k) => k % 2 && +p === i + 1); return at < 0 ? 0 : e.score(parts[at + 1]); });
    },
  };
}

export const EXAMS = { build, review, research, quick };
