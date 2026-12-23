const mongoose = require('mongoose');

const { Schema } = mongoose;

const addressSnapshotSchema = new Schema(
  {
    name: { type: String, default: '' },
    phone: { type: String, default: '' },
    street: { type: String, default: '' },
    city: { type: String, default: '' },
    state: { type: String, default: '' },
    stateCode: { type: String, default: '' },
    pincode: { type: String, default: '' },
    country: { type: String, default: 'India' }
  },
  { _id: false }
);

const invoiceItemSnapshotSchema = new Schema(
  {
    serialNumber: { type: Number, required: true },
    productId: { type: Schema.Types.ObjectId, ref: 'Product', default: null },
    name: { type: String, required: true },
    sku: { type: String, default: '' },
    hsnCode: { type: String, default: '' },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    discount: { type: Number, default: 0, min: 0 },
    taxableAmount: { type: Number, default: 0, min: 0 },
    gstPercentage: { type: Number, default: 0, min: 0 },
    cgst: { type: Number, default: 0, min: 0 },
    sgst: { type: Number, default: 0, min: 0 },
    igst: { type: Number, default: 0, min: 0 },
    lineTotal: { type: Number, required: true, min: 0 }
  },
  { _id: false }
);

const downloadHistorySchema = new Schema(
  {
    downloadedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    role: { type: String, default: 'customer' },
    channel: { type: String, default: 'api' },
    downloadedAt: { type: Date, default: Date.now }
  },
  { _id: false }
);

const IMMUTABLE_FINANCIAL_FIELDS = [
  'invoiceNumber',
  'invoiceType',
  'orderId',
  'subOrderId',
  'orderNumber',
  'customerId',
  'seller',
  'sellerId',
  'companyDetailsSnapshot',
  'sellerDetailsSnapshot',
  'customerDetailsSnapshot',
  'itemsSnapshot',
  'subtotal',
  'productDiscount',
  'couponDiscount',
  'discount',
  'shippingCharges',
  'taxableAmount',
  'cgstTotal',
  'sgstTotal',
  'igstTotal',
  'gstAmount',
  'grandTotal'
];

const invoiceSchema = new Schema(
  {
    invoiceNumber: { type: String, required: true, unique: true, trim: true },
    type: { type: String, enum: ['subscription', 'order'], required: true, index: true },
    invoiceType: {
      type: String,
      enum: ['tax_invoice', 'commercial_invoice'],
      default: 'commercial_invoice'
    },

    // Ownership & order/subscription links
    seller: { type: Schema.Types.ObjectId, ref: 'Seller', required: true, index: true },
    sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', default: null, index: true },
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', default: null, index: true },
    subOrderId: { type: Schema.Types.ObjectId, ref: 'SubOrder', default: null, index: true },
    orderNumber: { type: String, default: null, index: true },
    orderDate: { type: Date, default: null },
    orderStatusAtGeneration: { type: String, default: 'packed' },
    customerId: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },

    // Subscription legacy fields (preserved)
    subscription: { type: Schema.Types.ObjectId, ref: 'SellerSubscription', default: null },
    payment: { type: Schema.Types.ObjectId, ref: 'SubscriptionPayment', default: null },
    businessName: { type: String, default: '' },
    gstNumber: { type: String, default: null },
    address: {
      street: { type: String, default: '' },
      city: { type: String, default: '' },
      state: { type: String, default: '' },
      pincode: { type: String, default: '' },
      country: { type: String, default: 'India' }
    },
    planName: { type: String, default: '' },
    billingCycle: { type: String, default: '' },

    // Immutable snapshots for Order GST/Commercial Invoices
    companyDetailsSnapshot: {
      companyName: { type: String, default: '' },
      legalName: { type: String, default: '' },
      logoUrl: { type: String, default: null },
      address: { type: addressSnapshotSchema, default: () => ({}) },
      gstin: { type: String, default: null },
      pan: { type: String, default: null },
      email: { type: String, default: '' },
      phone: { type: String, default: '' },
      website: { type: String, default: '' },
      termsAndConditions: { type: String, default: '' },
      returnPolicy: { type: String, default: '' },
      authorizedSignatory: { type: String, default: 'Authorized Signatory' }
    },
    sellerDetailsSnapshot: {
      businessName: { type: String, default: '' },
      email: { type: String, default: '' },
      phone: { type: String, default: '' },
      gstin: { type: String, default: null },
      pan: { type: String, default: null },
      address: { type: addressSnapshotSchema, default: () => ({}) }
    },
    customerDetailsSnapshot: {
      name: { type: String, default: '' },
      email: { type: String, default: '' },
      phone: { type: String, default: '' },
      gstin: { type: String, default: null },
      billingAddress: { type: addressSnapshotSchema, default: () => ({}) },
      shippingAddress: { type: addressSnapshotSchema, default: () => ({}) }
    },
    itemsSnapshot: { type: [invoiceItemSnapshotSchema], default: [] },

    // Financials (all monetary values stored in paise)
    amount: { type: Number, required: true, min: 0 },
    taxRate: { type: Number, default: 18, min: 0 },
    tax: { type: Number, default: 0, min: 0 },
    total: { type: Number, required: true, min: 0 },

    subtotal: { type: Number, default: 0, min: 0 },
    productDiscount: { type: Number, default: 0, min: 0 },
    couponDiscount: { type: Number, default: 0, min: 0 },
    discount: { type: Number, default: 0, min: 0 },
    shippingCharges: { type: Number, default: 0, min: 0 },
    taxableAmount: { type: Number, default: 0, min: 0 },
    cgstTotal: { type: Number, default: 0, min: 0 },
    sgstTotal: { type: Number, default: 0, min: 0 },
    igstTotal: { type: Number, default: 0, min: 0 },
    gstAmount: { type: Number, default: 0, min: 0 },
    grandTotal: { type: Number, default: 0, min: 0 },
    paidAmount: { type: Number, default: 0, min: 0 },
    remainingAmount: { type: Number, default: 0, min: 0 },
    amountInWords: { type: String, default: '' },
    taxMode: { type: String, enum: ['intra_state', 'inter_state', 'none'], default: 'none' },

    currency: { type: String, default: 'INR' },
    paymentMethod: { type: String, default: 'cod' },
    paymentStatus: { type: String, default: 'pending' },
    paidAt: { type: Date, default: null },
    periodStart: { type: Date, default: null },
    periodEnd: { type: Date, default: null },
    razorpayPaymentId: { type: String, default: null },
    razorpayOrderId: { type: String, default: null },

    // Cloudinary storage
    pdfUrl: { type: String, default: null },
    pdfPublicId: { type: String, default: null },

    // Lifecycle & email reliability
    status: { type: String, enum: ['generated', 'sent', 'paid'], default: 'generated' },
    invoiceStatus: {
      type: String,
      enum: ['pending', 'generating', 'generated', 'failed', 'cancelled'],
      default: 'pending',
      index: true
    },
    emailStatus: {
      type: String,
      enum: ['pending', 'sending', 'sent', 'failed'],
      default: 'pending',
      index: true
    },
    emailSentAt: { type: Date, default: null },
    emailError: { type: String, default: null },
    emailAttempts: { type: Number, default: 0, min: 0 },
    emailMessageId: { type: String, default: null },
    emailRecipients: { type: [String], default: [] },
    uploadAttempts: { type: Number, default: 0, min: 0 },
    lastError: { type: String, default: null },
    generatedAt: { type: Date, default: null },
    downloadHistory: { type: [downloadHistorySchema], default: [] },
    isImmutable: { type: Boolean, default: false }
  },
  { timestamps: true }
);

invoiceSchema.index({ seller: 1, createdAt: -1 });
invoiceSchema.index({ customerId: 1, createdAt: -1 });
invoiceSchema.index({ orderId: 1, createdAt: -1 });
invoiceSchema.index(
  { orderId: 1, seller: 1 },
  {
    unique: true,
    partialFilterExpression: {
      type: 'order',
      orderId: { $type: 'objectId' },
      seller: { $type: 'objectId' }
    }
  }
);

invoiceSchema.pre('save', function syncAndProtect(next) {
  if (this.seller && !this.sellerId) {
    this.sellerId = this.seller;
  } else if (this.sellerId && !this.seller) {
    this.seller = this.sellerId;
  }

  if (!this.isNew && this.type === 'order' && this.isImmutable) {
    const modifiedPaths = this.modifiedPaths();
    const blocked = modifiedPaths.filter((p) =>
      IMMUTABLE_FINANCIAL_FIELDS.some((field) => p === field || p.startsWith(`${field}.`))
    );
    if (blocked.length > 0) {
      return next(new Error(`Issued order invoice is immutable; cannot modify: ${blocked.join(', ')}`));
    }
  }
  return next();
});

module.exports = mongoose.model('Invoice', invoiceSchema);
