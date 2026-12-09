import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insertSecret, mask } from './save-secret.ts';

const yaml = `providers:
  - id: groq
    base_url: https://x/<ACCOUNT_ID>/v1
    api_keys:
      - "PASTE_KEY_HERE"

  # 3. next
  - id: cerebras
    api_keys:
      - "PASTE_KEY_HERE"
`;

test('fills the placeholder in the anchor block only', () => {
  const out = insertSecret(yaml, 'id: cerebras', 'PASTE_KEY_HERE', 'csk-abcdefgh1234');
  assert.match(out, /id: groq[\s\S]*"PASTE_KEY_HERE"[\s\S]*id: cerebras[\s\S]*"csk-abcdefgh1234"/);
  assert.equal(insertSecret(yaml, 'id: groq', '<ACCOUNT_ID>', 'abcdef123456').includes('x/abcdef123456/v1'), true);
});

test('never crosses into the next block, refuses junk and duplicates', () => {
  const once = insertSecret(yaml, 'id: groq', 'PASTE_KEY_HERE', 'gsk_abcdefgh1234');
  assert.throws(() => insertSecret(once, 'id: groq', 'PASTE_KEY_HERE', 'gsk_zzzzzzzz9999'), /no "PASTE_KEY_HERE" left/);
  assert.throws(() => insertSecret(once, 'id: cerebras', 'PASTE_KEY_HERE', 'gsk_abcdefgh1234'), /already in the file/);
  assert.throws(() => insertSecret(yaml, 'id: groq', 'PASTE_KEY_HERE', 'has space x'), /refusing/);
  assert.throws(() => insertSecret(yaml, 'id: nope', 'PASTE_KEY_HERE', 'abcdefgh1234'), /anchor not found/);
  assert.equal(mask('gsk_abcdefgh1234'), 'gsk_…1234');
});
