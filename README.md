# codex-mcp and agy-mcp

Two servers that let Claude Code hand work to other AI tools on plans you already have, not a per-token API bill. Install either one, or both.

| Server | Hands work to | You sign in with | Good for |
|---|---|---|---|
| [codex-mcp](codex-mcp/README.md) | OpenAI's Codex CLI | ChatGPT account | Writing, fixing and reviewing code |
| [agy-mcp](agy-mcp/README.md) | Google's Antigravity CLI (Gemini) | Google account | Video, audio, images, very long documents |

You say what you want done. The server picks the model from live data, adds the standing rules, runs the job, and returns the answer with a one-line footer. Replaying 528 real calls, version 2 returned 69% less text to Claude than version 1; how that was measured is in each README.

## Setup

You don't need Codex or Antigravity installed or signed in yet; the guide covers both. Paste this into Claude Code:

> Set up https://github.com/Ahnafahad/codex-agy-mcp for me. Ask whether I want Codex, Gemini or both, then follow the Setup section in codex-mcp/README.md, agy-mcp/README.md or both. Check each step before the next, and guide me through anything I have to do myself.

Claude: clone the repo once, finish steps 1 to 4 for every server the user chose, then have them restart Claude Code once.

Not affiliated with Anthropic, OpenAI or Google. MIT.
