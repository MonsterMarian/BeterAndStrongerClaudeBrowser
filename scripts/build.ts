// Builds the Chrome extension's .js from src/extension/*.ts by stripping types (no bundler: same lines, same names).
// The .js output is committed: Chrome loads the folder unpacked and a plugin install runs no build.
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const FILES = ['background', 'control-tab'];
const src = (f: string) => new URL(`../src/extension/${f}.ts`, import.meta.url);
const out = (f: string) => new URL(`../skills/browser-hands/extension/${f}.js`, import.meta.url);
export const build = (f: string) => `// GENERATED from src/extension/${f}.ts by \`npm run build\` - edit the .ts.\n`
  + stripTypeScriptTypes(readFileSync(src(f), 'utf8'), { mode: 'strip' }).replace(/[ \t]+$/gm, '');

if (import.meta.url === pathToFileURL(process.argv[1]).href) for (const f of FILES) { writeFileSync(out(f), build(f)); console.log(`built ${f}.js`); }
