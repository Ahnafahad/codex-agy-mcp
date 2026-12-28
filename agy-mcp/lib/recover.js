// What to do about a failed run. `model` = retry on another model; `resume` = continue the
// same conversation once, keeping the work already done. Always disclosed in the result.
export function recoveryFor(result, args, pick) {
  const error = String(result.error || "");
  if (/not recognized|unknown model|invalid model/i.test(error) && pick && pick !== args.model) {
    return { model: pick, reason: `${args.model ?? "the default model"} is not in the live catalog` };
  }
  if (result.conversation_id && /stream was interrupted|output token limit/i.test(error)) {
    return { resume: true, reason: /token limit/i.test(error) ? "answer was cut off" : "stream was interrupted" };
  }
  return null;
}

export function hintFor(error) {
  if (/quota|resource.?exhausted|rate.?limit|429/i.test(error)) return "Plan quota is spent. agy_check_quota shows the reset time.";
  if (/print timeout/i.test(error)) return "Resume with conversationId to keep the work done so far, or split the task.";
  if (/unknown agent/i.test(error)) return "Call agy_list_agents for valid names.";
  if (/location is not supported/i.test(error)) return "Google refused this network's region; retrying won't help.";
  if (/auth|log ?in|sign.?in|expired/i.test(error)) return "The user must sign in: ask them to run `agy login` in their own terminal and finish in the browser. Confirm with `agy login --status`, then retry.";
  return undefined;
}
