/**
 * @file Invoice Service
 */
const mongoose = require('mongoose');
const http = require('http');
const https = require('https');
const PDFDocument = require('pdfkit');
const {
  Invoice,
  Seller,
  Order,
  SubOrder,
  Product,
  User,
  Counter,
  PlatformSettings,
  Notification,
  SellerSubscription,
  SubscriptionPlan,
  SubscriptionPayment
} = require('../models');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const { getPagination } = require('../utils/pagination');
const { calculatePagination, formatCurrency } = require('../utils/helpers');
const uploadService = require('./upload.service');
const {
  generateOrderInvoicePdfBuffer,
  generateSubscriptionInvoicePdfBuffer,
  paiseToWords
} = require('./orderInvoicePdf.service');
const { emitToUser, emitToAdmins } = require('../sockets');

const BRAND = '#4F46E5';
const INK = '#0F172A';
const MUTED = '#64748B';
const LINE = '#E2E8F0';
const SOFT = '#F8FAFC';
const TINT = '#EEF2FF';

const PAGE = { width: 595.28, margin: 48 };

const getSellerInvoices = async (sellerId, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = { seller: sellerId };
  if (query.type) filter.type = query.type;
  if (query.status) filter.status = query.status;
  if (query.invoiceStatus) filter.invoiceStatus = query.invoiceStatus;
  if (query.emailStatus) filter.emailStatus = query.emailStatus;
  if (query.search && String(query.search).trim()) {
    const escaped = String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(escaped, 'i');
    filter.$or = [
      { invoiceNumber: rx },
      { orderNumber: rx },
      { 'customerDetailsSnapshot.name': rx }
    ];
  }

  const [invoices, total] = await Promise.all([
    Invoice.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Invoice.countDocuments(filter)
  ]);
  return { invoices, pagination: calculatePagination(page, limit, total) };
};

const getInvoiceById = async (invoiceId, sellerId = null) => {
  if (!invoiceId || !mongoose.isValidObjectId(invoiceId)) {
    throw ApiError.notFound('Invoice not found');
  }
  const filter = { _id: invoiceId };
  if (sellerId) {
    if (!mongoose.isValidObjectId(sellerId)) throw ApiError.notFound('Invoice not found');
    filter.seller = sellerId;
  }
  const invoice = await Invoice.findOne(filter).populate('seller', 'businessName businessEmail gstNumber address');
  if (!invoice) throw ApiError.notFound('Invoice not found');
  return invoice;
};

const formatDate = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

const billingCycleLabel = (cycle) => {
  switch (cycle) {
    case 'monthly':
      return 'Monthly';
    case 'yearly':
      return 'Yearly';
    case 'lifetime':
      return 'Lifetime';
    case 'custom':
      return 'Custom';
    default:
      return cycle || '—';
  }
};

const invoicePeriod = (invoice) => {
  if (!invoice.periodStart && !invoice.periodEnd) return '—';
  if (!invoice.periodEnd) return `${formatDate(invoice.periodStart)} – Lifetime`;
  return `${formatDate(invoice.periodStart)} – ${formatDate(invoice.periodEnd)}`;
};

/**
 * Generate the subscription invoice as a PDF buffer.
 * Accepts an Invoice document (preferred) or an invoice id.
 */
const generateInvoicePDF = async (invoiceInput) => {
  const invoice =
    typeof invoiceInput === 'string' || invoiceInput instanceof mongoose.Types.ObjectId
      ? await getInvoiceById(invoiceInput.toString())
      : invoiceInput;

  const [sellerDoc, company, subscription, payment] = await Promise.all([
    Seller.findById(invoice.seller?._id || invoice.seller)
      .populate('userId', 'name email phone')
      .lean(),
    getCompanySettings(),
    invoice.subscription ? SellerSubscription.findById(invoice.subscription).lean() : null,
    invoice.payment ? SubscriptionPayment.findById(invoice.payment).lean() : null
  ]);

  const plan = subscription?.planId
    ? await SubscriptionPlan.findById(subscription.planId).lean()
    : null;

  return generateSubscriptionInvoicePdfBuffer({
    invoice: typeof invoice.toObject === 'function' ? invoice.toObject() : invoice,
    company,
    seller: sellerDoc || invoice.seller || {},
    subscription,
    plan,
    payment
  });
};

/**
 * Emails the invoice PDF to the seller's billing address.
 */
const emailInvoice = async (invoiceId, sellerId) => {
  const invoice = await getInvoiceById(invoiceId, sellerId);
  const seller = await Seller.findById(invoice.seller)
    .populate('userId', 'name email')
    .lean();

  const to = seller?.businessEmail || seller?.userId?.email;
  if (!to) {
    throw ApiError.badRequest('No email address is on file for this seller', [], 'SELLER_EMAIL_MISSING');
  }

  const pdfBuffer = await generateInvoicePDF(invoice);
  const emailService = require('./email.service');
  const result = await emailService.sendInvoiceEmail(
    { name: seller?.userId?.name || seller?.businessName, email: to },
    invoice,
    pdfBuffer
  );

  if (!result || result.success === false) {
    throw new ApiError(
      502,
      result?.error || 'Invoice email could not be delivered. Please try again.',
      [],
      'INVOICE_EMAIL_FAILED'
    );
  }

  return { invoiceNumber: invoice.invoiceNumber, sentTo: to };
};

// ─────────────────────────────────────────────────────────────────────────────
// Order Invoice Pipeline (Module 1 - Module 11)
// ─────────────────────────────────────────────────────────────────────────────

const ADMIN_ROLES = ['admin', 'super_admin', 'support', 'finance', 'operations'];

const normalizeState = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, '');

const getCompanySettings = async () => {
  let settings = await PlatformSettings.findOne({ key: 'company' }).lean();
  if (!settings) {
    const created = await PlatformSettings.create({ key: 'company' });
    settings = created.toObject();
  }
  return settings;
};

const updateCompanySettings = async (payload = {}, adminId = null) => {
  const allowed = {};
  const fields = [
    'companyName', 'legalName', 'logoUrl', 'logoPublicId',
    'gstin', 'pan', 'email', 'phone', 'website',
    'termsAndConditions', 'returnPolicy', 'authorizedSignatory'
  ];
  for (const key of fields) {
    if (payload[key] !== undefined) {
      allowed[key] = payload[key] === '' ? null : payload[key];
    }
  }
  if (payload.address && typeof payload.address === 'object') {
    allowed.address = {
      street: payload.address.street || '',
      city: payload.address.city || '',
      state: payload.address.state || '',
      stateCode: payload.address.stateCode || '',
      pincode: payload.address.pincode || '',
      country: payload.address.country || 'India'
    };
  }
  if (adminId) allowed.updatedBy = adminId;

  return PlatformSettings.findOneAndUpdate(
    { key: 'company' },
    { $set: allowed },
    { new: true, upsert: true, runValidators: true }
  ).lean();
};

const generateNextOrderInvoiceNumber = async () => {
  const year = new Date().getUTCFullYear();
  const counter = await Counter.findOneAndUpdate(
    { _id: `order_invoice_${year}` },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );
  return `INV-${year}-${String(counter.seq).padStart(6, '0')}`;
};

const buildOrderInvoiceData = async ({ order, subOrder, sellerDoc, customerDoc, company }) => {
  const rawItems = (subOrder?.items && subOrder.items.length ? subOrder.items : order.items.filter(
    (it) => String(it.seller) === String(sellerDoc._id)
  ));

  const productIds = rawItems.map((it) => it.product).filter(Boolean);
  const products = await Product.find({ _id: { $in: productIds } })
    .select('_id sku tax discount')
    .lean();
  const productMap = new Map(products.map((p) => [String(p._id), p]));

  const sellerState = normalizeState(sellerDoc?.address?.state || company?.address?.state);
  const destState = normalizeState(order?.shippingAddress?.state || order?.billingAddress?.state);
  const isIntraState = Boolean(sellerState && destState && sellerState === destState);

  const hasValidGstin = Boolean(
    (sellerDoc?.gstNumber && String(sellerDoc.gstNumber).trim().length >= 10) ||
    (company?.gstin && String(company.gstin).trim().length >= 10)
  );

  let subtotal = 0;
  let productDiscount = 0;
  let cgstTotal = 0;
  let sgstTotal = 0;
  let igstTotal = 0;
  let gstAmount = 0;
  let taxableAmount = 0;

  const itemsSnapshot = rawItems.map((item, idx) => {
    const qty = Math.max(1, Number(item.quantity) || 1);
    const unitPrice = Math.max(0, Number(item.price) || 0);
    const lineGross = unitPrice * qty;
    const itemDiscount = Math.min(lineGross, Math.max(0, Number(item.discount) || 0));
    const itemTaxable = Math.max(0, lineGross - itemDiscount);

    const prodMeta = productMap.get(String(item.product));
    let rawTaxRate = 0;
    if (prodMeta?.tax && prodMeta.tax.type === 'percentage') {
      const parsed = Number(prodMeta.tax.value);
      rawTaxRate = Number.isFinite(parsed) && parsed >= 0 && parsed <= 100 ? parsed : 0;
    } else if (itemTaxable > 0 && Number(item.tax) > 0) {
      rawTaxRate = Math.round((Number(item.tax) / itemTaxable) * 100);
    }

    const lineGst = Math.max(0, Number(item.tax) || 0);
    let cgst = 0;
    let sgst = 0;
    let igst = 0;
    if (lineGst > 0) {
      if (isIntraState) {
        cgst = Math.floor(lineGst / 2);
        sgst = lineGst - cgst;
      } else {
        igst = lineGst;
      }
    }
    const lineTotal = Math.max(0, Number(item.total) || (itemTaxable + lineGst));

    subtotal += lineGross;
    productDiscount += itemDiscount;
    taxableAmount += itemTaxable;
    cgstTotal += cgst;
    sgstTotal += sgst;
    igstTotal += igst;
    gstAmount += lineGst;

    return {
      serialNumber: idx + 1,
      productId: item.product || null,
      name: item.name || 'Product',
      sku: item.sku || prodMeta?.sku || '',
      hsnCode: prodMeta?.tax?.hsnCode || '',
      quantity: qty,
      unitPrice,
      discount: itemDiscount,
      taxableAmount: itemTaxable,
      gstPercentage: rawTaxRate,
      cgst,
      sgst,
      igst,
      lineTotal
    };
  });

  // Prorate coupon discount & shipping for multi-vendor suborders proportionally
  const orderSubtotal = Math.max(1, Number(order.subtotal) || subtotal);
  const ratio = subOrder ? Math.min(1, subtotal / orderSubtotal) : 1;
  const couponDiscount = subOrder
    ? Math.round(Number(order.couponDiscount || 0) * ratio)
    : Number(order.couponDiscount || 0);
  const shippingCharges = subOrder
    ? (Number(subOrder.shippingCost || 0) || Math.round(Number(order.shippingCost || 0) * ratio))
    : Number(order.shippingCost || 0);

  const discount = productDiscount + couponDiscount;
  const grandTotal = Math.max(0, taxableAmount - couponDiscount + gstAmount + shippingCharges);
  const isPaid = order.paymentStatus === 'paid';
  const paidAmount = isPaid ? grandTotal : 0;
  const remainingAmount = isPaid ? 0 : grandTotal;
  const taxMode = gstAmount > 0 ? (isIntraState ? 'intra_state' : 'inter_state') : 'none';
  const invoiceType = hasValidGstin ? 'tax_invoice' : 'commercial_invoice';

  return {
    type: 'order',
    invoiceType,
    seller: sellerDoc._id,
    sellerId: sellerDoc._id,
    orderId: order._id,
    subOrderId: subOrder?._id || null,
    orderNumber: order.orderId,
    orderDate: order.createdAt || new Date(),
    orderStatusAtGeneration: subOrder?.status || order.status || 'packed',
    customerId: customerDoc?._id || order.user?._id || order.user,
    businessName: sellerDoc.businessName || '',
    gstNumber: sellerDoc.gstNumber || company.gstin || null,
    address: sellerDoc.address || {},
    companyDetailsSnapshot: {
      companyName: company.companyName || '',
      legalName: company.legalName || company.companyName || '',
      logoUrl: company.logoUrl || null,
      address: company.address || {},
      gstin: company.gstin || null,
      pan: company.pan || null,
      email: company.email || '',
      phone: company.phone || '',
      website: company.website || '',
      termsAndConditions: company.termsAndConditions || '',
      returnPolicy: company.returnPolicy || '',
      authorizedSignatory: company.authorizedSignatory || 'Authorized Signatory'
    },
    sellerDetailsSnapshot: {
      businessName: sellerDoc.businessName || '',
      email: sellerDoc.businessEmail || '',
      phone: sellerDoc.businessPhone || '',
      gstin: sellerDoc.gstNumber || null,
      pan: sellerDoc.panNumber || null,
      address: sellerDoc.address || {}
    },
    customerDetailsSnapshot: {
      name: customerDoc?.name || order.shippingAddress?.name || 'Customer',
      email: customerDoc?.email || '',
      phone: customerDoc?.phone || order.shippingAddress?.phone || '',
      gstin: null,
      billingAddress: order.billingAddress || order.shippingAddress || {},
      shippingAddress: order.shippingAddress || {}
    },
    itemsSnapshot,
    amount: taxableAmount,
    taxRate: taxableAmount > 0 ? Math.round((gstAmount / taxableAmount) * 100) : 0,
    tax: gstAmount,
    total: grandTotal,
    subtotal,
    productDiscount,
    couponDiscount,
    discount,
    shippingCharges,
    taxableAmount,
    cgstTotal,
    sgstTotal,
    igstTotal,
    gstAmount,
    grandTotal,
    paidAmount,
    remainingAmount,
    amountInWords: paiseToWords(grandTotal),
    taxMode,
    currency: 'INR',
    paymentMethod: order.paymentMethod || 'cod',
    paymentStatus: order.paymentStatus || 'pending',
    paidAt: isPaid ? (order.updatedAt || order.createdAt || new Date()) : null,
    razorpayPaymentId: order.paymentId?.razorpayPaymentId || null,
    razorpayOrderId: order.paymentId?.razorpayOrderId || null
  };
};

const inflightInvoiceLocks = new Map();

const ensureOrderInvoiceRecord = async ({ order, subOrder, sellerId }) => {
  const lockKey = `${order._id}:${sellerId}`;
  if (inflightInvoiceLocks.has(lockKey)) {
    return inflightInvoiceLocks.get(lockKey);
  }

  const task = (async () => {
    const existing = await Invoice.findOne({
      type: 'order',
      orderId: order._id,
      seller: sellerId,
      invoiceStatus: { $ne: 'cancelled' }
    });
    if (existing) {
      return { invoice: existing, created: false };
    }

    const [sellerDoc, customerDoc, company] = await Promise.all([
      Seller.findById(sellerId).lean(),
      User.findById(order.user?._id || order.user).select('name email phone').lean(),
      getCompanySettings()
    ]);

    if (!sellerDoc) {
      throw ApiError.notFound('Seller record not found for invoice generation');
    }

    const snapshotData = await buildOrderInvoiceData({
      order,
      subOrder,
      sellerDoc,
      customerDoc,
      company
    });

    const invoiceNumber = await generateNextOrderInvoiceNumber();
    try {
      const created = await Invoice.create({
        ...snapshotData,
        invoiceNumber,
        invoiceStatus: 'generating',
        emailStatus: 'pending',
        isImmutable: false
      });
      return { invoice: created, created: true };
    } catch (err) {
      if (err && err.code === 11000) {
        const concurrent = await Invoice.findOne({
          type: 'order',
          orderId: order._id,
          seller: sellerId,
          invoiceStatus: { $ne: 'cancelled' }
        });
        if (concurrent) return { invoice: concurrent, created: false };
      }
      throw err;
    }
  })();

  inflightInvoiceLocks.set(lockKey, task);
  try {
    return await task;
  } finally {
    inflightInvoiceLocks.delete(lockKey);
  }
};

const sendOrderInvoiceEmailSafely = async (invoiceDoc, pdfBuffer) => {
  const to = invoiceDoc.customerDetailsSnapshot?.email;
  if (!to) {
    await Invoice.findByIdAndUpdate(invoiceDoc._id, {
      $set: { emailStatus: 'failed', emailError: 'Customer email is not available' },
      $inc: { emailAttempts: 1 }
    });
    return { success: false, error: 'Customer email is not available' };
  }

  const locked = await Invoice.findOneAndUpdate(
    {
      _id: invoiceDoc._id,
      invoiceStatus: 'generated',
      emailStatus: { $in: ['pending', 'failed'] }
    },
    { $set: { emailStatus: 'sending', emailError: null } },
    { new: true }
  );

  if (!locked) {
    return { success: true, skippedDuplicate: true };
  }

  const emailService = require('./email.service');
  const sendRes = await emailService.sendOrderInvoiceEmail({
    to,
    customerName: invoiceDoc.customerDetailsSnapshot?.name,
    orderNumber: invoiceDoc.orderNumber || String(invoiceDoc.orderId),
    invoiceNumber: invoiceDoc.invoiceNumber,
    grandTotalPaise: invoiceDoc.grandTotal,
    currency: invoiceDoc.currency || 'INR',
    pdfBuffer
  });

  if (sendRes && sendRes.success) {
    await Invoice.findByIdAndUpdate(invoiceDoc._id, {
      $set: {
        emailStatus: 'sent',
        emailSentAt: new Date(),
        emailMessageId: sendRes.messageId || null,
        emailError: null,
        status: invoiceDoc.paymentStatus === 'paid' ? 'paid' : 'sent'
      },
      $inc: { emailAttempts: 1 },
      $addToSet: { emailRecipients: to }
    });
    return { success: true, messageId: sendRes.messageId, sentTo: to };
  }

  await Invoice.findByIdAndUpdate(invoiceDoc._id, {
    $set: {
      emailStatus: 'failed',
      emailError: sendRes?.error || 'Email delivery failed'
    },
    $inc: { emailAttempts: 1 }
  });
  return { success: false, error: sendRes?.error || 'Email delivery failed' };
};

const processOrderInvoice = async (invoiceId) => {
  let invoice = await Invoice.findById(invoiceId);
  if (!invoice || invoice.type !== 'order' || invoice.invoiceStatus === 'cancelled') {
    return null;
  }

  if (invoice.invoiceStatus === 'generated' && invoice.pdfUrl && invoice.pdfPublicId) {
    if (invoice.emailStatus === 'pending' || invoice.emailStatus === 'failed') {
      const pdfBuffer = await generateOrderInvoicePdfBuffer(invoice.toObject());
      await sendOrderInvoiceEmailSafely(invoice, pdfBuffer);
      invoice = await Invoice.findById(invoiceId);
    }
    return invoice;
  }

  try {
    const pdfBuffer = await generateOrderInvoicePdfBuffer(invoice.toObject());
    if (!uploadService.validatePdfBuffer(pdfBuffer)) {
      throw new Error('Generated PDF buffer failed %PDF- validation');
    }

    const uploaded = await uploadService.uploadRawPdfBuffer(
      pdfBuffer,
      'invoices/orders',
      invoice.invoiceNumber
    );

    if (!uploaded?.secureUrl || !uploaded?.publicId) {
      throw new Error('Cloudinary upload did not return secureUrl and publicId');
    }

    invoice = await Invoice.findByIdAndUpdate(
      invoice._id,
      {
        $set: {
          pdfUrl: uploaded.secureUrl,
          pdfPublicId: uploaded.publicId,
          invoiceStatus: 'generated',
          status: 'generated',
          generatedAt: new Date(),
          lastError: null,
          isImmutable: true
        },
        $inc: { uploadAttempts: 1 }
      },
      { new: true }
    );

    try {
      await Notification.create({
        user: invoice.customerId,
        title: 'Invoice Available',
        body: `Your invoice ${invoice.invoiceNumber} for Order ${invoice.orderNumber} has been generated and is ready to download.`,
        type: 'order',
        data: {
          entity: 'Order',
          entityId: invoice.orderId,
          action: 'invoice_generated'
        }
      });
    } catch (notifErr) {
      logger.warn(`Invoice notification warning for ${invoice.invoiceNumber}: ${notifErr.message}`);
    }

    try {
      emitToUser(String(invoice.customerId), 'invoice_generated', {
        invoiceId: String(invoice._id),
        invoiceNumber: invoice.invoiceNumber,
        orderId: String(invoice.orderId),
        orderNumber: invoice.orderNumber
      });
      emitToAdmins('invoice_generated', {
        invoiceId: String(invoice._id),
        invoiceNumber: invoice.invoiceNumber
      });
    } catch (_) {}

    await sendOrderInvoiceEmailSafely(invoice, pdfBuffer);
    return Invoice.findById(invoice._id);
  } catch (err) {
    logger.error(`Order invoice generation failed for ${invoice.invoiceNumber}: ${err.message}`);
    return Invoice.findByIdAndUpdate(
      invoice._id,
      {
        $set: {
          invoiceStatus: 'failed',
          lastError: err.message || 'Invoice processing failed'
        },
        $inc: { uploadAttempts: 1 }
      },
      { new: true }
    );
  }
};

const packOrderAndGenerateInvoices = async (targetId, { actorId, actorRole, sellerId = null, note = null } = {}) => {
  if (!targetId || !mongoose.isValidObjectId(targetId)) {
    throw ApiError.notFound('Order not found');
  }

  const inflightKey = `pack:${targetId}:${sellerId || actorRole}`;
  if (inflightInvoiceLocks.has(inflightKey)) {
    return inflightInvoiceLocks.get(inflightKey);
  }

  const execPack = (async () => {

  let parentOrder = await Order.findById(targetId)
    .populate('paymentId', 'razorpayOrderId razorpayPaymentId');
  let targetSubOrders = [];
  const isAdmin = ADMIN_ROLES.includes(actorRole);

  if (parentOrder) {
    if (['cancelled', 'returned', 'refunded'].includes(parentOrder.status)) {
      throw ApiError.badRequest(`Cannot pack an order that is ${parentOrder.status}`);
    }

    const existingSubOrders = await SubOrder.find({ parentOrder: parentOrder._id });
    if (existingSubOrders.length > 0) {
      if (!isAdmin) {
        const owned = existingSubOrders.filter((so) => String(so.seller) === String(sellerId));
        if (owned.length === 0) {
          throw ApiError.forbidden('You are not authorized to pack this order');
        }
        targetSubOrders = owned;
      } else {
        targetSubOrders = existingSubOrders.filter(
          (so) => !['cancelled', 'returned', 'refunded'].includes(so.status)
        );
      }
    } else if (!isAdmin) {
      const ownsItem = parentOrder.sellers?.some((s) => String(s) === String(sellerId)) ||
        parentOrder.items?.some((it) => String(it.seller) === String(sellerId));
      if (!ownsItem) {
        throw ApiError.forbidden('You are not authorized to pack this order');
      }
    }
  } else {
    const subOrder = await SubOrder.findById(targetId);
    if (!subOrder) {
      throw ApiError.notFound('Order not found');
    }
    if (['cancelled', 'returned', 'refunded'].includes(subOrder.status)) {
      throw ApiError.badRequest(`Cannot pack a sub-order that is ${subOrder.status}`);
    }
    if (!isAdmin && String(subOrder.seller) !== String(sellerId)) {
      throw ApiError.forbidden('You are not authorized to pack this sub-order');
    }
    parentOrder = await Order.findById(subOrder.parentOrder)
      .populate('paymentId', 'razorpayOrderId razorpayPaymentId');
    if (!parentOrder) {
      throw ApiError.notFound('Parent order not found');
    }
    targetSubOrders = [subOrder];
  }

  const packedNote = note || 'Order packed and invoice triggered';
  const progressedPastPacked = ['shipped', 'out_for_delivery', 'delivered'].includes(parentOrder.status);

  if (targetSubOrders.length > 0) {
    for (const so of targetSubOrders) {
      if (!['packed', 'shipped', 'out_for_delivery', 'delivered'].includes(so.status)) {
        await so.updateStatus('packed', packedNote, actorId);
      }
    }
    const siblingStatuses = await SubOrder.find({ parentOrder: parentOrder._id }).select('status').lean();
    const allPackedOrFurther = siblingStatuses.length > 0 && siblingStatuses.every(
      (s) => ['packed', 'shipped', 'out_for_delivery', 'delivered'].includes(s.status)
    );
    if (allPackedOrFurther && !['packed', 'shipped', 'out_for_delivery', 'delivered'].includes(parentOrder.status)) {
      await parentOrder.updateStatus('packed', packedNote, actorId);
    }
  } else if (!['packed', 'shipped', 'out_for_delivery', 'delivered'].includes(parentOrder.status)) {
    await parentOrder.updateStatus('packed', packedNote, actorId);
  }

  const slices = [];
  if (targetSubOrders.length > 0) {
    for (const so of targetSubOrders) {
      slices.push({ subOrder: so, sellerId: so.seller });
    }
  } else {
    const uniqueSellerIds = [...new Set(
      (parentOrder.items || []).map((it) => it.seller && String(it.seller)).filter(Boolean)
    )];
    for (const sId of uniqueSellerIds) {
      slices.push({ subOrder: null, sellerId: sId });
    }
  }

  const invoices = [];
  for (const slice of slices) {
    const { invoice } = await ensureOrderInvoiceRecord({
      order: parentOrder,
      subOrder: slice.subOrder,
      sellerId: slice.sellerId
    });
    const processed = await processOrderInvoice(invoice._id);
    invoices.push(processed);
  }

  try {
    if (parentOrder.user) {
      emitToUser(String(parentOrder.user), 'order_update', {
        orderId: parentOrder.orderId,
        status: parentOrder.status
      });
    }
  } catch (_) {}

  return {
    order: parentOrder,
    subOrders: targetSubOrders,
    invoices: invoices.filter(Boolean)
  };
  })();

  inflightInvoiceLocks.set(inflightKey, execPack);
  try {
    return await execPack;
  } finally {
    inflightInvoiceLocks.delete(inflightKey);
  }
};

const assertInvoiceAccess = (invoice, requester = {}) => {
  if (!invoice) throw ApiError.notFound('Invoice not found');
  if (ADMIN_ROLES.includes(requester.role)) return true;

  if (requester.role === 'seller' && requester.sellerId) {
    const invSeller = invoice.seller?._id ? String(invoice.seller._id) : String(invoice.seller);
    if (invSeller === String(requester.sellerId)) return true;
  }

  if (requester.userId && invoice.customerId) {
    const invCust = invoice.customerId?._id ? String(invoice.customerId._id) : String(invoice.customerId);
    if (invCust === String(requester.userId)) return true;
  }

  throw ApiError.forbidden('You are not authorized to access this invoice');
};

const getAuthorizedInvoice = async (invoiceId, requester = {}) => {
  if (!invoiceId || !mongoose.isValidObjectId(invoiceId)) {
    throw ApiError.notFound('Invoice not found');
  }
  const invoice = await Invoice.findById(invoiceId)
    .populate('seller', 'businessName businessEmail businessPhone gstNumber address')
    .populate('customerId', 'name email phone');
  assertInvoiceAccess(invoice, requester);
  return invoice;
};

const getOrderInvoices = async (orderOrSubOrderId, requester = {}) => {
  if (!orderOrSubOrderId || !mongoose.isValidObjectId(orderOrSubOrderId)) {
    throw ApiError.notFound('Order not found');
  }

  let parentOrderId = null;
  const orderDoc = await Order.findById(orderOrSubOrderId).select('_id user sellers').lean();
  if (orderDoc) {
    parentOrderId = orderDoc._id;
    if (!ADMIN_ROLES.includes(requester.role) && requester.role === 'customer') {
      if (String(orderDoc.user) !== String(requester.userId)) {
        throw ApiError.forbidden('You are not authorized to view invoices for this order');
      }
    }
  } else {
    const subDoc = await SubOrder.findById(orderOrSubOrderId).select('_id parentOrder user seller').lean();
    if (!subDoc) throw ApiError.notFound('Order not found');
    parentOrderId = subDoc.parentOrder;
    if (!ADMIN_ROLES.includes(requester.role)) {
      if (requester.role === 'seller' && String(subDoc.seller) !== String(requester.sellerId)) {
        throw ApiError.forbidden('You are not authorized to view invoices for this sub-order');
      }
      if (requester.role === 'customer' && String(subDoc.user) !== String(requester.userId)) {
        throw ApiError.forbidden('You are not authorized to view invoices for this order');
      }
    }
  }

  const filter = {
    type: 'order',
    orderId: parentOrderId,
    invoiceStatus: { $ne: 'cancelled' }
  };
  if (requester.role === 'seller' && requester.sellerId) {
    filter.seller = requester.sellerId;
  }

  return Invoice.find(filter).sort({ createdAt: -1 }).lean();
};

const fetchBufferFromTrustedCloudinaryUrl = (url, timeoutMs = 8000) => {
  if (!url || !/^https:\/\/res\.cloudinary\.com\//i.test(url)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const client = url.startsWith('https://') ? https : http;
      const req = client.get(url, { timeout: timeoutMs }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return resolve(null);
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve(uploadService.validatePdfBuffer(buf) ? buf : null);
        });
        res.on('error', () => resolve(null));
      });
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
      req.on('error', () => resolve(null));
    } catch (_) {
      resolve(null);
    }
  });
};

const downloadAuthorizedInvoicePdf = async (invoiceId, requester = {}, channel = 'api') => {
  const invoice = await getAuthorizedInvoice(invoiceId, requester);
  let pdfBuffer = null;

  if (invoice.type === 'order') {
    if (invoice.pdfUrl) {
      pdfBuffer = await fetchBufferFromTrustedCloudinaryUrl(invoice.pdfUrl);
    }
    if (!pdfBuffer) {
      pdfBuffer = await generateOrderInvoicePdfBuffer(invoice.toObject());
    }
  } else {
    pdfBuffer = await generateInvoicePDF(invoice);
  }

  if (!uploadService.validatePdfBuffer(pdfBuffer)) {
    throw ApiError.internal('Unable to generate a valid PDF document');
  }

  await Invoice.findByIdAndUpdate(invoice._id, {
    $push: {
      downloadHistory: {
        $each: [{
          downloadedBy: requester.userId || null,
          role: requester.role || 'customer',
          channel,
          downloadedAt: new Date()
        }],
        $slice: -50
      }
    }
  });

  const safeNumber = String(invoice.invoiceNumber || 'invoice').replace(/[^A-Za-z0-9_-]/g, '');
  return {
    buffer: pdfBuffer,
    filename: `invoice-${safeNumber}.pdf`,
    invoice
  };
};

const resendOrderInvoiceEmail = async (invoiceId, requester = {}) => {
  let invoice = await getAuthorizedInvoice(invoiceId, requester);
  if (invoice.type !== 'order') {
    return emailInvoice(invoiceId, requester.sellerId);
  }

  if (!invoice.pdfUrl || invoice.invoiceStatus !== 'generated') {
    invoice = await processOrderInvoice(invoice._id);
  }
  if (!invoice || invoice.invoiceStatus !== 'generated') {
    throw new ApiError(502, 'Invoice PDF is not yet generated. Please retry.', [], 'INVOICE_PDF_NOT_READY');
  }

  const to = invoice.customerDetailsSnapshot?.email;
  if (!to) {
    throw ApiError.badRequest('Customer email is missing for this invoice', [], 'CUSTOMER_EMAIL_MISSING');
  }

  const pdfBuffer = await generateOrderInvoicePdfBuffer(invoice.toObject());
  const emailService = require('./email.service');
  const sendRes = await emailService.sendOrderInvoiceEmail({
    to,
    customerName: invoice.customerDetailsSnapshot?.name,
    orderNumber: invoice.orderNumber || String(invoice.orderId),
    invoiceNumber: invoice.invoiceNumber,
    grandTotalPaise: invoice.grandTotal,
    currency: invoice.currency || 'INR',
    pdfBuffer
  });

  if (!sendRes || !sendRes.success) {
    await Invoice.findByIdAndUpdate(invoice._id, {
      $set: { emailStatus: 'failed', emailError: sendRes?.error || 'Email delivery failed' },
      $inc: { emailAttempts: 1 }
    });
    throw new ApiError(502, sendRes?.error || 'Failed to resend invoice email', [], 'INVOICE_EMAIL_FAILED');
  }

  await Invoice.findByIdAndUpdate(invoice._id, {
    $set: {
      emailStatus: 'sent',
      emailSentAt: new Date(),
      emailMessageId: sendRes.messageId || null,
      emailError: null,
      status: invoice.paymentStatus === 'paid' ? 'paid' : 'sent'
    },
    $inc: { emailAttempts: 1 },
    $addToSet: { emailRecipients: to }
  });

  return {
    invoiceId: String(invoice._id),
    invoiceNumber: invoice.invoiceNumber,
    sentTo: to,
    messageId: sendRes.messageId
  };
};

const getAdminInvoices = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (filters.type) filter.type = filters.type;
  if (filters.invoiceStatus) filter.invoiceStatus = filters.invoiceStatus;
  if (filters.emailStatus) filter.emailStatus = filters.emailStatus;
  if (filters.seller && mongoose.isValidObjectId(filters.seller)) filter.seller = filters.seller;
  if (filters.customer && mongoose.isValidObjectId(filters.customer)) filter.customerId = filters.customer;
  if (filters.startDate || filters.endDate) {
    filter.createdAt = {};
    if (filters.startDate) filter.createdAt.$gte = new Date(filters.startDate);
    if (filters.endDate) filter.createdAt.$lte = new Date(filters.endDate);
  }
  if (filters.search && String(filters.search).trim()) {
    const escaped = String(filters.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(escaped, 'i');
    filter.$or = [
      { invoiceNumber: rx },
      { orderNumber: rx },
      { businessName: rx },
      { 'customerDetailsSnapshot.name': rx },
      { 'customerDetailsSnapshot.email': rx }
    ];
  }

  const orderFilter = { type: 'order' };
  const [invoices, total, totalOrderInvoices, generatedInvoices, pendingInvoices, failedInvoices, emailSent, emailFailed] =
    await Promise.all([
      Invoice.find(filter)
        .populate('seller', 'businessName businessEmail')
        .populate('customerId', 'name email phone')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Invoice.countDocuments(filter),
      Invoice.countDocuments(orderFilter),
      Invoice.countDocuments({ ...orderFilter, invoiceStatus: 'generated' }),
      Invoice.countDocuments({ ...orderFilter, invoiceStatus: { $in: ['pending', 'generating'] } }),
      Invoice.countDocuments({ ...orderFilter, invoiceStatus: 'failed' }),
      Invoice.countDocuments({ ...orderFilter, emailStatus: 'sent' }),
      Invoice.countDocuments({ ...orderFilter, emailStatus: 'failed' })
    ]);

  return {
    invoices,
    stats: {
      totalInvoices: totalOrderInvoices,
      generatedInvoices,
      pendingInvoices,
      failedInvoices,
      emailSent,
      emailFailed
    },
    pagination: calculatePagination(page, limit, total)
  };
};

const recoverPendingInvoices = async () => {
  const staleCutoff = new Date(Date.now() - 60 * 1000);
  const candidates = await Invoice.find({
    type: 'order',
    invoiceStatus: { $ne: 'cancelled' },
    $or: [
      { invoiceStatus: 'failed', uploadAttempts: { $lt: 5 } },
      { invoiceStatus: { $in: ['pending', 'generating'] }, updatedAt: { $lt: staleCutoff }, uploadAttempts: { $lt: 5 } },
      { invoiceStatus: 'generated', emailStatus: 'failed', emailAttempts: { $lt: 5 } }
    ]
  })
    .select('_id')
    .limit(10)
    .lean();

  for (const item of candidates) {
    try {
      await processOrderInvoice(item._id);
    } catch (err) {
      logger.warn(`Recovery sweep error for invoice ${item._id}: ${err.message}`);
    }
  }
  return candidates.length;
};

module.exports = {
  getSellerInvoices,
  getInvoiceById,
  generateInvoicePDF,
  emailInvoice,
  getCompanySettings,
  updateCompanySettings,
  packOrderAndGenerateInvoices,
  processOrderInvoice,
  getOrderInvoices,
  getAuthorizedInvoice,
  downloadAuthorizedInvoicePdf,
  resendOrderInvoiceEmail,
  getAdminInvoices,
  recoverPendingInvoices,
  generateNextOrderInvoiceNumber
};
