const express = require('express');
const settingsController = require('../controllers/settings.controller');
const { requireVault } = require('../middleware/require-vault');

const router = express.Router();

router.get('/settings', requireVault, settingsController.get);
router.put('/settings', requireVault, settingsController.update);

module.exports = router;
