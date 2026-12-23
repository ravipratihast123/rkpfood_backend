/**
 * @file Cloudinary Configuration and Utilities
 * @description Cloudinary v2 setup and helper functions for media upload, deletion, and folder management
 */

const { v2: cloudinary } = require('cloudinary');
const streamifier = require('stream');
const config = require('./index');

// Initialize Cloudinary
cloudinary.config({
  cloud_name: config.cloudinary.cloudName,
  api_key: config.cloudinary.apiKey,
  api_secret: config.cloudinary.apiSecret,
  secure: true
});

/**
 * Upload a file buffer to Cloudinary using upload_stream
 * @param {Buffer} buffer - File buffer from multer memory storage
 * @param {Object} [options={}] - Cloudinary upload options
 * @param {string} [options.folder='ecommerce'] - Target folder path
 * @param {string} [options.resource_type='image'] - Resource type ('image', 'raw', 'video', 'auto')
 * @param {Array<Object>} [options.transformation=[]] - Transformation pipeline
 * @returns {Promise<Object>} Cloudinary upload result
 */
const uploadStream = (buffer, options = {}) => {
  return new Promise((resolve, reject) => {
    const uploadOptions = {
      folder: options.folder || config.cloudinary.defaultFolder,
      resource_type: options.resource_type || 'image',
      ...options
    };

    const stream = cloudinary.uploader.upload_stream(uploadOptions, (error, result) => {
      if (error) {
        return reject(error);
      }
      resolve({
        publicId: result.public_id,
        secureUrl: result.secure_url,
        url: result.url,
        format: result.format,
        width: result.width,
        height: result.height,
        bytes: result.bytes,
        resourceType: result.resource_type,
        createdAt: result.created_at
      });
    });

    const readable = new streamifier.Readable();
    readable._read = () => {};
    readable.push(buffer);
    readable.push(null);
    readable.pipe(stream);
  });
};

/**
 * Delete a single resource from Cloudinary
 * @param {string} publicId - Cloudinary public ID
 * @param {Object} [options={}] - Cloudinary destroy options
 * @returns {Promise<Object>} Deletion result
 */
const deleteResource = async (publicId, options = {}) => {
  try {
    const result = await cloudinary.uploader.destroy(publicId, {
      invalidate: true,
      ...options
    });
    return result;
  } catch (error) {
    throw error;
  }
};

/**
 * Delete multiple resources from Cloudinary
 * @param {Array<string>} publicIds - Array of public IDs to delete
 * @returns {Promise<Object>} Batch deletion result
 */
const deleteResources = async (publicIds) => {
  try {
    if (!publicIds || !publicIds.length) {
      return { deleted: {} };
    }
    const result = await cloudinary.api.delete_resources(publicIds, {
      invalidate: true
    });
    return result;
  } catch (error) {
    throw error;
  }
};

/**
 * Create a folder in Cloudinary
 * @param {string} folderPath - Path of the folder to create
 * @returns {Promise<Object>}
 */
const createFolder = async (folderPath) => {
  try {
    return await cloudinary.api.create_folder(folderPath);
  } catch (error) {
    throw error;
  }
};

/**
 * Delete a folder in Cloudinary
 * @param {string} folderPath - Path of the folder to delete
 * @returns {Promise<Object>}
 */
const deleteFolder = async (folderPath) => {
  try {
    return await cloudinary.api.delete_folder(folderPath);
  } catch (error) {
    throw error;
  }
};

/**
 * List resources inside a Cloudinary folder
 * @param {string} folderPath - Folder path
 * @param {Object} [options={}] - Search/listing options
 * @returns {Promise<Object>}
 */
const getFolderResources = async (folderPath, options = {}) => {
  try {
    return await cloudinary.api.resources({
      type: 'upload',
      prefix: folderPath,
      max_results: options.max_results || 50,
      ...options
    });
  } catch (error) {
    throw error;
  }
};

module.exports = {
  cloudinary,
  uploadStream,
  deleteResource,
  deleteResources,
  createFolder,
  deleteFolder,
  getFolderResources
};
