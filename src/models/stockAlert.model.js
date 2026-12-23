const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * A customer's request to be notified when an out-of-stock product returns.
 * One alert per (user, product). Once notified, notified=true and notifiedAt is
 * set. Subscribing again after a product sells out resets the alert.
 */
const stockAlertSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    product: {
      type: Schema.Types.ObjectId,
      ref: 'Product',
      required: true,
      index: true
    },
    notified: {
      type: Boolean,
      default: false,
      index: true
    },
    notifiedAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

stockAlertSchema.index({ user: 1, product: 1 }, { unique: true });
stockAlertSchema.index({ product: 1, notified: 1 });

const StockAlert = mongoose.model('StockAlert', stockAlertSchema);

module.exports = StockAlert;
