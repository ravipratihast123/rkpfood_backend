/**
 * @file Subcategory Service
 */
const { Subcategory, Category, Product } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');

const createSubcategory = async (data) => {
  const cat = await Category.findById(data.category);
  if (!cat) throw ApiError.notFound('Parent category not found');
  return Subcategory.create(data);
};

const updateSubcategory = async (id, data) => {
  const sub = await Subcategory.findByIdAndUpdate(id, data, { new: true, runValidators: true });
  if (!sub) throw ApiError.notFound('Subcategory not found');
  return sub;
};

const deleteSubcategory = async (id) => {
  const productCount = await Product.countDocuments({ subcategory: id });
  if (productCount > 0) throw ApiError.badRequest(`Cannot delete: ${productCount} products use this subcategory`);
  const sub = await Subcategory.findByIdAndDelete(id);
  if (!sub) throw ApiError.notFound('Subcategory not found');
  return true;
};

const getSubcategoryById = async (id) => {
  const sub = await Subcategory.findById(id).populate('category', 'name slug');
  if (!sub) throw ApiError.notFound('Subcategory not found');
  return sub;
};

const getSubcategories = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (filters.category) filter.category = filters.category;
  if (filters.isActive !== undefined) filter.isActive = filters.isActive;
  if (filters.search) filter.name = { $regex: filters.search, $options: 'i' };

  const [subcategories, total] = await Promise.all([
    Subcategory.find(filter).populate('category', 'name').sort({ sortOrder: 1 }).skip(skip).limit(limit).lean(),
    Subcategory.countDocuments(filter)
  ]);
  return { subcategories, pagination: calculatePagination(page, limit, total) };
};

const getSubcategoriesByCategory = async (categoryId) => {
  return Subcategory.find({ category: categoryId, isActive: true }).sort({ sortOrder: 1 }).lean();
};

module.exports = { createSubcategory, updateSubcategory, deleteSubcategory, getSubcategoryById, getSubcategories, getSubcategoriesByCategory };
