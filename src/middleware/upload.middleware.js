const multer = require('multer');
const ApiResponse = require('../utils/apiResponse');

const storage = multer.memoryStorage();

const imageFilter = (_req, file, cb) => {
  const allowedMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  if (allowedMimes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Only JPEG, PNG, WebP, and GIF images are allowed.'), false);
  }
};

// Banner images: JPG, JPEG, PNG and WEBP only (no GIF).
const bannerImageFilter = (_req, file, cb) => {
  const allowedMimes = ['image/jpeg', 'image/png', 'image/webp'];
  if (allowedMimes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Only JPEG, PNG and WebP images are allowed for banners.'), false);
  }
};

const documentFilter = (_req, file, cb) => {
  const allowedMimes = [
    'image/jpeg', 'image/png', 'image/webp',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ];
  if (allowedMimes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Only images, PDF, and DOC/DOCX files are allowed.'), false);
  }
};

const uploadImage = multer({
  storage,
  fileFilter: imageFilter,
  limits: { fileSize: 5 * 1024 * 1024 } // 5MB
});

const uploadDocument = multer({
  storage,
  fileFilter: documentFilter,
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB
});

const uploadBanner = multer({
  storage,
  fileFilter: bannerImageFilter,
  limits: { fileSize: 5 * 1024 * 1024, files: 8 } // 5MB per image, 8 images
});

const handleMulterError = (err, _req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return ApiResponse.error(res, 'File size exceeds the allowed limit.', 413, 'FILE_TOO_LARGE');
    }
    if (err.code === 'LIMIT_UNEXPECTED_FILE') {
      return ApiResponse.error(res, 'Unexpected file field.', 400, 'UNEXPECTED_FILE');
    }
    return ApiResponse.error(res, err.message, 400, 'UPLOAD_ERROR');
  }
  if (err) {
    return ApiResponse.error(res, err.message, 400, 'UPLOAD_ERROR');
  }
  next();
};

module.exports = {
  // Pre-configured middleware (common field names)
  uploadSingleImage: uploadImage.single('image'),
  uploadMultipleImages: uploadImage.array('images', 15),
  uploadSingleDocument: uploadDocument.single('document'),
  uploadMultipleDocuments: uploadDocument.array('documents', 10),
  uploadBannerImages: uploadBanner.array('images', 8),
  // Factory functions for custom field names
  uploadSingle: (fieldName) => uploadImage.single(fieldName),
  uploadMultiple: (fieldName, maxCount = 10) => uploadImage.array(fieldName, maxCount),
  handleMulterError
};
