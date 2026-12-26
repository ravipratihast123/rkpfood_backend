/**
 * @file Category Attribute Validator Schemas
 * @description Joi validation schemas for dynamic category attribute configuration
 */

const Joi = require('joi');
const { mongoId } = require('./common.validator');
const { ATTRIBUTE_TYPES, OPTION_ATTRIBUTE_TYPES } = require('../models/categoryAttribute.model');

const optionSchema = Joi.object({
  label: Joi.string().trim().min(1).max(120).required(),
  value: Joi.string().trim().min(1).max(120).required()
});

const optionTypes = Joi.string().valid(...OPTION_ATTRIBUTE_TYPES);

const validateOptions = (value, helpers) => {
  if (!Array.isArray(value) || value.length === 0) return value;
  const seenValues = new Set();
  const seenLabels = new Set();
  for (const opt of value) {
    const v = String(opt.value || '').trim().toLowerCase();
    const l = String(opt.label || '').trim().toLowerCase();
    if (!v || !l) {
      return helpers.error('any.custom', { message: 'Each option needs a label and a value' });
    }
    if (seenValues.has(v)) {
      return helpers.error('any.custom', { message: `Duplicate option value: ${opt.value}` });
    }
    if (seenLabels.has(l)) {
      return helpers.error('any.custom', { message: `Duplicate option label: ${opt.label}` });
    }
    seenValues.add(v);
    seenLabels.add(l);
  }
  return value;
};

const validateRegex = (value, helpers) => {
  if (value === null || value === undefined || value === '') return value;
  try {
    // eslint-disable-next-line no-new
    new RegExp(value);
  } catch (err) {
    return helpers.error('any.custom', { message: 'Regex pattern is not valid' });
  }
  return value;
};

const validateRange = (value, helpers) => {
  if (!value || typeof value !== 'object') return value;
  if (value.min !== null && value.min !== undefined && value.max !== null && value.max !== undefined && value.min > value.max) {
    return helpers.error('any.custom', { message: 'Minimum value cannot be greater than maximum value' });
  }
  if (value.minLength !== null && value.minLength !== undefined && value.maxLength !== null && value.maxLength !== undefined && value.minLength > value.maxLength) {
    return helpers.error('any.custom', { message: 'Minimum length cannot be greater than maximum length' });
  }
  return value;
};

const baseFields = {
  key: Joi.string().trim().lowercase().pattern(/^[a-z][a-z0-9_]*$/)
    .messages({ 'string.pattern.base': 'Attribute key must start with a letter and can contain only lowercase letters, numbers and underscores' }),
  label: Joi.string().trim().min(1).max(120),
  type: Joi.string().valid(...ATTRIBUTE_TYPES),
  subcategory: mongoId.allow(null),
  required: Joi.boolean(),
  placeholder: Joi.string().trim().allow('', null).max(200),
  defaultValue: Joi.any(),
  options: Joi.array().items(optionSchema).custom(validateOptions),
  min: Joi.number().allow(null),
  max: Joi.number().allow(null),
  minLength: Joi.number().integer().min(0).allow(null),
  maxLength: Joi.number().integer().min(0).allow(null),
  regex: Joi.string().allow('', null).custom(validateRegex),
  helpText: Joi.string().trim().allow('', null).max(500),
  displayOrder: Joi.number().integer().min(0),
  isActive: Joi.boolean(),
  isFilterable: Joi.boolean(),
  isSearchable: Joi.boolean()
};

const createAttribute = Joi.object({
  ...baseFields,
  key: baseFields.key.required(),
  label: baseFields.label.required(),
  type: baseFields.type.required(),
  options: Joi.array().items(optionSchema).custom(validateOptions)
    .when('type', {
      is: optionTypes,
      then: Joi.array().items(optionSchema).min(1).required()
        .messages({
          'array.min': 'Add at least one option for this field type',
          'any.required': 'Options are required for this field type'
        }),
      otherwise: Joi.array().items(optionSchema).max(0).default([])
        .messages({ 'array.max': 'Options are only allowed for dropdown, radio, multi-select and checkbox fields' })
    })
})
  .custom(validateRange)
  .messages({ 'any.custom': '{{#message}}' });

const updateAttribute = Joi.object(baseFields)
  .min(1)
  .custom(validateRange)
  .messages({
    'object.min': 'At least one field is required to update',
    'any.custom': '{{#message}}'
  });

const reorderAttributes = Joi.object({
  order: Joi.array().items(mongoId.required()).min(1).required()
    .messages({ 'any.required': 'Attribute order is required' })
});

module.exports = {
  createAttribute,
  updateAttribute,
  reorderAttributes
};
