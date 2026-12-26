/**
 * @file Category Routes
 */
const router = require('express').Router();
const categoryController = require('../controllers/category.controller');
const categoryAttributeController = require('../controllers/categoryAttribute.controller');
const { verifyJWT, requireRole, optionalAuth } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate.middleware');
const categoryValidator = require('../validators/category.validator');
const categoryAttributeValidator = require('../validators/categoryAttribute.validator');
const { uploadSingleImage } = require('../middleware/upload.middleware');

// Public
router.get('/', categoryController.getCategories);
router.get('/stats', verifyJWT, requireRole('admin', 'super_admin'), categoryController.getCategoryStats);
router.get('/with-subcategories', categoryController.getCategoriesWithSubcategories);
router.get('/:id/attributes', optionalAuth, categoryAttributeController.listAttributes);
router.get('/:id/filters', categoryAttributeController.getFilterConfig);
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

// Admin: dynamic category attributes
router.post('/:id/attributes',
  verifyJWT, requireRole('admin', 'super_admin'),
  validate(categoryAttributeValidator.createAttribute),
  categoryAttributeController.createAttribute
);

router.put('/:id/attributes/reorder',
  verifyJWT, requireRole('admin', 'super_admin'),
  validate(categoryAttributeValidator.reorderAttributes),
  categoryAttributeController.reorderAttributes
);

router.put('/:id/attributes/:attrId',
  verifyJWT, requireRole('admin', 'super_admin'),
  validate(categoryAttributeValidator.updateAttribute),
  categoryAttributeController.updateAttribute
);

router.delete('/:id/attributes/:attrId',
  verifyJWT, requireRole('admin', 'super_admin'),
  categoryAttributeController.deleteAttribute
);

module.exports = router;
