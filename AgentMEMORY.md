# AgentMEMORY

Aktualizováno: 2026-12-09 14:18

## Cíl repa
Claude Code plugin `never-give-up`: když Claude nemá přístup/nástroj, má si ho naprogramovat a použít, ne to vzdát.
Obsahuje skill `self-tooling`, skill `browser-hands` (bridge rozšíření pro Chrome + CLI `cdp.ts` přes CDP)
a hooky, které Clauda při selhání „bez přístupu“ a před vzdáním upozorní.

## Stav a jak spustit
- Vše v TypeScriptu, Node 24 (min. 22.18) spouští `.ts` přímo (type stripping) – žádný build pro CLI/hooky/testy.
- Rozšíření: zdroj `src/extension/*.ts` → `npm run build` (node:module stripTypeScriptTypes) → `skills/browser-hands/extension/*.js` (commitovat; test hlídá čerstvost).
- `npm install` (jen typescript + typy), `npm run typecheck`, `npm test` (16 testů), `npm run test:e2e` (headless Chrome, potřebuje síť na example.com a slashunderscore.com, ~1 min).
- Plugin: `claude plugin validate .`; lokálně `claude --plugin-dir <repo>`; instalace `/plugin install never-give-up --marketplace MonsterMarian/BeterAndStrongerClaudeBrowser`.

## Hotovo
- Nainstalováno uživateli: marketplace `never-give-up` (GitHub) + plugin `never-give-up@never-give-up`, scope user, ověřeno v nové session.
- Přepis JS → TS (cdp.ts, extension, testy), e2e prošlo před i po přepisu.
- Plugin manifest + marketplace, hooks (PostToolUseFailure, PostToolUse mcp__.*, Stop), skill self-tooling.
- Ověřeno naostro `claude -p --plugin-dir`: skilly načtené, hook po `command not found` doručil připomínku.

## Rozpracováno
- Nic.

## Další kroky
- Po změnách v repu: push, pak `claude plugin marketplace update never-give-up` + `claude plugin update never-give-up@never-give-up` (instalace bere kód z GitHubu, ne z této složky).
- LICENSE chybí (jen pro odeslání do oficiálního katalogu).

## Rozhodnutí a poznámky
- TS, ne Rust: rozšíření musí být JS, CLI je lepidlo kolem JSON/WebSocketu; Rust = kompilace + binárka na platformu bez přínosu.
- Název `never-give-up` (ne `stronger-claude`): validátor varuje, že „claude“ v názvu vypadá jako plugin Anthropicu.
- Hook příkaz `node -e "import(pathToFileURL(join(CLAUDE_PLUGIN_ROOT,...)))"` – funguje v cmd i Git Bash s Windows cestou (vzor z pluginu ponytail).
- Hook nikdy nereaguje na odmítnutí uživatelem / hook / policy (regex DECIDED); Stop blokuje jen jednou (`stop_hook_active`).
- Past: `import()` absolutní Windows cesty v Node chce `file:///C:/...` URL, ne `C:\...`.
- Past: `import.meta.main` nepoužívat (není v Node 22.18) – entry se pozná přes `pathToFileURL(process.argv[1])`.
- Vlastní nástroje Clauda patří do `~/.claude/self-tools/` (+ README.md index), hook je vypisuje v připomínce.

## Log
- 2026-12-09 14:13 — „udělej z repa plugin, který Clauda nutí si chybějící nástroj naprogramovat; přepiš do TS/Rust“ → přepis do TS, plugin never-give-up (hooky + skill self-tooling), testy + živý test pluginu.
- 2026-12-09 14:18 — „nainstaluj“ → marketplace z GitHubu + plugin nainstalován (user scope), ověřeno.
