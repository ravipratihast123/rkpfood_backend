/**
 * @file Upload Routes
 */
const router = require('express').Router();
const uploadController = require('../controllers/upload.controller');
const { verifyJWT, requireRole } = require('../middleware/auth.middleware');
const { uploadSingleImage, uploadMultipleImages, uploadSingleDocument, handleMulterError } = require('../middleware/upload.middleware');

router.use(verifyJWT);

router.post('/image', uploadSingleImage, handleMulterError, uploadController.uploadImage);
router.post('/images', uploadMultipleImages, handleMulterError, uploadController.uploadMultipleImages);
router.post('/document', uploadSingleDocument, handleMulterError, uploadController.uploadDocument);
router.post('/file', uploadSingleDocument, handleMulterError, uploadController.uploadFile);
router.delete('/image', uploadController.deleteImage);
router.delete('/images', uploadController.deleteMultipleImages);

module.exports = router;
