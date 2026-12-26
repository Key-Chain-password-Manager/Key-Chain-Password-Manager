const test = require('node:test');
const assert = require('node:assert/strict');
const { WAKE_URL, isWakeArgument, hasWakeRequest } = require('../electron/wake-protocol');

test('accepts only the exact wake URL', () => {
  assert.equal(WAKE_URL, 'keychain://wake');
  assert.equal(isWakeArgument('keychain://wake'), true);
  assert.equal(isWakeArgument('KEYCHAIN://WAKE'), true);
  assert.equal(isWakeArgument(' keychain://wake/ '), true);
});

test('rejects unknown, credential-bearing, or malformed protocol URLs', () => {
  for (const value of [
    '',
    null,
    undefined,
    123,
    'keychain://unlock',
    'keychain://wake?password=secret',
    'keychain://wake/evil',
    'https://example.com',
    'keychain://wake.exe',
  ]) {
    assert.equal(isWakeArgument(value), false, `should reject ${String(value)}`);
  }
});

test('detects wake requests inside process argv', () => {
  assert.equal(hasWakeRequest(['C:\\Program Files\\Key-Chain\\Key-Chain.exe']), false);
  assert.equal(
    hasWakeRequest(['C:\\Program Files\\Key-Chain\\Key-Chain.exe', 'keychain://wake']),
    true,
  );
  assert.equal(hasWakeRequest(['keychain://wake?token=abc']), false);
  assert.equal(hasWakeRequest(null), false);
});
