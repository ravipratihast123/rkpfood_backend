const mongoose = require('mongoose');
const { Schema } = mongoose;

const staffSchema = new Schema(
  {
    seller: { type: Schema.Types.ObjectId, ref: 'Seller', required: true, index: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    name: { type: String, required: [true, 'Staff name is required'], trim: true },
    email: { type: String, required: [true, 'Staff email is required'], trim: true, lowercase: true },
    phone: { type: String, trim: true, default: null },
    role: {
      type: String,
      enum: ['manager', 'inventory', 'orders', 'support', 'custom'],
      default: 'custom'
    },
    permissions: {
      type: [String],
      default: [],
      enum: [
        'view_products', 'manage_products',
        'view_orders', 'manage_orders',
        'view_inventory', 'manage_inventory',
        'view_customers',
        'view_reviews', 'manage_reviews',
        'view_coupons', 'manage_coupons',
        'view_payments',
        'view_reports',
        'view_analytics',
        'manage_settings'
      ]
    },
    isActive: { type: Boolean, default: true, index: true }
  },
  { timestamps: true }
);

staffSchema.index({ seller: 1, email: 1 }, { unique: true });
staffSchema.index({ seller: 1, isActive: 1 });

module.exports = mongoose.model('Staff', staffSchema);
