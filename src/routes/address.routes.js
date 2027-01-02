/**
 * @file Address Routes
 */
const router = require('express').Router();
const addressController = require('../controllers/address.controller');
const { verifyJWT, requireRole } = require('../middleware/auth.middleware');

router.use(verifyJWT, requireRole('customer'));

router.get('/', addressController.getAddresses);
router.get('/:id', addressController.getAddressById);
router.post('/', addressController.createAddress);
router.put('/:id', addressController.updateAddress);
router.delete('/:id', addressController.deleteAddress);
router.put('/:id/default', addressController.setDefaultAddress);

module.exports = router;
