/**
 * @file Upload Controller
 */
const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/apiResponse');
const uploadService = require('../services/upload.service');

const uploadImage = catchAsync(async (req, res) => {
  if (!req.file) {
    return ApiResponse.error(res, 'No file provided', 400, 'NO_FILE');
  }
  const folder = req.body.folder || 'general';
  const result = await uploadService.uploadImage(req.file, folder);
  ApiResponse.success(res, 'Image uploaded', result, 201);
});

const uploadMultipleImages = catchAsync(async (req, res) => {
  if (!req.files || req.files.length === 0) {
    return ApiResponse.error(res, 'No files provided', 400, 'NO_FILES');
  }
  const folder = req.body.folder || 'general';
  const results = await uploadService.uploadMultipleImages(req.files, folder);
  ApiResponse.success(res, 'Images uploaded', results, 201);
});

const deleteImage = catchAsync(async (req, res) => {
  await uploadService.deleteImage(req.body.publicId);
  ApiResponse.success(res, 'Image deleted');
});

const deleteMultipleImages = catchAsync(async (req, res) => {
  await uploadService.deleteMultipleImages(req.body.publicIds);
  ApiResponse.success(res, 'Images deleted');
});

const uploadDocument = catchAsync(async (req, res) => {
  if (!req.file) {
    return ApiResponse.error(res, 'No file provided', 400, 'NO_FILE');
  }
  const folder = req.body.folder || 'documents';
  const result = await uploadService.uploadDocument(req.file, folder);
  ApiResponse.success(res, 'Document uploaded', result, 201);
});

const uploadFile = catchAsync(async (req, res) => {
  if (!req.file) {
    return ApiResponse.error(res, 'No file provided', 400, 'NO_FILE');
  }
  const folder = req.body.folder || 'product-attributes';
  const result = await uploadService.uploadFile(req.file, folder);
  ApiResponse.success(res, 'File uploaded', result, 201);
});

module.exports = { uploadImage, uploadMultipleImages, deleteImage, deleteMultipleImages, uploadDocument, uploadFile };
