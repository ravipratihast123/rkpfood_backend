const mongoose = require('mongoose');

const { Schema } = mongoose;

const ATTRIBUTE_TYPES = [
  'text',
  'number',
  'textarea',
  'dropdown',
  'multi-select',
  'radio',
  'checkbox',
  'date',
  'color',
  'image',
  'file',
  'toggle',
  'dimensions'
];

const OPTION_ATTRIBUTE_TYPES = ['dropdown', 'multi-select', 'radio', 'checkbox'];

const attributeOptionSchema = new Schema(
  {
    label: { type: String, required: true, trim: true, maxlength: 120 },
    value: { type: String, required: true, trim: true, maxlength: 120 }
  },
  { _id: false }
);

/**
 * Category attribute definition.
 * Admins configure these per category (and optionally per subcategory).
 * Products store an inline snapshot of the values in Product.attributeValues.
 */
const categoryAttributeSchema = new Schema(
  {
    category: {
      type: Schema.Types.ObjectId,
      ref: 'Category',
      required: [true, 'Category is required'],
      index: true
    },
    subcategory: {
      type: Schema.Types.ObjectId,
      ref: 'Subcategory',
      default: null,
      index: true
    },
    key: {
      type: String,
      required: [true, 'Attribute key is required'],
      trim: true,
      lowercase: true,
      match: [/^[a-z][a-z0-9_]*$/, 'Attribute key must start with a letter and can contain only lowercase letters, numbers and underscores']
    },
    label: {
      type: String,
      required: [true, 'Attribute label is required'],
      trim: true,
      maxlength: [120, 'Attribute label cannot exceed 120 characters']
    },
    type: {
      type: String,
      required: [true, 'Attribute type is required'],
      enum: {
        values: ATTRIBUTE_TYPES,
        message: '{VALUE} is not a valid attribute type'
      }
    },
    required: { type: Boolean, default: false },
    placeholder: { type: String, trim: true, default: '', maxlength: 200 },
    defaultValue: { type: Schema.Types.Mixed, default: null },
    options: { type: [attributeOptionSchema], default: [] },
    min: { type: Number, default: null },
    max: { type: Number, default: null },
    minLength: { type: Number, default: null, min: 0 },
    maxLength: { type: Number, default: null, min: 0 },
    regex: { type: String, default: null },
    helpText: { type: String, trim: true, default: '', maxlength: 500 },
    displayOrder: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true, index: true },
    isFilterable: { type: Boolean, default: false },
    isSearchable: { type: Boolean, default: false },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

categoryAttributeSchema.index(
  { category: 1, subcategory: 1, key: 1 },
  { unique: true, name: 'category_attribute_unique_key' }
);
categoryAttributeSchema.index(
  { category: 1, subcategory: 1, isActive: 1, displayOrder: 1 },
  { name: 'category_attribute_lookup' }
);

const CategoryAttribute = mongoose.model('CategoryAttribute', categoryAttributeSchema);

module.exports = CategoryAttribute;
module.exports.ATTRIBUTE_TYPES = ATTRIBUTE_TYPES;
module.exports.OPTION_ATTRIBUTE_TYPES = OPTION_ATTRIBUTE_TYPES;
