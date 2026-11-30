const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'marketplace-security-integration-test-secret-32';

const Product = require('../models/Product');
const User = require('../models/User');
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
