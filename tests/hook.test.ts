// The no-give-up hook: what counts as missing access / giving up, and the exact command from hooks/hooks.json end to end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { noAccess, gaveUp, decide, reminder, TOOLS } from '../hooks/no-give-up.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('missing capability vs. a decision', () => {
  for (const t of ['Browser extension is not connected', 'EACCES: permission denied, open x', 'HTTP 403 Forbidden', "'jq' is not recognized as an internal or external command", 'bash: rg: command not found', 'Cannot access chrome:// URL', 'Timed out: renderer may be frozen'])
    assert.ok(noAccess(t), t);
  for (const t of ["The user doesn't want to proceed with this tool use", 'Permission to use Bash has been denied.', 'Blocked by hook: no force push', 'Interrupted by user', 'ok: 3 files written'])
    assert.ok(!noAccess(t), t);
});

test('giving up, in English and Czech', () => {
  for (const t of ["I can't open chrome://extensions from here.", 'Bohužel to nelze, nemám přístup k té stránce.', 'Tohle nemůžu udělat.', "You'll need to click Allow yourself.", 'Musíte to nastavit ručně.'])
    assert.ok(gaveUp(t), t);
  for (const t of ['Hotovo, testy prošly.', 'Done: the bridge reloads itself.', 'Neleze mi to do hlavy', 'The user denied the push, so I cannot push.',
    `Hook reaguje na „nemám přístup“ a "I can't" jen mimo citace.`, 'Spusť `nelze-test.ts`.', '```\nI cannot\n```'])
    assert.equal(gaveUp(t), null, t);
});

test('decide: failure, MCP reply, stop (once)', () => {
  const f: any = decide({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', error: 'gh: command not found' });
  assert.match(f.hookSpecificOutput.additionalContext, /self-tooling/);
  assert.equal(f.hookSpecificOutput.hookEventName, 'PostToolUseFailure');
  assert.equal(decide({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', error: 'gh: command not found', is_interrupt: true }), null);
  assert.equal(decide({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', error: 'Exit code 1: 2 tests failed' }), null);
  assert.ok(decide({ hook_event_name: 'PostToolUse', tool_name: 'mcp__claude-in-chrome__tabs_context_mcp', tool_response: [{ type: 'text', text: 'Browser extension is not connected' }] }));
  assert.equal(decide({ hook_event_name: 'PostToolUse', tool_name: 'mcp__x__read', tool_response: 'access denied '.repeat(200) }), null, 'long content is data');
  const s: any = decide({ hook_event_name: 'Stop', last_assistant_message: 'Bohužel nelze otevřít chrome://extensions.' });
  assert.equal(s.decision, 'block');
  assert.equal(decide({ hook_event_name: 'Stop', stop_hook_active: true, last_assistant_message: 'nelze' }), null);
});

test('Stop reads the last reply from the transcript when the input lacks it', () => {
  const p = join(mkdtempSync(join(tmpdir(), 'hook-')), 't.jsonl');
  writeFileSync(p, [
    { type: 'assistant', message: { content: [{ type: 'text', text: "I can't do that" }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use' }, { type: 'text', text: 'Done.' }] } },
  ].map((e) => JSON.stringify(e)).join('\n'));
  assert.equal(decide({ hook_event_name: 'Stop', transcript_path: p }), null);
});

test('the command in hooks.json runs the hook (Windows path in CLAUDE_PLUGIN_ROOT, stdin JSON)', () => {
  const { hooks } = JSON.parse(readFileSync(join(ROOT, 'hooks', 'hooks.json'), 'utf8'));
  const cmd: string = hooks.PostToolUseFailure[0].hooks[0].command;
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: ROOT };
  const out = execSync(cmd, { env, input: JSON.stringify({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', error: 'Browser extension is not connected' }) }).toString();
  assert.match(JSON.parse(out).hookSpecificOutput.additionalContext, /browser-hands/);
  assert.equal(execSync(cmd, { env, input: '{"hook_event_name":"Stop","last_assistant_message":"Done."}' }).toString(), '');
  assert.equal(execSync(cmd, { env, input: 'not json' }).toString(), '', 'silent on bad input');
});

test('reminder lists the tools inside the plugin (tools/ and tools/local/) and says the clone is editable', () => {
  assert.equal(TOOLS, join(ROOT, 'tools'));
  const local = join(TOOLS, 'local'), probe = join(local, 'zz-probe-tool.ts');
  mkdirSync(local, { recursive: true });
  writeFileSync(probe, '// probe\n');
  try {
    const r = reminder('x.');
    assert.match(r, /local\/zz-probe-tool\.ts/);
    assert.ok(!r.includes('README.md'), 'README is not a tool');
    assert.match(r, /git clone you may change/);
  } finally { rmSync(probe); }
});
