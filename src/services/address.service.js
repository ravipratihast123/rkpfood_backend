/**
 * @file Address Service
 */
const { Address, User } = require('../models');
const ApiError = require('../utils/apiError');

const normalizeAddressData = (data) => {
  const normalized = { ...data };
  if (!normalized.name && normalized.fullName) {
    normalized.name = normalized.fullName;
  }
  if (!normalized.street && normalized.addressLine1) {
    normalized.street = normalized.addressLine1;
  }
  if (!normalized.landmark && normalized.addressLine2) {
    normalized.landmark = normalized.addressLine2;
  }
  if (!normalized.pincode && (normalized.postalCode || normalized.zipCode)) {
    normalized.pincode = String(normalized.postalCode || normalized.zipCode);
  }
  return normalized;
};

const createAddress = async (userId, data) => {
  const addressPayload = normalizeAddressData(data);
  if (addressPayload.isDefault) {
    await Address.updateMany({ user: userId }, { isDefault: false });
  }
  const address = await Address.create({ ...addressPayload, user: userId });
  if (addressPayload.isDefault) {
    await User.findByIdAndUpdate(userId, { defaultAddress: address._id });
  }
  return address;
};

const updateAddress = async (addressId, userId, data) => {
  const address = await Address.findOne({ _id: addressId, user: userId });
  if (!address) {
    const exists = await Address.exists({ _id: addressId });
    if (exists) throw ApiError.forbidden('You do not have permission to access this address');
    throw ApiError.notFound('Address not found');
  }
  const addressPayload = normalizeAddressData(data);
  if (addressPayload.isDefault) {
    await Address.updateMany({ user: userId, _id: { $ne: addressId } }, { isDefault: false });
    await User.findByIdAndUpdate(userId, { defaultAddress: addressId });
  }
  Object.assign(address, addressPayload);
  await address.save();
  return address;
};

const deleteAddress = async (addressId, userId) => {
  const address = await Address.findOneAndDelete({ _id: addressId, user: userId });
  if (!address) {
    const exists = await Address.exists({ _id: addressId });
    if (exists) throw ApiError.forbidden('You do not have permission to access this address');
    throw ApiError.notFound('Address not found');
  }
  if (address.isDefault) {
    const next = await Address.findOne({ user: userId }).sort({ createdAt: -1 });
    await User.findByIdAndUpdate(userId, { defaultAddress: next ? next._id : null });
    if (next) { next.isDefault = true; await next.save(); }
  }
  return true;
};

const getAddresses = async (userId) => {
  return Address.find({ user: userId }).sort({ isDefault: -1, createdAt: -1 }).lean();
};

const getAddressById = async (addressId, userId) => {
  const address = await Address.findOne({ _id: addressId, user: userId });
  if (!address) {
    const exists = await Address.exists({ _id: addressId });
    if (exists) throw ApiError.forbidden('You do not have permission to access this address');
    throw ApiError.notFound('Address not found');
  }
  return address;
};

const setDefaultAddress = async (addressId, userId) => {
  await Address.updateMany({ user: userId }, { isDefault: false });
  const address = await Address.findOneAndUpdate({ _id: addressId, user: userId }, { isDefault: true }, { new: true });
  if (!address) {
    const exists = await Address.exists({ _id: addressId });
    if (exists) throw ApiError.forbidden('You do not have permission to access this address');
    throw ApiError.notFound('Address not found');
  }
  await User.findByIdAndUpdate(userId, { defaultAddress: address._id });
  return address;
};

module.exports = { createAddress, updateAddress, deleteAddress, getAddresses, getAddressById, setDefaultAddress };
