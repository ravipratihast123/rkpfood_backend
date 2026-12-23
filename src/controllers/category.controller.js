/**
 * @file Category Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const categoryService = require('../services/category.service');

const createCategory = catchAsync(async (req, res) => {
  const data = { ...req.body };
  if (req.user && req.user._id) data.createdBy = req.user._id;
  if (req.user && req.user._id) data.updatedBy = req.user._id;
  const category = await categoryService.createCategory(data);
  ApiResponse.success(res, 'Category created', category, 201);
});
const updateCategory = catchAsync(async (req, res) => {
  const data = { ...req.body };
  if (req.user && req.user._id) data.updatedBy = req.user._id;
  const category = await categoryService.updateCategory(req.params.id, data);
  ApiResponse.success(res, 'Category updated', category);
});
const deleteCategory = catchAsync(async (req, res) => {
  await categoryService.deleteCategory(req.params.id);
  ApiResponse.success(res, 'Category deleted');
});
const getCategoryById = catchAsync(async (req, res) => {
  const category = await categoryService.getCategoryById(req.params.id);
  ApiResponse.success(res, 'Category fetched', category);
});
const getCategories = catchAsync(async (req, res) => {
  const { isActive, isFeatured, parent, search } = req.query;
  const filters = {
    isActive: isActive === 'true' ? true : isActive === 'false' ? false : undefined,
    isFeatured: isFeatured === 'true' ? true : isFeatured === 'false' ? false : undefined,
    parent: parent !== undefined ? (parent === 'root' || parent === '' ? 'root' : parent) : undefined,
    search
  };
  const result = await categoryService.getCategories(filters, req.query);
  ApiResponse.success(res, 'Categories fetched', result.categories, 200, result.pagination);
});
const getCategoriesWithSubcategories = catchAsync(async (req, res) => {
  const categories = await categoryService.getCategoriesWithSubcategories();
  ApiResponse.success(res, 'Categories with subcategories fetched', categories);
});
const getCategoryStats = catchAsync(async (req, res) => {
  const stats = await categoryService.getCategoryStats();
  ApiResponse.success(res, 'Category stats fetched', stats);
});

const getCategoryProducts = catchAsync(async (req, res) => {
  const productService = require('../services/product.service');
  const { search, q, sort, minPrice, maxPrice, brand, subcategory } = req.query;
  const result = await productService.getProducts(
    { category: req.params.id, subcategory, brand, minPrice, maxPrice, search: search || q, sort },
    req.query
  );
  ApiResponse.success(res, 'Category products fetched', result.products, 200, result.pagination);
});

module.exports = { createCategory, updateCategory, deleteCategory, getCategoryById, getCategories, getCategoriesWithSubcategories, getCategoryStats, getCategoryProducts };
