const TOKEN_KEY = 'extensionToken';
const REMINDERS_KEY = 'saveReminders';
const NEVER_SITES_KEY = 'neverSaveDomains';

const els = {
  tokenInput: document.getElementById('tokenInput'),
  showToken: document.getElementById('showToken'),
  saveButton: document.getElementById('saveButton'),
  clearButton: document.getElementById('clearButton'),
  testButton: document.getElementById('testButton'),
  statusText: document.getElementById('statusText'),
  extensionId: document.getElementById('extensionId'),
  message: document.getElementById('message'),
  remindersToggle: document.getElementById('remindersToggle'),
  neverEmpty: document.getElementById('neverEmpty'),
  neverList: document.getElementById('neverList'),
  neverClear: document.getElementById('neverClear'),
  themeGroup: document.getElementById('themeGroup'),
  brandGrid: document.getElementById('brandGrid'),
};

const FRIENDLY_ERRORS = {
  NO_TOKEN: 'No token saved yet. Paste the token from Key-Chain and try again.',
  EXTENSION_TOKEN_REQUIRED: 'No token saved yet. Paste the token from Key-Chain and try again.',
  INVALID_EXTENSION_TOKEN:
    'Key-Chain does not recognize this token. Generate a new one in Key-Chain Settings.',
  VAULT_LOCKED: 'Connected, but the vault is locked. Unlock Key-Chain before saving logins.',
  APP_NOT_RUNNING:
    'Key-Chain is not running. Open the desktop app (it can be minimized), then test again.',
};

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

function setStatus(text, tone) {
  els.statusText.textContent = text;
  els.statusText.dataset.tone = tone || 'neutral';
}

async function testConnection() {
  setStatus('Checking...', 'neutral');

  try {
    const status = await sendRequest({ path: '/extension/status' });
    if (status?.vaultUnlocked) {
      setStatus('Connected. The vault is unlocked and ready to save logins.', 'ok');
    } else {
      setStatus('Connected. The vault is locked — unlock Key-Chain before saving.', 'warn');
    }
  } catch (error) {
    setStatus(FRIENDLY_ERRORS[error.code] || error.message, 'error');
  }
}

async function loadToken() {
  const stored = await chrome.storage.local.get(TOKEN_KEY);
  els.tokenInput.value = typeof stored[TOKEN_KEY] === 'string' ? stored[TOKEN_KEY] : '';
}

async function handleSave() {
  const token = els.tokenInput.value.trim();
  clearMessage();

  if (!token) {
    showMessage('Paste the extension token from Key-Chain first.', 'error');
    return;
  }

  if (!token.startsWith('kc_ext_') || token.length < 24) {
    showMessage('That does not look like a Key-Chain extension token.', 'error');
    return;
  }

  els.saveButton.disabled = true;
  els.saveButton.textContent = 'Saving...';

  try {
    await chrome.storage.local.set({ [TOKEN_KEY]: token });
    showMessage('Token saved.', 'success');
    await testConnection();
  } catch {
    showMessage('Could not save the token in this browser profile.', 'error');
  } finally {
    els.saveButton.disabled = false;
    els.saveButton.textContent = 'Save and test';
  }
}

async function handleClear() {
  await chrome.storage.local.remove(TOKEN_KEY);
  els.tokenInput.value = '';
  clearMessage();
  setStatus('Token removed. The extension is disconnected.', 'warn');
}

/* ---------- Appearance ---------- */

function updateThemeSelection() {
  const current = window.KeyChainTheme.get();
  for (const button of els.themeGroup.querySelectorAll('button')) {
    const active = button.dataset.themeChoice === current;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

/* ---------- Reminders ---------- */

async function loadReminders() {
  const stored = await chrome.storage.local.get({ [REMINDERS_KEY]: true });
  els.remindersToggle.checked = stored[REMINDERS_KEY] !== false;
}

/* ---------- Never-save sites ---------- */

async function renderNeverSites() {
  const stored = await chrome.storage.local.get({ [NEVER_SITES_KEY]: [] });
  const domains = Array.isArray(stored[NEVER_SITES_KEY]) ? stored[NEVER_SITES_KEY] : [];

  els.neverList.replaceChildren();
  for (const domain of domains) {
    const row = document.createElement('div');
    row.className = 'never-item';

    const label = document.createElement('span');
    label.textContent = domain;

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn--ghost';
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      const remaining = domains.filter((item) => item !== domain);
      await chrome.storage.local.set({ [NEVER_SITES_KEY]: remaining });
      renderNeverSites();
    });

    row.append(label, remove);
    els.neverList.append(row);
  }

  els.neverEmpty.classList.toggle('hidden', domains.length > 0);
  els.neverClear.classList.toggle('hidden', domains.length === 0);
}

/* ---------- Brand gallery ---------- */

function renderBrands() {
  const brands = window.KeyChainBrands?.list || [];
  const sorted = [...brands].sort((a, b) => a.name.localeCompare(b.name));

  const fragment = document.createDocumentFragment();
  for (const brand of sorted) {
    const tile = document.createElement('div');
    tile.className = 'brand-tile';
    tile.title = brand.name;

    const icon = document.createElement('img');
    icon.src = window.KeyChainBrands.iconUrl(brand);
    icon.alt = '';
    icon.width = 24;
    icon.height = 24;
    icon.loading = 'lazy';

    const label = document.createElement('span');
    label.textContent = brand.name;

    tile.append(icon, label);
    fragment.append(tile);
  }

  els.brandGrid.append(fragment);
}

els.showToken.addEventListener('change', () => {
  els.tokenInput.type = els.showToken.checked ? 'text' : 'password';
});

els.saveButton.addEventListener('click', handleSave);
els.clearButton.addEventListener('click', handleClear);
els.testButton.addEventListener('click', testConnection);

els.themeGroup.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-theme-choice]');
  if (!button) return;
  window.KeyChainTheme.set(button.dataset.themeChoice);
});

window.addEventListener('keychain-theme', updateThemeSelection);

els.remindersToggle.addEventListener('change', () => {
  chrome.storage.local.set({ [REMINDERS_KEY]: els.remindersToggle.checked });
});

els.neverClear.addEventListener('click', async () => {
  await chrome.storage.local.set({ [NEVER_SITES_KEY]: [] });
  renderNeverSites();
});

els.extensionId.textContent = chrome.runtime.id;

updateThemeSelection();
renderBrands();

Promise.all([loadToken(), loadReminders(), renderNeverSites()]).catch(() => {
  showMessage('Could not read the extension settings.', 'error');
});
