/**
 * @file Stock Alert Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const stockAlertService = require('../services/stockAlert.service');

const subscribe = catchAsync(async (req, res) => {
  const alert = await stockAlertService.subscribe(req.user._id, req.params.id);
  ApiResponse.success(
    res,
    'You will be notified when this product is back in stock',
    alert,
    201
  );
});

const unsubscribe = catchAsync(async (req, res) => {
  await stockAlertService.unsubscribe(req.user._id, req.params.id);
  ApiResponse.success(res, 'Stock alert removed');
});

const getStatus = catchAsync(async (req, res) => {
  const status = await stockAlertService.getStatus(req.user._id, req.params.id);
  ApiResponse.success(res, 'Stock alert status fetched', status);
});

module.exports = { subscribe, unsubscribe, getStatus };
