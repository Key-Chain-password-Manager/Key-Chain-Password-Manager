const crypto = require('node:crypto');

// A recognisable prefix makes it obvious when a secret has been pasted into
// the wrong field, and gives the extension something to sanity-check.
const TOKEN_PREFIX = 'kc_ext_';

function generateExtensionToken() {
  return `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
}

/** Tokens are stored only as a deterministic SHA-256 digest. */
function hashExtensionToken(token) {
  return crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');
}

module.exports = {
  TOKEN_PREFIX,
  generateExtensionToken,
  hashExtensionToken,
};
