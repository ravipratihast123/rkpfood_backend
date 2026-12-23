const mongoose = require('mongoose');
const { Schema } = mongoose;

const subscriptionPaymentSchema = new Schema(
  {
    sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true, index: true },
    planId: { type: Schema.Types.ObjectId, ref: 'SubscriptionPlan', required: true },
    subscriptionId: { type: Schema.Types.ObjectId, ref: 'SellerSubscription', default: null },
    razorpayOrderId: { type: String, required: true },
    razorpayPaymentId: { type: String },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'INR' },
    status: {
      type: String,
      enum: ['created', 'pending', 'success', 'failed', 'refunded'],
      default: 'created',
      index: true
    },
    paymentMethod: { type: String, default: null },
    razorpaySignature: { type: String, default: null },
    invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', default: null },
    type: { type: String, enum: ['new', 'renewal', 'upgrade'], default: 'new' },
    metadata: { type: Schema.Types.Mixed, default: {} }
  },
  { timestamps: true }
);

subscriptionPaymentSchema.pre('validate', function (next) {
  if (this.razorpayPaymentId === null || this.razorpayPaymentId === '') {
    this.razorpayPaymentId = undefined;
  }
  next();
});

subscriptionPaymentSchema.index({ razorpayOrderId: 1 }, { unique: true });
subscriptionPaymentSchema.index(
  { razorpayPaymentId: 1 },
  { unique: true, partialFilterExpression: { razorpayPaymentId: { $type: 'string' } } }
);
subscriptionPaymentSchema.index({ sellerId: 1, createdAt: -1 });

module.exports = mongoose.model('SubscriptionPayment', subscriptionPaymentSchema);
