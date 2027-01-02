/**
 * @file Cart Routes
 */
const router = require('express').Router();
const cartController = require('../controllers/cart.controller');
const { verifyJWT, requireRole } = require('../middleware/auth.middleware');
const validate = require('../middleware/validate.middleware');
const cartValidator = require('../validators/cart.validator');

router.use(verifyJWT, requireRole('customer'));

router.get('/', cartController.getCart);
router.post('/add', validate(cartValidator.addToCart), cartController.addToCart);
router.put('/update', cartController.updateCartItem);
router.delete('/remove', cartController.removeFromCart);
router.post('/remove', cartController.removeFromCart);
router.put('/item/:itemId', validate(cartValidator.updateCartItem), cartController.updateCartItem);
router.delete('/item/:itemId', cartController.removeFromCart);
router.delete('/clear', cartController.clearCart);
router.get('/count', cartController.getCartCount);
router.post('/validate', cartController.validateCart);
router.post('/save-for-later/:itemId', cartController.saveForLater);
router.post('/move-to-cart/:itemId', cartController.moveToCart);
router.delete('/saved/:itemId', cartController.removeSavedItem);

module.exports = router;
