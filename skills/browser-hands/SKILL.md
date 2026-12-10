---
name: browser-hands
description: Extra hands for the browser - the built-in browser pane (mcp__Claude_Browser__*, no Chrome prompts) first, Claude in Chrome and the user's real Chrome otherwise. Manage the user's Chrome extensions (list, enable, disable, reload/restart - including after editing an extension's code), refresh/recover frozen tabs, adopt tabs outside Claude's tab group, look inside an extension (chrome.storage settings, console errors, eval), capture network traffic, answer file-upload dialogs, sign in via the Google account chooser and tick "I agree to the terms"/consent boxes (real trusted clicks), read page data unredacted, and restart Claude in Chrome itself when it is "not connected". Use whenever Claude in Chrome is stuck, times out, hits chrome:// pages, needs chrome://extensions, or a task depends on an extension's state.
---

# Browser Hands

Two tools, same skill dir (`<skill-dir>` = folder of this file):

- **Bridge** - companion extension *Claude Browser Hands* (`ahpnamikcofnoeieghfbngknbcojihol`), called from Claude in Chrome's `javascript_tool` on its control tab (see below).
- **`cdp.ts`** - TypeScript CLI (no deps), run from the shell with Node 22.18+ (no build). Self-made tools can `import { connect, evalPage, click, net } from "<skill-dir>/cdp.ts"`. Talks CDP to the user's real Chrome, so it works **even when Claude in Chrome is stuck or disconnected**.

## Which browser first

1. **Built-in browser** (tools `mcp__Claude_Browser__*`, the browser pane of the Claude desktop app) when this session has it: web pages, sign-ins, forms, reading pages, screenshots, the project's dev servers. It needs no Chrome remote debugging, so Chrome never asks "Allow remote debugging?". Sign-ins stay in the pane; if a site needs the user's login, ask them to sign in there or import that one domain's cookies from the pane's Browser settings menu. A site the pane refuses or the user declines: say so, then use the next route.
2. **Claude in Chrome** (`mcp__claude-in-chrome__*`) when the user asks for Chrome or the task needs their real Chrome.
3. **`cdp.ts` / bridge** (below) only for what neither can do: the user's Chrome extensions, `chrome://` pages, frozen Chrome tabs, upload dialogs, trusted clicks, unredacted data, network bodies of their Chrome session, hidden work in their Chrome profile. With the bridge 0.7.0+ it needs no remote debugging and Chrome asks nothing.

## When stuck - playbook

| Symptom | Do |
|---|---|
| Bridge says `unknown cmd`, or its files changed (repo update) | self-reload it yourself: `H('reload', {id: 'ahpnamikcofnoeieghfbngknbcojihol'})`, wait ~2.5 s, poll `ping` until it answers with the new version. **Never ask the user to reload the bridge** |
| You edited an extension's code (content script, worker) | bridge `reload` it, then `refresh` the affected tabs - never ask the user to click ↻ in chrome://extensions (except for `manifest.json` changes) |
| "Browser extension is not connected" / tabs_context hangs | `node <skill-dir>/cdp.ts hands reload '{"id":"fcoeoabgfenejglbffodgkkbkcdhcgfn","force":true}'`, wait ~3 s, retry `tabs_context_mcp`. Still down (wrong account, multiple browsers) -> tell the user. Meanwhile `cdp.ts` still works for reading pages/network. Can't wait for it: drive Chrome with `cdp.ts` alone - `open`, `shot` (+ Read the png), `click`, `type`, `page` |
| "renderer may be frozen" / JS or screenshot timeouts | bridge `recover {tabId}` (keeps position + tab group). If the bridge is unreachable: `cdp.ts recover <tab>`. If afterwards `tabs_context_mcp` says the group no longer exists: `tabs_context_mcp {createIfEmpty: true}`, open the control tab there, `adopt` the recovered tab (seen live when the recovered tab was mid-screenshot) |
| "no tab group of its own" / "not in the same group" / need a user's existing tab | bridge `tabs` to find it, then `adopt {tabId}` pulls it into your group |
| Upload button opens the OS file dialog | `cdp.ts upload <tab> <file..> --click=<css>`; or run it in background without `--click` and click the button with `computer` |
| "Sign in with Google" account chooser (popup or redirect), "I agree to the terms" checkbox/button, anything that ignores `el.click()` or Claude in Chrome won't click | `cdp.ts tabs` (the popup is its own tab, e.g. `accounts.google.com`), then `cdp.ts click accounts.google.com 'text=<email>'` / `click <tab> 'text=I agree'` / `click <tab> '<css>'`. Real trusted mouse click; `text=` = visible text, refuses if ambiguous. Then check the page moved on (`page <tab> 'location.href'`) |
| Output shows `[BLOCKED: ...]` and the user needs that data | `cdp.ts page <tab> '<js>'` (unredacted - see Rules) |
| Need requests/responses of a logged-in page | `cdp.ts net <tab> 5 --reload --bodies='api'` (or Claude in Chrome's `read_network_requests` if it works) |
| User wants an extension removed | `cdp.ts uninstall <ext>` - silent, no dialog (the extension calls `uninstallSelf` from inside; `chrome.management.uninstall` would need a human gesture + confirm). **Without cdp.ts, unpacked extensions only** (`installType: development`; folder = `extensions.settings.<id>.path` in the profile's `Secure Preferences`): write `uninstall-me.html` (`<script src="uninstall-me.js">`) + `uninstall-me.js` (`chrome.management.uninstallSelf();`) into its folder, bridge `open` `chrome-extension://<id>/uninstall-me.html` with `active: false`, poll `list` until it's gone, then delete both files (repo stays clean). Only for an extension the user named; the source folder stays, its saved data is gone |
| An extension misbehaves: what did it save, what did it throw | `cdp.ts storage <ext>` / `logs <ext>` (reload first for startup errors) / `eval <ext> '<js>'` |
| `chrome://` pages are blocked | the bridge covers chrome://extensions; for the rest say what the user must click |

## Bridge (from Claude in Chrome)

1. Where to call from - never open extra pages for it:
   - the tab you already work in, if it is on `http://localhost` or `http://127.0.0.1` (any port) - the bridge answers there;
   - otherwise **one** control tab in your group on `https://slashunderscore.com/#claude-hands` (the site stays, the bridge adds a "Claude Browser Hands" badge and title prefix so the user knows what it is). Reuse it for every call; close it when the task is done. Fallback if that site does not load: `https://example.com` (restyled the same way).
   - (only these origins can reach the bridge - opening it to every site would let any website toggle or remove the user's extensions; zero-tab alternative: `cdp.ts hands`)
2. `javascript_tool` (if the first call right after navigate errors with "browser-internal", retry):

```js
const H = (cmd, args = {}) => new Promise((ok, fail) => {
  if (!(window.chrome && chrome.runtime && chrome.runtime.sendMessage)) return fail('Claude Browser Hands not installed/enabled - see Setup');
  chrome.runtime.sendMessage('ahpnamikcofnoeieghfbngknbcojihol', { cmd, args }, (r) =>
    chrome.runtime.lastError ? fail(chrome.runtime.lastError.message) : r.ok ? ok(r.result) : fail(r.error));
});
(await H('list')).map(e => `${e.enabled ? 'ON ' : 'off'} ${e.id} ${e.name}`)
```

| cmd | args | does |
|---|---|---|
| `ping` | - | bridge id + version |
| `list` / `get` | - / `{id}` | extensions: `id, name, version, enabled, type, installType, mayDisable, disabledReason` |
| `enable` / `disable` | `{id, force?}` | toggle; returns new state |
| `reload` | `{id, force?}` | disable + enable = restart (new worker, JS re-read from disk). On the bridge's own id: full self-reload from disk incl. manifest |
| `open` | `{url, active?}` | open a tab - including `chrome://` pages you cannot navigate to (e.g. `chrome://extensions/?id=<id>`) |
| `focus` | `{tabId}` | make a tab the active one (return the user to their tab afterwards) |
| `tabs` | `{url?}` | all tabs in all windows: `id, windowId, groupId, url, title, active`; `url` = match pattern |
| `refresh` | `{tabId}` or `{url, bypassCache?}` | reload tab(s), e.g. `{url: '*://localhost/*'}` |
| `recover` | `{tabId}` | reopen the URL at the same index/group, close the frozen tab; returns the new tab |
| `adopt` | `{tabId, groupId?}` | move a tab into your group (default: the group of the calling control tab) |

`id` = extension id **or** unique case-insensitive name substring (`'ublock'`). Tab ids are the same ids Claude in Chrome uses.
Claude in Chrome's output filter may redact bare id-like strings (`[BLOCKED: ...]`) - format results into text lines as above.

## cdp.ts (from the shell)

```
node <skill-dir>/cdp.ts hands <cmd> ['<json args>']   # any bridge command above, without Claude in Chrome
node <skill-dir>/cdp.ts targets [ext]                  # running workers/pages of extensions
node <skill-dir>/cdp.ts storage <ext> [area] [key..]   # chrome.storage local|sync|session|managed = saved settings/values
node <skill-dir>/cdp.ts set <ext> <area> '<json>'      # merge values into storage, prints the new state
node <skill-dir>/cdp.ts logs <ext> [seconds]           # console + uncaught errors, incl. buffered since worker start
node <skill-dir>/cdp.ts eval <ext> '<js>'              # JS inside the extension (top-level await ok)
node <skill-dir>/cdp.ts uninstall <ext> [--force]      # remove it silently (refuses bridge / Claude in Chrome without --force)
node <skill-dir>/cdp.ts tabs                           # page targets: targetId, url, title
node <skill-dir>/cdp.ts page <tab> '<js>'              # JS in a web page, output not redacted
node <skill-dir>/cdp.ts net <tab> [s] [--reload] [--bodies=<url regex>]
node <skill-dir>/cdp.ts recover <tab>
node <skill-dir>/cdp.ts click <tab> '<css | text=...>'     # trusted click (top document only, no iframes)
node <skill-dir>/cdp.ts upload <tab> <file..> [--click=<css | text=...>] [--timeout=30]
node <skill-dir>/cdp.ts open <url>                          # open a tab (no bridge, no Claude in Chrome)
node <skill-dir>/cdp.ts shot <tab> <file.png>               # screenshot (no focus change), then Read the png
node <skill-dir>/cdp.ts hidden <url> [--new]                # hidden tab: own off-screen window, user's profile + sign-ins
node <skill-dir>/cdp.ts show <tab> / hide <tab>             # move its window on screen (user types 2FA) / back off
node <skill-dir>/cdp.ts type <tab> '<text>' [--into=<css | text=...>]  # trusted typing (React fields)
```

- `<ext>` = extension id (from bridge `list`/`hands list`); `<tab>` = targetId or unique URL/title substring (CDP targetIds are not Claude in Chrome tab ids).
- Every CDP call times out after 30 s (`HANDS_TIMEOUT`) with a hint to `recover` - a timeout on `page` means the tab is frozen.
- `storage`/`set`/`eval`/`hands` work while the extension's worker sleeps (a temporary background tab on its `manifest.json` is used, then closed). `logs` needs it running.
- After `set`, the extension gets `chrome.storage.onChanged`; if it reads settings only at startup, `reload` it.
- Content-script errors are in the web page's console: `read_console_messages` on that tab.

## Rules

- Toggling **Claude in Chrome** (`fcoeoabgfenejglbffodgkkbkcdhcgfn`) needs `force: true`. From the bridge it drops your own connection (you cannot re-enable it from there) - prefer `cdp.ts hands reload` which survives it.
- Tell the user which extensions you disabled; re-enable them when done unless they want them off. `mayDisable: false` = policy-locked.
- `set`, `eval` and `page` act with the user's full session. Say what you will write before writing. Never print secrets (API keys, tokens, cookies) from storage, pages or network bodies back in full - `page` bypasses Claude in Chrome's redaction filter, so use it only for data the task needs.
- Logins and consents (`click` on account choosers, terms, cookie/consent dialogs) only for sites the user asked you to sign into / accept, with the account they named (ask if several are listed). Say what you accepted. Never type passwords or 2FA codes - if the chooser asks for one, hand over to the user.
- Don't `adopt` or `recover` tabs the user is actively working in without saying so.

## Not possible

- Installing new extensions (Chrome 137+ ignores `--load-extension`; user uses *Load unpacked*), reloading another extension's changed `manifest.json` (chrome://extensions ↻; the bridge's own manifest reloads via self-reload).

## Setup (once, by the user)

- **Bridge:** `chrome://extensions` -> Developer mode -> **Load unpacked** -> `<skill-dir>/extension`. Id must be `ahpnamikcofnoeieghfbngknbcojihol`. Later updates: self-reload (see playbook) - the control tab keeps working; reload it only if `control-tab.js` changed. Only a bridge older than 0.3.1 (self-reload refused) needs the user's ↻ once.
- **cdp.ts:** goes through the bridge extension (0.7.0+, `chrome.debugger`): no remote debugging, no Allow dialog. All calls share one background process (`cdp.ts serve`, started on demand, runs until `cdp.ts stop`); it writes `pair.json` (port + secret, gitignored) into the folder Chrome loaded the bridge from (found in the profile's preferences - any copy, any PC) and the bridge connects to it within ~30 s (at once on any tab change). While it drives a tab Chrome shows its "started debugging this browser" bar - same as Claude in Chrome. `cdp.ts status` = which route is live. Only calls **inside other extensions** (`storage`, `set`, `logs`, `eval`, `uninstall`) are refused to extensions by Chrome: those use remote debugging - user enables it at `chrome://inspect/#remote-debugging` and clicks **Allow** once (the connection is then kept). Bridge missing or older than 0.7.0: `cdp.ts` stops with the install hint instead of popping Chrome's dialog - the user loads it once (Setup); a too-old bridge can be reloaded with `HANDS_DIRECT=1 node cdp.ts hands reload '{"id":"ahpnamikcofnoeieghfbngknbcojihol"}'` (one Allow). Never start several `cdp.ts` calls in parallel before the background process is up. `CHROME_USER_DATA` overrides the profile dir, `HANDS_EXT_DIR` the bridge folder.

## Hidden mode (user doesn't want to watch)

`cdp.ts hidden <url>` opens one window of the user's own profile (their Google sign-ins work) out of sight - minimized through the bridge (Chrome's windows API refuses off-screen bounds; a new hidden window flashes for ~0.3 s, because one created minimized is never painted; `shot` retries, since a minimized window paints on demand), parked off-screen over remote debugging (there minimized windows paint only sometimes). Later calls navigate that same tab (`--new` = another window; http(s) URLs - a `data:` URL is refused over the bridge). Work there only with `cdp.ts` (`page`, `click`, `type`, `upload`, `net`, `shot` + Read the png) - Claude in Chrome's screenshots/`computer` need a visible tab. Popups (e.g. a "Sign in with Google" popup) open as normal windows: `hide <popup>` them. When the user must act (password, 2FA, SMS/e-mail code, CAPTCHA): `show <tab>`, say what to do, then `hide <tab>`.
