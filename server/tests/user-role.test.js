const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../models/User');
const { USER_ROLES } = require('../models/User');

function candidate(role) {
  return new User({
    fullName: 'Test Account',
    email: 'test@example.com',
    contact: '01700000000',
    dob: '01011990',
    role,
    password: 'not-a-real-password-hash'
  });
}

test('User schema accepts only explicitly supported marketplace roles', () => {
  for (const role of USER_ROLES) {
    assert.equal(candidate(role).validateSync(), undefined, `expected ${role} to be valid`);
  }
});

test('User schema rejects caller-invented and privileged unknown roles', () => {
  for (const role of ['superadmin', 'root', 'moderator', 'Admin', '']) {
    const error = candidate(role).validateSync();
    assert.ok(error, `expected ${JSON.stringify(role)} to be rejected`);
    assert.ok(error.errors.role, 'role enum validation should report the invalid role');
  }
});
