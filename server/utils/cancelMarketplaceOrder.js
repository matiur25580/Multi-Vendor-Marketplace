async function cancelMarketplaceOrder({ orderId, buyerId, mongoose, Order, Product }) {
  const session = await mongoose.startSession();
  try {
    let cancelled;
    await session.withTransaction(async () => {
      const order = await Order.findOneAndUpdate(
        { _id: orderId, buyerId, status: 'placed' },
        { $set: { status: 'cancelled', refundStatus: 'pending' } },
        { new: true, session, runValidators: true }
      );
      if (!order) {
        const error = Object.assign(new Error('Order is not cancellable or has already changed.'), { status: 409 });
        throw error;
      }

      // Legacy orders without product references cannot be restocked safely by name.
      for (const item of order.items || []) {
        if (!item.productId || !mongoose.isValidObjectId(item.productId)
            || !Number.isInteger(Number(item.qty)) || Number(item.qty) < 1) {
          throw Object.assign(new Error('This order has legacy item data; inventory needs manual reconciliation.'), { status: 409 });
        }
      }

      for (const item of order.items) {
        const result = await Product.updateOne(
          { _id: item.productId },
          { $inc: { stock: Number(item.qty) } },
          { session }
        );
        const matched = result.matchedCount ?? result.n;
        if (matched !== 1) {
          throw Object.assign(new Error('A product linked to this order no longer exists; cancellation was not committed.'), { status: 409 });
        }
      }
      cancelled = order;
    });
    return cancelled;
  } finally {
    await session.endSession();
  }
}

module.exports = { cancelMarketplaceOrder };
