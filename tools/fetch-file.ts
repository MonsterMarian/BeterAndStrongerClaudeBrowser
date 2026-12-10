// fetch-file.ts - download a file through the user's real Chrome (hidden tab: their cookies, bot checks a normal visit passes) to a local path.
// Usage: node tools/fetch-file.ts <url> <out-file> [--expect=%PDF] [--wait=90]   (exit 1 + no file when the bytes don't start with --expect)
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connect, hidden, evalPage } from '../skills/browser-hands/cdp.ts';

const CHUNK = 3 * 1024 * 1024; // bytes per CDP round trip (~4 MB of base64)
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

export const startsWith = (buf: Buffer, expect?: string) => !expect || buf.subarray(0, expect.length).toString('latin1') === expect;

// Page-side: load the file once into window.__ff, then hand it out as base64 slices.
const LOAD = `(async () => { const r = await fetch(location.href, { credentials: 'include' });
  window.__ff = await r.arrayBuffer(); return { status: r.status, type: r.headers.get('content-type'), size: window.__ff.byteLength }; })()`;
const slice = (off: number, n: number) => `(() => { const u = new Uint8Array(window.__ff, ${off}, Math.min(${n}, window.__ff.byteLength - ${off}));
  let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); })()`;

async function main([url, out, ...flags]: string[]) {
  if (!url || !out) throw new Error('usage: node tools/fetch-file.ts <url> <out-file> [--expect=%PDF] [--wait=90]');
  const opt = Object.fromEntries(flags.map((f) => f.replace(/^--/, '').split('=')));
  const expect: string | undefined = opt.expect, wait = Number(opt.wait || 90) * 1000;
  const c = await connect();
  try {
    const { targetId } = await hidden(c, url);
    // a bot check or redirect runs first: wait until the tab shows a non-HTML document (when a binary is expected) or has loaded
    const t0 = Date.now();
    for (;;) {
      await sleep(1500);
      const s = await evalPage(c, targetId, '({ href: location.href, ready: document.readyState, type: document.contentType })').catch(() => null);
      if (s && s.ready === 'complete' && (!expect || s.type !== 'text/html')) break;
      if (Date.now() - t0 > wait) throw new Error(`timeout: tab still at ${s?.href} (${s?.type}) - bot check, login or paywall?`);
    }
    const info = await evalPage(c, targetId, LOAD);
    const parts: Buffer[] = [];
    for (let off = 0; off < info.size; off += CHUNK) parts.push(Buffer.from(await evalPage(c, targetId, slice(off, CHUNK)), 'base64'));
    await evalPage(c, targetId, 'delete window.__ff').catch(() => {});
    const buf = Buffer.concat(parts);
    if (buf.length !== info.size) throw new Error(`got ${buf.length} of ${info.size} bytes`);
    if (!startsWith(buf, expect)) throw new Error(`not ${expect}: HTTP ${info.status} ${info.type}, starts "${buf.subarray(0, 20).toString('latin1')}"`);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, buf);
    console.log(`ok ${out} ${buf.length} B (${info.type})`);
  } finally { c.close(); }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
