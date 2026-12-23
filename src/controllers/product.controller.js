/**
 * @file Product Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const productService = require('../services/product.service');

const createProduct = catchAsync(async (req, res) => {
  const product = await productService.createProduct(req.seller._id, req.body);
  ApiResponse.success(res, 'Product created successfully', product, 201);
});

const updateProduct = catchAsync(async (req, res) => {
  const product = await productService.updateProduct(req.params.id, req.seller._id, req.body);
  ApiResponse.success(res, 'Product updated', product);
});

const deleteProduct = catchAsync(async (req, res) => {
  await productService.deleteProduct(req.params.id, req.seller._id);
  ApiResponse.success(res, 'Product deleted');
});

const resolveViewerContext = async (req) => {
  const isAdminRequest = Boolean(
    req.user && ['admin', 'super_admin', 'support', 'finance', 'operations'].includes(req.user.role)
  );
  let sellerId = null;
  if (req.user && req.user.role === 'seller') {
    const { Seller } = require('../models');
    const seller = await Seller.findOne({ userId: req.user._id }).select('_id').lean();
    if (seller?._id) sellerId = seller._id;
  }
  return { isAdminRequest, sellerId };
};

const getProductById = catchAsync(async (req, res) => {
  const viewer = await resolveViewerContext(req);
  const product = await productService.getProductById(req.params.id, viewer);
  await productService.incrementViews(req.params.id);
  ApiResponse.success(res, 'Product fetched', product);
});

const getProductBySlug = catchAsync(async (req, res) => {
  const viewer = await resolveViewerContext(req);
  const product = await productService.getProductBySlug(req.params.slug, viewer);
  await productService.incrementViews(product._id);
  ApiResponse.success(res, 'Product fetched', product);
});

const getProducts = catchAsync(async (req, res) => {
  const { category, subcategory, brand, seller, minPrice, maxPrice, search, q, sort, isFeatured, approvalStatus, status } = req.query;
  const searchKeyword = search || q;
  const isAdminRequest = Boolean(
    req.user && ['admin', 'super_admin', 'support', 'finance', 'operations'].includes(req.user.role)
  );
  const result = await productService.getProducts(
    { category, subcategory, brand, seller, minPrice, maxPrice, search: searchKeyword, sort, isFeatured, approvalStatus, status, isAdminRequest },
    req.query
  );
  ApiResponse.success(res, 'Products fetched', result.products, 200, result.pagination);
});

const getSellerProducts = catchAsync(async (req, res) => {
  const { status, approvalStatus, search } = req.query;
  const result = await productService.getSellerProducts(req.seller._id, { status, approvalStatus, search }, req.query);
  ApiResponse.success(res, 'Seller products fetched', result.products, 200, result.pagination);
});

const updateProductStatus = catchAsync(async (req, res) => {
  const product = await productService.updateProductStatus(
    req.params.id,
    req.body.approvalStatus,
    req.body.note,
    req.user?._id
  );
  ApiResponse.success(res, 'Product status updated', product);
});

const getFeaturedProducts = catchAsync(async (req, res) => {
  const products = await productService.getFeaturedProducts(parseInt(req.query.limit) || 20);
  ApiResponse.success(res, 'Featured products fetched', products);
});

const getTrendingProducts = catchAsync(async (req, res) => {
  const products = await productService.getTrendingProducts(parseInt(req.query.limit) || 20);
  ApiResponse.success(res, 'Trending products fetched', products);
});

const getRelatedProducts = catchAsync(async (req, res) => {
  const products = await productService.getRelatedProducts(req.params.id, parseInt(req.query.limit) || 10);
  ApiResponse.success(res, 'Related products fetched', products);
});

const getPriceHistory = catchAsync(async (req, res) => {
  const result = await productService.getPriceHistory(req.params.id, parseInt(req.query.limit) || 30);
  ApiResponse.success(res, 'Price history fetched', result);
});

const compareProducts = catchAsync(async (req, res) => {
  const ids = String(req.query.ids || '').split(',').map((s) => s.trim()).filter(Boolean);
  const products = await productService.getProductsForCompare(ids);
  ApiResponse.success(res, 'Compare products fetched', products);
});

module.exports = {
  createProduct, updateProduct, deleteProduct, getProductById, getProductBySlug,
  getProducts, getSellerProducts, updateProductStatus, getFeaturedProducts, getTrendingProducts, getRelatedProducts, getPriceHistory, compareProducts
};
