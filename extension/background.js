// brands.js exposes KeyChainBrands on globalThis so the service worker can
// reuse the same bundled icons as the popup and options pages.
importScripts('brands.js');

const API_BASE = 'http://127.0.0.1:3001/api';
const TOKEN_KEY = 'extensionToken';
const REQUEST_TIMEOUT_MS = 8000;
const STATE_TIMEOUT_MS = 1500;

// Captured passwords live in memory-only chrome.storage.session (RAM-backed,
// cleared when the browser closes). They are never written to localStorage,
// sessionStorage or chrome.storage.local, and are cleared on save, dismiss,
// "Never", or TTL expiry. Session storage survives MV3 service-worker
// restarts so a pending save can be resumed after the user unlocks the app.
const PENDING_PREFIX = 'keychainPending:';
const PENDING_TTL_MS = 10 * 60 * 1000;
const RETRY_WINDOW_MS = 3 * 60 * 1000;
const UNLOCK_ALARM = 'keychain:await-unlock';
const REMINDERS_KEY = 'saveReminders';
const NEVER_SITES_KEY = 'neverSaveDomains';
const MAX_NEVER_SITES = 500;
const MAX_USERNAME_LENGTH = 320;
const MAX_PASSWORD_LENGTH = 512;
const MAX_WEBSITE_LENGTH = 300;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const retryByOrigin = new Map();
let resuming = false;

// Keep storage.local (pairing token) and storage.session (pending credentials)
// readable only by trusted extension contexts, never by page content scripts.
for (const area of ['local', 'session']) {
  try {
    chrome.storage[area]?.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});
  } catch {
    // Older Chromium builds may not implement setAccessLevel.
  }
}

function makeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function getToken() {
  const stored = await chrome.storage.local.get(TOKEN_KEY);
  return typeof stored[TOKEN_KEY] === 'string' ? stored[TOKEN_KEY] : '';
}

async function apiRequest({ path, method = 'GET', body, auth = true, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  if (typeof path !== 'string' || !path.startsWith('/')) {
    throw makeError('INVALID_REQUEST', 'The extension sent an invalid request.');
  }

  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  if (auth) {
    const token = await getToken();
    if (!token) {
      throw makeError(
        'NO_TOKEN',
        'Connect the extension to Key-Chain first. Open the extension settings and paste a token.',
      );
    }
    headers.Authorization = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    throw makeError(
      'APP_NOT_RUNNING',
      'Key-Chain is not running. Open the desktop app and unlock your vault, then try again.',
    );
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!response.ok) {
    throw makeError(
      data?.error?.code || 'REQUEST_FAILED',
      data?.error?.message || `Key-Chain returned an error (${response.status}).`,
    );
  }

  return data;
}

/* ---------- Message sender checks ---------- */

function isExtensionPage(sender) {
  return Boolean(sender.url && sender.url.startsWith(chrome.runtime.getURL('')));
}

function safeHttpOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.origin;
  } catch {
    return '';
  }
}

function getSenderPageOrigin(sender) {
  return safeHttpOrigin(sender.tab?.url || sender.url || '');
}

function isContentScriptSender(sender) {
  return Boolean(sender.tab) && sender.frameId === 0;
}

function domainOf(origin) {
  try {
    return new URL(origin).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Both page content scripts and extension pages may query/act on a pending login. */
function resolveOrigin(message, sender) {
  const claimed = safeHttpOrigin(message.origin);
  if (!claimed) {
    throw makeError('INVALID_ORIGIN', 'A website origin is required.');
  }

  if (isContentScriptSender(sender)) {
    const senderOrigin = getSenderPageOrigin(sender);
    if (!senderOrigin || senderOrigin !== claimed) {
      throw makeError('INVALID_ORIGIN', 'The page origin did not match.');
    }
  } else if (!isExtensionPage(sender)) {
    throw makeError('INVALID_SENDER', 'This sender may not access saved logins.');
  }

  return claimed;
}

/* ---------- Settings ---------- */

async function remindersEnabled() {
  const stored = await chrome.storage.local.get({ [REMINDERS_KEY]: true });
  return stored[REMINDERS_KEY] !== false;
}

async function getNeverDomains() {
  const stored = await chrome.storage.local.get({ [NEVER_SITES_KEY]: [] });
  return Array.isArray(stored[NEVER_SITES_KEY]) ? stored[NEVER_SITES_KEY] : [];
}

async function addNeverDomain(domain) {
  const domains = await getNeverDomains();
  if (!domains.includes(domain)) {
    domains.push(domain);
    await chrome.storage.local.set({
      [NEVER_SITES_KEY]: domains.slice(-MAX_NEVER_SITES),
    });
  }
}

/* ---------- Pending credentials (memory-only session storage) ---------- */

function pendingKey(origin) {
  return `${PENDING_PREFIX}${origin}`;
}

async function clearPending(origin) {
  await chrome.storage.session.remove(pendingKey(origin));
}

function isExpired(pending) {
  return (
    !pending ||
    typeof pending.createdAt !== 'number' ||
    Date.now() - pending.createdAt > PENDING_TTL_MS
  );
}

async function readPending(origin) {
  const key = pendingKey(origin);
  const stored = await chrome.storage.session.get(key);
  const pending = stored[key];

  if (!pending) return null;
  if (isExpired(pending) || pending.origin !== origin) {
    await chrome.storage.session.remove(key);
    return null;
  }

  return pending;
}

async function setPending(origin, pending) {
  await chrome.storage.session.set({ [pendingKey(origin)]: pending });
}

async function cleanupExpiredPending() {
  const all = await chrome.storage.session.get(null);
  const stale = Object.keys(all).filter((key) => key.startsWith(PENDING_PREFIX) && isExpired(all[key]));
  if (stale.length) await chrome.storage.session.remove(stale);

  const now = Date.now();
  for (const [origin, retry] of retryByOrigin.entries()) {
    if (now - retry.at > RETRY_WINDOW_MS) retryByOrigin.delete(origin);
  }
}

async function armUnlockWait() {
  try {
    await chrome.alarms?.create(UNLOCK_ALARM, { periodInMinutes: 0.5 });
  } catch {
    // Alarms are best-effort; the next page/popup interaction also triggers resume.
  }
}

async function disarmUnlockWaitIfEmpty() {
  try {
    const all = await chrome.storage.session.get(null);
    const remaining = Object.keys(all).filter(
      (key) => key.startsWith(PENDING_PREFIX) && !isExpired(all[key]),
    );
    if (!remaining.length) await chrome.alarms?.clear(UNLOCK_ALARM);
  } catch {
    // Ignore cleanup failures; entries still expire by TTL.
  }
}

cleanupExpiredPending().catch(() => {});

/** Non-reversible fingerprint used only to suppress identical failed-login retries. */
async function submissionFingerprint(origin, username, password) {
  try {
    const bytes = new TextEncoder().encode(`${origin}\0${username}\0${password}`);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

function siteIdentity(domain, pageTitle) {
  const brand = globalThis.KeyChainBrands?.find(domain);
  const displayName = pageTitle || domain.replace(/^www\./, '');
  return {
    siteName: brand ? brand.name : displayName,
    siteIconUrl: chrome.runtime.getURL(
      brand ? globalThis.KeyChainBrands.iconUrl(brand) : 'icons/globe.svg',
    ),
  };
}

/* ---------- Desktop application availability ---------- */

/**
 * Three application states plus an unpaired state, without ever exposing the
 * pairing token or vault contents to callers.
 */
async function detectDesktopState() {
  try {
    const status = await apiRequest({ path: '/extension/status', timeoutMs: STATE_TIMEOUT_MS });
    return status?.vaultUnlocked ? 'ready' : 'locked';
  } catch (error) {
    if (
      error.code === 'NO_TOKEN' ||
      error.code === 'EXTENSION_TOKEN_REQUIRED' ||
      error.code === 'INVALID_EXTENSION_TOKEN'
    ) {
      return 'unpaired';
    }
    return 'closed';
  }
}

/** Directly ask the running desktop app to raise its unlock window. */
async function wakeDesktopApp() {
  try {
    await apiRequest({ path: '/extension/wake', method: 'POST', timeoutMs: STATE_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}

async function createPending(message, sender) {
  if (!isContentScriptSender(sender)) {
    throw makeError('INVALID_SENDER', 'Pending credentials must come from a page.');
  }

  const senderOrigin = getSenderPageOrigin(sender);
  const claimedOrigin = safeHttpOrigin(message.origin);

  if (!senderOrigin || senderOrigin !== claimedOrigin) {
    throw makeError('INVALID_ORIGIN', 'The page origin did not match.');
  }

  const domain = domainOf(senderOrigin);
  if (!domain || (typeof message.domain === 'string' && message.domain !== domain)) {
    throw makeError('INVALID_ORIGIN', 'The page domain did not match.');
  }

  const website = typeof message.website === 'string' ? message.website.trim() : '';
  if (!website || website.length > MAX_WEBSITE_LENGTH || safeHttpOrigin(website) !== senderOrigin) {
    throw makeError('INVALID_ORIGIN', 'The page URL did not match its origin.');
  }

  const username = typeof message.username === 'string' ? message.username.trim() : '';
  const password = typeof message.password === 'string' ? message.password : '';

  const intent = message.intent === 'change' ? 'change' : 'login';
  if (
    username.length > MAX_USERNAME_LENGTH ||
    !password ||
    password.length > MAX_PASSWORD_LENGTH ||
    (intent !== 'change' && !username)
  ) {
    throw makeError('INVALID_REQUEST', 'Username and password are required.');
  }

  if (!(await getToken())) {
    throw makeError('NO_TOKEN', 'The extension is not connected to Key-Chain.');
  }
  if (!(await remindersEnabled())) {
    throw makeError('REMINDERS_DISABLED', 'Save reminders are turned off.');
  }
  if ((await getNeverDomains()).includes(domain)) {
    return { stored: false, skipped: true };
  }

  // A failed login often resubmits the exact same credentials. Avoid nagging
  // again for the same attempt; a corrected/new password produces a new digest.
  const fingerprint = await submissionFingerprint(senderOrigin, username, password);
  const previous = retryByOrigin.get(senderOrigin);
  if (
    fingerprint &&
    previous &&
    previous.fingerprint === fingerprint &&
    Date.now() - previous.at < RETRY_WINDOW_MS
  ) {
    return { stored: false, skipped: true };
  }
  if (fingerprint) retryByOrigin.set(senderOrigin, { fingerprint, at: Date.now() });

  await setPending(senderOrigin, {
    origin: senderOrigin,
    domain,
    website,
    username,
    password,
    intent,
    createdAt: Date.now(),
  });

  return { stored: true };
}

async function findMatches(pending) {
  try {
    const result = await apiRequest({
      path: '/extension/credentials/match',
      method: 'POST',
      body: { domain: pending.domain, username: pending.username },
    });
    return Array.isArray(result?.matches) ? result.matches : [];
  } catch {
    // Offline or locked vault: still offer Save so the user gets a clear error.
    return [];
  }
}

async function getPending(message, sender) {
  const origin = resolveOrigin(message, sender);
  const domain = domainOf(origin);

  if (!(await remindersEnabled()) || (await getNeverDomains()).includes(domain)) {
    await clearPending(origin);
    return { pending: false };
  }

  const pending = await readPending(origin);
  if (!pending) return { pending: false };

  const matches = await findMatches(pending);

  // Only same-origin favicons are accepted, so the prompt never contacts a
  // third-party icon or tracking service.
  const requestedFavicon = typeof message.faviconUrl === 'string' ? message.faviconUrl : '';
  const faviconUrl = safeHttpOrigin(requestedFavicon) === origin ? requestedFavicon : '';
  const pageTitle = typeof message.pageTitle === 'string' ? message.pageTitle.trim().slice(0, 60) : '';

  // The plaintext password never leaves the background worker.
  return {
    pending: true,
    origin: pending.origin,
    domain: pending.domain,
    website: pending.website,
    username: pending.username,
    passwordMask: '•'.repeat(Math.min(Math.max(pending.password.length, 8), 16)),
    intent: pending.intent,
    faviconUrl,
    ...siteIdentity(pending.domain, pageTitle),
    matches,
  };
}

async function postPendingCredential(pending, credentialId) {
  if (credentialId) {
    await apiRequest({
      path: `/extension/credentials/${credentialId}`,
      method: 'PUT',
      body: { domain: pending.domain, password: pending.password },
    });
  } else {
    await apiRequest({
      path: '/extension/credentials',
      method: 'POST',
      body: {
        website: pending.website,
        username: pending.username,
        password: pending.password,
        notes: '',
      },
    });
  }
}

async function clearSavedPending(origin) {
  await clearPending(origin);
  retryByOrigin.delete(origin);
  await disarmUnlockWaitIfEmpty();
}

/** Confirm success outside the page without ever including the password. */
async function notifySaved(pending, updated) {
  const message = updated
    ? 'Password updated in Key-Chain.'
    : `Saved login for ${pending.domain} to Key-Chain.`;

  try {
    await chrome.notifications?.create(`keychain-save-${Date.now()}`, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon48.png'),
      title: 'Key-Chain',
      message,
    });
  } catch {
    // Notifications are a convenience, never a save dependency.
  }

  try {
    await chrome.action?.setBadgeText?.({ text: '✓' });
    setTimeout(() => chrome.action?.setBadgeText?.({ text: '' }), 4000).unref?.();
  } catch {
    // Badge is optional.
  }

  try {
    await chrome.runtime
      ?.sendMessage?.({ type: 'keychain:pending:saved', origin: pending.origin, updated })
      ?.catch?.(() => {});
  } catch {
    // No extension pages open; notifications and tab messages still confirm.
  }

  try {
    const tabs = await chrome.tabs?.query?.({ url: `${pending.origin}/*` });
    for (const tab of tabs || []) {
      try {
        await chrome.tabs?.sendMessage?.(tab.id, {
          type: 'keychain:pending:saved',
          origin: pending.origin,
          updated,
        });
      } catch {
        // Tab may have navigated away; the OS notification still confirms.
      }
    }
  } catch {
    // Tabs API unavailable.
  }
}

async function savePending(message, sender) {
  const origin = resolveOrigin(message, sender);
  const pending = await readPending(origin);
  if (!pending) {
    throw makeError('PENDING_EXPIRED', 'This login reminder expired. Sign in again to save it.');
  }

  const credentialId =
    typeof message.credentialId === 'string' && UUID_V4.test(message.credentialId)
      ? message.credentialId
      : null;

  try {
    await postPendingCredential(pending, credentialId);
  } catch (error) {
    if (error.code === 'APP_NOT_RUNNING' || error.code === 'VAULT_LOCKED') {
      // Keep the pending password and poll for unlock.
      await armUnlockWait();
      if (error.code === 'VAULT_LOCKED') {
        // The app is running: call it directly to surface the unlock window.
        await wakeDesktopApp();
      } else {
        // The app is closed: caller triggers keychain://wake from its gesture.
        error.launch = true;
      }
    }
    throw error;
  }

  await clearSavedPending(origin);
  await notifySaved(pending, Boolean(credentialId));

  return { saved: true, updated: Boolean(credentialId), credentialId };
}

/** Automatically finish pending saves once the desktop app is unlocked. */
async function resumePendingSaves() {
  if (resuming) return;
  resuming = true;

  try {
    await cleanupExpiredPending();
    const all = await chrome.storage.session.get(null);
    const origins = new Set();

    for (const key of Object.keys(all)) {
      if (key.startsWith(PENDING_PREFIX) && !isExpired(all[key])) {
        origins.add(all[key].origin);
      }
    }

    if (!origins.size) {
      await disarmUnlockWaitIfEmpty();
      return;
    }

    const state = await detectDesktopState();
    if (state !== 'ready') return;

    for (const origin of origins) {
      const pending = await readPending(origin);
      if (!pending) continue;

      // Avoid duplicates: reuse the exact account (or the single account for a
      // password-change form) instead of always inserting a new row.
      const matches = await findMatches(pending);
      const exact = matches.find((match) => match.exact);
      const credentialId = exact
        ? exact.id
        : pending.intent === 'change' && matches.length === 1
          ? matches[0].id
          : null;

      try {
        await postPendingCredential(pending, credentialId);
      } catch {
        // Leave the entry for the next poll; never log the password.
        continue;
      }

      await clearSavedPending(origin);
      await notifySaved(pending, Boolean(credentialId));
    }
  } finally {
    resuming = false;
  }
}

async function dismissPending(message, sender) {
  const origin = resolveOrigin(message, sender);
  await clearPending(origin);
  await disarmUnlockWaitIfEmpty();
  return { dismissed: true };
}

async function neverSave(message, sender) {
  const origin = resolveOrigin(message, sender);
  const domain = domainOf(origin);
  if (!domain) throw makeError('INVALID_ORIGIN', 'A website domain is required.');

  await addNeverDomain(domain);
  await clearSavedPending(origin);
  return { never: true, domain };
}

function respondWith(promise, sendResponse) {
  promise
    .then((data) => sendResponse({ ok: true, data }))
    .catch((error) =>
      sendResponse({
        ok: false,
        error: {
          code: error.code || 'ERROR',
          message: error.message || 'Something went wrong.',
          ...(error.launch ? { launch: true } : {}),
        },
      }),
    );
  return true;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Only this extension may talk to the background worker.
  if (sender.id !== chrome.runtime.id) return false;

  const type = message?.type;
  if (typeof type !== 'string') return false;

  if (type === 'keychain:request') {
    // API requests are for extension pages (popup/options), never page scripts.
    if (!isExtensionPage(sender)) return false;
    return respondWith(apiRequest(message.request || {}), sendResponse);
  }

  if (type === 'keychain:desktop-state') {
    return respondWith(
      detectDesktopState().then((state) => ({ state })),
      sendResponse,
    );
  }

  if (type === 'keychain:desktop-wake') {
    return respondWith(wakeDesktopApp().then((woke) => ({ woke })), sendResponse);
  }

  if (type === 'keychain:pending:resume') {
    return respondWith(resumePendingSaves().then(() => ({ checked: true })), sendResponse);
  }

  if (type === 'keychain:pending:create') {
    return respondWith(createPending(message, sender), sendResponse);
  }

  if (type === 'keychain:pending:get') {
    return respondWith(getPending(message, sender), sendResponse);
  }

  if (type === 'keychain:pending:save') {
    return respondWith(savePending(message, sender), sendResponse);
  }

  if (type === 'keychain:pending:dismiss') {
    return respondWith(dismissPending(message, sender), sendResponse);
  }

  if (type === 'keychain:pending:never') {
    return respondWith(neverSave(message, sender), sendResponse);
  }

  return false;
});

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm.name === UNLOCK_ALARM) resumePendingSaves().catch(() => {});
});

chrome.runtime?.onStartup?.addListener(() => {
  cleanupExpiredPending().catch(() => {});
  resumePendingSaves().catch(() => {});
});
