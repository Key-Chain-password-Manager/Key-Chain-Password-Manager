const config = require('../config/env');
const { AppError } = require('../utils/errors');

const EXTENSION_ORIGIN = (process.env.EXTENSION_ORIGIN || '').trim();

const allowedOrigins = new Set([
  `http://${config.host}:${config.port}`,
  `http://localhost:${config.port}`,
  'null', // non-HTTP clients / sandboxed pages
  'file://', // Electron file origin (Phase 5)
]);

// Chrome extension ids are 32 characters from a-p; Firefox uses a UUID.
const CHROME_EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;
const FIREFOX_EXTENSION_ORIGIN = /^moz-extension:\/\/[0-9a-f-]{36}$/;

/**
 * Extension origins are accepted because the pairing token is the real
 * authentication and a website cannot forge a chrome-extension:// origin.
 * Set EXTENSION_ORIGIN to pin a single published extension id.
 */
function isAllowedOrigin(origin) {
  if (allowedOrigins.has(origin)) return true;
  if (EXTENSION_ORIGIN && origin === EXTENSION_ORIGIN) return true;

  return CHROME_EXTENSION_ORIGIN.test(origin) || FIREFOX_EXTENSION_ORIGIN.test(origin);
}

function applyCorsHeaders(req, res, origin) {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '600');

  // Chrome may preflight localhost calls from extension pages.
  if (req.get('access-control-request-private-network') === 'true') {
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
}

/** Local-only guard: reject browsers from unrelated sites calling the API. */
function restrictOrigin(req, res, next) {
  const origin = req.get('origin');
  const allowed = Boolean(origin) && isAllowedOrigin(origin);

  if (allowed) applyCorsHeaders(req, res, origin);

  if (req.method === 'OPTIONS') {
    if (allowed) {
      res.status(204).end();
      return;
    }

    next(new AppError(403, 'ORIGIN_NOT_ALLOWED', 'This origin may not call the local API.'));
    return;
  }

  if (!origin || allowed) {
    next();
    return;
  }

  next(new AppError(403, 'ORIGIN_NOT_ALLOWED', 'This origin may not call the local API.'));
}

module.exports = {
  restrictOrigin,
};
