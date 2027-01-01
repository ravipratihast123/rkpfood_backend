const mongoose = require('mongoose');
const { connectDB } = require('../src/config/database');
const {
  User, Address, Category, Seller, Product, Order, SubOrder, Payment,
  Transaction, Commission, IdempotencyKey, WebhookEvent, Notification, Cart
} = require('../src/models');

(async () => {
  try {
    await connectDB();
    const users = await User.find({
      $or: [{ email: { $regex: '^p8_' } }, { firebaseUid: { $regex: '^p8_' } }]
    }).select('_id email').lean();
    const userIds = users.map((u) => u._id);
    const products = await Product.find({ sku: { $regex: '^P8' } }).select('_id').lean();
    const productIds = products.map((p) => p._id);
    const sellers = await Seller.find({ businessName: { $regex: '^Phase8 Store' } }).select('_id').lean();
    const sellerIds = sellers.map((s) => s._id);
    const categories = await Category.find({ name: { $regex: '^Phase8 Cat' } }).select('_id').lean();
    const categoryIds = categories.map((c) => c._id);
    const orders = await Order.find({
      $or: [
        { user: { $in: userIds } },
        ...(productIds.length ? [{ 'items.product': { $in: productIds } }] : [])
      ]
    }).select('_id').lean();
    const orderIds = orders.map((o) => o._id);
    const subs = await SubOrder.find({ parentOrder: { $in: orderIds } }).select('_id').lean();
    const subIds = subs.map((s) => s._id);

    const del = async (name, fn) => {
      try {
        const r = await fn();
        console.log(name, r?.deletedCount ?? r?.modifiedCount ?? 'ok');
      } catch (e) {
        console.log(name, 'ERROR', e.message);
      }
    };

    await del('commissions', () => Commission.deleteMany({ $or: [{ order: { $in: orderIds } }, { subOrder: { $in: subIds } }, { seller: { $in: sellerIds } }] }));
    await del('transactions', () => Transaction.deleteMany({ $or: [{ user: { $in: userIds } }, { entityId: { $in: subIds } }, { seller: { $in: sellerIds } }] }));
    await del('payments', () => Payment.deleteMany({ $or: [{ user: { $in: userIds } }, { orderId: { $in: orderIds } }] }));
    await del('suborders', () => SubOrder.deleteMany({ $or: [{ parentOrder: { $in: orderIds } }, { user: { $in: userIds } }] }));
    await del('orders', () => Order.deleteMany({ _id: { $in: orderIds } }));
    await del('idempotency', () => IdempotencyKey.deleteMany({ user: { $in: userIds } }));
    await del('cart', () => Cart.deleteMany({ user: { $in: userIds } }));
    await del('notifications', () => Notification.deleteMany({ user: { $in: userIds } }));
    await del('addresses', () => Address.deleteMany({ user: { $in: userIds } }));
    await del('webhookEvents', () => WebhookEvent.deleteMany({ eventId: { $regex: '^evt_p8_' } }));
    await del('products', () => Product.deleteMany({ _id: { $in: productIds } }));
    await del('categories', () => Category.deleteMany({ _id: { $in: categoryIds } }));
    await del('sellers', () => Seller.deleteMany({ _id: { $in: sellerIds } }));
    await del('users', () => User.deleteMany({ _id: { $in: userIds } }));
    console.log(JSON.stringify({ users: users.length, products: productIds.length, sellers: sellerIds.length, orders: orderIds.length }));

    // Extra check: any remaining p8 test artifacts
    const remaining = {
      users: await User.countDocuments({ $or: [{ email: { $regex: '^p8_' } }, { firebaseUid: { $regex: '^p8_' } }] }),
      products: await Product.countDocuments({ sku: { $regex: '^P8' } }),
      ordersForRemaining: 0,
      idempotency: await IdempotencyKey.countDocuments({ key: { $regex: '^p8_' } })
    };
    await del('idempotencyByKey', () => IdempotencyKey.deleteMany({ key: { $regex: '^p8_' } }));
    console.log('REMAINING', JSON.stringify(remaining));
  } catch (e) {
    console.error('CLEANUP FAILED', e);
    process.exitCode = 1;
  } finally {
    await mongoose.connection.close().catch(() => {});
  }
})();
