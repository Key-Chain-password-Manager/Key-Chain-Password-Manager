const { AppError } = require('../utils/errors');
const { extractBearerToken } = require('../utils/token');
const { authenticateExtensionToken } = require('../services/extension.service');

/**
 * Browser extensions authenticate with a pairing token, not the desktop
 * session token. Token management endpoints still use requireVault so a
 * locked vault cannot mint new credentials.
 */
async function requireExtensionToken(req, res, next) {
  const token = extractBearerToken(req);

  if (!token) {
    next(
      new AppError(
        401,
        'EXTENSION_TOKEN_REQUIRED',
        'Open the extension settings and connect it to Key-Chain.',
      ),
    );
    return;
  }

  const record = await authenticateExtensionToken(token);

  if (!record) {
    next(
      new AppError(
        401,
        'INVALID_EXTENSION_TOKEN',
        'This extension token is not valid. Generate a new token in Key-Chain Settings.',
      ),
    );
    return;
  }

  req.extensionToken = record;
  next();
}

module.exports = {
  requireExtensionToken,
};
