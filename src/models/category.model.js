const mongoose = require('mongoose');
const slugify = require('slugify');

const { Schema } = mongoose;

/**
 * Category Schema definition
 * Represents top-level and hierarchical product categories.
 */
const categorySchema = new Schema(
  {
    name: {
      type: String,
      required: [true, 'Category name is required'],
      unique: true,
      trim: true,
      minlength: [2, 'Category name must be at least 2 characters long'],
      maxlength: [100, 'Category name cannot exceed 100 characters']
    },
    slug: {
      type: String,
      unique: true,
      trim: true,
      lowercase: true
    },
    description: {
      type: String,
      trim: true,
      maxlength: [1000, 'Description cannot exceed 1000 characters']
    },
    image: {
      publicId: { type: String, default: null },
      secureUrl: { type: String, default: null }
    },
    icon: {
      type: String,
      trim: true,
      default: null
    },
    isFeatured: {
      type: Boolean,
      default: false,
      index: true
    },
    level: {
      type: Number,
      default: 0,
      min: 0
    },
    ancestors: [{
      type: Schema.Types.ObjectId,
      ref: 'Category'
    }],
    seoTitle: {
      type: String,
      trim: true,
      maxlength: [200, 'SEO title cannot exceed 200 characters']
    },
    seoDescription: {
      type: String,
      trim: true,
      maxlength: [500, 'SEO description cannot exceed 500 characters']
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
    },
    parent: {
      type: Schema.Types.ObjectId,
      ref: 'Category',
      default: null,
      index: true
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true
    },
    sortOrder: {
      type: Number,
      default: 0,
      index: true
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
    productCount: {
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
categorySchema.index({ parent: 1, isActive: 1 });
categorySchema.index({ isFeatured: 1, isActive: 1 });
categorySchema.index({ ancestors: 1 });

/**
 * Pre-validate / Pre-save hook to generate unique slug from name
 */
categorySchema.pre('validate', async function (next) {
  if (this.isModified('name') || !this.slug) {
    let baseSlug = slugify(this.name, { lower: true, strict: true, trim: true });
    if (!baseSlug) {
      baseSlug = `cat-${Date.now()}`;
    }

    const slugRegex = new RegExp(`^${baseSlug}(-[0-9]+)?$`, 'i');
    const existing = await this.constructor.find({
      slug: slugRegex,
      _id: { $ne: this._id }
    });

    if (existing.length > 0) {
      this.slug = `${baseSlug}-${Date.now().toString().slice(-4)}`;
    } else {
      this.slug = baseSlug;
    }
  }
  next();
});

/**
 * Static method to fetch active root categories with subcategories
 * @returns {mongoose.Query}
 */
categorySchema.statics.getRootCategories = function () {
  return this.find({ parent: null, isActive: true }).sort({ sortOrder: 1, name: 1 });
};

const Category = mongoose.model('Category', categorySchema);

module.exports = Category;
