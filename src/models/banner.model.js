const mongoose = require('mongoose');

const { Schema } = mongoose;

const PLACEMENTS = [
  'home_carousel',
  'category',
  'promotion',
  'flash_sale',
  'festival',
  'brand_promotion',
  'product_category'
];

const TARGET_TYPES = ['none', 'category', 'product', 'brand', 'seller', 'external'];

const STATUSES = ['draft', 'published', 'unpublished'];

const imageSchema = new Schema(
  {
    publicId: { type: String, trim: true, default: '' },
    secureUrl: { type: String, trim: true, default: '' }
  },
  { _id: false }
);

/**
 * Banner Schema definition
 * Manages promotional banners for the client app home carousel and other
 * placements. Supports scheduling, priority, draft/publish workflow,
 * desktop + mobile images, CTA text and category/product/brand/seller targets.
 */
const bannerSchema = new Schema(
  {
    title: {
      type: String,
      required: [true, 'Banner title is required'],
      trim: true,
      maxlength: [200, 'Title cannot exceed 200 characters']
    },
    subtitle: {
      type: String,
      trim: true,
      maxlength: [200, 'Subtitle cannot exceed 200 characters'],
      default: ''
    },
    description: {
      type: String,
      trim: true,
      maxlength: [1000, 'Description cannot exceed 1000 characters'],
      default: ''
    },
    image: {
      publicId: {
        type: String,
        required: [true, 'Image public ID is required'],
        trim: true
      },
      secureUrl: {
        type: String,
        required: [true, 'Image URL is required'],
        trim: true
      }
    },
    mobileImage: {
      type: imageSchema,
      default: null
    },
    gallery: {
      type: [imageSchema],
      default: []
    },
    // Legacy field kept for older clients; mirrors externalUrl.
    link: {
      type: String,
      trim: true,
      default: null
    },
    externalUrl: {
      type: String,
      trim: true,
      default: null
    },
    ctaText: {
      type: String,
      trim: true,
      maxlength: [60, 'CTA text cannot exceed 60 characters'],
      default: ''
    },
    placement: {
      type: String,
      enum: {
        values: PLACEMENTS,
        message: '{VALUE} is not a valid banner placement'
      },
      default: 'home_carousel',
      index: true
    },
    // Legacy placement fields, kept in sync with placement.
    type: {
      type: String,
      enum: {
        values: ['home', 'category', 'promotion', 'seasonal', 'flash_sale'],
        message: '{VALUE} is not a valid banner type'
      },
      default: 'home',
      index: true
    },
    position: {
      type: String,
      enum: {
        values: ['top', 'middle', 'bottom', 'sidebar'],
        message: '{VALUE} is not a valid banner position'
      },
      default: 'top'
    },
    targetType: {
      type: String,
      enum: {
        values: TARGET_TYPES,
        message: '{VALUE} is not a valid target type'
      },
      default: 'none'
    },
    targetId: {
      type: Schema.Types.ObjectId,
      default: null
    },
    priority: {
      type: Number,
      default: 0,
      min: 0,
      max: 9999
    },
    status: {
      type: String,
      enum: {
        values: STATUSES,
        message: '{VALUE} is not a valid banner status'
      },
      default: 'published',
      index: true
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true
    },
    startDate: {
      type: Date,
      default: null
    },
    endDate: {
      type: Date,
      default: null
    },
    // Legacy sort field; mirrors priority (higher priority == lower sortOrder).
    sortOrder: {
      type: Number,
      default: 0
    },
    clickCount: {
      type: Number,
      default: 0,
      min: 0
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    updatedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null
    }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Indexes
bannerSchema.index({ placement: 1, status: 1, isActive: 1, priority: -1, createdAt: -1 });
bannerSchema.index({ status: 1, isActive: 1, startDate: 1, endDate: 1 });
bannerSchema.index({ type: 1, isActive: 1, sortOrder: 1 });
bannerSchema.index({ position: 1, isActive: 1 });
bannerSchema.index({ createdAt: -1 });

/**
 * Virtual to check if banner is currently visible (active + published + in range)
 * @returns {boolean}
 */
bannerSchema.virtual('isVisible').get(function () {
  if (!this.isActive || this.status !== 'published') return false;
  const now = new Date();
  if (this.startDate && now < this.startDate) return false;
  if (this.endDate && now > this.endDate) return false;
  return true;
});

/**
 * Increment click count
 * @returns {Promise<Banner>}
 */
bannerSchema.methods.recordClick = function () {
  this.clickCount += 1;
  return this.save();
};

/**
 * Static method to find active banners for a type and position
 * @param {string} type
 * @param {string} position
 * @returns {mongoose.Query}
 */
bannerSchema.statics.findActiveBanners = function (type, position) {
  const now = new Date();
  const query = {
    isActive: true,
    status: 'published',
    $and: [
      { $or: [{ startDate: null }, { startDate: { $lte: now } }] },
      { $or: [{ endDate: null }, { endDate: { $gte: now } }] }
    ]
  };

  if (type) query.type = type;
  if (position) query.position = position;

  return this.find(query).sort({ priority: -1, createdAt: -1 });
};

const Banner = mongoose.model('Banner', bannerSchema);

module.exports = Banner;
module.exports.PLACEMENTS = PLACEMENTS;
module.exports.TARGET_TYPES = TARGET_TYPES;
module.exports.STATUSES = STATUSES;
