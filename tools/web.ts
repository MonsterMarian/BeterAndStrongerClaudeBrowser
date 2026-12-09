// web: read and drive a tab (also the hidden window) with secrets masked in every output.
// Usage: node tools/web.ts read <tab> | press|copy <tab> '<text>' [--in=<css>] | fill <tab> '<css | placeholder>' '<value>' | google <tab> <email>
// press/fill use DOM events: they work where cdp.ts `click` (trusted mouse input) does not - a hidden page does not process input.
import { pathToFileURL } from 'node:url';

// Long tokens (API keys, session ids) are shortened in anything this tool prints.
export const MASK = String.raw`(s) => String(s).replace(/[A-Za-z0-9._~+\/=-]{24,}/g, (m) => m.slice(0, 4) + '…' + m.slice(-4)).replace(/\s+/g, ' ').trim()`;

export const readJs = () => `(() => { const M = ${MASK};
  const d = [...document.querySelectorAll('[role=dialog],[aria-modal=true]')].pop();
  const text = (e) => e.innerText || e.textContent || '';
  const ctl = [...(d || document).querySelectorAll('button,a,[role=button],input,select,textarea')]
    .map((e) => e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' ? e.tagName.toLowerCase() + '[' + (e.type || '') + ']:' + (e.placeholder || e.name || e.getAttribute('aria-label') || '') + (e.checked ? '[x]' : '')
      : text(e).trim()).map(M).filter((t) => t && t.length < 50);
  return { url: location.href.slice(0, 120), dialog: d ? M(text(d)).slice(0, 800) : undefined, body: M(text(document.body)).slice(0, 1500), controls: [...new Set(ctl)].slice(0, 40) };
})()`;

// Innermost visible-or-not element whose own text equals `t` (case-insensitive), preferring buttons/links.
export const pressJs = (t: string, scope = '') => `(() => {
  const want = ${JSON.stringify(t.toLowerCase())}, root = ${scope ? `document.querySelector(${JSON.stringify(scope)})` : 'document'};
  const all = [...root.querySelectorAll('button,a,[role=button],[role=link],[role=menuitem],[role=option],label,div,span')];
  const hit = all.filter((e) => (e.textContent || '').trim().toLowerCase() === want || (e.getAttribute('aria-label') || '').toLowerCase() === want);
  const el = hit.find((e) => /^(BUTTON|A)$/.test(e.tagName) || e.getAttribute('role')) || hit[hit.length - 1];
  if (!el) throw new Error('nothing with text ' + ${JSON.stringify(t)});
  const target = el.closest('button,a,[role=button],[role=link]') || el;
  // Radix/Base UI menus and selects open on pointerdown, not on click().
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'mouse', button: 0 }));
  target.click();
  return 'pressed <' + el.tagName.toLowerCase() + '> ' + ${JSON.stringify(t)};
})()`;

// Sets a value through the native setter so React/Vue/Angular see the change.
export const fillJs = (q: string, v: string) => `(() => {
  const q = ${JSON.stringify(q)};
  let el = null; try { el = document.querySelector(q); } catch {}
  el = el || [...document.querySelectorAll('input,textarea')].find((e) => (e.placeholder || '') === q || e.getAttribute('aria-label') === q || e.name === q);
  if (!el) throw new Error('no field ' + q);
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  el.focus(); Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(v)});
  el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
  return 'filled ' + q;
})()`;

// Many sites show a new key masked and only hand it out via a Copy button: catch what it writes to the clipboard
// into window.__copied (then save it with: node tools/save-secret.ts <tab> window.__copied <file> ...).
export const copyJs = (t: string, scope = '') => `(async () => {
  const c = navigator.clipboard, wt = c.writeText.bind(c), w = c.write && c.write.bind(c);
  c.writeText = async (s) => { window.__copied = s; return wt(s).catch(() => {}); };
  if (w) c.write = async (items) => { try { for (const it of items) window.__copied = await (await it.getType('text/plain')).text(); } catch {} return w(items).catch(() => {}); };
  document.addEventListener('copy', (e) => { const s = e.clipboardData && e.clipboardData.getData('text/plain'); if (s) window.__copied = s; }, { once: true });
  ${pressJs(t, scope)};
  await new Promise((r) => setTimeout(r, 1000));
  const s = window.__copied;
  if (typeof s !== 'string' || !s) throw new Error('the button copied nothing');
  return 'copied ' + s.length + ' chars …' + s.slice(-4) + ' into window.__copied';
})()`;

// Google account chooser / consent: pick the account by email, or press Continue on the consent screen.
export const googleJs = (email: string) => `(() => {
  const a = document.querySelector('[data-identifier=' + JSON.stringify(${JSON.stringify(email)}) + ']');
  if (a) { a.click(); return 'picked ' + ${JSON.stringify(email)}; }
  const c = [...document.querySelectorAll('button')].find((b) => /^(continue|allow|pokračovat|povolit)$/i.test(b.textContent.trim()));
  if (c) { c.click(); return 'pressed ' + c.textContent.trim(); }
  throw new Error('no account chooser or consent button on ' + location.host);
})()`;

async function main(argv: string[]) {
  const flags = Object.fromEntries(argv.filter((x) => x.startsWith('--')).map((x) => { const [k, ...v] = x.slice(2).split('='); return [k, v.join('=')]; }));
  const [cmd, tab, a, b] = argv.filter((x) => !x.startsWith('--'));
  const js = ({ read: () => readJs(), press: () => pressJs(a, flags.in), copy: () => copyJs(a, flags.in), fill: () => fillJs(a, b), google: () => googleJs(a) } as Record<string, () => string>)[cmd];
  if (!js || !tab) { console.error('usage: node tools/web.ts read <tab> | press|copy <tab> <text> [--in=<css>] | fill <tab> <css|placeholder> <value> | google <tab> <email>'); process.exit(2); }
  const { connect, evalPage } = await import('../skills/browser-hands/cdp.ts');
  const c = await connect();
  try { console.log(JSON.stringify(await evalPage(c, tab, js()), null, 1)); } finally { c.close(); }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exitCode = 1; });
