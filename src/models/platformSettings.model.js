const mongoose = require('mongoose');
const config = require('../config');

const { Schema } = mongoose;

const platformSettingsSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: 'company' },
    companyName: { type: String, trim: true, default: config.platform.name || 'Big Bazaar E-Commerce Pvt Ltd' },
    legalName: { type: String, trim: true, default: config.platform.name || 'Big Bazaar E-Commerce Pvt Ltd' },
    logoUrl: { type: String, trim: true, default: null },
    logoPublicId: { type: String, trim: true, default: null },
    address: {
      street: { type: String, trim: true, default: '' },
      city: { type: String, trim: true, default: '' },
      state: { type: String, trim: true, default: '' },
      stateCode: { type: String, trim: true, default: '' },
      pincode: { type: String, trim: true, default: '' },
      country: { type: String, trim: true, default: 'India' }
    },
    gstin: { type: String, trim: true, uppercase: true, default: null },
    pan: { type: String, trim: true, uppercase: true, default: null },
    email: { type: String, trim: true, lowercase: true, default: config.email.supportEmail || 'support@email.ravi.com' },
    phone: { type: String, trim: true, default: '' },
    website: { type: String, trim: true, default: config.urls.client || '' },
    termsAndConditions: {
      type: String,
      trim: true,
      default: 'Goods once sold will be accepted for return only under applicable return policy terms. Subject to local jurisdiction.'
    },
    returnPolicy: {
      type: String,
      trim: true,
      default: 'Eligible items may be returned within 7 days of delivery in original unused packaging with tags intact.'
    },
    defaultReturnWindowDays: {
      type: Number,
      default: 7,
      min: 0,
      max: 90
    },
    promotionalWalletMaxSharePercent: {
      type: Number,
      default: 20,
      min: 0,
      max: 100
    },
    promotionalWalletExpiryDays: {
      type: Number,
      default: 90,
      min: 1,
      max: 3650
    },
    authorizedSignatory: { type: String, trim: true, default: 'Authorized Signatory' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
);

module.exports = mongoose.model('PlatformSettings', platformSettingsSchema);
