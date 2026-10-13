import { recommendModel } from "./recommend.js";

// Rewrites a failed run into one retry when the failure is recoverable without
// a human: a model slug that no longer exists, or a model whose quota is spent.
// Gemini slugs bake the effort tier into the name, so a substitute must carry
// the requested tier in its slug and the separate effort flag must be dropped.
export function recoveryFor(result, args, models) {
  const err = String(result.error || "");
  if (args.model && args.effort && /conflicts with --effort/i.test(err)) {
    return { model: args.model, effort: undefined, reason: "slug already encodes an effort tier; dropped --effort" };
  }
  if (args.model && /not recognized|unknown model|invalid model/i.test(err)) {
    const pick = recommendModel(models, "balanced").recommended;
    const tiered = args.effort && pick?.replace(/-(low|medium|high)$/, `-${args.effort}`);
    const model = models.some((m) => m.slug === tiered) ? tiered : pick;
    if (model && model !== args.model) {
      return { model, effort: undefined, reason: `model "${args.model}" is not in the live catalog` };
    }
  }
  if (/quota|resource.?exhausted|rate.?limit|429/i.test(err)) {
    const family = (s) => (s || "").split("-")[0];
    const current = family(args.model || recommendModel(models, "balanced").recommended);
    const other = models.find((m) => family(m.slug) !== current);
    if (other) return { model: other.slug, reason: `quota exhausted for ${current} models; switched model family` };
  }
  return null;
}

export function hintFor(err) {
  if (/auth|log ?in|sign.?in|expired/i.test(err)) return "Run `agy` once interactively in a terminal to sign in again.";
  if (/unknown agent/i.test(err)) return "Call agy_list_agents for valid names.";
  if (/ENAMETOOLONG|too long/i.test(err)) return "Prompt too long for the command line: write the material to a file and point the prompt at that path (set workingDirectory).";
  return undefined;
}
