import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MASK, readJs, pressJs, fillJs, copyJs, googleJs } from './web.ts';

test('page snippets are valid JS even with quotes in the arguments', () => {
  for (const js of [readJs(), pressJs(`it's "x"`), pressJs('Ok', '[role=dialog]'), fillJs('#a', `v'"\``), copyJs('Copy key'), googleJs('a@b.c')])
    assert.doesNotThrow(() => new Function(`return ${js}`), js.slice(0, 60));
});

test('MASK shortens long tokens and keeps ordinary text', () => {
  const mask = eval(MASK) as (s: string) => string;
  assert.equal(mask('key sk-or-v1-0123456789abcdef0123456789 ok'), 'key sk-o…6789 ok');
  assert.equal(mask('Create API key'), 'Create API key');
});
