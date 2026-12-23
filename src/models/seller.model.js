const mongoose = require('mongoose');

const { Schema } = mongoose;

/**
 * Seller Schema definition
 * Manages multi-vendor storefronts, verification documents, subscription links, and performance metrics.
 */
const sellerSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Associated user account is required'],
      unique: true
    },
    businessName: {
      type: String,
      required: [true, 'Business name is required'],
      trim: true,
      minlength: [2, 'Business name must be at least 2 characters'],
      maxlength: [150, 'Business name cannot exceed 150 characters']
    },
    businessType: {
      type: String,
      enum: {
        values: ['individual', 'company', 'partnership'],
        message: '{VALUE} is not a valid business type'
      },
      default: 'individual'
    },
    businessEmail: {
      type: String,
      required: [true, 'Business email is required'],
      trim: true,
      lowercase: true,
      match: [/^\w+([.-]?\w+)*@\w+([.-]?\w+)*(\.\w{2,})+$/, 'Please provide a valid business email address']
    },
    businessPhone: {
      type: String,
      required: [true, 'Business phone is required'],
      trim: true
    },
    description: {
      type: String,
      trim: true,
      maxlength: [2000, 'Description cannot exceed 2000 characters']
    },
    logo: {
      publicId: { type: String, default: null },
      secureUrl: { type: String, default: null }
    },
    banner: {
      publicId: { type: String, default: null },
      secureUrl: { type: String, default: null }
    },
    address: {
      street: { type: String, default: '' },
      city: { type: String, default: '' },
      state: { type: String, default: '' },
      pincode: { type: String, default: '' },
      country: { type: String, default: 'India' }
    },
    gstNumber: {
      type: String,
      trim: true,
      uppercase: true,
      default: null
    },
    businessLegalName: { type: String, trim: true, default: null },
    businessDisplayName: { type: String, trim: true, default: null },
    businessRegistrationType: { type: String, trim: true, default: null },
    district: { type: String, trim: true, default: null },
    sellerLegalName: { type: String, trim: true, default: null },
    dateOfBirth: { type: Date, default: null },
    identityMethod: { type: String, trim: true, default: null },
    identityDocumentType: { type: String, trim: true, default: null },
    identityNumber: { type: String, trim: true, default: null },
    panNumber: {
      type: String,
      trim: true,
      uppercase: true,
      default: null
    },
    bankDetails: {
      accountName: { type: String, default: '' },
      accountNumber: { type: String, default: '' },
      bankName: { type: String, default: '' },
      ifscCode: { type: String, default: '' },
      branch: { type: String, default: '' }
    },
    documents: [
      {
        _id: { type: Schema.Types.ObjectId, auto: true },
        name: { type: String, required: true },
        publicId: { type: String, required: true },
        secureUrl: { type: String, required: true },
        resourceType: { type: String, default: 'image' },
        status: { type: String, enum: ['pending', 'verified', 'rejected'], default: 'pending' },
        reviewedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
        reviewedAt: { type: Date, default: null },
        rejectionReason: { type: String, default: null },
        verified: { type: Boolean, default: false }
      }
    ],
    approvalStatus: {
      type: String,
      enum: {
        values: ['pending', 'approved', 'rejected', 'blocked', 'suspended'],
        message: '{VALUE} is not a valid approval status'
      },
      default: 'pending',
      index: true
    },
    approvalNote: {
      type: String,
      default: null
    },
    kycStatus: {
      type: String,
      enum: {
        values: ['not_submitted', 'in_progress', 'submitted', 'under_review', 'video_kyc_pending', 'video_kyc_scheduled', 'video_kyc_in_progress', 'video_kyc_completed', 'approved', 'rejected', 'resubmission_required'],
        message: '{VALUE} is not a valid KYC status'
      },
      default: 'not_submitted',
      index: true
    },
    kycNote: {
      type: String,
      default: null
    },
    kycSubmittedAt: {
      type: Date,
      default: null
    },
    kycVerifiedAt: {
      type: Date,
      default: null
    },
    kycVerifiedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    kycReviewedAt: { type: Date, default: null },
    kycApprovedAt: { type: Date, default: null },
    kycRejectionReason: { type: String, default: null },
    kycVersion: { type: Number, default: 1 },
    videoKycStatus: {
      type: String,
      enum: ['not_started', 'pending', 'scheduled', 'in_progress', 'completed', 'failed', 'reschedule_required', 'manual_review'],
      default: 'not_started'
    },
    videoKycSessionId: { type: Schema.Types.ObjectId, ref: 'VideoKycSession', default: null },
    approvedAt: {
      type: Date,
      default: null
    },
    approvedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    rating: {
      type: Number,
      default: 0,
      min: [0, 'Rating cannot be below 0'],
      max: [5, 'Rating cannot exceed 5']
    },
    reviewCount: {
      type: Number,
      default: 0,
      min: 0
    },
    totalProducts: {
      type: Number,
      default: 0,
      min: 0
    },
    totalOrders: {
      type: Number,
      default: 0,
      min: 0
    },
    totalRevenue: {
      type: Number,
      default: 0,
      min: 0,
      comment: 'Total revenue in paise'
    },
    currentSubscriptionId: {
      type: Schema.Types.ObjectId,
      ref: 'SellerSubscription',
      default: null
    },
    currentPlanId: {
      type: Schema.Types.ObjectId,
      ref: 'SubscriptionPlan',
      default: null
    },
    subscriptionStatus: {
      type: String,
      enum: {
        values: ['none', 'active', 'expired', 'cancelled', 'suspended'],
        message: '{VALUE} is not a valid subscription status'
      },
      default: 'none',
      index: true
    },
    subscriptionEndDate: {
      type: Date,
      default: null
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true
    },
    commission: {
      type: {
        type: String,
        enum: ['percentage', 'fixed'],
        default: 'percentage'
      },
      value: {
        type: Number,
        default: 10,
        min: [0, 'Commission value cannot be negative']
      }
    }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Indexes
sellerSchema.index({ approvalStatus: 1, isActive: 1 });
sellerSchema.index({ businessName: 'text', description: 'text' });
sellerSchema.index({ rating: -1 });
sellerSchema.index({ createdAt: -1 });

/**
 * Check if the seller is currently authorized and active to sell
 * @returns {boolean}
 */
sellerSchema.methods.canSell = function () {
  return this.isActive && this.approvalStatus === 'approved';
};

/**
 * Check whether seller has an active subscription plan
 * @returns {boolean}
 */
sellerSchema.methods.hasActiveSubscription = function () {
  if (this.subscriptionStatus !== 'active') return false;
  if (!this.subscriptionEndDate) return true; // lifetime
  return new Date(this.subscriptionEndDate) > new Date();
};

/**
 * Static method to find approved and active sellers
 * @returns {mongoose.Query}
 */
sellerSchema.statics.findActiveSellers = function () {
  return this.find({ approvalStatus: 'approved', isActive: true });
};

const Seller = mongoose.model('Seller', sellerSchema);

module.exports = Seller;
