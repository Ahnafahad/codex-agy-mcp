// Live facts from public vendor pages, cached on disk. A stale copy is served at once and
// refreshed in the background, so the network never slows a run down and being offline is
// fine. Set DELEGATE_OFFLINE=1 to disable all fetching. Nothing about the user is sent.
// This file is identical in codex-mcp and agy-mcp.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HOUR = 3600e3;

const fileFor = (dir, key) => join(dir, "cache", `${key.replace(/[^\w.-]/g, "_")}.json`);

export function store(dir, key, value) {
  const file = fileFor(dir, key);
  mkdirSync(join(dir, "cache"), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`; // parallel runs may store at once
  writeFileSync(tmp, JSON.stringify({ at: Date.now(), value }));
  renameSync(tmp, file);
  return value;
}

export async function cached(dir, key, ttlMs, load) {
  const file = fileFor(dir, key);
  let hit = null;
  try {
    if (existsSync(file)) hit = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // unreadable cache: reload
  }
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const refresh = (async () => store(dir, key, await load()))().catch(() => null);
  return hit ? hit.value : refresh;
}

async function get(url) {
  if (process.env.DELEGATE_OFFLINE) throw new Error("offline");
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.text();
}

// Notes the time a model first shows up in the CLI's catalog. Models present at install get
// no date, because when they arrived is unknown.
export function markSeen(dir, models) {
  const file = join(dir, "seen.json");
  let seen = null;
  try {
    seen = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // first run
  }
  const fresh = models.filter((m) => seen?.[m.slug] === undefined);
  if (fresh.length) {
    const now = seen ? new Date().toISOString() : null;
    seen = { ...seen, ...Object.fromEntries(fresh.map((m) => [m.slug, now])) };
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify(seen));
  }
  return models.map((m) => (seen?.[m.slug] ? { ...m, seen: seen[m.slug] } : m));
}

// {slug: {price, inPrice, cachePrice, released, description}} from the models.dev feed.
// On a slug clash the first provider listed wins.
export async function modelFacts(dir, ...providers) {
  const facts = await cached(dir, "facts", 24 * HOUR, async () => {
    const all = JSON.parse(await get("https://models.dev/api.json"));
    return Object.fromEntries(
      providers.reverse().flatMap((p) => Object.values(all[p]?.models ?? {})).map((m) => [
        m.id,
        { price: m.cost?.output, inPrice: m.cost?.input, cachePrice: m.cost?.cache_read, released: m.release_date, description: m.description },
      ])
    );
  });
  return facts ?? {};
}

// Boils a vendor's prompting page down to "Heading: first sentence" lines. No model is
// involved, so it costs no quota and can't be talked into anything by the page.
export function extractRules(markdown, max = 900) {
  const lines = (markdown || "").replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, "").split(/\r?\n/);
  const heads = lines.flatMap((l, i) => (/^#{2,4} .*prompt\w* .*(practice|principle|guid)/i.test(l) ? [i] : []));
  // Several headings can match; use the first that really lists rules.
  for (const start of heads) {
    const rules = rulesIn(lines, start, max);
    if (rules) return rules;
  }
  return null;
}

function rulesIn(lines, start, max) {
  const level = lines[start].match(/^#+/)[0].length;
  const len = lines.slice(start + 1).findIndex((l) => (l.match(/^#+(?= )/)?.[0].length ?? 9) <= level);
  const section = lines.slice(start + 1, len < 0 ? undefined : start + 1 + len).join("\n");
  const bullets = section.split(/^[*-] +(?=\*\*)/m).slice(1);
  // Google uses bold bullets, OpenAI uses sub-headings.
  const items = bullets.length ? bullets : section.split(/^#{3,5} /m).slice(1).map((s) => s.replace(/\n+/, ": "));
  const rules = items.map((item) => {
    const flat = item.replace(/\{#.*?\}|\*\*|<[^>]+>|^#+.*$/gm, "").replace(/\]\([^)]*\)|\[/g, "").replace(/\s+/g, " ").trim();
    return `- ${flat.match(/^.*?[.!?](?= [A-Z]|$)/)?.[0] ?? flat.slice(0, 160)}`;
  });
  let out = "";
  for (const r of rules) {
    if (out.length + r.length > max) break;
    out += `${r}\n`;
  }
  return out.trim() || null;
}

// The prompting sections of the first page that has any, in full, for lib/study.js to read.
export async function guideText(urls, max = 16_000) {
  for (const url of urls) {
    const lines = ((await get(url).catch(() => null)) ?? "").split(/\r?\n/);
    let depth = 0, fence = false;
    const kept = lines.filter((l) => {
      if (/^\s*(```|~~~)/.test(l)) fence = !fence;
      const level = fence ? 0 : l.match(/^#+(?= )/)?.[0].length ?? 0;
      if (level && depth && level <= depth) depth = 0;
      if (level > 1 && !depth && /prompt\w* .*(practice|principle|strateg)|agentic|reasoning and planning|constraints/i.test(l)) depth = level;
      return depth > 0;
    });
    if (kept.length > 5) return { url, text: kept.join("\n").replace(/<a id=[^>]*><\/a>\n?/g, "").slice(0, max) };
  }
  return null;
}

// First page in `urls` that has a prompting section wins; checked weekly.
export function vendorGuide(dir, key, urls) {
  return cached(dir, `guide-${key}`, 7 * 24 * HOUR, async () => {
    for (const url of urls) {
      const rules = extractRules(await get(url));
      if (rules) return { url, rules };
    }
    return null;
  });
}
