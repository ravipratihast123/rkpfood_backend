/**
 * @file Image Proxy Routes
 */
const router = require('express').Router();
const imageController = require('../controllers/image.controller');

router.get('/proxy', imageController.proxyImage);

module.exports = router;
