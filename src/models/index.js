/**
 * @file Models Barrel Export
 * @description Central export for all Mongoose models
 */

const User = require('./user.model');
const Product = require('./product.model');
const Category = require('./category.model');
const Subcategory = require('./subcategory.model');
const Brand = require('./brand.model');
const Cart = require('./cart.model');
const Order = require('./order.model');
const SubOrder = require('./suborder.model');
const Payment = require('./payment.model');
const Coupon = require('./coupon.model');
const CouponRedemption = require('./couponRedemption.model');
const ScratchCampaign = require('./scratchCampaign.model');
const ScratchCard = require('./scratchCard.model');
const CashbackLedger = require('./cashbackLedger.model');
const Address = require('./address.model');
const Seller = require('./seller.model');
const KycEmailEvent = require('./kycEmailEvent.model');
const VideoKycSession = require('./videoKycSession.model');
const Review = require('./review.model');
const Return = require('./return.model');
const Refund = require('./refund.model');
const Notification = require('./notification.model');
const Banner = require('./banner.model');
const Commission = require('./commission.model');
const Transaction = require('./transaction.model');
const SupportTicket = require('./supportTicket.model');
const AuditLog = require('./auditLog.model');
const SubscriptionPlan = require('./subscriptionPlan.model');
const SellerSubscription = require('./sellerSubscription.model');
const SubscriptionPayment = require('./subscriptionPayment.model');
const Invoice = require('./invoice.model');
const Staff = require('./staff.model');
const Wishlist = require('./wishlist.model');
const RefreshSession = require('./refreshSession.model');
const AdminOtp = require('./adminOtp.model');
const Counter = require('./counter.model');
const IdempotencyKey = require('./idempotencyKey.model');
const PlatformSettings = require('./platformSettings.model');
const PriceHistory = require('./priceHistory.model');
const StockAlert = require('./stockAlert.model');
const CategoryAttribute = require('./categoryAttribute.model');
const DeviceToken = require('./deviceToken.model');
const ChatThread = require('./chatThread.model');
const ChatMessage = require('./chatMessage.model');
const WebhookEvent = require('./webhookEvent.model');
const EmailDelivery = require('./emailDelivery.model');

module.exports = {
  Wallet: require('./wallet.model'),
  WalletTransaction: require('./walletTransaction.model'),
  WalletRecharge: require('./walletRecharge.model'),
  User,
  Product,
  Category,
  Subcategory,
  Brand,
  Cart,
  Order,
  SubOrder,
  Payment,
  Coupon,
  CouponRedemption,
  ScratchCampaign,
  ScratchCard,
  CashbackLedger,
  Address,
  Seller,
  KycEmailEvent,
  VideoKycSession,
  Review,
  Return,
  Refund,
  Notification,
  Banner,
  Commission,
  Transaction,
  SupportTicket,
  AuditLog,
  SubscriptionPlan,
  SellerSubscription,
  SubscriptionPayment,
  Invoice,
  Staff,
  Wishlist,
  RefreshSession,
  AdminOtp,
  Counter,
  IdempotencyKey,
  PlatformSettings,
  PriceHistory,
  StockAlert,
  CategoryAttribute,
  DeviceToken,
  ChatThread,
  ChatMessage,
  WebhookEvent,
  EmailDelivery,
  DeliveryLocation: require('./deliveryLocation.model'),
  DeliveryMan: require('./deliveryMan.model')
};

const DeliveryMan = require('./deliveryMan.model');
module.exports.DeliveryMan = DeliveryMan;
