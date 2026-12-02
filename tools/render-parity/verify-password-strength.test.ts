// Unit tests for the Protect tool's password-strength hint
// (packages/pdf-sdk/src/tools/password-strength.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passwordStrength } from '../../packages/pdf-sdk/src/tools/password-strength.ts';

test('passwordStrength: empty, short, common and patterned passwords are weak', () => {
  assert.equal(passwordStrength('').score, 0);
  assert.equal(passwordStrength('ab1').label, 'Too short');
  for (const pw of ['password', 'Password', '12345678', 'aaaaaaaa', 'abcdefgh', 'qwerty']) {
    assert.equal(passwordStrength(pw).score, 1, pw);
  }
});

test('passwordStrength: longer + more varied scores higher', () => {
  assert.equal(passwordStrength('blue7horse').score, 2);
  assert.ok(passwordStrength('Blue7Horse!Lamp').score >= 3);
  assert.equal(passwordStrength('correct horse battery staple').score, 4);
  assert.equal(passwordStrength('correct horse battery staple').tip, '');
});
