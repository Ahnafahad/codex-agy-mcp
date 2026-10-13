/**
 * Picks the best model slug for a task category from a LIVE model list
 * (never hardcoded), so recommendations automatically track whatever
 * Google has shipped most recently — no stale model names to maintain.
 */

const GEMINI_FLASH_RE = /^gemini-(\d+(?:\.\d+)?)-flash-(high|medium|low)$/;
const GEMINI_PRO_RE = /^gemini-(\d+(?:\.\d+)?)-pro-(high|medium|low)$/;
const CLAUDE_RE = /^claude-(sonnet|opus)-(\d+(?:-\d+)?)/;
const GPT_RE = /^gpt-oss-(\d+)b-(high|medium|low)$/;

function parseCatalog(models) {
  const flash = [];
  const pro = [];
  const claude = [];
  const gpt = [];
  for (const m of models) {
    const slug = m.slug;
    let match;
    if ((match = GEMINI_FLASH_RE.exec(slug))) {
      flash.push({ slug, version: parseFloat(match[1]), tier: match[2] });
    } else if ((match = GEMINI_PRO_RE.exec(slug))) {
      pro.push({ slug, version: parseFloat(match[1]), tier: match[2] });
    } else if ((match = CLAUDE_RE.exec(slug))) {
      claude.push({ slug, kind: match[1], version: match[2] });
    } else if ((match = GPT_RE.exec(slug))) {
      gpt.push({ slug, size: parseInt(match[1], 10), tier: match[2] });
    }
  }
  return { flash, pro, claude, gpt };
}

function latestByVersion(list) {
  return [...list].sort((a, b) => b.version - a.version);
}

function pickTier(candidates, preferredTiers) {
  for (const tier of preferredTiers) {
    const hit = candidates.find((c) => c.tier === tier);
    if (hit) return hit;
  }
  return candidates[0];
}

export function recommendModel(models, taskType) {
  const { flash, pro, claude, gpt } = parseCatalog(models);
  const latestFlash = latestByVersion(flash);
  const latestPro = latestByVersion(pro);
  const topFlashVersion = latestFlash[0]?.version;
  const topProVersion = latestPro[0]?.version;
  const newestFlash = latestFlash.filter((m) => m.version === topFlashVersion);
  const newestPro = latestPro.filter((m) => m.version === topProVersion);

  const reasoningNotes = [];
  let pick = null;

  switch (taskType) {
    case "bulk-cheap": {
      pick = pickTier(newestFlash, ["low", "medium", "high"]);
      reasoningNotes.push("Newest Flash generation, lowest effort tier available: cheapest quota draw for high-volume/simple work.");
      break;
    }
    case "balanced": {
      pick = pickTier(newestFlash, ["medium", "high", "low"]);
      reasoningNotes.push("Newest Flash generation, medium effort: good default for most delegated tasks.");
      break;
    }
    case "hard-reasoning": {
      if (newestPro.length) {
        pick = pickTier(newestPro, ["high", "low", "medium"]);
        reasoningNotes.push("Newest Pro generation, highest effort tier: best available reasoning depth.");
      } else {
        pick = pickTier(newestFlash, ["high", "medium", "low"]);
        reasoningNotes.push("No Pro model in the current catalog (plan-dependent) — falling back to newest Flash at highest effort.");
      }
      break;
    }
    case "multimodal": {
      pick = newestPro[0] || newestFlash[0];
      reasoningNotes.push("Multimodal (image/video/document) work: preferring the newest Pro model for capability; Flash as fallback.");
      break;
    }
    case "third-party": {
      const opus = claude.find((c) => c.kind === "opus");
      const sonnet = claude.find((c) => c.kind === "sonnet");
      pick = opus || sonnet || gpt[0];
      if (pick) {
        reasoningNotes.push("Third-party model requested — only available on the Ultra plan tier; picked the strongest one present in the live catalog.");
      } else {
        reasoningNotes.push("No third-party (Claude/GPT) models present in the current catalog — likely not on the Ultra plan.");
      }
      break;
    }
    default: {
      pick = pickTier(newestFlash, ["medium", "high", "low"]);
      reasoningNotes.push("Unrecognized taskType — defaulted to newest Flash, medium effort.");
    }
  }

  return {
    recommended: pick ? pick.slug : null,
    reasoning: reasoningNotes.join(" "),
    catalogSnapshot: {
      newestFlashVersion: topFlashVersion ?? null,
      newestProVersion: topProVersion ?? null,
      claudeAvailable: claude.length > 0,
      gptAvailable: gpt.length > 0,
    },
  };
}
