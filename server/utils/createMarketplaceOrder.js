const { normalizeOrderItems } = require('./marketplacePolicy');

// Stock reservations and the order document must commit or roll back as one unit.
async function createMarketplaceOrder({ buyerId, requestedItems, couponCode, mongoose, Product, Coupon, Order }) {
  if (!Array.isArray(requestedItems) || requestedItems.length === 0) {
    throw Object.assign(new Error('Cart is empty.'), { status: 400 });
  }

  const ids = requestedItems.map(item => item && item.productId)
    .filter(id => mongoose.isValidObjectId(id));
  const names = requestedItems.map(item => item && item.name)
    .filter(name => typeof name === 'string');
  const clauses = [];
  if (ids.length) clauses.push({ _id: { $in: ids } });
  if (names.length) clauses.push({ name: { $in: names } });
  const productFilter = clauses.length ? { $or: clauses } : { _id: null };

  if (couponCode !== undefined && couponCode !== null && couponCode !== ''
      && (typeof couponCode !== 'string' || couponCode.length > 64)) {
    throw Object.assign(new Error('Invalid coupon code.'), { status: 400 });
  }

  const session = await mongoose.startSession();
  let order;
  let appliedCode = null;
  try {
    await session.withTransaction(async () => {
      const products = await Product.find(productFilter).session(session);
      const cart = normalizeOrderItems(requestedItems, products);
      let discount = 0;

      if (typeof couponCode === 'string' && couponCode.trim()) {
        const coupon = await Coupon.findOne({
          code: couponCode.trim().toUpperCase(),
          active: true
        }).session(session);
        if (coupon && cart.subtotal >= Number(coupon.minOrder || 0)
            && (!coupon.sellerId || String(coupon.sellerId) === String(cart.sellerId))
            && Number(coupon.percent) > 0 && Number(coupon.percent) <= 100) {
          discount = +((cart.subtotal * Number(coupon.percent)) / 100).toFixed(2);
          appliedCode = coupon.code;
        }
      }

      const total = +(cart.subtotal - discount).toFixed(2);
      for (const item of cart.items) {
        const reserved = await Product.findOneAndUpdate(
          { _id: item.productId, stock: { $gte: item.qty } },
          { $inc: { stock: -item.qty } },
          { new: true, session }
        );
        if (!reserved) {
          throw Object.assign(new Error('Insufficient stock for ' + item.name + '.'), { status: 409 });
        }
      }

      const fraudFlag = cart.items.reduce((sum, item) => sum + item.qty, 0) >= 10;
      const commission = +(total * 0.1).toFixed(2);
      const trackingId = 'TRK' + Date.now().toString(36).toUpperCase();
      [order] = await Order.create([{
        buyerId,
        sellerId: cart.sellerId,
        items: cart.items.map(({ productId, name, price, qty }) => ({ productId, name, price, qty })),
        subtotal: cart.subtotal,
        discount,
        couponCode: appliedCode,
        total,
        commission,
        fraudFlag,
        trackingId,
        warehouse: cart.warehouse,
        refundStatus: 'none'
      }], { session });
    });
    return { order, appliedCode };
  } finally {
    await session.endSession();
  }
}

module.exports = { createMarketplaceOrder };
