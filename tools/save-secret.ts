// save-secret: read a secret (API key, token) from a browser tab and write it into a config file in place of a placeholder, never printing it.
// Usage: node tools/save-secret.ts <tab> '<js expr returning the secret>' <file> --after='<anchor text>' [--placeholder=PASTE_KEY_HERE]
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const mask = (v: string) => (v.length < 12 ? `${'*'.repeat(v.length)}` : `${v.slice(0, 4)}…${v.slice(-4)}`);

const indent = (line: string) => line.length - line.trimStart().length;

// Replaces the first `placeholder` in the block of the line containing `anchor` (e.g. a YAML item `- id: groq`):
// the block ends at the next non-blank line indented no deeper than the anchor line, so a key never lands in a neighbour.
export function insertSecret(text: string, anchor: string, placeholder: string, value: string): string {
  if (!/^[\x21-\x7e]{8,}$/.test(value)) throw new Error(`refusing value ${mask(value)}: not a single printable token of 8+ chars`);
  if (text.includes(value)) throw new Error(`value ${mask(value)} is already in the file`);
  const lines = text.split('\n');
  const a = lines.findIndex((l) => l.includes(anchor));
  if (a < 0) throw new Error(`anchor not found: ${anchor}`);
  for (let i = a; i < lines.length; i++) {
    if (i > a && lines[i].trim() && indent(lines[i]) <= indent(lines[a])) break;
    const p = lines[i].indexOf(placeholder, i === a ? lines[a].indexOf(anchor) : 0);
    if (p >= 0) {
      lines[i] = lines[i].slice(0, p) + value + lines[i].slice(p + placeholder.length);
      return lines.join('\n');
    }
  }
  throw new Error(`no "${placeholder}" left in the block of ${anchor}`);
}

async function main(argv: string[]) {
  const flags = Object.fromEntries(argv.filter((x) => x.startsWith('--')).map((x) => { const [k, ...v] = x.slice(2).split('='); return [k, v.join('=')]; }));
  const [tab, expr, file] = argv.filter((x) => !x.startsWith('--'));
  if (!tab || !expr || !file || !flags.after) { console.error(readFileSync(new URL(import.meta.url), 'utf8').split('\n')[1]); process.exit(2); }
  const { connect, evalPage } = await import('../skills/browser-hands/cdp.ts');
  const c = await connect();
  let value: unknown;
  try { value = await evalPage(c, tab, expr); } finally { c.close(); }
  if (typeof value !== 'string') throw new Error(`expression returned ${value === null ? 'null' : typeof value}, not a string`);
  const v = value.trim();
  writeFileSync(file, insertSecret(readFileSync(file, 'utf8'), flags.after, flags.placeholder || 'PASTE_KEY_HERE', v));
  console.log(`saved ${mask(v)} (${v.length} chars) into ${file} after "${flags.after}"`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
