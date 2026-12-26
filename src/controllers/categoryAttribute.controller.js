/**
 * @file Category Attribute Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const categoryAttributeService = require('../services/categoryAttribute.service');

const isAdminUser = (user) => Boolean(user && ['admin', 'super_admin'].includes(user.role));

const listAttributes = catchAsync(async (req, res) => {
  const admin = isAdminUser(req.user);
  const includeInactive = req.query.includeInactive === 'true' && admin;
  const filterableOnly = req.query.filterable === 'true';
  const attributes = await categoryAttributeService.listAttributes(req.params.id, {
    subcategory: req.query.subcategory,
    includeInactive,
    filterableOnly,
    categoryLevelOnly: !admin && !req.query.subcategory
  });
  ApiResponse.success(res, 'Category attributes fetched', attributes);
});

const createAttribute = catchAsync(async (req, res) => {
  const attribute = await categoryAttributeService.createAttribute(
    req.params.id,
    req.body,
    req.user ? req.user._id : null
  );
  ApiResponse.success(res, 'Attribute created', attribute, 201);
});

const updateAttribute = catchAsync(async (req, res) => {
  const attribute = await categoryAttributeService.updateAttribute(
    req.params.id,
    req.params.attrId,
    req.body,
    req.user ? req.user._id : null
  );
  ApiResponse.success(res, 'Attribute updated', attribute);
});

const deleteAttribute = catchAsync(async (req, res) => {
  await categoryAttributeService.deleteAttribute(req.params.id, req.params.attrId);
  ApiResponse.success(res, 'Attribute deleted');
});

const reorderAttributes = catchAsync(async (req, res) => {
  const attributes = await categoryAttributeService.reorderAttributes(
    req.params.id,
    req.body.order,
    req.user ? req.user._id : null
  );
  ApiResponse.success(res, 'Attributes reordered', attributes);
});

const getFilterConfig = catchAsync(async (req, res) => {
  const config = await categoryAttributeService.getFilterConfig(req.params.id, {
    subcategory: req.query.subcategory
  });
  ApiResponse.success(res, 'Category filters fetched', config);
});

module.exports = {
  listAttributes,
  createAttribute,
  updateAttribute,
  deleteAttribute,
  reorderAttributes,
  getFilterConfig
};
