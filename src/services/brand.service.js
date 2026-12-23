/**
 * @file Brand Service
 */
const { Brand, Product } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');

const createBrand = async (data) => {
  const existing = await Brand.findOne({ name: { $regex: new RegExp(`^${data.name}$`, 'i') } });
  if (existing) throw ApiError.conflict('Brand already exists');
  return Brand.create(data);
};
const updateBrand = async (id, data) => {
  const brand = await Brand.findByIdAndUpdate(id, data, { new: true, runValidators: true });
  if (!brand) throw ApiError.notFound('Brand not found');
  return brand;
};
const deleteBrand = async (id) => {
  const count = await Product.countDocuments({ brand: id });
  if (count > 0) throw ApiError.badRequest(`Cannot delete: ${count} products use this brand`);
  const brand = await Brand.findByIdAndDelete(id);
  if (!brand) throw ApiError.notFound('Brand not found');
  return true;
};
const getBrandById = async (id) => {
  const brand = await Brand.findById(id);
  if (!brand) throw ApiError.notFound('Brand not found');
  return brand;
};
const getBrands = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (filters.isActive !== undefined) filter.isActive = filters.isActive;
  if (filters.search) filter.name = { $regex: filters.search, $options: 'i' };
  const [brands, total] = await Promise.all([
    Brand.find(filter).sort({ name: 1 }).skip(skip).limit(limit).lean(),
    Brand.countDocuments(filter)
  ]);
  return { brands, pagination: calculatePagination(page, limit, total) };
};
const getAllActiveBrands = async () => Brand.find({ isActive: true }).sort({ name: 1 }).lean();

module.exports = { createBrand, updateBrand, deleteBrand, getBrandById, getBrands, getAllActiveBrands };
