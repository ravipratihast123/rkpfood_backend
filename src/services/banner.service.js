/**
 * @file Banner Service
 */
const mongoose = require('mongoose');
const { Banner } = require('../models');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const uploadService = require('./upload.service');
const { calculatePagination } = require('../utils/pagination');

const PLACEMENTS = [
  'home_carousel',
  'category',
  'promotion',
  'flash_sale',
  'festival',
  'brand_promotion',
  'product_category'
];

// Legacy type/position mapping, kept so old payloads and clients keep working.
const PLACEMENT_LEGACY = {
  home_carousel: { type: 'home', position: 'top' },
  category: { type: 'category', position: 'top' },
  promotion: { type: 'promotion', position: 'middle' },
  flash_sale: { type: 'flash_sale', position: 'middle' },
  festival: { type: 'seasonal', position: 'middle' },
  brand_promotion: { type: 'promotion', position: 'bottom' },
  product_category: { type: 'category', position: 'middle' }
};

const TYPE_TO_PLACEMENT = {
  home: 'home_carousel',
  category: 'category',
  promotion: 'promotion',
  flash_sale: 'flash_sale',
  seasonal: 'festival'
};

const assertId = (id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw ApiError.badRequest('Invalid banner id');
  }
};

const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const cleanText = (value) => {
  if (value === undefined || value === null) return value;
  // Strip control characters; keep plain text only.
  return String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
};

const isPublishedCondition = () => ({
  $or: [{ status: 'published' }, { status: { $exists: false }, isActive: true }]
});

/**
 * Adds computed and backward-compatible fields to a plain banner object.
 */
const decorate = (doc) => {
  if (!doc) return doc;
  const banner = { ...doc };
  banner._id = banner._id;
  if (!banner.placement) {
    banner.placement = TYPE_TO_PLACEMENT[banner.type] || 'home_carousel';
  }
  if (!banner.status) {
    banner.status = banner.isActive === false ? 'unpublished' : 'published';
  }
  if (banner.priority === undefined || banner.priority === null) {
    banner.priority = banner.sortOrder || 0;
  }
  if (banner.externalUrl === undefined) banner.externalUrl = banner.link || null;
  if (banner.link === undefined) banner.link = banner.externalUrl || null;
  banner.imageUrl = banner.image && banner.image.secureUrl ? banner.image.secureUrl : '';
  banner.mobileImageUrl =
    banner.mobileImage && banner.mobileImage.secureUrl ? banner.mobileImage.secureUrl : '';
  banner.startAt = banner.startDate || null;
  banner.endAt = banner.endDate || null;
  banner.gallery = Array.isArray(banner.gallery) ? banner.gallery : [];
  return banner;
};

/**
 * Normalizes incoming API payload to schema fields and keeps legacy mirrors in sync.
 */
const normalizePayload = (data, { isCreate = false } = {}) => {
  const payload = {};

  const textFields = ['title', 'subtitle', 'description', 'ctaText'];
  textFields.forEach((field) => {
    if (data[field] !== undefined) payload[field] = cleanText(data[field]) ?? '';
  });

  if (data.image !== undefined) payload.image = data.image;
  if (data.mobileImage !== undefined) {
    const m = data.mobileImage;
    payload.mobileImage = m && m.publicId && m.secureUrl ? { publicId: m.publicId, secureUrl: m.secureUrl } : null;
  }
  if (data.gallery !== undefined) {
    payload.gallery = Array.isArray(data.gallery)
      ? data.gallery.filter((g) => g && g.publicId && g.secureUrl)
      : [];
  }

  // Placement / legacy type + position
  if (data.placement !== undefined) {
    if (!PLACEMENTS.includes(data.placement)) throw ApiError.badRequest('Invalid banner placement');
    payload.placement = data.placement;
    const legacy = PLACEMENT_LEGACY[data.placement];
    payload.type = legacy.type;
    payload.position = legacy.position;
  } else if (data.type !== undefined || data.position !== undefined) {
    if (data.type !== undefined) {
      payload.type = data.type;
      payload.placement = TYPE_TO_PLACEMENT[data.type] || 'home_carousel';
      payload.position = data.position || (PLACEMENT_LEGACY[payload.placement] || {}).position || 'top';
    }
    if (data.position !== undefined && data.type === undefined) {
      payload.position = data.position;
    }
  } else if (isCreate) {
    payload.placement = 'home_carousel';
    payload.type = 'home';
    payload.position = 'top';
  }

  // Target
  let targetType = data.targetType;
  if (targetType !== undefined) {
    payload.targetType = targetType;
    if (targetType === 'none' || !targetType) {
      payload.targetId = null;
    }
  }
  if (data.targetId !== undefined) {
    const raw = data.targetId;
    if (raw === null || raw === '') {
      payload.targetId = null;
    } else {
      assertId(raw);
      payload.targetId = raw;
    }
  }
  if (targetType && targetType !== 'none' && targetType !== 'external') {
    payload.targetType = targetType;
  } else if (targetType === 'external') {
    payload.targetType = 'external';
    payload.targetId = null;
  }

  // External URL / legacy link
  if (data.externalUrl !== undefined || data.link !== undefined) {
    const raw = data.externalUrl !== undefined ? data.externalUrl : data.link;
    const url = raw === null || raw === '' ? null : cleanText(raw);
    payload.externalUrl = url;
    payload.link = url;
  }

  // Priority / legacy sortOrder
  if (data.priority !== undefined) {
    payload.priority = data.priority;
    payload.sortOrder = data.priority;
  } else if (data.sortOrder !== undefined) {
    payload.priority = data.sortOrder;
    payload.sortOrder = data.sortOrder;
  } else if (isCreate) {
    payload.priority = 0;
    payload.sortOrder = 0;
  }

  // Status / legacy isActive
  if (data.status !== undefined) {
    payload.status = data.status;
    payload.isActive = data.status === 'published';
  } else if (data.isActive !== undefined) {
    payload.isActive = data.isActive;
    payload.status = data.isActive ? 'published' : 'unpublished';
  } else if (isCreate) {
    payload.status = 'published';
    payload.isActive = true;
  }

  // Dates (startAt/endAt aliases)
  const startRaw = data.startDate !== undefined ? data.startDate : data.startAt;
  const endRaw = data.endDate !== undefined ? data.endDate : data.endAt;
  if (startRaw !== undefined) payload.startDate = startRaw === '' || startRaw === null ? null : new Date(startRaw);
  if (endRaw !== undefined) payload.endDate = endRaw === '' || endRaw === null ? null : new Date(endRaw);

  return payload;
};

const collectAssetIds = (banner) => {
  const ids = [];
  if (banner?.image?.publicId) ids.push(banner.image.publicId);
  if (banner?.mobileImage?.publicId) ids.push(banner.mobileImage.publicId);
  if (Array.isArray(banner?.gallery)) {
    banner.gallery.forEach((g) => {
      if (g?.publicId) ids.push(g.publicId);
    });
  }
  return ids.filter(Boolean);
};

const safeDeleteAssets = async (publicIds) => {
  for (const publicId of publicIds) {
    try {
      await uploadService.deleteImage(publicId);
    } catch (error) {
      logger.error(`Banner: failed to delete Cloudinary asset ${publicId}: ${error.message}`);
    }
  }
};

const buildAdminQuery = (filters = {}) => {
  const now = new Date();
  const conditions = [];

  if (filters.search) {
    const rx = new RegExp(escapeRegex(filters.search), 'i');
    conditions.push({ $or: [{ title: rx }, { subtitle: rx }, { description: rx }, { ctaText: rx }] });
  }
  if (filters.placement) {
    conditions.push({ placement: filters.placement });
  }

  switch (filters.status) {
    case 'draft':
      conditions.push({ status: 'draft' });
      break;
    case 'published':
      conditions.push(isPublishedCondition());
      break;
    case 'unpublished':
      conditions.push({
        $or: [{ status: 'unpublished' }, { status: { $exists: false }, isActive: false }]
      });
      break;
    case 'active':
      conditions.push(
        isPublishedCondition(),
        { isActive: true },
        { $or: [{ startDate: null }, { startDate: { $lte: now } }] },
        { $or: [{ endDate: null }, { endDate: { $gte: now } }] }
      );
      break;
    case 'inactive':
      conditions.push({
        $or: [{ status: 'unpublished' }, { isActive: false }]
      });
      break;
    case 'scheduled':
      conditions.push(isPublishedCondition(), { isActive: true }, { startDate: { $gt: now } });
      break;
    case 'expired':
      conditions.push(isPublishedCondition(), { endDate: { $lt: now } });
      break;
    default:
      break;
  }

  return conditions.length ? { $and: conditions } : {};
};

const listAdmin = async (query = {}) => {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.max(1, Math.min(100, parseInt(query.limit, 10) || 10));
  const sortBy = ['createdAt', 'updatedAt', 'priority', 'title', 'startDate', 'endDate'].includes(query.sortBy)
    ? query.sortBy
    : 'createdAt';
  const sortOrder = query.sortOrder === 'asc' ? 1 : -1;

  const where = buildAdminQuery(query);
  const [docs, total] = await Promise.all([
    Banner.find(where)
      .sort({ [sortBy]: sortOrder, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Banner.countDocuments(where)
  ]);

  return {
    items: docs.map(decorate),
    pagination: calculatePagination(page, limit, total)
  };
};

const getStats = async () => {
  const now = new Date();
  const published = isPublishedCondition();
  const [total, active, inactive, scheduled, expired, draft] = await Promise.all([
    Banner.countDocuments({}),
    Banner.countDocuments({
      $and: [
        published,
        { isActive: true },
        { $or: [{ startDate: null }, { startDate: { $lte: now } }] },
        { $or: [{ endDate: null }, { endDate: { $gte: now } }] }
      ]
    }),
    Banner.countDocuments({
      $or: [{ status: 'unpublished' }, { isActive: false }]
    }),
    Banner.countDocuments({ $and: [published, { isActive: true }, { startDate: { $gt: now } }] }),
    Banner.countDocuments({ $and: [published, { endDate: { $lt: now } }] }),
    Banner.countDocuments({ status: 'draft' })
  ]);
  return { total, active, inactive, scheduled, expired, draft };
};

const getBannerById = async (id) => {
  assertId(id);
  const banner = await Banner.findById(id).lean();
  if (!banner) throw ApiError.notFound('Banner not found');
  return decorate(banner);
};

/** Public: only published, active banners inside their start/end window with a valid image. */
const getActiveBanners = async (filters = {}) => {
  const now = new Date();
  const conditions = [
    isPublishedCondition(),
    { isActive: true },
    { $or: [{ startDate: null }, { startDate: { $lte: now } }] },
    { $or: [{ endDate: null }, { endDate: { $gte: now } }] }
  ];

  if (filters.placement) {
    conditions.push({ placement: filters.placement });
  } else if (filters.type) {
    // Legacy query (?type=home&position=top) still supported.
    const mapped = TYPE_TO_PLACEMENT[filters.type];
    if (mapped) conditions.push({ placement: mapped });
    else conditions.push({ type: filters.type });
    if (filters.position) conditions.push({ position: filters.position });
  }

  const limit = Math.max(1, Math.min(50, parseInt(filters.limit, 10) || 20));
  const docs = await Banner.find({ $and: conditions })
    .sort({ priority: -1, sortOrder: 1, createdAt: -1 })
    .limit(limit)
    .lean();

  return docs
    .map(decorate)
    .filter(
      (b) =>
        typeof b.imageUrl === 'string' &&
        /^https?:\/\//i.test(b.imageUrl) &&
        b.title
    );
};

const getPublicBannerById = async (id) => {
  assertId(id);
  const now = new Date();
  const banner = await Banner.findOne({
    _id: id,
    $and: [
      isPublishedCondition(),
      { isActive: true },
      { $or: [{ startDate: null }, { startDate: { $lte: now } }] },
      { $or: [{ endDate: null }, { endDate: { $gte: now } }] }
    ]
  }).lean();
  if (!banner) throw ApiError.notFound('Banner not found');
  const result = decorate(banner);
  if (!/^https?:\/\//i.test(result.imageUrl || '')) throw ApiError.notFound('Banner not found');
  return result;
};

const createBanner = async (data, actorId = null) => {
  const payload = normalizePayload(data, { isCreate: true });
  const banner = await Banner.create({ ...payload, createdBy: actorId, updatedBy: actorId });
  return decorate(banner.toObject());
};

const updateBanner = async (id, data, actorId = null) => {
  assertId(id);
  const banner = await Banner.findById(id);
  if (!banner) throw ApiError.notFound('Banner not found');

  const payload = normalizePayload(data, { isCreate: false });
  if (payload.mobileImage === null && data.mobileImage === null) payload.mobileImage = null;

  // Validate date range against the merged result.
  const nextStart = payload.startDate !== undefined ? payload.startDate : banner.startDate;
  const nextEnd = payload.endDate !== undefined ? payload.endDate : banner.endDate;
  if (nextStart && nextEnd && new Date(nextEnd) < new Date(nextStart)) {
    throw ApiError.badRequest('endDate must be after startDate');
  }

  const oldAssets = collectAssetIds(banner.toObject());
  if (actorId) payload.updatedBy = actorId;

  Object.assign(banner, payload);
  await banner.save();

  // Delete replaced Cloudinary assets only after the new data is saved.
  const newAssets = new Set(collectAssetIds(banner.toObject()));
  const obsolete = oldAssets.filter((pid) => !newAssets.has(pid));
  if (obsolete.length) await safeDeleteAssets(obsolete);

  return decorate(banner.toObject());
};

const publishBanner = async (id, actorId = null) => {
  assertId(id);
  const banner = await Banner.findById(id);
  if (!banner) throw ApiError.notFound('Banner not found');
  banner.status = 'published';
  banner.isActive = true;
  if (actorId) banner.updatedBy = actorId;
  await banner.save();
  return decorate(banner.toObject());
};

const unpublishBanner = async (id, actorId = null) => {
  assertId(id);
  const banner = await Banner.findById(id);
  if (!banner) throw ApiError.notFound('Banner not found');
  banner.status = 'unpublished';
  banner.isActive = false;
  if (actorId) banner.updatedBy = actorId;
  await banner.save();
  return decorate(banner.toObject());
};

const updatePriority = async (id, priority, actorId = null) => {
  assertId(id);
  const value = Number(priority);
  if (!Number.isInteger(value) || value < 0 || value > 9999) {
    throw ApiError.badRequest('Priority must be an integer between 0 and 9999');
  }
  const banner = await Banner.findById(id);
  if (!banner) throw ApiError.notFound('Banner not found');
  banner.priority = value;
  banner.sortOrder = value;
  if (actorId) banner.updatedBy = actorId;
  await banner.save();
  return decorate(banner.toObject());
};

const deleteBanner = async (id) => {
  assertId(id);
  const banner = await Banner.findById(id);
  if (!banner) throw ApiError.notFound('Banner not found');
  const assets = collectAssetIds(banner.toObject());
  await banner.deleteOne();
  // Delete Cloudinary assets only after the database record is gone.
  if (assets.length) await safeDeleteAssets(assets);
  return { _id: id };
};

module.exports = {
  listAdmin,
  getStats,
  getBannerById,
  getPublicBannerById,
  getActiveBanners,
  createBanner,
  updateBanner,
  publishBanner,
  unpublishBanner,
  updatePriority,
  deleteBanner,
  decorate,
  PLACEMENTS
};
