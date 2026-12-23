/**
 * @file Address Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const addressService = require('../services/address.service');

const getAddresses = catchAsync(async (req, res) => {
  const addresses = await addressService.getAddresses(req.user._id);
  ApiResponse.success(res, 'Addresses fetched', addresses);
});

const getAddressById = catchAsync(async (req, res) => {
  const address = await addressService.getAddressById(req.params.id, req.user._id);
  ApiResponse.success(res, 'Address fetched', address);
});

const createAddress = catchAsync(async (req, res) => {
  const address = await addressService.createAddress(req.user._id, req.body);
  ApiResponse.success(res, 'Address created', address, 201);
});

const updateAddress = catchAsync(async (req, res) => {
  const address = await addressService.updateAddress(req.params.id, req.user._id, req.body);
  ApiResponse.success(res, 'Address updated', address);
});

const deleteAddress = catchAsync(async (req, res) => {
  await addressService.deleteAddress(req.params.id, req.user._id);
  ApiResponse.success(res, 'Address deleted');
});

const setDefaultAddress = catchAsync(async (req, res) => {
  const address = await addressService.setDefaultAddress(req.params.id, req.user._id);
  ApiResponse.success(res, 'Default address set', address);
});

module.exports = { getAddresses, getAddressById, createAddress, updateAddress, deleteAddress, setDefaultAddress };
