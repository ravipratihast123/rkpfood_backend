const router = require('express').Router();
const languageController = require('../controllers/language.controller');
const { verifyJWT, requireRole } = require('../middleware/auth.middleware');

router.get('/', languageController.getLanguages);
router.get('/enabled', languageController.getEnabledLanguages);
router.get('/translations/:languageCode', languageController.getTranslations);
router.put('/:languageCode', verifyJWT, requireRole('admin', 'super_admin'), languageController.updateLanguage);

module.exports = router;
