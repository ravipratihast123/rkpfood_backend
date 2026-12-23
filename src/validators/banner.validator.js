/**
 * @file Banner Validator
 */
const Joi = require('joi');
const { mongoId } = require('./common.validator');

const PLACEMENTS = [
  'home_carousel',
  'category',
  'promotion',
  'flash_sale',
  'festival',
  'brand_promotion',
  'product_category'
];

const TARGET_TYPES = ['none', 'category', 'product', 'brand', 'seller', 'external'];

const httpUrl = Joi.string().trim().uri({ scheme: ['http', 'https'] });

const imageSchema = Joi.object({
  publicId: Joi.string().trim().required(),
  secureUrl: httpUrl.required()
});

const optionalImageSchema = Joi.object({
  publicId: Joi.string().trim().allow('', null),
  secureUrl: httpUrl.allow('', null)
}).allow(null);

const bannerFields = {
  title: Joi.string().trim().min(2).max(200),
  subtitle: Joi.string().trim().max(200).allow('', null),
  description: Joi.string().trim().max(1000).allow('', null),
  image: imageSchema,
  mobileImage: optionalImageSchema,
  gallery: Joi.array().items(imageSchema).max(8),
  link: httpUrl.allow('', null),
  externalUrl: httpUrl.allow('', null),
  ctaText: Joi.string().trim().max(60).allow('', null),
  placement: Joi.string().valid(...PLACEMENTS),
  type: Joi.string().valid('home', 'category', 'promotion', 'seasonal', 'flash_sale'),
  position: Joi.string().valid('top', 'middle', 'bottom', 'sidebar'),
  targetType: Joi.string().valid(...TARGET_TYPES),
  targetId: Joi.string().trim().allow('', null),
  priority: Joi.number().integer().min(0).max(9999),
  status: Joi.string().valid('draft', 'published', 'unpublished'),
  isActive: Joi.boolean(),
  startDate: Joi.date().iso().allow(null, ''),
  endDate: Joi.date().iso().allow(null, ''),
  startAt: Joi.date().iso().allow(null, ''),
  endAt: Joi.date().iso().allow(null, ''),
  sortOrder: Joi.number().integer().min(0)
};

const targetRule = (value, helpers) => {
  const { targetType, targetId, externalUrl, link } = value;
  if (!targetType || targetType === 'none') return value;
  if (targetType === 'external') {
    if (!externalUrl && !link) {
      return helpers.message('externalUrl is required when targetType is external');
    }
    return value;
  }
  if (!targetId || !/^[0-9a-fA-F]{24}$/.test(String(targetId))) {
    return helpers.message(`A valid targetId is required when targetType is ${targetType}`);
  }
  return value;
};

const dateRule = (value, helpers) => {
  const start = value.startDate || value.startAt;
  const end = value.endDate || value.endAt;
  if (start && end && new Date(end) < new Date(start)) {
    return helpers.message('endDate must be after startDate');
  }
  return value;
};

const createBanner = Joi.object({
  ...bannerFields,
  title: bannerFields.title.required(),
  image: bannerFields.image.required()
})
  .custom(targetRule)
  .custom(dateRule);

const updateBanner = Joi.object(bannerFields)
  .min(1)
  .messages({ 'object.min': 'At least one field is required to update' })
  .custom(targetRule)
  .custom(dateRule);

const updatePriority = Joi.object({
  priority: bannerFields.priority.required()
});

const listQuery = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(10),
  search: Joi.string().trim().max(100).allow(''),
  status: Joi.string().valid('draft', 'published', 'unpublished', 'active', 'inactive', 'scheduled', 'expired').allow(''),
  placement: Joi.string().valid(...PLACEMENTS).allow(''),
  sortBy: Joi.string().valid('createdAt', 'updatedAt', 'priority', 'title', 'startDate', 'endDate').default('createdAt'),
  sortOrder: Joi.string().valid('asc', 'desc').default('desc')
}).unknown(true);

module.exports = {
  createBanner,
  updateBanner,
  updatePriority,
  listQuery,
  PLACEMENTS,
  TARGET_TYPES
};
