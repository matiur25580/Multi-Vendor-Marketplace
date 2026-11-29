const test = require('node:test');
const assert = require('node:assert/strict');
const { createMarketplaceOrder } = require('./createMarketplaceOrder');

function setup({ failSecondReservation = false, failOrderInsert = false } = {}) {
  const session = {
    ended: false,
    transactionCalls: 0,
    async withTransaction(callback) {
      this.transactionCalls += 1;
      return callback();
    },
    async endSession() { this.ended = true; }
  };
  const products = [
    { _id: '507f1f77bcf86cd799439011', name: 'Phone', price: 100, stock: 5, sellerId: 'seller-1', warehouse: 'WH-1' },
    { _id: '507f1f77bcf86cd799439012', name: 'Case', price: 10, stock: 5, sellerId: 'seller-1', warehouse: 'WH-1' }
  ];
  let reservationCount = 0;
  let createdOrder = null;
  const calls = [];
  const Product = {
    find(filter) {
      calls.push({ operation: 'find', filter });
      return { session: async (value) => { assert.equal(value, session); return products; } };
    },
    async findOneAndUpdate(filter, update, options) {
      calls.push({ operation: 'reserve', filter, update, options });
      assert.equal(options.session, session);
      reservationCount += 1;
      if (failSecondReservation && reservationCount === 2) return null;
      return { _id: filter._id };
    }
  };
  const Coupon = {
    findOne(filter) {
      return { session: async (value) => {
        assert.equal(value, session);
        assert.deepEqual(filter, { code: 'SAVE10', active: true });
        return { code: 'SAVE10', percent: 10, minOrder: 0, sellerId: 'seller-1' };
      } };
    }
  };
  const Order = {
    async create(documents, options) {
      assert.equal(options.session, session);
      if (failOrderInsert) throw new Error('simulated persistence failure');
      [createdOrder] = documents;
      return [createdOrder];
    }
  };
  const mongoose = {
    isValidObjectId: value => /^[a-f0-9]{24}$/i.test(String(value)),
    async startSession() { return session; }
  };
  return { session, products, Product, Coupon, Order, mongoose, calls, get createdOrder() { return createdOrder; } };
}

test('checkout reserves stock and creates the order inside one session transaction', async () => {
  const mocks = setup();
  const result = await createMarketplaceOrder({
    buyerId: 'buyer-1',
    requestedItems: [{ productId: mocks.products[0]._id, qty: 2 }],
    couponCode: 'save10',
    ...mocks
  });
  assert.equal(mocks.session.transactionCalls, 1);
  assert.equal(mocks.session.ended, true);
  assert.equal(result.order.total, 180);
  assert.equal(result.appliedCode, 'SAVE10');
  assert.equal(mocks.calls.filter(call => call.operation === 'reserve').length, 1);
});

test('a failed stock reservation aborts checkout before creating an order', async () => {
  const mocks = setup({ failSecondReservation: true });
  await assert.rejects(createMarketplaceOrder({
    buyerId: 'buyer-1',
    requestedItems: [
      { productId: mocks.products[0]._id, qty: 1 },
      { productId: mocks.products[1]._id, qty: 1 }
    ],
    ...mocks
  }), /Insufficient stock/);
  assert.equal(mocks.createdOrder, null);
  assert.equal(mocks.session.ended, true);
});

test('an order persistence failure still ends the transaction session', async () => {
  const mocks = setup({ failOrderInsert: true });
  await assert.rejects(createMarketplaceOrder({
    buyerId: 'buyer-1',
    requestedItems: [{ productId: mocks.products[0]._id, qty: 1 }],
    ...mocks
  }), /simulated persistence failure/);
  assert.equal(mocks.session.ended, true);
});

test('invalid carts are rejected before a transaction is started', async () => {
  const mocks = setup();
  await assert.rejects(createMarketplaceOrder({
    buyerId: 'buyer-1',
    requestedItems: [],
    ...mocks
  }), /Cart is empty/);
  assert.equal(mocks.session.transactionCalls, 0);
});
