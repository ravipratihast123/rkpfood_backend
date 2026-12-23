/**
 * @file Brand Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const brandService = require('../services/brand.service');

const createBrand = catchAsync(async (req, res) => {
  const brand = await brandService.createBrand(req.body);
  ApiResponse.success(res, 'Brand created', brand, 201);
});

const updateBrand = catchAsync(async (req, res) => {
  const brand = await brandService.updateBrand(req.params.id, req.body);
  ApiResponse.success(res, 'Brand updated', brand);
});

const deleteBrand = catchAsync(async (req, res) => {
  await brandService.deleteBrand(req.params.id);
  ApiResponse.success(res, 'Brand deleted');
});

const getBrandById = catchAsync(async (req, res) => {
  const brand = await brandService.getBrandById(req.params.id);
  ApiResponse.success(res, 'Brand fetched', brand);
});

const getBrands = catchAsync(async (req, res) => {
  const { search, isActive } = req.query;
  const filters = {};
  if (search) filters.search = search;
  if (isActive !== undefined) filters.isActive = isActive === 'true';
  const result = await brandService.getBrands(filters, req.query);
  ApiResponse.success(res, 'Brands fetched', result.data || result.brands, 200, result.pagination);
});

const getAllActiveBrands = catchAsync(async (req, res) => {
  const brands = await brandService.getAllActiveBrands();
  ApiResponse.success(res, 'Active brands fetched', brands);
});

module.exports = { createBrand, updateBrand, deleteBrand, getBrandById, getBrands, getAllActiveBrands };
