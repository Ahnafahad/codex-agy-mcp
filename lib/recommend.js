// Picks from the LIVE catalog by OpenAI's own priority order and the
// descriptions they ship with each model, so new releases are picked up
// with no code change.
const ROLE = {
  balanced: null, // OpenAI's priority-1 model
  frontier: /frontier|most demanding|hardest/i,
  fast: /fast|affordable|efficient/i,
};

export function recommendModel(models, taskType = "balanced") {
  const sorted = [...models].sort((a, b) => a.priority - b.priority);
  const re = ROLE[taskType];
  const pick = (re && sorted.find((m) => re.test(m.description || ""))) || sorted[0] || null;
  const effort = { fast: "low", balanced: pick?.defaultEffort, frontier: "high" }[taskType];
  return {
    recommended: pick?.slug ?? null,
    effort: pick?.efforts.includes(effort) ? effort : pick?.defaultEffort ?? null,
    why: pick ? `${pick.name}: ${pick.description}` : "Catalog is empty.",
    fellBackToDefault: Boolean(re && pick && !re.test(pick.description || "")),
  };
}

// One retry for failures a human doesn't need to fix.
export function recoveryFor(result, args, models) {
  const err = String(result.error || "");
  if (/not supported|model.*(not found|does not exist|unknown)|invalid model/i.test(err)) {
    const { recommended } = recommendModel(models);
    if (recommended && recommended !== args.model) {
      return { model: recommended, reason: `model "${args.model ?? "(config default)"}" was rejected` };
    }
  }
  if (args.effort && /reasoning|effort/i.test(err) && /unsupported|invalid|not supported/i.test(err)) {
    return { effort: undefined, reason: `effort "${args.effort}" not supported by this model; used its default` };
  }
  return null;
}

export function hintFor(err) {
  if (/401|unauthori[sz]ed|log ?in|auth/i.test(err)) return "Run `codex login` in a terminal.";
  if (/usage limit|rate limit|429|quota/i.test(err)) return "ChatGPT plan usage limit hit: wait for the reset or try a 'fast' model.";
  if (/timed out/i.test(err)) return "Raise timeoutSeconds, lower effort, or split the task.";
  return undefined;
}
