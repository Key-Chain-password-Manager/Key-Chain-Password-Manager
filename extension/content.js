/**
 * Key-Chain automatic login detection and save prompt.
 *
 * Observes login and password-change submissions, hands the detected
 * credentials to the background worker (which keeps them in memory only), and
 * offers a small "Save password to Key-Chain?" card once the user has moved
 * past the login form. The password is never written back into the page, never
 * stored in browser storage, and never shown to page scripts.
 */
(function () {
  const PROMPT_DELAY_MS = 700;
  const SPA_PROMPT_DELAY_MS = 1500;
  const MUTATION_DEBOUNCE_MS = 600;
  const TYPED_USERNAME_TTL_MS = 10 * 60 * 1000;
  const MAX_WEBSITE_LENGTH = 300;
  const MAX_USERNAME_LENGTH = 320;
  const MAX_PASSWORD_LENGTH = 512;

  // The desktop app's own API is not a login site.
  if (
    (location.hostname === '127.0.0.1' || location.hostname === 'localhost') &&
    location.port === '3001'
  ) {
    return;
  }

  let promptHost = null;
  let activePromptStatus = null;
  let activeCloseSoon = null;
  let submitPromptTimer = null;
  let mutationTimer = null;
  let hadPasswordField = false;
  let submittedAt = 0;
  let lastTypedUsername = { value: '', at: 0 };

  /* ---------- DOM heuristics ---------- */

  function isVisible(element) {
    const style = window.getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return (
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      Number(style.opacity) !== 0 &&
      rect.width > 0 &&
      rect.height > 0
    );
  }

  function usableInput(input) {
    return !input.disabled && !input.readOnly && isVisible(input);
  }

  function allRoots() {
    const roots = [document];
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i];
      const hosts = root.querySelectorAll('*');
      for (const element of hosts) {
        if (element.shadowRoot) roots.push(element.shadowRoot);
      }
    }
    return roots;
  }

  function collectInputs(scope) {
    const roots = scope && scope.querySelectorAll ? [scope] : allRoots();
    const inputs = [];
    for (const root of roots) {
      inputs.push(...root.querySelectorAll('input'));
      if (root.querySelectorAll && root !== document && !scope) {
        // Shadow roots were already collected by allRoots().
      }
    }
    return inputs.filter((input) => usableInput(input));
  }

  function labelTextFor(input) {
    const parts = [];
    if (input.labels) {
      for (const label of input.labels) parts.push(label.textContent || '');
    }
    const wrapper = input.closest('label');
    if (wrapper) parts.push(wrapper.textContent || '');
    const labelledBy = input.getAttribute('aria-labelledby');
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const element = document.getElementById(id);
        if (element) parts.push(element.textContent || '');
      }
    }
    return parts.join(' ');
  }

  function hintOf(element) {
    return [
      labelTextFor(element),
      element.name,
      element.id,
      element.placeholder,
      element.getAttribute('autocomplete'),
      element.getAttribute('aria-label'),
    ]
      .join(' ')
      .toLowerCase();
  }

  function isOtpField(input) {
    return /one-time-code|one time|otp|2fa|mfa|verification\s*code|security\s*code|sms\s*code/.test(
      hintOf(input),
    );
  }

  function isPasswordField(input) {
    const type = (input.type || 'text').toLowerCase();
    const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
    return type === 'password' || /current-password|new-password/.test(autocomplete);
  }

  function classifyPassword(input) {
    const hint = hintOf(input);
    const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
    return {
      isCurrent:
        autocomplete.includes('current-password') ||
        /(current|old|existing)[-_ ]?password/.test(hint),
      isNew:
        autocomplete.includes('new-password') ||
        /(^|[^\w])(new|choose)[-_ ]?password/.test(hint),
      isConfirm: /confirm|repeat|retype|verify|password2|password_confirm/.test(hint),
    };
  }

  function looksLikeNonLoginAction(scope) {
    const action = `${(scope.getAttribute && scope.getAttribute('action')) || ''} ${location.pathname}`.toLowerCase();
    if (/(sign[-_]?up|register|create[-_]?account|reset|forgot)/.test(action)) return true;
    return /(delete[-_]?account|remove[-_]?account|payment|checkout|billing|purchase|transfer)/.test(
      action,
    );
  }

  function scoreUsername(input) {
    const hint = hintOf(input);
    const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
    const type = (input.type || 'text').toLowerCase();

    if (/one-time-code|otp|2fa|captcha|search/.test(hint + ' ' + autocomplete)) return -1000;
    if (!['text', 'email', 'tel'].includes(type)) return -1000;

    let score = 0;
    if (autocomplete === 'username' || autocomplete.includes('username')) score += 100;
    if (autocomplete === 'email' || autocomplete.includes('email')) score += 90;
    if (/user|email|login|account|identifier/.test(hint)) score += 45;
    if (type === 'email') score += 20;
    if (/first[-_ ]?name|last[-_ ]?name|full[-_ ]?name|company|organization|captcha|search/.test(hint)) {
      score -= 60;
    }
    return score;
  }

  function pickUsername(inputs, scope, passwordInput) {
    const candidates = inputs
      .filter((input) => !isPasswordField(input) && !isOtpField(input))
      .map((input) => ({ input, score: scoreUsername(input) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);

    const withValue = candidates.find((item) => item.input.value.trim());
    const chosen = withValue || candidates[0];
    let value = chosen ? chosen.input.value.trim() : '';

    // Multi-step logins often ask for email first, then password on a second
    // view. Fall back to the last typed username on this page.
    if (
      !value &&
      lastTypedUsername.value &&
      Date.now() - lastTypedUsername.at < TYPED_USERNAME_TTL_MS
    ) {
      value = lastTypedUsername.value;
    }

    if (!value && passwordInput) {
      // Some sites have only a password field after a previous step.
      value = lastTypedUsername.value;
    }

    return value.slice(0, MAX_USERNAME_LENGTH);
  }

  function analyzeForm(form, target) {
    let scope = form;
    if (!scope && target && target.closest) {
      scope =
        target.closest('form') ||
        target.closest('[role="form"]') ||
        target.closest('main') ||
        target.closest('section') ||
        target;
    }

    let inputs = collectInputs(scope);
    if (!inputs.some(isPasswordField)) inputs = collectInputs(null);

    const passwords = inputs.filter((input) => isPasswordField(input) && !isOtpField(input));
    if (!passwords.length) return null;

    const classified = passwords.map((input) => ({ input, ...classifyPassword(input) }));
    const current = classified.find((item) => item.isCurrent);
    const fresh = classified.filter((item) => item.isNew && !item.isConfirm);
    const plain = classified.filter((item) => !item.isNew && !item.isConfirm);

    let passwordInput = null;
    let intent = 'login';

    if (current && fresh.length) {
      // Password change form: current password + single new password.
      // The username is often implicit on these pages; the existing vault
      // accounts for this domain are offered in the prompt instead.
      passwordInput = fresh[0].input;
      intent = 'change';
    } else if (plain.length === 1 && !fresh.length) {
      // A single regular or current-password field is a normal login.
      passwordInput = plain[0].input;
    } else {
      // Sign-up, confirm-password, or an unrelated multi-password form.
      return null;
    }

    if (!passwordInput || passwordInput.value.length > MAX_PASSWORD_LENGTH) return null;
    if (looksLikeNonLoginAction(scope)) return null;

    const username = pickUsername(inputs, scope, passwordInput);
    const password = passwordInput.value || '';

    if (!password || username.length > MAX_USERNAME_LENGTH) return null;
    if (intent !== 'change' && !username) return null;

    const website = `${location.origin}${location.pathname}`.slice(0, MAX_WEBSITE_LENGTH);

    return {
      origin: location.origin,
      domain: location.hostname.toLowerCase().replace(/^www\./, ''),
      website,
      username,
      password,
      intent,
    };
  }

  /**
   * Ask Windows to launch (or focus) Key-Chain via its fixed wake protocol.
   * Called synchronously after the user's Save click so Chrome grants the
   * external-protocol launch. No credentials ever travel through the URL.
   */
  function launchDesktopApp() {
    try {
      const link = document.createElement('a');
      link.href = 'keychain://wake';
      link.style.display = 'none';
      document.documentElement.appendChild(link);
      link.click();
      link.remove();
    } catch {
      // The browser may block external protocols; the background listener
      // still keeps the pending login for the 10-minute TTL.
    }
  }

  function rememberCredential(credentials) {
    try {
      // Fire-and-forget: the page is usually navigating away right now.
      const sending = chrome.runtime.sendMessage({
        type: 'keychain:pending:create',
        ...credentials,
      });
      if (sending?.catch) sending.catch(() => {});
    } catch {
      // The extension was updated or disabled mid-submit; nothing to do.
    }
  }

  /* ---------- Detection listeners ---------- */

  document.addEventListener(
    'input',
    (event) => {
      const input = event.target;
      if (!input || input.tagName !== 'INPUT' || isPasswordField(input)) return;
      if (!usableInput(input) || isOtpField(input)) return;
      if (scoreUsername(input) <= 0) return;

      const value = input.value.trim();
      if (value && value.length <= MAX_USERNAME_LENGTH) {
        lastTypedUsername = { value, at: Date.now() };
      }
    },
    true,
  );

  function handleSubmit(event) {
    const form = event.composedPath().find((node) => node instanceof HTMLFormElement) || null;
    const credentials = analyzeForm(form, event.target);
    if (!credentials) return;

    submittedAt = Date.now();
    hadPasswordField = true;
    rememberCredential(credentials);
    scheduleReminderCheck();
  }

  document.addEventListener('submit', handleSubmit, true);

  // Some modern sites use <div>-based forms with a button instead of <form>.
  document.addEventListener(
    'click',
    (event) => {
      const button = event.target && event.target.closest
        ? event.target.closest('button, input[type="submit"], [role="button"]')
        : null;
      if (!button || button.disabled) return;
      const text = `${button.textContent || button.value || ''} ${button.getAttribute('aria-label') || ''}`.toLowerCase();
      if (!/log\s*in|sign\s*in|submit|continue|change\s*password|update\s*password/.test(text)) {
        return;
      }

      const container = button.closest('main, section, div');
      // Wait one tick so page click handlers can reveal/convert a password
      // field before we inspect the form.
      window.setTimeout(() => {
        const credentials = analyzeForm(container, container);
        if (!credentials) return;

        submittedAt = Date.now();
        hadPasswordField = true;
        rememberCredential(credentials);
        scheduleReminderCheck();
      }, 0);
    },
    true,
  );

  function hasVisiblePasswordField() {
    return collectInputs(null).some(isPasswordField);
  }

  // Only inspect the DOM after a submission; scanning every mutation on a
  // large dynamic page would be wasteful.
  new MutationObserver(() => {
    if (Date.now() - submittedAt > 30000) return;
    const hasPassword = hasVisiblePasswordField();
    if (hadPasswordField && !hasPassword) {
      // A single-page app replaced the login form with the logged-in view.
      if (mutationTimer) clearTimeout(mutationTimer);
      mutationTimer = window.setTimeout(checkForPending, MUTATION_DEBOUNCE_MS);
    }
    hadPasswordField = hasPassword;
  }).observe(document.documentElement || document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['type', 'autocomplete', 'class', 'style', 'hidden'],
  });

  /* ---------- Messaging ---------- */

  function sendMessage(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error('The Key-Chain extension is unavailable.'));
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

  const FRIENDLY_ERRORS = {
    NO_TOKEN:
      'Connect the extension to Key-Chain first (extension settings), then save this login from the popup.',
    EXTENSION_TOKEN_REQUIRED:
      'Connect the extension to Key-Chain first (extension settings), then save this login from the popup.',
    INVALID_EXTENSION_TOKEN: 'The extension token is no longer valid. Generate a new one in Key-Chain.',
    VAULT_LOCKED: 'Unlock Key-Chain, then try again.',
    APP_NOT_RUNNING: 'Opening Key-Chain. Enter your master password to finish saving.',
    PENDING_EXPIRED: 'This reminder expired. Open the extension popup to save the login.',
    REMINDERS_DISABLED: 'Save reminders are turned off in extension settings.',
  };

  /* ---------- Save password popup ---------- */

  function promptStyles() {
    return `
      :host {
        all: initial;
        position: fixed;
        right: 20px;
        bottom: 20px;
        z-index: 2147483647;
      }
      *,
      *::before,
      *::after {
        box-sizing: border-box;
      }
      .card {
        width: 332px;
        max-width: calc(100vw - 40px);
        padding: 16px;
        border-radius: 14px;
        border: 1px solid #dbe3ef;
        background: #ffffff;
        color: #0f172a;
        font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif;
        font-size: 13px;
        line-height: 1.45;
        box-shadow: 0 18px 44px rgba(15, 23, 42, 0.24);
      }
      .head {
        display: flex;
        align-items: flex-start;
        gap: 10px;
      }
      .logo {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 34px;
        height: 34px;
        flex-shrink: 0;
        border-radius: 9px;
        background: #2563eb;
        color: #ffffff;
        font-size: 16px;
        font-weight: 700;
      }
      .head__copy {
        flex: 1;
        min-width: 0;
      }
      .head strong {
        display: block;
        font-size: 13.5px;
        font-weight: 700;
      }
      .head span {
        display: block;
        margin-top: 1px;
        color: #64748b;
        font-size: 11.5px;
      }
      .close {
        flex-shrink: 0;
        width: 24px;
        height: 24px;
        padding: 0;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: #94a3b8;
        font-family: inherit;
        font-size: 16px;
        line-height: 1;
        cursor: pointer;
      }
      .close:hover {
        background: #f1f5f9;
        color: #0f172a;
      }
      .site {
        display: flex;
        align-items: center;
        gap: 9px;
        margin: 12px 0 10px;
        padding: 9px 11px;
        border: 1px solid #e2e8f0;
        border-radius: 9px;
        background: #f8fafc;
      }
      .site__icon {
        flex-shrink: 0;
        width: 26px;
        height: 26px;
        padding: 3px;
        border: 1px solid #e2e8f0;
        border-radius: 7px;
        background: #ffffff;
        object-fit: contain;
      }
      .site__copy {
        display: flex;
        flex-direction: column;
        min-width: 0;
      }
      .site__name {
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .site__domain {
        color: #64748b;
        font-size: 11.5px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .details {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-bottom: 12px;
      }
      .row {
        display: flex;
        align-items: baseline;
        gap: 8px;
        min-width: 0;
        font-size: 12px;
      }
      .row__label {
        flex-shrink: 0;
        width: 62px;
        color: #64748b;
        font-size: 11.5px;
      }
      .row__value {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .row__value--masked {
        letter-spacing: 2px;
        font-size: 12px;
      }
      .picker {
        display: flex;
        flex-direction: column;
        gap: 5px;
        margin-bottom: 11px;
      }
      .picker label {
        color: #64748b;
        font-size: 11px;
        font-weight: 600;
      }
      .picker select {
        width: 100%;
        padding: 7px 9px;
        border: 1px solid #dbe3ef;
        border-radius: 8px;
        background: #ffffff;
        color: #0f172a;
        font-family: inherit;
        font-size: 12px;
      }
      .actions {
        display: flex;
        gap: 8px;
      }
      button.action {
        flex: 1;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid transparent;
        font-family: inherit;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
      }
      button.action:disabled {
        cursor: default;
        opacity: 0.65;
      }
      .save {
        background: #2563eb;
        color: #ffffff;
      }
      .save:hover:not(:disabled) {
        background: #1d4ed8;
      }
      .never {
        background: transparent;
        border-color: #e2e8f0;
        color: #64748b;
      }
      .never:hover:not(:disabled) {
        color: #0f172a;
      }
      .link {
        display: block;
        width: 100%;
        margin-top: 8px;
        padding: 2px;
        border: 0;
        background: transparent;
        color: #2563eb;
        font-family: inherit;
        font-size: 11.5px;
        cursor: pointer;
      }
      .link:hover {
        text-decoration: underline;
      }
      .status {
        margin-top: 10px;
        padding: 7px 9px;
        border-radius: 7px;
        background: #f8fafc;
        color: #64748b;
        font-size: 11px;
      }
      .status[data-tone="error"] {
        background: #fef2f2;
        color: #dc2626;
      }
      .status[data-tone="success"] {
        background: #f0fdf4;
        color: #15803d;
      }
      @media (prefers-color-scheme: dark) {
        .card {
          background: #111a2b;
          border-color: #223049;
          color: #e6edf7;
        }
        .head span,
        .row__label,
        .site__domain,
        .never {
          color: #93a4bd;
        }
        .close {
          color: #6b7f9c;
        }
        .close:hover {
          background: #1c2940;
          color: #e6edf7;
        }
        .site {
          background: #0e1626;
          border-color: #223049;
        }
        .site__icon {
          background: #ffffff;
          border-color: #223049;
        }
        .picker select {
          background: #0e1626;
          border-color: #223049;
          color: #e6edf7;
        }
        .never {
          border-color: #223049;
        }
        .never:hover {
          color: #e6edf7;
        }
        .save {
          background: #3b82f6;
          color: #0b1220;
        }
        .link {
          color: #60a5fa;
        }
        .status {
          background: #0e1626;
          color: #93a4bd;
        }
        .status[data-tone="error"] {
          background: rgba(220, 38, 38, 0.16);
          color: #f87171;
        }
        .status[data-tone="success"] {
          background: rgba(21, 128, 61, 0.18);
          color: #4ade80;
        }
      }
    `;
  }

  function removePrompt() {
    if (promptHost) promptHost.remove();
    promptHost = null;
    activePromptStatus = null;
    activeCloseSoon = null;
  }

  function showPrompt(pending) {
    if (promptHost) return;

    const host = document.createElement('div');
    host.setAttribute('data-keychain-reminder', '');

    const shadow = host.attachShadow({ mode: 'closed' });

    // Constructed stylesheets are not blocked by a strict page style-src CSP.
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(promptStyles());
      shadow.adoptedStyleSheets = [sheet];
    } catch {
      const style = document.createElement('style');
      style.textContent = promptStyles();
      shadow.append(style);
    }

    const matches = Array.isArray(pending.matches) ? pending.matches : [];
    const isUpdate = matches.length > 0;
    const exactMatch = matches.find((match) => match.exact);

    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', isUpdate ? 'Update password?' : 'Save password to Key-Chain?');

    const head = document.createElement('div');
    head.className = 'head';

    const logo = document.createElement('div');
    logo.className = 'logo';
    logo.textContent = 'K';

    const headCopy = document.createElement('div');
    headCopy.className = 'head__copy';
    const title = document.createElement('strong');
    title.textContent = isUpdate ? 'Update password?' : 'Save password to Key-Chain?';
    const subtitle = document.createElement('span');
    subtitle.textContent = isUpdate
      ? 'An account for this site is already saved. Update its password?'
      : 'Store this login in your encrypted local vault.';
    headCopy.append(title, subtitle);

    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'close';
    closeButton.setAttribute('aria-label', 'Dismiss');
    closeButton.textContent = '×';

    head.append(logo, headCopy, closeButton);

    const site = document.createElement('div');
    site.className = 'site';
    const siteIcon = document.createElement('img');
    siteIcon.className = 'site__icon';
    const bundledIcon = pending.siteIconUrl || '';
    const detectedIcon = pending.faviconUrl || '';
    siteIcon.src = detectedIcon || bundledIcon;
    siteIcon.alt = '';
    if (detectedIcon && bundledIcon) {
      siteIcon.addEventListener(
        'error',
        () => {
          siteIcon.src = bundledIcon;
        },
        { once: true },
      );
    }
    const siteCopy = document.createElement('div');
    siteCopy.className = 'site__copy';
    const siteName = document.createElement('span');
    siteName.className = 'site__name';
    siteName.textContent = pending.siteName || pending.domain;
    const siteDomain = document.createElement('span');
    siteDomain.className = 'site__domain';
    siteDomain.textContent = pending.domain;
    siteCopy.append(siteName, siteDomain);
    site.append(siteIcon, siteCopy);

    const details = document.createElement('div');
    details.className = 'details';
    const rows = [['Password', pending.passwordMask || '••••••••', true]];
    if (pending.username) rows.unshift(['Username', pending.username, false]);
    for (const [label, value, masked] of rows) {
      const row = document.createElement('div');
      row.className = 'row';
      const labelEl = document.createElement('span');
      labelEl.className = 'row__label';
      labelEl.textContent = label;
      const valueEl = document.createElement('span');
      valueEl.className = masked ? 'row__value row__value--masked' : 'row__value';
      valueEl.textContent = value;
      row.append(labelEl, valueEl);
      details.append(row);
    }

    // Multiple accounts on the same site: let the user choose which one to update.
    let picker = null;
    if (isUpdate && matches.length > 1) {
      const pickerWrap = document.createElement('div');
      pickerWrap.className = 'picker';
      const pickerLabel = document.createElement('label');
      pickerLabel.textContent = 'Account to update';
      picker = document.createElement('select');
      for (const match of matches) {
        const option = document.createElement('option');
        option.value = match.id;
        option.textContent = match.exact ? `${match.username} (current)` : match.username;
        picker.append(option);
      }
      if (exactMatch) picker.value = exactMatch.id;
      pickerWrap.append(pickerLabel, picker);
      card.append(head, site, details, pickerWrap);
    } else {
      card.append(head, site, details);
    }

    const actions = document.createElement('div');
    actions.className = 'actions';
    const saveButton = document.createElement('button');
    saveButton.type = 'button';
    saveButton.className = 'action save';
    saveButton.textContent = isUpdate ? 'Update Password' : 'Save Password';
    const secondaryButton = document.createElement('button');
    secondaryButton.type = 'button';
    secondaryButton.className = 'action never';
    secondaryButton.textContent = isUpdate ? 'Cancel' : 'Never';
    actions.append(saveButton, secondaryButton);
    card.append(actions);

    const status = document.createElement('div');
    status.className = 'status';
    status.hidden = true;
    card.append(status);

    shadow.append(card);
    document.documentElement.appendChild(host);
    promptHost = host;

    function setStatus(text, tone) {
      status.hidden = false;
      status.textContent = text;
      status.dataset.tone = tone || 'neutral';
    }

    function closeSoon() {
      window.setTimeout(removePrompt, 400);
    }

    activePromptStatus = setStatus;
    activeCloseSoon = closeSoon;

    function setBusy(busy) {
      saveButton.disabled = busy;
      secondaryButton.disabled = busy;
      if (picker) picker.disabled = busy;
    }

    async function save(credentialId) {
      setBusy(true);
      saveButton.textContent = credentialId ? 'Updating...' : 'Saving...';

      // Probe the desktop app state first so keychain://wake fires within the
      // user's click activation when the app is closed or its vault is locked.
      const stateResponse = await sendMessage({ type: 'keychain:desktop-state' }).catch(() => null);
      const state = stateResponse?.state || 'unknown';
      if (state === 'locked') {
        // The app is running: call it directly to surface the unlock window.
        sendMessage({ type: 'keychain:desktop-wake' }).catch(() => {});
        setStatus('Unlock Key-Chain to finish saving.', 'neutral');
      } else if (state === 'closed') {
        launchDesktopApp();
        setStatus('Opening Key-Chain. Enter your master password to finish saving.', 'neutral');
      }

      try {
        await sendMessage({
          type: 'keychain:pending:save',
          origin: location.origin,
          credentialId: credentialId || undefined,
        });
        setStatus(credentialId ? 'Password updated in Key-Chain.' : 'Saved to Key-Chain.', 'success');
        closeSoon();
      } catch (error) {
        if (error.launch || error.code === 'APP_NOT_RUNNING' || error.code === 'VAULT_LOCKED') {
          if (state !== 'closed' && state !== 'locked') {
            setStatus(
              error.code === 'VAULT_LOCKED'
                ? 'Unlock Key-Chain to finish saving.'
                : 'Opening Key-Chain. Unlock your vault to finish saving.',
              'neutral',
            );
          }
        } else {
          setStatus(FRIENDLY_ERRORS[error.code] || error.message, 'error');
        }
        setBusy(false);
        saveButton.textContent = 'Try again';
      }
    }

    saveButton.addEventListener('click', () => {
      const selected = isUpdate
        ? picker
          ? picker.value
          : matches[0].id
        : null;
      save(selected);
    });

    secondaryButton.addEventListener('click', () => {
      const messageType = isUpdate ? 'keychain:pending:dismiss' : 'keychain:pending:never';
      sendMessage({ type: messageType, origin: location.origin }).catch(() => {});
      removePrompt();
    });

    closeButton.addEventListener('click', () => {
      sendMessage({ type: 'keychain:pending:dismiss', origin: location.origin }).catch(() => {});
      removePrompt();
    });
  }

  function detectedFaviconUrl() {
    const links = document.querySelectorAll(
      'link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]',
    );
    for (const link of links) {
      const href = link.getAttribute('href');
      if (!href) continue;
      try {
        const url = new URL(href, location.href);
        if (
          (url.protocol === 'http:' || url.protocol === 'https:') &&
          url.origin === location.origin
        ) {
          return url.href;
        }
      } catch {
        // Ignore malformed href values.
      }
    }
    return `${location.origin}/favicon.ico`;
  }

  function detectedPageTitle() {
    const title = (document.title || '').trim();
    if (!title) return '';
    return title.split(/\s+[|–—-]\s+/)[0].trim().slice(0, 60);
  }

  function scheduleReminderCheck() {
    // A normal login navigates away, so the next page load will check. This
    // timer covers single-page apps that submit without reloading.
    if (submitPromptTimer) clearTimeout(submitPromptTimer);
    submitPromptTimer = window.setTimeout(() => {
      submitPromptTimer = null;
      if (document.visibilityState === 'visible') checkForPending();
    }, SPA_PROMPT_DELAY_MS);
  }

  async function checkForPending() {
    // Do not cover a login form (failed login or still on the login page).
    if (hasVisiblePasswordField()) return;

    try {
      const result = await sendMessage({
        type: 'keychain:pending:get',
        origin: location.origin,
        faviconUrl: detectedFaviconUrl(),
        pageTitle: detectedPageTitle(),
      });
      if (result?.pending) showPrompt(result);
    } catch {
      // Not connected, extension reloading, etc. Stay quiet.
    }
  }

  // The background worker broadcasts this when an unlock-triggered resume succeeds.
  chrome.runtime.onMessage?.addListener((message, sender) => {
    if (sender?.id !== chrome.runtime.id) return;
    if (message?.type !== 'keychain:pending:saved') return;
    if (message.origin !== location.origin || !activePromptStatus) return;

    activePromptStatus(
      message.updated ? 'Password updated in Key-Chain.' : 'Saved to Key-Chain.',
      'success',
    );
    activeCloseSoon?.();
  });

  window.setTimeout(checkForPending, PROMPT_DELAY_MS);
})();
