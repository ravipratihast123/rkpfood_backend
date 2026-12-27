/**
 * @file Master Router — mounts all sub-routers
 * app.js imports this as: const routes = require('./routes');
 * and uses: app.use('/api/v1', routes);
 */
const router = require('express').Router();

const authRoutes = require('./auth.routes');
const productRoutes = require('./product.routes');
const categoryRoutes = require('./category.routes');
const subcategoryRoutes = require('./subcategory.routes');
const brandRoutes = require('./brand.routes');
const cartRoutes = require('./cart.routes');
const orderRoutes = require('./order.routes');
const deliveryRoutes = require('./delivery.routes');
const reviewRoutes = require('./review.routes');
const couponRoutes = require('./coupon.routes');
const wishlistRoutes = require('./wishlist.routes');
const addressRoutes = require('./address.routes');
const sellerRoutes = require('./seller.routes');
const subscriptionRoutes = require('./subscription.routes');
const adminRoutes = require('./admin.routes');
const uploadRoutes = require('./upload.routes');
const notificationRoutes = require('./notification.routes');
const supportRoutes = require('./support.routes');
const paymentRoutes = require('./payment.routes');
const walletRoutes = require('./wallet.routes');
const webhookRoutes = require('./webhook.routes');
const invoiceRoutes = require('./invoice.routes');
const bannerRoutes = require('./banner.routes');
const scratchRoutes = require('./scratch.routes');
const chatbotRoutes = require('./chatbot.routes');
const languageRoutes = require('./language.routes');
const chatRoutes = require('./chat.routes');

// Mount routes
router.use('/auth', authRoutes);
router.use('/products', productRoutes);
router.use('/categories', categoryRoutes);
router.use('/subcategories', subcategoryRoutes);
router.use('/brands', brandRoutes);
router.use('/cart', cartRoutes);
router.use('/orders', orderRoutes);
router.use('/delivery', deliveryRoutes);
router.use('/reviews', reviewRoutes);
router.use('/coupons', couponRoutes);
router.use('/wishlist', wishlistRoutes);
router.use('/addresses', addressRoutes);
router.use('/seller', sellerRoutes);
router.use('/subscription', subscriptionRoutes);
router.use('/admin', adminRoutes);
router.use('/upload', uploadRoutes);
router.use('/notifications', notificationRoutes);
router.use('/support', supportRoutes);
router.use('/payments', paymentRoutes);
router.use('/wallet', walletRoutes);
router.use('/webhooks', webhookRoutes);
router.use('/invoices', invoiceRoutes);
router.use('/banners', bannerRoutes);
router.use('/scratch', scratchRoutes);
router.use('/chatbot', chatbotRoutes);
router.use('/languages', languageRoutes);
router.use('/chat', chatRoutes);

module.exports = router;
