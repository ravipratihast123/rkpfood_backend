/**
 * @file Seed Subscription Plans
 * Run: node src/utils/seedPlans.js
 *
 * Upserts 5 plans: FREE, STARTER, BUSINESS, PRO, ENTERPRISE.
 * All prices in paise (₹1 = 100 paise). -1 = unlimited.
 */
'use strict';

require('dotenv').config();
const mongoose = require('mongoose');
const config = require('../config');
const { SubscriptionPlan } = require('../models');

const plans = [
  {
    name: 'Free',
    slug: 'free',
    tier: 'free',
    price: 0,
    billingCycle: 'monthly',
    trialDays: 0,
    isActive: true,
    isDefault: true,
    sortOrder: 1,
    features: {
      productLimit: 10,
      monthlyOrderLimit: 50,
      staffLimit: 1,
      storageLimitMB: 500,
      imagesPerProduct: 5,
      couponLimit: 2,
      analyticsAccess: false,
      prioritySupport: false,
      customDomain: false,
      bulkUpload: false,
      apiAccess: false,
      whiteLabeling: false,
    },
    description: 'Get started with up to 10 products. Perfect for trying out the platform.',
    highlights: [
      'Up to 10 products',
      '50 orders/month',
      '500 MB storage',
      'Basic support',
    ],
  },
  {
    name: 'Starter',
    slug: 'starter',
    tier: 'starter',
    price: 49900, // ₹499
    billingCycle: 'monthly',
    trialDays: 14,
    isActive: true,
    isDefault: false,
    sortOrder: 2,
    features: {
      productLimit: 50,
      monthlyOrderLimit: 500,
      staffLimit: 2,
      storageLimitMB: 2048,
      imagesPerProduct: 8,
      couponLimit: 10,
      analyticsAccess: false,
      prioritySupport: false,
      customDomain: false,
      bulkUpload: true,
      apiAccess: false,
      whiteLabeling: false,
    },
    description: 'Ideal for small businesses growing their online presence.',
    highlights: [
      'Up to 50 products',
      '500 orders/month',
      '2 GB storage',
      '14-day free trial',
      'Bulk upload',
    ],
  },
  {
    name: 'Business',
    slug: 'business',
    tier: 'business',
    price: 99900, // ₹999
    billingCycle: 'monthly',
    trialDays: 14,
    isActive: true,
    isDefault: false,
    sortOrder: 3,
    features: {
      productLimit: 250,
      monthlyOrderLimit: 2000,
      staffLimit: 5,
      storageLimitMB: 10240,
      imagesPerProduct: 10,
      couponLimit: 50,
      analyticsAccess: true,
      prioritySupport: false,
      customDomain: true,
      bulkUpload: true,
      apiAccess: true,
      whiteLabeling: false,
    },
    description: 'For established businesses needing analytics and custom domains.',
    highlights: [
      'Up to 250 products',
      '2,000 orders/month',
      '10 GB storage',
      'Analytics dashboard',
      'Custom domain',
      'API access',
    ],
  },
  {
    name: 'Pro',
    slug: 'pro',
    tier: 'pro',
    price: 199900, // ₹1999
    billingCycle: 'monthly',
    trialDays: 14,
    isActive: true,
    isDefault: false,
    sortOrder: 4,
    features: {
      productLimit: 1000,
      monthlyOrderLimit: 10000,
      staffLimit: 10,
      storageLimitMB: 51200,
      imagesPerProduct: 15,
      couponLimit: -1, // unlimited
      analyticsAccess: true,
      prioritySupport: true,
      customDomain: true,
      bulkUpload: true,
      apiAccess: true,
      whiteLabeling: true,
    },
    description: 'Full-featured plan for high-volume sellers.',
    highlights: [
      'Up to 1,000 products',
      '10,000 orders/month',
      '50 GB storage',
      'Unlimited coupons',
      'Priority support',
      'White labeling',
    ],
  },
  {
    name: 'Enterprise',
    slug: 'enterprise',
    tier: 'enterprise',
    price: 0, // custom pricing
    billingCycle: 'monthly',
    trialDays: 0,
    isActive: true,
    isDefault: false,
    sortOrder: 5,
    features: {
      productLimit: -1,
      monthlyOrderLimit: -1,
      staffLimit: -1,
      storageLimitMB: -1,
      imagesPerProduct: -1,
      couponLimit: -1,
      analyticsAccess: true,
      prioritySupport: true,
      customDomain: true,
      bulkUpload: true,
      apiAccess: true,
      whiteLabeling: true,
    },
    description: 'Custom plan for large enterprises. Contact sales for pricing.',
    highlights: [
      'Unlimited products',
      'Unlimited orders',
      'Unlimited storage',
      'Dedicated account manager',
      'SLA guarantee',
      'Custom integrations',
    ],
  },
];

async function seedPlans() {
  try {
    await mongoose.connect(config.mongo.uri, config.mongo.options);
    console.log('✅ Connected to MongoDB');

    for (const planData of plans) {
      const result = await SubscriptionPlan.findOneAndUpdate(
        { slug: planData.slug },
        { $set: planData },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
      console.log(`✅ Upserted plan: ${result.name} (${result.slug}) — ₹${(result.price / 100).toFixed(2)}`);
    }

    console.log('\n🎉 All subscription plans seeded successfully!');
    process.exit(0);
  } catch (error) {
    console.error('❌ Seed failed:', error.message);
    process.exit(1);
  }
}

seedPlans();
