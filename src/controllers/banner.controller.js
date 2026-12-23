/**
 * @file Banner Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const ApiError = require('../utils/apiError');
const bannerService = require('../services/banner.service');
const adminService = require('../services/admin.service');
const uploadService = require('../services/upload.service');
const { emitToCatalog } = require('../sockets');

const PLACEMENTS = [
  'home_carousel',
  'category',
  'promotion',
  'flash_sale',
  'festival',
  'brand_promotion',
  'product_category'
];

const bannerUploadTransformation = {
  desktop: [{ width: 1920, height: 1080, crop: 'limit', quality: 'auto:good', fetch_format: 'auto' }],
  mobile: [{ width: 1080, height: 1350, crop: 'limit', quality: 'auto:good', fetch_format: 'auto' }]
};

const notifyBannersChanged = (action, id) => {
  try {
    emitToCatalog('banner:changed', { action, id: String(id || '') });
  } catch (_) {
    // Socket.IO may not be initialised in tests; banner changes still persisted.
  }
};

const writeAudit = async (req, action, entityId) => {
  try {
    await adminService.createAuditLog({
      actorId: req.user._id,
      actorRole: req.user.role,
      action,
      entity: 'Banner',
      entityId,
      ip: req.ip,
      userAgent: req.get('user-agent')
    });
  } catch (_) {
    // Audit logging must not fail the banner operation.
  }
};

/** Public endpoint used by the client app. */
const getBanners = catchAsync(async (req, res) => {
  const { type, position, placement, limit } = req.query;
  const banners = await bannerService.getActiveBanners({ type, position, placement, limit });
  ApiResponse.success(res, 'Banners fetched', banners);
});

/** Public: get one eligible banner by id. */
const getPublicBanner = catchAsync(async (req, res) => {
  const banner = await bannerService.getPublicBannerById(req.params.id);
  ApiResponse.success(res, 'Banner fetched', banner);
});

const adminListBanners = catchAsync(async (req, res) => {
  const { items, pagination } = await bannerService.listAdmin(req.query);
  ApiResponse.success(res, 'Banners fetched', items, 200, pagination);
});

const adminGetBannerStats = catchAsync(async (_req, res) => {
  const stats = await bannerService.getStats();
  ApiResponse.success(res, 'Banner stats fetched', stats);
});

const adminGetBanner = catchAsync(async (req, res) => {
  const banner = await bannerService.getBannerById(req.params.id);
  ApiResponse.success(res, 'Banner fetched', banner);
});

/**
 * Upload one or more banner images to Cloudinary (folder banners/desktop or
 * banners/mobile). Validates dimensions and cleans up on failure.
 */
const adminUploadBannerImages = catchAsync(async (req, res) => {
  const files = req.files || [];
  if (!files.length) throw ApiError.badRequest('No image files provided');

  const variant = req.body.variant === 'mobile' ? 'mobile' : 'desktop';
  const folder = variant === 'mobile' ? 'banners/mobile' : 'banners/desktop';
  const transformation = bannerUploadTransformation[variant];

  const uploaded = [];
  try {
    for (const file of files) {
      const result = await uploadService.uploadImage(file, folder, { transformation });
      const { width, height } = result;
      if (!width || !height || width < 200 || height < 100 || width > 10000 || height > 10000) {
        await uploadService.deleteImage(result.publicId);
        throw ApiError.badRequest(
          `Invalid image dimensions (${width || 0}x${height || 0}). Width must be 200-10000 px and height 100-10000 px.`
        );
      }
      uploaded.push(result);
    }
  } catch (error) {
    // Clean up any assets uploaded before the failure.
    for (const item of uploaded) {
      try {
        await uploadService.deleteImage(item.publicId);
      } catch (_) {
        // best effort cleanup
      }
    }
    throw error;
  }

  ApiResponse.success(res, 'Banner image uploaded', uploaded, 201);
});

const adminCreateBanner = catchAsync(async (req, res) => {
  const banner = await bannerService.createBanner(req.body, req.user._id);
  await writeAudit(req, 'BANNER_CREATE', banner._id);
  notifyBannersChanged('created', banner._id);
  ApiResponse.success(res, 'Banner created', banner, 201);
});

const adminUpdateBanner = catchAsync(async (req, res) => {
  const banner = await bannerService.updateBanner(req.params.id, req.body, req.user._id);
  await writeAudit(req, 'BANNER_UPDATE', banner._id);
  notifyBannersChanged('updated', banner._id);
  ApiResponse.success(res, 'Banner updated', banner);
});

const adminPublishBanner = catchAsync(async (req, res) => {
  const banner = await bannerService.publishBanner(req.params.id, req.user._id);
  await writeAudit(req, 'BANNER_PUBLISH', banner._id);
  notifyBannersChanged('published', banner._id);
  ApiResponse.success(res, 'Banner published', banner);
});

const adminUnpublishBanner = catchAsync(async (req, res) => {
  const banner = await bannerService.unpublishBanner(req.params.id, req.user._id);
  await writeAudit(req, 'BANNER_UNPUBLISH', banner._id);
  notifyBannersChanged('unpublished', banner._id);
  ApiResponse.success(res, 'Banner unpublished', banner);
});

const adminUpdateBannerPriority = catchAsync(async (req, res) => {
  const banner = await bannerService.updatePriority(req.params.id, req.body.priority, req.user._id);
  await writeAudit(req, 'BANNER_PRIORITY', banner._id);
  notifyBannersChanged('priority', banner._id);
  ApiResponse.success(res, 'Banner priority updated', banner);
});

const adminDeleteBanner = catchAsync(async (req, res) => {
  const result = await bannerService.deleteBanner(req.params.id);
  await writeAudit(req, 'BANNER_DELETE', result._id);
  notifyBannersChanged('deleted', result._id);
  ApiResponse.success(res, 'Banner deleted', result);
});

module.exports = {
  getBanners,
  getPublicBanner,
  adminListBanners,
  adminGetBannerStats,
  adminGetBanner,
  adminUploadBannerImages,
  adminCreateBanner,
  adminUpdateBanner,
  adminPublishBanner,
  adminUnpublishBanner,
  adminUpdateBannerPriority,
  adminDeleteBanner,
  PLACEMENTS
};
