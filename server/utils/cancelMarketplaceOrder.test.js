const test = require('node:test');
const assert = require('node:assert/strict');
const { cancelMarketplaceOrder } = require('./cancelMarketplaceOrder');

function setup({ legacy = false, missingProduct = false, alreadyChanged = false } = {}) {
  const session = { ended: false, async withTransaction(fn) { return fn(); }, async endSession() { this.ended = true; } };
  const order = { status: 'cancelled', refundStatus: 'pending', items: [{ productId: legacy ? undefined : '507f1f77bcf86cd799439011', qty: 2 }] };
  const updates = [];
  const Order = { async findOneAndUpdate(filter, update, options) {
    assert.equal(filter.status, 'placed');
    assert.equal(update.$set.refundStatus, 'pending');
    assert.equal(options.session, session);
    return alreadyChanged ? null : order;
  } };
  const Product = { async updateOne(filter, update, options) {
    updates.push({ filter, update, options });
    return { matchedCount: missingProduct ? 0 : 1 };
  } };
  const mongoose = { isValidObjectId: value => /^[a-f0-9]{24}$/i.test(String(value)), async startSession() { return session; } };
  return { session, order, updates, Order, Product, mongoose };
}

test('cancellation and stock restoration share one transaction', async () => {
  const m = setup();
  const result = await cancelMarketplaceOrder({ orderId: 'order-1', buyerId: 'buyer-1', ...m });
  assert.equal(result.status, 'cancelled');
  assert.equal(m.updates.length, 1);
  assert.deepEqual(m.updates[0].update, { $inc: { stock: 2 } });
  assert.equal(m.session.ended, true);
});

test('legacy orders without product IDs fail closed instead of guessing by name', async () => {
  const m = setup({ legacy: true });
  await assert.rejects(cancelMarketplaceOrder({ orderId: 'order-1', buyerId: 'buyer-1', ...m }), /manual reconciliation/);
  assert.equal(m.updates.length, 0);
  assert.equal(m.session.ended, true);
});

test('missing product aborts cancellation transaction', async () => {
  const m = setup({ missingProduct: true });
  await assert.rejects(cancelMarketplaceOrder({ orderId: 'order-1', buyerId: 'buyer-1', ...m }), /no longer exists/);
  assert.equal(m.session.ended, true);
});

test('concurrent or repeated cancellation is rejected', async () => {
  const m = setup({ alreadyChanged: true });
  await assert.rejects(cancelMarketplaceOrder({ orderId: 'order-1', buyerId: 'buyer-1', ...m }), /not cancellable/);
  assert.equal(m.updates.length, 0);
  assert.equal(m.session.ended, true);
});
