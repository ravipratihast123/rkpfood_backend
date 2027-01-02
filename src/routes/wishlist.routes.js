/**
 * @file Wishlist Routes
 */
const router = require('express').Router();
const wishlistController = require('../controllers/wishlist.controller');
const { verifyJWT, requireRole } = require('../middleware/auth.middleware');

router.use(verifyJWT, requireRole('customer'));

router.get('/', wishlistController.getWishlist);
router.post('/', wishlistController.addToWishlist);
router.post('/add', wishlistController.addToWishlist);
router.delete('/remove/:productId', wishlistController.removeFromWishlist);
router.delete('/remove', wishlistController.removeFromWishlist);
router.post('/remove/:productId', wishlistController.removeFromWishlist);
router.post('/remove', wishlistController.removeFromWishlist);
router.delete('/:productId', wishlistController.removeFromWishlist);
router.get('/check/:productId', wishlistController.isInWishlist);
router.delete('/', wishlistController.clearWishlist);
router.get('/count', wishlistController.getWishlistCount);

module.exports = router;
