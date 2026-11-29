const test = require('node:test');
const assert = require('node:assert/strict');
const { bucketKey } = require('../middleware/authRateLimit');

test('rate-limit bucket keys are stable inside a window and rotate in the next window', () => {
  const windowMs = 15 * 60 * 1000;
  const first = bucketKey('login', 'email:user@example.com', windowMs, 1000);
  const sameWindow = bucketKey('login', 'email:user@example.com', windowMs, 2000);
  const nextWindow = bucketKey('login', 'email:user@example.com', windowMs, windowMs + 1000);
  assert.equal(first.key, sameWindow.key);
  assert.notEqual(first.key, nextWindow.key);
  assert.ok(first.expiresAt instanceof Date);
});

test('rate-limit keys do not disclose email or IP identifiers', () => {
  const result = bucketKey('login', 'email:person@example.com', 60000, 1000);
  assert.equal(result.key.includes('person@example.com'), false);
  assert.equal(result.key.length, 64);
});
