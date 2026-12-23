/**
 * @file Subcategory Routes
 */
const router = require('express').Router();
const subcategoryController = require('../controllers/subcategory.controller');
const { verifyJWT, requireRole } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate.middleware');
const categoryValidator = require('../validators/category.validator');
const { uploadSingleImage } = require('../middleware/upload.middleware');

// Public
router.get('/', subcategoryController.getSubcategories);
router.get('/category/:categoryId', subcategoryController.getSubcategoriesByCategory);
router.get('/:id', subcategoryController.getSubcategoryById);

// Admin
router.post('/',
  verifyJWT, requireRole('admin', 'super_admin'),
  uploadSingleImage,
  validate(categoryValidator.createSubcategory),
  subcategoryController.createSubcategory
);

router.put('/:id',
  verifyJWT, requireRole('admin', 'super_admin'),
  uploadSingleImage,
  validate(categoryValidator.updateSubcategory),
  subcategoryController.updateSubcategory
);

router.delete('/:id',
  verifyJWT, requireRole('admin', 'super_admin'),
  subcategoryController.deleteSubcategory
);

module.exports = router;
