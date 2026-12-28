const mongoose = require('mongoose');
const crypto = require('crypto');
const { Wallet, WalletTransaction, WalletRecharge } = require('../models');
const { razorpay } = require('../config/razorpay');
const config = require('../config');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const logger = require('../utils/logger');

const MIN_RECHARGE_PAISE = 10000; // ₹100
const MAX_RECHARGE_PAISE = 500000; // ₹5,000

const getOrCreateWallet = async (userId) => {
  return Wallet.findOneAndUpdate(
    { user: userId },
    { $setOnInsert: { user: userId } },
    { new: true, upsert: true }
  );
};

const creditWalletAtomically = async ({
  userId,
  razorpayOrderId,
  razorpayPaymentId = null,
  razorpaySignature = null,
  description = 'Wallet recharge via Razorpay',
  txIdempotencyKey
}) => {
  const claimUpdate = {
    status: 'verified',
    verifiedAt: new Date()
  };
  if (razorpayPaymentId) claimUpdate.razorpayPaymentId = razorpayPaymentId;
  if (razorpaySignature) claimUpdate.razorpaySignature = razorpaySignature;

  // Atomic single-document claim prevents double-credit across concurrent verify/webhook calls
  // without requiring MongoDB replica-set multi-document transactions.
  const claimed = await WalletRecharge.findOneAndUpdate(
    { razorpayOrderId, status: { $ne: 'verified' } },
    { $set: claimUpdate },
    { new: true }
  );

  if (!claimed) {
    const existing = await WalletRecharge.findOne({ razorpayOrderId });
    return { alreadyProcessed: true, recharge: existing, balance: null };
  }

  try {
    const walletAfter = await Wallet.findOneAndUpdate(
      { user: userId },
      {
        $setOnInsert: { user: userId },
        $inc: {
          mainBalancePaise: claimed.amountPaise,
          totalAddedPaise: claimed.amountPaise
        }
      },
      { new: true, upsert: true }
    );

    const balanceAfter = walletAfter.mainBalancePaise;
    const balanceBefore = Math.max(0, balanceAfter - claimed.amountPaise);

    try {
      await WalletTransaction.create({
        user: userId,
        walletType: 'main',
        type: 'recharge',
        direction: 'credit',
        amountPaise: claimed.amountPaise,
        balanceBeforePaise: balanceBefore,
        balanceAfterPaise: balanceAfter,
        referenceType: 'wallet_recharge',
        referenceId: String(claimed._id),
        paymentId: razorpayPaymentId || claimed.razorpayPaymentId || null,
        idempotencyKey: txIdempotencyKey,
        description,
        status: 'completed'
      });
    } catch (txErr) {
      if (txErr && txErr.code === 11000) {
        logger.warn(`Duplicate WalletTransaction ignored for ${txIdempotencyKey}`);
      } else {
        throw txErr;
      }
    }

    return { alreadyProcessed: false, recharge: claimed, balance: balanceAfter };
  } catch (err) {
    // Revert recharge claim only if wallet credit itself failed before transaction ledger write
    await WalletRecharge.updateOne(
      { _id: claimed._id, status: 'verified' },
      { $set: { status: 'failed' } }
    ).catch(() => {});
    logger.error('Wallet credit failed', err);
    throw err;
  }
};

const getBalance = async (userId) => {
  const wallet = await getOrCreateWallet(userId);
  const { CashbackLedger, CouponRedemption, ScratchCard, PlatformSettings } = require('../models');

  const now = new Date();
  const soon = new Date(now.getTime() + 14 * 86400000);

  const [cashbackAgg, couponAgg, unscratchedCount, lockedCount, settings] = await Promise.all([
    CashbackLedger.aggregate([
      { $match: { customer: wallet.user } },
      {
        $group: {
          _id: '$status',
          totalPaise: { $sum: '$amountPaise' }
        }
      }
    ]),
    CouponRedemption.aggregate([
      { $match: { user: wallet.user, status: 'redeemed' } },
      { $group: { _id: null, savingsPaise: { $sum: '$discountAmount' } } }
    ]),
    ScratchCard.countDocuments({ customer: userId, status: 'unscratched', expiresAt: { $gt: now } }),
    ScratchCard.countDocuments({ customer: userId, status: 'locked', expiresAt: { $gt: now } }),
    PlatformSettings.findOne({ key: 'company' }).lean()
  ]);

  const byStatus = Object.fromEntries(cashbackAgg.map((r) => [r._id, r.totalPaise]));
  const expiringAgg = await CashbackLedger.aggregate([
    {
      $match: {
        customer: wallet.user,
        status: 'credited',
        promoExpiresAt: { $gt: now, $lte: soon }
      }
    },
    { $group: { _id: null, totalPaise: { $sum: '$amountPaise' } } }
  ]);

  const promoMaxSharePercent = settings?.promotionalWalletMaxSharePercent ?? 20;

  return {
    mainBalancePaise: wallet.mainBalancePaise,
    promotionalBalancePaise: wallet.promotionalBalancePaise,
    totalUsableBalancePaise: (wallet.mainBalancePaise || 0) + (wallet.promotionalBalancePaise || 0),
    totalAddedPaise: wallet.totalAddedPaise,
    totalSpentPaise: wallet.totalSpentPaise,
    totalCashbackPaise: wallet.totalCashbackPaise,
    totalRefundPaise: wallet.totalRefundPaise,
    pendingCashbackPaise: byStatus.pending || 0,
    creditedCashbackPaise: byStatus.credited || 0,
    expiredCashbackPaise: byStatus.expired || 0,
    reversedCashbackPaise: byStatus.reversed || 0,
    expiringCashbackPaise: expiringAgg[0]?.totalPaise || 0,
    couponSavingsPaise: couponAgg[0]?.savingsPaise || 0,
    unscratchedCardsCount: unscratchedCount,
    lockedCardsCount: lockedCount,
    policy: {
      promotionalMaxSharePercent: promoMaxSharePercent,
      promotionalExpiryDays: settings?.promotionalWalletExpiryDays ?? 90
    }
  };
};

const creditPromotionalCashback = async ({
  userId,
  amountPaise,
  cashbackId,
  campaignId = null,
  orderId = null,
  description = 'Scratch & Win Cashback Credit'
}) => {
  const amt = Math.round(Number(amountPaise) || 0);
  if (amt <= 0) throw ApiError.badRequest('Cashback amount must be positive');

  const idempotencyKey = `cashback:${cashbackId}`;
  const existingTx = await WalletTransaction.findOne({ idempotencyKey }).lean();
  if (existingTx) {
    return { alreadyProcessed: true, transaction: existingTx };
  }

  const walletAfter = await Wallet.findOneAndUpdate(
    { user: userId },
    {
      $setOnInsert: { user: userId },
      $inc: {
        promotionalBalancePaise: amt,
        totalCashbackPaise: amt
      }
    },
    { new: true, upsert: true }
  );

  const balanceAfter = walletAfter.promotionalBalancePaise;
  const balanceBefore = Math.max(0, balanceAfter - amt);

  let txDoc;
  try {
    txDoc = await WalletTransaction.create({
      user: userId,
      walletType: 'promotional',
      type: 'cashback',
      direction: 'credit',
      amountPaise: amt,
      balanceBeforePaise: balanceBefore,
      balanceAfterPaise: balanceAfter,
      referenceType: 'cashback_ledger',
      referenceId: String(cashbackId),
      orderId: orderId || null,
      campaignId: campaignId ? String(campaignId) : null,
      idempotencyKey,
      description,
      status: 'completed'
    });
  } catch (err) {
    if (err && err.code === 11000) {
      await Wallet.updateOne(
        { user: userId, promotionalBalancePaise: { $gte: amt } },
        { $inc: { promotionalBalancePaise: -amt, totalCashbackPaise: -amt } }
      ).catch(() => {});
      const dup = await WalletTransaction.findOne({ idempotencyKey }).lean();
      return { alreadyProcessed: true, transaction: dup };
    }
    throw err;
  }

  // Post-commit reliable notification (never rolls back committed ledger)
  try {
    const { emitToUser } = require('../sockets');
    emitToUser(String(userId), 'wallet:updated', {
      walletType: 'promotional',
      promotionalBalancePaise: balanceAfter,
      amountPaise: amt,
      type: 'cashback'
    });
    emitToUser(String(userId), 'cashback:credited', {
      cashbackId: String(cashbackId),
      orderId: orderId ? String(orderId) : null,
      amountPaise: amt,
      promotionalBalancePaise: balanceAfter
    });
  } catch (sockErr) {
    logger.warn('Post-commit cashback socket emit skipped:', sockErr.message);
  }

  return { alreadyProcessed: false, transaction: txDoc, balance: balanceAfter };
};

const reversePromotionalCashback = async ({
  userId,
  amountPaise,
  cashbackId,
  orderId = null,
  campaignId = null,
  reason = 'Cashback reversed due to order cancellation/return'
}) => {
  const amt = Math.round(Number(amountPaise) || 0);
  if (amt <= 0) return { alreadyProcessed: true };

  const idempotencyKey = `cashback-reversal:${cashbackId}`;
  const existingTx = await WalletTransaction.findOne({ idempotencyKey }).lean();
  if (existingTx) {
    return { alreadyProcessed: true, transaction: existingTx };
  }

  const wallet = await getOrCreateWallet(userId);
  const reverseAmt = Math.min(amt, wallet.promotionalBalancePaise || 0);
  if (reverseAmt <= 0) {
    // Still log 0/audit or return cleanly without driving balance negative
    return { alreadyProcessed: false, reversedAmountPaise: 0, transaction: null };
  }

  const walletAfter = await Wallet.findOneAndUpdate(
    { user: userId, promotionalBalancePaise: { $gte: reverseAmt } },
    { $inc: { promotionalBalancePaise: -reverseAmt } },
    { new: true }
  );
  if (!walletAfter) {
    return { alreadyProcessed: false, reversedAmountPaise: 0, transaction: null };
  }

  const balanceAfter = walletAfter.promotionalBalancePaise;
  const balanceBefore = balanceAfter + reverseAmt;

  let txDoc;
  try {
    txDoc = await WalletTransaction.create({
      user: userId,
      walletType: 'promotional',
      type: 'reversal',
      direction: 'debit',
      amountPaise: reverseAmt,
      balanceBeforePaise: balanceBefore,
      balanceAfterPaise: balanceAfter,
      referenceType: 'cashback_ledger',
      referenceId: String(cashbackId),
      orderId: orderId || null,
      campaignId: campaignId ? String(campaignId) : null,
      idempotencyKey,
      description: reason,
      status: 'completed'
    });
  } catch (err) {
    if (err && err.code === 11000) {
      await Wallet.updateOne(
        { user: userId },
        { $inc: { promotionalBalancePaise: reverseAmt } }
      ).catch(() => {});
      return { alreadyProcessed: true };
    }
    throw err;
  }

  try {
    const { emitToUser } = require('../sockets');
    emitToUser(String(userId), 'wallet:updated', {
      walletType: 'promotional',
      promotionalBalancePaise: balanceAfter,
      amountPaise: reverseAmt,
      type: 'reversal'
    });
  } catch (_) {}

  return { alreadyProcessed: false, reversedAmountPaise: reverseAmt, transaction: txDoc, balance: balanceAfter };
};

const creditMainCashback = async ({
  userId,
  amountPaise,
  cashbackId,
  campaignId = null,
  orderId = null,
  description = 'Scratch & Win Cashback Credit'
}) => {
  const amt = Math.round(Number(amountPaise) || 0);
  if (amt <= 0) throw ApiError.badRequest('Cashback amount must be positive');

  const idempotencyKey = `main-cashback:${cashbackId}`;
  const existingTx = await WalletTransaction.findOne({ idempotencyKey }).lean();
  if (existingTx) {
    return { alreadyProcessed: true, transaction: existingTx };
  }

  const walletAfter = await Wallet.findOneAndUpdate(
    { user: userId },
    {
      $setOnInsert: { user: userId },
      $inc: {
        mainBalancePaise: amt,
        totalCashbackPaise: amt
      }
    },
    { new: true, upsert: true }
  );

  const balanceAfter = walletAfter.mainBalancePaise;
  const balanceBefore = Math.max(0, balanceAfter - amt);

  let txDoc;
  try {
    txDoc = await WalletTransaction.create({
      user: userId,
      walletType: 'main',
      type: 'cashback',
      direction: 'credit',
      amountPaise: amt,
      balanceBeforePaise: balanceBefore,
      balanceAfterPaise: balanceAfter,
      referenceType: 'cashback_ledger',
      referenceId: String(cashbackId),
      orderId: orderId || null,
      campaignId: campaignId ? String(campaignId) : null,
      idempotencyKey,
      description,
      status: 'completed'
    });
  } catch (err) {
    if (err && err.code === 11000) {
      await Wallet.updateOne(
        { user: userId, mainBalancePaise: { $gte: amt } },
        { $inc: { mainBalancePaise: -amt, totalCashbackPaise: -amt } }
      ).catch(() => {});
      const dup = await WalletTransaction.findOne({ idempotencyKey }).lean();
      return { alreadyProcessed: true, transaction: dup };
    }
    throw err;
  }

  try {
    const { emitToUser } = require('../sockets');
    emitToUser(String(userId), 'wallet:updated', {
      walletType: 'main',
      mainBalancePaise: balanceAfter,
      amountPaise: amt,
      type: 'cashback'
    });
    emitToUser(String(userId), 'cashback:credited', {
      cashbackId: String(cashbackId),
      orderId: orderId ? String(orderId) : null,
      amountPaise: amt,
      mainBalancePaise: balanceAfter
    });
  } catch (sockErr) {
    logger.warn('Post-commit cashback socket emit skipped:', sockErr.message);
  }

  return { alreadyProcessed: false, transaction: txDoc, balance: balanceAfter };
};

const reverseMainCashback = async ({
  userId,
  amountPaise,
  cashbackId,
  orderId = null,
  campaignId = null,
  reason = 'Cashback reversed due to order cancellation/return'
}) => {
  const amt = Math.round(Number(amountPaise) || 0);
  if (amt <= 0) return { alreadyProcessed: true };

  const idempotencyKey = `main-cashback-reversal:${cashbackId}`;
  const existingTx = await WalletTransaction.findOne({ idempotencyKey }).lean();
  if (existingTx) {
    return { alreadyProcessed: true, transaction: existingTx };
  }

  const wallet = await getOrCreateWallet(userId);
  const reverseAmt = Math.min(amt, wallet.mainBalancePaise || 0);
  if (reverseAmt <= 0) {
    return { alreadyProcessed: false, reversedAmountPaise: 0, transaction: null };
  }

  const walletAfter = await Wallet.findOneAndUpdate(
    { user: userId, mainBalancePaise: { $gte: reverseAmt } },
    { $inc: { mainBalancePaise: -reverseAmt, totalCashbackPaise: -reverseAmt } },
    { new: true }
  );
  if (!walletAfter) {
    return { alreadyProcessed: false, reversedAmountPaise: 0, transaction: null };
  }

  const balanceAfter = walletAfter.mainBalancePaise;
  const balanceBefore = balanceAfter + reverseAmt;

  let txDoc;
  try {
    txDoc = await WalletTransaction.create({
      user: userId,
      walletType: 'main',
      type: 'reversal',
      direction: 'debit',
      amountPaise: reverseAmt,
      balanceBeforePaise: balanceBefore,
      balanceAfterPaise: balanceAfter,
      referenceType: 'cashback_ledger',
      referenceId: String(cashbackId),
      orderId: orderId || null,
      campaignId: campaignId ? String(campaignId) : null,
      idempotencyKey,
      description: reason,
      status: 'completed'
    });
  } catch (err) {
    if (err && err.code === 11000) {
      await Wallet.updateOne(
        { user: userId },
        { $inc: { mainBalancePaise: reverseAmt, totalCashbackPaise: reverseAmt } }
      ).catch(() => {});
      return { alreadyProcessed: true };
    }
    throw err;
  }

  try {
    const { emitToUser } = require('../sockets');
    emitToUser(String(userId), 'wallet:updated', {
      walletType: 'main',
      mainBalancePaise: balanceAfter,
      amountPaise: reverseAmt,
      type: 'reversal'
    });
  } catch (_) {}

  return { alreadyProcessed: false, reversedAmountPaise: reverseAmt, transaction: txDoc, balance: balanceAfter };
};

/**
 * Computes and atomically debits Main + Promotional balances according to policy.
 */
const debitWalletsForOrder = async ({
  userId,
  amountPaise,
  usePromoWallet = true,
  promoMaxSharePercent = 20
}) => {
  const totalNeeded = Math.round(Number(amountPaise) || 0);
  if (totalNeeded <= 0) {
    return { mainDebited: 0, promoDebited: 0, totalDebited: 0 };
  }

  const walletBefore = await getOrCreateWallet(userId);
  const availMain = walletBefore.mainBalancePaise || 0;
  const availPromo = usePromoWallet ? (walletBefore.promotionalBalancePaise || 0) : 0;

  const promoCapByPolicy = usePromoWallet
    ? Math.floor((totalNeeded * Math.max(0, Math.min(100, promoMaxSharePercent))) / 100)
    : 0;
  const promoToDebit = Math.min(availPromo, promoCapByPolicy, totalNeeded);
  const mainToDebit = totalNeeded - promoToDebit;

  if (availMain < mainToDebit) {
    throw ApiError.badRequest(
      'Insufficient wallet balance (check main balance and promotional wallet spending cap)',
      [],
      'INSUFFICIENT_WALLET_BALANCE'
    );
  }

  const walletAfter = await Wallet.findOneAndUpdate(
    {
      user: userId,
      mainBalancePaise: { $gte: mainToDebit },
      promotionalBalancePaise: { $gte: promoToDebit }
    },
    {
      $inc: {
        mainBalancePaise: -mainToDebit,
        promotionalBalancePaise: -promoToDebit,
        totalSpentPaise: totalNeeded
      }
    },
    { new: true }
  );

  if (!walletAfter) {
    throw ApiError.badRequest('Insufficient wallet balance', [], 'INSUFFICIENT_WALLET_BALANCE');
  }

  return {
    mainDebited: mainToDebit,
    promoDebited: promoToDebit,
    totalDebited: totalNeeded,
    mainBalanceBefore: availMain,
    mainBalanceAfter: walletAfter.mainBalancePaise,
    promoBalanceBefore: availPromo,
    promoBalanceAfter: walletAfter.promotionalBalancePaise
  };
};

const listTransactions = async (userId, query = {}) => {
  const { page = 1, limit = 20, walletType, type, direction, status } = query;
  const filter = { user: userId };
  if (walletType) filter.walletType = walletType;
  if (type) filter.type = type;
  if (direction) filter.direction = direction;
  if (status) filter.status = status;
  const skip = (Number(page) - 1) * Number(limit);
  const [items, total] = await Promise.all([
    WalletTransaction.find(filter).sort({ createdAt: -1 }).skip(skip).limit(Number(limit)).lean(),
    WalletTransaction.countDocuments(filter),
  ]);
  return { items, total, page: Number(page), limit: Number(limit) };
};

const createRechargeOrder = async (userId, amountPaise, idempotencyKey = null) => {
  if (!Number.isInteger(amountPaise) || amountPaise < MIN_RECHARGE_PAISE || amountPaise > MAX_RECHARGE_PAISE) {
    throw ApiError.badRequest('Invalid recharge amount');
  }
  if (idempotencyKey) {
    const existing = await WalletRecharge.findOne({ idempotencyKey }).lean();
    if (existing) return { recharge: existing, razorpayOrder: { id: existing.razorpayOrderId, amount: existing.amountPaise, currency: existing.currency } };
  }

  const options = {
    amount: amountPaise,
    currency: 'INR',
    receipt: `wlt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    notes: { userId: String(userId), purpose: 'wallet_recharge' },
  };
  let rzOrder;
  try {
    rzOrder = await razorpay.orders.create(options);
  } catch (err) {
    logger.error('Razorpay order creation failed', err);
    throw ApiError.badRequest('Failed to create payment order');
  }

  const recharge = await WalletRecharge.create({
    user: userId,
    amountPaise,
    currency: 'INR',
    razorpayOrderId: rzOrder.id,
    status: 'created',
    idempotencyKey: idempotencyKey || null,
  });

  return { recharge, razorpayOrder: rzOrder, keyId: config.razorpay.keyId };
};

const verifyRecharge = async (userId, { razorpayOrderId, razorpayPaymentId, razorpaySignature }, idempotencyKey = null) => {
  if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    throw ApiError.badRequest('Missing payment details');
  }

  // Idempotency: already verified?
  const existingRecharge = await WalletRecharge.findOne({ razorpayOrderId });
  if (!existingRecharge) throw ApiError.notFound('Recharge record not found');
  if (existingRecharge.user.toString() !== String(userId)) throw ApiError.forbidden('Not authorized');
  if (existingRecharge.status === 'verified') {
    return { success: true, alreadyProcessed: true, recharge: existingRecharge };
  }

  // Signature verification
  const body = `${razorpayOrderId}|${razorpayPaymentId}`;
  const expected = crypto.createHmac('sha256', config.razorpay.keySecret).update(body).digest('hex');
  const expectedBuf = Buffer.from(expected, 'utf8');
  const sigBuf = Buffer.from(String(razorpaySignature || '').trim(), 'utf8');
  if (expectedBuf.length !== sigBuf.length || !crypto.timingSafeEqual(expectedBuf, sigBuf)) {
    throw ApiError.badRequest('Invalid payment signature', [], 'INVALID_SIGNATURE');
  }

  // Fetch payment from Razorpay to confirm captured status & amount
  let payment;
  try {
    payment = await razorpay.payments.fetch(razorpayPaymentId);
  } catch (err) {
    logger.error('Razorpay payment fetch failed', err);
    throw ApiError.badRequest('Unable to verify payment with gateway');
  }
  if (!payment) {
    throw ApiError.badRequest('Payment not found');
  }
  // RUPAY / some card flows may return 'authorized' before capture; attempt capture.
  if (payment.status === 'authorized') {
    try {
      payment = await razorpay.payments.capture(razorpayPaymentId, existingRecharge.amountPaise, 'INR');
    } catch (err) {
      logger.error('Razorpay capture failed', err);
    }
  }
  if (!payment || payment.status !== 'captured') {
    throw ApiError.badRequest('Payment not captured');
  }
  if (Number(payment.amount) !== existingRecharge.amountPaise) {
    throw ApiError.badRequest('Payment amount mismatch');
  }
  if (String(payment.currency || '').toUpperCase() !== 'INR') {
    throw ApiError.badRequest('Payment currency mismatch');
  }
  if (!payment.order_id || String(payment.order_id) !== String(razorpayOrderId)) {
    throw ApiError.badRequest('Payment order mismatch');
  }

  const credit = await creditWalletAtomically({
    userId,
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature,
    description: 'Wallet recharge via Razorpay',
    txIdempotencyKey: idempotencyKey || `recharge:${razorpayPaymentId}`
  });

  if (credit.alreadyProcessed) {
    return { success: true, alreadyProcessed: true, recharge: credit.recharge };
  }
  return {
    success: true,
    alreadyProcessed: false,
    recharge: credit.recharge,
    balance: credit.balance
  };
};

const processWalletRechargeFromWebhook = async (razorpayOrderId, razorpayPaymentId, paymentEntity) => {
  if (!razorpayOrderId) return { processed: false, reason: 'no_order_id' };
  const recharge = await WalletRecharge.findOne({ razorpayOrderId });
  if (!recharge) return { processed: false, reason: 'no_recharge_record' };
  if (recharge.status === 'verified') return { processed: false, reason: 'already_verified' };

  let verifiedPayment = paymentEntity;
  const liveMode = String(config.razorpay.keyId || '').startsWith('rzp_live_');
  if (liveMode && razorpayPaymentId) {
    try {
      verifiedPayment = await razorpay.payments.fetch(razorpayPaymentId);
    } catch (err) {
      logger.error('Wallet webhook payment fetch failed', err);
      return { processed: false, reason: 'payment_fetch_failed' };
    }
  }
  if (verifiedPayment) {
    if (verifiedPayment.status === 'authorized') {
      try {
        verifiedPayment = await razorpay.payments.capture(
          razorpayPaymentId || verifiedPayment.id,
          recharge.amountPaise,
          'INR'
        );
      } catch (err) {
        logger.error('Webhook capture failed', err);
      }
    }
    if (verifiedPayment.status !== 'captured') {
      return { processed: false, reason: 'not_captured' };
    }
    if (Number(verifiedPayment.amount) !== recharge.amountPaise) {
      return { processed: false, reason: 'amount_mismatch' };
    }
    if (String(verifiedPayment.currency || '').toUpperCase() !== 'INR') {
      return { processed: false, reason: 'currency_mismatch' };
    }
    if (!verifiedPayment.order_id || String(verifiedPayment.order_id) !== String(razorpayOrderId)) {
      return { processed: false, reason: 'order_mismatch' };
    }
  } else if (liveMode) {
    return { processed: false, reason: 'payment_missing' };
  }

  const credit = await creditWalletAtomically({
    userId: recharge.user,
    razorpayOrderId,
    razorpayPaymentId: razorpayPaymentId || recharge.razorpayPaymentId,
    description: 'Wallet recharge via Razorpay (webhook)',
    txIdempotencyKey: `webhook:recharge:${razorpayPaymentId || razorpayOrderId}`
  });

  if (credit.alreadyProcessed) {
    return { processed: false, reason: 'already_verified' };
  }
  return { processed: true, balance: credit.balance };
};

module.exports = {
  getOrCreateWallet,
  getBalance,
  listTransactions,
  createRechargeOrder,
  verifyRecharge,
  processWalletRechargeFromWebhook,
  creditPromotionalCashback,
  reversePromotionalCashback,
  creditMainCashback,
  reverseMainCashback,
  debitWalletsForOrder,
  MIN_RECHARGE_PAISE,
  MAX_RECHARGE_PAISE,
};
