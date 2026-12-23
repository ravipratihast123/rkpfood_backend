const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Immutable price snapshots for a product. A new record is written every time
 * the selling price or compare-at price changes, so price history is never
 * overwritten.
 */
const priceHistorySchema = new Schema(
  {
    product: {
      type: Schema.Types.ObjectId,
      ref: 'Product',
      required: true,
      index: true
    },
    price: {
      type: Number,
      required: true,
      min: 0,
      comment: 'Selling price in paise'
    },
    compareAtPrice: {
      type: Number,
      min: 0,
      default: null,
      comment: 'Original MRP in paise'
    },
    recordedAt: {
      type: Date,
      default: Date.now,
      index: true
    }
  },
  {
    timestamps: false,
    versionKey: false
  }
);

priceHistorySchema.index({ product: 1, recordedAt: -1 });

const PriceHistory = mongoose.model('PriceHistory', priceHistorySchema);

module.exports = PriceHistory;
