const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const { Schema } = mongoose;

/**
 * User Schema definition
 * Handles authentication identifiers, customer/seller/admin profiles, roles, and preferences.
 */
const userSchema = new Schema(
  {
    firebaseUid: {
      type: String,
      sparse: true,
      unique: true,
      trim: true,
      default: function () {
        return `usr_${new mongoose.Types.ObjectId()}`;
      }
    },
    password: {
      type: String,
      select: false,
      minlength: [6, 'Password must be at least 6 characters']
    },
    name: {
      type: String,
      required: [true, 'User name is required'],
      trim: true,
      minlength: [2, 'Name must be at least 2 characters long'],
      maxlength: [100, 'Name cannot exceed 100 characters']
    },
    email: {
      type: String,
      required: [true, 'Email address is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/, 'Please provide a valid email address']
    },
    username: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
      lowercase: true,
      minlength: [3, 'Username must be at least 3 characters'],
      maxlength: [254, 'Username cannot exceed 254 characters']
    },
    phone: {
      type: String,
      trim: true,
      index: true,
      match: [/^[0-9+-\s()]{7,20}$/, 'Please provide a valid phone number']
    },
    profileImage: {
      publicId: {
        type: String,
        default: null
      },
      secureUrl: {
        type: String,
        default: null
      }
    },
    role: {
      type: String,
      enum: {
        values: ['customer', 'seller', 'admin', 'super_admin', 'support', 'finance', 'operations', 'delivery_man'],
        message: '{VALUE} is not a valid role'
      },
      default: 'customer',
      index: true
    },
    isBlocked: {
      type: Boolean,
      default: false,
      index: true
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true
    },
    isEmailVerified: {
      type: Boolean,
      default: false
    },
    mustChangePassword: {
      type: Boolean,
      default: false
    },
    lastLogin: {
      type: Date,
      default: null
    },
    fcmTokens: {
      type: [String],
      default: []
    },
    defaultAddress: {
      type: Schema.Types.ObjectId,
      ref: 'Address',
      default: null
    },
    languagePreference: {
      type: String,
      enum: ['en', 'hi', 'hinglish'],
      default: 'en'
    },
    preferredLanguage: {
      type: String,
      default: 'en',
      trim: true,
      lowercase: true
    },
    wishlist: [
      {
        type: Schema.Types.ObjectId,
        ref: 'Product'
      }
    ],
    resetPasswordToken: {
      type: String,
      select: false
    },
    resetPasswordExpire: {
      type: Date,
      select: false
    }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Indexes
userSchema.index({ role: 1, isActive: 1 });
userSchema.index({ createdAt: -1 });

userSchema.virtual('avatar').get(function () {
  if (this.profileImage && (this.profileImage.secureUrl || this.profileImage.url)) {
    return {
      url: this.profileImage.secureUrl || this.profileImage.url,
      publicId: this.profileImage.publicId
    };
  }
  return null;
});

/**
 * Hash password before saving
 */
userSchema.pre('save', async function (next) {
  if (!this.isModified('password') || !this.password) return next();
  if (typeof this.password === 'string' && (this.password.startsWith('$2a$') || this.password.startsWith('$2b$'))) return next();
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

/**
 * Compare entered password with hashed password
 * @param {string} candidatePassword
 * @returns {Promise<boolean>}
 */
userSchema.methods.comparePassword = async function (candidatePassword) {
  if (!this.password) return false;
  return bcrypt.compare(candidatePassword, this.password);
};

/**
 * Instance method to verify if user has administrative privileges
 * @returns {boolean}
 */
userSchema.methods.isAdmin = function () {
  return this.role === 'admin' || this.role === 'super_admin';
};

/**
 * Instance method to check if user has seller role
 * @returns {boolean}
 */
userSchema.methods.isSeller = function () {
  return this.role === 'seller';
};

/**
 * Generate and hash password reset token
 * @returns {string} Plain token
 */
userSchema.methods.getResetPasswordToken = function () {
  const crypto = require('crypto');
  const resetToken = crypto.randomBytes(20).toString('hex');
  this.resetPasswordToken = crypto
    .createHash('sha256')
    .update(resetToken)
    .digest('hex');
  this.resetPasswordExpire = Date.now() + 30 * 60 * 1000; // 30 minutes
  return resetToken;
};

/**
 * Instance method to check if user has super admin role
 * @returns {boolean}
 */
userSchema.methods.isSuperAdmin = function () {
  return this.role === 'super_admin';
};

/**
 * Add an FCM notification device token
 * @param {string} token
 * @returns {Promise<User>}
 */
userSchema.methods.addFcmToken = function (token) {
  if (token && !this.fcmTokens.includes(token)) {
    this.fcmTokens.push(token);
    return this.save();
  }
  return Promise.resolve(this);
};

/**
 * Remove an FCM notification device token
 * @param {string} token
 * @returns {Promise<User>}
 */
userSchema.methods.removeFcmToken = function (token) {
  this.fcmTokens = this.fcmTokens.filter((t) => t !== token);
  return this.save();
};

/**
 * Static method to find active user by email
 * @param {string} email
 * @returns {Promise<User|null>}
 */
userSchema.statics.findActiveByEmail = function (email) {
  return this.findOne({ email: email.toLowerCase().trim(), isActive: true, isBlocked: false });
};

const User = mongoose.model('User', userSchema);

module.exports = User;
