const mongoose = require('mongoose');
const slugify = require('slugify');

const { Schema } = mongoose;

/**
 * Brand Schema definition
 * Represents brand manufacturers and official labels associated with products.
 */
const brandSchema = new Schema(
  {
    name: {
      type: String,
      required: [true, 'Brand name is required'],
      unique: true,
      trim: true,
      minlength: [2, 'Brand name must be at least 2 characters long'],
      maxlength: [100, 'Brand name cannot exceed 100 characters']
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
      maxlength: [1500, 'Description cannot exceed 1500 characters']
    },
    logo: {
      publicId: { type: String, default: null },
      secureUrl: { type: String, default: null }
    },
    website: {
      type: String,
      trim: true,
      default: null
    },
    isActive: {
      type: Boolean,
      default: true,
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



/**
 * Pre-validate / Pre-save hook to generate unique slug
 */
brandSchema.pre('validate', async function (next) {
  if (this.isModified('name') || !this.slug) {
    let baseSlug = slugify(this.name, { lower: true, strict: true, trim: true });
    if (!baseSlug) {
      baseSlug = `brand-${Date.now()}`;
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

const Brand = mongoose.model('Brand', brandSchema);

module.exports = Brand;
