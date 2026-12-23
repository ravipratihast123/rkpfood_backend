/**
 * @file Database Seeder
 * Run: node src/utils/seeder.js [--clear]
 *
 * Seeds:
 *  1. Subscription plans (delegates to seedPlans logic)
 *  2. Super-admin user
 *  3. Sample categories & brands
 *
 * Pass --clear to drop all collections first (DESTRUCTIVE).
 */
'use strict';

require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const config = require('../config');
const {
  User,
  SubscriptionPlan,
  Category,
  Brand,
} = require('../models');

// ——— Data ———

const categories = [
  { name: 'Electronics', slug: 'electronics', image: { url: '', publicId: '' }, isActive: true, sortOrder: 1, description: 'Phones, laptops, gadgets and more' },
  { name: 'Fashion', slug: 'fashion', image: { url: '', publicId: '' }, isActive: true, sortOrder: 2, description: 'Clothing, footwear and accessories' },
  { name: 'Home & Kitchen', slug: 'home-kitchen', image: { url: '', publicId: '' }, isActive: true, sortOrder: 3, description: 'Furniture, appliances, cookware' },
  { name: 'Books', slug: 'books', image: { url: '', publicId: '' }, isActive: true, sortOrder: 4, description: 'Fiction, non-fiction, academic' },
  { name: 'Health & Beauty', slug: 'health-beauty', image: { url: '', publicId: '' }, isActive: true, sortOrder: 5, description: 'Personal care, wellness, makeup' },
  { name: 'Sports & Outdoors', slug: 'sports-outdoors', image: { url: '', publicId: '' }, isActive: true, sortOrder: 6, description: 'Fitness, camping, sports gear' },
  { name: 'Toys & Games', slug: 'toys-games', image: { url: '', publicId: '' }, isActive: true, sortOrder: 7, description: 'For kids and adults' },
  { name: 'Groceries', slug: 'groceries', image: { url: '', publicId: '' }, isActive: true, sortOrder: 8, description: 'Daily essentials, snacks, beverages' },
];

const brands = [
  { name: 'Apple', slug: 'apple', logo: { url: '', publicId: '' }, isActive: true },
  { name: 'Samsung', slug: 'samsung', logo: { url: '', publicId: '' }, isActive: true },
  { name: 'Nike', slug: 'nike', logo: { url: '', publicId: '' }, isActive: true },
  { name: 'Adidas', slug: 'adidas', logo: { url: '', publicId: '' }, isActive: true },
  { name: 'Sony', slug: 'sony', logo: { url: '', publicId: '' }, isActive: true },
  { name: 'LG', slug: 'lg', logo: { url: '', publicId: '' }, isActive: true },
  { name: 'Boat', slug: 'boat', logo: { url: '', publicId: '' }, isActive: true },
  { name: 'Puma', slug: 'puma', logo: { url: '', publicId: '' }, isActive: true },
];

// ——— Helpers ———

async function clearDatabase() {
  const collections = Object.keys(mongoose.connection.collections);
  for (const name of collections) {
    await mongoose.connection.collections[name].deleteMany({});
  }
  console.log('🗑️  All collections cleared.');
}

async function seedSuperAdmin() {
  const existing = await User.findOne({ email: 'admin@ecommerce.com' });
  if (existing) {
    console.log('⏩ Super-admin already exists, skipping.');
    return existing;
  }
  const hashedPassword = await bcrypt.hash('Admin@123456', 12);
  const admin = await User.create({
    name: 'Super Admin',
    email: 'admin@ecommerce.com',
    phone: '+919999999999',
    password: hashedPassword,
    role: 'super_admin',
    isEmailVerified: true,
    isPhoneVerified: true,
    isActive: true,
    avatar: { url: '', publicId: '' },
  });
  console.log('✅ Super-admin created: admin@ecommerce.com / Admin@123456');
  return admin;
}

async function seedPlans() {
  // Reuse the seedPlans data inline so we don't start a separate process
  const plans = [
    { name: 'Free', slug: 'free', tier: 'free', price: 0, billingCycle: 'monthly', trialDays: 0, isActive: true, isDefault: true, sortOrder: 1,
      features: { productLimit: 10, monthlyOrderLimit: 50, staffLimit: 1, storageLimitMB: 500, imagesPerProduct: 5, couponLimit: 2, analyticsAccess: false, prioritySupport: false, customDomain: false, bulkUpload: false, apiAccess: false, whiteLabeling: false },
      description: 'Free plan', highlights: ['Up to 10 products', '50 orders/month'] },
    { name: 'Starter', slug: 'starter', tier: 'starter', price: 49900, billingCycle: 'monthly', trialDays: 14, isActive: true, isDefault: false, sortOrder: 2,
      features: { productLimit: 50, monthlyOrderLimit: 500, staffLimit: 2, storageLimitMB: 2048, imagesPerProduct: 8, couponLimit: 10, analyticsAccess: false, prioritySupport: false, customDomain: false, bulkUpload: true, apiAccess: false, whiteLabeling: false },
      description: 'Starter plan', highlights: ['Up to 50 products'] },
    { name: 'Business', slug: 'business', tier: 'business', price: 99900, billingCycle: 'monthly', trialDays: 14, isActive: true, isDefault: false, sortOrder: 3,
      features: { productLimit: 250, monthlyOrderLimit: 2000, staffLimit: 5, storageLimitMB: 10240, imagesPerProduct: 10, couponLimit: 50, analyticsAccess: true, prioritySupport: false, customDomain: true, bulkUpload: true, apiAccess: true, whiteLabeling: false },
      description: 'Business plan', highlights: ['Up to 250 products'] },
    { name: 'Pro', slug: 'pro', tier: 'pro', price: 199900, billingCycle: 'monthly', trialDays: 14, isActive: true, isDefault: false, sortOrder: 4,
      features: { productLimit: 1000, monthlyOrderLimit: 10000, staffLimit: 10, storageLimitMB: 51200, imagesPerProduct: 15, couponLimit: -1, analyticsAccess: true, prioritySupport: true, customDomain: true, bulkUpload: true, apiAccess: true, whiteLabeling: true },
      description: 'Pro plan', highlights: ['Up to 1000 products'] },
    { name: 'Enterprise', slug: 'enterprise', tier: 'enterprise', price: 0, billingCycle: 'monthly', trialDays: 0, isActive: true, isDefault: false, sortOrder: 5,
      features: { productLimit: -1, monthlyOrderLimit: -1, staffLimit: -1, storageLimitMB: -1, imagesPerProduct: -1, couponLimit: -1, analyticsAccess: true, prioritySupport: true, customDomain: true, bulkUpload: true, apiAccess: true, whiteLabeling: true },
      description: 'Enterprise plan', highlights: ['Unlimited everything'] },
  ];

  for (const p of plans) {
    await SubscriptionPlan.findOneAndUpdate(
      { slug: p.slug },
      { $set: p },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  }
  console.log('✅ Subscription plans seeded (5 plans)');
}

async function seedCategories() {
  for (const cat of categories) {
    await Category.findOneAndUpdate(
      { slug: cat.slug },
      { $set: cat },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  }
  console.log(`✅ Categories seeded (${categories.length})`);
}

async function seedBrands() {
  for (const brand of brands) {
    await Brand.findOneAndUpdate(
      { slug: brand.slug },
      { $set: brand },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  }
  console.log(`✅ Brands seeded (${brands.length})`);
}

// ——— Main ———

async function main() {
  try {
    await mongoose.connect(config.mongo.uri, config.mongo.options);
    console.log('✅ Connected to MongoDB');

    const shouldClear = process.argv.includes('--clear');
    if (shouldClear) {
      await clearDatabase();
    }

    await seedSuperAdmin();
    await seedPlans();
    await seedCategories();
    await seedBrands();

    console.log('\n🎉 Database seeded successfully!');
    process.exit(0);
  } catch (error) {
    console.error('❌ Seeding failed:', error.message);
    console.error(error.stack);
    process.exit(1);
  }
}

main();
