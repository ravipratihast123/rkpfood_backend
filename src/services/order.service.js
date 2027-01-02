/**
 * @file Order Service
 * @description Order creation, multi-seller suborder split, status management, stock handling
 */

const mongoose = require('mongoose');
const { Order, SubOrder, Product, Cart, Seller, SellerSubscription, Coupon, Payment, Address, Wallet, WalletTransaction, PlatformSettings, Counter, IdempotencyKey } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');
const couponService = require('./coupon.service');
const walletService = require('./wallet.service');
const scratchCashbackService = require('./scratchCashback.service');
const bcrypt = require('bcryptjs');
const { encryptDeliveryOtp, decryptDeliveryOtp } = require('../utils/deliveryOtp');
const emailService = require('./email.service');
const logger = require('../utils/logger');

const hasVariantOptions = (product) =>
  Array.isArray(product.variants) && product.variants.some((g) => (g.options || []).length > 0);

/** Resolve a stored order/cart variant { name, option } to the real product option. */
const resolveVariant = (product, variant) => {
  if (!variant) return null;
  const gName = variant.name ? String(variant.name).trim().toLowerCase() : '';
  const oName = variant.option ? String(variant.option).trim().toLowerCase() : '';
  if (!gName && !oName) return null;
  const groups = Array.isArray(product.variants) ? product.variants : [];
  for (const group of groups) {
    if (gName && String(group.name || '').trim().toLowerCase() !== gName) continue;
    const option = (group.options || []).find(
      (o) => !oName || String(o.name || '').trim().toLowerCase() === oName
    );
    if (option) return { variant: { name: group.name, option: option.name }, option };
  }
  return null;
};

/** Adjust stock for a variant option (or base product when no variant).
 *  Uses atomic conditional updates so concurrent orders cannot oversell. */
const adjustStock = async (productId, variant, delta, options = {}) => {
  let resolved = null;
  if (options.prevalidated) {
    if (variant && variant.name && variant.option) resolved = { variant };
  } else {
    const product = await Product.findById(productId).lean();
    if (!product) return;
    resolved = resolveVariant(product, variant);
  }
  const isDecrement = delta < 0;
  const required = Math.abs(delta);

  if (resolved) {
    const groupName = resolved.variant.name;
    const optionName = resolved.variant.option;
    const filter = {
      _id: productId,
      variants: {
        $elemMatch: {
          name: groupName,
          'options.name': optionName,
          ...(isDecrement ? { 'options.stock': { $gte: required } } : {})
        }
      }
    };
    // Use arrayFilters for nested array update.
    const update = {
      $inc: { 'variants.$[g].options.$[o].stock': delta }
    };
    const options = {
      arrayFilters: [
        { 'g.name': groupName },
        { 'o.name': optionName, ...(isDecrement ? { 'o.stock': { $gte: required } } : {}) }
      ]
    };
    const res = await Product.updateOne(filter, update, options);
    if (isDecrement && res.modifiedCount === 0) {
      throw new Error(`Insufficient stock for product ${productId}`);
    }
    return;
  }

  const filter = isDecrement
    ? { _id: productId, stock: { $gte: required } }
    : { _id: productId };
  const res = await Product.updateOne(filter, { $inc: { stock: delta } });
  if (isDecrement && res.modifiedCount === 0) {
    throw new Error(`Insufficient stock for product ${productId}`);
  }
};

const calculateOrderTotals = async (items, couponCode = null, userId = null, paymentMethod = null, reservationId = null) => {
  let subtotal = 0;
  let totalTax = 0;
  let totalDiscount = 0;
  const validatedItems = [];
  const evalItems = [];

  for (const item of items) {
    const product = await Product.findById(item.productId || item.product);
    if (!product) throw ApiError.notFound(`Product not found: ${item.productId || item.product}`);
    if (!product.isPurchasable()) throw ApiError.badRequest(`Product "${product.name}" is not available for purchase`);

    const hasSelection = item.variant && (item.variant.name || item.variant.option);
    let resolved = null;
    if (hasSelection) {
      resolved = resolveVariant(product, item.variant);
      if (!resolved) {
        throw ApiError.badRequest(`Selected variant for "${product.name}" is not available`);
      }
    } else if (hasVariantOptions(product)) {
      throw ApiError.badRequest(`Please select a variant for "${product.name}"`);
    }

    const availableStock = resolved ? resolved.option.stock : product.stock;
    if (availableStock < item.quantity) {
      throw ApiError.badRequest(`Insufficient stock for "${product.name}". Available: ${availableStock}`);
    }

    const unitPrice = resolved ? resolved.option.price : product.calculateEffectivePrice();
    let itemDiscount = 0;
    if (product.discount && product.discount.value > 0) {
      if (product.discount.type === 'percentage') {
        itemDiscount = Math.round((product.price * product.discount.value) / 100);
      } else {
        itemDiscount = product.discount.value;
      }
    }

    let itemTax = 0;
    if (product.tax && product.tax.value > 0) {
      if (product.tax.type === 'percentage') {
        itemTax = Math.round((unitPrice * product.tax.value) / 100);
      } else {
        itemTax = product.tax.value;
      }
    }

    const lineTotal = (unitPrice + itemTax) * item.quantity;

    validatedItems.push({
      product: product._id,
      seller: product.seller,
      name: product.name,
      image: product.images && product.images.length > 0 ? product.images[0].secureUrl : null,
      sku: (resolved && resolved.option.sku) || product.sku || null,
      variant: resolved ? resolved.variant : { name: null, option: null },
      quantity: item.quantity,
      price: unitPrice,
      discount: itemDiscount * item.quantity,
      tax: itemTax * item.quantity,
      total: lineTotal
    });

    evalItems.push({
      product: product._id,
      seller: product.seller,
      category: product.category,
      quantity: item.quantity,
      price: unitPrice,
      lineSubtotal: unitPrice * item.quantity
    });

    subtotal += unitPrice * item.quantity;
    totalTax += itemTax * item.quantity;
    totalDiscount += itemDiscount * item.quantity;
  }

  let couponDiscount = 0;
  let couponId = null;
  let couponSnapshot = null;
  if (couponCode) {
    const coupon = await couponService.validateCoupon(couponCode, userId, subtotal, null, {
      items: evalItems,
      paymentMethod,
      reservationId,
      // The order consumes the reservation; do not count it as an earlier use.
      excludeUserReservations: true
    });
    const ev = coupon._lastEvaluation || {
      discount: coupon.calculateDiscount(subtotal),
      eligibleSubtotal: subtotal
    };
    couponDiscount = ev.discount;
    couponId = coupon._id;
    couponSnapshot = {
      code: coupon.code,
      title: coupon.title || coupon.code,
      type: coupon.type,
      value: coupon.value,
      discountAmount: couponDiscount,
      eligibleSubtotal: ev.eligibleSubtotal
    };
  }

  const shippingCost = subtotal >= 50000 ? 0 : 4900; // Free shipping over ₹500
  const total = subtotal - totalDiscount - couponDiscount + totalTax + shippingCost;

  return {
    items: validatedItems,
    subtotal,
    discount: totalDiscount,
    couponDiscount,
    coupon: couponId,
    couponSnapshot,
    tax: totalTax,
    shippingCost,
    total: Math.max(0, total)
  };
};

const allocateOrderId = async () => {
  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const counterId = `order:${yyyy}${mm}${dd}`;
  const doc = await Counter.findOneAndUpdate(
    { _id: counterId },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );
  return `ORD-${yyyy}${mm}${dd}-${String(doc.seq).padStart(6, '0')}`;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Resolve an existing order for a user + idempotency key (or repair a stale record).
 */
const findOrderByIdempotencyKey = async (userId, key) => {
  const record = await IdempotencyKey.findOne({ user: userId, key }).lean();
  if (record && record.orderId) {
    const order = await Order.findById(record.orderId);
    if (order) return order;
  }
  const order = await Order.findOne({ user: userId, idempotencyKey: key });
  if (order && record && !record.orderId) {
    await IdempotencyKey.updateOne(
      { _id: record._id },
      { $set: { status: 'completed', orderId: order._id } }
    ).catch(() => {});
  }
  return order || null;
};

/**
 * Atomically claim a checkout intent. Only one request can create the order for
 * a given user + key. Concurrent duplicates wait for that winner and then return
 * the same order. Failed or expired claims can be taken over safely.
 */
const claimIdempotencyKey = async (userId, key) => {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const existingOrder = await findOrderByIdempotencyKey(userId, key);
    if (existingOrder) return { order: existingOrder };

    const existing = await IdempotencyKey.findOne({ user: userId, key }).lean();
    if (existing) {
      const expired = !existing.expiresAt || new Date(existing.expiresAt).getTime() <= Date.now();
      if (existing.status === 'processing' && !expired) {
        await sleep(100);
        continue;
      }
      // Failed or expired attempt: release the claim and try again.
      await IdempotencyKey.deleteOne({ _id: existing._id }).catch(() => {});
    }

    try {
      const record = await IdempotencyKey.create({ user: userId, key, status: 'processing' });
      return { record };
    } catch (err) {
      if (err && err.code === 11000) {
        await sleep(100);
        continue;
      }
      throw err;
    }
  }
  const existingOrder = await findOrderByIdempotencyKey(userId, key);
  if (existingOrder) return { order: existingOrder };
  throw ApiError.conflict(
    'A checkout with this key is already in progress. Please retry.',
    'IDEMPOTENCY_IN_PROGRESS'
  );
};

const createOrder = async (userId, orderData, options = {}) => {
  const { items, shippingAddress, billingAddress, paymentMethod, couponCode, reservationId, usePromoWallet = true } = orderData;
  const idempotencyKey = orderData.idempotencyKey || orderData.idempotency_key || null;

  // Idempotency: return the existing order for the same checkout intent.
  let idempotencyRecord = null;
  if (idempotencyKey) {
    const claim = await claimIdempotencyKey(userId, idempotencyKey);
    if (claim.order) return claim.order;
    idempotencyRecord = claim.record;
  }

  let orderItems = items;
  if (!orderItems || orderItems.length === 0) {
    const cart = await Cart.findOne({ user: userId });
    if (cart && cart.items && cart.items.length > 0) {
      orderItems = cart.items.map((i) => ({
        productId: i.product,
        quantity: i.quantity,
        variant: i.variant
      }));
    }
  }

  if (!orderItems || orderItems.length === 0) {
    throw ApiError.badRequest('Order must contain at least one item');
  }

  let finalShippingAddress = (typeof shippingAddress === 'object' && shippingAddress !== null) ? shippingAddress : null;
  const addressId = orderData.addressId || (typeof shippingAddress === 'string' ? shippingAddress : null);
  if (addressId) {
    const addrDoc = await Address.findById(addressId);
    if (addrDoc) {
      finalShippingAddress = {
        name: addrDoc.name,
        phone: addrDoc.phone,
        street: addrDoc.street,
        landmark: addrDoc.landmark || null,
        city: addrDoc.city,
        state: addrDoc.state,
        pincode: addrDoc.pincode,
        country: addrDoc.country || 'India'
      };
    }
  }

  if (!finalShippingAddress || !finalShippingAddress.street) {
    const defaultAddr = await Address.findOne({ user: userId, isDefault: true }) || await Address.findOne({ user: userId });
    if (defaultAddr) {
      finalShippingAddress = {
        name: defaultAddr.name,
        phone: defaultAddr.phone,
        street: defaultAddr.street,
        landmark: defaultAddr.landmark || null,
        city: defaultAddr.city,
        state: defaultAddr.state,
        pincode: defaultAddr.pincode,
        country: defaultAddr.country || 'India'
      };
    } else {
      throw ApiError.badRequest('Valid shipping address is required');
    }
  }

  const method = paymentMethod || 'cod';
  const totals = await calculateOrderTotals(orderItems, couponCode, userId, method, reservationId);
  const preOrderId = new mongoose.Types.ObjectId();
  // Allocate the order number, policy snapshot and settings in parallel.
  const [preOrderNumber, policySnapshot, settings] = await Promise.all([
    allocateOrderId(),
    scratchCashbackService.resolveOrderReturnPolicySnapshot(totals.items),
    PlatformSettings.findOne({ key: 'company' }).lean()
  ]);
  const promoMaxSharePercent = settings?.promotionalWalletMaxSharePercent ?? 20;

  let walletDebit = null;
  if (method === 'wallet' && totals.total > 0) {
    walletDebit = await walletService.debitWalletsForOrder({
      userId,
      amountPaise: totals.total,
      usePromoWallet: Boolean(usePromoWallet),
      promoMaxSharePercent
    });
  }

  // Initialize external payment gateway BEFORE creating order, clearing cart,
  // decrementing stock, consuming coupons, or sending seller notifications.
  if (typeof options.preparePayment === 'function') {
    await options.preparePayment({
      orderId: preOrderId,
      orderNumber: preOrderNumber,
      total: totals.total,
      subtotal: totals.subtotal,
      paymentMethod: method
    });
  }

  const stockAdjusted = [];
  const sellerUsage = [];
  let order = null;
  // Preload seller records while the order document is being written.
  const sellerIds = [...new Set(totals.items.map((item) => item.seller.toString()))];
  const sellerDocsPromise = Seller.find({ _id: { $in: sellerIds } }).populate('currentPlanId');
  try {
  const orderPayload = {
    _id: preOrderId,
    orderId: preOrderNumber,
    user: userId,
    items: totals.items,
    shippingAddress: finalShippingAddress,
    billingAddress: billingAddress || finalShippingAddress,
    subtotal: totals.subtotal,
    discount: totals.discount,
    couponDiscount: totals.couponDiscount,
    coupon: totals.coupon,
    couponSnapshot: totals.couponSnapshot
      ? { ...totals.couponSnapshot, reservationId: reservationId || null }
      : undefined,
    walletUsedPaise: walletDebit ? walletDebit.totalDebited : 0,
    mainWalletUsedPaise: walletDebit ? walletDebit.mainDebited : 0,
    promoWalletUsedPaise: walletDebit ? walletDebit.promoDebited : 0,
    policySnapshot,
    tax: totals.tax,
    shippingCost: totals.shippingCost,
    total: totals.total,
    paymentMethod: method,
    paymentStatus: method === 'wallet' ? 'paid' : 'pending',
    status: method === 'cod' || method === 'wallet' ? 'confirmed' : 'pending',
    statusHistory: method === 'wallet'
      ? [{ status: 'confirmed', timestamp: new Date(), note: 'Paid using wallet' }]
      : undefined
  };
  // Only set the field when present so normal orders do not store null.
  if (idempotencyKey) orderPayload.idempotencyKey = idempotencyKey;

  try {
    order = await Order.create(orderPayload);
  } catch (createErr) {
    // A duplicate key on the idempotency pair means another request already
    // created this checkout's order. Return that order instead of failing.
    if (
      createErr &&
      createErr.code === 11000 &&
      idempotencyKey &&
      (createErr.keyValue?.idempotencyKey !== undefined || createErr.keyPattern?.idempotencyKey)
    ) {
      const existing = await Order.findOne({ user: userId, idempotencyKey });
      if (existing) {
        if (idempotencyRecord) {
          await IdempotencyKey.updateOne(
            { _id: idempotencyRecord._id },
            { $set: { status: 'completed', orderId: existing._id } }
          ).catch(() => {});
        }
        return existing;
      }
    }
    throw createErr;
  }

  // Create sub-orders per seller
  const sellerItemsMap = {};
  for (const item of totals.items) {
    const sid = item.seller.toString();
    if (!sellerItemsMap[sid]) sellerItemsMap[sid] = [];
    sellerItemsMap[sid].push(item);
  }

  const subOrderIds = [];
  const sellerNotifyTargets = [];
  const sellerDocs = await sellerDocsPromise;
  const sellerDocMap = new Map(sellerDocs.map((s) => [String(s._id), s]));
  for (const [sellerId, sellerItems] of Object.entries(sellerItemsMap)) {
    const sellerSubtotal = sellerItems.reduce((sum, i) => sum + i.price * i.quantity, 0);
    const sellerDiscount = sellerItems.reduce((sum, i) => sum + (i.discount || 0), 0);
    const sellerTax = sellerItems.reduce((sum, i) => sum + (i.tax || 0), 0);
    const sellerTotal = sellerItems.reduce((sum, i) => sum + i.total, 0);

    const sellerDoc = sellerDocMap.get(String(sellerId)) || null;
    if (sellerDoc?.userId) sellerNotifyTargets.push({ userId: String(sellerDoc.userId) });
    let commissionRate = 10;
    let commissionType = 'percentage';
    if (sellerDoc && sellerDoc.currentPlanId) {
      commissionRate = sellerDoc.currentPlanId.commissionValue ?? 10;
      commissionType = sellerDoc.currentPlanId.commissionType || 'percentage';
    }
    const commissionAmount = commissionType === 'percentage'
      ? Math.round((sellerTotal * commissionRate) / 100)
      : commissionRate;

    sellerUsage.push({ sellerId, subscriptionId: sellerDoc?.currentSubscriptionId || null });
    const [subOrder] = await Promise.all([
      SubOrder.create({
        parentOrder: order._id,
        seller: sellerId,
        user: userId,
        items: sellerItems,
        subtotal: sellerSubtotal,
        discount: sellerDiscount,
        tax: sellerTax,
        total: sellerTotal,
        commission: {
          type: commissionType,
          rate: commissionRate,
          amount: commissionAmount
        },
        paymentStatus: order.paymentStatus,
        status: order.status,
        statusHistory: [{ status: order.status, timestamp: new Date(), note: 'Sub-order created' }]
      }),
      // Increment seller order count and subscription usage in parallel.
      Seller.findByIdAndUpdate(sellerId, { $inc: { totalOrders: 1 } }),
      sellerDoc?.currentSubscriptionId
        ? SellerSubscription.findByIdAndUpdate(sellerDoc.currentSubscriptionId, { $inc: { usedOrders: 1 } })
        : Promise.resolve()
    ]);
    subOrderIds.push(subOrder._id);
  }

  await Order.updateOne({ _id: order._id }, { $set: { subOrders: subOrderIds } });
  order.subOrders = subOrderIds;

  // Decrement stock (variant option stock when a variant was selected)
  for (const item of totals.items) {
    const hasVariant = item.variant && (item.variant.name || item.variant.option);
    const variantRef = hasVariant ? item.variant : null;
    await adjustStock(item.product, variantRef, -item.quantity, { prevalidated: true });
    stockAdjusted.push({ product: item.product, variant: variantRef, quantity: item.quantity });
    await Product.findByIdAndUpdate(item.product, { $inc: { totalSold: item.quantity } });
  }

  // Push notifications (non-blocking; failures never block order creation).
  try {
    const notificationService = require('./notification.service');
    const customerPaid = method === 'wallet';
    notificationService.sendOrderNotification(String(userId), customerPaid ? 'payment_success' : 'placed', {
      orderId: String(order._id),
      displayOrderId: order.orderId,
      body: customerPaid
        ? `Payment for order ${order.orderId} was successful.`
        : `Your order ${order.orderId} has been placed successfully.`
    }).catch(() => {});
    const amount = (Number(order.total || 0) / 100).toFixed(2);
    for (const target of sellerNotifyTargets) {
      notificationService.sendToUser(target.userId, {
        title: 'New order received',
        body: `New order ${order.orderId} (₹${amount}) received. Please check your orders.`,
        type: 'new_order',
        clickAction: 'seller_orders',
        data: { orderId: String(order._id), event: 'new_order', entity: 'Order', entityId: order._id, action: 'new_order' },
        dedupeKey: `seller_new_order:${order._id}:${target.userId}`
      }).catch(() => {});
    }
    notificationService.sendToRole(['admin', 'super_admin', 'support', 'operations'], {
      title: 'New order alert',
      body: `New order ${order.orderId} of ₹${amount} was placed.`,
      type: 'new_order',
      clickAction: 'order_detail',
      data: { orderId: String(order._id), event: 'new_order', entity: 'Order', entityId: order._id, action: 'new_order' },
      dedupeKey: `admin_new_order:${order._id}`
    }).catch(() => {});

    for (const item of totals.items) {
      const product = await Product.findById(item.product).select('name stock lowStockThreshold seller').lean();
      if (!product) continue;
      const threshold = Number(product.lowStockThreshold ?? 5);
      if (Number(product.stock || 0) <= threshold) {
        const seller = await Seller.findById(product.seller).select('userId').lean();
        if (seller?.userId) {
          notificationService.sendToUser(String(seller.userId), {
            title: 'Low stock alert',
            body: `${product.name} is low on stock (${Number(product.stock || 0)} left).`,
            type: 'low_stock',
            clickAction: 'seller_products',
            data: { productId: String(product._id), event: 'low_stock', entity: 'Product', entityId: product._id, action: 'low_stock' },
            dedupeKey: `low_stock:${product._id}:${product.stock}`
          }).catch(() => {});
        }
      }
    }
  } catch (err) {
    logger.warn(`Order creation notifications failed: ${err.message}`);
  }

  // Atomically consume coupon redemption (prevents concurrent over-redemption)
  if (totals.coupon) {
    await couponService.consumeCouponForOrder({
      couponId: totals.coupon,
      userId,
      orderId: order._id,
      discountAmount: totals.couponDiscount,
      eligibleSubtotal: totals.couponSnapshot?.eligibleSubtotal ?? totals.subtotal,
      reservationId: reservationId || null
    });
  }

  // Clear cart
  await Cart.findOneAndDelete({ user: userId });

  if (method === 'wallet') {
    const payment = await Payment.create({
      orderId: order._id,
      user: userId,
      amount: totals.total,
      currency: 'INR',
      method: 'wallet',
      status: 'success',
      metadata: {
        paidAt: new Date(),
        source: 'wallet',
        mainDebited: walletDebit?.mainDebited || 0,
        promoDebited: walletDebit?.promoDebited || 0
      }
    });
    order.paymentId = payment._id;
    await order.save();

    if (walletDebit && walletDebit.mainDebited > 0) {
      await WalletTransaction.create({
        user: userId,
        walletType: 'main',
        type: 'payment',
        direction: 'debit',
        amountPaise: walletDebit.mainDebited,
        balanceBeforePaise: walletDebit.mainBalanceBefore,
        balanceAfterPaise: walletDebit.mainBalanceAfter,
        referenceType: 'order',
        referenceId: String(order._id),
        orderId: order._id,
        idempotencyKey: `wallet:main:order:${order._id}`,
        description: `Order payment ${order.orderId} (Main Wallet)`,
        status: 'completed'
      });
    }
    if (walletDebit && walletDebit.promoDebited > 0) {
      await WalletTransaction.create({
        user: userId,
        walletType: 'promotional',
        type: 'payment',
        direction: 'debit',
        amountPaise: walletDebit.promoDebited,
        balanceBeforePaise: walletDebit.promoBalanceBefore,
        balanceAfterPaise: walletDebit.promoBalanceAfter,
        referenceType: 'order',
        referenceId: String(order._id),
        orderId: order._id,
        idempotencyKey: `wallet:promo:order:${order._id}`,
        description: `Order payment ${order.orderId} (Promotional Wallet)`,
        status: 'completed'
      });
    }
  }

  // Issue eligible scratch cards asynchronously / safely (non-fatal if no matching campaign)
  await scratchCashbackService.issueScratchCardsForOrder(order).catch(() => {});

  if (idempotencyRecord) {
    await IdempotencyKey.updateOne(
      { _id: idempotencyRecord._id },
      { $set: { status: 'completed', orderId: order._id } }
    ).catch(() => {});
  }

  return order;
  } catch (err) {
    if (idempotencyRecord) {
      await IdempotencyKey.updateOne(
        { _id: idempotencyRecord._id },
        { $set: { status: 'failed' } }
      ).catch(() => {});
      await IdempotencyKey.deleteOne({ _id: idempotencyRecord._id }).catch(() => {});
    }
    if (walletDebit && walletDebit.totalDebited > 0) {
      await Wallet.findOneAndUpdate(
        { user: userId },
        {
          $inc: {
            mainBalancePaise: walletDebit.mainDebited || 0,
            promotionalBalancePaise: walletDebit.promoDebited || 0,
            totalSpentPaise: -(walletDebit.totalDebited || 0)
          }
        }
      ).catch(() => {});
      if (walletDebit.mainDebited > 0) {
        await WalletTransaction.create({
          user: userId,
          walletType: 'main',
          type: 'reversal',
          direction: 'credit',
          amountPaise: walletDebit.mainDebited,
          balanceBeforePaise: walletDebit.mainBalanceAfter,
          balanceAfterPaise: walletDebit.mainBalanceBefore,
          referenceType: 'order',
          referenceId: order ? String(order._id) : 'failed-order',
          orderId: order ? order._id : null,
          idempotencyKey: `wallet:main:order-reversal:${order ? order._id : Date.now()}`,
          description: 'Main wallet reversal for failed order',
          status: 'completed'
        }).catch(() => {});
      }
      if (walletDebit.promoDebited > 0) {
        await WalletTransaction.create({
          user: userId,
          walletType: 'promotional',
          type: 'reversal',
          direction: 'credit',
          amountPaise: walletDebit.promoDebited,
          balanceBeforePaise: walletDebit.promoBalanceAfter,
          balanceAfterPaise: walletDebit.promoBalanceBefore,
          referenceType: 'order',
          referenceId: order ? String(order._id) : 'failed-order',
          orderId: order ? order._id : null,
          idempotencyKey: `wallet:promo:order-reversal:${order ? order._id : Date.now()}`,
          description: 'Promotional wallet reversal for failed order',
          status: 'completed'
        }).catch(() => {});
      }
    }
    // Restore any stock already reserved by this failed order attempt.
    for (const entry of stockAdjusted.reverse()) {
      try {
        await adjustStock(entry.product, entry.variant, entry.quantity);
        await Product.findByIdAndUpdate(entry.product, { $inc: { totalSold: -entry.quantity } });
      } catch (restoreErr) {
        logger.warn(`Stock rollback failed for product ${entry.product}: ${restoreErr.message}`);
      }
    }
    for (const entry of sellerUsage) {
      await Seller.findByIdAndUpdate(entry.sellerId, { $inc: { totalOrders: -1 } }).catch(() => {});
      if (entry.subscriptionId) {
        await SellerSubscription.findByIdAndUpdate(entry.subscriptionId, { $inc: { usedOrders: -1 } }).catch(() => {});
      }
    }
    if (order) {
      await SubOrder.updateMany(
        { parentOrder: order._id },
        { $set: { status: 'cancelled', paymentStatus: 'failed' } }
      ).catch(() => {});
      await Order.updateOne(
        { _id: order._id },
        { $set: { status: 'cancelled', paymentStatus: 'failed', cancelReason: 'Order creation failed' } }
      ).catch(() => {});
    }
    throw err;
  }
};

const sanitizeSubOrderForCustomer = (sub) => {
  const s = sub && typeof sub.toObject === 'function' ? sub.toObject({ virtuals: true }) : { ...sub };
  const cipher = s.deliveryOtpCipher;
  delete s.deliveryOtpHash;
  delete s.deliveryOtpCipher;
  s.deliveryOtp = null;
  if (
    s.deliveryStatus === 'arrived' &&
    s.deliveryOtpExpires &&
    new Date(s.deliveryOtpExpires) > new Date()
  ) {
    const otp = decryptDeliveryOtp(s._id, cipher);
    if (otp) s.deliveryOtp = otp;
  }
  return s;
};

const getOrderById = async (orderId, userId = null) => {
  const filter = { _id: orderId };
  if (userId) filter.user = userId;

  const order = await Order.findOne(filter)
    .populate('user', 'name email phone')
    .populate({
      path: 'subOrders',
      populate: { path: 'deliveryMan', select: 'name phone vehicleType vehicleNumber isAvailable' }
    })
    .populate('coupon', 'code type value')
    .populate('paymentId');

  if (!order) {
    if (userId) {
      const exists = await Order.exists({ _id: orderId });
      if (exists) throw ApiError.forbidden('You do not have permission to access this order');
    }
    throw ApiError.notFound('Order not found');
  }

  // Heal old delivered COD sub-orders that have no active QR, and reconcile
  // pending COD payments directly with Razorpay (webhook fallback).
  if (order.paymentMethod === 'cod') {
    const deliveryService = require('./delivery.service');
    for (const sub of order.subOrders || []) {
      const delivered = sub.deliveryStatus === 'delivered' || sub.status === 'delivered';
      if (sub.codPaymentStatus === 'pending' && sub.codQrId) {
        try {
          const updated = await deliveryService.reconcileCodPayment(sub);
          if (updated && updated.codPaymentStatus === 'paid') {
            const fresh = await SubOrder.findById(sub._id)
              .populate('deliveryMan', 'name phone vehicleType vehicleNumber isAvailable');
            if (fresh) {
              order.subOrders = order.subOrders.map((x) => String(x._id) === String(sub._id) ? fresh : x);
            }
            continue;
          }
        } catch (e) {
          // Keep order detail available even if reconciliation fails.
        }
      }
      if (!delivered || sub.codPaymentStatus !== 'pending') continue;
      const active = sub.codQrId && sub.codQrImageUrl &&
        (!sub.codQrExpiresAt || new Date() < new Date(sub.codQrExpiresAt));
      if (active) continue;
      try {
        await deliveryService.ensureCodQr(sub._id);
        const fresh = await SubOrder.findById(sub._id)
          .populate('deliveryMan', 'name phone vehicleType vehicleNumber isAvailable');
        if (fresh) {
          order.subOrders = order.subOrders.map((x) => String(x._id) === String(sub._id) ? fresh : x);
        }
      } catch (e) {
        // Keep order detail available even if QR generation fails.
      }
    }
  }

  const result = order.toObject({ virtuals: true });
  result.subOrders = (order.subOrders || []).map(sanitizeSubOrderForCustomer);
  return result;
};

const getOrderByOrderId = async (orderId, userId = null) => {
  const filter = { orderId };
  if (userId) filter.user = userId;
  const order = await Order.findOne(filter)
    .populate('user', 'name email phone')
    .populate('subOrders')
    .populate('paymentId');
  if (!order) {
    if (userId) {
      const exists = await Order.exists({ orderId });
      if (exists) throw ApiError.forbidden('You do not have permission to access this order');
    }
    throw ApiError.notFound('Order not found');
  }
  const result = order.toObject({ virtuals: true });
  result.subOrders = (order.subOrders || []).map(sanitizeSubOrderForCustomer);
  return result;
};

const getUserOrders = async (userId, filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = { user: userId };

  if (filters.status) filter.status = filters.status;
  if (filters.startDate && filters.endDate) {
    filter.createdAt = { $gte: new Date(filters.startDate), $lte: new Date(filters.endDate) };
  }

  const [orders, total] = await Promise.all([
    Order.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Order.countDocuments(filter)
  ]);

  return { orders, pagination: calculatePagination(page, limit, total) };
};

const getSellerOrders = async (sellerId, filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = { seller: sellerId };

  if (filters.status) filter.status = filters.status;
  if (filters.startDate && filters.endDate) {
    filter.createdAt = { $gte: new Date(filters.startDate), $lte: new Date(filters.endDate) };
  }

  const [subOrders, total] = await Promise.all([
    SubOrder.find(filter)
      .select('-deliveryOtpHash -deliveryOtpCipher')
      .populate('user', 'name email phone')
      .populate('parentOrder', 'orderId shippingAddress paymentMethod paymentStatus')
      .populate('deliveryMan', 'name phone vehicleType vehicleNumber isAvailable')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    SubOrder.countDocuments(filter)
  ]);

  // Seller sees the latest location only for their own shipments.
  try {
    const tracking = require('./deliveryTracking.service');
    const locationMap = await tracking.getLatestLocationsForSubOrders(subOrders.map((s) => s._id));
    for (const s of subOrders) {
      s.latestLocation = locationMap.get(String(s._id)) || null;
    }
  } catch (err) {
    logger.warn(`Attach seller latest locations failed: ${err.message}`);
  }

  return { orders: subOrders, pagination: calculatePagination(page, limit, total) };
};

/**
 * Roll a sub-order status change up to its parent order.
 * The parent only follows once every sub-order shares the same status.
 */
const syncParentOrderStatus = async (parentOrderId, status, note, updatedBy) => {
  if (!parentOrderId) return null;

  const parentOrder = await Order.findById(parentOrderId);
  if (!parentOrder) return null;

  const siblingStatuses = await SubOrder.find({ parentOrder: parentOrder._id }).select('status').lean();
  const allAtStatus = siblingStatuses.length > 0 && siblingStatuses.every((s) => s.status === status);

  if (!allAtStatus || parentOrder.status === status) return parentOrder;

  await parentOrder.updateStatus(status, note, updatedBy);
  if (status === 'delivered') {
    await scratchCashbackService.onOrderDelivered(parentOrder).catch(() => {});
  } else if (['cancelled', 'returned', 'refunded'].includes(status)) {
    await scratchCashbackService.onOrderCancelledOrReturned(parentOrder, note || `Order ${status}`).catch(() => {});
    if (status === 'cancelled') {
      await couponService.rollbackCouponForCancelledOrder(parentOrder, note || 'Order cancelled').catch(() => {});
    }
  }
  return parentOrder;
};

/**
 * Generate the delivery OTP (or reuse the active one) and email it to the customer
 * when a seller marks a sub-order as shipped.
 */
const prepareDeliveryOtpForShipped = async (sub, orderLabel) => {
  const hasUsableOtp = sub.deliveryOtpHash && sub.deliveryOtpCipher &&
    sub.deliveryOtpExpires && new Date(sub.deliveryOtpExpires) > new Date();
  let otp = null;
  if (!hasUsableOtp) {
    otp = String(Math.floor(100000 + Math.random() * 900000));
    sub.deliveryOtpHash = await bcrypt.hash(otp, 10);
    sub.deliveryOtpCipher = encryptDeliveryOtp(sub._id, otp);
    sub.deliveryOtpExpires = new Date(Date.now() + 10 * 60 * 1000);
    sub.deliveryOtpAttempts = 0;
  } else {
    otp = decryptDeliveryOtp(sub._id, sub.deliveryOtpCipher);
  }
  if (!otp) return;
  if (!sub.user || !sub.user.email) {
    await sub.populate('user', 'name email');
  }
  if (sub.user && sub.user.email) {
    const label = orderLabel || sub.subOrderId;
    try {
      const emailResult = await emailService.sendDeliveryOtpEmail(sub.user, otp, label);
      if (!emailResult || emailResult.success !== true) {
        logger.warn(`Failed to send delivery OTP email for ${label}: ${emailResult?.error || 'Unknown email error'}`);
      }
    } catch (err) {
      logger.warn(`Failed to send delivery OTP email for ${label}: ${err.message}`);
    }
  }
};

const ORDER_STATUS_NOTIFY = {
  confirmed: 'confirmed',
  packed: 'packed',
  shipped: 'shipped',
  out_for_delivery: 'out_for_delivery',
  delivered: 'delivered',
  cancelled: 'cancelled'
};

const sendOrderStatusPush = (customerId, parentOrderId, displayOrderId, status) => {
  const event = ORDER_STATUS_NOTIFY[status];
  if (!customerId || !event) return;
  try {
    const notificationService = require('./notification.service');
    notificationService.sendOrderNotification(String(customerId), event, {
      orderId: String(parentOrderId || ''),
      displayOrderId: String(displayOrderId || ''),
      dedupeKey: `order_status:${parentOrderId}:${event}`
    }).catch(() => {});
  } catch (err) {
    logger.warn(`Order status push failed: ${err.message}`);
  }
};

const notifyDeliveryPartnersOnCancel = async (parentOrderId, displayOrderId) => {
  if (!parentOrderId) return;
  try {
    const notificationService = require('./notification.service');
    const { DeliveryMan } = require('../models');
    const subs = await SubOrder.find({ parentOrder: parentOrderId, deliveryMan: { $ne: null } })
      .select('_id deliveryMan')
      .lean();
    for (const s of subs) {
      const dm = await DeliveryMan.findById(s.deliveryMan).select('user').lean();
      if (!dm?.user) continue;
      notificationService.sendDeliveryNotification(String(dm.user), 'delivery_cancelled', {
        orderId: String(parentOrderId),
        subOrderId: String(s._id),
        displayOrderId: String(displayOrderId || ''),
        body: `Assignment for order ${displayOrderId || s._id} was cancelled.`,
        dedupeKey: `delivery_cancelled:${s._id}`
      }).catch(() => {});
    }
  } catch (err) {
    logger.warn(`Cancel partner notification failed: ${err.message}`);
  }
};

const updateOrderStatus = async (orderId, status, note = null, updatedBy = null) => {
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw ApiError.notFound('Order not found');
  }

  const order = await Order.findById(orderId);

  // Seller order listings return sub-order ids, so accept those here too:
  // update the sub-order and roll its status up to the parent order.
  if (!order) {
    const subOrder = await SubOrder.findById(orderId);
    if (!subOrder) throw ApiError.notFound('Order not found');

    // When seller marks shipped, generate (or reuse active) delivery OTP and email it to customer.
    if (status === 'shipped') {
      const orderLabel = (subOrder.parentOrder && subOrder.parentOrder.orderId) || subOrder.subOrderId;
      await prepareDeliveryOtpForShipped(subOrder, orderLabel);
    }
    await subOrder.updateStatus(status, note, updatedBy);
    await syncParentOrderStatus(subOrder.parentOrder, status, note, updatedBy);
    if (['cancelled', 'returned', 'refunded'].includes(status)) {
      try {
        const tracking = require('./deliveryTracking.service');
        await tracking.stopTrackingForSubOrder(subOrder._id, status, { deliveryStatus: status });
      } catch (err) {
        logger.warn(`Stop tracking failed for sub-order ${subOrder._id}: ${err.message}`);
      }
    }

    // Return the same populated shape as the seller order list so the panel
    // keeps showing customer name, email and delivery details after a status change.
    await subOrder.populate([
      { path: 'user', select: 'name email phone' },
      { path: 'parentOrder', select: 'orderId shippingAddress paymentMethod paymentStatus' },
      { path: 'deliveryMan', select: 'name phone vehicleType vehicleNumber isAvailable' }
    ]);

    try {
      const parentRef = (subOrder.parentOrder && subOrder.parentOrder._id) || subOrder.parentOrder;
      const displayOrderId = (subOrder.parentOrder && subOrder.parentOrder.orderId) || subOrder.subOrderId || '';
      const customerId = subOrder.user && (subOrder.user._id || subOrder.user);
      sendOrderStatusPush(customerId, parentRef, displayOrderId, status);
      if (status === 'shipped' && subOrder.deliveryMan) {
        const notificationService = require('./notification.service');
        const dmId = subOrder.deliveryMan._id || subOrder.deliveryMan;
        const dm = await require('../models').DeliveryMan.findById(dmId).select('user').lean();
        if (dm?.user) {
          notificationService.sendDeliveryNotification(String(dm.user), 'pickup_reminder', {
            orderId: String(parentRef || subOrder._id),
            subOrderId: String(subOrder._id),
            displayOrderId,
            body: `Order ${displayOrderId} is ready for pickup.`
          }).catch(() => {});
        }
      }
      if (['cancelled', 'returned', 'refunded'].includes(status)) {
        await notifyDeliveryPartnersOnCancel(parentRef, displayOrderId);
      }
    } catch (err) {
      logger.warn(`Order status notification failed: ${err.message}`);
    }
    return subOrder;
  }

  await order.updateStatus(status, note, updatedBy);

  // Update all sub-orders; generate OTP + email when shipped
  const subOrders = await SubOrder.find({ parentOrder: order._id });
  for (const so of subOrders) {
    so.status = status;
    so.statusHistory.push({ status, timestamp: new Date(), note: note || `Status updated to ${status}`, updatedBy });
    if (status === 'shipped') {
      await prepareDeliveryOtpForShipped(so, order.orderId || so.subOrderId);
    }
    await so.save();
  }

  if (status === 'delivered') {
    await scratchCashbackService.onOrderDelivered(order).catch(() => {});
  } else if (['cancelled', 'returned', 'refunded'].includes(status)) {
    await scratchCashbackService.onOrderCancelledOrReturned(order, note || `Order ${status}`).catch(() => {});
    if (status === 'cancelled') {
      await couponService.rollbackCouponForCancelledOrder(order, note || 'Order cancelled').catch(() => {});
    }
    try {
      const tracking = require('./deliveryTracking.service');
      await tracking.stopTrackingForOrder(order._id, status);
    } catch (err) {
      logger.warn(`Stop tracking failed for order ${order._id}: ${err.message}`);
    }
  }

  try {
    sendOrderStatusPush(order.user && (order.user._id || order.user), order._id, order.orderId, status);
    if (['cancelled', 'returned', 'refunded'].includes(status)) {
      await notifyDeliveryPartnersOnCancel(order._id, order.orderId);
    }
  } catch (err) {
    logger.warn(`Order status notification failed: ${err.message}`);
  }

  await order.populate('user', 'name email phone');
  return order;
};

const updatePaymentStatus = async (orderId, paymentStatus, updatedBy = null) => {
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw ApiError.notFound('Order not found');
  }

  const order = await Order.findById(orderId);
  if (!order) {
    const subOrder = await SubOrder.findById(orderId);
    if (!subOrder) throw ApiError.notFound('Order not found');
    subOrder.paymentStatus = paymentStatus;
    await subOrder.save();
    return subOrder;
  }

  order.paymentStatus = paymentStatus;
  await order.save();
  await SubOrder.updateMany({ parentOrder: order._id }, { paymentStatus });
  return order;
};

const cancelOrder = async (orderId, userId, reason) => {
  const order = await Order.findOne({ _id: orderId, user: userId });
  if (!order) throw ApiError.notFound('Order not found');

  if (!['pending', 'confirmed'].includes(order.status)) {
    throw ApiError.badRequest('Only pending or confirmed orders can be cancelled');
  }

  // Restore stock (variant option stock when a variant was selected)
  for (const item of order.items) {
    const hasVariant = item.variant && (item.variant.name || item.variant.option);
    await adjustStock(item.product, hasVariant ? item.variant : null, item.quantity);
    await Product.findByIdAndUpdate(item.product, { $inc: { totalSold: -item.quantity } });
  }

  await order.updateStatus('cancelled', reason, userId);

  // Cancel sub-orders
  await SubOrder.updateMany({ parentOrder: order._id }, {
    status: 'cancelled',
    $push: { statusHistory: { status: 'cancelled', timestamp: new Date(), note: reason || 'Order cancelled by customer' } }
  });

  await couponService.rollbackCouponForCancelledOrder(order, reason || 'Order cancelled by customer').catch(() => {});
  await scratchCashbackService.onOrderCancelledOrReturned(order, reason || 'Order cancelled by customer').catch(() => {});

  // Close live tracking for every shipment of the cancelled order.
  try {
    const tracking = require('./deliveryTracking.service');
    await tracking.stopTrackingForOrder(order._id, 'order_cancelled');
  } catch (err) {
    logger.warn(`Stop tracking on cancel failed for ${order._id}: ${err.message}`);
  }

  try {
    sendOrderStatusPush(String(userId), order._id, order.orderId, 'cancelled');
    await notifyDeliveryPartnersOnCancel(order._id, order.orderId);
    require('./notification.service').sendToRole(['admin', 'super_admin', 'support', 'operations'], {
      title: 'Order cancelled',
      body: `Order ${order.orderId} was cancelled by the customer.`,
      type: 'order_update',
      clickAction: 'order_detail',
      data: { orderId: String(order._id), event: 'cancelled', entity: 'Order', entityId: order._id, action: 'cancelled' },
      dedupeKey: `admin_order_cancelled:${order._id}`
    }).catch(() => {});
  } catch (err) {
    logger.warn(`Cancel notifications failed: ${err.message}`);
  }

  return order;
};

const getAllOrders = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};

  if (filters.status) filter.status = filters.status;
  if (filters.paymentStatus) filter.paymentStatus = filters.paymentStatus;
  if (filters.paymentMethod) filter.paymentMethod = filters.paymentMethod;
  if (filters.userId) filter.user = filters.userId;
  if (filters.startDate && filters.endDate) {
    filter.createdAt = { $gte: new Date(filters.startDate), $lte: new Date(filters.endDate) };
  }

  const [orders, total] = await Promise.all([
    Order.find(filter)
      .populate('user', 'name email phone')
      .populate('paymentId', 'method status razorpayPaymentId metadata.gatewayResponse.method metadata.gatewayResponse.wallet metadata.gatewayResponse.vpa metadata.gatewayResponse.bank metadata.gatewayResponse.card.network metadata.gatewayResponse.card.type')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Order.countDocuments(filter)
  ]);

  return { orders, pagination: calculatePagination(page, limit, total) };
};

module.exports = {
  createOrder,
  getOrderById,
  getOrderByOrderId,
  getUserOrders,
  getSellerOrders,
  updateOrderStatus,
  cancelOrder,
  updatePaymentStatus,
  calculateOrderTotals,
  getAllOrders
};
