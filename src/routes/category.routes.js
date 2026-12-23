/**
 * @file Category Routes
 */
const router = require('express').Router();
const categoryController = require('../controllers/category.controller');
const { verifyJWT, requireRole } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate.middleware');
const categoryValidator = require('../validators/category.validator');
const { uploadSingleImage } = require('../middleware/upload.middleware');

// Public
router.get('/', categoryController.getCategories);
router.get('/stats', verifyJWT, requireRole('admin', 'super_admin'), categoryController.getCategoryStats);
router.get('/with-subcategories', categoryController.getCategoriesWithSubcategories);
router.get('/:id/products', categoryController.getCategoryProducts);
router.get('/:id', categoryController.getCategoryById);

// Admin
router.post('/',
  verifyJWT, requireRole('admin', 'super_admin'),
  uploadSingleImage,
  validate(categoryValidator.createCategory),
  categoryController.createCategory
);

router.put('/:id',
  verifyJWT, requireRole('admin', 'super_admin'),
  uploadSingleImage,
  validate(categoryValidator.updateCategory),
  categoryController.updateCategory
);

router.delete('/:id',
  verifyJWT, requireRole('admin', 'super_admin'),
  categoryController.deleteCategory
);

module.exports = router;
