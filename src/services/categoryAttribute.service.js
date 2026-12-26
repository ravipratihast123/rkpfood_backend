/**
 * @file Category Attribute Service
 * @description Admin CRUD for dynamic category attributes, server-side product
 * attribute validation, product specification snapshots and dynamic filters.
 */

const mongoose = require('mongoose');
const { Category, Subcategory, Product, CategoryAttribute } = require('../models');
const { ATTRIBUTE_TYPES, OPTION_ATTRIBUTE_TYPES } = require('../models/categoryAttribute.model');
const ApiError = require('../utils/apiError');

const PUBLIC_PRODUCT_STATUSES = ['active', 'out_of_stock'];
const DIMENSION_UNITS = ['mm', 'cm', 'm', 'in', 'inch', 'ft'];
const DIMENSION_REGEX = /^\s*(\d+(?:\.\d+)?)\s*[xX×*]\s*(\d+(?:\.\d+)?)\s*[xX×*]\s*(\d+(?:\.\d+)?)\s*(mm|cm|m|in|inch|ft)?\s*$/;

const isOptionType = (type) => OPTION_ATTRIBUTE_TYPES.includes(type);

const isEmptyValue = (value) => {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
};

const verifyCategoryExists = async (categoryId) => {
  const category = await Category.findById(categoryId).select('_id name isActive').lean();
  if (!category) throw ApiError.notFound('Category not found');
  return category;
};

const verifySubcategoryBelongs = async (subcategoryId, categoryId) => {
  if (!subcategoryId) return null;
  const sub = await Subcategory.findById(subcategoryId).select('_id category').lean();
  if (!sub) throw ApiError.notFound('Subcategory not found');
  if (String(sub.category) !== String(categoryId)) {
    throw ApiError.badRequest('Subcategory does not belong to this category');
  }
  return sub;
};

const validateAttributeConfig = (config) => {
  if (!ATTRIBUTE_TYPES.includes(config.type)) {
    throw ApiError.badRequest(`Unsupported attribute type: ${config.type}`);
  }
  if (isOptionType(config.type)) {
    if (!Array.isArray(config.options) || config.options.length === 0) {
      throw ApiError.badRequest('Options are required for dropdown, radio, multi-select and checkbox fields');
    }
  } else if (Array.isArray(config.options) && config.options.length > 0) {
    throw ApiError.badRequest('Options are only allowed for dropdown, radio, multi-select and checkbox fields');
  }
  if (Array.isArray(config.options) && config.options.length > 0) {
    const seenValues = new Set();
    const seenLabels = new Set();
    for (const opt of config.options) {
      const value = String(opt.value || '').trim().toLowerCase();
      const label = String(opt.label || '').trim().toLowerCase();
      if (!value || !label) throw ApiError.badRequest('Each option needs a label and a value');
      if (seenValues.has(value)) throw ApiError.badRequest(`Duplicate option value: ${opt.value}`);
      if (seenLabels.has(label)) throw ApiError.badRequest(`Duplicate option label: ${opt.label}`);
      seenValues.add(value);
      seenLabels.add(label);
    }
  }
  if (config.min !== null && config.min !== undefined && config.max !== null && config.max !== undefined && config.min > config.max) {
    throw ApiError.badRequest('Minimum value cannot be greater than maximum value');
  }
  if (config.minLength !== null && config.minLength !== undefined && config.maxLength !== null && config.maxLength !== undefined && config.minLength > config.maxLength) {
    throw ApiError.badRequest('Minimum length cannot be greater than maximum length');
  }
  if (config.regex) {
    try {
      // eslint-disable-next-line no-new
      new RegExp(config.regex);
    } catch (err) {
      throw ApiError.badRequest('Regex pattern is not valid');
    }
  }
};

/**
 * Fetch attribute definitions for a category.
 * When a subcategory is given, category-level (subcategory null) attributes are included.
 */
const getDefinitions = async (categoryId, { subcategory, includeInactive = false, filterableOnly = false, categoryLevelOnly = false } = {}) => {
  const filter = { category: categoryId };
  if (!includeInactive) filter.isActive = true;
  if (filterableOnly) filter.isFilterable = true;
  if (subcategory) {
    filter.$or = [{ subcategory: null }, { subcategory }];
  } else if (categoryLevelOnly) {
    filter.subcategory = null;
  }
  return CategoryAttribute.find(filter).sort({ displayOrder: 1, createdAt: 1 }).lean();
};

const getActiveDefinitionsForProduct = async (categoryId, subcategoryId) => {
  const conditions = subcategoryId ? [{ subcategory: null }, { subcategory: subcategoryId }] : [{ subcategory: null }];
  return CategoryAttribute.find({ category: categoryId, isActive: true, $or: conditions })
    .sort({ displayOrder: 1, createdAt: 1 })
    .lean();
};

const listAttributes = async (categoryId, { subcategory, includeInactive = false, filterableOnly = false, categoryLevelOnly = false } = {}) => {
  await verifyCategoryExists(categoryId);
  if (subcategory) await verifySubcategoryBelongs(subcategory, categoryId);
  return getDefinitions(categoryId, { subcategory, includeInactive, filterableOnly, categoryLevelOnly });
};

const createAttribute = async (categoryId, data, userId = null) => {
  await verifyCategoryExists(categoryId);
  const payload = {
    ...data,
    category: categoryId,
    subcategory: data.subcategory || null,
    createdBy: userId || null,
    updatedBy: userId || null
  };
  if (payload.options === undefined) payload.options = [];
  if (payload.subcategory) await verifySubcategoryBelongs(payload.subcategory, categoryId);
  validateAttributeConfig(payload);

  const existing = await CategoryAttribute.findOne({
    category: categoryId,
    subcategory: payload.subcategory,
    key: payload.key
  }).lean();
  if (existing) {
    throw ApiError.conflict(`Attribute key "${payload.key}" already exists for this category`);
  }
  return CategoryAttribute.create(payload);
};

const updateAttribute = async (categoryId, attributeId, data, userId = null) => {
  const attribute = await CategoryAttribute.findOne({ _id: attributeId, category: categoryId });
  if (!attribute) throw ApiError.notFound('Attribute not found');

  const update = { ...data, updatedBy: userId || null };
  if (update.subcategory !== undefined) {
    update.subcategory = update.subcategory || null;
    if (update.subcategory) await verifySubcategoryBelongs(update.subcategory, categoryId);
  }
  if (update.type && !isOptionType(update.type) && update.options === undefined) {
    update.options = [];
  }

  const merged = { ...attribute.toObject(), ...update };
  validateAttributeConfig(merged);

  const nextSubcategory = merged.subcategory ? String(merged.subcategory) : null;
  const duplicate = await CategoryAttribute.findOne({
    category: categoryId,
    subcategory: nextSubcategory,
    key: merged.key,
    _id: { $ne: attribute._id }
  }).lean();
  if (duplicate) {
    throw ApiError.conflict(`Attribute key "${merged.key}" already exists for this category`);
  }

  Object.assign(attribute, update);
  await attribute.save();
  return attribute;
};

const deleteAttribute = async (categoryId, attributeId) => {
  const attribute = await CategoryAttribute.findOneAndDelete({ _id: attributeId, category: categoryId });
  if (!attribute) throw ApiError.notFound('Attribute not found');
  // Product snapshots stay intact. They are just hidden from public responses.
  return true;
};

const reorderAttributes = async (categoryId, order, userId = null) => {
  await verifyCategoryExists(categoryId);
  const ids = order.map(String);
  const uniqueIds = new Set(ids);
  if (uniqueIds.size !== ids.length) throw ApiError.badRequest('Duplicate attribute ids in reorder list');

  const found = await CategoryAttribute.find({ category: categoryId, _id: { $in: ids } }).select('_id').lean();
  if (found.length !== ids.length) {
    throw ApiError.badRequest('Some attributes do not belong to this category');
  }

  await CategoryAttribute.bulkWrite(ids.map((id, index) => ({
    updateOne: {
      filter: { _id: id, category: categoryId },
      update: { $set: { displayOrder: index, updatedBy: userId || null } }
    }
  })));

  return getDefinitions(categoryId, { includeInactive: true });
};

/* ------------------------------------------------------------------ */
/* Product attribute validation                                        */
/* ------------------------------------------------------------------ */

const failValue = (def, message) => {
  throw ApiError.badRequest(`Invalid value for "${def.label}": ${message}`, [
    { key: def.key, field: def.label, message }
  ]);
};

const findOption = (def, input) => {
  const needle = String(input === undefined || input === null ? '' : input).trim().toLowerCase();
  if (!needle) return null;
  return (def.options || []).find(
    (opt) => String(opt.value).trim().toLowerCase() === needle || String(opt.label).trim().toLowerCase() === needle
  );
};

const normalizeText = (def, raw) => {
  if (typeof raw === 'object') failValue(def, 'Enter text only');
  let text = String(raw).trim();
  if (def.minLength !== null && def.minLength !== undefined && text.length < def.minLength) {
    failValue(def, `Must be at least ${def.minLength} characters`);
  }
  if (def.maxLength !== null && def.maxLength !== undefined && text.length > def.maxLength) {
    failValue(def, `Cannot exceed ${def.maxLength} characters`);
  }
  if (def.regex) {
    let re;
    try {
      re = new RegExp(def.regex);
    } catch (err) {
      re = null;
    }
    if (re && !re.test(text)) {
      failValue(def, def.helpText || 'The format is not valid');
    }
  }
  return { value: text, displayValue: text, values: [text] };
};

const normalizeNumber = (def, raw) => {
  if (typeof raw === 'boolean' || raw === '' || raw === null) failValue(def, 'Enter a valid number');
  const num = Number(raw);
  if (!Number.isFinite(num)) failValue(def, 'Enter a valid number');
  if (def.min !== null && def.min !== undefined && num < def.min) {
    failValue(def, `Must be at least ${def.min}`);
  }
  if (def.max !== null && def.max !== undefined && num > def.max) {
    failValue(def, `Cannot be more than ${def.max}`);
  }
  return { value: num, displayValue: String(num), values: [String(num)] };
};

const normalizeOption = (def, raw) => {
  if (Array.isArray(raw) || (raw && typeof raw === 'object')) failValue(def, 'Select one option');
  const option = findOption(def, raw);
  if (!option) failValue(def, `Choose one of: ${(def.options || []).map((o) => o.label).join(', ')}`);
  return { value: option.value, displayValue: option.label, values: [option.value] };
};

const normalizeMultiOption = (def, raw) => {
  let list = raw;
  if (typeof raw === 'string') {
    list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  }
  if (!Array.isArray(list)) failValue(def, 'Select at least one option');
  const selected = [];
  const seen = new Set();
  for (const item of list) {
    const option = findOption(def, item);
    if (!option) failValue(def, `"${item}" is not a valid option. Choose from: ${(def.options || []).map((o) => o.label).join(', ')}`);
    if (!seen.has(option.value)) {
      seen.add(option.value);
      selected.push(option);
    }
  }
  if (selected.length === 0) failValue(def, 'Select at least one option');
  const values = selected.map((o) => o.value);
  return {
    value: values,
    displayValue: selected.map((o) => o.label).join(', '),
    values
  };
};

const normalizeDate = (def, raw) => {
  let date;
  if (raw instanceof Date) {
    date = raw;
  } else if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(raw.trim())) {
    date = new Date(raw.trim());
  } else {
    failValue(def, 'Enter a valid date (YYYY-MM-DD)');
  }
  if (Number.isNaN(date.getTime())) failValue(def, 'Enter a valid date (YYYY-MM-DD)');
  const iso = date.toISOString().slice(0, 10);
  const isoTime = date.getTime();
  if (def.min !== null && def.min !== undefined) {
    const minDate = new Date(def.min);
    if (!Number.isNaN(minDate.getTime()) && isoTime < minDate.getTime()) {
      failValue(def, `Date cannot be before ${minDate.toISOString().slice(0, 10)}`);
    }
  }
  if (def.max !== null && def.max !== undefined) {
    const maxDate = new Date(def.max);
    if (!Number.isNaN(maxDate.getTime()) && isoTime > maxDate.getTime()) {
      failValue(def, `Date cannot be after ${maxDate.toISOString().slice(0, 10)}`);
    }
  }
  return { value: iso, displayValue: iso, values: [iso] };
};

const normalizeColor = (def, raw) => {
  if (typeof raw !== 'string') failValue(def, 'Enter a color');
  const text = raw.trim();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(text)) {
    const hex = text.toLowerCase();
    return { value: hex, displayValue: hex, values: [hex] };
  }
  if (/^[a-zA-Z][a-zA-Z\s-]{1,30}$/.test(text)) {
    return { value: text.toLowerCase(), displayValue: text, values: [text.toLowerCase()] };
  }
  failValue(def, 'Use a hex code like #AABBCC or a color name');
};

const normalizeImage = (def, raw) => {
  const url = typeof raw === 'string' ? raw.trim() : (raw && typeof raw === 'object' ? String(raw.secureUrl || raw.url || '').trim() : '');
  if (!/^https?:\/\/.+/i.test(url)) failValue(def, 'Upload an image first');
  return { value: url, displayValue: url, values: [url] };
};

const normalizeFile = (def, raw) => {
  let url = '';
  let name = '';
  if (typeof raw === 'string') {
    url = raw.trim();
    try {
      const path = new URL(url).pathname;
      name = decodeURIComponent(path.split('/').filter(Boolean).pop() || '');
    } catch (err) {
      name = '';
    }
  } else if (raw && typeof raw === 'object') {
    url = String(raw.secureUrl || raw.url || raw.fileUrl || '').trim();
    name = String(raw.name || raw.originalName || raw.fileName || '').trim();
    if (!name && url) {
      try {
        const path = new URL(url).pathname;
        name = decodeURIComponent(path.split('/').filter(Boolean).pop() || '');
      } catch (err) {
        name = '';
      }
    }
  }
  if (!/^https?:\/\/.+/i.test(url)) failValue(def, 'Upload a file first');
  const display = name || url.split('/').pop() || 'File';
  return { value: url, displayValue: display, values: [url, display] };
};

const normalizeToggle = (def, raw) => {
  let bool;
  if (typeof raw === 'boolean') {
    bool = raw;
  } else if (typeof raw === 'string') {
    const text = raw.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(text)) bool = true;
    else if (['false', '0', 'no', 'off'].includes(text)) bool = false;
  } else if (typeof raw === 'number') {
    if (raw === 1) bool = true;
    else if (raw === 0) bool = false;
  }
  if (bool === undefined) failValue(def, 'Enter Yes or No');
  return {
    value: bool,
    displayValue: bool ? 'Yes' : 'No',
    values: [String(bool)]
  };
};

const normalizeDimensions = (def, raw) => {
  let length;
  let width;
  let height;
  let unit = 'cm';
  if (typeof raw === 'string') {
    const match = DIMENSION_REGEX.exec(raw);
    if (!match) failValue(def, 'Use the format L x W x H unit (for example 10 x 20 x 30 cm)');
    length = Number(match[1]);
    width = Number(match[2]);
    height = Number(match[3]);
    if (match[4]) unit = match[4].toLowerCase();
  } else if (raw && typeof raw === 'object') {
    length = Number(raw.length);
    width = Number(raw.width);
    height = Number(raw.height);
    if (raw.unit) unit = String(raw.unit).trim().toLowerCase();
  } else {
    failValue(def, 'Enter length, width and height');
  }
  if (![length, width, height].every((n) => Number.isFinite(n) && n > 0)) {
    failValue(def, 'Length, width and height must be positive numbers');
  }
  if (!DIMENSION_UNITS.includes(unit)) {
    failValue(def, `Unit must be one of: ${DIMENSION_UNITS.join(', ')}`);
  }
  const value = { length, width, height, unit };
  const displayValue = `${length} × ${width} × ${height} ${unit}`;
  return { value, displayValue, values: [displayValue, unit] };
};

const normalizeByType = (def, raw) => {
  switch (def.type) {
    case 'text':
      return normalizeText(def, raw);
    case 'textarea':
      return normalizeText(def, raw);
    case 'number':
      return normalizeNumber(def, raw);
    case 'dropdown':
    case 'radio':
      return normalizeOption(def, raw);
    case 'multi-select':
    case 'checkbox':
      return normalizeMultiOption(def, raw);
    case 'date':
      return normalizeDate(def, raw);
    case 'color':
      return normalizeColor(def, raw);
    case 'image':
      return normalizeImage(def, raw);
    case 'file':
      return normalizeFile(def, raw);
    case 'toggle':
      return normalizeToggle(def, raw);
    case 'dimensions':
      return normalizeDimensions(def, raw);
    default:
      return normalizeText(def, raw);
  }
};

/**
 * Validate seller submitted attributes against active category definitions.
 * Returns { snapshots, legacyAttributes }.
 */
const validateAndBuildAttributeValues = async (categoryId, subcategoryId, inputAttributes = []) => {
  const activeDefs = await getActiveDefinitionsForProduct(categoryId, subcategoryId);
  const subConditions = subcategoryId ? [{ subcategory: null }, { subcategory: subcategoryId }] : [{ subcategory: null }];
  const allDefs = await CategoryAttribute.find({ category: categoryId, $or: subConditions }).lean();

  const activeByKey = new Map();
  const activeByLabel = new Map();
  for (const def of activeDefs) {
    activeByKey.set(def.key, def);
    activeByLabel.set(String(def.label).trim().toLowerCase(), def);
  }
  const inactiveByKey = new Map();
  for (const def of allDefs) {
    if (!activeByKey.has(def.key)) inactiveByKey.set(def.key, def);
  }

  if (!Array.isArray(inputAttributes)) {
    throw ApiError.badRequest('Product attributes must be a list');
  }

  const supplied = new Map();
  for (const item of inputAttributes) {
    if (!item || typeof item !== 'object') {
      throw ApiError.badRequest('Each product attribute must have a key and a value');
    }
    const rawKey = item.key !== undefined && item.key !== null ? String(item.key).trim() : String(item.name || '').trim();
    if (!rawKey) {
      throw ApiError.badRequest('Each product attribute must have a key');
    }
    const lowerKey = rawKey.toLowerCase();
    const def = activeByKey.get(lowerKey) || activeByLabel.get(lowerKey);
    if (!def) {
      const inactive = inactiveByKey.get(lowerKey) || inactiveByKey.get(lowerKey.replace(/\s+/g, '_'));
      if (inactive) {
        throw ApiError.badRequest(`Attribute "${inactive.label}" is inactive and cannot be used`, [
          { key: inactive.key, field: inactive.label, message: 'Attribute is inactive' }
        ]);
      }
      throw ApiError.badRequest(`Attribute "${rawKey}" is not allowed for this category`, [
        { key: rawKey, field: rawKey, message: 'Attribute is not configured for this category' }
      ]);
    }
    if (supplied.has(def.key)) {
      throw ApiError.badRequest(`Attribute "${def.label}" is provided more than once`, [
        { key: def.key, field: def.label, message: 'Duplicate attribute' }
      ]);
    }
    const value = item.value !== undefined ? item.value : item.values;
    supplied.set(def.key, { def, raw: value });
  }

  const missing = [];
  const snapshots = [];
  for (const def of activeDefs) {
    const entry = supplied.get(def.key);
    let raw = entry ? entry.raw : undefined;

    if ((raw === undefined || raw === null || raw === '') && def.defaultValue !== null && def.defaultValue !== undefined &&
        !(typeof def.defaultValue === 'string' && def.defaultValue.trim() === '')) {
      raw = def.defaultValue;
    }

    if (isEmptyValue(raw)) {
      if (def.required) {
        missing.push({
          key: def.key,
          field: def.label,
          message: `${def.label} is required`
        });
      }
      continue;
    }

    const normalized = normalizeByType(def, raw);
    snapshots.push({
      attributeId: def._id,
      key: def.key,
      label: def.label,
      type: def.type,
      value: normalized.value,
      displayValue: normalized.displayValue,
      values: normalized.values,
      isFilterable: Boolean(def.isFilterable),
      isSearchable: Boolean(def.isSearchable),
      displayOrder: def.displayOrder || 0
    });
  }

  if (missing.length > 0) {
    const labels = missing.map((m) => m.field).join(', ');
    throw ApiError.unprocessableEntity(`Please fill required attributes: ${labels}`, missing);
  }

  snapshots.sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));
  const legacyAttributes = snapshots.map((s) => ({
    name: s.label,
    value: s.displayValue !== '' ? s.displayValue : (typeof s.value === 'string' ? s.value : JSON.stringify(s.value))
  }));

  return { snapshots, legacyAttributes };
};

/* ------------------------------------------------------------------ */
/* Product specifications for storefront detail                        */
/* ------------------------------------------------------------------ */

const slugKey = (text) => String(text || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

const buildSpecifications = async (product, viewer = {}) => {
  const obj = typeof product.toObject === 'function' ? product.toObject({ virtuals: true }) : product;
  const snapshots = Array.isArray(obj.attributeValues) ? obj.attributeValues : [];
  const legacy = Array.isArray(obj.attributes) ? obj.attributes : [];

  const sellerId = obj.seller && obj.seller._id ? String(obj.seller._id) : (obj.seller ? String(obj.seller) : '');
  const isPrivileged = Boolean(
    viewer.isAdminRequest || (viewer.sellerId && sellerId && String(viewer.sellerId) === sellerId)
  );

  const categoryId = obj.category && obj.category._id ? obj.category._id : obj.category;
  const subcategoryId = obj.subcategory && obj.subcategory._id ? obj.subcategory._id : obj.subcategory;

  let activeDefs = [];
  if (categoryId) {
    activeDefs = await getActiveDefinitionsForProduct(categoryId, subcategoryId);
  }
  const defById = new Map(activeDefs.map((d) => [String(d._id), d]));
  const defByKey = new Map(activeDefs.map((d) => [d.key, d]));

  const specs = [];
  const coveredLegacyNames = new Set();

  for (const snap of snapshots) {
    if (!snap || !snap.key) continue;
    const def = defById.get(String(snap.attributeId)) || defByKey.get(snap.key);
    // Mark this snapshot as covered before any visibility check so a hidden
    // snapshot never comes back through the legacy attributes fallback.
    coveredLegacyNames.add(String(snap.key).toLowerCase());
    coveredLegacyNames.add(String(snap.label || '').trim().toLowerCase());
    if (def) coveredLegacyNames.add(String(def.label).trim().toLowerCase());
    if (!isPrivileged && !def) {
      // Definition was deleted or deactivated: hide it from public responses.
      continue;
    }
    const displayValue = snap.displayValue !== undefined && snap.displayValue !== null && snap.displayValue !== ''
      ? String(snap.displayValue)
      : (Array.isArray(snap.values) && snap.values.length > 0
        ? snap.values.join(', ')
        : (snap.value !== undefined && snap.value !== null
          ? (typeof snap.value === 'object' ? JSON.stringify(snap.value) : String(snap.value))
          : ''));

    specs.push({
      attributeId: snap.attributeId,
      key: snap.key,
      label: def ? def.label : snap.label,
      type: def ? def.type : snap.type,
      value: snap.value,
      displayValue,
      displayOrder: def ? (def.displayOrder || 0) : (snap.displayOrder || 0),
      isFilterable: def ? Boolean(def.isFilterable) : Boolean(snap.isFilterable)
    });
  }

  specs.sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));

  const coveredLabels = new Set(specs.map((s) => String(s.label).trim().toLowerCase()));
  for (const attr of legacy) {
    if (!attr || !attr.name) continue;
    const nameLower = String(attr.name).trim().toLowerCase();
    if (coveredLegacyNames.has(nameLower) || coveredLabels.has(nameLower)) continue;
    specs.push({
      key: slugKey(attr.name) || 'attribute',
      label: attr.name,
      type: 'text',
      value: attr.value,
      displayValue: attr.value === undefined || attr.value === null ? '' : String(attr.value),
      displayOrder: 9999,
      isFilterable: false
    });
  }

  return specs;
};

/* ------------------------------------------------------------------ */
/* Public filter configuration                                         */
/* ------------------------------------------------------------------ */

const getFilterConfig = async (categoryId, { subcategory } = {}) => {
  await verifyCategoryExists(categoryId);
  if (subcategory) await verifySubcategoryBelongs(subcategory, categoryId);

  const defs = await getDefinitions(categoryId, { subcategory, filterableOnly: true });

  let countsByKey = {};
  let rangesByKey = {};
  if (defs.length > 0) {
    const keys = defs.map((d) => d.key);
    const baseMatch = {
      category: new mongoose.Types.ObjectId(String(categoryId)),
      status: { $in: PUBLIC_PRODUCT_STATUSES },
      approvalStatus: 'approved',
      isDeleted: { $ne: true }
    };
    if (subcategory) baseMatch.subcategory = new mongoose.Types.ObjectId(String(subcategory));
    const numericKeys = defs.filter((d) => d.type === 'number').map((d) => d.key);
    try {
      const facetPipeline = {
        $facet: {
          counts: [
            { $unwind: '$attributeValues' },
            { $match: { 'attributeValues.key': { $in: keys } } },
            { $unwind: { path: '$attributeValues.values', preserveNullAndEmptyArrays: false } },
            {
              $group: {
                _id: { key: '$attributeValues.key', value: '$attributeValues.values' },
                count: { $sum: 1 }
              }
            }
          ],
          ranges: [
            { $unwind: '$attributeValues' },
            { $match: { 'attributeValues.key': { $in: numericKeys } } },
            {
              $group: {
                _id: '$attributeValues.key',
                min: { $min: '$attributeValues.value' },
                max: { $max: '$attributeValues.value' }
              }
            }
          ]
        }
      };
      const [facet] = await Product.aggregate([{ $match: baseMatch }, facetPipeline]);
      for (const row of facet?.counts || []) {
        const { key, value } = row._id || {};
        if (!key || value === undefined || value === null) continue;
        if (!countsByKey[key]) countsByKey[key] = {};
        countsByKey[key][String(value)] = row.count;
      }
      for (const row of facet?.ranges || []) {
        if (row._id) rangesByKey[row._id] = { min: row.min, max: row.max };
      }
    } catch (err) {
      countsByKey = {};
      rangesByKey = {};
    }
  }

  const attributes = defs.map((def) => {
    const base = {
      key: def.key,
      label: def.label,
      type: def.type,
      subcategory: def.subcategory,
      required: Boolean(def.required),
      placeholder: def.placeholder || '',
      helpText: def.helpText || '',
      displayOrder: def.displayOrder || 0
    };
    if (isOptionType(def.type)) {
      const counts = countsByKey[def.key] || {};
      base.options = (def.options || []).map((opt) => ({
        label: opt.label,
        value: opt.value,
        count: counts[opt.value] || 0
      }));
    }
    if (def.type === 'number' || def.type === 'date') {
      base.min = def.min;
      base.max = def.max;
      if (def.type === 'number' && rangesByKey[def.key]) {
        base.facetMin = rangesByKey[def.key].min;
        base.facetMax = rangesByKey[def.key].max;
      }
    }
    if (def.type === 'toggle') {
      const counts = countsByKey[def.key] || {};
      base.options = [
        { label: 'Yes', value: 'true', count: counts.true || 0 },
        { label: 'No', value: 'false', count: counts.false || 0 }
      ];
    }
    return base;
  });

  return {
    category: categoryId,
    subcategory: subcategory || null,
    attributes
  };
};

/* ------------------------------------------------------------------ */
/* Dynamic query filters (attr_<key>, attr_<key>_min, attr_<key>_max)   */
/* ------------------------------------------------------------------ */

const toArray = (value) => {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value;
  return String(value).split(',');
};

const parseAttributeFilters = async (query = {}, categoryId = null) => {
  const attrKeys = Object.keys(query || {}).filter((k) => k.startsWith('attr_'));
  if (attrKeys.length === 0) return [];

  if (!categoryId || !mongoose.Types.ObjectId.isValid(String(categoryId))) {
    throw ApiError.badRequest('Select a category before using attribute filters');
  }

  const activeFilterable = await CategoryAttribute.find({
    category: categoryId,
    isActive: true,
    isFilterable: true
  }).lean();
  const allDefs = await CategoryAttribute.find({ category: categoryId }).lean();

  const allowedByKey = new Map(activeFilterable.map((d) => [d.key, d]));
  const anyByKey = new Map(allDefs.map((d) => [d.key, d]));

  const grouped = new Map();
  for (const queryKey of attrKeys) {
    let base = queryKey.slice('attr_'.length);
    let kind = 'eq';
    if (base.endsWith('_min')) {
      base = base.slice(0, -4);
      kind = 'min';
    } else if (base.endsWith('_max')) {
      base = base.slice(0, -4);
      kind = 'max';
    }
    if (!/^[a-z][a-z0-9_]*$/.test(base)) {
      throw ApiError.badRequest(`Invalid attribute filter: ${queryKey}`);
    }
    const entry = grouped.get(base) || { eq: undefined, min: undefined, max: undefined, present: false };
    if (kind === 'eq') entry.eq = query[queryKey];
    else entry[kind] = query[queryKey];
    entry.present = true;
    grouped.set(base, entry);
  }

  const conditions = [];
  for (const [key, entry] of grouped.entries()) {
    const def = allowedByKey.get(key);
    if (!def) {
      const known = anyByKey.get(key);
      if (known) {
        throw ApiError.badRequest(`Filter "${known.label}" is not available for filtering in this category`);
      }
      throw ApiError.badRequest(`Unknown attribute filter: ${key}`);
    }

    if (entry.eq !== undefined) {
      const rawValues = toArray(entry.eq).map((v) => String(v).trim()).filter((v) => v !== '');
      if (rawValues.length > 0) {
        let values = rawValues;
        if (isOptionType(def.type)) {
          values = rawValues.map((v) => {
            const option = findOption(def, v);
            if (!option) {
              throw ApiError.badRequest(`Invalid value "${v}" for filter "${def.label}"`);
            }
            return option.value;
          });
        } else if (def.type === 'toggle') {
          values = rawValues.map((v) => {
            const lower = v.toLowerCase();
            if (lower === 'true' || lower === 'yes' || lower === '1') return 'true';
            if (lower === 'false' || lower === 'no' || lower === '0') return 'false';
            throw ApiError.badRequest(`Invalid value "${v}" for filter "${def.label}"`);
          });
        } else if (def.type === 'number') {
          values = rawValues.map((v) => {
            const num = Number(v);
            if (!Number.isFinite(num)) throw ApiError.badRequest(`Invalid number "${v}" for filter "${def.label}"`);
            return String(num);
          });
        }
        conditions.push({
          attributeValues: {
            $elemMatch: { key: def.key, values: { $in: values } }
          }
        });
      }
    }

    const hasMin = entry.min !== undefined && String(entry.min).trim() !== '';
    const hasMax = entry.max !== undefined && String(entry.max).trim() !== '';
    if (hasMin || hasMax) {
      if (def.type !== 'number' && def.type !== 'date') {
        throw ApiError.badRequest(`Range filter is not supported for "${def.label}"`);
      }
      const range = {};
      if (def.type === 'number') {
        if (hasMin) {
          const min = Number(entry.min);
          if (!Number.isFinite(min)) throw ApiError.badRequest(`Invalid minimum value for "${def.label}"`);
          range.$gte = min;
        }
        if (hasMax) {
          const max = Number(entry.max);
          if (!Number.isFinite(max)) throw ApiError.badRequest(`Invalid maximum value for "${def.label}"`);
          range.$lte = max;
        }
      } else {
        const toIso = (value) => {
          const d = new Date(String(value).trim());
          if (Number.isNaN(d.getTime())) throw ApiError.badRequest(`Invalid date value for "${def.label}"`);
          return d.toISOString().slice(0, 10);
        };
        if (hasMin) range.$gte = toIso(entry.min);
        if (hasMax) range.$lte = toIso(entry.max);
      }
      conditions.push({
        attributeValues: {
          $elemMatch: { key: def.key, value: range }
        }
      });
    }
  }

  return conditions;
};

module.exports = {
  listAttributes,
  createAttribute,
  updateAttribute,
  deleteAttribute,
  reorderAttributes,
  getDefinitions,
  getActiveDefinitionsForProduct,
  validateAndBuildAttributeValues,
  buildSpecifications,
  getFilterConfig,
  parseAttributeFilters
};
