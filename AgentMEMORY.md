# AgentMEMORY

Aktualizováno: 2026-12-10 15:31

## Cíl repa
Claude Code plugin `never-give-up`: když Claude nemá přístup/nástroj, má si ho naprogramovat a použít, ne to vzdát.
Obsahuje skill `self-tooling`, skill `browser-hands` (bridge rozšíření pro Chrome + CLI `cdp.ts` přes CDP)
a hooky, které Clauda při selhání „bez přístupu“ a před vzdáním upozorní.

## Stav a jak spustit
- Vše v TypeScriptu, Node 24 (min. 22.18) spouští `.ts` přímo (type stripping) – žádný build pro CLI/hooky/testy.
- Rozšíření: zdroj `src/extension/*.ts` → `npm run build` (node:module stripTypeScriptTypes) → `skills/browser-hands/extension/*.js` (commitovat; test hlídá čerstvost).
- `npm install` (jen typescript + typy), `npm run typecheck`, `npm test` (= `node --test`, najde všechny `*.test.ts` vč. `tools/`; 19 testů), `npm run test:e2e` (headless Chrome, potřebuje síť na example.com a slashunderscore.com, ~1 min).
- Plugin: `claude plugin validate .`; lokálně `claude --plugin-dir <repo>`; instalace `/plugin install never-give-up --marketplace MonsterMarian/BeterAndStrongerClaudeBrowser`.

## Hotovo
- 2026-12-10: bridge 0.7.0 načtený v Chrome uživatele (Load unpacked z skills/browser-hands/extension), ověřeno naostro: `cdp.ts status` = extension, připojení za ~7 s, self-reload bridge přes `hands reload` + znovupřipojení, skryté okno + page + shot – vše bez remote debuggingu a bez dialogu.
- Nainstalováno uživateli z TÉTO složky (marketplace typu directory) + plugin `never-give-up@never-give-up` 0.7.0, scope user – Claude Code čte plugin přímo odsud (`CLAUDE_PLUGIN_ROOT` = tento klon), ověřeno v nové session.
- MIT LICENSE; nástroje, které si Claude vyrobí, patří do `tools/` (veřejné, commit) a `tools/local/` (gitignored, soukromé).
- Přepis JS → TS (cdp.ts, extension, testy), e2e prošlo před i po přepisu.
- Plugin manifest + marketplace, hooks (PostToolUseFailure, PostToolUse mcp__.*, Stop), skill self-tooling.
- Ověřeno naostro `claude -p --plugin-dir`: skilly načtené, hook po `command not found` doručil připomínku.

## Rozpracováno
- Test klíčů hotov (zpráva docs/test-2026-12-09-api-keys.md): 11/18 uloženo, 5 funguje zdarma. Čeká na uživatele: GitHub (jiný účet + 2FA), NVIDIA (hCaptcha), Hugging Face (heslo + e-mail), Fireworks (SMS).
- Neobjasněno: jednou vzniklo druhé skryté okno místo navigace v existujícím.

## Další kroky
- Změny hooků/skillů platí od další session nebo po `/reload-plugins`; nástroje v `tools/` hned. Po zvýšení verze `claude plugin update never-give-up@never-give-up`.
- Neověřeno: `claude plugin marketplace add ./relativní-cesta` z README (testováno jen s absolutní cestou).

## Rozhodnutí a poznámky
- cdp.ts jede od 2026-12-10 přes bridge rozšíření 0.7.0 (`chrome.debugger`): daemon `serve` zapíše `extension/pair.json` (port + tajemství, gitignored), rozšíření se připojí WebSocketem (vzájemné HMAC ověření, Origin check) → žádný Allow dialog. Složku bridge hledá v profilu (Local State → last_used profil → (Secure) Preferences extensions.settings.<id>.path) – funguje s jakoukoli kopií na jakémkoli PC. Daemon po sobě maže pair.json (exit handler + `stop`) a bridge před WebSocketem „zaklepe“ no-cors fetchem – odmítnutý WebSocket by Chrome hlásil jako chybu rozšíření. Bez bridge cdp.ts NEpadá na remote debugging (uživatel nechce překvapivý dialog), skončí s návodem k instalaci; HANDS_DIRECT=1 = vše přes remote debugging. Remote debugging (Allow 1×, pak drženo) jen pro volání DO cizích rozšíření (storage/set/logs/eval/uninstall – Chrome to rozšířením zakazuje). `cdp.ts status` ukáže cestu; fallbacky jdou do logu daemonu (%TEMP%/browser-hands-cdp-<hash>.log).
- TS, ne Rust: rozšíření musí být JS, CLI je lepidlo kolem JSON/WebSocketu; Rust = kompilace + binárka na platformu bez přínosu.
- Název `never-give-up` (ne `stronger-claude`): validátor varuje, že „claude“ v názvu vypadá jako plugin Anthropicu.
- Hook příkaz `node -e "import(pathToFileURL(join(CLAUDE_PLUGIN_ROOT,...)))"` – funguje v cmd i Git Bash s Windows cestou (vzor z pluginu ponytail).
- Hook nikdy nereaguje na odmítnutí uživatelem / hook / policy (regex DECIDED); Stop blokuje jen jednou (`stop_hook_active`).
- Stop hook ignoruje text v uvozovkách a kódu (regex QUOTED): první živý test dal falešný poplach, když Claude jen citoval „nemám přístup“ při popisu hooku.
- Past: `import()` absolutní Windows cesty v Node chce `file:///C:/...` URL, ne `C:\...`.
- Past: `import.meta.main` nepoužívat (není v Node 22.18) – entry se pozná přes `pathToFileURL(process.argv[1])`.
- Skrytý režim (`cdp.ts hidden/show/hide`): okno MIMO OBRAZOVKU, ne minimalizované – Chrome 157 na Windows minimalizované okno kreslí jen občas (captureScreenshot timeout), `Target.createTarget {hidden:true}` vůbec. Ověřeno sondou v headed Chrome s dočasným profilem.
- Vlastní nástroje Clauda patří do pluginu `tools/` (index v `tools/README.md`), hook je vypisuje v připomínce. Repo je veřejné → osobní/licencovaný kód (např. TradingView) jen do `tools/local/`.
- Past: okno mimo obrazovku je pro Chrome „occluded“ → nekreslí, requestAnimationFrame nefiruje a React/streaming stránky (SambaNova) se zaseknou; screencast nepomůže. Řešení: `hidden` vloží (session drží sdílené spojení) náhradu rAF přes setTimeout, jen když je stránka skrytá, + focus emulaci.
- Past: `fetch` v CLI na Windows/Node 24 padá při ukončení (UV_HANDLE_CLOSING assertion) → klient sdíleného spojení používá node:http bez keep-alive.
- Daemon nekončí po nečinnosti (jen `cdp.ts stop` / HANDS_IDLE): restart = nové spárování, u remote debugging nový Allow. Po odpojení rozšíření (reload, uspaný worker) čeká až 40 s na návrat místo přepnutí na remote debugging. Worker se probouzí alarmem (≤30 s) a při změně karet.
- Past (chrome.debugger): windows API odmítá okno mimo obrazovku („Bounds must be at least 50% within visible screen space“) → skrytý režim přes rozšíření = minimalizované okno; screenshot minimalizovaného okna napoprvé často nedorazí, napodruhé ano (shot opakuje po 1,5 s). Okno vytvořené ROVNOU minimalizované se nikdy nevykreslí (v Chrome uživatele, v testovacím ano) → createTarget otevře normální nefokusované okno a hned ho minimalizuje (~0,3 s bliknutí). example.com je control-tab origin (content script mu mění titulek) – na testy jiný web. Browser.* doména přes chrome.debugger neexistuje (emulováno chrome.windows/tabs). Page.navigate na data: URL = net::ERR_ABORTED. Lišta „started debugging this browser“ se ukáže, dokud je karta připojená.
- Rozhodnuto 2026-12-10: režim „vlastní Chrome s vlastním profilem“ (jako Claude browser – bez dialogu, rychlejší, ale bez přihlášení/rozšíření uživatele) uživatel zvážil a NECHAL být; zůstává cesta přes bridge. Znovu nenabízet bez podnětu.
- Napojit plugin přímo na interní CDP Claude desktop aplikace NE – obešlo by schvalování webů v panelu.
- Mnoho webů ukáže nový klíč maskovaně → `tools/web.ts copy` chytí, co tlačítko Copy zapíše do schránky.
- Instalace z GitHubu = kopie v cache, kterou update přepíše → nástroje by se ztratily; proto instalace z klonu. Hook to pozná podle chybějícího `.git`.

## Log
- 2026-12-10 15:31 — „jak to dělá Claude browser?“ → vysvětleno (vlastní prohlížeč, ne cizí profil); uživatel: nech to, pushni.
- 2026-12-10 15:24 — „extension se nepodařilo načíst“ (načtena nakonec OK, chyba = WebSocket na mrtvý port ze starého pair.json) → úklid pair.json, klepnutí fetchem, skryté okno přes create+minimize; ověřeno naostro.
- 2026-12-10 15:14 — „ať to na jiném PC funguje po přidání extension bez ptání, jako Claude browser“ → cdp.ts najde složku bridge z profilu Chrome, bez bridge žádný automatický remote debugging.
- 2026-12-10 15:09 — „udělej variantu bez dotazu Chrome přes chrome.debugger v rozšíření“ → bridge 0.7.0 nese CDP pro cdp.ts (pair.json + WebSocket), e2e celý přes rozšíření OK; v Chrome uživatele zatím 0.6.0, živě neověřeno.
- 2026-12-10 14:48 — „spojit plugin s Claude browserem nebo vyřešit dotaz Chrome na ladění“ → daemon cdp.ts bez idle timeoutu (Allow 1× za běh Chrome), skilly + hook: vestavěný prohlížeč jako první volba.
- 2026-12-09 14:13 — „udělej z repa plugin, který Clauda nutí si chybějící nástroj naprogramovat; přepiš do TS/Rust“ → přepis do TS, plugin never-give-up (hooky + skill self-tooling), testy + živý test pluginu.
- 2026-12-09 14:18 — „nainstaluj“ → marketplace z GitHubu + plugin nainstalován (user scope), ověřeno.
- 2026-12-09 14:23 — „přidej MIT LICENSE, nástroj ať je součástí pluginu a Claude ho může měnit“ → LICENSE, tools/ v pluginu, instalace z lokálního klonu, hook/skill/README upraveny, v0.7.0.
- 2026-12-09 14:25 — Stop hook falešně zablokoval citaci „nemám přístup“ → detekce vzdání ignoruje citace a kód, test přidán.
- 2026-12-09 14:33 — test pluginu na API klíčích: Claude in Chrome nepřipojený → cdp.ts open/shot/type (práce bez Claude in Chrome), tools/save-secret.ts (klíč ze stránky rovnou do configu, maskovaně).
- 2026-12-09 14:40 — peer: pracuj skrytě → `cdp.ts hidden/show/hide` (okno mimo obrazovku), shot už nefokusuje kartu, e2e test.
- 2026-12-09 14:52 — uživatel klikal Allow 5×, testovací session zastavena → cdp.ts sdílí jedno spojení přes proces na pozadí (serve/stop), e2e OK.
- 2026-12-09 15:18 — test klíčů naostro (skrytě, účet slashunderscore): Gemini, Groq, OpenRouter, Mistral, SambaNova uloženy; oprava pádu fetch, rAF ve skrytém okně, nový tools/web.ts.
- 2026-12-09 15:44 — test klíčů dokončen: Cloudflare, Cohere, DeepInfra, Novita, Hyperbolic uloženy, zpráva docs/test-2026-12-09-api-keys.md.
