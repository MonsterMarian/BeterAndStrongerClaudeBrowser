// Claude Browser Hands: command bridge to chrome.management / chrome.tabs.
// Callers: pages allowed by externally_connectable and this extension's own contexts (cdp.ts `hands`).
// Message: { cmd, args } -> reply { ok: true, result } | { ok: false, error }.
// Source of skills/browser-hands/extension/background.js (npm run build). Classic script: cdp.ts `hands` reads the global `commands`.

type Ext = chrome.management.ExtensionInfo;
type Tab = chrome.tabs.Tab;
type Args = { id?: string; force?: boolean; url?: string; active?: boolean; tabId?: number; groupId?: number; bypassCache?: boolean };
type Command = (args: Args, sender?: chrome.runtime.MessageSender) => Promise<unknown>;

const CLAUDE_IN_CHROME = 'fcoeoabgfenejglbffodgkkbkcdhcgfn';

const pick = (e: Ext) => ({
  id: e.id, name: e.name, version: e.version, enabled: e.enabled, type: e.type,
  installType: e.installType, mayDisable: e.mayDisable, disabledReason: e.disabledReason,
  icons: (e.icons || []).map((i) => i.size),
});
const pickTab = ({ id, windowId, groupId, url, pendingUrl, title, active }: Tab) => ({ id, windowId, groupId, url: url || pendingUrl, title, active });

// Accepts an extension id or a unique case-insensitive name substring.
async function resolve(q?: string): Promise<Ext> {
  if (!q) throw new Error('missing args.id (extension id or name)');
  const all = await chrome.management.getAll();
  const byId = all.find((e) => e.id === q);
  if (byId) return byId;
  const hits = all.filter((e) => e.name.toLowerCase().includes(String(q).toLowerCase()));
  if (hits.length === 1) return hits[0];
  throw new Error(hits.length ? `ambiguous "${q}": ${hits.map((e) => `${e.name} (${e.id})`).join(', ')}` : `no extension matches "${q}"`);
}

// Turning off Claude in Chrome or this bridge cuts the agent's own hands; require explicit force.
function guard(ext: Ext, force?: boolean) {
  if (ext.id === chrome.runtime.id) throw new Error('refusing to toggle the bridge itself');
  if (ext.id === CLAUDE_IN_CHROME && !force) throw new Error('refusing to toggle Claude in Chrome without args.force=true (it would drop the MCP connection)');
}

async function setEnabled(ext: Ext, on: boolean) {
  await chrome.management.setEnabled(ext.id, on);
  return pick(await chrome.management.get(ext.id));
}

const needTab = (tabId?: number): number => { if (!tabId) throw new Error('missing args.tabId (see `tabs`)'); return tabId; };

const commands: Record<string, Command> = {
  ping: async () => ({ id: chrome.runtime.id, version: chrome.runtime.getManifest().version }),
  list: async () => (await chrome.management.getAll()).map(pick),
  get: async ({ id }) => pick(await resolve(id)),
  enable: async ({ id, force }) => { const e = await resolve(id); guard(e, force); return setEnabled(e, true); },
  disable: async ({ id, force }) => { const e = await resolve(id); guard(e, force); return setEnabled(e, false); },
  // Disable + enable restarts the extension (fresh service worker, JS re-read from disk); manifest edits still need chrome://extensions reload.
  reload: async ({ id, force }) => {
    const e = await resolve(id);
    // Self: full reload from disk (manifest + worker), so an updated bridge needs no click on chrome://extensions. Reply first, then reload.
    if (e.id === chrome.runtime.id) { setTimeout(() => chrome.runtime.reload(), 200); return { ...pick(e), reloading: true }; }
    guard(e, force); await setEnabled(e, false); return setEnabled(e, true);
  },
  // Extensions may open chrome:// pages that Claude in Chrome cannot navigate to (e.g. chrome://extensions/?id=<id>).
  open: async ({ url, active = true }) => { if (!url) throw new Error('missing args.url'); return pickTab(await chrome.tabs.create({ url, active })); },
  focus: async ({ tabId }) => pickTab(await chrome.tabs.update(needTab(tabId), { active: true }) as Tab),
  tabs: async ({ url }) => (await chrome.tabs.query(url ? { url } : {})).map(pickTab),
  // Reloads tabs by id or match pattern (e.g. "*://localhost/*") so content scripts of a reloaded extension get re-injected.
  refresh: async ({ tabId, url, bypassCache = false }) => {
    if (!tabId && !url) throw new Error('give args.tabId or args.url (match pattern, e.g. "*://localhost/*")');
    const tabs = tabId ? [await chrome.tabs.get(tabId)] : await chrome.tabs.query({ url });
    await Promise.all(tabs.map((t) => chrome.tabs.reload(t.id!, { bypassCache })));
    return tabs.map((t) => ({ id: t.id, url: t.url }));
  },
  // Frozen renderer: reopen the same URL at the same spot (and tab group), then kill the stuck tab. Browser-side, so it works while the page hangs.
  recover: async ({ tabId }) => {
    const old = await chrome.tabs.get(needTab(tabId));
    const fresh = await chrome.tabs.create({ url: old.pendingUrl || old.url, windowId: old.windowId, index: old.index, active: old.active });
    if (old.groupId !== -1) await chrome.tabs.group({ groupId: old.groupId, tabIds: fresh.id! }); // before remove: the group dies with its last tab
    await chrome.tabs.remove(old.id!);
    return pickTab(await chrome.tabs.get(fresh.id!));
  },
  // Move any tab into a tab group (default: the caller's group = Claude in Chrome's MCP group) so Claude can drive it.
  adopt: async ({ tabId, groupId }, sender) => {
    const gid = groupId ?? sender?.tab?.groupId;
    if (gid == null || gid === -1) throw new Error('caller tab is not in a tab group; pass args.groupId (tabGroupId from tabs_context_mcp)');
    const { windowId } = await chrome.tabGroups.get(gid);
    await chrome.tabs.move(needTab(tabId), { windowId, index: -1 });
    await chrome.tabs.group({ groupId: gid, tabIds: tabId! });
    return pickTab(await chrome.tabs.get(tabId!));
  },
};

function handle(msg: { cmd?: string; args?: Args } | undefined, sender: chrome.runtime.MessageSender, reply: (r: unknown) => void) {
  const fn = msg?.cmd ? commands[msg.cmd] : undefined;
  if (!fn) { reply({ ok: false, error: `unknown cmd "${msg && msg.cmd}", known: ${Object.keys(commands).join(', ')}` }); return; }
  fn(msg!.args || {}, sender).then(
    (result) => reply({ ok: true, result }),
    (e) => reply({ ok: false, error: String((e && e.message) || e) }),
  );
  return true; // async reply
}
chrome.runtime.onMessageExternal.addListener(handle);
chrome.runtime.onMessage.addListener(handle); // own pages only (no content scripts): lets cdp.ts wake the worker

// --- cdp.ts without remote debugging: no "Allow remote debugging?" dialog ---
// cdp.ts's background process (`cdp.ts serve`) listens on 127.0.0.1 and writes pair.json (port + secret) into this
// folder; we connect to it and run its CDP calls through chrome.debugger. Both sides prove they know the secret before
// any call runs, so neither a web page nor a squatter on the port can drive the browser.
// Browser-level methods are emulated with chrome.tabs/windows; what chrome.debugger may not do (other extensions,
// chrome:// pages) is answered with `fallback`, and cdp.ts then uses remote debugging for that call.
type Params = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const hmac = async (key: string, data: string) => {
  const enc = new TextEncoder(), k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
};
const fallback = (message: string) => Object.assign(new Error(message), { fallback: true });
const aliases = new Map<string, string>(); // our sessionId -> targetId (one chrome.debugger attach per target, many sessions)
let linked: WebSocket | null = null, trying = false, lastTry = 0;

const findTarget = async (targetId: string) => {
  const t = (await chrome.debugger.getTargets()).find((x) => x.id === targetId);
  if (!t) throw new Error(`No target with given id ${targetId}`);
  return t;
};
const tabOf = async (targetId: string) => { const t = await findTarget(targetId); if (t.tabId == null) throw fallback(`target ${targetId} is not a tab`); return t.tabId; };
const targetOfTab = async (tabId: number) => {
  for (let i = 0; i < 50; i++) {
    const t = (await chrome.debugger.getTargets()).find((x) => x.tabId === tabId);
    if (t) return t.id;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw new Error(`tab ${tabId} has no debugger target`);
};
// cdp.ts parks hidden windows far off-screen; the windows API refuses that (bounds must be 50% on screen), so they get
// minimized instead: still renders (requestAnimationFrame runs), screenshots need a retry (cdp.ts shot does it).
const offScreen = (b: Params) => typeof b.left === 'number' && b.left < -10000;
const winBounds = (w: chrome.windows.Window) => ({ left: w.left, top: w.top, width: w.width, height: w.height, windowState: w.state });

const browserMethods: Record<string, (p: Params) => Promise<unknown>> = {
  'Target.getTargets': async () => ({
    targetInfos: (await chrome.debugger.getTargets()).map((t) => ({ targetId: t.id, type: t.type === 'worker' ? 'service_worker' : t.type, url: t.url, title: t.title, attached: t.attached })),
  }),
  'Target.createTarget': async ({ url, newWindow, background, left, top, width, height }) => {
    if (newWindow && offScreen({ left })) {
      // A window created minimized is never painted (screenshots never come, seen in Chrome 157 on Windows): open it
      // normally, unfocused, and minimize it as soon as it exists - visible for ~0.3 s.
      const w = await chrome.windows.create({ url, focused: false, width, height }).catch(() => chrome.windows.create({ url, focused: false }));
      const targetId = await targetOfTab(w!.tabs![0].id!);
      await chrome.windows.update(w!.id!, { state: 'minimized' });
      return { targetId };
    }
    const tab = newWindow
      ? (await chrome.windows.create({ url, focused: !background, left, top, width, height }))!.tabs![0]
      : await chrome.tabs.create({ url, active: !background });
    return { targetId: await targetOfTab(tab.id!) };
  },
  'Target.closeTarget': async ({ targetId }) => { await chrome.tabs.remove(await tabOf(targetId)); return { success: true }; },
  'Target.activateTarget': async ({ targetId }) => {
    const tab = await chrome.tabs.update(await tabOf(targetId), { active: true });
    await chrome.windows.update(tab!.windowId, { focused: true });
    return {};
  },
  'Target.attachToTarget': async ({ targetId }) => {
    if (![...aliases.values()].includes(targetId)) {
      try { await chrome.debugger.attach({ targetId }, '1.3'); } catch (e) {
        const m = String((e as Error).message || e);
        if (!/already attached/i.test(m)) throw fallback(m); // e.g. another extension's worker: remote debugging can
      }
    }
    const sessionId = 'ext-' + hex(crypto.getRandomValues(new Uint8Array(8)));
    aliases.set(sessionId, targetId);
    return { sessionId };
  },
  'Target.detachFromTarget': async ({ sessionId }) => {
    const t = aliases.get(sessionId);
    aliases.delete(sessionId);
    if (t && ![...aliases.values()].includes(t)) await chrome.debugger.detach({ targetId: t }).catch(() => {});
    return {};
  },
  'Browser.getWindowForTarget': async ({ targetId }) => {
    const w = await chrome.windows.get((await chrome.tabs.get(await tabOf(targetId))).windowId);
    return { windowId: w.id, bounds: winBounds(w) };
  },
  'Browser.getWindowBounds': async ({ windowId }) => ({ bounds: winBounds(await chrome.windows.get(windowId)) }),
  'Browser.setWindowBounds': async ({ windowId, bounds: b }) => {
    const sized = typeof b.left === 'number' || typeof b.width === 'number';
    if (offScreen(b)) await chrome.windows.update(windowId, { state: 'minimized' });
    // cdp.ts restores ('normal') before it moves a window; a minimized one stays so until the bounds come: hiding a hidden window must not flash it
    else if (!sized && b.windowState === 'normal' && (await chrome.windows.get(windowId)).state === 'minimized') { /* wait for the bounds */ }
    else if (!sized) await chrome.windows.update(windowId, { state: b.windowState });
    else {
      try { await chrome.windows.update(windowId, { left: b.left, top: b.top, width: b.width, height: b.height, state: 'normal' }); }
      catch { await chrome.windows.update(windowId, { state: 'normal' }); } // bounds too big for this screen: restore where it was
    }
    return {};
  },
  // bridge commands straight from cdp.ts `hands`
  'Hands.run': async ({ cmd, args }) => {
    if (!commands[cmd]) throw new Error(`unknown cmd "${cmd}", known: ${Object.keys(commands).join(', ')}`);
    return commands[cmd](args || {});
  },
};

async function runCdp(method: string, params: Params, sessionId?: string) {
  if (sessionId) {
    const targetId = aliases.get(sessionId);
    if (!targetId) throw new Error(`No session with given id ${sessionId}`);
    return chrome.debugger.sendCommand({ targetId }, method, params);
  }
  const fn = browserMethods[method];
  if (!fn) throw fallback(`${method} is not available through the extension`);
  return fn(params);
}

chrome.debugger.onEvent.addListener((src, method, params) => {
  if (!linked || (src as { sessionId?: string }).sessionId) return;
  for (const [sessionId, t] of aliases) if (t === src.targetId) linked.send(JSON.stringify({ method, params, sessionId }));
});
chrome.debugger.onDetach.addListener((src) => {
  for (const [sessionId, t] of aliases) {
    if (t !== src.targetId) continue;
    aliases.delete(sessionId);
    linked?.send(JSON.stringify({ method: 'Target.detachedFromTarget', params: { sessionId, targetId: t } }));
  }
});

async function link() {
  if (linked || trying || Date.now() - lastTry < 2000) return;
  trying = true; lastTry = Date.now();
  let pair: { port: number; token: string };
  try { pair = await (await fetch(chrome.runtime.getURL('pair.json'), { cache: 'no-store' })).json(); } catch { trying = false; return; } // not paired: cdp.ts not running
  // Knock first: a refused WebSocket lands on chrome://extensions as an error, a refused no-cors fetch is just a rejection.
  try { await fetch(`http://127.0.0.1:${pair.port}/`, { mode: 'no-cors', cache: 'no-store' }); } catch { trying = false; return; } // stale pair.json
  const ws = new WebSocket(`ws://127.0.0.1:${pair.port}/ext`), mine = hex(crypto.getRandomValues(new Uint8Array(16)));
  let keep: ReturnType<typeof setInterval> | undefined, ready = false;
  ws.onopen = () => ws.send(JSON.stringify({ nonce: mine }));
  ws.onclose = () => { trying = false; clearInterval(keep); if (linked === ws) linked = null; };
  ws.onmessage = async (e) => {
    const m = JSON.parse(String(e.data));
    if (!ready) { // the daemon proves the secret first, then we do
      if (m.proof !== await hmac(pair.token, 'daemon:' + mine)) { ws.close(); return; }
      ready = true;
      ws.send(JSON.stringify({ proof: await hmac(pair.token, 'ext:' + m.nonce) }));
      linked = ws; trying = false;
      keep = setInterval(() => ws.send('{"ping":1}'), 20_000); // WebSocket traffic keeps this service worker alive
      return;
    }
    if (m.id == null) return;
    try { ws.send(JSON.stringify({ id: m.id, result: (await runCdp(m.method, m.params || {}, m.sessionId)) ?? {} })); } catch (err) {
      ws.send(JSON.stringify({ id: m.id, error: { message: String((err as Error)?.message || err) }, fallback: !!(err as { fallback?: boolean })?.fallback }));
    }
  };
}
// The worker sleeps when idle; these wake it so it finds a freshly started cdp.ts within seconds (alarm: at most 30 s).
chrome.alarms.create('hands-link', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(link);
chrome.runtime.onStartup.addListener(link);
chrome.tabs.onActivated.addListener(link);
chrome.tabs.onUpdated.addListener(link);
link();
