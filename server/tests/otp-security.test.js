const test = require('node:test');
const assert = require('node:assert/strict');
const Otp = require('../models/Otp');
const { createOtpHash, otpHashMatches, OTP_MAX_ATTEMPTS } = require('../utils/otpSecurity');

test('OTP values are stored as keyed hashes, never as plaintext fields', () => {
  const hash = createOtpHash('123456', 'a'.repeat(40));
  assert.notEqual(hash, '123456');
  assert.equal(hash.length, 64);
  assert.equal(otpHashMatches('123456', hash, 'a'.repeat(40)), true);
  assert.equal(otpHashMatches('123457', hash, 'a'.repeat(40)), false);
  assert.equal(Otp.schema.path('otp'), undefined);
  assert.equal(Otp.schema.path('otpHash').options.select, false);
});

test('OTP helper rejects malformed codes and weak secrets', () => {
  assert.throws(() => createOtpHash('12345', 'a'.repeat(40)), /six digits/);
  assert.throws(() => createOtpHash('123456', 'short'), /32 characters/);
  assert.equal(otpHashMatches('not-an-otp', 'not-a-hash', 'a'.repeat(40)), false);
});

test('OTP documents enforce expiry and a bounded attempt counter', () => {
  assert.equal(Otp.schema.path('attempts').options.max, OTP_MAX_ATTEMPTS);
  assert.equal(Otp.schema.path('createdAt').options.expires, 300);
  assert.equal(Otp.schema.path('otpHash').isRequired, true);
});
