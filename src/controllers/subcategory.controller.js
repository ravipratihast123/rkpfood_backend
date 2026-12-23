/**
 * @file Subcategory Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const subcategoryService = require('../services/subcategory.service');

const createSubcategory = catchAsync(async (req, res) => {
  const sub = await subcategoryService.createSubcategory(req.body);
  ApiResponse.success(res, 'Subcategory created', sub, 201);
});
const updateSubcategory = catchAsync(async (req, res) => {
  const sub = await subcategoryService.updateSubcategory(req.params.id, req.body);
  ApiResponse.success(res, 'Subcategory updated', sub);
});
const deleteSubcategory = catchAsync(async (req, res) => {
  await subcategoryService.deleteSubcategory(req.params.id);
  ApiResponse.success(res, 'Subcategory deleted');
});
const getSubcategoryById = catchAsync(async (req, res) => {
  const sub = await subcategoryService.getSubcategoryById(req.params.id);
  ApiResponse.success(res, 'Subcategory fetched', sub);
});
const getSubcategories = catchAsync(async (req, res) => {
  const { category, isActive, search } = req.query;
  const result = await subcategoryService.getSubcategories({ category, isActive: isActive === 'true' ? true : isActive === 'false' ? false : undefined, search }, req.query);
  ApiResponse.success(res, 'Subcategories fetched', result.subcategories, 200, result.pagination);
});
const getSubcategoriesByCategory = catchAsync(async (req, res) => {
  const subcategories = await subcategoryService.getSubcategoriesByCategory(req.params.categoryId);
  ApiResponse.success(res, 'Subcategories fetched', subcategories);
});

module.exports = { createSubcategory, updateSubcategory, deleteSubcategory, getSubcategoryById, getSubcategories, getSubcategoriesByCategory };
