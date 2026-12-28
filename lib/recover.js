// One retry for failures a human doesn't need to fix. Always disclosed in the result.
export function recoveryFor(result, args, pick) {
  const error = String(result.error || "");
  if (result.worked) return null; // it may have edited files; running the job again could do them twice
  if (/\bmodel\b.*(not supported|not found|does not exist|unknown)|(invalid|unknown) model/i.test(error) && pick && pick !== args.model) {
    return { model: pick, reason: `${args.model ?? "the default model"} was rejected` };
  }
  if (args.effort && /reasoning|effort/i.test(error) && /unsupported|invalid|not supported/i.test(error)) {
    return { effort: undefined, reason: `effort ${args.effort} not supported` };
  }
  return null;
}

export function hintFor(error) {
  if (/usage limit|rate limit|429|quota/i.test(error)) return "Plan limit hit. Wait for the reset, or use another worker.";
  if (/401|unauthori[sz]ed|log ?in|auth/i.test(error)) return "The user must sign in: ask them to run `codex login` in their own terminal and finish in the browser. Confirm with `codex login status`, then retry.";
  if (/timed out|stopped before/i.test(error)) return "Resume with threadId to keep the work done so far, or split the task.";
  return undefined;
}
