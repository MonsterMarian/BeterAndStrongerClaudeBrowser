// Runs the built background.js against a mocked chrome.* API (and checks the build is fresh).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FILES, build } from '../scripts/build.ts';
import { wsFrame, wsReader } from '../skills/browser-hands/cdp.ts';

const SRC = readFileSync(new URL('../skills/browser-hands/extension/background.js', import.meta.url), 'utf8');

function boot() {
  const exts = [
    { id: 'self'.padEnd(32, 'x'), name: 'Claude Browser Hands', enabled: true },
    { id: 'fcoeoabgfenejglbffodgkkbkcdhcgfn', name: 'Claude', enabled: true },
    { id: 'a'.repeat(32), name: 'uBlock Origin', enabled: true },
    { id: 'b'.repeat(32), name: 'React Developer Tools', enabled: false },
    { id: 'c'.repeat(32), name: 'Redux DevTools', enabled: true },
  ];
  const calls = [];
  let listener;
  const chrome = {
    runtime: {
      id: exts[0].id,
      getManifest: () => ({ version: '0.1.0' }),
      reload: () => calls.push(['runtime.reload']),
      onMessageExternal: { addListener: (fn) => { listener = fn; } },
      onMessage: { addListener: (fn) => { internal = fn; } },
      onStartup: { addListener: () => {} },
      getURL: (f) => `chrome-extension://test/${f}`, // fetch rejects it: not paired, link() stays idle
    },
    debugger: { onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} } },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    tabGroups: { get: async (id) => ({ id, windowId: 9 }) },
    management: {
      getAll: async () => exts.map((e) => ({ ...e })),
      get: async (id) => ({ ...exts.find((e) => e.id === id) }),
      setEnabled: async (id, on) => { calls.push([id, on]); exts.find((e) => e.id === id).enabled = on; },
    },
    tabs: {
      query: async ({ url }) => [{ id: 1, url: 'http://localhost:3000/' }, { id: 2, url: 'https://example.com/' }]
        .filter((t) => !url || t.url.startsWith(url.replace('*', '').replace('/*', ''))),
      get: async (id) => ({ id, url: 'http://localhost:3000/', windowId: 1, index: 3, active: true, groupId: id === 1 ? 5 : -1 }),
      reload: async (id, opts) => { calls.push(['reload', id, opts.bypassCache]); },
      create: async (p) => { calls.push(['create', p]); return { id: 99 }; },
      group: async (p) => { calls.push(['group', p]); },
      move: async (id, p) => { calls.push(['move', id, p]); },
      remove: async (id) => { calls.push(['remove', id]); },
      update: async (id, p) => { calls.push(['update', id, p]); return { id, active: p.active }; },
      onActivated: { addListener: () => {} },
      onUpdated: { addListener: () => {} },
    },
  };
  let internal;
  new Function('chrome', SRC)(chrome);
  const send = (cmd: string, args?: object, sender = {}) => new Promise<any>((res) => listener({ cmd, args }, sender, res));
  return { send, calls, internal: (cmd: string, args?: object) => new Promise<any>((res) => internal({ cmd, args }, {}, res)) };
}

test('ping and list', async () => {
  const { send } = boot();
  assert.deepEqual((await send('ping')).result.version, '0.1.0');
  const r = await send('list');
  assert.equal(r.ok, true);
  assert.equal(r.result.length, 5);
});

test('disable/enable by name substring', async () => {
  const { send, calls } = boot();
  assert.equal((await send('disable', { id: 'ublock' })).result.enabled, false);
  assert.equal((await send('enable', { id: 'uBlock' })).result.enabled, true);
  assert.deepEqual(calls, [['a'.repeat(32), false], ['a'.repeat(32), true]]);
});

test('reload = disable then enable', async () => {
  const { send, calls } = boot();
  const r = await send('reload', { id: 'c'.repeat(32) });
  assert.equal(r.result.enabled, true);
  assert.deepEqual(calls, [['c'.repeat(32), false], ['c'.repeat(32), true]]);
});

test('ambiguous / missing / unknown', async () => {
  const { send } = boot();
  assert.match((await send('disable', { id: 'dev' })).error, /ambiguous/);
  assert.match((await send('disable', { id: 'nope' })).error, /no extension/);
  assert.match((await send('disable', {})).error, /missing/);
  assert.match((await send('rm -rf')).error, /unknown cmd/);
});

test('tabs and refresh', async () => {
  const { send, calls } = boot();
  assert.equal((await send('tabs')).result.length, 2);
  assert.deepEqual((await send('refresh', { url: 'http://localhost:3000/*' })).result, [{ id: 1, url: 'http://localhost:3000/' }]);
  await send('refresh', { tabId: 7, bypassCache: true });
  assert.deepEqual(calls, [['reload', 1, false], ['reload', 7, true]]);
  assert.match((await send('refresh', {})).error, /tabId or args.url/);
});

test('recover reopens in place, keeps group, then removes the stuck tab', async () => {
  const { send, calls } = boot();
  assert.equal((await send('recover', { tabId: 1 })).ok, true);
  assert.deepEqual(calls, [
    ['create', { url: 'http://localhost:3000/', windowId: 1, index: 3, active: true }],
    ['group', { groupId: 5, tabIds: 99 }],
    ['remove', 1],
  ]);
  assert.match((await send('recover', {})).error, /missing args.tabId/);
});

test('adopt into caller group or explicit group', async () => {
  const { send, calls } = boot();
  assert.equal((await send('adopt', { tabId: 2 }, { tab: { groupId: 7 } })).ok, true);
  assert.deepEqual(calls, [['move', 2, { windowId: 9, index: -1 }], ['group', { groupId: 7, tabIds: 2 }]]);
  assert.match((await send('adopt', { tabId: 2 }, { tab: { groupId: -1 } })).error, /not in a tab group/);
  assert.equal((await send('adopt', { tabId: 2, groupId: 8 })).ok, true);
});

test('open creates a tab, url required', async () => {
  const { send, calls } = boot();
  assert.equal((await send('open', { url: 'chrome://extensions/' })).ok, true);
  assert.deepEqual(calls, [['create', { url: 'chrome://extensions/', active: true }]]);
  assert.match((await send('open', {})).error, /missing args.url/);
  assert.equal((await send('focus', { tabId: 4 })).result.active, true);
  assert.deepEqual(calls.at(-1), ['update', 4, { active: true }]);
});

test('internal onMessage uses the same commands', async () => {
  const { internal } = boot();
  assert.equal((await internal('list')).result.length, 5);
});

test('guards: self and Claude in Chrome', async () => {
  const { send, calls } = boot();
  assert.match((await send('disable', { id: 'Claude Browser Hands' })).error, /bridge itself/);
  assert.equal((await send('reload', { id: 'Claude Browser Hands' })).result.reloading, true); // self-reload allowed
  await new Promise((r) => setTimeout(r, 250));
  assert.deepEqual(calls.splice(0), [['runtime.reload']]);
  assert.match((await send('reload', { id: 'fcoeoabgfenejglbffodgkkbkcdhcgfn' })).error, /force/);
  assert.deepEqual(calls, []);
  assert.equal((await send('disable', { id: 'fcoeoabgfenejglbffodgkkbkcdhcgfn', force: true })).ok, true);
});

test('extension .js is built from the current src/extension/*.ts (run `npm run build`)', () => {
  for (const f of FILES) assert.equal(readFileSync(new URL(`../skills/browser-hands/extension/${f}.js`, import.meta.url), 'utf8'), build(f), f);
});

test('websocket frames: masked client frames of every length class, split across chunks, ping answered', () => {
  const got: string[] = [], ctl: number[] = [];
  const read = wsReader((t) => got.push(t), (op) => ctl.push(op));
  const mask = Buffer.from([1, 2, 3, 4]);
  const texts = ['hi', 'x'.repeat(200), 'y'.repeat(70000)];
  const wire = Buffer.concat([...texts.map((t) => wsFrame(Buffer.from(t), 1, mask)), wsFrame(Buffer.alloc(0), 9, mask)]);
  for (let i = 0; i < wire.length; i += 999) read(wire.subarray(i, i + 999));
  assert.deepEqual(got, texts);
  assert.deepEqual(ctl, [9]);
  const out: string[] = [];
  wsReader((t) => out.push(t), () => {})(wsFrame(Buffer.from('z'.repeat(300)))); // unmasked server frame
  assert.equal(out[0].length, 300);
});

test('bridgeDir: finds the folder Chrome loaded the bridge from, in the last used profile', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { bridgeDir } = await import('../skills/browser-hands/cdp.ts');
  const ud = mkdtempSync(join(tmpdir(), 'bd-')), id = 'ahpnamikcofnoeieghfbngknbcojihol';
  mkdirSync(join(ud, 'Profile 2'));
  writeFileSync(join(ud, 'Local State'), JSON.stringify({ profile: { last_used: 'Profile 2' } }));
  assert.equal(bridgeDir(ud), null, 'not installed, not the default profile: no guess');
  writeFileSync(join(ud, 'Profile 2', 'Preferences'), JSON.stringify({ extensions: { settings: { [id]: { path: join(ud, 'copy') } } } }));
  assert.equal(bridgeDir(ud), join(ud, 'copy'));
  writeFileSync(join(ud, 'Profile 2', 'Secure Preferences'), JSON.stringify({ extensions: { settings: { [id]: { path: `${id}\\0.7.0_0` } } } }));
  assert.equal(bridgeDir(ud), join(ud, 'Profile 2', 'Extensions', `${id}\\0.7.0_0`));
});
