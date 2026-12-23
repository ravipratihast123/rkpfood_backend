/**
 * @file Banner Routes (public)
 */
const router = require('express').Router();
const bannerController = require('../controllers/banner.controller');

router.get('/', bannerController.getBanners);
router.get('/:id', bannerController.getPublicBanner);

module.exports = router;
