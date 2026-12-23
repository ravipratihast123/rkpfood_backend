const mongoose = require('mongoose');
const slugify = require('slugify');

const { Schema } = mongoose;

/**
 * Subcategory Schema definition
 * Represents granular product divisions grouped under a parent category.
 */
const subcategorySchema = new Schema(
  {
    name: {
      type: String,
      required: [true, 'Subcategory name is required'],
      trim: true,
      minlength: [2, 'Subcategory name must be at least 2 characters long'],
      maxlength: [100, 'Subcategory name cannot exceed 100 characters']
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
    category: {
      type: Schema.Types.ObjectId,
      ref: 'Category',
      required: [true, 'Parent category is required'],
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
subcategorySchema.index({ name: 1, category: 1 }, { unique: true });
subcategorySchema.index({ category: 1, isActive: 1, sortOrder: 1 });

/**
 * Pre-validate / Pre-save hook to generate unique slug
 */
subcategorySchema.pre('validate', async function (next) {
  if (this.isModified('name') || !this.slug) {
    let baseSlug = slugify(this.name, { lower: true, strict: true, trim: true });
    if (!baseSlug) {
      baseSlug = `subcat-${Date.now()}`;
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

const Subcategory = mongoose.model('Subcategory', subcategorySchema);

module.exports = Subcategory;
