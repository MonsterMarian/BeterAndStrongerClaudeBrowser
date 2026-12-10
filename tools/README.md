# Tools Claude built for itself

Part of the `never-give-up` plugin. When Claude lacks a tool, it writes one here (skill `self-tooling`), proves it works, and reuses it next time. The hook lists this folder in every "don't give up" reminder.

- `tools/<verb-noun>.ts` - public, committed to this repo. Nothing personal, licensed or secret.
- `tools/local/` - private tools (gitignored): personal data, paths, licensed code, anything that must not be public.
- Run: `node tools/<name>.ts ...` (Node 22.18+, no build). Browser tools import from `../skills/browser-hands/cdp.ts`.
- Header: the first two comment lines say what the tool does and how to call it.
- Non-trivial logic gets `tools/<name>.test.ts` (picked up by `npm test`).
- Claude may change any tool here, and the rest of the plugin: after a change `npm run typecheck && npm test`, commit, push, `/reload-plugins`.

| Tool | What it does |
|---|---|
| `save-secret.ts` | Reads a secret (API key, token) from a browser tab via CDP and writes it into a config file in place of a placeholder inside a given block (e.g. `--after='id: groq'`), printing only `prefix…last4`. |
| `web.ts` | Drives a tab (also the hidden window) with DOM events and masks long tokens in all output: `read` (url, dialog, body, controls), `press` (button by text, pointer events for Radix/Base UI), `fill` (native setter for React), `copy` (catches what a Copy-key button writes to the clipboard into `window.__copied` for `save-secret.ts`), `google` (pick account / press Continue on consent). |
| `fetch-file.ts` | Downloads a file through the user's real Chrome (hidden off-screen tab, their cookies; passes bot checks that a normal visit passes, e.g. Wiley/Cloudflare, EUR-Lex WAF) and writes it to disk in base64 chunks; `--expect=%PDF` refuses HTML error pages. |
