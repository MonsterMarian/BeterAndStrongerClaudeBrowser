<p align="center"><img src="skills/browser-hands/extension/icons/icon128.png" width="96" height="96" alt="Claude Browser Hands"></p>

# never-give-up - Claude Browser Hands

A Claude Code plugin for one idea: **when Claude can't do something, it programs the tool it is missing and then uses it** - instead of saying "I can't" or handing the step back to you.

- **Skill `self-tooling`** - how to turn "no access" into a small script (TypeScript run directly by Node), prove it works, and keep reusable tools inside the plugin (`tools/`, private ones in `tools/local/`). Claude may also fix and extend the plugin itself.
- **Skill `browser-hands`** - ready-made hands for your real Chrome: a bridge extension and the `cdp.ts` CLI (below).
- **Hooks** - every time a tool fails with something that looks like missing access (`not connected`, `command not found`, `403`, `chrome://`, frozen tab, ...), Claude gets a reminder not to give up but to use these skills. When its final reply gives up ("I can't", "nelze", "you'll have to do it yourself"), the Stop hook asks it for one more attempt (once). A user's denial, a hook/policy block or a safety rule never triggers it.

## Install

Install from a **clone**, so Claude Code runs the plugin straight from that folder and Claude can add tools and change the plugin (and push the changes):

```powershell
git clone https://github.com/MonsterMarian/BeterAndStrongerClaudeBrowser
```
```powershell
claude plugin marketplace add ./BeterAndStrongerClaudeBrowser
```
```powershell
claude plugin install never-give-up@never-give-up
```

Edits in the clone take effect at the next session or after `/reload-plugins`. Read-only alternative (a copy that updates overwrite, so self-made tools don't last): `/plugin install never-give-up --marketplace MonsterMarian/BeterAndStrongerClaudeBrowser`. One session only: `claude --plugin-dir <clone>`.

Needs **Node 22.18+** (runs the `.ts` files directly, no build, no dependencies). For the browser part also:

1. In `chrome://extensions`: Developer mode, Load unpacked, select `skills/browser-hands/extension` (in the plugin folder or your clone). The id is fixed: `ahpnamikcofnoeieghfbngknbcojihol`.
2. That is all for `cdp.ts`, on any PC: it finds the folder Chrome loaded the extension from and drives Chrome through it (`chrome.debugger`), so Chrome never asks to Allow remote debugging. Only for reaching inside *other* extensions (`storage`, `set`, `logs`, `eval`, `uninstall`) enable remote debugging at `chrome://inspect/#remote-debugging` and click Allow once; `cdp.ts` keeps that connection.

In the Claude desktop app Claude uses its built-in browser pane first (no Chrome prompts) and reaches for your Chrome only for what needs it (extensions, `chrome://`, your Chrome sessions).

## Browser Hands

Gives Claude in Chrome the abilities it lacks: managing extensions, recovering stuck tabs, and reaching into extensions, pages and network traffic.

- **Bridge** - a small Chrome extension (`skills/browser-hands/extension`, source in `src/extension/*.ts`). Claude calls it from Claude in Chrome's `javascript_tool`.
- **`cdp.ts`** - a CLI that talks to your Chrome over the DevTools protocol. Works even when Claude in Chrome is stuck or disconnected. Self-made tools import its functions (`connect`, `evalPage`, `click`, `net`, ...).

## What it fixes

| Problem | Command |
|---|---|
| Extension code changed, needs a reload in chrome://extensions | bridge `reload` + `refresh` |
| "Browser extension is not connected" | `cdp.ts hands reload` (restarts Claude in Chrome) |
| "Renderer may be frozen" timeouts | bridge `recover`, `cdp.ts recover` |
| Tab outside Claude's tab group | bridge `tabs` + `adopt` |
| Upload button opens the OS file dialog | `cdp.ts upload` |
| Output redacted as `[BLOCKED: ...]` | `cdp.ts page` |
| Network of a logged-in page | `cdp.ts net` |
| What an extension saved or threw | `cdp.ts storage`, `set`, `logs`, `eval` |
| Remove an extension | `cdp.ts uninstall` (silent, no dialog) |

Bridge commands: `ping`, `list`, `get`, `enable`, `disable`, `reload`, `open`, `focus`, `tabs`, `refresh`, `recover`, `adopt`.

## How the bridge is called

Claude in Chrome cannot open `chrome://` or `chrome-extension://` pages, so Claude talks to the bridge from an ordinary page via `externally_connectable`:

```
Claude in Chrome -> javascript_tool on an allowed page
                 -> chrome.runtime.sendMessage("ahpnamikcofnoeieghfbngknbcojihol", { cmd, args })
                 -> bridge service worker -> chrome.management / chrome.tabs
```

Allowed pages:

- `http://localhost`, `http://127.0.0.1` - the dev app Claude already works on, no extra tab.
- `https://slashunderscore.com/#claude-hands` - the control tab otherwise. The site stays visible; the bridge adds a "Claude Browser Hands" badge.
- `https://example.com` - fallback.

The bridge updates itself: `reload` on its own id re-reads it from disk, no click in chrome://extensions.

## cdp.ts

Node 22.18+, no dependencies. Goes through the bridge extension (0.7.0+); remote debugging (`chrome://inspect/#remote-debugging`, Chrome 144+) only for calls inside other extensions, or when the bridge is missing.

```
node skills/browser-hands/cdp.ts hands <cmd> ['<json args>']    # any bridge command, without Claude in Chrome
node skills/browser-hands/cdp.ts storage <ext> [area] [key..]   # read chrome.storage of an extension
node skills/browser-hands/cdp.ts set <ext> <area> '<json>'      # write it
node skills/browser-hands/cdp.ts logs <ext> [seconds]           # console messages and uncaught errors
node skills/browser-hands/cdp.ts eval <ext> '<js>'              # run JS inside an extension
node skills/browser-hands/cdp.ts uninstall <ext>                # remove an extension silently
node skills/browser-hands/cdp.ts tabs                           # list page tabs
node skills/browser-hands/cdp.ts page <tab> '<js>'              # run JS in a page, unredacted output
node skills/browser-hands/cdp.ts net <tab> [s] [--reload] [--bodies=<regex>]
node skills/browser-hands/cdp.ts recover <tab>
node skills/browser-hands/cdp.ts upload <tab> <file..> [--click=<css>]
node skills/browser-hands/cdp.ts open <url>                          # new tab, no bridge/Claude in Chrome needed
node skills/browser-hands/cdp.ts shot <tab> <file.png>               # screenshot
node skills/browser-hands/cdp.ts hidden <url> / show <tab> / hide <tab>  # work in an off-screen window
node skills/browser-hands/cdp.ts type <tab> '<text>' [--into=<css>]  # trusted typing
```

Every call times out after 30 s (`HANDS_TIMEOUT`).

## Security

- The repo is public: self-made tools in `tools/` are committed and pushed, so anything personal or licensed belongs in `tools/local/` (gitignored). The skill tells Claude so.
- Only the allowed pages above can send commands. Whoever controls the scripts on slashunderscore.com can drive the bridge; to avoid that, fork and put your own domain into `manifest.json` (`externally_connectable`, `content_scripts`, `web_accessible_resources`).
- The bridge refuses to toggle itself, and toggles Claude in Chrome only with `force: true`.
- `cdp.ts` and the bridge pair through `pair.json` in the bridge folder (random port + secret, written by `cdp.ts serve`, gitignored). The bridge only accepts a process that proves it knows the secret, and that process only accepts the bridge's origin plus the secret - a web page cannot use the socket. Any program running as you can read the secret, as it could read your Chrome profile anyway.
- While remote debugging is on, any local program has full access to the browser. Turn it off when not needed.
- `cdp.ts page` and `net` bypass Claude in Chrome's redaction of tokens and cookies.
- The hooks only add text for Claude to read; they never run, allow or change a tool call. The `self-tooling` skill tells Claude to stop at your refusals, denied permissions and safety rules (credentials, payments, CAPTCHAs) and to ask before irreversible steps.

## Development

TypeScript everywhere, run directly by Node (type stripping): no build for the CLI, hooks and tests. Only the extension is built, because Chrome loads plain `.js`: edit `src/extension/*.ts`, run `npm run build`, commit the generated `.js`.

```
npm install          # TypeScript + types, only for the type check
npm run typecheck    # tsc: strict for the code, lenient for tests
npm test             # bridge logic on a mocked chrome API, build is fresh, hook rules + the hooks.json command
npm run test:e2e     # real headless Chrome: every bridge and cdp.ts command
```

Why TypeScript and not Rust: the extension must be JavaScript anyway, and `cdp.ts` is glue around JSON over a WebSocket and JS snippets evaluated in Chrome. Rust would add a compile step and a binary per platform without making that safer.

## Icon

Generated with Google Flow. `skills/browser-hands/extension/icons/make-icons.ps1 <source>` rebuilds the 16-128 px PNGs.

## License

MIT, see [LICENSE](LICENSE).

## Prior art

- [chrome-devtools-mcp](https://developer.chrome.com/docs/devtools/agents/extensions) `--categoryExtensions` - extension tools over CDP, needs its own Chrome instance.
- [paulirish hot-reload-chrome-ext](https://github.com/paulirish/dotfiles/blob/d27a39a78a36bc5548e320f9bcc064f13b3c0323/agents/skills/hot-reload-chrome-ext/SKILL.md) - restarting extensions via `management`.
- [open-claude-in-chrome](https://github.com/noemica-io/open-claude-in-chrome) - open reimplementation of Claude in Chrome.
