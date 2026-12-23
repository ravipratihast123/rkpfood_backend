const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Review Schema definition
 * Manages product reviews with verified purchase tracking, seller replies, and moderation.
 */
const reviewSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true
    },
    product: {
      type: Schema.Types.ObjectId,
      ref: 'Product',
      required: [true, 'Product reference is required'],
      index: true
    },
    order: {
      type: Schema.Types.ObjectId,
      ref: 'Order',
      default: null
    },
    rating: {
      type: Number,
      required: [true, 'Rating is required'],
      min: [1, 'Rating must be at least 1'],
      max: [5, 'Rating cannot exceed 5']
    },
    title: {
      type: String,
      trim: true,
      maxlength: [200, 'Review title cannot exceed 200 characters'],
      default: ''
    },
    comment: {
      type: String,
      trim: true,
      maxlength: [2000, 'Review comment cannot exceed 2000 characters'],
      default: ''
    },
    images: [
      {
        publicId: {
          type: String,
          required: true
        },
        secureUrl: {
          type: String,
          required: true
        }
      }
    ],
    sellerReply: {
      message: {
        type: String,
        trim: true,
        maxlength: [1000, 'Seller reply cannot exceed 1000 characters'],
        default: null
      },
      repliedAt: {
        type: Date,
        default: null
      }
    },
    isApproved: {
      type: Boolean,
      default: true,
      index: true
    },
    isVerifiedPurchase: {
      type: Boolean,
      default: false,
      index: true
    },
    helpfulCount: {
      type: Number,
      default: 0,
      min: 0
    },
    reportCount: {
      type: Number,
      default: 0,
      min: 0
    }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Indexes
reviewSchema.index({ product: 1, user: 1 }, { unique: true });
reviewSchema.index({ product: 1, isApproved: 1, createdAt: -1 });
reviewSchema.index({ user: 1, createdAt: -1 });
reviewSchema.index({ rating: 1 });
reviewSchema.index({ createdAt: -1 });

/**
 * Static method to calculate average rating for a product
 * @param {mongoose.Types.ObjectId} productId
 * @returns {Promise<{ averageRating: number, reviewCount: number }>}
 */
reviewSchema.statics.calculateAverageRating = async function (productId) {
  const result = await this.aggregate([
    {
      $match: {
        product: new mongoose.Types.ObjectId(productId),
        isApproved: true
      }
    },
    {
      $group: {
        _id: '$product',
        averageRating: { $avg: '$rating' },
        reviewCount: { $sum: 1 }
      }
    }
  ]);

  if (result.length > 0) {
    return {
      averageRating: Math.round(result[0].averageRating * 10) / 10,
      reviewCount: result[0].reviewCount
    };
  }

  return { averageRating: 0, reviewCount: 0 };
};

/**
 * Post-save hook: recalculate product rating after review creation or update
 */
reviewSchema.post('save', async function () {
  const Product = mongoose.model('Product');
  const stats = await this.constructor.calculateAverageRating(this.product);
  await Product.findByIdAndUpdate(this.product, {
    rating: stats.averageRating,
    reviewCount: stats.reviewCount
  });
});

/**
 * Post-remove hook: recalculate product rating after review deletion
 */
reviewSchema.post('findOneAndDelete', async function (doc) {
  if (doc) {
    const Product = mongoose.model('Product');
    const stats = await doc.constructor.calculateAverageRating(doc.product);
    await Product.findByIdAndUpdate(doc.product, {
      rating: stats.averageRating,
      reviewCount: stats.reviewCount
    });
  }
});

const Review = mongoose.model('Review', reviewSchema);

module.exports = Review;
