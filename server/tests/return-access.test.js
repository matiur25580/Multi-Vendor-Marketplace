const test = require('node:test');
const assert = require('node:assert/strict');
const { getReturnQueryForRole } = require('../utils/marketplacePolicy');

test('buyers can list only their own returns', () => {
  assert.deepEqual(getReturnQueryForRole('buyer', 'buyer-1'), { buyerId: 'buyer-1' });
});

test('sellers can list only returns for their own sales', () => {
  assert.deepEqual(getReturnQueryForRole('seller', 'seller-1'), { sellerId: 'seller-1' });
});

test('admins can list all returns', () => {
  assert.deepEqual(getReturnQueryForRole('admin', 'admin-1'), {});
});

test('finance and logistics roles cannot list all returns', () => {
  for (const role of ['finance', 'logistics', 'buyer-support', 'unknown']) {
    assert.equal(getReturnQueryForRole(role, 'user-1'), null);
  }
});
