import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startsWith } from './fetch-file.ts';

test('startsWith checks the magic bytes only when asked', () => {
  assert.equal(startsWith(Buffer.from('%PDF-1.7 ...'), '%PDF'), true);
  assert.equal(startsWith(Buffer.from('<!DOCTYPE html>'), '%PDF'), false);
  assert.equal(startsWith(Buffer.from('anything')), true);
  assert.equal(startsWith(Buffer.from('%P'), '%PDF'), false);
});
