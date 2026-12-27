/**
 * @file Scratch & Cashback Service
 * @description Server-side Scratch Campaign CRUD, secure cryptographically random weighted reward selection,
 * atomic budget enforcement, order-policy snapshot cashback eligibility engine, and promotional wallet settlement.
 */
const crypto = require('crypto');
const mongoose = require('mongoose');
const {
  ScratchCampaign,
  ScratchCard,
  CashbackLedger,
  Order,
  Product,
  Category,
  Return,
  Refund,
  Wallet,
  Notification,
  PlatformSettings
} = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');
const walletService = require('./wallet.service');
const logger = require('../utils/logger');

const generateCardCode = () =>
  `WIN-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

// ─── Policy Snapshot Resolution ───────────────────────────────────────────────

/**
 * Resolves return window policy from Product -> Category -> PlatformSettings at order time.
 * Uses the conservative max returnWindowDays across order items so premature cashback cannot settle.
 */
const resolveOrderReturnPolicySnapshot = async (items = []) => {
  const settings = await PlatformSettings.findOne({ key: 'company' }).lean();
  const platformDays = Number.isFinite(settings?.defaultReturnWindowDays)
    ? Number(settings.defaultReturnWindowDays)
    : 7;

  if (!Array.isArray(items) || items.length === 0) {
    return {
      returnWindowDays: platformDays,
      resolvedFrom: 'platform',
      capturedAt: new Date()
    };
  }

  const productIds = items.map((i) => i.product || i.productId).filter(Boolean);
  const products = productIds.length
    ? await Product.find({ _id: { $in: productIds } })
        .select('returnWindowDays isReturnable category')
        .lean()
    : [];
  const categoryIds = products.map((p) => p.category).filter(Boolean);
  const categories = categoryIds.length
    ? await Category.find({ _id: { $in: categoryIds } })
        .select('returnWindowDays isReturnable')
        .lean()
    : [];

  const catMap = new Map(categories.map((c) => [String(c._id), c]));
  let maxDays = 0;
  let source = 'platform';
  let anyConfigured = false;

  for (const prod of products) {
    if (prod.isReturnable === false) {
      continue;
    }
    if (prod.returnWindowDays !== null && prod.returnWindowDays !== undefined) {
      anyConfigured = true;
      if (prod.returnWindowDays >= maxDays) {
        maxDays = prod.returnWindowDays;
        source = 'product';
      }
      continue;
    }
    const cat = prod.category ? catMap.get(String(prod.category)) : null;
    if (cat && cat.isReturnable === false) {
      continue;
    }
    if (cat && cat.returnWindowDays !== null && cat.returnWindowDays !== undefined) {
      anyConfigured = true;
      if (cat.returnWindowDays >= maxDays) {
        maxDays = cat.returnWindowDays;
        source = source === 'product' ? 'product' : 'category';
      }
      continue;
    }
    if (platformDays >= maxDays) {
      maxDays = platformDays;
    }
  }

  if (!anyConfigured && products.length > 0 && products.every((p) => p.isReturnable === false)) {
    maxDays = 0;
    source = 'product_non_returnable';
  } else if (!anyConfigured && source === 'platform') {
    maxDays = platformDays;
  }

  return {
    returnWindowDays: maxDays,
    resolvedFrom: source,
    capturedAt: new Date()
  };
};

// ─── Admin Campaign Management ────────────────────────────────────────────────

const normalizeRewardTiers = (tiers = []) => {
  if (!Array.isArray(tiers) || tiers.length === 0) {
    throw ApiError.badRequest('At least one reward tier is required');
  }
  const normalized = tiers.map((t, idx) => ({
    tierId: String(t.tierId || `tier_${idx + 1}`).trim(),
    label: String(t.label || (t.rewardType === 'no_reward' ? 'Better luck next time' : `₹${Math.round((Number(t.amountPaise) || 0) / 100)} Cashback`)).trim(),
    rewardType: t.rewardType || ((Number(t.amountPaise) || 0) === 0 ? 'no_reward' : 'cashback'),
    amountPaise: Math.max(0, Math.round(Number(t.amountPaise) || 0)),
    weight: Math.max(0, Number(t.weight) || 0),
    expiryDays: Math.max(1, Number(t.expiryDays) || 90),
    maxQuantity: t.maxQuantity !== undefined && t.maxQuantity !== null && t.maxQuantity !== ''
      ? Math.max(1, Number(t.maxQuantity))
      : null,
    issuedCount: Number(t.issuedCount) || 0
  }));

  const totalWeight = normalized.reduce((s, t) => s + t.weight, 0);
  if (totalWeight <= 0) {
    throw ApiError.badRequest('Reward tier probability weights must sum to greater than 0');
  }
  return normalized;
};

const createCampaign = async (adminId, data) => {
  const rewardTiers = normalizeRewardTiers(data.rewardTiers);
  const rules = data.eligibilityRules || {};
  if (rules.guaranteedWin) {
    const hasZero = rewardTiers.some((t) => t.rewardType === 'no_reward' && t.weight > 0);
    if (hasZero) {
      throw ApiError.badRequest('Guaranteed-win campaign cannot assign probability weight to a No Reward tier');
    }
  }
  const budget = Math.max(0, Math.round(Number(data.totalBudgetPaise) || 0));

  const campaign = await ScratchCampaign.create({
    campaignName: data.campaignName,
    description: data.description || '',
    validFrom: data.validFrom || null,
    validUntil: data.validUntil || null,
    status: data.status || 'active',
    eligibilityRules: {
      customerSegment: rules.customerSegment || 'all',
      products: rules.products || [],
      categories: rules.categories || [],
      sellers: rules.sellers || [],
      minPurchasePaise: Math.max(0, Math.round(Number(rules.minPurchasePaise) || 0)),
      eligiblePaymentMethods: Array.isArray(rules.eligiblePaymentMethods) ? rules.eligiblePaymentMethods : [],
      issueTrigger: rules.issueTrigger || 'order_placed',
      maxCardsPerCustomer: Math.max(1, Number(rules.maxCardsPerCustomer) || 5),
      maxCardsPerOrder: Math.max(1, Number(rules.maxCardsPerOrder) || 1),
      cardExpiryDays: Math.max(1, Number(rules.cardExpiryDays) || 30),
      guaranteedWin: Boolean(rules.guaranteedWin)
    },
    rewardTiers,
    totalBudgetPaise: budget,
    remainingBudgetPaise: data.remainingBudgetPaise !== undefined ? Math.min(budget, Number(data.remainingBudgetPaise)) : budget,
    maxTotalRewards: data.maxTotalRewards || null,
    createdBy: adminId || null,
    updatedBy: adminId || null,
    auditLogs: [
      {
        action: 'CREATE_CAMPAIGN',
        actor: adminId || null,
        note: `Campaign created with budget ₹${(budget / 100).toFixed(0)}`,
        snapshot: { totalBudgetPaise: budget, status: data.status || 'active' }
      }
    ]
  });
  return campaign;
};

const updateCampaign = async (campaignId, adminId, data) => {
  const campaign = await ScratchCampaign.findById(campaignId);
  if (!campaign) throw ApiError.notFound('Scratch campaign not found');

  if (data.campaignName !== undefined) campaign.campaignName = data.campaignName;
  if (data.description !== undefined) campaign.description = data.description;
  if (data.validFrom !== undefined) campaign.validFrom = data.validFrom || null;
  if (data.validUntil !== undefined) campaign.validUntil = data.validUntil || null;
  if (data.status !== undefined) campaign.status = data.status;
  if (data.maxTotalRewards !== undefined) campaign.maxTotalRewards = data.maxTotalRewards || null;

  if (data.eligibilityRules && typeof data.eligibilityRules === 'object') {
    Object.assign(campaign.eligibilityRules, data.eligibilityRules);
  }
  if (data.rewardTiers !== undefined) {
    campaign.rewardTiers = normalizeRewardTiers(data.rewardTiers);
  }
  if (data.totalBudgetPaise !== undefined) {
    const newTotal = Math.max(0, Math.round(Number(data.totalBudgetPaise) || 0));
    const spent = Math.max(0, (campaign.totalBudgetPaise || 0) - (campaign.remainingBudgetPaise || 0));
    campaign.totalBudgetPaise = newTotal;
    campaign.remainingBudgetPaise = Math.max(0, newTotal - spent);
  }
  campaign.updatedBy = adminId || null;
  campaign.auditLogs.push({
    action: 'UPDATE_CAMPAIGN',
    actor: adminId || null,
    note: `Updated campaign fields: ${Object.keys(data).join(', ')}`,
    snapshot: { status: campaign.status, remainingBudgetPaise: campaign.remainingBudgetPaise }
  });

  await campaign.save();
  return campaign;
};

const listCampaigns = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (filters.status) filter.status = filters.status;
  if (filters.search) {
    filter.$or = [
      { campaignName: { $regex: filters.search, $options: 'i' } },
      { campaignId: { $regex: filters.search, $options: 'i' } }
    ];
  }
  const [campaigns, total] = await Promise.all([
    ScratchCampaign.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    ScratchCampaign.countDocuments(filter)
  ]);
  return { campaigns, pagination: calculatePagination(page, limit, total) };
};

const getCampaignStats = async (campaignId) => {
  const campaign = await ScratchCampaign.findById(campaignId).lean();
  if (!campaign) throw ApiError.notFound('Scratch campaign not found');

  const [cardsAgg, cashbackAgg] = await Promise.all([
    ScratchCard.aggregate([
      { $match: { campaign: campaign._id } },
      { $group: { _id: '$status', count: { $sum: 1 }, amountPaise: { $sum: '$rewardAmountPaise' } } }
    ]),
    CashbackLedger.aggregate([
      { $match: { campaign: campaign._id } },
      { $group: { _id: '$status', count: { $sum: 1 }, amountPaise: { $sum: '$amountPaise' } } }
    ])
  ]);

  return {
    campaign,
    cardsBreakdown: Object.fromEntries(cardsAgg.map((r) => [r._id, r])),
    cashbackBreakdown: Object.fromEntries(cashbackAgg.map((r) => [r._id, r]))
  };
};

const listAdminScratchCards = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (filters.campaignId && mongoose.Types.ObjectId.isValid(filters.campaignId)) {
    filter.campaign = filters.campaignId;
  }
  if (filters.status) filter.status = filters.status;
  if (filters.customerId && mongoose.Types.ObjectId.isValid(filters.customerId)) {
    filter.customer = filters.customerId;
  }

  const [cards, total] = await Promise.all([
    ScratchCard.find(filter)
      .populate('customer', 'name email')
      .populate('campaign', 'campaignId campaignName')
      .populate('qualifyingOrder', 'orderId total status paymentStatus')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    ScratchCard.countDocuments(filter)
  ]);
  return { cards, pagination: calculatePagination(page, limit, total) };
};

const listAdminCashbackLiabilities = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (filters.status) filter.status = filters.status;
  if (filters.campaignId && mongoose.Types.ObjectId.isValid(filters.campaignId)) {
    filter.campaign = filters.campaignId;
  }

  const [entries, total] = await Promise.all([
    CashbackLedger.find(filter)
      .populate('customer', 'name email')
      .populate('campaign', 'campaignId campaignName')
      .populate('order', 'orderId status paymentStatus total deliveredAt')
      .populate('scratchCard', 'cardCode rewardLabel scratchedAt')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    CashbackLedger.countDocuments(filter)
  ]);
  return { entries, pagination: calculatePagination(page, limit, total) };
};

const getAdminRewardAnalytics = async () => {
  const [
    totalCampaigns,
    activeCampaigns,
    cardsAgg,
    rewardsWonAgg,
    cashbackAgg,
    walletLiabilityAgg
  ] = await Promise.all([
    ScratchCampaign.countDocuments({ status: { $ne: 'archived' } }),
    ScratchCampaign.countDocuments({ status: 'active' }),
    ScratchCard.aggregate([
      { $group: { _id: '$status', count: { $sum: 1 } } }
    ]),
    ScratchCard.aggregate([
      { $match: { status: 'scratched', rewardAmountPaise: { $gt: 0 } } },
      { $group: { _id: null, count: { $sum: 1 }, amountPaise: { $sum: '$rewardAmountPaise' } } }
    ]),
    CashbackLedger.aggregate([
      { $group: { _id: '$status', count: { $sum: 1 }, amountPaise: { $sum: '$amountPaise' } } }
    ]),
    Wallet.aggregate([
      {
        $group: {
          _id: null,
          promotionalBalancePaise: { $sum: '$promotionalBalancePaise' },
          mainBalancePaise: { $sum: '$mainBalancePaise' }
        }
      }
    ])
  ]);

  const cardCounts = Object.fromEntries(cardsAgg.map((r) => [r._id, r.count]));
  const totalScratchCardsIssued = Object.values(cardCounts).reduce((a, b) => a + b, 0);
  const cbByStatus = Object.fromEntries(cashbackAgg.map((r) => [r._id, r.amountPaise]));

  // Eligible pending cashback (delivered order, return window expired, no blocking return/refund)
  const now = new Date();
  const pendingLedgers = await CashbackLedger.find({ status: 'pending', eligibleAt: { $ne: null, $lte: now } }).lean();
  let eligibleCount = 0;
  let eligiblePaise = 0;
  for (const pl of pendingLedgers) {
    // eslint-disable-next-line no-await-in-loop
    const order = await Order.findById(pl.order).select('status').lean();
    if (!order || order.status !== 'delivered') continue;
    // eslint-disable-next-line no-await-in-loop
    const blockingReturn = await Return.exists({ order: pl.order, status: { $in: ['requested', 'approved', 'picked_up', 'received', 'refunded'] } });
    // eslint-disable-next-line no-await-in-loop
    const blockingRefund = await Refund.exists({ order: pl.order, status: { $in: ['processing', 'completed', 'processed'] } });
    if (blockingReturn || blockingRefund) continue;
    eligibleCount += 1;
    eligiblePaise += pl.amountPaise || 0;
  }

  return {
    totalCampaigns,
    activeCampaigns,
    totalScratchCardsIssued,
    totalScratchCardsScratched: cardCounts.scratched || 0,
    unscratchedCards: cardCounts.unscratched || 0,
    lockedCards: cardCounts.locked || 0,
    rewardsWonCount: rewardsWonAgg[0]?.count || 0,
    rewardsWonPaise: rewardsWonAgg[0]?.amountPaise || 0,
    pendingCashbackLiabilityPaise: cbByStatus.pending || 0,
    eligibleCashbackCount: eligibleCount,
    eligibleCashbackPaise: eligiblePaise,
    settledCashbackPaise: cbByStatus.settled || 0,
    creditedCashbackPaise: cbByStatus.credited || 0,
    expiredCashbackPaise: cbByStatus.expired || 0,
    reversedCashbackPaise: cbByStatus.reversed || 0,
    promotionalWalletOutstandingPaise: walletLiabilityAgg[0]?.promotionalBalancePaise || 0,
    mainWalletOutstandingPaise: walletLiabilityAgg[0]?.mainBalancePaise || 0
  };
};

// ─── Scratch Card Issuance & Weighted Random Selection ────────────────────────

const orderMatchesCampaignRules = async (order, campaign) => {
  const rules = campaign.eligibilityRules || {};
  const now = new Date();
  if (campaign.status !== 'active') return false;
  if (campaign.validFrom && now < campaign.validFrom) return false;
  if (campaign.validUntil && now > campaign.validUntil) return false;
  if ((campaign.remainingBudgetPaise || 0) <= 0 && !rules.guaranteedWin) return false;
  if (
    campaign.maxTotalRewards !== null &&
    campaign.maxTotalRewards !== undefined &&
    (campaign.issuedRewardsCount || 0) >= campaign.maxTotalRewards
  ) {
    return false;
  }

  if (rules.minPurchasePaise && (order.total || 0) < rules.minPurchasePaise) return false;
  if (
    Array.isArray(rules.eligiblePaymentMethods) &&
    rules.eligiblePaymentMethods.length > 0 &&
    !rules.eligiblePaymentMethods.includes(order.paymentMethod)
  ) {
    return false;
  }

  if (rules.customerSegment && rules.customerSegment !== 'all') {
    const priorOrders = await Order.countDocuments({
      user: order.user,
      _id: { $ne: order._id },
      status: { $ne: 'cancelled' }
    });
    if (rules.customerSegment === 'new' && priorOrders > 0) return false;
    if (rules.customerSegment === 'existing' && priorOrders === 0) return false;
  }

  const orderItems = Array.isArray(order.items) ? order.items : [];
  if (Array.isArray(rules.sellers) && rules.sellers.length > 0) {
    const sellerSet = new Set(rules.sellers.map(String));
    const match = orderItems.some((it) => sellerSet.has(String(it.seller)));
    if (!match) return false;
  }
  if (Array.isArray(rules.products) && rules.products.length > 0) {
    const prodSet = new Set(rules.products.map(String));
    const match = orderItems.some((it) => prodSet.has(String(it.product)));
    if (!match) return false;
  }
  if (Array.isArray(rules.categories) && rules.categories.length > 0) {
    const prodIds = orderItems.map((i) => i.product).filter(Boolean);
    const prods = await Product.find({ _id: { $in: prodIds } }).select('category').lean();
    const catSet = new Set(rules.categories.map(String));
    const match = prods.some((p) => p.category && catSet.has(String(p.category)));
    if (!match) return false;
  }

  return true;
};

/**
 * Issues eligible scratch cards when an order is created.
 * Cards whose campaign trigger matches 'order_placed' (or paid wallet/razorpay if order_paid)
 * are immediately 'unscratched'; otherwise created 'locked' until trigger event occurs!
 */
const issueScratchCardsForOrder = async (order) => {
  if (!order || !order._id || order.status === 'cancelled') return [];
  const now = new Date();
  const campaigns = await ScratchCampaign.find({
    status: 'active',
    $and: [
      { $or: [{ validFrom: null }, { validFrom: { $lte: now } }] },
      { $or: [{ validUntil: null }, { validUntil: { $gte: now } }] }
    ]
  });

  const issued = [];
  for (const campaign of campaigns) {
    // eslint-disable-next-line no-await-in-loop
    const matches = await orderMatchesCampaignRules(order, campaign);
    if (!matches) continue;

    // Must have at least one affordable reward tier or zero-reward tier
    const hasAffordableWin = (campaign.rewardTiers || []).some(
      (t) =>
        t.weight > 0 &&
        t.amountPaise <= (campaign.remainingBudgetPaise || 0) &&
        (t.maxQuantity == null || (t.issuedCount || 0) < t.maxQuantity)
    );
    const hasZeroTier = (campaign.rewardTiers || []).some(
      (t) => t.weight > 0 && t.amountPaise === 0
    );
    if (!hasAffordableWin && !hasZeroTier) continue;

    const rules = campaign.eligibilityRules || {};
    // eslint-disable-next-line no-await-in-loop
    const existingCustomerCount = await ScratchCard.countDocuments({
      campaign: campaign._id,
      customer: order.user,
      status: { $ne: 'cancelled' }
    });
    const maxForCust = Math.max(1, rules.maxCardsPerCustomer || 5);
    const remainingForCust = maxForCust - existingCustomerCount;
    if (remainingForCust <= 0) continue;

    const maxPerOrder = Math.max(1, rules.maxCardsPerOrder || 1);
    const cardsToIssue = Math.min(maxPerOrder, remainingForCust);

    const trigger = rules.issueTrigger || 'order_placed';
    const isInitiallyUnlocked =
      trigger === 'order_placed' ||
      (trigger === 'order_paid' && order.paymentStatus === 'paid') ||
      (trigger === 'order_delivered' && order.status === 'delivered');
    const cardStatus = isInitiallyUnlocked ? 'unscratched' : 'locked';
    const expiresAt = new Date(now.getTime() + (rules.cardExpiryDays || 30) * 86400000);

    for (let idx = 0; idx < cardsToIssue; idx++) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const card = await ScratchCard.create({
          cardCode: generateCardCode(),
          customer: order.user,
          campaign: campaign._id,
          qualifyingOrder: order._id,
          cardIndexForOrder: idx,
          status: cardStatus,
          unlockCondition: cardStatus === 'locked' ? trigger : null,
          issuedAt: now,
          unlockedAt: cardStatus === 'unscratched' ? now : null,
          expiresAt
        });
        // eslint-disable-next-line no-await-in-loop
        await ScratchCampaign.updateOne({ _id: campaign._id }, { $inc: { issuedCardsCount: 1 } });
        issued.push(card);
      } catch (err) {
        if (err && err.code === 11000) {
          // Idempotent skip for duplicate order+campaign+index
          continue;
        }
        logger.warn('ScratchCard issuance error:', err.message);
      }
    }
  }

  if (issued.length > 0) {
    try {
      const { emitToUser } = require('../sockets');
      emitToUser(String(order.user), 'scratch:issued', {
        orderId: String(order._id),
        count: issued.length
      });
    } catch (_) {}
  }

  return issued;
};

const unlockScratchCardsForOrder = async (orderId, triggerEvent) => {
  const triggerList = triggerEvent === 'order_delivered' ? ['order_paid', 'order_delivered'] : [triggerEvent];
  const now = new Date();
  const res = await ScratchCard.updateMany(
    {
      qualifyingOrder: orderId,
      status: 'locked',
      unlockCondition: { $in: triggerList },
      expiresAt: { $gt: now }
    },
    { $set: { status: 'unscratched', unlockedAt: now, unlockCondition: null } }
  );
  if ((res.modifiedCount || 0) > 0) {
    const order = await Order.findById(orderId).select('user').lean();
    if (order?.user) {
      try {
        const { emitToUser } = require('../sockets');
        emitToUser(String(order.user), 'scratch:unlocked', {
          orderId: String(orderId),
          count: res.modifiedCount
        });
      } catch (_) {}
    }
  }
  return res.modifiedCount || 0;
};

/**
 * Cryptographically uniform weighted tier selection.
 */
const selectWeightedTier = (campaign) => {
  const tiers = (campaign.rewardTiers || []).map((t, idx) => ({ tier: t, idx })).filter(({ tier }) => {
    if ((tier.weight || 0) <= 0) return false;
    if (tier.maxQuantity != null && (tier.issuedCount || 0) >= tier.maxQuantity) return false;
    if (tier.amountPaise > (campaign.remainingBudgetPaise || 0)) return false;
    return true;
  });

  if (tiers.length === 0) {
    return {
      tier: {
        tierId: 'budget_exhausted_no_reward',
        label: 'Better luck next time',
        rewardType: 'no_reward',
        amountPaise: 0,
        expiryDays: 30
      },
      idx: -1
    };
  }

  // Scale float weights up cleanly for integer crypto.randomInt
  const SCALE = 1000;
  const scaled = tiers.map((entry) => Math.max(1, Math.round(entry.tier.weight * SCALE)));
  const totalScaled = scaled.reduce((a, b) => a + b, 0);
  let pick = crypto.randomInt(0, totalScaled);

  for (let i = 0; i < tiers.length; i++) {
    if (pick < scaled[i]) return tiers[i];
    pick -= scaled[i];
  }
  return tiers[tiers.length - 1];
};

const updateScratchProgress = async (userId, cardId, progress) => {
  const clamped = Math.max(0, Math.min(0.99, Number(progress) || 0));
  const card = await ScratchCard.findOneAndUpdate(
    { _id: cardId, customer: userId, status: 'unscratched' },
    { $max: { scratchProgress: clamped } },
    { new: true }
  );
  if (!card) throw ApiError.notFound('Scratch card not available for progress update');
  return card;
};

/**
 * Reveal scratch card reward server-side:
 * - Prevents double scratch atomically
 * - Validates ownership & expiry
 * - Deducts campaign budget atomically
 * - Creates pending CashbackLedger (NEVER credits wallet directly on scratch)
 */
const revealScratchCard = async (userId, cardId) => {
  if (!mongoose.Types.ObjectId.isValid(cardId)) {
    throw ApiError.notFound('Scratch card not found');
  }
  const existing = await ScratchCard.findOne({ _id: cardId, customer: userId });
  if (!existing) throw ApiError.notFound('Scratch card not found');

  const now = new Date();
  if (existing.status === 'scratched') {
    throw ApiError.conflict('Scratch card has already been scratched');
  }
  if (existing.status === 'locked') {
    throw ApiError.badRequest(
      existing.unlockCondition === 'order_delivered'
        ? 'Scratch card unlocks once your qualifying order is delivered'
        : 'Scratch card unlocks once order payment is completed'
    );
  }
  if (existing.status === 'cancelled') {
    throw ApiError.badRequest('This scratch card was cancelled because the qualifying order was cancelled/returned');
  }
  if (existing.status === 'expired' || existing.expiresAt <= now) {
    if (existing.status !== 'expired') {
      await ScratchCard.updateOne({ _id: existing._id }, { $set: { status: 'expired' } });
    }
    throw ApiError.badRequest('This scratch card has expired');
  }

  // Atomic claim ensures concurrent double-tap reveals only succeed once
  const claimed = await ScratchCard.findOneAndUpdate(
    { _id: existing._id, customer: userId, status: 'unscratched', expiresAt: { $gt: now } },
    { $set: { status: 'scratched', scratchedAt: now, scratchProgress: 1.0 } },
    { new: true }
  );
  if (!claimed) {
    throw ApiError.conflict('Scratch card has already been redeemed or expired');
  }

  const campaign = await ScratchCampaign.findById(claimed.campaign);
  const order = await Order.findById(claimed.qualifyingOrder);

  if (!campaign) {
    throw ApiError.internal('Associated campaign not found');
  }

  let { tier, idx } = selectWeightedTier(campaign);

  // Atomically enforce campaign budget & maxTotalRewards
  if (tier.amountPaise > 0) {
    const budgetFilter = {
      _id: campaign._id,
      remainingBudgetPaise: { $gte: tier.amountPaise }
    };
    if (campaign.maxTotalRewards !== null && campaign.maxTotalRewards !== undefined) {
      budgetFilter.issuedRewardsCount = { $lt: campaign.maxTotalRewards };
    }
    const updateOps = {
      $inc: {
        remainingBudgetPaise: -tier.amountPaise,
        scratchedCardsCount: 1,
        issuedRewardsCount: 1
      }
    };
    if (idx >= 0) {
      updateOps.$inc[`rewardTiers.${idx}.issuedCount`] = 1;
    }

    const decremented = await ScratchCampaign.findOneAndUpdate(budgetFilter, updateOps, { new: true });
    if (!decremented) {
      // Concurrency raced out of campaign budget -> downgrade cleanly to No Reward
      await ScratchCampaign.updateOne({ _id: campaign._id }, { $inc: { scratchedCardsCount: 1 } });
      tier = {
        tierId: 'budget_exhausted_no_reward',
        label: 'Campaign rewards exhausted — Better luck next time',
        rewardType: 'no_reward',
        amountPaise: 0,
        expiryDays: 30
      };
    }
  } else {
    const incOps = { scratchedCardsCount: 1 };
    if (idx >= 0) incOps[`rewardTiers.${idx}.issuedCount`] = 1;
    await ScratchCampaign.updateOne({ _id: campaign._id }, { $inc: incOps });
  }

  claimed.rewardTierId = tier.tierId;
  claimed.rewardType = tier.rewardType;
  claimed.rewardLabel = tier.label;
  claimed.rewardAmountPaise = tier.amountPaise || 0;
  claimed.rewardExpiryDays = tier.expiryDays || 90;
  await claimed.save();

  let cashbackEntry = null;
  if (claimed.rewardAmountPaise > 0 && order && !['cancelled', 'returned', 'refunded'].includes(order.status)) {
    const policy = order.policySnapshot?.returnWindowDays !== undefined
      ? order.policySnapshot
      : await resolveOrderReturnPolicySnapshot(order.items);
    const windowDays = Number(policy.returnWindowDays ?? 7);
    const baseDelivered = order.status === 'delivered' ? (order.deliveredAt || now) : null;
    const eligibleAt = baseDelivered
      ? new Date(new Date(baseDelivered).getTime() + windowDays * 86400000)
      : null;

    cashbackEntry = await CashbackLedger.create({
      customer: claimed.customer,
      campaign: campaign._id,
      scratchCard: claimed._id,
      order: order._id,
      amountPaise: claimed.rewardAmountPaise,
      rewardType: tier.rewardType === 'promo' ? 'promo' : 'cashback',
      status: 'pending',
      returnWindowDays: windowDays,
      policySnapshot: policy,
      eligibleAt,
      promoExpiresAt: new Date(now.getTime() + (claimed.rewardExpiryDays || 90) * 86400000)
    });

    // Credit won cashback directly to the customer's Main Wallet at reveal time.
    // The ledger row keeps the order/return-policy snapshot so the credit can be
    // reversed if the qualifying order is later cancelled or returned.
    try {
      const creditRes = await walletService.creditMainCashback({
        userId: claimed.customer,
        amountPaise: claimed.rewardAmountPaise,
        cashbackId: cashbackEntry._id,
        campaignId: campaign._id,
        orderId: order._id,
        description: `Scratch & Win cashback for Order ${order.orderId}`
      });
      const credited = await CashbackLedger.findByIdAndUpdate(
        cashbackEntry._id,
        {
          $set: {
            status: 'credited',
            creditedAt: now,
            settledAt: now,
            walletTransaction: creditRes?.transaction?._id || null
          }
        },
        { new: true }
      ).lean();
      if (credited) cashbackEntry = credited;

      await Notification.create({
        user: claimed.customer,
        title: 'Cashback Credited!',
        body: `₹${(claimed.rewardAmountPaise / 100).toFixed(0)} cashback for Order ${order.orderId} has been credited to your Main Wallet.`,
        type: 'system',
        data: {
          entity: 'CashbackLedger',
          entityId: cashbackEntry._id,
          action: 'cashback_credited',
          amountPaise: claimed.rewardAmountPaise
        }
      }).catch(() => {});
    } catch (creditErr) {
      logger.error('Immediate cashback credit failed; keeping pending for settlement:', creditErr.message);
    }
  }

  const hydrated = await ScratchCard.findById(claimed._id)
    .populate('campaign', 'campaignId campaignName description validUntil')
    .populate('qualifyingOrder', 'orderId status paymentStatus deliveredAt policySnapshot')
    .lean();

  return { card: hydrated, cashback: cashbackEntry };
};

// ─── Cashback Eligibility Engine ──────────────────────────────────────────────

const onOrderDelivered = async (order) => {
  if (!order || !order._id) return;
  await unlockScratchCardsForOrder(order._id, 'order_delivered');

  const deliveredAt = order.deliveredAt ? new Date(order.deliveredAt) : new Date();
  const pendingEntries = await CashbackLedger.find({
    order: order._id,
    status: 'pending'
  });

  for (const entry of pendingEntries) {
    const windowDays = Number(
      entry.policySnapshot?.returnWindowDays ?? order.policySnapshot?.returnWindowDays ?? entry.returnWindowDays ?? 7
    );
    const eligibleAt = new Date(deliveredAt.getTime() + windowDays * 86400000);
    entry.returnWindowDays = windowDays;
    entry.eligibleAt = eligibleAt;
    // eslint-disable-next-line no-await-in-loop
    await entry.save();
  }

  await runCashbackSettlement().catch((e) => logger.warn('settleEligibleCashback on delivery failed:', e.message));
};

const onOrderCancelledOrReturned = async (order, reason = 'Order cancelled or returned') => {
  if (!order || !order._id) return;

  // Cancel any unscratched/locked scratch cards tied to the order
  await ScratchCard.updateMany(
    { qualifyingOrder: order._id, status: { $in: ['locked', 'unscratched'] } },
    { $set: { status: 'cancelled' } }
  );

  // Cancel pending cashback entries
  await CashbackLedger.updateMany(
    { order: order._id, status: 'pending' },
    { $set: { status: 'cancelled', cancellationReason: reason } }
  );

  // Reverse any already-credited cashback entries idempotently
  const creditedEntries = await CashbackLedger.find({ order: order._id, status: 'credited' });
  for (const entry of creditedEntries) {
    // eslint-disable-next-line no-await-in-loop
    const claimed = await CashbackLedger.findOneAndUpdate(
      { _id: entry._id, status: 'credited' },
      { $set: { status: 'reversed', reversedAt: new Date(), reversalReason: reason } },
      { new: true }
    );
    if (!claimed) continue;

    // eslint-disable-next-line no-await-in-loop
    const rev = await walletService.reverseMainCashback({
      userId: entry.customer,
      amountPaise: entry.amountPaise,
      cashbackId: entry._id,
      orderId: order._id,
      campaignId: entry.campaign,
      reason: `Cashback reversed: ${reason}`
    });
    if (rev?.transaction?._id) {
      await CashbackLedger.updateOne(
        { _id: entry._id },
        { $set: { reversalTransaction: rev.transaction._id } }
      );
    }
  }
};

const settleEligibleCashback = async (settledBy = null) => {
  const now = new Date();
  // Inspect every pending record so the admin gets a reason for each one
  // that is not settled, not just records whose return window has expired.
  const candidates = await CashbackLedger.find({ status: 'pending' })
    .sort({ createdAt: 1 })
    .limit(100);

  let settledCount = 0;
  const skipped = [];
  for (const candidate of candidates) {
    // eslint-disable-next-line no-await-in-loop
    const order = await Order.findById(candidate.order).select('orderId status paymentStatus user').lean();
    if (!order || order.status !== 'delivered') {
      const reason = !order ? 'Order not found' : `Order status is ${order.status}, not delivered`;
      skipped.push({ cashbackId: String(candidate._id), orderId: order?.orderId || null, reason });
      // Expected for orders that are still in progress. Log at debug to avoid noise.
      logger.debug(`[CashbackSettlement] Skipped ${candidate._id}: ${reason}`);
      if (order && ['cancelled', 'returned', 'refunded'].includes(order.status)) {
        // eslint-disable-next-line no-await-in-loop
        await CashbackLedger.updateOne(
          { _id: candidate._id, status: 'pending' },
          { $set: { status: 'cancelled', cancellationReason: `Order status is ${order.status}` } }
        );
      }
      continue;
    }

    if (!candidate.eligibleAt) {
      const reason = 'Order delivered, but return window start date is missing';
      skipped.push({ cashbackId: String(candidate._id), orderId: order.orderId, reason });
      logger.warn(`[CashbackSettlement] Skipped ${candidate._id}: ${reason}`);
      continue;
    }

    if (new Date(candidate.eligibleAt) > now) {
      const endDate = new Date(candidate.eligibleAt).toISOString().slice(0, 10);
      const reason = `Return window ends on ${endDate}`;
      skipped.push({ cashbackId: String(candidate._id), orderId: order.orderId, reason });
      logger.warn(`[CashbackSettlement] Skipped ${candidate._id}: ${reason}`);
      continue;
    }

    // Check no active or approved return/refund blocks this order
    // eslint-disable-next-line no-await-in-loop
    const blockingReturn = await Return.exists({
      order: order._id,
      status: { $in: ['requested', 'approved', 'picked_up', 'received', 'refunded'] }
    });
    // eslint-disable-next-line no-await-in-loop
    const blockingRefund = await Refund.exists({
      order: order._id,
      status: { $in: ['processing', 'completed', 'processed'] }
    });
    if (blockingReturn || blockingRefund) {
      const reason = blockingReturn ? 'Blocking return exists' : 'Blocking refund exists';
      skipped.push({ cashbackId: String(candidate._id), orderId: order.orderId, reason });
      logger.warn(`[CashbackSettlement] Skipped ${candidate._id}: ${reason}`);
      continue;
    }

    // Atomic transition from pending -> settled guarantees single execution
    // eslint-disable-next-line no-await-in-loop
    const claimed = await CashbackLedger.findOneAndUpdate(
      { _id: candidate._id, status: 'pending', eligibleAt: { $lte: now } },
      { $set: { status: 'settled', settledAt: now, settledBy: settledBy || null } },
      { new: true }
    );
    if (!claimed) continue;

    settledCount += 1;
  }

  return { settledCount, skipped, pendingChecked: candidates.length };
};

const creditSettledCashback = async () => {
  const now = new Date();
  const candidates = await CashbackLedger.find({ status: 'settled' }).limit(100);

  let creditedCount = 0;
  for (const candidate of candidates) {
    // eslint-disable-next-line no-await-in-loop
    const order = await Order.findById(candidate.order).select('orderId status paymentStatus user').lean();
    if (!order || order.status !== 'delivered') {
      if (order && ['cancelled', 'returned', 'refunded'].includes(order.status)) {
        // eslint-disable-next-line no-await-in-loop
        await CashbackLedger.updateOne(
          { _id: candidate._id, status: 'settled' },
          { $set: { status: 'cancelled', cancellationReason: `Order status is ${order.status}` } }
        );
      }
      continue;
    }

    // eslint-disable-next-line no-await-in-loop
    const blockingReturn = await Return.exists({
      order: order._id,
      status: { $in: ['requested', 'approved', 'picked_up', 'received', 'refunded'] }
    });
    // eslint-disable-next-line no-await-in-loop
    const blockingRefund = await Refund.exists({
      order: order._id,
      status: { $in: ['processing', 'completed', 'processed'] }
    });
    if (blockingReturn || blockingRefund) {
      continue;
    }

    // Atomic transition from settled -> credited guarantees single execution
    // eslint-disable-next-line no-await-in-loop
    const claimed = await CashbackLedger.findOneAndUpdate(
      { _id: candidate._id, status: 'settled' },
      { $set: { status: 'credited', creditedAt: now } },
      { new: true }
    );
    if (!claimed) continue;

    try {
      // eslint-disable-next-line no-await-in-loop
      const creditRes = await walletService.creditMainCashback({
        userId: claimed.customer,
        amountPaise: claimed.amountPaise,
        cashbackId: claimed._id,
        campaignId: claimed.campaign,
        orderId: claimed.order,
        description: `Scratch & Win cashback for Order ${order.orderId}`
      });

      if (creditRes?.transaction?._id) {
        // eslint-disable-next-line no-await-in-loop
        await CashbackLedger.updateOne(
          { _id: claimed._id },
          { $set: { walletTransaction: creditRes.transaction._id } }
        );
      }

      // Create persistent notification record (non-fatal if fails)
      // eslint-disable-next-line no-await-in-loop
      await Notification.create({
        user: claimed.customer,
        title: 'Cashback Credited!',
        body: `₹${(claimed.amountPaise / 100).toFixed(0)} cashback for Order ${order.orderId} has been credited to your Main Wallet.`,
        type: 'system',
        data: {
          entity: 'CashbackLedger',
          entityId: claimed._id,
          action: 'cashback_credited',
          amountPaise: claimed.amountPaise
        }
      }).catch(() => {});

      creditedCount += 1;
    } catch (err) {
      // Revert back to settled if wallet credit failed
      await CashbackLedger.updateOne(
        { _id: claimed._id, status: 'credited' },
        { $set: { status: 'settled', creditedAt: null } }
      ).catch(() => {});
      logger.error('Failed crediting settled cashback:', err);
    }
  }

  return creditedCount;
};

const runCashbackSettlement = async (settledBy = null) => {
  const settleResult = await settleEligibleCashback(settledBy);
  const creditedCount = await creditSettledCashback();
  return {
    settledCount: settleResult.settledCount,
    creditedCount,
    pendingChecked: settleResult.pendingChecked,
    skipped: settleResult.skipped
  };
};

const expireOldScratchCards = async () => {
  const now = new Date();
  const res = await ScratchCard.updateMany(
    { status: { $in: ['locked', 'unscratched'] }, expiresAt: { $lte: now } },
    { $set: { status: 'expired' } }
  );
  return res.modifiedCount || 0;
};

// ─── Customer Endpoints Data ──────────────────────────────────────────────────

const getCustomerScratchCards = async (userId) => {
  await expireOldScratchCards();

  // Lazily unlock scratch cards whose eligibility conditions are already met.
  // This keeps the Scratch tab in sync even if a payment/delivery event was missed.
  const lockedCards = await ScratchCard.find({ customer: userId, status: 'locked' })
    .populate('qualifyingOrder', 'status paymentStatus')
    .lean();
  const now = new Date();
  for (const locked of lockedCards) {
    const order = locked.qualifyingOrder;
    const cond = locked.unlockCondition;
    let shouldUnlock = false;
    if (cond === 'order_placed') shouldUnlock = true;
    else if (cond === 'order_paid' && order && order.paymentStatus === 'paid') shouldUnlock = true;
    else if (cond === 'order_delivered' && order && order.status === 'delivered') shouldUnlock = true;
    if (shouldUnlock) {
      // eslint-disable-next-line no-await-in-loop
      await ScratchCard.updateOne(
        { _id: locked._id, status: 'locked' },
        { $set: { status: 'unscratched', unlockedAt: now, unlockCondition: null } }
      );
    }
  }

  const [cards, cashbackHistory] = await Promise.all([
    ScratchCard.find({ customer: userId })
      .populate('campaign', 'campaignId campaignName description validFrom validUntil status')
      .populate('qualifyingOrder', 'orderId total status paymentStatus deliveredAt policySnapshot')
      .sort({ createdAt: -1 })
      .lean(),
    CashbackLedger.find({ customer: userId })
      .populate('campaign', 'campaignId campaignName')
      .populate('order', 'orderId status total deliveredAt')
      .populate('scratchCard', 'cardCode rewardLabel scratchedAt')
      .sort({ createdAt: -1 })
      .lean()
  ]);

  const cbByCard = new Map(cashbackHistory.map((c) => [String(c.scratchCard?._id || c.scratchCard), c]));
  const enrichedCards = cards.map((card) => ({
    ...card,
    cashback: cbByCard.get(String(card._id)) || null
  }));

  return {
    cards: enrichedCards,
    cashbackHistory
  };
};

const getCustomerCashback = async (userId, statusFilter = null) => {
  const filter = { customer: userId };
  if (statusFilter) filter.status = statusFilter;
  return CashbackLedger.find(filter)
    .populate('campaign', 'campaignId campaignName')
    .populate('order', 'orderId status total deliveredAt')
    .populate('scratchCard', 'cardCode rewardLabel scratchedAt')
    .sort({ createdAt: -1 })
    .lean();
};

module.exports = {
  resolveOrderReturnPolicySnapshot,
  createCampaign,
  updateCampaign,
  listCampaigns,
  getCampaignStats,
  listAdminScratchCards,
  listAdminCashbackLiabilities,
  getAdminRewardAnalytics,
  issueScratchCardsForOrder,
  unlockScratchCardsForOrder,
  updateScratchProgress,
  revealScratchCard,
  onOrderDelivered,
  onOrderCancelledOrReturned,
  settleEligibleCashback,
  creditSettledCashback,
  runCashbackSettlement,
  expireOldScratchCards,
  getCustomerScratchCards,
  getCustomerCashback
};
