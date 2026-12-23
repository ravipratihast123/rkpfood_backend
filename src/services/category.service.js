/**
 * @file Category Service
 */
const { Category, Subcategory, Product } = require('../models');
const ApiError = require('../utils/apiError');
const { getPagination } = require('../utils/pagination');
const { calculatePagination } = require('../utils/helpers');
const uploadService = require('./upload.service');
const { cacheGet, cacheSet, cacheDel } = require('../config/redis');

const getDescendantIds = async (id) => {
  const children = await Category.find({ parent: id }).select('_id').lean();
  let ids = children.map(c => c._id);
  for (const child of children) {
    const sub = await getDescendantIds(child._id);
    ids = ids.concat(sub);
  }
  return ids;
};

const computeHierarchy = async (parentId) => {
  if (!parentId) return { level: 0, ancestors: [] };
  const parent = await Category.findById(parentId);
  if (!parent) throw ApiError.notFound('Parent category not found');
  return {
    level: (parent.level || 0) + 1,
    ancestors: [...(parent.ancestors || []), parent._id]
  };
};

const createCategory = async (data) => {
  const existing = await Category.findOne({ name: { $regex: new RegExp(`^${data.name}$`, 'i') } });
  if (existing) throw ApiError.conflict('Category already exists');
  if (data.parent) {
    const parent = await Category.findById(data.parent);
    if (!parent) throw ApiError.notFound('Parent category not found');
  }
  const hierarchy = await computeHierarchy(data.parent || null);
  const payload = { ...data, level: hierarchy.level, ancestors: hierarchy.ancestors };
  const created = await Category.create(payload);
  await cacheDel('categories:withSubcategories');
  return created;
};

const updateCategory = async (id, data) => {
  if (data.name) {
    const duplicate = await Category.findOne({
      name: { $regex: new RegExp(`^${data.name}$`, 'i') },
      _id: { $ne: id }
    });
    if (duplicate) throw ApiError.conflict('Category already exists');
  }
  const previous = await Category.findById(id);
  if (!previous) throw ApiError.notFound('Category not found');

  if (data.parent !== undefined) {
    if (data.parent === null) {
      // moving to root is allowed
    } else {
      if (String(data.parent) === String(id)) throw ApiError.badRequest('A category cannot be its own parent');
      const descendants = await getDescendantIds(id);
      if (descendants.map(String).includes(String(data.parent))) {
        throw ApiError.badRequest('Circular parent reference detected');
      }
      const parent = await Category.findById(data.parent);
      if (!parent) throw ApiError.notFound('Parent category not found');
    }
  }

  const oldPublicId = previous.image && previous.image.publicId;
  const update = { ...data };
  if (data.parent !== undefined) {
    const hierarchy = await computeHierarchy(data.parent || null);
    update.level = hierarchy.level;
    update.ancestors = hierarchy.ancestors;
  }
  const category = await Category.findByIdAndUpdate(id, update, { new: true, runValidators: true });
  if (!category) throw ApiError.notFound('Category not found');
  await cacheDel('categories:withSubcategories');
  if (data.image && oldPublicId && data.image.publicId && data.image.publicId !== oldPublicId) {
    await uploadService.deleteImage(oldPublicId);
  }
  return category;
};

const deleteCategory = async (id) => {
  const childCount = await Category.countDocuments({ parent: id });
  if (childCount > 0) throw ApiError.badRequest(`Cannot delete: ${childCount} child categories exist`);
  const subCount = await Subcategory.countDocuments({ category: id });
  if (subCount > 0) throw ApiError.badRequest(`Cannot delete: ${subCount} subcategories exist`);
  const productCount = await Product.countDocuments({ category: id });
  if (productCount > 0) throw ApiError.badRequest(`Cannot delete: ${productCount} products exist in this category`);
  const category = await Category.findByIdAndDelete(id);
  await cacheDel('categories:withSubcategories');
  if (!category) throw ApiError.notFound('Category not found');
  if (category.image && category.image.publicId) {
    await uploadService.deleteImage(category.image.publicId);
  }
  await Subcategory.deleteMany({ category: id });
  return true;
};

const getCategoryById = async (id) => {
  const category = await Category.findById(id);
  if (!category) throw ApiError.notFound('Category not found');
  const subcategories = await Subcategory.find({ category: id, isActive: true }).sort({ sortOrder: 1 }).lean();
  const children = await Category.find({ parent: id, isActive: true }).sort({ sortOrder: 1, name: 1 }).lean();
  return { ...category.toObject(), subcategories, children };
};

const getCategories = async (filters = {}, query = {}) => {
  const { page, limit, skip } = getPagination(query);
  const filter = {};
  if (filters.isActive !== undefined) filter.isActive = filters.isActive;
  if (filters.isFeatured !== undefined) filter.isFeatured = filters.isFeatured;
  if (filters.parent !== undefined) {
    if (filters.parent === 'root' || filters.parent === null) filter.parent = null;
    else filter.parent = filters.parent;
  }
  if (filters.search) filter.name = { $regex: filters.search, $options: 'i' };

  const sort = {};
  if (query.sortBy) {
    const order = query.sortOrder === 'desc' ? -1 : 1;
    sort[query.sortBy] = order;
  } else {
    sort.sortOrder = 1;
    sort.name = 1;
  }

  const [categories, total] = await Promise.all([
    Category.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Category.countDocuments(filter)
  ]);
  return { categories, pagination: calculatePagination(page, limit, total) };
};

const getCategoriesWithSubcategories = async () => {
  const cacheKey = 'categories:withSubcategories';
  const cached = await cacheGet(cacheKey);
  if (cached) return cached;
  const categories = await Category.find({ isActive: true }).sort({ sortOrder: 1 }).lean();
  const [subcategories, children] = await Promise.all([
    Subcategory.find({ isActive: true }).sort({ sortOrder: 1 }).lean(),
    Category.find({ isActive: true, parent: { $ne: null } }).sort({ sortOrder: 1 }).lean()
  ]);
  const subByCat = new Map();
  for (const sub of subcategories) {
    const key = String(sub.category);
    if (!subByCat.has(key)) subByCat.set(key, []);
    subByCat.get(key).push(sub);
  }
  const childrenByParent = new Map();
  for (const child of children) {
    const key = String(child.parent);
    if (!childrenByParent.has(key)) childrenByParent.set(key, []);
    childrenByParent.get(key).push(child);
  }
  const result = categories.map((cat) => ({
    ...cat,
    subcategories: subByCat.get(String(cat._id)) || [],
    children: childrenByParent.get(String(cat._id)) || []
  }));
  await cacheSet(cacheKey, result, 300);
  return result;
};

const getCategoryStats = async () => {
  const [total, active, inactive, featured, subcategories, withProducts] = await Promise.all([
    Category.countDocuments({}),
    Category.countDocuments({ isActive: true }),
    Category.countDocuments({ isActive: false }),
    Category.countDocuments({ isFeatured: true }),
    Subcategory.countDocuments({}),
    Category.countDocuments({ productCount: { $gt: 0 } })
  ]);
  return { total, active, inactive, featured, subcategories, withProducts };
};

module.exports = {
  createCategory, updateCategory, deleteCategory, getCategoryById,
  getCategories, getCategoriesWithSubcategories, getCategoryStats,
  getDescendantIds
};
