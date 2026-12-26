const mongoose = require('mongoose');
const slugify = require('slugify');

const { Schema } = mongoose;

/**
 * Product Schema definition
 * Handles multi-vendor catalogue items, inventory, pricing in paise, variants, and SEO attributes.
 */
const productSchema = new Schema(
  {
    name: {
      type: String,
      required: [true, 'Product name is required'],
      trim: true,
      minlength: [2, 'Product name must be at least 2 characters long'],
      maxlength: [200, 'Product name cannot exceed 200 characters']
    },
    slug: {
      type: String,
      unique: true,
      trim: true,
      lowercase: true
    },
    description: {
      type: String,
      required: [true, 'Product description is required'],
      trim: true
    },
    shortDescription: {
      type: String,
      trim: true,
      maxlength: [500, 'Short description cannot exceed 500 characters']
    },
    category: {
      type: Schema.Types.ObjectId,
      ref: 'Category',
      required: [true, 'Product category is required'],
      index: true
    },
    subcategory: {
      type: Schema.Types.ObjectId,
      ref: 'Subcategory',
      index: true,
      default: null
    },
    brand: {
      type: Schema.Types.ObjectId,
      ref: 'Brand',
      index: true,
      default: null
    },
    seller: {
      type: Schema.Types.ObjectId,
      ref: 'Seller',
      required: [true, 'Seller reference is required'],
      index: true
    },
    images: [
      {
        publicId: { type: String, required: true },
        secureUrl: { type: String, required: true },
        isPrimary: { type: Boolean, default: false },
        sortOrder: { type: Number, default: 0 }
      }
    ],
    videos: [
      {
        publicId: { type: String, required: true },
        secureUrl: { type: String, required: true }
      }
    ],
    sku: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
      uppercase: true,
      index: true
    },
    price: {
      type: Number,
      required: [true, 'Selling price is required'],
      min: [0, 'Price must be positive (in paise)'],
      comment: 'Price in paise'
    },
    compareAtPrice: {
      type: Number,
      min: [0, 'Compare-at price must be positive (in paise)'],
      default: null,
      comment: 'Original MRP in paise'
    },
    costPrice: {
      type: Number,
      min: [0, 'Cost price must be positive (in paise)'],
      default: null,
      comment: 'Cost price in paise'
    },
    discount: {
      type: {
        type: String,
        enum: ['percentage', 'fixed'],
        default: 'percentage'
      },
      value: {
        type: Number,
        default: 0,
        min: [0, 'Discount value cannot be negative']
      }
    },
    tax: {
      type: {
        type: String,
        enum: ['percentage', 'fixed'],
        default: 'percentage'
      },
      value: {
        type: Number,
        default: 0,
        min: [0, 'Tax value cannot be negative']
      },
      hsnCode: {
        type: String,
        trim: true,
        default: null
      }
    },
    stock: {
      type: Number,
      required: [true, 'Stock count is required'],
      min: [0, 'Stock cannot be negative'],
      default: 0
    },
    lowStockThreshold: {
      type: Number,
      default: 5,
      min: [0, 'Low stock threshold cannot be negative']
    },
    returnWindowDays: {
      type: Number,
      default: null,
      min: 0,
      max: 90
    },
    isReturnable: {
      type: Boolean,
      default: true
    },
    weight: {
      type: Number,
      min: [0, 'Weight must be non-negative'],
      default: null,
      comment: 'Weight in grams'
    },
    dimensions: {
      length: { type: Number, default: 0 },
      width: { type: Number, default: 0 },
      height: { type: Number, default: 0 },
      unit: { type: String, default: 'cm' }
    },
    variants: [
      {
        name: { type: String, required: true, trim: true },
        options: [
          {
            name: { type: String, required: true, trim: true },
            sku: { type: String, trim: true },
            price: { type: Number, min: 0, required: true },
            stock: { type: Number, min: 0, default: 0 },
            images: [
              {
                publicId: { type: String },
                secureUrl: { type: String }
              }
            ]
          }
        ]
      }
    ],
    attributes: [
      {
        name: { type: String, required: true, trim: true },
        value: { type: String, required: true, trim: true }
      }
    ],
    // Snapshot of admin-configured category attribute values. The snapshot keeps
    // old product data intact even if the admin later edits or removes a definition.
    attributeValues: [
      {
        attributeId: { type: Schema.Types.ObjectId, ref: 'CategoryAttribute' },
        key: { type: String, required: true, trim: true, lowercase: true },
        label: { type: String, required: true, trim: true },
        type: { type: String, required: true, trim: true },
        value: { type: Schema.Types.Mixed },
        displayValue: { type: String, default: '' },
        values: { type: [String], default: [] },
        isFilterable: { type: Boolean, default: false },
        isSearchable: { type: Boolean, default: false },
        displayOrder: { type: Number, default: 0 }
      }
    ],
    status: {
      type: String,
      enum: {
        values: ['draft', 'active', 'inactive', 'out_of_stock', 'discontinued'],
        message: '{VALUE} is not a valid status'
      },
      default: 'draft',
      index: true
    },
    approvalStatus: {
      type: String,
      enum: {
        values: ['pending', 'approved', 'rejected'],
        message: '{VALUE} is not a valid approval status'
      },
      default: 'pending',
      index: true
    },
    approvalNote: {
      type: String,
      default: null
    },
    approvedAt: {
      type: Date,
      default: null
    },
    approvedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    isDeleted: {
      type: Boolean,
      default: false,
      index: true
    },
    isFeatured: {
      type: Boolean,
      default: false,
      index: true
    },
    rating: {
      type: Number,
      default: 0,
      min: [0, 'Rating cannot be below 0'],
      max: [5, 'Rating cannot exceed 5'],
      index: true
    },
    reviewCount: {
      type: Number,
      default: 0,
      min: 0
    },
    totalSold: {
      type: Number,
      default: 0,
      min: 0
    },
    views: {
      type: Number,
      default: 0,
      min: 0
    },
    tags: {
      type: [String],
      default: []
    },
    seoTitle: {
      type: String,
      trim: true,
      default: null
    },
    seoDescription: {
      type: String,
      trim: true,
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
// Compound and Text Indexes
productSchema.index({ status: 1, approvalStatus: 1 });
productSchema.index({ price: 1 });
productSchema.index({ rating: -1 });
productSchema.index({ createdAt: -1 });
productSchema.index({ isFeatured: 1, status: 1 });
productSchema.index({ 'attributeValues.key': 1, 'attributeValues.values': 1 });
productSchema.index({ 'attributeValues.key': 1, 'attributeValues.value': 1 });
productSchema.index({
  name: 'text',
  description: 'text',
  tags: 'text'
}, {
  weights: {
    name: 10,
    tags: 5,
    description: 1
  },
  name: 'product_text_index'
});

/**
 * Pre-validate / Pre-save hook to generate unique slug from name
 */
productSchema.pre('validate', async function (next) {
  if (this.title && !this.name) {
    this.name = this.title;
  }
  if (this.stock === undefined && this.stockQuantity !== undefined) {
    this.stock = this.stockQuantity;
  }

  const nameStr = typeof this.name === 'string' ? this.name : '';
  if (this.isModified('name') || !this.slug) {
    let baseSlug = nameStr ? slugify(nameStr, { lower: true, strict: true, trim: true }) : '';
    if (!baseSlug) {
      baseSlug = `prod-${Date.now()}`;
    }

    // Check if slug already exists for another document
    const slugRegex = new RegExp(`^${baseSlug}(-[0-9]+)?$`, 'i');
    const productsWithSameSlug = await this.constructor.find({
      slug: slugRegex,
      _id: { $ne: this._id }
    });

    if (productsWithSameSlug.length > 0) {
      this.slug = `${baseSlug}-${Date.now().toString().slice(-4)}`;
    } else {
      this.slug = baseSlug;
    }
  }

  // Auto-sync status with stock
  if (this.stock === 0 && this.status === 'active') {
    this.status = 'out_of_stock';
  } else if (this.stock > 0 && this.status === 'out_of_stock') {
    this.status = 'active';
  }

  next();
});

/**
 * Check if product is available for purchase
 * @returns {boolean}
 */
productSchema.methods.isPurchasable = function () {
  return this.status === 'active' && this.approvalStatus === 'approved' && this.stock > 0;
};

/**
 * Calculate effective price after applying discount
 * @returns {number} Effective price in paise
 */
productSchema.methods.calculateEffectivePrice = function () {
  if (!this.discount || this.discount.value <= 0) {
    return this.price;
  }
  if (this.discount.type === 'percentage') {
    const discountAmount = Math.round((this.price * this.discount.value) / 100);
    return Math.max(0, this.price - discountAmount);
  }
  return Math.max(0, this.price - this.discount.value);
};

const Product = mongoose.model('Product', productSchema);

module.exports = Product;
