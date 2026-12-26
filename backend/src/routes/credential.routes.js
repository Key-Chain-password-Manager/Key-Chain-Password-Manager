const express = require('express');
const credentialController = require('../controllers/credential.controller');
const { requireVault } = require('../middleware/require-vault');

const router = express.Router();

// All credential operations require an unlocked vault session.
router.get('/credentials', requireVault, credentialController.list);
router.get('/credentials/:id', requireVault, credentialController.getById);
router.post('/credentials', requireVault, credentialController.create);
router.put('/credentials/:id', requireVault, credentialController.update);
router.delete('/credentials/:id', requireVault, credentialController.remove);

module.exports = router;
