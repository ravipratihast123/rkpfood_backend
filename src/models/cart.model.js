const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Cart Item Sub-schema
 */
const cartItemSchema = new Schema(
  {
    product: {
      type: Schema.Types.ObjectId,
      ref: 'Product',
      required: [true, 'Product reference is required']
    },
    variant: {
      name: { type: String, default: null },
      option: { type: String, default: null }
    },
    quantity: {
      type: Number,
      required: [true, 'Quantity is required'],
      min: [1, 'Quantity must be at least 1']
    },
    price: {
      type: Number,
      required: [true, 'Price is required'],
      min: [0, 'Price must be non-negative'],
      comment: 'Price in paise'
    }
  },
  { _id: true }
);

/**
 * Cart Schema definition
 * Manages customer shopping carts and price aggregations.
 */
const cartSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User is required for a cart'],
      unique: true
    },
    items: [cartItemSchema],
    savedItems: {
      type: [cartItemSchema],
      default: []
    },
    totalItems: {
      type: Number,
      default: 0,
      min: 0
    },
    totalPrice: {
      type: Number,
      default: 0,
      min: 0,
      comment: 'Total cart price in paise'
    }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Indexes (user has unique: true)

/**
 * Recalculate totals before saving
 */
cartSchema.pre('save', function (next) {
  if (this.isModified('items')) {
    this.totalItems = this.items.reduce((sum, item) => sum + item.quantity, 0);
    this.totalPrice = this.items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  }
  next();
});

/**
 * Helper instance method to clear all items from the cart
 * @returns {Promise<Cart>}
 */
cartSchema.methods.clearCart = function () {
  this.items = [];
  this.totalItems = 0;
  this.totalPrice = 0;
  return this.save();
};

const Cart = mongoose.model('Cart', cartSchema);

module.exports = Cart;
