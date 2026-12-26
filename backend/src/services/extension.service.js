const crypto = require('node:crypto');
const { getDb } = require('../config/database');
const { AppError } = require('../utils/errors');
const { getActiveSessionKey } = require('../security/session');
const { generateExtensionToken, hashExtensionToken } = require('../security/extension-token');
const { normalizeDomain } = require('../utils/url');
const { rowToEncryptedField } = require('../utils/encrypted-field');
const {
  createCredential,
  getCredential,
  updateCredential,
  decryptField,
} = require('./credential.service');

const MAX_TOKENS = 10;
const MAX_LABEL_LENGTH = 80;
const DEFAULT_LABEL = 'Browser extension';
const MAX_MATCHES = 20;
const HOSTNAME_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function nowIso() {
  return new Date().toISOString();
}

function validateLabel(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_LABEL;

  if (typeof value !== 'string') {
    throw new AppError(400, 'INVALID_TOKEN_LABEL', 'Token label must be text.');
  }

  const label = value.trim();
  if (!label) return DEFAULT_LABEL;
  if (label.length > MAX_LABEL_LENGTH) {
    throw new AppError(
      400,
      'INVALID_TOKEN_LABEL',
      `Token label must be ${MAX_LABEL_LENGTH} characters or fewer.`,
    );
  }

  return label;
}

function assertValidId(id) {
  if (typeof id !== 'string' || !UUID_V4.test(id)) {
    throw new AppError(400, 'INVALID_TOKEN_ID', 'Invalid extension token id.');
  }
}

function toView(row) {
  return {
    id: row.id,
    label: row.label,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at || null,
  };
}

/** Create a pairing token. The plain value is returned exactly once. */
async function createExtensionToken(input) {
  const db = await getDb();
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM extension_tokens').get();

  if (count >= MAX_TOKENS) {
    throw new AppError(
      409,
      'EXTENSION_TOKEN_LIMIT',
      `You can have at most ${MAX_TOKENS} extension tokens. Revoke one first.`,
    );
  }

  const label = validateLabel(input?.label);
  const token = generateExtensionToken();
  const record = {
    id: crypto.randomUUID(),
    label,
    createdAt: nowIso(),
  };

  db.prepare(`
    INSERT INTO extension_tokens (id, label, token_hash, created_at, last_used_at)
    VALUES (?, ?, ?, ?, NULL)
  `).run(record.id, record.label, hashExtensionToken(token), record.createdAt);

  return { ...record, token };
}

async function listExtensionTokens() {
  const db = await getDb();
  const rows = db
    .prepare('SELECT * FROM extension_tokens ORDER BY created_at DESC')
    .all();
  return rows.map(toView);
}

async function revokeExtensionToken(id) {
  assertValidId(id);
  const db = await getDb();
  const result = db.prepare('DELETE FROM extension_tokens WHERE id = ?').run(id);

  if (!result.changes) {
    throw new AppError(404, 'EXTENSION_TOKEN_NOT_FOUND', 'Extension token not found.');
  }
}

/** Resolve a bearer token to its stored record, updating last-used time. */
async function authenticateExtensionToken(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;

  const db = await getDb();
  const row = db
    .prepare('SELECT * FROM extension_tokens WHERE token_hash = ?')
    .get(hashExtensionToken(token));

  if (!row) return null;

  const lastUsedAt = nowIso();
  db.prepare('UPDATE extension_tokens SET last_used_at = ? WHERE id = ?').run(
    lastUsedAt,
    row.id,
  );

  return { ...toView(row), lastUsedAt };
}

/**
 * Ask the Electron parent process to raise its window / show the unlock
 * screen. Electron watches its child's stdout for this exact marker, so no
 * extra port or OS protocol registration is needed while the app is running.
 * Never includes tokens, credentials, or user data.
 */
function requestDesktopWake() {
  process.stdout.write('[keychain:wake-request]\n');
  return { waking: true };
}

/** Whether a desktop session currently holds the unwrapped vault key. */
function getExtensionStatus() {
  const key = getActiveSessionKey();
  const vaultUnlocked = Boolean(key);
  if (key) key.fill(0);

  return {
    app: 'Key-Chain',
    vaultUnlocked,
    canSave: vaultUnlocked,
  };
}

/**
 * Save a credential using the vault key from the active desktop session.
 * The key exists only while the app is unlocked, so a closed or locked app
 * fails with VAULT_LOCKED instead of writing anything.
 */
async function saveExtensionCredential(input) {
  const key = getActiveSessionKey();

  if (!key) {
    throw new AppError(
      401,
      'VAULT_LOCKED',
      'Unlock Key-Chain before saving credentials.',
    );
  }

  try {
    return await createCredential(input, key);
  } finally {
    key.fill(0);
  }
}

function assertDomain(value) {
  const domain = normalizeDomain(typeof value === 'string' ? value : '');

  if (!domain || domain.length > 253 || !HOSTNAME_RE.test(domain)) {
    throw new AppError(400, 'INVALID_DOMAIN', 'A valid website domain is required.');
  }

  return domain;
}

/**
 * Find existing vault accounts for a site so the extension can offer
 * "Update Password" instead of creating duplicates. Only usernames are
 * decrypted and returned; passwords and notes never leave the backend.
 */
async function matchExtensionCredentials(input = {}) {
  const key = getActiveSessionKey();

  if (!key) {
    throw new AppError(
      401,
      'VAULT_LOCKED',
      'Unlock Key-Chain before looking up credentials.',
    );
  }

  try {
    const domain = assertDomain(input.domain);
    const username = typeof input.username === 'string' ? input.username.trim() : '';

    if (username.length > 320) {
      throw new AppError(400, 'INVALID_USERNAME', 'Username is too long.');
    }

    const db = await getDb();
    const rows = db
      .prepare('SELECT * FROM credentials WHERE domain = ? ORDER BY updated_at DESC')
      .all(domain);

    const matches = rows.map((row) => {
      const savedUsername = decryptField(
        rowToEncryptedField(row, 'username'),
        row.id,
        'username',
        key,
      );

      return {
        id: row.id,
        website: row.website,
        domain: row.domain,
        username: savedUsername,
        updatedAt: row.updated_at,
        exact: Boolean(username) && savedUsername.toLowerCase() === username.toLowerCase(),
      };
    });

    matches.sort((a, b) => Number(b.exact) - Number(a.exact));
    return { matches: matches.slice(0, MAX_MATCHES) };
  } finally {
    key.fill(0);
  }
}

/**
 * Update the password of an existing credential with fresh IVs, keeping its
 * website, username and notes. The domain must match the caller's site so an
 * extension token cannot update credentials for an unrelated website.
 */
async function updateExtensionCredential(id, input = {}) {
  const key = getActiveSessionKey();

  if (!key) {
    throw new AppError(
      401,
      'VAULT_LOCKED',
      'Unlock Key-Chain before updating credentials.',
    );
  }

  try {
    const domain = assertDomain(input.domain);
    const password = input.password;

    if (typeof password !== 'string' || !password.length || password.length > 512) {
      throw new AppError(400, 'INVALID_PASSWORD', 'Password is required.');
    }

    const existing = await getCredential(id, key);
    if (existing.domain !== domain) {
      throw new AppError(404, 'CREDENTIAL_NOT_FOUND', 'Credential not found.');
    }

    const updated = await updateCredential(
      id,
      {
        website: existing.website,
        username: existing.username,
        password,
        notes: existing.notes,
      },
      key,
    );

    // Do not echo the new password back to the extension.
    return {
      id: updated.id,
      website: updated.website,
      domain: updated.domain,
      username: updated.username,
      updatedAt: updated.updatedAt,
    };
  } finally {
    key.fill(0);
  }
}

module.exports = {
  createExtensionToken,
  listExtensionTokens,
  revokeExtensionToken,
  authenticateExtensionToken,
  requestDesktopWake,
  getExtensionStatus,
  saveExtensionCredential,
  matchExtensionCredentials,
  updateExtensionCredential,
};
