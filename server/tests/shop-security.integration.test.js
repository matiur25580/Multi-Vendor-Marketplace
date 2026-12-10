const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'marketplace-security-integration-test-secret-32';

const Product = require('../models/Product');
const Order = require('../models/Order');
const User = require('../models/User');
const originalOrderFindById = Order.findById;
const originalOrderFindOneAndUpdate = Order.findOneAndUpdate;
const originalUserFindOne = User.findOne;
const originalFindById = User.findById;
const tokenRoles = new Map();
const currentRoles = new Map();
const blockedIds = new Set();
const deletedIds = new Set();

User.findById = id => ({
  select: async () => {
    const key = String(id);
    if (deletedIds.has(key)) return null;
    return {
      _id: key,
      role: currentRoles.get(key) || tokenRoles.get(key),
      isBlocked: blockedIds.has(key),
      isVerified: true
    };
  }
});
const shopRouter = require('../routes/shop');

const app = express();
app.use(express.json());
app.use('/api/shop', shopRouter);

let server;
let baseUrl;

test.before(async () => {
  await new Promise(resolve => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.after(async () => {
  if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  User.findById = originalFindById;
  Order.findById = originalOrderFindById;
  Order.findOneAndUpdate = originalOrderFindOneAndUpdate;
  User.findOne = originalUserFindOne;
});

function token(id, role) {
  tokenRoles.set(String(id), role);
  return jwt.sign({ id, role }, process.env.JWT_SECRET, { expiresIn: '2m' });
}

test('anonymous clients cannot create products or orders', async () => {
  for (const path of ['/products', '/orders']) {
    const response = await fetch(baseUrl + '/api/shop' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    assert.equal(response.status, 401, `expected anonymous POST ${path} to be rejected`);
  }
});

test('a seller cannot mutate another seller product', async () => {
  const originalFindById = Product.findById;
  Product.findById = async () => ({ _id: 'product-1', sellerId: 'seller-b' });
  try {
    const response = await fetch(baseUrl + '/api/shop/products/product-1', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token('seller-a', 'seller')}`
      },
      body: JSON.stringify({ name: 'Attempted takeover', sellerId: 'seller-a' })
    });
    assert.equal(response.status, 403);
  } finally {
    Product.findById = originalFindById;
  }
});

test('seller and buyer tokens cannot invoke finance payout or refund operations', async () => {
  for (const role of ['buyer', 'seller', 'logistics']) {
    const response = await fetch(baseUrl + '/api/shop/finance/payouts/pay', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token(`${role}-1`, role)}`
      },
      body: JSON.stringify({ sellerId: 'seller-b' })
    });
    assert.equal(response.status, 403, `${role} must not invoke payout operations`);
  }
});


test('blocked accounts lose access immediately even while an old JWT is unexpired', async () => {
  const id = 'blocked-seller';
  blockedIds.add(id);
  const response = await fetch(baseUrl + '/api/shop/products/mine', {
    headers: { Authorization: 'Bearer ' + token(id, 'seller') }
  });
  assert.equal(response.status, 403);
  blockedIds.delete(id);
});

test('a role change invalidates a token carrying the previous role', async () => {
  const id = 'role-changed-account';
  currentRoles.set(id, 'buyer');
  const response = await fetch(baseUrl + '/api/shop/products/mine', {
    headers: { Authorization: 'Bearer ' + token(id, 'seller') }
  });
  assert.equal(response.status, 401);
  currentRoles.delete(id);
});

test('deleted accounts cannot continue using previously issued JWTs', async () => {
  const id = 'deleted-account';
  deletedIds.add(id);
  const response = await fetch(baseUrl + '/api/shop/orders', {
    headers: { Authorization: 'Bearer ' + token(id, 'buyer') }
  });
  assert.equal(response.status, 401);
  deletedIds.delete(id);
});


test('a logistics user cannot update an order assigned to another logistics account', async () => {
  let updateCalled = false;
  Order.findById = async () => ({
    _id: 'order-unassigned-to-me',
    sellerId: 'seller-1',
    logisticsId: 'logistics-b',
    status: 'placed'
  });
  Order.findOneAndUpdate = async () => { updateCalled = true; return null; };
  const response = await fetch(baseUrl + '/api/shop/orders/order-unassigned-to-me', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token('logistics-a', 'logistics')
    },
    body: JSON.stringify({ status: 'shipped' })
  });
  assert.equal(response.status, 403);
  assert.equal(updateCalled, false);
});

test('an assigned logistics user can update only their own shipment using an assignment-bound atomic filter', async () => {
  let capturedFilter;
  Order.findById = async () => ({
    _id: 'order-assigned-to-me',
    sellerId: 'seller-1',
    logisticsId: 'logistics-a',
    status: 'placed'
  });
  Order.findOneAndUpdate = async (filter, update) => {
    capturedFilter = filter;
    return { _id: 'order-assigned-to-me', logisticsId: 'logistics-a', status: update.$set.status };
  };
  const response = await fetch(baseUrl + '/api/shop/orders/order-assigned-to-me', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token('logistics-a', 'logistics')
    },
    body: JSON.stringify({ status: 'shipped' })
  });
  assert.equal(response.status, 200);
  assert.equal(capturedFilter.logisticsId, 'logistics-a');
  assert.equal(capturedFilter.status, 'placed');
});

test('a logistics user can atomically claim only an unassigned active shipment', async () => {
  let capturedFilter;
  let capturedUpdate;
  Order.findOneAndUpdate = async (filter, update) => {
    capturedFilter = filter;
    capturedUpdate = update;
    return { _id: 'order-to-claim', logisticsId: 'logistics-claimant', status: 'placed' };
  };
  const response = await fetch(baseUrl + '/api/shop/orders/order-to-claim/claim', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token('logistics-claimant', 'logistics') }
  });
  assert.equal(response.status, 200);
  assert.deepEqual(capturedFilter.$or, [
    { logisticsId: null },
    { logisticsId: { $exists: false } }
  ]);
  assert.equal(capturedUpdate.$set.logisticsId, 'logistics-claimant');
});

test('an administrator can assign a shipment only to an active verified logistics account', async () => {
  let capturedFilter;
  let capturedUpdate;
  User.findOne = () => ({ select: async () => ({ _id: '64b000000000000000000001' }) });
  Order.findOneAndUpdate = async (filter, update) => {
    capturedFilter = filter;
    capturedUpdate = update;
    return { _id: 'order-admin-assigned', logisticsId: '64b000000000000000000001', status: 'placed' };
  };
  const response = await fetch(baseUrl + '/api/shop/orders/order-admin-assigned/logistics-assignment', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token('platform-admin', 'admin')
    },
    body: JSON.stringify({ logisticsId: '64b000000000000000000001' })
  });
  assert.equal(response.status, 200);
  assert.deepEqual(capturedFilter.status, { $in: ['placed', 'shipped'] });
  assert.equal(capturedUpdate.$set.logisticsId, '64b000000000000000000001');
});
