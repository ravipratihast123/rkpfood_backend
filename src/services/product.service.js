/**
 * @file Product Service
 * @description CRUD operations for products with search, filtering, and seller validation
 */

const { Product, Category, Subcategory, Brand, Seller, Notification, PriceHistory } = require('../models');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');
const uploadService = require('./upload.service');
const categoryAttributeService = require('./categoryAttribute.service');
const stockAlertService = require('./stockAlert.service');
const { cacheDel } = require('../config/redis');
const {
  emitToUser,
  emitToSellers,
  emitToAdmins,
  emitToCatalog,
  getIO
} = require('../sockets');

const PUBLIC_PRODUCT_STATUSES = ['active', 'out_of_stock'];

const normalizeImages = (images) => {
  if (!Array.isArray(images)) return images;
  return images.map((img, idx) => {
    if (typeof img === 'string') {
      return { publicId: `img_${Date.now()}_${idx}`, secureUrl: img, isPrimary: idx === 0, sortOrder: idx };
    }
    return {
      publicId: img.publicId || `img_${Date.now()}_${idx}`,
      secureUrl: img.secureUrl || img.url || '',
      isPrimary: img.isPrimary !== undefined ? img.isPrimary : (img.isMain !== undefined ? img.isMain : idx === 0),
      sortOrder: img.sortOrder || idx
    };
  });
};

const isPubliclyVisible = (product) =>
  product.approvalStatus === 'approved' &&
  PUBLIC_PRODUCT_STATUSES.includes(product.status) &&
  product.isDeleted !== true;

/**
 * Payload sent to storefronts. Clients must re-fetch through the API and never
 * trust product details carried by an event.
 */
const catalogEvent = (event, product, extra = {}) => ({
  event,
  productId: String(product._id),
  categoryId: product.category ? String(product.category) : null,
  approvalStatus: product.approvalStatus,
  status: product.status,
  ...extra
});

const emitCatalogChange = (event, product, extra = {}) => {
  emitToCatalog(event, catalogEvent(event, product, extra));
};

const canViewUnpublishedProduct = (product, viewer = {}) => {
  if (viewer.isAdminRequest) return true;
  const prodSellerId = product.seller?._id ? String(product.seller._id) : String(product.seller);
  if (viewer.sellerId && String(viewer.sellerId) === prodSellerId) return true;
  return product.approvalStatus === 'approved' &&
    PUBLIC_PRODUCT_STATUSES.includes(product.status) &&
    product.isDeleted !== true;
};

const createProduct = async (sellerId, productData) => {
  const seller = await Seller.findById(sellerId);
  if (!seller) throw ApiError.notFound('Seller not found');
  if (!seller.isActive || ['rejected', 'blocked', 'suspended'].includes(seller.approvalStatus)) {
    throw ApiError.forbidden('Seller account is rejected, blocked, or inactive');
  }

  let category = null;
  if (productData.category) {
    category = await Category.findById(productData.category);
    if (!category) throw ApiError.notFound('Category not found');
    if (category.isActive === false) throw ApiError.badRequest('Selected category is not active');
  }
  if (productData.subcategory) {
    const sub = await Subcategory.findById(productData.subcategory);
    if (!sub) throw ApiError.notFound('Subcategory not found');
    if (category && String(sub.category) !== String(category._id)) {
      throw ApiError.badRequest('Subcategory does not belong to the selected category');
    }
  }
  if (productData.brand) {
    const brand = await Brand.findById(productData.brand);
    if (!brand) throw ApiError.notFound('Brand not found');
  }

  const formattedData = { ...productData };
  if (!formattedData.name && formattedData.title) {
    formattedData.name = formattedData.title;
  }
  if (formattedData.stock === undefined && formattedData.stockQuantity !== undefined) {
    formattedData.stock = formattedData.stockQuantity;
  }
  if (Array.isArray(formattedData.images)) {
    formattedData.images = normalizeImages(formattedData.images);
  }

  // Seller input can never write snapshots directly; they are built on the server.
  delete formattedData.specifications;
  const inputAttributes = Array.isArray(productData.attributes) ? productData.attributes : [];
  const { snapshots, legacyAttributes } = await categoryAttributeService.validateAndBuildAttributeValues(
    productData.category,
    productData.subcategory || null,
    inputAttributes
  );
  formattedData.attributeValues = snapshots;
  formattedData.attributes = legacyAttributes;

  const product = await Product.create({
    ...formattedData,
    seller: sellerId,
    status: 'draft',
    approvalStatus: 'pending'
  });

  await recordPriceSnapshot(product);

  // New products are pending: notify the review queues and the owning seller
  // only. Nothing is broadcast to storefronts until an admin approves.
  try {
    const createdPayload = catalogEvent('product:created', product);
    emitToAdmins('product:created', createdPayload);
    emitToSellers('product:created', createdPayload);
  } catch (err) {
    logger.warn(`Failed to emit product:created for ${product._id}: ${err.message}`);
  }

  try {
    require('./notification.service').sendToRole(['admin', 'super_admin'], {
      title: 'New product awaiting approval',
      body: `${product.name} is waiting for approval.`,
      type: 'product_pending',
      clickAction: 'product_approval',
      data: { productId: String(product._id), event: 'product_pending', entity: 'Product', entityId: product._id, action: 'product_pending' },
      dedupeKey: `product_pending:${product._id}`
    }).catch(() => {});
  } catch (_) {}

  return product;
};

const updateProduct = async (productId, sellerId, updateData) => {
  const product = await Product.findOne({ _id: productId, seller: sellerId });
  if (!product) throw ApiError.notFound('Product not found or access denied');

  const disallowed = ['seller', 'approvalStatus', 'approvalNote', 'rating', 'reviewCount', 'totalSold', 'views', 'attributeValues', 'specifications'];
  disallowed.forEach((field) => delete updateData[field]);

  const nextCategoryId = updateData.category || product.category;
  const nextSubcategoryId = updateData.subcategory !== undefined ? updateData.subcategory : product.subcategory;

  if (updateData.category) {
    const cat = await Category.findById(updateData.category).select('_id isActive').lean();
    if (!cat) throw ApiError.notFound('Category not found');
    if (cat.isActive === false) throw ApiError.badRequest('Selected category is not active');
  }
  if (updateData.subcategory) {
    const sub = await Subcategory.findById(updateData.subcategory).select('_id category').lean();
    if (!sub) throw ApiError.notFound('Subcategory not found');
    if (String(sub.category) !== String(nextCategoryId)) {
      throw ApiError.badRequest('Subcategory does not belong to the selected category');
    }
  }

  if (Array.isArray(updateData.images)) {
    updateData.images = normalizeImages(updateData.images);
  }

  const categoryChanged = updateData.category !== undefined && String(updateData.category) !== String(product.category);
  const subcategoryChanged = updateData.subcategory !== undefined && String(updateData.subcategory || '') !== String(product.subcategory || '');
  const attributesProvided = updateData.attributes !== undefined;
  if (attributesProvided || categoryChanged || subcategoryChanged) {
    const inputAttributes = attributesProvided
      ? (Array.isArray(updateData.attributes) ? updateData.attributes : [])
      : (product.attributeValues || []).map((snap) => ({ key: snap.key, value: snap.value }));
    const { snapshots, legacyAttributes } = await categoryAttributeService.validateAndBuildAttributeValues(
      nextCategoryId,
      nextSubcategoryId || null,
      inputAttributes
    );
    updateData.attributeValues = snapshots;
    updateData.attributes = legacyAttributes;
  }

  const previousStock = product.stock;
  const previousPrice = product.price;
  const previousCompareAt = product.compareAtPrice;
  Object.assign(product, updateData);
  await product.save();

  if (product.price !== previousPrice || product.compareAtPrice !== previousCompareAt) {
    await recordPriceSnapshot(product);
  }

  // Stock returned: notify everyone waiting for this product.
  if (previousStock <= 0 && product.stock > 0) {
    try {
      await stockAlertService.notifyBackInStock(product._id);
    } catch (err) {
      logger.warn(`Failed to notify back in stock for ${product._id}: ${err.message}`);
    }
  }

  try {
    const stockChanged = previousStock !== product.stock;
    if (isPubliclyVisible(product)) {
      emitCatalogChange('product:updated', product);
      if (stockChanged) {
        emitCatalogChange('product:stock_updated', product, {
          stock: product.stock
        });
      }
    } else {
      // Unpublished edits still matter to the seller's own listing and, when
      // the product drops out of the public catalogue, to storefronts.
      emitCatalogChange('product:updated', product);
    }
    emitToAdmins('product:updated', catalogEvent('product:updated', product));
  } catch (err) {
    logger.warn(`Failed to emit product:updated for ${product._id}: ${err.message}`);
  }

  return product;
};

const deleteProduct = async (productId, sellerId) => {
  const product = await Product.findOne({ _id: productId, seller: sellerId });
  if (!product) throw ApiError.notFound('Product not found or access denied');

  // Delete images from Cloudinary
  if (product.images && product.images.length > 0) {
    const publicIds = product.images.map((img) => img.publicId).filter(Boolean);
    for (const pid of publicIds) {
      await uploadService.deleteImage(pid);
    }
  }

  await Product.findByIdAndDelete(productId);

  try {
    const deletedPayload = catalogEvent('product:deleted', product);
    emitToCatalog('product:deleted', deletedPayload);
    emitToAdmins('product:deleted', deletedPayload);
  } catch (err) {
    logger.warn(`Failed to emit product:deleted for ${productId}: ${err.message}`);
  }

  return true;
};

const getProductById = async (id, viewer = {}) => {
  const product = await Product.findById(id)
    .populate('category', 'name slug image')
    .populate('subcategory', 'name slug')
    .populate('brand', 'name slug logo')
    .populate({
      path: 'seller',
      select: 'businessName logo rating reviewCount',
      populate: { path: 'userId', select: 'name' }
    });
  if (!product || !canViewUnpublishedProduct(product, viewer)) {
    throw ApiError.notFound('Product not found');
  }
  return attachSpecifications(product, viewer);
};

const getProductBySlug = async (slug, viewer = {}) => {
  const product = await Product.findOne({ slug })
    .populate('category', 'name slug image')
    .populate('subcategory', 'name slug')
    .populate('brand', 'name slug logo')
    .populate({
      path: 'seller',
      select: 'businessName logo rating reviewCount',
      populate: { path: 'userId', select: 'name' }
    });
  if (!product || !canViewUnpublishedProduct(product, viewer)) {
    throw ApiError.notFound('Product not found');
  }
  return attachSpecifications(product, viewer);
};

const getProducts = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = filters.isAdminRequest
    ? { isDeleted: { $ne: true } }
    : {
        status: { $in: PUBLIC_PRODUCT_STATUSES },
        approvalStatus: 'approved',
        isDeleted: { $ne: true }
      };

  if (filters.isAdminRequest) {
    if (filters.approvalStatus) filter.approvalStatus = filters.approvalStatus;
    if (filters.status) filter.status = filters.status;
  }

  if (filters.category) filter.category = filters.category;
  if (filters.subcategory) filter.subcategory = filters.subcategory;
  if (filters.brand) filter.brand = filters.brand;
  if (filters.seller) filter.seller = filters.seller;
  if (filters.isFeatured) filter.isFeatured = true;

  if (filters.minPrice || filters.maxPrice) {
    filter.price = {};
    if (filters.minPrice) filter.price.$gte = Number(filters.minPrice);
    if (filters.maxPrice) filter.price.$lte = Number(filters.maxPrice);
  }

  if (filters.search && String(filters.search).trim()) {
    const escaped = String(filters.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const searchRegex = new RegExp(escaped, 'i');
    filter.$or = [
      { name: searchRegex },
      { description: searchRegex },
      { tags: searchRegex }
    ];
  }

  const attributeConditions = await categoryAttributeService.parseAttributeFilters(query, filters.category || null);
  if (attributeConditions.length > 0) {
    filter.$and = [...(Array.isArray(filter.$and) ? filter.$and : []), ...attributeConditions];
  }

  let sortOption = { createdAt: -1 };
  switch (filters.sort) {
    case 'price_asc':
    case 'price': sortOption = { price: 1 }; break;
    case 'price_desc':
    case '-price': sortOption = { price: -1 }; break;
    case 'newest':
    case '-createdAt': sortOption = { createdAt: -1 }; break;
    case 'rating':
    case '-rating': sortOption = { rating: -1, reviewCount: -1, createdAt: -1 }; break;
    case 'popular':
    case '-totalSold': sortOption = { totalSold: -1, createdAt: -1 }; break;
    case 'featured': sortOption = { isFeatured: -1, rating: -1, createdAt: -1 }; break;
    default: break;
  }

  const [products, total] = await Promise.all([
    Product.find(filter)
      .populate('category', 'name slug')
      .populate('brand', 'name slug')
      .populate('seller', 'businessName logo')
      .sort(sortOption)
      .skip(skip)
      .limit(limit)
      .lean(),
    Product.countDocuments(filter)
  ]);

  return { products, pagination: calculatePagination(page, limit, total) };
};

const getSellerProducts = async (sellerId, filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = { seller: sellerId };

  if (filters.status) filter.status = filters.status;
  if (filters.approvalStatus) filter.approvalStatus = filters.approvalStatus;
  if (filters.search) filter.$text = { $search: filters.search };

  const [products, total] = await Promise.all([
    Product.find(filter)
      .populate('category', 'name')
      .populate('brand', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Product.countDocuments(filter)
  ]);

  return { products, pagination: calculatePagination(page, limit, total) };
};

const updateProductStatus = async (productId, approvalStatus, note = null, adminId = null) => {
  const product = await Product.findById(productId);
  if (!product || product.isDeleted === true) throw ApiError.notFound('Product not found');

  product.approvalStatus = approvalStatus;
  if (note !== null && note !== undefined) {
    product.approvalNote = note;
  }
  if (approvalStatus === 'approved') {
    product.status = product.stock === 0 ? 'out_of_stock' : 'active';
    product.approvedAt = new Date();
    if (adminId) product.approvedBy = adminId;
  } else if (approvalStatus === 'rejected') {
    product.status = 'inactive';
  }
  await product.save();

  await Promise.all([
    cacheDel('products:featured'),
    cacheDel('products:trending'),
    cacheDel(`product:${productId}`)
  ]).catch(() => {});

  try {
    const seller = await Seller.findById(product.seller).lean();
    if (seller?.userId) {
      const isApproved = approvalStatus === 'approved';
      try {
        require('./notification.service').sendToUser(String(seller.userId), {
          title: isApproved ? 'Product Approved' : 'Product Rejected',
          body: isApproved
            ? `Your product "${product.name}" has been approved and is now live.`
            : `Your product "${product.name}" was rejected${note ? `: ${note}` : '.'}`,
          type: isApproved ? 'product_approved' : 'product_rejected',
          clickAction: 'seller_products',
          data: {
            productId: String(product._id),
            event: isApproved ? 'product_approved' : 'product_rejected',
            entity: 'Product',
            entityId: product._id,
            action: isApproved ? 'product_approved' : 'product_rejected'
          }
        }).catch(() => {});
      } catch (_) {}
      emitToUser(String(seller.userId), 'product_status_updated', {
        productId: String(product._id),
        approvalStatus: product.approvalStatus,
        status: product.status
      });
    }
    if (approvalStatus === 'approved') {
      try {
        getIO().emit('product_approved', { productId: String(product._id) });
      } catch (_) {}
    }
  } catch (_) {}

  // Publish catalogue events only after the database write has succeeded.
  try {
    if (approvalStatus === 'approved') {
      emitToCatalog(
        'product:approved',
        catalogEvent('product:approved', product)
      );
    } else if (approvalStatus === 'rejected') {
      emitToCatalog(
        'product:rejected',
        catalogEvent('product:rejected', product)
      );
    }
    const adminPayload = catalogEvent(`product:${approvalStatus}`, product);
    emitToAdmins(adminPayload.event, adminPayload);
    emitToSellers(adminPayload.event, adminPayload);
  } catch (err) {
    logger.warn(
      `Failed to emit product:${approvalStatus} for ${product._id}: ${err.message}`
    );
  }

  return product;
};

const incrementViews = async (productId) => {
  await Product.findByIdAndUpdate(productId, { $inc: { views: 1 } });
};

const getFeaturedProducts = async (limit = 20) => {
  return Product.find({
    isFeatured: true,
    status: { $in: PUBLIC_PRODUCT_STATUSES },
    approvalStatus: 'approved',
    isDeleted: { $ne: true }
  })
    .populate('category', 'name slug')
    .populate('seller', 'businessName')
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();
};

const getTrendingProducts = async (limit = 20) => {
  return Product.find({
    status: { $in: PUBLIC_PRODUCT_STATUSES },
    approvalStatus: 'approved',
    isDeleted: { $ne: true }
  })
    .populate('category', 'name slug')
    .populate('seller', 'businessName')
    .sort({ totalSold: -1, views: -1, createdAt: -1 })
    .limit(limit)
    .lean();
};

const getRelatedProducts = async (productId, limit = 10) => {
  const product = await Product.findById(productId);
  if (!product) return [];

  return Product.find({
    category: product.category,
    _id: { $ne: productId },
    status: { $in: PUBLIC_PRODUCT_STATUSES },
    approvalStatus: 'approved',
    isDeleted: { $ne: true }
  })
    .populate('seller', 'businessName')
    .sort({ rating: -1 })
    .limit(limit)
    .lean();
};

const MAX_COMPARE = 4;

const getProductsForCompare = async (ids = []) => {
  const list = Array.isArray(ids) ? ids : String(ids || '').split(',');
  const clean = list
    .map((s) => String(s).trim())
    .filter((s) => /^[a-f\d]{24}$/i.test(s))
    .slice(0, MAX_COMPARE);

  if (clean.length === 0) return [];

  const products = await Product.find({
    _id: { $in: clean },
    status: { $in: PUBLIC_PRODUCT_STATUSES },
    approvalStatus: 'approved',
    isDeleted: { $ne: true }
  })
    .populate('category', 'name slug')
    .populate('brand', 'name slug')
    .populate('seller', 'businessName')
    .lean();

  const byId = new Map(products.map((p) => [String(p._id), p]));
  return clean.map((id) => byId.get(id)).filter(Boolean);
};

const attachSpecifications = async (product, viewer = {}) => {
  const obj = typeof product.toObject === 'function' ? product.toObject({ virtuals: true }) : product;
  obj.specifications = await categoryAttributeService.buildSpecifications(obj, viewer);
  return obj;
};

async function recordPriceSnapshot(product) {
  try {
    await PriceHistory.create({
      product: product._id,
      price: product.price,
      compareAtPrice: product.compareAtPrice ?? null,
      recordedAt: new Date()
    });
  } catch (err) {
    logger.warn(`Failed to record price history for ${product._id}: ${err.message}`);
  }
}

const getPriceHistory = async (productId, limit = 30) => {
  const product = await Product.findById(productId).select('price compareAtPrice').lean();
  if (!product) throw ApiError.notFound('Product not found');

  let history = await PriceHistory.find({ product: productId })
    .sort({ recordedAt: -1 })
    .limit(Math.min(Number(limit) || 30, 100))
    .lean();

  // Existing products created before price history existed: backfill one
  // snapshot of the current price so the UI has a starting point.
  if (history.length === 0) {
    const created = await PriceHistory.create({
      product: product._id,
      price: product.price,
      compareAtPrice: product.compareAtPrice ?? null,
      recordedAt: new Date()
    });
    history = [created.toObject()];
  }

  return {
    currentPrice: product.price,
    currentCompareAtPrice: product.compareAtPrice ?? null,
    history
  };
};

module.exports = {
  createProduct,
  updateProduct,
  getPriceHistory,
  getProductsForCompare,
  deleteProduct,
  getProductById,
  getProductBySlug,
  getProducts,
  getSellerProducts,
  updateProductStatus,
  incrementViews,
  getFeaturedProducts,
  getTrendingProducts,
  getRelatedProducts
};
