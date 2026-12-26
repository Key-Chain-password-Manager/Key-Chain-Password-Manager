const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
const ROOT = path.join(__dirname, '..', 'extension');
const backgroundCode = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
const brandsCode = fs.readFileSync(path.join(ROOT, 'brands.js'), 'utf8');

function createEnvironment({
  includeToken = true,
  matches = [],
  now = Date.now(),
  session = new Map(),
  desktopState = 'ready',
  saveFailure = null,
} = {}) {
  const local = new Map([
    ['saveReminders', true],
    ['neverSaveDomains', []],
    ...(includeToken ? [['extensionToken', 'kc_ext_test_token_value_123456']] : []),
  ]);
  let listener = null;
  let alarmListener = null;
  let fakeNow = now;
  let state = desktopState;
  let failure = saveFailure;
  const calls = [];
  const alarms = new Map();
  const notifications = [];
  const tabMessages = [];
  const runtimeMessages = [];

  function makeStorage(map) {
    return {
      get(keys) {
        if (keys === null) return Promise.resolve(Object.fromEntries(map));
        if (typeof keys === 'string') {
          return Promise.resolve(map.has(keys) ? { [keys]: map.get(keys) } : {});
        }
        const out = {};
        for (const [key, fallback] of Object.entries(keys || {})) {
          out[key] = map.has(key) ? map.get(key) : fallback;
        }
        return Promise.resolve(out);
      },
      set(values) {
        for (const [key, value] of Object.entries(values)) map.set(key, value);
        return Promise.resolve();
      },
      remove(key) {
        for (const k of Array.isArray(key) ? key : [key]) map.delete(k);
        return Promise.resolve();
      },
      setAccessLevel() {
        return Promise.resolve();
      },
    };
  }

  const chrome = {
    runtime: {
      id: EXT_ID,
      getURL: (p) => `chrome-extension://${EXT_ID}/${p}`,
      onMessage: { addListener(fn) { listener = fn; } },
      onStartup: { addListener() {} },
      sendMessage(message) { runtimeMessages.push(message); return Promise.resolve(); },
      openOptionsPage() {},
    },
    storage: { local: makeStorage(local), session: makeStorage(session) },
    alarms: {
      create(name, info) { alarms.set(name, info); return Promise.resolve(); },
      clear(name) { alarms.delete(name); return Promise.resolve(true); },
      onAlarm: { addListener(fn) { alarmListener = fn; } },
    },
    notifications: {
      create(id, options) { notifications.push({ id, options }); return Promise.resolve(id); },
    },
    action: { setBadgeText() { return Promise.resolve(); } },
    tabs: {
      query() { return Promise.resolve([{ id: 1 }]); },
      sendMessage(tabId, message) { tabMessages.push({ tabId, message }); return Promise.resolve(); },
    },
  };

  const sandbox = {
    chrome,
    URL,
    TextEncoder,
    AbortController,
    setTimeout(fn, ms, ...args) {
      const timer = setTimeout(fn, ms, ...args);
      timer.unref?.(); // keep the test runner from waiting on background timers
      return timer;
    },
    clearTimeout,
    console,
    crypto: webcrypto,
    importScripts(file) {
      vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox);
    },
    Date: class extends Date {
      static now() { return fakeNow; }
    },
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/extension/status')) {
        if (state === 'closed') throw new Error('ECONNREFUSED');
        if (state === 'unpaired') {
          return { ok: false, status: 401, text: async () => JSON.stringify({ error: { code: 'INVALID_EXTENSION_TOKEN' } }) };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ vaultUnlocked: state === 'ready', canSave: state === 'ready' }),
        };
      }
      if (url.endsWith('/extension/wake')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ waking: true }) };
      }
      if (url.includes('/extension/credentials/match')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ matches }) };
      }
      if (failure === 'closed') throw new Error('ECONNREFUSED');
      if (failure === 'locked') {
        return { ok: false, status: 401, text: async () => JSON.stringify({ error: { code: 'VAULT_LOCKED' } }) };
      }
      return { ok: true, status: 201, text: async () => JSON.stringify({ id: 'cred-1' }) };
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(backgroundCode, sandbox);
  vm.runInContext(brandsCode, sandbox);

  return {
    local,
    session,
    calls,
    alarms,
    notifications,
    tabMessages,
    runtimeMessages,
    listener,
    advance(ms) { fakeNow += ms; },
    setDesktopState(next) { state = next; },
    setSaveFailure(next) { failure = next; },
    runAlarm(name) { return alarmListener?.({ name }); },
    send(message, sender) {
      return new Promise((resolve) => {
        const handled = listener(message, sender, resolve);
        if (handled === false) resolve({ handled: false });
      });
    },
  };
}

function pageSender(url, frameId = 0) {
  return { id: EXT_ID, url, frameId, tab: { url } };
}

const popupSender = { id: EXT_ID, url: `chrome-extension://${EXT_ID}/popup.html` };
const submitMessage = {
  type: 'keychain:pending:create',
  origin: 'https://github.com',
  domain: 'github.com',
  website: 'https://github.com/login',
  username: 'octocat@example.com',
  password: 'correct horse battery staple',
  intent: 'login',
};

test('captures a login in memory and returns only masked metadata', async () => {
  const env = createEnvironment({
    matches: [{ id: 'cred-9', username: 'octocat@example.com', exact: true }],
  });

  const created = await env.send(submitMessage, pageSender('https://github.com/login'));
  assert.deepEqual(created, { ok: true, data: { stored: true } });

  const pending = await env.send(
    { type: 'keychain:pending:get', origin: 'https://github.com' },
    pageSender('https://github.com/dashboard'),
  );
  assert.equal(pending.ok, true);
  assert.equal(pending.data.pending, true);
  assert.equal(pending.data.siteName, 'GitHub');
  assert.match(pending.data.siteIconUrl, /icons\/brands\/github\.svg$/);
  assert.equal(pending.data.username, 'octocat@example.com');
  assert.equal(pending.data.passwordMask, '••••••••••••••••');
  assert.equal('password' in pending.data, false);
  assert.equal(pending.data.matches[0].id, 'cred-9');
  assert.equal(env.local.has('extensionToken'), true);
  assert.equal(env.local.size, 3); // token, reminders, never list, no pending entry
});

test('returns same-origin favicon and detected site title, rejecting cross-origin icons', async () => {
  const env = createEnvironment();
  await env.send(submitMessage, pageSender('https://github.com/login'));

  const withSameOrigin = await env.send(
    {
      type: 'keychain:pending:get',
      origin: 'https://github.com',
      faviconUrl: 'https://github.com/favicon.ico',
      pageTitle: 'Sign in to GitHub',
    },
    popupSender,
  );
  assert.equal(withSameOrigin.data.faviconUrl, 'https://github.com/favicon.ico');
  assert.equal(withSameOrigin.data.siteName, 'GitHub');

  const withThirdParty = await env.send(
    {
      type: 'keychain:pending:get',
      origin: 'https://github.com',
      faviconUrl: 'https://tracker.example/pixel.gif',
      pageTitle: 'Sign in to GitHub',
    },
    popupSender,
  );
  assert.equal(withThirdParty.data.faviconUrl, '');
});

test('rejects spoofed origins and page scripts requesting API access', async () => {
  const env = createEnvironment();

  const spoofed = await env.send(
    { ...submitMessage, origin: 'https://evil.example' },
    pageSender('https://github.com/login'),
  );
  assert.equal(spoofed.ok, false);
  assert.equal(spoofed.error.code, 'INVALID_ORIGIN');

  const pageAsExtension = env.listener(
    { type: 'keychain:request', request: { path: '/extension/status' } },
    pageSender('https://github.com/login'),
    () => {},
  );
  assert.equal(pageAsExtension, false);

  const crossOriginGet = await env.send(
    { type: 'keychain:pending:get', origin: 'https://evil.example' },
    pageSender('https://github.com/dashboard'),
  );
  assert.equal(crossOriginGet.ok, false);
  assert.equal(crossOriginGet.error.code, 'INVALID_ORIGIN');
});

test('suppresses identical failed-login retries but allows a changed password', async () => {
  const env = createEnvironment();

  const first = await env.send(submitMessage, pageSender('https://github.com/login'));
  assert.equal(first.data.stored, true);

  const retry = await env.send(submitMessage, pageSender('https://github.com/login'));
  assert.deepEqual(retry.data, { stored: false, skipped: true });

  const corrected = await env.send(
    { ...submitMessage, password: 'correct horse battery staple!' },
    pageSender('https://github.com/login'),
  );
  assert.equal(corrected.data.stored, true);

  const pending = await env.send(
    { type: 'keychain:pending:get', origin: 'https://github.com' },
    popupSender,
  );
  assert.equal(pending.data.pending, true);
});

test('updates an existing credential without creating a duplicate', async () => {
  const env = createEnvironment();
  await env.send(submitMessage, pageSender('https://github.com/login'));

  const saved = await env.send(
    {
      type: 'keychain:pending:save',
      origin: 'https://github.com',
      credentialId: '11111111-1111-4111-8111-111111111111',
    },
    popupSender,
  );
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.data.updated, true);

  const updateCall = env.calls.find((call) => call.options.method === 'PUT');
  assert.equal(
    updateCall.url,
    'http://127.0.0.1:3001/api/extension/credentials/11111111-1111-4111-8111-111111111111',
  );
  const body = JSON.parse(updateCall.options.body);
  assert.equal(body.domain, 'github.com');
  assert.equal(body.password, 'correct horse battery staple');

  assert.deepEqual(
    await env.send({ type: 'keychain:pending:get', origin: 'https://github.com' }, popupSender),
    { ok: true, data: { pending: false } },
  );
});

test('saves a new login and clears the pending password', async () => {
  const env = createEnvironment();
  await env.send(submitMessage, pageSender('https://github.com/login'));

  const saved = await env.send(
    { type: 'keychain:pending:save', origin: 'https://github.com' },
    popupSender,
  );
  assert.equal(saved.data.saved, true);
  assert.equal(saved.data.updated, false);

  const post = env.calls.find((call) => call.options.method === 'POST' && call.url.endsWith('/credentials'));
  const body = JSON.parse(post.options.body);
  assert.equal(body.website, 'https://github.com/login');
  assert.equal(body.username, 'octocat@example.com');
  assert.equal(body.password, 'correct horse battery staple');

  assert.deepEqual(
    await env.send({ type: 'keychain:pending:get', origin: 'https://github.com' }, popupSender),
    { ok: true, data: { pending: false } },
  );
});

test('Never excludes a domain and dismiss clears only the pending password', async () => {
  const env = createEnvironment();
  await env.send(submitMessage, pageSender('https://github.com/login'));

  const dismissed = await env.send(
    { type: 'keychain:pending:dismiss', origin: 'https://github.com' },
    pageSender('https://github.com/dashboard'),
  );
  assert.equal(dismissed.data.dismissed, true);
  assert.equal(env.local.get('neverSaveDomains').length, 0);

  await env.send(submitMessage, pageSender('https://github.com/login'));
  const never = await env.send(
    { type: 'keychain:pending:never', origin: 'https://github.com' },
    popupSender,
  );
  assert.equal(never.data.domain, 'github.com');
  assert.deepEqual(env.local.get('neverSaveDomains'), ['github.com']);

  assert.deepEqual(
    await env.send(submitMessage, pageSender('https://github.com/login')),
    { ok: true, data: { stored: false, skipped: true } },
  );
  assert.deepEqual(
    await env.send({ type: 'keychain:pending:get', origin: 'https://github.com' }, popupSender),
    { ok: true, data: { pending: false } },
  );
});

test('pending credentials expire after the TTL', async () => {
  const env = createEnvironment();
  await env.send(submitMessage, pageSender('https://github.com/login'));
  env.advance(11 * 60 * 1000);

  assert.deepEqual(
    await env.send({ type: 'keychain:pending:get', origin: 'https://github.com' }, popupSender),
    { ok: true, data: { pending: false } },
  );
});

test('captured passwords are not retained when reminders are off or token is missing', async () => {
  const off = createEnvironment();
  off.local.set('saveReminders', false);
  const disabled = await off.send(submitMessage, pageSender('https://github.com/login'));
  assert.equal(disabled.ok, false);
  assert.equal(disabled.error.code, 'REMINDERS_DISABLED');

  const unpaired = createEnvironment({ includeToken: false });
  const noToken = await unpaired.send(submitMessage, pageSender('https://github.com/login'));
  assert.equal(noToken.ok, false);
  assert.equal(noToken.error.code, 'NO_TOKEN');
});

test('detects all three desktop states plus unpaired', async () => {
  for (const [desktopState, expected] of [
    ['ready', 'ready'],
    ['locked', 'locked'],
    ['closed', 'closed'],
    ['unpaired', 'unpaired'],
  ]) {
    const env = createEnvironment({ desktopState });
    const response = await env.send({ type: 'keychain:desktop-state' }, popupSender);
    assert.equal(response.data.state, expected);
  }
});

test('offline save keeps pending in session storage, arms alarm, and signals launch', async () => {
  const session = new Map();
  const env = createEnvironment({ session, desktopState: 'closed', saveFailure: 'closed' });
  await env.send(submitMessage, pageSender('https://github.com/login'));
  assert.equal(session.size, 1);

  const failed = await env.send(
    { type: 'keychain:pending:save', origin: 'https://github.com' },
    popupSender,
  );
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, 'APP_NOT_RUNNING');
  assert.equal(failed.error.launch, true);
  assert.equal(session.size, 1);
  assert.equal(env.alarms.has('keychain:await-unlock'), true);

  // Simulate a service-worker restart sharing the same RAM-backed session store.
  const restarted = createEnvironment({ session, desktopState: 'closed', saveFailure: 'closed' });
  const stillPending = await restarted.send(
    { type: 'keychain:pending:get', origin: 'https://github.com' },
    popupSender,
  );
  assert.equal(stillPending.data.pending, true);
  assert.equal(stillPending.data.passwordMask, '••••••••••••••••');
});

test('locked save calls the desktop wake endpoint directly without needing a protocol launch', async () => {
  const env = createEnvironment({ desktopState: 'locked', saveFailure: 'locked' });
  await env.send(submitMessage, pageSender('https://github.com/login'));

  const probe = await env.send({ type: 'keychain:desktop-wake' }, popupSender);
  assert.equal(probe.data.woke, true);
  assert.equal(env.calls.some((call) => call.url.endsWith('/extension/wake')), true);

  const beforeSave = env.calls.length;
  const failed = await env.send(
    { type: 'keychain:pending:save', origin: 'https://github.com' },
    popupSender,
  );
  assert.equal(failed.error.code, 'VAULT_LOCKED');
  assert.equal(Boolean(failed.error.launch), false);
  assert.equal(env.calls.slice(beforeSave).some((call) => call.url.endsWith('/extension/wake')), true);
  assert.equal(env.session.size, 1);
});

test('resume saves automatically after unlock, clears pending, and notifies without the password', async () => {
  const session = new Map();
  const env = createEnvironment({ session, desktopState: 'locked', saveFailure: 'locked' });
  await env.send(submitMessage, pageSender('https://github.com/login'));

  const failed = await env.send(
    { type: 'keychain:pending:save', origin: 'https://github.com' },
    popupSender,
  );
  assert.equal(Boolean(failed.error.launch), false);
  assert.equal(env.calls.some((call) => call.url.endsWith('/extension/wake')), true);
  assert.equal(env.alarms.has('keychain:await-unlock'), true);

  // Wrong password / still locked: alarm leaves pending intact and does not save.
  env.runAlarm('keychain:await-unlock');
  await new Promise((r) => setImmediate(r));
  assert.equal(session.size, 1);
  assert.equal(env.notifications.length, 0);

  // User unlocks in the desktop app.
  env.setDesktopState('ready');
  env.setSaveFailure(null);
  env.runAlarm('keychain:await-unlock');
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(session.size, 0);
  assert.equal(env.alarms.has('keychain:await-unlock'), false);
  const post = env.calls.find((call) => call.options.method === 'POST' && call.url.endsWith('/credentials'));
  assert.ok(post);
  assert.equal(JSON.parse(post.options.body).password, 'correct horse battery staple');
  assert.equal(env.notifications.length, 1);
  assert.equal(JSON.stringify(env.notifications).includes('correct horse battery staple'), false);
  assert.equal(env.tabMessages.length, 1);
  assert.equal(env.tabMessages[0].message.type, 'keychain:pending:saved');
  assert.equal(env.runtimeMessages.length, 1);
  assert.equal(env.runtimeMessages[0].type, 'keychain:pending:saved');
});

test('resume updates an existing account instead of creating a duplicate', async () => {
  const session = new Map();
  const env = createEnvironment({
    session,
    desktopState: 'locked',
    saveFailure: 'locked',
    matches: [{ id: '22222222-2222-4222-8222-222222222222', username: 'octocat@example.com', exact: true }],
  });
  await env.send(submitMessage, pageSender('https://github.com/login'));
  await env.send({ type: 'keychain:pending:save', origin: 'https://github.com' }, popupSender);

  env.setDesktopState('ready');
  env.setSaveFailure(null);
  const beforeResume = env.calls.length;
  env.runAlarm('keychain:await-unlock');
  await new Promise((r) => setTimeout(r, 20));

  const resumeCalls = env.calls.slice(beforeResume);
  assert.equal(session.size, 0);
  assert.equal(resumeCalls.some((call) => call.options.method === 'PUT'), true);
  assert.equal(
    resumeCalls.some((call) => call.options.method === 'POST' && call.url.endsWith('/credentials')),
    false,
  );
  assert.equal(env.notifications[0].options.message, 'Password updated in Key-Chain.');
});

test('dismiss and Never clear pending during unlock wait', async () => {
  const env = createEnvironment({ desktopState: 'locked', saveFailure: 'locked' });
  await env.send(submitMessage, pageSender('https://github.com/login'));
  await env.send({ type: 'keychain:pending:save', origin: 'https://github.com' }, popupSender);
  assert.equal(env.alarms.has('keychain:await-unlock'), true);

  await env.send({ type: 'keychain:pending:dismiss', origin: 'https://github.com' }, popupSender);
  assert.equal(env.session.size, 0);
  assert.equal(env.alarms.has('keychain:await-unlock'), false);
});
