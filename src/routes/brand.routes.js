/**
 * @file Brand Routes
 */
const router = require('express').Router();
const brandController = require('../controllers/brand.controller');
const { verifyJWT, requireRole } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate.middleware');
const brandValidator = require('../validators/brand.validator');
const { uploadSingle } = require('../middleware/upload.middleware');

// Public
router.get('/', brandController.getBrands);
router.get('/active', brandController.getAllActiveBrands);
router.get('/:id', brandController.getBrandById);

// Admin
router.post('/',
  verifyJWT, requireRole('admin', 'super_admin'),
  uploadSingle('logo'),
  validate(brandValidator.createBrand),
  brandController.createBrand
);

router.put('/:id',
  verifyJWT, requireRole('admin', 'super_admin'),
  uploadSingle('logo'),
  validate(brandValidator.updateBrand),
  brandController.updateBrand
);

router.delete('/:id',
  verifyJWT, requireRole('admin', 'super_admin'),
  brandController.deleteBrand
);

module.exports = router;
