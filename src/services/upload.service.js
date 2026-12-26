/**
 * @file Upload Service
 * @description Handles Cloudinary image/document uploads and deletions (server-side only)
 */

const { cloudinary } = require('../config/cloudinary');
const ApiError = require('../utils/apiError');
const logger = require('../utils/logger');

const detectImageMime = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  // JPEG
  if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) return 'image/jpeg';
  // PNG
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) return 'image/png';
  // WEBP (RIFF....WEBP)
  if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
      buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50) return 'image/webp';
  return null;
};

const uploadImage = async (file, folder = 'general', options = {}) => {
  if (!file || !file.buffer) {
    throw ApiError.badRequest('No file provided');
  }

  const detected = detectImageMime(file.buffer);
  const allowed = ['image/jpeg', 'image/png', 'image/webp'];
  if (!detected || !allowed.includes(detected)) {
    throw ApiError.badRequest('Unsupported or invalid image format');
  }
  if (file.mimetype && file.mimetype !== detected) {
    // allow jpeg/jpg alias
    if (!(file.mimetype === 'image/jpg' && detected === 'image/jpeg')) {
      throw ApiError.badRequest('MIME type does not match file content');
    }
  }

  const minWidth = options.minWidth || 1;
  const minHeight = options.minHeight || 1;
  const maxWidth = options.maxWidth || 10000;
  const maxHeight = options.maxHeight || 10000;

  const uploadOptions = {
    folder: `ecommerce/${folder}`,
    resource_type: 'image',
    transformation: options.transformation || [
      { width: 1200, height: 1200, crop: 'limit', quality: 'auto:good', fetch_format: 'auto' }
    ],
    ...options
  };

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(uploadOptions, async (error, result) => {
      if (error) {
        logger.error('Cloudinary upload failed:', error);
        reject(ApiError.internal('Image upload failed'));
        return;
      }
      const w = result.width || 0;
      const h = result.height || 0;
      if (w < minWidth || h < minHeight || w > maxWidth || h > maxHeight) {
        try { await cloudinary.uploader.destroy(result.public_id); } catch (_) {}
        reject(ApiError.badRequest(`Image dimensions must be between ${minWidth}x${minHeight} and ${maxWidth}x${maxHeight}`));
        return;
      }
      resolve({
        publicId: result.public_id,
        secureUrl: result.secure_url,
        width: result.width,
        height: result.height,
        format: result.format,
        bytes: result.bytes
      });
    });
    stream.end(file.buffer);
  });
};

const uploadMultipleImages = async (files, folder = 'general', options = {}) => {
  if (!files || files.length === 0) {
    throw ApiError.badRequest('No files provided');
  }
  const results = [];
  for (const file of files) {
    const result = await uploadImage(file, folder, options);
    results.push(result);
  }
  return results;
};

const deleteImage = async (publicId) => {
  if (!publicId) return;
  try {
    const result = await cloudinary.uploader.destroy(publicId);
    return result;
  } catch (error) {
    logger.error(`Failed to delete image ${publicId}:`, error);
  }
};

const deleteMultipleImages = async (publicIds) => {
  if (!publicIds || publicIds.length === 0) return;
  const results = [];
  for (const publicId of publicIds) {
    const result = await deleteImage(publicId);
    results.push(result);
  }
  return results;
};

const uploadDocument = async (file, folder = 'documents') => {
  if (!file || !file.buffer) {
    throw ApiError.badRequest('No file provided');
  }

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: `ecommerce/${folder}`,
        resource_type: 'auto',
        type: 'private',
        access_mode: 'authenticated',
        allowed_formats: ['pdf', 'jpg', 'jpeg', 'png', 'webp']
      },
      (error, result) => {
        if (error) {
          logger.error('Cloudinary document upload failed:', error);
          reject(ApiError.internal('Document upload failed'));
          return;
        }
        resolve({
          publicId: result.public_id,
          secureUrl: result.secure_url,
          format: result.format,
          bytes: result.bytes,
          resourceType: result.resource_type
        });
      }
    );
    stream.end(file.buffer);
  });
};

const uploadFile = async (file, folder = 'product-attributes') => {
  if (!file || !file.buffer) {
    throw ApiError.badRequest('No file provided');
  }

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: `ecommerce/${folder}`,
        resource_type: 'auto'
      },
      (error, result) => {
        if (error) {
          logger.error('Cloudinary file upload failed:', error);
          reject(ApiError.internal('File upload failed'));
          return;
        }
        resolve({
          publicId: result.public_id,
          secureUrl: result.secure_url,
          format: result.format,
          bytes: result.bytes,
          originalName: file.originalname || null,
          resourceType: result.resource_type
        });
      }
    );
    stream.end(file.buffer);
  });
};

const validatePdfBuffer = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 100) {
    return false;
  }
  return buffer.subarray(0, 5).equals(Buffer.from('%PDF-'));
};

const uploadRawPdfBuffer = async (buffer, folder = 'invoices', publicId = null) => {
  if (!validatePdfBuffer(buffer)) {
    throw ApiError.badRequest('Invalid PDF content: missing %PDF- header');
  }

  return new Promise((resolve, reject) => {
    const uploadOptions = {
      folder: `ecommerce/${folder}`,
      resource_type: 'raw',
      format: 'pdf',
      overwrite: true
    };
    if (publicId) {
      uploadOptions.public_id = publicId;
    }

    const stream = cloudinary.uploader.upload_stream(uploadOptions, (error, result) => {
      if (error || !result?.secure_url) {
        logger.error('Cloudinary raw PDF upload failed:', error);
        reject(ApiError.internal(error?.message || 'Cloudinary PDF upload failed'));
        return;
      }
      resolve({
        publicId: result.public_id,
        secureUrl: result.secure_url,
        bytes: result.bytes,
        resourceType: result.resource_type
      });
    });
    stream.end(buffer);
  });
};

const getSignedDocumentUrl = (publicId, resourceType = 'image', expiresInSeconds = 300) => {
  const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds;
  return cloudinary.utils.url(publicId, {
    resource_type: resourceType || 'image',
    type: 'private',
    sign_url: true,
    expires_at: expiresAt,
  });
};

module.exports = {
  getSignedDocumentUrl,
  uploadImage,
  uploadMultipleImages,
  deleteImage,
  deleteMultipleImages,
  uploadDocument,
  uploadFile,
  validatePdfBuffer,
  uploadRawPdfBuffer
};
