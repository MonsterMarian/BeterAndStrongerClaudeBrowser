---
name: self-tooling
description: Use when a step fails because Claude lacks access or a tool - no MCP tool or CLI for it, "not connected", "command not found", a blocked or chrome:// page, an API without a client, a dialog no tool can answer, output redacted as [BLOCKED] - or when about to tell the user "I can't" / "nelze" / "you'll have to do it yourself". Instead of giving up, program the missing tool, run it, and use it; keep the reusable ones in ~/.claude/self-tools. Not for steps the user refused or that safety rules forbid.
---

# Self-tooling: build the tool you are missing

A missing tool is a coding task, not a dead end. You can write and run code, so most "I can't" are really "nobody wrote this yet".

## 1. Is it really a missing capability?

Stop and tell the user instead - these are decisions, not gaps:

- the user said no, or denied the permission prompt; a hook or org policy blocked the call;
- safety rules: typing passwords/2FA/card numbers, payments or trades, CAPTCHAs, weakening security settings, someone else's private data;
- an irreversible step (delete, send, publish, buy) the user has not approved - build the tool, but ask before the final run.

Everything else ("not connected", no CLI, no API client, page blocked for the extension, file dialog, redacted output, unsupported format) is yours to solve.

## 2. Look before you build

1. `~/.claude/self-tools/` - tools you built earlier; `README.md` there says what each does.
2. Browser problems: skill **browser-hands** (`cdp.ts` + bridge extension) covers stuck/disconnected Claude in Chrome, chrome://extensions, frozen tabs, uploads, trusted clicks, unredacted page data, network capture.
3. What is installed: `where`/`which <cli>`, `npx --no-install`, the project's own scripts, MCP tools via ToolSearch.

## 3. Build the smallest thing that works

- **Language:** TypeScript run directly - `node tool.ts` (Node 22.18+ strips types, no build, no deps). Shell/PowerShell for OS glue. Standard library first; add a dependency only if the script would otherwise be large.
- **Where:** one-off -> the session's scratchpad. Reusable -> `~/.claude/self-tools/<verb-noun>.ts` with a 2-line header (what it does, usage) and a line in `~/.claude/self-tools/README.md`.
- **Browser building blocks:** import from browser-hands instead of re-implementing CDP:

  ```ts
  // ~/.claude/self-tools/read-tab-text.ts - print visible text of a tab. Usage: node read-tab-text.ts <tab url/title substring>
  // <plugin-root> = two folders above this SKILL.md; on Windows write it as a URL: file:///C:/Users/.../skills/browser-hands/cdp.ts
  import { connect, evalPage } from '<plugin-root>/skills/browser-hands/cdp.ts';
  const c = await connect();
  try { console.log(await evalPage(c, process.argv[2], 'document.body.innerText')); } finally { c.close(); }
  ```

  Also exported: `tabs`, `click` (trusted click, `text=`), `upload`, `net`, `recover`, `hands` (bridge commands), `evaluate`/`getStorage`/`setStorage` (inside an extension).
- **New chrome.\* power** (something only an extension may do): in a clone of this plugin's repo, add a command to `src/extension/background.ts` (+ permission in `manifest.json` if needed), `npm run build`, then self-reload the bridge (`hands reload` on its own id - see browser-hands).
- **Secrets:** read them from env or the user's existing config at runtime; never write them into the tool or print them.

## 4. Prove it, then use it

Run it on the real target and check the effect actually happened (the page changed, the file exists, the API answered) - exit code 0 is not proof. On failure read the error and iterate; after ~3 different failed approaches, stop and report what you tried.

## 5. Tell the user

One line: what you built, where it lives, what it did. Reusable tools stay for next time.
