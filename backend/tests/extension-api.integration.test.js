const testDb = require('./sqlite-helper')('extension-api');

process.env.NODE_ENV = 'development';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');

const {
  connectDatabase,
  disconnectDatabase,
  getDatabase,
  resetDatabase,
} = require('../src/config/database');
const app = require('../src/app');
const { clearSessions } = require('../src/security/session');
const { reset: resetLoginGuard } = require('../src/security/login-guard');

const MASTER = 'ExtensionMasterPassword123!';
let server;
let baseUrl;
let sessionToken;
let extensionToken;
let extensionTokenId;

async function api(path, { method = 'GET', body, token, origin } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (origin) headers.origin = origin;
  if (body !== undefined) headers['content-type'] = 'application/json';

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
  }
  return { status: response.status, body: json, headers: response.headers };
}

before(async () => {
  await connectDatabase();
  await resetDatabase();

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const setup = await api('/api/auth/setup', {
    method: 'POST',
    body: { masterPassword: MASTER },
  });
  assert.equal(setup.status, 201);
  sessionToken = setup.body.token;

  const created = await api('/api/extension/tokens', {
    method: 'POST',
    body: { label: 'Chrome' },
    token: sessionToken,
  });
  assert.equal(created.status, 201);
  extensionToken = created.body.token;
  extensionTokenId = created.body.id;
});

after(async () => {
  clearSessions();
  resetLoginGuard();
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  await disconnectDatabase();
  testDb.remove();
});

test('creating a token requires an unlocked desktop session', async () => {
  const locked = await api('/api/extension/tokens', {
    method: 'POST',
    body: { label: 'No session' },
  });

  assert.equal(locked.status, 401);
  assert.equal(locked.body.error.code, 'VAULT_LOCKED');
});

test('tokens are stored hashed and listed without their secret', async () => {
  const row = getDatabase()
    .prepare('SELECT * FROM extension_tokens WHERE id = ?')
    .get(extensionTokenId);

  assert.ok(row);
  assert.notEqual(row.token_hash, extensionToken);
  assert.equal(
    row.token_hash,
    crypto.createHash('sha256').update(extensionToken).digest('hex'),
  );

  const listed = await api('/api/extension/tokens', { token: sessionToken });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.length, 1);
  assert.equal(listed.body[0].id, extensionTokenId);
  assert.equal(listed.body[0].label, 'Chrome');
  assert.equal(listed.body[0].token, undefined);
  assert.equal(listed.body[0].token_hash, undefined);
});

test('extension status reports the vault as unlocked', async () => {
  const status = await api('/api/extension/status', { token: extensionToken });

  assert.equal(status.status, 200);
  assert.equal(status.body.app, 'Key-Chain');
  assert.equal(status.body.vaultUnlocked, true);
  assert.equal(status.body.canSave, true);
  assert.equal(status.headers.get('cache-control'), 'no-store');
});

test('extension wake endpoint signals the desktop app and requires a pairing token', async () => {
  const writes = [];
  const originalWrite = process.stdout.write;
  process.stdout.write = (chunk, ...args) => {
    writes.push(String(chunk));
    return originalWrite.call(process.stdout, chunk, ...args);
  };

  try {
    const wake = await api('/api/extension/wake', {
      method: 'POST',
      token: extensionToken,
      origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
    });
    assert.equal(wake.status, 200);
    assert.deepEqual(wake.body, { waking: true });
    assert.equal(wake.headers.get('cache-control'), 'no-store');
    assert.equal(writes.some((line) => line.includes('[keychain:wake-request]')), true);
    assert.equal(writes.some((line) => line.includes(extensionToken)), false);

    const denied = await api('/api/extension/wake', {
      method: 'POST',
      token: 'kc_ext_not-a-real-token',
    });
    assert.equal(denied.status, 401);
    assert.equal(denied.body.error.code, 'INVALID_EXTENSION_TOKEN');
  } finally {
    process.stdout.write = originalWrite;
  }
});

test('extension can save an encrypted credential into the vault', async () => {
  const origin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
  const saved = await api('/api/extension/credentials', {
    method: 'POST',
    token: extensionToken,
    origin,
    body: {
      website: 'https://github.com/login',
      username: 'person@example.com',
      password: 'BrowserSavedPassword123!',
      notes: 'Saved from the extension',
    },
  });

  assert.equal(saved.status, 201);
  assert.equal(saved.headers.get('access-control-allow-origin'), origin);
  assert.equal(saved.body.website, 'https://github.com/login');
  assert.equal(saved.body.username, 'person@example.com');
  assert.equal(saved.body.password, 'BrowserSavedPassword123!');

  const stored = getDatabase()
    .prepare('SELECT * FROM credentials WHERE id = ?')
    .get(saved.body.id);
  assert.ok(stored);
  assert.notEqual(stored.password_ciphertext, 'BrowserSavedPassword123!');
  assert.ok(stored.password_iv && stored.password_auth_tag);

  const listed = await api('/api/credentials', { token: sessionToken });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.length, 1);
  assert.equal(listed.body[0].password, 'BrowserSavedPassword123!');
});

test('invalid extension tokens are rejected', async () => {
  const response = await api('/api/extension/credentials', {
    method: 'POST',
    token: 'kc_ext_not-a-real-token',
    body: {
      website: 'https://example.com',
      username: 'person',
      password: 'secret',
    },
  });

  assert.equal(response.status, 401);
  assert.equal(response.body.error.code, 'INVALID_EXTENSION_TOKEN');
});

test('credentials from the extension are validated', async () => {
  const response = await api('/api/extension/credentials', {
    method: 'POST',
    token: extensionToken,
    body: { website: '', username: 'person', password: 'secret' },
  });

  assert.equal(response.status, 400);
  assert.equal(response.body.error.code, 'INVALID_WEBSITE');
});

test('tokens can be revoked', async () => {
  const second = await api('/api/extension/tokens', {
    method: 'POST',
    body: { label: 'Temporary' },
    token: sessionToken,
  });
  assert.equal(second.status, 201);

  const revoked = await api(`/api/extension/tokens/${second.body.id}`, {
    method: 'DELETE',
    token: sessionToken,
  });
  assert.equal(revoked.status, 204);

  const used = await api('/api/extension/credentials', {
    method: 'POST',
    token: second.body.token,
    body: {
      website: 'https://example.com',
      username: 'person',
      password: 'secret',
    },
  });
  assert.equal(used.status, 401);
  assert.equal(used.body.error.code, 'INVALID_EXTENSION_TOKEN');
});

test('extension origins pass CORS preflight and other origins do not', async () => {
  const preflight = await fetch(`${baseUrl}/api/extension/status`, {
    method: 'OPTIONS',
    headers: {
      origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'authorization,content-type',
    },
  });

  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get('access-control-allow-origin'),
    'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
  );
  assert.match(preflight.headers.get('access-control-allow-headers'), /authorization/i);

  const rejected = await fetch(`${baseUrl}/api/extension/status`, {
    method: 'OPTIONS',
    headers: {
      origin: 'https://evil.example',
      'access-control-request-method': 'GET',
    },
  });

  assert.equal(rejected.status, 403);
});

test('matching credentials returns accounts for a domain without passwords', async () => {
  const origin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
  const first = await api('/api/extension/credentials', {
    method: 'POST',
    token: extensionToken,
    origin,
    body: {
      website: 'https://accounts.example.org/login',
      username: 'alice@example.org',
      password: 'AlicePassword123!',
      notes: 'Personal',
    },
  });
  assert.equal(first.status, 201);

  const second = await api('/api/extension/credentials', {
    method: 'POST',
    token: extensionToken,
    origin,
    body: {
      website: 'https://accounts.example.org/login',
      username: 'bob@example.org',
      password: 'BobPassword123!',
      notes: 'Work',
    },
  });
  assert.equal(second.status, 201);

  await api('/api/extension/credentials', {
    method: 'POST',
    token: extensionToken,
    origin,
    body: {
      website: 'https://other.example.net/signin',
      username: 'alice@example.org',
      password: 'OtherPassword123!',
    },
  });

  const matched = await api('/api/extension/credentials/match', {
    method: 'POST',
    token: extensionToken,
    origin,
    body: { domain: 'accounts.example.org', username: 'bob@example.org' },
  });

  assert.equal(matched.status, 200);
  assert.equal(matched.headers.get('cache-control'), 'no-store');
  assert.equal(matched.body.matches.length, 2);
  assert.equal(matched.body.matches[0].username, 'bob@example.org');
  assert.equal(matched.body.matches[0].exact, true);
  assert.equal(matched.body.matches[1].exact, false);
  for (const match of matched.body.matches) {
    assert.equal('password' in match, false);
    assert.equal('notes' in match, false);
    assert.equal(match.domain, 'accounts.example.org');
  }

  const invalid = await api('/api/extension/credentials/match', {
    method: 'POST',
    token: extensionToken,
    body: { domain: '' },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error.code, 'INVALID_DOMAIN');
});

test('extension can update an existing password without creating a duplicate', async () => {
  const origin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
  const matched = await api('/api/extension/credentials/match', {
    method: 'POST',
    token: extensionToken,
    origin,
    body: { domain: 'accounts.example.org', username: 'bob@example.org' },
  });
  const bob = matched.body.matches.find((item) => item.username === 'bob@example.org');
  assert.ok(bob);

  const before = getDatabase()
    .prepare('SELECT * FROM credentials WHERE id = ?')
    .get(bob.id);

  const updated = await api(`/api/extension/credentials/${bob.id}`, {
    method: 'PUT',
    token: extensionToken,
    origin,
    body: { domain: 'accounts.example.org', password: 'RotatedPassword456!' },
  });

  assert.equal(updated.status, 200);
  assert.equal(updated.body.id, bob.id);
  assert.equal('password' in updated.body, false);

  const after = getDatabase()
    .prepare('SELECT * FROM credentials WHERE id = ?')
    .get(bob.id);
  assert.notEqual(after.password_ciphertext, before.password_ciphertext);
  assert.notEqual(after.password_iv, before.password_iv);
  assert.equal(after.website, before.website);
  assert.notEqual(after.username_iv, before.username_iv);
  assert.notEqual(after.notes_iv, before.notes_iv);

  const count = getDatabase()
    .prepare('SELECT COUNT(*) AS total FROM credentials WHERE domain = ?')
    .get('accounts.example.org');
  assert.equal(count.total, 2);

  const listed = await api('/api/credentials', { token: sessionToken });
  const savedBob = listed.body.find((item) => item.id === bob.id);
  assert.equal(savedBob.password, 'RotatedPassword456!');
  assert.equal(savedBob.notes, 'Work');

  const wrongDomain = await api(`/api/extension/credentials/${bob.id}`, {
    method: 'PUT',
    token: extensionToken,
    body: { domain: 'unrelated.example', password: 'AnotherPassword789!' },
  });
  assert.equal(wrongDomain.status, 404);
  assert.equal(wrongDomain.body.error.code, 'CREDENTIAL_NOT_FOUND');

  const badPassword = await api(`/api/extension/credentials/${bob.id}`, {
    method: 'PUT',
    token: extensionToken,
    body: { domain: 'accounts.example.org', password: '' },
  });
  assert.equal(badPassword.status, 400);
  assert.equal(badPassword.body.error.code, 'INVALID_PASSWORD');
});

test('a locked vault refuses extension saves', async () => {
  const locked = await api('/api/auth/lock', {
    method: 'POST',
    token: sessionToken,
  });
  assert.equal(locked.status, 200);

  const status = await api('/api/extension/status', { token: extensionToken });
  assert.equal(status.status, 200);
  assert.equal(status.body.vaultUnlocked, false);

  const save = await api('/api/extension/credentials', {
    method: 'POST',
    token: extensionToken,
    body: {
      website: 'https://example.com',
      username: 'person',
      password: 'secret',
    },
  });

  assert.equal(save.status, 401);
  assert.equal(save.body.error.code, 'VAULT_LOCKED');

  const match = await api('/api/extension/credentials/match', {
    method: 'POST',
    token: extensionToken,
    body: { domain: 'accounts.example.org' },
  });
  assert.equal(match.status, 401);
  assert.equal(match.body.error.code, 'VAULT_LOCKED');

  const update = await api(`/api/extension/credentials/${status.body.id || '00000000-0000-4000-8000-000000000000'}`, {
    method: 'PUT',
    token: extensionToken,
    body: { domain: 'accounts.example.org', password: 'secret' },
  });
  assert.equal(update.status, 401);
  assert.equal(update.body.error.code, 'VAULT_LOCKED');
});
