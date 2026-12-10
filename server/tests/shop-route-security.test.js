const test = require('node:test');
const assert = require('node:assert/strict');
const shopRouter = require('../routes/shop');
const { protect } = require('../middleware/auth');
const { canAccessSellerResource, publicRegistrationAllowed } = require('../utils/marketplacePolicy');

function route(method, path) {
  const layer = shopRouter.stack.find(item => item.route && item.route.path === path && item.route.methods[method]);
  assert.ok(layer, `expected ${method.toUpperCase()} ${path} route to exist`);
  return layer.route.stack.map(item => item.handle);
}

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

test('public registration policy rejects every privileged role', () => {
  assert.equal(publicRegistrationAllowed(undefined), true);
  assert.equal(publicRegistrationAllowed('buyer'), true);
  for (const role of ['seller', 'admin', 'logistics', 'finance', 'root']) {
    assert.equal(publicRegistrationAllowed(role), false);
  }
});

test('anonymous shop writes are guarded by server-side authentication', () => {
  for (const [method, path] of [['post', '/products'], ['post', '/orders'], ['post', '/returns'], ['post', '/deals']]) {
    const handlers = route(method, path);
    assert.equal(handlers[0], protect, `${method.toUpperCase()} ${path} must authenticate before its controller`);
    const res = response();
    let nextCalled = false;
    handlers[0]({ headers: {} }, res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
  }
});

test('seller resource mutations enforce ownership and admin override only', () => {
  assert.equal(canAccessSellerResource('seller', 'seller-a', 'seller-a'), true);
  assert.equal(canAccessSellerResource('seller', 'seller-a', 'seller-b'), false);
  assert.equal(canAccessSellerResource('buyer', 'buyer-a', 'seller-a'), false);
  assert.equal(canAccessSellerResource('admin', 'admin-a', 'seller-b'), true);
});

test('payout and refund operations are restricted to finance and admin roles', () => {
  for (const [method, path] of [['post', '/finance/payouts/pay'], ['patch', '/finance/refunds/:id']]) {
    const handlers = route(method, path);
    assert.equal(handlers[0], protect);
    assert.deepEqual(handlers[1].allowedRoles, ['finance', 'admin']);
    for (const role of ['buyer', 'seller', 'logistics']) {
      const res = response();
      let nextCalled = false;
      handlers[1]({ user: { role } }, res, () => { nextCalled = true; });
      assert.equal(res.statusCode, 403);
      assert.equal(nextCalled, false);
    }
    for (const role of ['finance', 'admin']) {
      const res = response();
      let nextCalled = false;
      handlers[1]({ user: { role } }, res, () => { nextCalled = true; });
      assert.equal(nextCalled, true);
    }
  }
});

test('seller-only KYC and buyer-only review/return operations have explicit role gates', () => {
  assert.deepEqual(route('post', '/kyc')[1].allowedRoles, ['seller']);
  assert.deepEqual(route('get', '/kyc')[1].allowedRoles, ['seller', 'admin']);
  assert.deepEqual(route('post', '/reviews')[1].allowedRoles, ['buyer']);
  assert.deepEqual(route('post', '/returns')[1].allowedRoles, ['buyer']);
});


test('logistics shipment claim and order mutation are restricted to logistics; assignment administration is admin-only', () => {
  assert.deepEqual(route('post', '/orders/:id/claim')[1].allowedRoles, ['logistics']);
  assert.deepEqual(route('patch', '/orders/:id/logistics-assignment')[1].allowedRoles, ['admin']);
  assert.deepEqual(route('patch', '/orders/:id')[1].allowedRoles, ['logistics', 'admin', 'seller']);
});
