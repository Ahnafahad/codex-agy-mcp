Send the job; the server does the rest.
- One scoped job per run, self-contained. Vague goals fan out into subagents and burn quota.
- Long material first, the instruction last. Name files instead of pasting them and set workingDirectory.
- State the exact output format and length, or pass jsonSchema for anything you parse. Add one or two examples when format matters.
- Leave out standing rules (verify, stay in scope, cite, be brief): they are added per `task`.
- Don't ask for step-by-step reasoning. Follow up with conversationId and only the change.
- Headless runs can't approve shell commands or writes outside the workspace. Use mode "accept-edits" for edits; dangerouslySkipPermissions needs the user's sign-off.
