/**
 * @file Review Routes
 */
const router = require('express').Router();
const reviewController = require('../controllers/review.controller');
const { verifyJWT } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate.middleware');
const reviewValidator = require('../validators/review.validator');
const { uploadMultiple } = require('../middleware/upload.middleware');

// Public
router.get('/product/:productId', reviewController.getProductReviews);
router.get('/product/:productId/stats', reviewController.getReviewStats);

// Authenticated
router.post('/',
  verifyJWT,
  uploadMultiple('images', 5),
  validate(reviewValidator.createReview),
  reviewController.createReview
);

router.put('/:id',
  verifyJWT,
  uploadMultiple('images', 5),
  validate(reviewValidator.updateReview),
  reviewController.updateReview
);

router.delete('/:id', verifyJWT, reviewController.deleteReview);

module.exports = router;
