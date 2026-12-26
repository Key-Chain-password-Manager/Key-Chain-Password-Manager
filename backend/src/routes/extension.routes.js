const express = require('express');
const extensionController = require('../controllers/extension.controller');
const { requireVault } = require('../middleware/require-vault');
const { requireExtensionToken } = require('../middleware/require-extension-token');

const router = express.Router();

// Never let a browser or proxy cache responses that can contain credentials.
router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

// Requests made by the browser extension. The pairing token identifies the
// extension; the vault key comes from the active desktop session.
router.get('/extension/status', requireExtensionToken, extensionController.status);
router.post('/extension/wake', requireExtensionToken, extensionController.wake);
router.post(
  '/extension/credentials/match',
  requireExtensionToken,
  extensionController.matchCredentials,
);
router.post(
  '/extension/credentials',
  requireExtensionToken,
  extensionController.saveCredential,
);
router.put(
  '/extension/credentials/:id',
  requireExtensionToken,
  extensionController.updateCredential,
);

// Token management always requires the desktop app's unlocked session.
router.use('/extension/tokens', requireVault);
router.post('/extension/tokens', extensionController.createToken);
router.get('/extension/tokens', extensionController.listTokens);
router.delete('/extension/tokens/:id', extensionController.revokeToken);

module.exports = router;
