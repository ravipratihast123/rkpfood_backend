/**
 * @file Stock Alert Service
 * @description "Notify me when back in stock" subscriptions and notifications.
 */
const admin = require('firebase-admin');
const { StockAlert, Product, Notification, User } = require('../models');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const emailService = require('./email.service');
const { emitToUser } = require('../sockets');

const PUBLIC_STATUSES = ['active', 'out_of_stock'];

const getVisibleProduct = async (productId) => {
  const product = await Product.findById(productId).select(
    'name slug stock status approvalStatus isDeleted'
  );
  if (
    !product ||
    product.isDeleted === true ||
    product.approvalStatus !== 'approved' ||
    !PUBLIC_STATUSES.includes(product.status)
  ) {
    throw ApiError.notFound('Product not found');
  }
  return product;
};

const subscribe = async (userId, productId) => {
  const product = await getVisibleProduct(productId);
  if (product.stock > 0) {
    throw ApiError.badRequest('Product is back in stock. You can add it to cart now.');
  }

  return StockAlert.findOneAndUpdate(
    { user: userId, product: productId },
    { $set: { notified: false, notifiedAt: null } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
};

const unsubscribe = async (userId, productId) => {
  await StockAlert.deleteOne({ user: userId, product: productId });
  return true;
};

const getStatus = async (userId, productId) => {
  const alert = await StockAlert.findOne({
    user: userId,
    product: productId,
    notified: false
  })
    .select('_id')
    .lean();
  return { subscribed: Boolean(alert) };
};

/**
 * Called when a product's stock moves from 0 to > 0. Creates an in-app
 * notification for each waiting customer, emits a real-time event, and marks
 * the alert as notified so it fires only once.
 */
const notifyBackInStock = async (productId) => {
  const product = await Product.findById(productId)
    .select('name slug stock status approvalStatus isDeleted')
    .lean();
  if (
    !product ||
    product.isDeleted === true ||
    product.stock <= 0 ||
    product.approvalStatus !== 'approved' ||
    !PUBLIC_STATUSES.includes(product.status)
  ) {
    return { notified: 0 };
  }

  const pending = await StockAlert.find({ product: productId, notified: false })
    .select('_id user')
    .lean();
  if (pending.length === 0) return { notified: 0 };

  const title = 'Back in stock';
  const body = `${product.name} is back in stock. Order now before it sells out.`;

  let notified = 0;
  for (const alert of pending) {
    try {
      const notification = await Notification.create({
        user: alert.user,
        title,
        body,
        type: 'promotion',
        data: {
          entity: 'Product',
          entityId: product._id,
          action: 'back_in_stock'
        }
      });

      let fcmSent = false;
      let emailSent = false;

      try {
        const user = await User.findById(alert.user).select('name email fcmTokens').lean();

        // 1. FCM push notification
        if (user && Array.isArray(user.fcmTokens) && user.fcmTokens.length > 0) {
          try {
            const res = await admin.messaging().sendEachForMulticast({
              notification: { title, body },
              data: {
                type: 'product',
                productId: String(product._id),
                title,
                body
              },
              tokens: user.fcmTokens
            });
            fcmSent = res.successCount > 0;

            if (res.failureCount > 0) {
              const invalidTokens = [];
              res.responses.forEach((r, idx) => {
                if (
                  !r.success &&
                  (r.error?.code === 'messaging/registration-token-not-registered' ||
                    r.error?.code === 'messaging/invalid-registration-token')
                ) {
                  invalidTokens.push(user.fcmTokens[idx]);
                }
              });
              if (invalidTokens.length > 0) {
                await User.findByIdAndUpdate(alert.user, { $pullAll: { fcmTokens: invalidTokens } });
              }
            }
          } catch (fcmErr) {
            logger.warn(`Stock alert FCM failed for ${alert._id}: ${fcmErr.message}`);
          }
        }

        // 2. Email notification
        if (user && user.email) {
          try {
            const emailResult = await emailService.sendBackInStockEmail(user, product);
            emailSent = emailResult?.success === true;
          } catch (emailErr) {
            logger.warn(`Stock alert email failed for ${alert._id}: ${emailErr.message}`);
          }
        }
      } catch (err) {
        logger.warn(`Stock alert delivery failed for ${alert._id}: ${err.message}`);
      }

      const sentVia = fcmSent && emailSent ? 'both' : fcmSent ? 'fcm' : emailSent ? 'email' : 'none';
      await Notification.updateOne(
        { _id: notification._id },
        { $set: { fcmSent, emailSent, sentVia } }
      );

      emitToUser(String(alert.user), 'stock_alert', {
        productId: String(product._id),
        name: product.name,
        stock: product.stock
      });

      await StockAlert.updateOne(
        { _id: alert._id },
        { $set: { notified: true, notifiedAt: new Date() } }
      );
      notified += 1;
    } catch (err) {
      logger.warn(`Stock alert notify failed for ${alert._id}: ${err.message}`);
    }
  }

  return { notified };
};

module.exports = { subscribe, unsubscribe, getStatus, notifyBackInStock };
