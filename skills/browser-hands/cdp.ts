#!/usr/bin/env node
// Browser Hands CDP CLI: hands for the user's real Chrome that work even when Claude in Chrome is stuck or disconnected.
// TypeScript, run directly by Node 22.18+ (type stripping). Self-made tools can import it: connect, evalPage, click, ...
// Talks to Chrome through the bridge extension (chrome.debugger, no prompt). Only calls inside other extensions need remote
// debugging (chrome://inspect/#remote-debugging, Chrome 144+, asks to Allow once); HANDS_DIRECT=1 uses it for everything.
// <ext> = extension id; <tab> = page targetId or a unique URL/title substring.
//
//   node cdp.ts hands <cmd> ['<json args>']        bridge commands without Claude in Chrome (list, reload, recover, ...)
//   node cdp.ts targets [ext]                       running service workers/pages of extensions
//   node cdp.ts storage <ext> [area] [key..]        read chrome.storage (local|sync|session|managed, default local)
//   node cdp.ts set <ext> <area> '<json>'           merge JSON object into chrome.storage.<area>
//   node cdp.ts logs <ext> [seconds=3]              buffered + live console messages and uncaught errors
//   node cdp.ts eval <ext> '<js>'                   evaluate in the extension (top-level await ok), prints JSON
//   node cdp.ts uninstall <ext> [--force]           remove an extension silently (it calls uninstallSelf); needs the bridge to verify
//   node cdp.ts tabs                                all page tabs: targetId, url, title
//   node cdp.ts page <tab> '<js>'                   evaluate in a web page, output NOT redacted
//   node cdp.ts net <tab> [seconds=5] [--reload] [--bodies=<url regex>]   capture network requests (+ response bodies)
//   node cdp.ts recover <tab>                       frozen tab: reopen same URL, close the stuck one
//   node cdp.ts click <tab> '<css | text=...>'      real (trusted) click: Google account chooser, "I agree" checkboxes/buttons
//   node cdp.ts upload <tab> <file..> [--click=<css | text=...>] [--timeout=30]   answer the next file-chooser dialog with files
//   node cdp.ts open <url>                          open a foreground tab (works without the bridge and Claude in Chrome)
//   node cdp.ts shot <tab> <file.png>               screenshot of a tab (does not focus it, works in the hidden window)
//   node cdp.ts hidden <url> [--new]                open/navigate the hidden tab: own off-screen window, user's profile + sign-ins
//   node cdp.ts show <tab> | hide <tab>             move the window of a tab on / off screen (e.g. for the user to type a 2FA code)
//   node cdp.ts type <tab> '<text>' [--into=<css | text=...>]   type text (trusted) into the focused element, or click --into first
//   node cdp.ts status                              which route the background connection uses (extension / remote debugging)
//   node cdp.ts serve | stop                        the background connection every call reuses (started on demand) / end it
import { readFileSync, writeFileSync, existsSync, rmSync, openSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { randomBytes, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { spawn } from 'node:child_process';
import { join, isAbsolute, resolve as resolvePath } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';

const BRIDGE = 'ahpnamikcofnoeieghfbngknbcojihol';
const TIMEOUT = Number(process.env.HANDS_TIMEOUT || 30) * 1000;
const PLUGIN_EXT = fileURLToPath(new URL('./extension/', import.meta.url));
const EXT_WAIT = Number(process.env.HANDS_EXT_WAIT || 40) * 1000; // its worker wakes at least every 30 s
const USER_DATA = process.env.CHROME_USER_DATA || ({
  win32: join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'User Data'),
  darwin: join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome'),
} as Record<string, string>)[process.platform] || join(homedir(), '.config', 'google-chrome');
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

// The bridge reads pair.json from the folder Chrome loaded it from - any copy, on any PC. Chrome records that folder in
// the profile (extensions.settings.<id>.path; absolute for Load unpacked). HANDS_EXT_DIR overrides (tests use a copy).
export function bridgeDir(userData: string = USER_DATA): string | null {
  if (process.env.HANDS_EXT_DIR) return process.env.HANDS_EXT_DIR;
  let profile = 'Default';
  try { profile = JSON.parse(readFileSync(join(userData, 'Local State'), 'utf8')).profile?.last_used || profile; } catch { /* default profile */ }
  for (const f of ['Secure Preferences', 'Preferences']) {
    try {
      const path = JSON.parse(readFileSync(join(userData, profile, f), 'utf8')).extensions?.settings?.[BRIDGE]?.path;
      if (path) return isAbsolute(path) ? path : join(userData, profile, 'Extensions', path);
    } catch { /* not there */ }
  }
  return userData === USER_DATA ? PLUGIN_EXT : null; // just installed (Chrome writes its prefs a few seconds later): most likely this folder
}
const INSTALL = `Install the Claude Browser Hands extension once: chrome://extensions -> Developer mode -> Load unpacked -> ${PLUGIN_EXT}`;

// The CDP protocol is large; only the shapes this CLI relies on are typed, payloads stay `any`.
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Msg = { id?: number; method?: string; params?: Json; sessionId?: string; result?: Json; error?: { message: string } };
export type Conn = {
  send: (method: string, params?: Json, sessionId?: string) => Promise<Json>;
  on: (fn: (m: Msg) => void) => () => boolean;
  close: () => void;
};
export type Target = { targetId: string; type: string; url: string; title: string };
type Pending = { ok: (v: Json) => void; fail: (e: Error) => void; method: string; timer: NodeJS.Timeout };

// One background process (`serve`) holds the connection to Chrome and every call (CLI and self-made tools via connect())
// goes through it. It reaches Chrome through the bridge extension (no prompt); remote debugging, which Chrome guards with an
// Allow dialog on every new connection, is opened only for calls the extension cannot do, and then kept.
// one background process per Chrome profile (the e2e test runs its own profile next to the user's)
const daemonFile = (userData: string, ext = 'json') => join(tmpdir(), `browser-hands-cdp-${createHash('sha1').update(userData).digest('hex').slice(0, 10)}.${ext}`);
type Daemon = { port: number; token: string; pid: number; userData: string; extPort?: number };

export async function connect(userData: string = USER_DATA): Promise<Conn> {
  if (process.env.HANDS_DIRECT) return connectDirect(userData);
  const c = await daemonConn(userData);
  if (c) return c;
  await startDaemon(userData);
  const d = await daemonConn(userData);
  if (!d) throw new Error('background connection started but does not answer - run: node cdp.ts stop, then try again');
  return d;
}

// Client side of `serve`: CDP calls as HTTP POSTs, events by long-polling, so connect() users see no difference.
async function daemonConn(userData: string): Promise<Conn | null> {
  let d: Daemon;
  const file = daemonFile(userData);
  try { d = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  // node:http without keep-alive, not fetch: fetch's pooled sockets crash Node 24 on Windows at exit (UV_HANDLE_CLOSING assertion).
  const ask = (path: string, { method = 'GET', body, signal }: { method?: string; body?: string; signal?: AbortSignal } = {}) => new Promise<Json>((ok, fail) => {
    const req = httpRequest({ host: '127.0.0.1', port: d.port, path, method, agent: false, signal, headers: { 'x-token': d.token, 'content-type': 'application/json' } }, (res) => {
      let data = '';
      res.setEncoding('utf8').on('data', (ch) => { data += ch; }).on('end', () => { try { ok(JSON.parse(data)); } catch { fail(new Error(`background connection answered ${res.statusCode}`)); } });
    });
    req.on('error', fail).end(body);
  });
  let seq: number;
  try { ({ seq } = await ask('/events?after=-1')); } catch { rmSync(file, { force: true }); return null; } // stale file
  const listeners = new Set<(m: Msg) => void>(), stop = new AbortController();
  let polling = false;
  const poll = async () => {
    polling = true;
    while (listeners.size && !stop.signal.aborted) {
      try { const r = await ask(`/events?after=${seq}&wait=20`, { signal: stop.signal }); seq = r.seq; for (const m of r.events) listeners.forEach((fn) => fn(m)); }
      catch { if (!stop.signal.aborted) await sleep(200); }
    }
    polling = false;
  };
  return {
    send: async (method, params = {}, sessionId) => {
      const r = await ask('/send', { method: 'POST', body: JSON.stringify({ method, params, sessionId }) });
      if (r.error) throw new Error(r.error);
      return r.result;
    },
    on: (fn) => { listeners.add(fn); if (!polling) poll(); return () => listeners.delete(fn); },
    close: () => stop.abort(),
  };
}

async function startDaemon(userData: string) {
  const file = daemonFile(userData), log = daemonFile(userData, 'log'), lock = daemonFile(userData, 'lock');
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  let pending = 0;
  try { pending = Number(readFileSync(lock, 'utf8')); } catch { /* no start in progress */ }
  if (pending && alive(pending)) return waitForDaemon(file, log, () => !alive(pending)); // another call is already waiting for the Allow
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'serve'], {
    detached: true, windowsHide: true, stdio: ['ignore', 'ignore', openSync(log, 'w')], env: { ...process.env, CHROME_USER_DATA: userData },
  });
  writeFileSync(lock, String(child.pid));
  let exited = false;
  child.on('exit', () => { exited = true; });
  child.unref();
  console.error('Starting the background Chrome connection through the Claude Browser Hands extension (up to ~40 s)...');
  await waitForDaemon(file, log, () => exited);
}

// Chrome holds the connection open until the user answers its Allow dialog, so give them time (HANDS_ALLOW_WAIT s, default 300).
async function waitForDaemon(file: string, log: string, gone: () => boolean) {
  const until = Date.now() + Number(process.env.HANDS_ALLOW_WAIT || 300) * 1000;
  while (Date.now() < until && !gone()) { if (existsSync(file)) return; await sleep(200); }
  if (existsSync(file)) return;
  let why = '';
  try { why = readFileSync(log, 'utf8').trim(); } catch { /* no log */ }
  throw new Error(`background connection failed: ${why || 'no answer from the extension, and Chrome\'s Allow dialog was not answered in time'}`);
}

// WebSocket server side, just enough for the bridge: RFC 6455 handshake, masked client frames, text/ping/close.
export function wsFrame(data: Buffer, op = 1, mask?: Buffer): Buffer {
  const n = data.length, m = mask ? 0x80 : 0;
  const head = n < 126 ? Buffer.from([0x80 | op, m | n]) : n < 65536 ? Buffer.from([0x80 | op, m | 126, n >> 8, n & 255]) : Buffer.alloc(10);
  if (n >= 65536) { head[0] = 0x80 | op; head[1] = m | 127; head.writeBigUInt64BE(BigInt(n), 2); }
  if (!mask) return Buffer.concat([head, data]);
  const body = Buffer.from(data);
  for (let i = 0; i < n; i++) body[i] ^= mask[i & 3];
  return Buffer.concat([head, mask, body]);
}
export function wsReader(onText: (t: string) => void, onControl: (op: number, payload: Buffer) => void) {
  let buf: Buffer = Buffer.alloc(0), parts: Buffer[] = [];
  return (chunk: Buffer) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (buf.length < 2) return;
      const fin = buf[0] & 0x80, op = buf[0] & 0x0f, masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (len > 512 * 1024 * 1024) throw new Error('websocket frame too large');
      const start = off + (masked ? 4 : 0), end = start + len;
      if (buf.length < end) return;
      const payload = Buffer.from(buf.subarray(start, end));
      if (masked) for (let i = 0; i < len; i++) payload[i] ^= buf[off + (i & 3)];
      buf = buf.subarray(end);
      if (op >= 8) onControl(op, payload);
      else { parts.push(payload); if (fin) { onText(Buffer.concat(parts).toString('utf8')); parts = []; } }
    }
  };
}

const sign = (key: string, data: string) => createHmac('sha256', key).update(data).digest('hex');
const sameHex = (a: unknown, b: string) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// The bridge's side of the background process: accepts its WebSocket on /ext, checks it knows the pairing secret, then
// exposes it as a Conn. Errors carry `fallback` when the extension cannot do the call (remote debugging can).
function extensionLink(srv: ReturnType<typeof createServer>, secret: string, emit: (m: Msg) => void) {
  const link = { conn: null as Conn | null, ever: false, wakers: new Set<() => void>() };
  srv.on('upgrade', (req, socket: Duplex) => {
    // a web page could open this socket too: only the bridge's origin (and then only with the secret) gets in
    if (req.url !== '/ext' || req.headers.origin !== `chrome-extension://${BRIDGE}` || !req.headers['sec-websocket-key']) { socket.destroy(); return; }
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const send = (o: object) => socket.write(wsFrame(Buffer.from(JSON.stringify(o))));
    const mine = randomBytes(16).toString('hex'), pending = new Map<number, Pending>();
    let state: 'hello' | 'proof' | 'ready' = 'hello', seq = 0, conn: Conn | null = null;
    const read = wsReader((t) => {
      const m = JSON.parse(t);
      if (state === 'hello') { send({ nonce: mine, proof: sign(secret, 'daemon:' + m.nonce) }); state = 'proof'; return; }
      if (state === 'proof') {
        if (!sameHex(m.proof, sign(secret, 'ext:' + mine))) { socket.destroy(); return; }
        state = 'ready';
        conn = {
          send: (method, params = {}, sessionId) => new Promise((ok, fail) => {
            const id = ++seq;
            const timer = setTimeout(() => { pending.delete(id); fail(new Error(`${method} timed out after ${TIMEOUT / 1000}s - renderer frozen? try: cdp.ts recover <tab>`)); }, TIMEOUT);
            pending.set(id, { ok, fail, method, timer });
            send({ id, method, params, sessionId });
          }),
          on: () => () => true, // events go to emit()
          close: () => socket.destroy(),
        };
        link.conn?.close(); // newest wins (e.g. the bridge reloaded before its old socket timed out)
        link.conn = conn; link.ever = true;
        link.wakers.forEach((w) => w()); link.wakers.clear();
        return;
      }
      const p = m.id != null && pending.get(m.id);
      if (p) { pending.delete(m.id); clearTimeout(p.timer); m.error ? p.fail(Object.assign(new Error(`${p.method}: ${m.error.message}`), { fallback: !!m.fallback })) : p.ok(m.result); }
      else if (m.method) emit(m);
    }, (op, payload) => { if (op === 9) socket.write(wsFrame(payload, 10)); else if (op === 8) socket.end(); });
    socket.on('data', (d: Buffer) => { try { read(d); } catch { socket.destroy(); } });
    socket.on('error', () => {});
    socket.on('close', () => {
      pending.forEach((p) => { clearTimeout(p.timer); p.fail(new Error(`${p.method}: the extension disconnected`)); });
      if (link.conn === conn) link.conn = null;
    });
  });
  // after a disconnect (bridge reloaded, worker restarted) wait for it to come back rather than prompting for remote debugging
  const wait = (ms: number) => new Promise<Conn | null>((ok) => {
    if (link.conn) return ok(link.conn);
    const w = () => { clearTimeout(t); ok(link.conn); };
    const t = setTimeout(() => { link.wakers.delete(w); ok(link.conn); }, ms);
    link.wakers.add(w);
  });
  return { link, wait };
}

// The background process: a token-protected HTTP relay on 127.0.0.1 for the CLI, the bridge extension's WebSocket as the
// way into Chrome, and remote debugging only for calls the extension cannot do. Runs until `stop` (or HANDS_IDLE minutes
// without calls): every new remote-debugging connection would be another Allow dialog.
export async function serve(userData: string = USER_DATA) {
  const file = daemonFile(userData);
  const buf: { seq: number; m: Msg }[] = [], waiters = new Set<() => void>();
  let seq = 0, last = Date.now();
  const emit = (m: Msg) => { buf.push({ seq: ++seq, m }); if (buf.length > 5000) buf.shift(); waiters.forEach((w) => w()); waiters.clear(); };
  const token = randomBytes(24).toString('hex'), secret = randomBytes(32).toString('hex');

  let direct: Promise<Conn> | undefined;
  const viaDirect = new Set<string>(); // sessions opened over remote debugging
  const getDirect = () => direct ??= connectDirect(userData, () => { direct = undefined; viaDirect.clear(); })
    .then((c) => { c.on(emit); return c; }, (e) => { direct = undefined; throw e; });

  const srv = createServer();
  const { link, wait } = extensionLink(srv, secret, emit);
  const route = async (method: string, params: Json = {}, sessionId?: string): Promise<Json> => {
    if (method === 'Hands.status') return { extension: !!link.conn, remoteDebugging: !!direct };
    const owner = sessionId ?? (method === 'Target.detachFromTarget' ? params.sessionId : undefined);
    if (!(owner && viaDirect.has(owner))) {
      const x = link.conn ?? (link.ever ? await wait(EXT_WAIT) : null);
      if (!x && !process.env.HANDS_DIRECT) throw new Error(`the Claude Browser Hands extension is not connected (reloaded? it reconnects within ~30 s). ${INSTALL}`);
      if (x) {
        try { return await x.send(method, params, sessionId); } catch (e) {
          if (!(e as { fallback?: boolean }).fallback) throw e;
          console.error(`remote debugging for ${method}: ${(e as Error).message}`); // goes to the daemon log
        }
      }
    }
    const d = await getDirect().catch((e) => {
      throw new Error(`${method} needs remote debugging (Chrome lets no extension reach inside another extension): ${e.message}`);
    });
    const r = await d.send(method, params, sessionId);
    if (method === 'Target.attachToTarget') viaDirect.add(r.sessionId);
    return r;
  };

  srv.on('request', async (req, res) => {
    const reply = (o: object) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers['x-token'] !== token) { res.writeHead(403).end(); return; }
    last = Date.now();
    const url = new URL(req.url || '/', 'http://x');
    if (url.pathname === '/send') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { method, params, sessionId } = JSON.parse(body);
      try { reply({ result: await route(method, params, sessionId) }); } catch (e) { reply({ error: (e as Error).message }); }
    } else if (url.pathname === '/events') {
      const after = Number(url.searchParams.get('after')), wait = Number(url.searchParams.get('wait') || 0);
      if (after >= 0 && seq <= after && wait) await new Promise<void>((ok) => { waiters.add(ok); setTimeout(ok, wait * 1000); });
      const upTo = seq;
      reply({ seq: upTo, events: after < 0 ? [] : buf.filter((e) => e.seq > after && e.seq <= upTo).map((e) => e.m) });
    } else { res.writeHead(404).end(); }
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const { port } = srv.address() as { port: number };

  // Through the bridge only, like Claude in Chrome: no surprise "Allow remote debugging?" dialog. HANDS_DIRECT=1 opts into
  // remote debugging for everything (e.g. to reload a bridge too old to connect).
  if (process.env.HANDS_DIRECT) await getDirect().catch((e) => { console.error(e.message); process.exit(1); });
  else {
    const dir = bridgeDir(userData);
    if (dir && existsSync(join(dir, 'manifest.json'))) {
      writeFileSync(join(dir, 'pair.json'), JSON.stringify({ port, token: secret }), { mode: 0o600 });
      process.on('exit', () => unpair(dir, port)); // a stale pair.json makes the bridge knock on a dead port
    }
    if (!dir || !(await wait(EXT_WAIT))) {
      console.error(`The Claude Browser Hands extension (0.7.0+) did not connect${dir ? ` (paired via ${dir})` : ''}. ${INSTALL} - or update/reload it there if it is older.`);
      process.exit(1);
    }
  }
  writeFileSync(file, JSON.stringify({ port, token, pid: process.pid, userData, extPort: port }), { mode: 0o600 });
  rmSync(daemonFile(userData, 'lock'), { force: true });
  const idle = Number(process.env.HANDS_IDLE || 0) * 60_000;
  if (idle) setInterval(() => { if (Date.now() - last > idle) { rmSync(file, { force: true }); process.exit(0); } }, 30_000);
}

// Remove pair.json if it still names this port (a newer background process may have rewritten it).
function unpair(dir: string, port: number) {
  try { if (JSON.parse(readFileSync(join(dir, 'pair.json'), 'utf8')).port === port) rmSync(join(dir, 'pair.json')); } catch { /* gone */ }
}

export function stopDaemon(userData: string = USER_DATA) {
  const file = daemonFile(userData);
  let d: Daemon;
  try { d = JSON.parse(readFileSync(file, 'utf8')); } catch { return { stopped: false, reason: 'not running' }; }
  try { process.kill(d.pid); } catch { /* already gone */ } // on Windows a hard kill: its exit handler does not run
  const dir = bridgeDir(userData);
  if (dir && d.extPort) unpair(dir, d.extPort);
  rmSync(file, { force: true });
  return { stopped: true, pid: d.pid };
}

// One direct WebSocket to Chrome (each one is an Allow prompt): used by `serve`, by tests on their own profile, or with HANDS_DIRECT=1.
export async function connectDirect(userData: string = USER_DATA, onClose?: () => void): Promise<Conn> {
  let port: string, path: string;
  try { [port, path] = readFileSync(join(userData, 'DevToolsActivePort'), 'utf8').split('\n'); } catch {
    throw new Error(`No DevToolsActivePort in "${userData}". Ask the user to open chrome://inspect/#remote-debugging and allow remote debugging (or set CHROME_USER_DATA).`);
  }
  const ws = new WebSocket(`ws://127.0.0.1:${port.trim()}${path.trim()}`);
  await new Promise((ok, fail) => {
    ws.onopen = () => ok(undefined);
    ws.onerror = () => fail(new Error(`Cannot connect to Chrome on port ${port.trim()} - remote debugging off, Chrome closed, or the Allow dialog was declined.`));
  });
  if (onClose) ws.onclose = onClose;
  let seq = 0;
  const pending = new Map<number, Pending>(), listeners = new Set<(m: Msg) => void>();
  ws.onmessage = (e) => {
    const m: Msg = JSON.parse(String(e.data));
    const p = m.id && pending.get(m.id);
    if (p) { pending.delete(m.id!); clearTimeout(p.timer); m.error ? p.fail(new Error(`${p.method}: ${m.error.message}`)) : p.ok(m.result); } else listeners.forEach((fn) => fn(m));
  };
  // A hung renderer never answers; fail loudly instead of waiting forever.
  const send = (method: string, params: Json = {}, sessionId?: string) => new Promise<Json>((ok, fail) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); fail(new Error(`${method} timed out after ${TIMEOUT / 1000}s - renderer frozen? try: cdp.ts recover <tab>`)); }, TIMEOUT);
    timer.unref(); // abandoned requests must not keep the CLI alive
    pending.set(id, { ok, fail, method, timer });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  return { send, on: (fn) => (listeners.add(fn), () => listeners.delete(fn)), close: () => ws.close() };
}

const extOf = (url: string): string | undefined => (url.match(/^chrome-extension:\/\/([a-p]{32})\//) || [])[1];
// A worker caught while starting can sit paused "waiting for debugger" and never answer evaluate; release it (no-op otherwise).
const attachTo = async (c: Conn, targetId: string): Promise<{ sessionId: string }> => {
  const r = await c.send('Target.attachToTarget', { targetId, flatten: true });
  await c.send('Runtime.runIfWaitingForDebugger', {}, r.sessionId).catch(() => {});
  return r;
};

export async function targets(c: Conn, extId?: string): Promise<Target[]> {
  const { targetInfos } = await c.send('Target.getTargets');
  return (targetInfos as Target[]).filter((t) => extOf(t.url) && (!extId || extOf(t.url) === extId))
    .map(({ targetId, type, url, title }) => ({ targetId, type, url, title }));
}

export async function tabs(c: Conn): Promise<Omit<Target, 'type'>[]> {
  const { targetInfos } = await c.send('Target.getTargets');
  return (targetInfos as Target[]).filter((t) => t.type === 'page').map(({ targetId, url, title }) => ({ targetId, url, title }));
}

export async function pageTarget(c: Conn, q?: string) {
  if (!q) throw new Error('missing <tab> (targetId or URL/title substring, see `tabs`)');
  const all = await tabs(c);
  const hits = all.filter((t) => t.targetId === q).concat(all.filter((t) => t.targetId !== q && (t.url.includes(q) || t.title.includes(q))));
  if (hits.length === 1 || hits[0]?.targetId === q) return hits[0];
  throw new Error(hits.length ? `ambiguous tab "${q}": ${hits.map((t) => `${t.targetId} ${t.url}`).join(', ')}` : `no tab matches "${q}"`);
}

// Evaluate and return a JSON value; a promise left as the completion value is awaited too (replMode does not unwrap it).
async function run(c: Conn, sessionId: string, expression: string): Promise<Json> {
  const fail = (r: Json) => { if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r; };
  let r = fail(await c.send('Runtime.evaluate', { expression, awaitPromise: true, replMode: true }, sessionId));
  if (r.result.subtype === 'promise') r = fail(await c.send('Runtime.awaitPromise', { promiseObjectId: r.result.objectId, returnByValue: true }, sessionId));
  else if (r.result.objectId) r = fail(await c.send('Runtime.callFunctionOn', { objectId: r.result.objectId, functionDeclaration: 'function () { return this; }', returnByValue: true }, sessionId));
  return r.result.value;
}

// Session inside the extension: its service worker if running, else a background tab on its manifest.json (has chrome.* too).
async function attach(c: Conn, extId: string) {
  const ts = await targets(c, extId);
  let t: { targetId: string } | undefined = ts.find((x) => x.type === 'service_worker') || ts.find((x) => x.type === 'page' && !x.url.endsWith('/manifest.json')); // skip our own closing temp tabs
  let opened: string | undefined;
  if (!t) {
    const url = `chrome-extension://${extId}/manifest.json`;
    ({ targetId: opened } = await c.send('Target.createTarget', { url, background: true }));
    t = { targetId: opened! };
  }
  const { sessionId } = await attachTo(c, t.targetId);
  const done = () => (opened ? c.send('Target.closeTarget', { targetId: opened }) : c.send('Target.detachFromTarget', { sessionId })).catch(() => {});
  // Short tries: an evaluate sent while the tab still navigates never returns (Chrome 157.0.8103.51), so don't wait on one.
  for (let i = 0; opened; i++) {
    // the navigation swaps to an extension renderer that may start paused for the attached debugger
    await c.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
    const v = await Promise.race([
      c.send('Runtime.evaluate', { expression: 'location.protocol + document.readyState', returnByValue: true }, sessionId).then((r) => r.result.value, () => null),
      sleep(1000).then(() => null),
    ]);
    if (v === 'chrome-extension:complete') break;
    if (i > 15) { await done(); throw new Error(`extension ${extId} is not installed or not enabled`); }
    await sleep(100);
  }
  return { sessionId, done };
}

export async function evaluate(c: Conn, extId: string, expression: string) {
  const { sessionId, done } = await attach(c, extId);
  try { return await run(c, sessionId, expression); } finally { await done(); }
}

export async function evalPage(c: Conn, q: string, expression: string) {
  const { sessionId } = await attachTo(c, (await pageTarget(c, q)).targetId);
  try { return await run(c, sessionId, expression); } finally { await c.send('Target.detachFromTarget', { sessionId }).catch(() => {}); }
}

const AREAS = ['local', 'sync', 'session', 'managed'];
const area = (a: string) => { if (!AREAS.includes(a)) throw new Error(`area must be one of ${AREAS.join('|')}`); return a; };
export const getStorage = (c: Conn, extId: string, a = 'local', keys: string[] = []) => evaluate(c, extId, `chrome.storage.${area(a)}.get(${keys.length ? JSON.stringify(keys) : 'null'})`);
export const setStorage = (c: Conn, extId: string, a: string, obj: object) => evaluate(c, extId, `chrome.storage.${area(a)}.set(${JSON.stringify(obj)}).then(() => chrome.storage.${a}.get(null))`);

// Bridge commands straight over CDP: in the worker if it runs, else via a bridge page that messages (and wakes) the worker.
export async function hands(c: Conn, cmd: string, args: object = {}) {
  try { return await c.send('Hands.run', { cmd, args }); } catch (e) { if (!/wasn't found/.test((e as Error).message)) throw e; } // no extension route
  const m = JSON.stringify({ cmd, args });
  return evaluate(c, BRIDGE, `typeof commands === 'object'
    ? (() => { const m = ${m}; if (!commands[m.cmd]) throw new Error('unknown cmd ' + m.cmd + ', known: ' + Object.keys(commands)); return commands[m.cmd](m.args, {}); })()
    : new Promise((ok, no) => chrome.runtime.sendMessage(${m}, (r) => r && r.ok ? ok(r.result) : no(new Error(r ? r.error : chrome.runtime.lastError?.message))))`);
}

// management.uninstall on another extension needs a user gesture + Chrome's confirm dialog; uninstallSelf needs neither,
// so we make the target call it from inside. Verified through the bridge (gone from `get`).
export async function uninstall(c: Conn, extId: string, { force = false } = {}) {
  if (!force && (extId === BRIDGE || extId === 'fcoeoabgfenejglbffodgkkbkcdhcgfn')) throw new Error('refusing to uninstall the bridge or Claude in Chrome without --force');
  const { sessionId, done } = await attach(c, extId);
  // the context dies with the extension, so the evaluate may never answer
  await Promise.race([c.send('Runtime.evaluate', { expression: 'chrome.management.uninstallSelf()', awaitPromise: true }, sessionId).catch(() => {}), sleep(3000)]);
  await done();
  for (let i = 0; i < 30; i++) {
    try { await hands(c, 'get', { id: extId }); } catch (e) { if (/no extension matches/.test((e as Error).message)) return { uninstalled: extId }; throw e; }
    await sleep(200);
  }
  throw new Error(`${extId} is still installed after uninstallSelf`);
}

// Runtime.enable replays messages buffered since the context started, so startup errors show up too.
export async function logs(c: Conn, extId: string, seconds = 3) {
  const ts = await targets(c, extId);
  if (!ts.length) throw new Error('extension has no running service worker/pages - reload it with the bridge (or open its popup), then run logs again');
  const out: { level: string; text: string; at: string }[] = [], sessions = new Map<string | undefined, string>();
  const off = c.on(({ method, params, sessionId }) => {
    const where = sessions.get(sessionId);
    if (!where) return;
    if (method === 'Runtime.consoleAPICalled') {
      const f = params.stackTrace?.callFrames?.[0];
      out.push({ level: params.type, text: params.args.map((a: Json) => a.value ?? a.description ?? a.type).join(' '), at: f ? `${f.url}:${f.lineNumber + 1}` : where });
    } else if (method === 'Runtime.exceptionThrown') {
      const d = params.exceptionDetails;
      out.push({ level: 'exception', text: d.exception?.description || d.text, at: `${d.url || where}:${d.lineNumber + 1}` });
    } else if (method === 'Log.entryAdded') {
      out.push({ level: params.entry.level, text: params.entry.text, at: params.entry.url || where });
    }
  });
  try {
    for (const t of ts) {
      const { sessionId } = await attachTo(c, t.targetId);
      sessions.set(sessionId, t.url);
      await c.send('Runtime.enable', {}, sessionId);
      await c.send('Log.enable', {}, sessionId).catch(() => {}); // not every target type has Log
    }
    await sleep(seconds * 1000);
  } finally { off(); }
  return out;
}

type Req = { id: string; method: string; url: string; type: string; postData?: string; status?: number; mime?: string; failed?: string; body?: string };
export async function net(c: Conn, q: string, { seconds = 5, reload = false, bodies }: { seconds?: number; reload?: boolean; bodies?: string } = {}) {
  const { sessionId } = await attachTo(c, (await pageTarget(c, q)).targetId);
  const reqs = new Map<string, Req>();
  const off = c.on(({ method, params: p, sessionId: s }) => {
    if (s !== sessionId) return;
    if (method === 'Network.requestWillBeSent') reqs.set(p.requestId, { id: p.requestId, method: p.request.method, url: p.request.url, type: p.type, postData: p.request.postData?.slice(0, 2000) });
    else if (method === 'Network.responseReceived' && reqs.has(p.requestId)) Object.assign(reqs.get(p.requestId)!, { status: p.response.status, mime: p.response.mimeType });
    else if (method === 'Network.loadingFailed' && reqs.has(p.requestId)) reqs.get(p.requestId)!.failed = p.errorText;
  });
  try {
    await c.send('Network.enable', {}, sessionId);
    if (reload) await c.send('Page.reload', {}, sessionId);
    await sleep(seconds * 1000);
    const out = [...reqs.values()];
    const re = bodies && new RegExp(bodies);
    for (const r of out) {
      if (!re || !re.test(r.url) || !r.status) continue;
      try {
        const b = await c.send('Network.getResponseBody', { requestId: r.id }, sessionId);
        r.body = b.base64Encoded ? `[base64 ${b.body.length} chars]` : b.body.slice(0, 20000);
      } catch (e) { r.body = `[unavailable: ${(e as Error).message}]`; }
    }
    return out;
  } finally { off(); await c.send('Target.detachFromTarget', { sessionId }).catch(() => {}); }
}

export async function recover(c: Conn, q: string) {
  const t = await pageTarget(c, q);
  const { targetId } = await c.send('Target.createTarget', { url: t.url });
  await c.send('Target.closeTarget', { targetId: t.targetId }); // browser-side: works while the renderer hangs
  return { closed: t.targetId, opened: targetId as string, url: t.url };
}

// Runs in the page: `css` selector or `text=<visible text>` (case-insensitive, innermost match) -> center point of the element.
// Serialized with toString(): type stripping leaves plain JS, so it must not reference anything outside itself.
function findEl(q: string) {
  const label = (e: Element) => ((e as HTMLElement).innerText || (e as HTMLInputElement).value || e.getAttribute('aria-label') || '');
  let el: Element | null | undefined;
  if (q.startsWith('text=')) {
    const t = q.slice(5).trim().toLowerCase();
    const has = (e: Element) => e.checkVisibility() && label(e).toLowerCase().includes(t);
    const hits = [...document.querySelectorAll('body *')].filter((e) => has(e) && ![...e.children].some(has));
    if (hits.length > 1) throw new Error(`ambiguous ${q}: ${hits.slice(0, 5).map((e) => `<${e.tagName.toLowerCase()}> "${label(e).trim().slice(0, 60)}"`).join(', ')} - use a css selector`);
    el = hits[0];
  } else el = document.querySelector(q);
  if (!el) throw new Error('no element matches ' + q);
  el.scrollIntoView({ block: 'center' });
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2, el: `<${el.tagName.toLowerCase()}> "${label(el).trim().slice(0, 60)}"` };
}

// Real input events (isTrusted + user activation): file choosers, Google account chooser and consent checkboxes ignore el.click().
async function clickIn(c: Conn, sessionId: string, q: string): Promise<string> {
  const p: ReturnType<typeof findEl> = await run(c, sessionId, `(${findEl})(${JSON.stringify(q)})`);
  for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 }, sessionId);
  return p.el;
}

// shortcut: top document only (no iframes / shadow DOM, e.g. Google One Tap iframe or iframe cookie banners); add frame targeting when needed.
export async function click(c: Conn, q: string, sel: string) {
  if (!sel) throw new Error('missing <css | text=...>');
  const { sessionId } = await attachTo(c, (await pageTarget(c, q)).targetId);
  try { return { clicked: await clickIn(c, sessionId, sel) }; } finally { await c.send('Target.detachFromTarget', { sessionId }).catch(() => {}); }
}

// Intercepts the page's next file-chooser (incl. ones a click creates on the fly) and fills it - no OS dialog.
// Without `click`, waits for someone (e.g. Claude in Chrome's computer tool) to click the upload button.
export async function upload(c: Conn, q: string, files: string[], { click, timeout = 30 }: { click?: string; timeout?: number } = {}) {
  if (!files.length) throw new Error('give at least one file');
  const abs = files.map((f) => resolvePath(f));
  abs.forEach((f) => { if (!existsSync(f)) throw new Error(`file not found: ${f}`); });
  const { sessionId } = await attachTo(c, (await pageTarget(c, q)).targetId);
  let off = () => true;
  try {
    await c.send('Page.enable', {}, sessionId);
    await c.send('Page.setInterceptFileChooserDialog', { enabled: true }, sessionId);
    const opened = new Promise<{ backendNodeId: number; mode: string }>((ok, no) => {
      const t = setTimeout(() => no(new Error(`no file chooser opened within ${timeout}s`)), timeout * 1000);
      off = c.on(({ method, params, sessionId: s }) => { if (s === sessionId && method === 'Page.fileChooserOpened') { clearTimeout(t); ok(params); } });
    });
    opened.catch(() => {});
    if (click) await clickIn(c, sessionId, click);
    const { backendNodeId, mode } = await opened;
    if (mode === 'selectSingle' && abs.length > 1) throw new Error('this input accepts a single file');
    await c.send('DOM.setFileInputFiles', { files: abs, backendNodeId }, sessionId);
    return { files: abs, mode };
  } finally {
    off();
    await c.send('Page.setInterceptFileChooserDialog', { enabled: false }, sessionId).catch(() => {});
    await c.send('Target.detachFromTarget', { sessionId }).catch(() => {});
  }
}

export async function open(c: Conn, url: string) {
  if (!url) throw new Error('missing <url>');
  const { targetId } = await c.send('Target.createTarget', { url });
  return { targetId: targetId as string, url };
}

// Work out of the user's sight, in their own profile (their sign-ins): one window parked off-screen, remembered in a temp file.
// Off-screen, not minimized: Chrome 157 on Windows paints a minimized window only now and then (screenshots time out),
// an off-screen normal window always. Without --new the remembered hidden tab is navigated; a new one is made if it is gone.
const HIDDEN_STATE = join(tmpdir(), 'browser-hands-hidden.json');
const OFF = { left: -20000, top: -20000, width: 1280, height: 900 }, ON = { left: 80, top: 60, width: 1280, height: 900 };
const place = async (c: Conn, targetId: string, visible: boolean) => {
  const { windowId } = await c.send('Browser.getWindowForTarget', { targetId });
  await c.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } }); // bounds can't change while minimized
  await c.send('Browser.setWindowBounds', { windowId, bounds: visible ? ON : OFF });
  return { targetId, windowId: windowId as number, visible };
};
export async function hidden(c: Conn, url: string, { fresh = false }: { fresh?: boolean } = {}) {
  if (!url) throw new Error('missing <url>');
  let id: string | undefined;
  try { id = JSON.parse(readFileSync(HIDDEN_STATE, 'utf8')).targetId; } catch { /* first use */ }
  if (!fresh && id && (await tabs(c)).some((t) => t.targetId === id)) {
    const { sessionId } = await attachTo(c, id);
    try { const r = await c.send('Page.navigate', { url }, sessionId); if (r.errorText) throw new Error(`navigate ${url}: ${r.errorText}`); } finally { await c.send('Target.detachFromTarget', { sessionId }).catch(() => {}); }
  } else {
    ({ targetId: id } = await c.send('Target.createTarget', { url, newWindow: true, background: true, ...OFF }));
    writeFileSync(HIDDEN_STATE, JSON.stringify({ targetId: id }));
  }
  const r = await place(c, id!, false);
  return { ...r, url, rendering: await keepRendering(c, id!) };
}

// An off-screen window is "occluded": Chrome stops painting it (a screencast does not help), so
// requestAnimationFrame never fires and React/streaming pages hang half-loaded. While the page is hidden,
// requestAnimationFrame falls back to a timer. The session stays open on the shared background connection,
// so the script is injected into every page the window loads; a direct connection ends it on exit.
export const RAF_SHIM = `(() => { if (window.__bhRaf) return; window.__bhRaf = 1;
  const raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => document.visibilityState === 'hidden' ? -setTimeout(() => cb(performance.now()), 16) : raf(cb);
  window.cancelAnimationFrame = (id) => id < 0 ? clearTimeout(-id) : caf(id); })()`;
async function keepRendering(c: Conn, targetId: string): Promise<boolean> {
  let st: { targetId?: string; renderSession?: string } = {};
  try { st = JSON.parse(readFileSync(HIDDEN_STATE, 'utf8')); } catch { /* none */ }
  if (st.targetId === targetId && st.renderSession && await c.send('Runtime.evaluate', { expression: '1' }, st.renderSession).then(() => true, () => false)) return true;
  if (process.env.HANDS_DIRECT) return false;
  const { sessionId } = await attachTo(c, targetId);
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: RAF_SHIM }, sessionId);
  await c.send('Runtime.evaluate', { expression: RAF_SHIM }, sessionId);
  await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
  writeFileSync(HIDDEN_STATE, JSON.stringify({ targetId, renderSession: sessionId }));
  return true;
}
export const show = async (c: Conn, q: string) => {
  const r = await place(c, (await pageTarget(c, q)).targetId, true);
  await c.send('Target.activateTarget', { targetId: r.targetId });
  return r;
};
export const hide = async (c: Conn, q: string) => place(c, (await pageTarget(c, q)).targetId, false);

// Screenshot without focusing the tab, so a hidden window stays hidden.
export async function shot(c: Conn, q: string, file: string) {
  if (!file) throw new Error('missing <file.png>');
  const t = await pageTarget(c, q);
  const { sessionId } = await attachTo(c, t.targetId);
  try {
    // A minimized window (hidden mode over the extension) paints on demand: a capture may never answer, the next one does.
    let data: string | undefined;
    for (let i = 0; !data; i++) {
      const p = c.send('Page.captureScreenshot', { format: 'png' }, sessionId).then((r) => r.data as string);
      p.catch(() => {});
      data = i < 3 ? await Promise.race([p, sleep(1500).then(() => undefined)]) : await p;
    }
    writeFileSync(file, Buffer.from(data, 'base64'));
    return { file: resolvePath(file), url: t.url };
  } finally { await c.send('Target.detachFromTarget', { sessionId }).catch(() => {}); }
}

// insertText fires real input events, so React/Vue fields see the value (setting .value from JS often does not stick).
export async function type(c: Conn, q: string, text: string, { into }: { into?: string } = {}) {
  const { sessionId } = await attachTo(c, (await pageTarget(c, q)).targetId);
  try {
    const clicked = into ? await clickIn(c, sessionId, into) : undefined;
    await c.send('Input.insertText', { text }, sessionId);
    return { typed: text.length, into: clicked };
  } finally { await c.send('Target.detachFromTarget', { sessionId }).catch(() => {}); }
}

async function main(argv: string[]) {
  const flags: Record<string, string | true> = Object.fromEntries(argv.filter((a) => a.startsWith('--')).map((a) => { const [k, ...v] = a.slice(2).split('='); return [k, v.length ? v.join('=') : true]; }));
  const [cmd, a1, ...rest] = argv.filter((a) => !a.startsWith('--'));
  const usage = readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//   ')).map((l) => l.slice(5)).join('\n');
  const needExt = ['storage', 'set', 'logs', 'eval', 'uninstall'].includes(cmd);
  if (!cmd || (needExt && !/^[a-p]{32}$/.test(a1 || ''))) { console.error(`usage:\n${usage}`); process.exit(2); }
  const str = (v: string | true | undefined) => (typeof v === 'string' ? v : undefined);
  const cmds: Record<string, (c: Conn) => Promise<unknown>> = {
    hands: (c) => hands(c, a1, rest[0] ? JSON.parse(rest[0]) : {}),
    targets: (c) => targets(c, a1),
    storage: (c) => getStorage(c, a1, rest[0], rest.slice(1)),
    set: (c) => setStorage(c, a1, rest[0], JSON.parse(rest[1])),
    logs: (c) => logs(c, a1, Number(rest[0] || 3)),
    eval: (c) => evaluate(c, a1, rest.join(' ')),
    uninstall: (c) => uninstall(c, a1, { force: !!flags.force }),
    tabs: (c) => tabs(c),
    page: (c) => evalPage(c, a1, rest.join(' ')),
    net: (c) => net(c, a1, { seconds: Number(rest[0] || 5), reload: !!flags.reload, bodies: str(flags.bodies) }),
    recover: (c) => recover(c, a1),
    click: (c) => click(c, a1, rest.join(' ')),
    upload: (c) => upload(c, a1, rest, { click: str(flags.click), timeout: Number(flags.timeout || 30) }),
    open: (c) => open(c, a1),
    shot: (c) => shot(c, a1, rest[0]),
    hidden: (c) => hidden(c, a1, { fresh: !!flags.new }),
    show: (c) => show(c, a1),
    hide: (c) => hide(c, a1),
    type: (c) => type(c, a1, rest.join(' '), { into: str(flags.into) }),
    status: (c) => c.send('Hands.status'),
  };
  if (cmd === 'serve') return serve();
  if (cmd === 'stop') return console.log(JSON.stringify(stopDaemon()));
  if (!cmds[cmd]) { console.error(`unknown command "${cmd}"\n${usage}`); process.exit(2); }
  const c = await connect();
  try { console.log(JSON.stringify(await cmds[cmd](c), null, 2)); } finally { c.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
