const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Address Schema definition
 * Handles shipping and billing physical addresses for users.
 */
const addressSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true
    },
    name: {
      type: String,
      required: [true, 'Contact person name is required'],
      trim: true,
      maxlength: [100, 'Name cannot exceed 100 characters']
    },
    phone: {
      type: String,
      required: [true, 'Contact phone number is required'],
      trim: true,
      match: [/^[0-9+-\s()]{7,20}$/, 'Please provide a valid contact phone number']
    },
    street: {
      type: String,
      required: [true, 'Street address is required'],
      trim: true,
      maxlength: [250, 'Street address cannot exceed 250 characters']
    },
    landmark: {
      type: String,
      trim: true,
      default: null,
      maxlength: [150, 'Landmark cannot exceed 150 characters']
    },
    city: {
      type: String,
      required: [true, 'City is required'],
      trim: true
    },
    state: {
      type: String,
      required: [true, 'State is required'],
      trim: true
    },
    pincode: {
      type: String,
      required: [true, 'Postal code / PIN code is required'],
      trim: true,
      match: [/^[0-9]{4,10}$/, 'Please provide a valid postal/PIN code']
    },
    country: {
      type: String,
      default: 'India',
      trim: true
    },
    type: {
      type: String,
      enum: {
        values: ['home', 'work', 'other'],
        message: '{VALUE} is not a valid address type'
      },
      default: 'home'
    },
    isDefault: {
      type: Boolean,
      default: false,
      index: true
    }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Indexes
addressSchema.index({ user: 1, isDefault: 1 });
addressSchema.index({ user: 1, createdAt: -1 });

/**
 * Pre-save hook: If this address is set as default, unset default on other addresses of this user
 */
addressSchema.pre('save', async function (next) {
  if (this.isModified('isDefault') && this.isDefault) {
    await this.constructor.updateMany(
      { user: this.user, _id: { $ne: this._id } },
      { $set: { isDefault: false } }
    );
  }
  next();
});

const Address = mongoose.model('Address', addressSchema);

module.exports = Address;
