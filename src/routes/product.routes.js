/**
 * @file Product Routes
 */
const router = require('express').Router();
const productController = require('../controllers/product.controller');
const stockAlertController = require('../controllers/stockAlert.controller');
const { verifyJWT, requireRole, attachSeller, optionalAuth, requireKycApproved } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate.middleware');
const productValidator = require('../validators/product.validator');
const { getSellerSubscription, requireActiveSubscription, checkProductLimit } = require('../middleware/subscription.middleware');
const { uploadMultipleImages } = require('../middleware/upload.middleware');

// Seller: get own products (must be BEFORE /:id to avoid conflict)
router.get('/seller/my-products',
  verifyJWT, requireRole('seller'), attachSeller,
  productController.getSellerProducts
);

// Public routes
router.get('/', optionalAuth, productController.getProducts);
router.get('/search', optionalAuth, productController.getProducts);
router.get('/compare', optionalAuth, productController.compareProducts);
router.get('/featured', productController.getFeaturedProducts);
router.get('/trending', productController.getTrendingProducts);
router.get('/slug/:slug', optionalAuth, productController.getProductBySlug);
router.get('/:id/price-history', productController.getPriceHistory);
router.get('/:id/stock-alert', verifyJWT, stockAlertController.getStatus);
router.post('/:id/stock-alert', verifyJWT, stockAlertController.subscribe);
router.delete('/:id/stock-alert', verifyJWT, stockAlertController.unsubscribe);
router.get('/:id', optionalAuth, productController.getProductById);
router.get('/:id/related', productController.getRelatedProducts);

// Seller routes
router.post('/',
  verifyJWT, requireRole('seller'), attachSeller, requireKycApproved,
  getSellerSubscription, requireActiveSubscription, checkProductLimit,
  uploadMultipleImages,
  validate(productValidator.createProduct),
  productController.createProduct
);

router.put('/:id',
  verifyJWT, requireRole('seller'),
  getSellerSubscription, requireActiveSubscription,
  uploadMultipleImages,
  validate(productValidator.updateProduct),
  productController.updateProduct
);

router.delete('/:id',
  verifyJWT, requireRole('seller'), attachSeller,
  productController.deleteProduct
);

module.exports = router;
