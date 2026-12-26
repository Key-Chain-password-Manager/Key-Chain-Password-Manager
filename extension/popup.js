const TOKEN_KEY = 'extensionToken';

const els = {
  statusChip: document.getElementById('statusChip'),
  setupNotice: document.getElementById('setupNotice'),
  openOptions: document.getElementById('openOptions'),
  themeToggle: document.getElementById('themeToggle'),
  pendingCard: document.getElementById('pendingCard'),
  pendingSite: document.getElementById('pendingSite'),
  pendingUser: document.getElementById('pendingUser'),
  pendingMask: document.getElementById('pendingMask'),
  pendingPicker: document.getElementById('pendingPicker'),
  pendingAccount: document.getElementById('pendingAccount'),
  pendingMessage: document.getElementById('pendingMessage'),
  pendingSave: document.getElementById('pendingSave'),
  pendingSaveNew: document.getElementById('pendingSaveNew'),
  pendingNever: document.getElementById('pendingNever'),
  pendingDismiss: document.getElementById('pendingDismiss'),
  form: document.getElementById('saveForm'),
  siteIdentity: document.getElementById('siteIdentity'),
  siteIcon: document.getElementById('siteIcon'),
  siteName: document.getElementById('siteName'),
  siteHost: document.getElementById('siteHost'),
  website: document.getElementById('website'),
  username: document.getElementById('username'),
  password: document.getElementById('password'),
  notes: document.getElementById('notes'),
  message: document.getElementById('message'),
  saveButton: document.getElementById('saveButton'),
  optionsLink: document.getElementById('optionsLink'),
};

const FRIENDLY_ERRORS = {
  NO_TOKEN: 'Connect the extension to Key-Chain first. Open extension settings and paste a token.',
  EXTENSION_TOKEN_REQUIRED:
    'Connect the extension to Key-Chain first. Open extension settings and paste a token.',
  INVALID_EXTENSION_TOKEN:
    'This token is no longer valid. Generate a new token in Key-Chain and paste it into extension settings.',
  VAULT_LOCKED: 'Key-Chain is locked. Unlock your vault in the desktop app, then try again.',
  APP_NOT_RUNNING:
    'Key-Chain is not running. Open the desktop app and unlock your vault, then try again.',
  PENDING_EXPIRED: 'This login reminder expired. Open the page and sign in again.',
  REMINDERS_DISABLED: 'Automatic save reminders are turned off in extension settings.',
};

let pendingOrigin = '';

function sendRequest(request) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type: 'keychain:request', request }, (response) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        const error = new Error('The extension background service is unavailable. Reload the extension.');
        error.code = 'WORKER_UNAVAILABLE';
        reject(error);
        return;
      }

      if (!response?.ok) {
        const error = new Error(response?.error?.message || 'The request failed.');
        error.code = response?.error?.code || 'ERROR';
        reject(error);
        return;
      }

      resolve(response.data);
    });
  });
}

function showMessage(text, tone) {
  els.message.textContent = text;
  els.message.className = `message message--${tone}`;
}

function clearMessage() {
  els.message.textContent = '';
  els.message.className = 'message hidden';
}

function setConnected(connected) {
  els.setupNotice.classList.toggle('hidden', connected);
  els.form.classList.toggle('hidden', !connected);
}

function setChip(label, tone) {
  els.statusChip.textContent = label;
  els.statusChip.dataset.tone = tone;
}

function openOptions() {
  chrome.runtime.openOptionsPage();
  window.close();
}

function updateThemeButton() {
  const dark = document.documentElement.dataset.theme === 'dark';
  els.themeToggle.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
}

function applySiteIdentity(url) {
  let hostname = '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
    hostname = parsed.hostname;
  } catch {
    return;
  }

  if (!hostname) return;

  const brand = window.KeyChainBrands?.find(hostname);
  els.siteIcon.src = brand ? window.KeyChainBrands.iconUrl(brand) : 'icons/globe.svg';
  els.siteIcon.alt = brand ? `${brand.name} logo` : '';
  els.siteName.textContent = brand ? brand.name : hostname.replace(/^www\./, '');
  els.siteHost.textContent = hostname;
  els.siteIdentity.classList.remove('hidden');
}

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error('The extension background service is unavailable.'));
        return;
      }
      if (!response?.ok) {
        const error = new Error(response?.error?.message || 'The request failed.');
        error.code = response?.error?.code || 'ERROR';
        error.launch = Boolean(response?.error?.launch);
        reject(error);
        return;
      }
      resolve(response.data);
    });
  });
}

/** Trigger the fixed wake protocol from the user's click activation. */
function launchDesktopApp() {
  try {
    const link = document.createElement('a');
    link.href = 'keychain://wake';
    link.style.display = 'none';
    document.documentElement.appendChild(link);
    link.click();
    link.remove();
  } catch {
    // Chrome may require confirmation; the pending save still waits via alarm.
  }
}

function showPendingMessage(text, tone) {
  els.pendingMessage.textContent = text;
  els.pendingMessage.className = `message message--${tone}`;
}

function hidePendingCard() {
  els.pendingCard.classList.add('hidden');
}

function closePopupSoon() {
  window.setTimeout(() => window.close(), 600);
}

function renderPending(pending) {
  pendingOrigin = pending.origin;

  const icon = document.createElement('img');
  icon.className = 'site__icon';
  icon.src = pending.siteIconUrl || 'icons/globe.svg';
  icon.alt = '';
  icon.width = 26;
  icon.height = 26;

  const copy = document.createElement('div');
  copy.className = 'site__copy';
  const name = document.createElement('strong');
  name.textContent = pending.siteName || pending.domain;
  const domain = document.createElement('span');
  domain.textContent = pending.domain;
  copy.append(name, domain);

  els.pendingSite.replaceChildren(icon, copy);
  els.pendingUser.textContent = pending.username || 'Choose an account below';
  els.pendingMask.textContent = pending.passwordMask || '••••••••';

  const matches = Array.isArray(pending.matches) ? pending.matches : [];
  const exact = matches.find((match) => match.exact);
  els.pendingAccount.replaceChildren();
  for (const match of matches) {
    const option = document.createElement('option');
    option.value = match.id;
    option.textContent = match.exact ? `${match.username} (current)` : match.username;
    els.pendingAccount.append(option);
  }
  if (exact) els.pendingAccount.value = exact.id;
  els.pendingPicker.classList.toggle('hidden', matches.length === 0);
  els.pendingSaveNew.classList.toggle('hidden', matches.length === 0);
  els.pendingSave.textContent = matches.length ? 'Update Password' : 'Save Password';

  els.pendingCard.classList.remove('hidden');
}

async function loadPending(origin) {
  try {
    const pending = await sendMessage({ type: 'keychain:pending:get', origin });
    if (pending?.pending) renderPending(pending);
  } catch {
    // No pending capture for this tab; the manual form remains available.
  }
}

async function savePending(credentialId) {
  els.pendingSave.disabled = true;
  els.pendingNever.disabled = true;
  els.pendingSaveNew.disabled = true;
  els.pendingSave.textContent = credentialId ? 'Updating...' : 'Saving...';

  const state = await sendMessage({ type: 'keychain:desktop-state' })
    .then((result) => result.state)
    .catch(() => 'unknown');
  if (state === 'locked') {
    sendMessage({ type: 'keychain:desktop-wake' }).catch(() => {});
    showPendingMessage('Unlock Key-Chain to finish saving.', 'neutral');
  } else if (state === 'closed') {
    launchDesktopApp();
    showPendingMessage('Opening Key-Chain. Enter your master password to finish saving.', 'neutral');
  }

  try {
    const result = await sendMessage({
      type: 'keychain:pending:save',
      origin: pendingOrigin,
      credentialId: credentialId || undefined,
    });
    showPendingMessage(
      result?.updated ? 'Password updated in Key-Chain.' : 'Saved to Key-Chain.',
      'success',
    );
    closePopupSoon();
  } catch (error) {
    if (error.launch || error.code === 'APP_NOT_RUNNING' || error.code === 'VAULT_LOCKED') {
      if (state !== 'closed' && state !== 'locked') {
        showPendingMessage('Opening Key-Chain. Unlock your vault to finish saving.', 'neutral');
      }
    } else {
      showPendingMessage(FRIENDLY_ERRORS[error.code] || error.message, 'error');
    }
    els.pendingSave.disabled = false;
    els.pendingNever.disabled = false;
    els.pendingSaveNew.disabled = false;
    els.pendingSave.textContent = els.pendingPicker.classList.contains('hidden')
      ? 'Save Password'
      : 'Update Password';
  }
}

/**
 * Runs inside the page. It must not reference anything from this file because
 * Chrome serialises the function before injecting it.
 */
function detectFields() {
  const isVisible = (element) => {
    const style = window.getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return (
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      Number(style.opacity) !== 0 &&
      rect.width > 0 &&
      rect.height > 0
    );
  };

  const passwords = Array.from(document.querySelectorAll('input[type="password"]')).filter(
    (input) => !input.disabled && !input.readOnly && isVisible(input),
  );
  const passwordInput = passwords[0] || null;

  let usernameValue = '';

  if (passwordInput) {
    const container = passwordInput.form || passwordInput.ownerDocument;
    const candidates = Array.from(container.querySelectorAll('input')).filter((input) => {
      const type = (input.type || 'text').toLowerCase();
      if (!['text', 'email', 'tel'].includes(type)) return false;
      if (input.disabled || input.readOnly) return false;
      return isVisible(input);
    });

    const userish = candidates.find((input) => {
      const hint = [
        input.name,
        input.id,
        input.placeholder,
        input.getAttribute('autocomplete'),
        input.getAttribute('aria-label'),
      ]
        .join(' ')
        .toLowerCase();
      return /user|email|login|account|identifier/.test(hint);
    });

    const chosen = userish || candidates[0];
    usernameValue = chosen ? chosen.value : '';
  }

  return {
    website: window.location.href,
    username: usernameValue,
    password: passwordInput ? passwordInput.value : '',
  };
}

async function readPageFields() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return null;
  if (!/^https?:\/\//i.test(tab.url || '')) return null;

  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: detectFields,
    });
    return { fields: result || null, url: tab.url };
  } catch {
    return { fields: null, url: tab.url };
  }
}

async function refreshStatus() {
  try {
    const status = await sendRequest({ path: '/extension/status' });
    if (status?.vaultUnlocked) {
      setChip('Vault unlocked', 'ok');
    } else {
      setChip('Vault locked', 'warn');
    }
  } catch (error) {
    if (error.code === 'INVALID_EXTENSION_TOKEN' || error.code === 'EXTENSION_TOKEN_REQUIRED') {
      setChip('Token invalid', 'error');
    } else if (error.code === 'APP_NOT_RUNNING') {
      setChip('App offline', 'error');
    } else {
      setChip('Offline', 'error');
    }
  }
}

async function initialize() {
  updateThemeButton();

  const stored = await chrome.storage.local.get(TOKEN_KEY);
  const token = typeof stored[TOKEN_KEY] === 'string' ? stored[TOKEN_KEY] : '';

  if (!token) {
    setChip('Not connected', 'warn');
    setConnected(false);
    return;
  }

  setConnected(true);
  setChip('Checking', 'neutral');
  refreshStatus();

  const page = await readPageFields();
  if (page?.url) {
    applySiteIdentity(page.url);
    try {
      await loadPending(new URL(page.url).origin);
    } catch {
      // No pending capture for this origin.
    }
  }

  if (page?.fields) {
    els.website.value = page.fields.website || '';
    els.username.value = page.fields.username || '';
    els.password.value = page.fields.password || '';
  } else if (els.pendingCard.classList.contains('hidden')) {
    showMessage(
      'Could not read this page automatically. Enter the details below and save.',
      'warn',
    );
  }
}

els.themeToggle.addEventListener('click', () => {
  window.KeyChainTheme.toggle();
});

window.addEventListener('keychain-theme', updateThemeButton);

els.openOptions.addEventListener('click', openOptions);
els.optionsLink.addEventListener('click', openOptions);

els.pendingSave.addEventListener('click', () => {
  const credentialId = els.pendingPicker.classList.contains('hidden')
    ? null
    : els.pendingAccount.value;
  savePending(credentialId);
});

els.pendingSaveNew.addEventListener('click', () => savePending(null));

els.pendingNever.addEventListener('click', () => {
  sendMessage({ type: 'keychain:pending:never', origin: pendingOrigin }).catch(() => {});
  hidePendingCard();
});

els.pendingDismiss.addEventListener('click', () => {
  sendMessage({ type: 'keychain:pending:dismiss', origin: pendingOrigin }).catch(() => {});
  hidePendingCard();
});

els.form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearMessage();

  const input = {
    website: els.website.value.trim(),
    username: els.username.value.trim(),
    password: els.password.value,
    notes: els.notes.value,
  };

  if (!input.website || !input.username || !input.password) {
    showMessage('Website, username and password are required.', 'error');
    return;
  }

  els.saveButton.disabled = true;
  els.saveButton.textContent = 'Saving...';

  const state = await sendMessage({ type: 'keychain:desktop-state' })
    .then((result) => result.state)
    .catch(() => 'unknown');
  if (state === 'locked') {
    sendMessage({ type: 'keychain:desktop-wake' }).catch(() => {});
  } else if (state === 'closed') {
    launchDesktopApp();
  }

  try {
    await sendRequest({
      path: '/extension/credentials',
      method: 'POST',
      body: input,
    });

    els.password.value = '';
    els.notes.value = '';
    showMessage('Saved to Key-Chain.', 'success');
    setChip('Vault unlocked', 'ok');
    closePopupSoon();

    // If a pending save reminder exists for this site, discard it so the user
    // is not asked to save the same login twice.
    try {
      const origin = new URL(input.website).origin;
      const clearing = chrome.runtime.sendMessage({ type: 'keychain:pending:dismiss', origin });
      if (clearing?.catch) clearing.catch(() => {});
    } catch {
      // The website field may not be a full URL; nothing to clear.
    }
  } catch (error) {
    if (error.launch || error.code === 'APP_NOT_RUNNING' || error.code === 'VAULT_LOCKED') {
      showMessage(
        'Opening Key-Chain. Unlock your vault, then click Save details again.',
        'warn',
      );
    } else {
      showMessage(FRIENDLY_ERRORS[error.code] || error.message, 'error');
    }
  } finally {
    els.saveButton.disabled = false;
    els.saveButton.textContent = 'Save details';
  }
});

chrome.runtime.onMessage?.addListener((message, sender) => {
  if (sender?.id !== chrome.runtime.id) return;
  if (message?.type !== 'keychain:pending:saved') return;
  if (message.origin && message.origin !== pendingOrigin) return;

  const text = message.updated ? 'Password updated in Key-Chain.' : 'Saved to Key-Chain.';
  if (els.pendingCard.classList.contains('hidden')) showMessage(text, 'success');
  else showPendingMessage(text, 'success');
  closePopupSoon();
});

initialize().catch(() => {
  setChip('Error', 'error');
  setConnected(false);
  els.setupNotice.classList.remove('hidden');
});
