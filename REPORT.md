# Key-Chain Browser Extension — Work Report & Auto-Launch Implementation Plan

> Status: **Implemented and tested locally (uncommitted).** The automatic
> app-launch / unlock-resume feature described in sections 5–9 was implemented
> after this plan was approved; see section 12 for the exact files and test
> results. Nothing has been committed or pushed to GitHub (`HEAD` remains
> `2b9eb4f`).

---

## 1. Executive summary

Key-Chain is a local Windows password manager with three parts:

1. **Electron desktop app** (`electron/main.js`, `frontend/`) — owns the vault key in
   memory and the UI.
2. **Local Node backend** (`backend/`) — spawned by Electron on `127.0.0.1:3001`,
   owns SQLite and AES-256-GCM encryption.
3. **Manifest V3 browser extension** (`extension/`) — detects logins, offers to save,
   and talks to the backend with a paired token.

The extension never touches SQLite and never sees the vault key. It sends credentials
to `http://127.0.0.1:3001/api`, and the backend encrypts them with the key from the
active desktop session (`getActiveSessionKey()`).

**Already delivered (local working tree):**
- Backend extension API: hashed pairing tokens, status, encrypted save, existing-account
  match, domain-scoped update, `no-store` headers, strict origin checks.
- Desktop Settings → **Browser extension** section to generate/copy/revoke tokens.
- Extension: automatic login detection, Google-style **Save password to Key-Chain?**
  popup with detected favicon/site name/domain/username/masked password, **Save
  Password** / **Never**, **Update password?** with **Update Password** / **Cancel**,
  multiple-account picker, themes, 14 bundled brand SVGs, never-save list, and a
  popup fallback card.
- Security hardening: passwords only in service-worker memory (10-minute TTL), no
  password logging, closed Shadow DOM + constructed stylesheet (CSP-safe), no
  `innerHTML`/`eval`, trusted-context restriction on `storage.local`.

**Next feature (this task):** automatically launch/focus the Electron app when the
extension needs it, show the existing unlock window, and **resume the pending save
automatically after the user unlocks** — without the user returning to the site or
clicking Save again.

---

## 2. Architecture map

```text
Browser page (login form)
   │  submit / click / MutationObserver  [extension/content.js]
   ▼
Chrome runtime messages (origin + sender validated)
   │  keychain:pending:create / get / save / dismiss / never / desktop-state
   ▼
Extension service worker [extension/background.js]
   │  holds pending password in memory (10-min TTL)
   │  paired token from chrome.storage.local (TRUSTED_CONTEXTS)
   │  fetch http://127.0.0.1:3001/api  [Authorization: Bearer kc_ext_...]
   ▼
Local backend [backend/src/routes/extension.routes.js]
   │  requireExtensionToken (SHA-256 hash lookup)
   │  getActiveSessionKey() from desktop session (memory only)
   │  AES-256-GCM with per-field IV + AAD 'key-chain:credential:v1:<id>:<field>'
   ▼
SQLite (%APPDATA%\key-chain\key-chain.db)
   credentials(id, website, domain, *_iv, *_ciphertext, *_auth_tag, created_at, updated_at)

Electron main process [electron/main.js]
   ├─ spawns backend (bundled node.exe + backend/src/server.js in packaged builds)
   ├─ single-instance lock; shows login window on start, dashboard after unlock
   ├─ sessionToken lives in main.js memory only; never sent to renderer
   └─ IPC via electron/preload.js allowlist (auth:unlock → window:unlocked)
```

**Key security boundary:** the extension authenticates with a *pairing token* whose
SHA-256 hash is stored in `extension_tokens`; the desktop app authenticates with a
*session token* that maps to the unwrapped vault key. Extension API routes borrow
the active desktop session's key through `getActiveSessionKey()`. When no desktop
session exists (locked or closed app), that function returns `null` and the backend
answers `401 VAULT_LOCKED`.

---

## 3. Completed work — detailed log

### 3.1 Backend extension API (`backend/src`)

| File | What was added / changed |
| --- | --- |
| `security/extension-token.js` | `kc_ext_` + 32 random bytes (base64url); stores only `sha256(token)`. |
| `middleware/require-extension-token.js` | Bearer token → `authenticateExtensionToken`; errors `EXTENSION_TOKEN_REQUIRED`, `INVALID_EXTENSION_TOKEN`. |
| `middleware/restrict-origin.js` | Allows `chrome-extension://[a-p]{32}` / `moz-extension://<uuid>`, optional `EXTENSION_ORIGIN` pin; sets `Access-Control-Allow-Private-Network`. |
| `routes/extension.routes.js` | `Cache-Control: no-store` on all extension routes; `/extension/status`, `/credentials/match`, `/credentials` (POST), `/credentials/:id` (PUT) with `requireExtensionToken`; `/extension/tokens` (POST/GET/DELETE) with `requireVault`. |
| `services/extension.service.js` | `getExtensionStatus`, `saveExtensionCredential`, `matchExtensionCredentials` (returns `{id, website, domain, username, updatedAt, exact}` only — **no passwords**), `updateExtensionCredential` (domain-scoped, re-encrypts via `updateCredential`, response omits password/notes). Copied vault keys are zeroed in `finally`. |
| `services/credential.service.js` | Exported `decryptField` so match can decrypt only usernames. |

### 3.2 Desktop app pairing UI

- `electron/main.js:519-530` — IPC `extension:token-create`, `extension:token-list`,
  `extension:token-revoke` (all use the desktop `sessionToken`, never exposed to renderer).
- `electron/preload.js:18-20` — allowlisted those channels.
- `frontend/src/context/VaultContext.jsx:248-258` — context helpers.
- `frontend/src/components/SettingsPanel.jsx:409-517` — **Settings → Browser extension**
  section: token count badge, Generate, one-time token display + Copy, token list with
  Created/Last used and Revoke (trash) button.
- `frontend/dist` was rebuilt (`npm run build:ui`) so a running/installed copy that uses
  the built bundle sees this section after restarting the app.

### 3.3 Extension (`extension/`)

- `manifest.json` — MV3 v0.4.0; permissions `storage`, `activeTab`, `scripting`,
  `alarms`, `notifications`; host
  permission `http://127.0.0.1:3001/*`; `web_accessible_resources` for bundled brand
  SVGs and `globe.svg`.
- `content.js` — login detection + save prompt:
  - Heuristics: `autocomplete`, `<label>`, `aria-label`, `aria-labelledby`, placeholder,
    type, form action/path, input ordering, last-typed username. Open shadow roots,
    `MutationObserver` for SPA transitions, button-based `<div>` forms, and
    password-change forms (`current-password` + `new-password`).
  - Skips sign-up, reset, OTP, delete-account, and payment forms.
  - Closed Shadow DOM + `CSSStyleSheet`/`adoptedStyleSheets` (CSP-safe).
  - Prompt title **Save password to Key-Chain?** or **Update password?**, detected
    same-origin favicon (bundled brand SVG fallback), site name, domain, username,
    masked password (`'•'.repeat(...)` from background), buttons **Save Password** /
    **Never** or **Update Password** / **Cancel**, account `<select>` when several
    accounts exist, × dismiss, success status, auto-close after 1.2s.
- `background.js` — API bridge + pending logic:
  - `API_BASE = http://127.0.0.1:3001/api`, 8s timeout, mapped error codes.
  - Pending credentials in `pendingByOrigin` Map (service-worker memory, 10-min TTL),
    origin/sender checks, SHA-256 submission fingerprint to suppress identical
    failed-login retries, never-save domain list in `chrome.storage.local`.
  - Message types: `keychain:request` (extension pages only),
    `keychain:pending:create|get|save|dismiss|never`.
  - `getPending` calls `/extension/credentials/match`, returns metadata + masked
    password + brand site identity + same-origin favicon + page title; never plaintext.
  - `savePending` POSTs new credentials or PUTs an update with `credentialId`.
- `popup.js` / `popup.html` — pending-save banner fallback, manual form, theme toggle,
  site identity; `options.js` / `options.html` — token setup, connection test, reminder
  toggle, theme selector, brand gallery, **Never save sites** management.
- `theme.js`, `brands.js`, `styles.css`, `icons/` — theme system, 14 bundled SVGs.
- `README.md` — setup, security notes, endpoints, threat model.

### 3.4 Verification performed so far

| Check | Result |
| --- | --- |
| `npm test --prefix backend` | **54/54 pass** (including extension match/update/wake/no-store/CORS tests) |
| `npm run test:extension` (`tests/extension-logic.test.js`, `tests/wake-protocol.test.js`) | **18/18 pass** (memory-only capture, spoofing, retries, update/save, Never, TTL, favicon validation, three desktop states, wake protocol) |
| Browser fixture checks (6 form structures) | standard, custom div/button, password change detected; sign-up and OTP ignored; shadow DOM detected |
| Browser prompt UI (3 variants) | new login, existing account, multiple accounts — no console errors |
| End-to-end live backend harness | capture → encrypted SQLite row → desktop decrypt → existing-account update (no duplicate) → Never |
| Chrome `--pack-extension` | succeeds |

---

## 4. Deep dive: architecture relevant to auto-launch

### 4.1 Electron main process (`electron/main.js`, 742 lines)

**Startup (`initialize()`, lines 700–742):**
```js
if (!app.requestSingleInstanceLock()) { app.quit(); return; }

app.on('second-instance', () => {
  const target = mainWindow && !mainWindow.isDestroyed() ? mainWindow : loginWindow;
  if (!target || target.isDestroyed()) return;
  if (target.isMinimized()) target.restore();
  target.focus();
});

app.whenReady().then(async () => {
  startBackend();
  const ready = await waitForBackend();   // polls GET /api/health, up to ~60 s
  if (!ready) { dialog.showErrorBox(...); app.quit(); return; }
  setupIpc();
  startAutoLockTimer();
  showLoginWindow();                      // always starts on the unlock screen
  startUpdater();
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { shuttingDown = true; ...; backendProcess.kill(); });
```

- **Single instance:** `requestSingleInstanceLock()` + `second-instance` already
  restores/focuses `mainWindow` or `loginWindow`, **but ignores `argv`** — so no external
  command can be conveyed today.
- **Backend spawn (`startBackend()`, lines 63–99):** packaged builds use
  `resources/runtime/win-x64/node.exe` with `resources/backend/src/server.js`;
  development uses `node` on `PATH`. Env is an explicit allowlist plus `NODE_ENV`,
  `HOST=127.0.0.1`, `PORT=3001`. Closing all windows calls `app.quit()` and kills the
  backend, which drops all in-memory sessions.
- **Windows (`windowOptions`, `showLoginWindow`, `showDashboard`, lines 630–698):**
  `showLoginWindow()` creates a fixed 500×720 `?view=login` window and closes the
  dashboard; `showDashboard()` closes the login window and opens 1280×820 `?view=dashboard`.
  There is no tray, no `activate` handler, no OS auto-launch, no native messaging, no
  custom protocol, and no named pipe.
- **Auth IPC (lines 411–496):** `auth:unlock` calls `POST /api/auth/unlock` with the
  master password, sets `sessionToken = result.token` in main-process memory, loads the
  auto-lock setting, and returns status only (never the token). Frontend
  `VaultContext.unlock()` then calls `window:unlocked` → `showDashboard()`.
  `auth:status` returns `{configured, unlocked, recoveryConfigured,
  recoveryAcknowledged, recoverySetupRequired}`.
- **Auto-lock (lines 599–615):** every 1s, if idle > `autoLockMinutes`, calls
  `POST /auth/lock`, nulls `sessionToken`, and calls `showLoginWindow()`.
- **IPC security (`electron/preload.js`):** `contextBridge.exposeInMainWorld('keychain',
  Object.freeze({invoke, onAutoLock, onUpdaterState}))` with a strict channel allowlist;
  `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.

### 4.2 Backend auth (`backend/src`)

- `GET /api/auth/status` → `{configured, unlocked, ...}` where `unlocked = Boolean(token
  && getSessionKey(token))`. No auth required.
- `POST /api/auth/unlock` → `{status:'unlocked', token, recoveryAcknowledged, ...}`;
  errors `400/401 INVALID_MASTER_PASSWORD`, `409 NOT_CONFIGURED`,
  `429 TOO_MANY_ATTEMPTS` (5 failures / 30s via `security/login-guard.js`).
- `POST /api/auth/lock` (`requireVault`) → `{status:'locked'}`; zeroes the key buffer.
- `GET /api/health` → `{status:'ok'|'degraded', ...}`; no auth; used by Electron's
  `waitForBackend()`.

### 4.3 Extension save flow today

1. `content.js` captures submit → `keychain:pending:create` → `background.js` stores
   `{origin, domain, website, username, password, intent, createdAt}` in
   `pendingByOrigin` (memory only, 10-min TTL).
2. On the next page without a visible password field, `content.js` calls
   `keychain:pending:get`; background calls `/extension/credentials/match` and returns
   metadata + `passwordMask` (never plaintext) + `matches`.
3. Clicking **Save Password** sends `keychain:pending:save` → background POSTs
   `/extension/credentials` (or PUT `/extension/credentials/:id` for updates).
4. On `APP_NOT_RUNNING` or `VAULT_LOCKED`, the pending password is **kept** for "Try
   again" until TTL — but nothing launches or focuses the app, and nothing resumes
   after unlock. That is the gap this feature closes.

---

## 5. New feature: requirements & three-state matrix

| State | Detection | Required behaviour |
| --- | --- | --- |
| **1. App running + vault unlocked** | `GET /extension/status` returns `vaultUnlocked: true` | Save immediately via existing `POST`/`PUT`; clear pending; success confirmation. |
| **2. App running + vault locked** | `GET /extension/status` returns `vaultUnlocked: false` | Trigger authentication-required wake signal; focus existing login window; no second instance; pending kept; auto-resume after unlock. |
| **3. App completely closed** | fetch fails (`APP_NOT_RUNNING`) | Launch Key-Chain via Windows protocol, showing the existing security/unlock screen; **do not auto-unlock**; pending kept; auto-resume after user enters master password. |
| **4. Unpaired / revoked token** | `NO_TOKEN` / `INVALID_EXTENSION_TOKEN` | Do **not** launch; ask user to pair in extension Options. |

---

## 6. Decisions you approved

1. **Custom protocol `keychain://wake`** (not Native Messaging).
   - Windows NSIS installer registers the `keychain` URL scheme under HKCU; Electron
     also calls `app.setAsDefaultProtocolClient('keychain')` for packaged/dev runs.
   - Protocol activation is delivered to the existing process via `second-instance`
     `argv` (single-instance lock prevents a second app).
   - **Why not Native Messaging:** Chrome Native Messaging on Windows requires a
     compiled host `.exe`, Chrome/Edge registry manifests, and installer/host
     deployment — substantially more build and maintenance complexity. A protocol
     handler needs no new binary and no new npm dependency. The tradeoff is that
     Chrome may show its standard "Open Key-Chain?" confirmation on first use.
   - **Rule:** the URL carries only a fixed wake signal (`keychain://wake`), never
     credentials, usernames, tokens, or master passwords (URLs can leak to OS/Chrome
     history/logs).
2. **Memory-only `chrome.storage.session`** for pending credentials while awaiting unlock.
   - `chrome.storage.session` is RAM-backed and cleared when the browser exits; it is
     **not** `localStorage`, `sessionStorage`, or `chrome.storage.local`, and stores no
     plaintext on disk.
   - Set `accessLevel: 'TRUSTED_CONTEXTS'` so web-page content scripts cannot read it.
   - 10-minute TTL, cleared on save, Cancel/Never/dismiss, or expiry.
   - **Why:** MV3 service workers are terminated after ~30s idle. Pure in-memory Map
     storage would be lost while the user types their master password, defeating the
     "resume automatically" requirement. Memory-only session storage survives worker
     restarts within the same browser session with no disk persistence.

---

## 7. Implementation plan (file by file)

### Step 1 — Electron wake protocol

**New `electron/wake-protocol.js`** (pure JS, no `electron` import → unit-testable):
- `WAKE_URL = 'keychain://wake'`
- `isWakeArgument(value)` — strict case-insensitive match `/^keychain:\/\/wake\/?$/`
  (rejects unknown paths/queries/arbitrary URLs).
- `hasWakeRequest(argv)` — `Array.isArray(argv) && argv.some(isWakeArgument)`.

**`electron/main.js`:**
- Register scheme after `whenReady()`:
  ```js
  function registerWakeProtocol() {
    if (!app.isPackaged && process.env.KEYCHAIN_REGISTER_PROTOCOL !== '1') return;
    try {
      if (app.isPackaged) app.setAsDefaultProtocolClient('keychain');
      else app.setAsDefaultProtocolClient('keychain', process.execPath, [path.join(__dirname, '..')]);
    } catch (error) { writeLine(process.stderr, `[Key-Chain] Protocol registration failed: ${error.message}\n`); }
  }
  ```
- Update `second-instance` to accept `(event, argv)`:
  - When `hasWakeRequest(argv)` and `!sessionToken`: call existing `showLoginWindow()`
    (which brings the unlock window to the foreground, no second instance).
  - Otherwise: existing restore/show/focus behaviour.
- Add `app.on('open-url', ...)` for macOS parity (ignored on Windows).

**New `build/nsis-protocol.nsh`** + `package.json` `build.nsis.include`:
```nsi
!macro customInstall
  WriteRegStr HKCU "Software\Classes\keychain" "" "URL:Key-Chain Protocol"
  WriteRegStr HKCU "Software\Classes\keychain" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\keychain\DefaultIcon" "" "$INSTDIR\Key-Chain.exe,0"
  WriteRegStr HKCU "Software\Classes\keychain\shell\open\command" "" '"$INSTDIR\Key-Chain.exe" "%1"'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\keychain"
!macroend
```

### Step 2 — Extension manifest & pending storage

**`extension/manifest.json`:** add `"alarms"` and `"notifications"` permissions.

**`extension/background.js`:**
- Add `PENDING_PREFIX = 'keychainPending:'`, `ALARM_NAME = 'keychain:await-unlock'`,
  set `chrome.storage.session.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'})`.
- Move pending reads/writes from `pendingByOrigin` Map to `chrome.storage.session`
  (key `keychainPending:<origin>`), keeping the same 10-minute TTL and origin check.
- Keep `retryByOrigin` (SHA-256 digests only) in memory.
- Extend `apiRequest` with optional `timeoutMs`.
- Add `detectDesktopState()`:
  - `NO_TOKEN` / `INVALID_EXTENSION_TOKEN` / `EXTENSION_TOKEN_REQUIRED` → `'unpaired'`
  - `GET /extension/status` succeeded with `vaultUnlocked: true` → `'ready'`
  - succeeded with `false` → `'locked'`
  - fetch failure / `APP_NOT_RUNNING` → `'closed'`
- Expose message `keychain:desktop-state` (returns only the state string, no secrets)
  and `keychain:pending:resume` (for popup/content to nudge a check).

### Step 3 — Trigger from the user's Save click

**`extension/content.js` and `extension/popup.js`:**
- Add `launchDesktopApp()`:
  ```js
  function launchDesktopApp() {
    const link = document.createElement('a');
    link.href = 'keychain://wake';
    link.style.display = 'none';
    document.documentElement.appendChild(link);
    link.click();
    link.remove();
  }
  ```
- In the Save click handler (user-gesture context):
  1. `const state = await sendMessage({ type: 'keychain:desktop-state' })`.
  2. If `state === 'closed'` or `state === 'locked'`, call `launchDesktopApp()`
     immediately and show a neutral status: *"Opening Key-Chain. Enter your master
     password to finish saving."* / *"Unlock Key-Chain to finish saving."*
  3. Then call `keychain:pending:save` as today. If it fails with `APP_NOT_RUNNING`
     or `VAULT_LOCKED`, keep the status explaining that saving will resume
     automatically; do not show a scary error.
- Add a `chrome.runtime.onMessage` listener for `keychain:pending:saved` in
  `content.js` so, if the prompt is still open on the page, it updates to the
  success message and closes.

### Step 4 — Automatic resume after unlock

**`extension/background.js`:**
- On `APP_NOT_RUNNING` / `VAULT_LOCKED` in `savePending`: call
  `chrome.alarms.create('keychain:await-unlock', { periodInMinutes: 0.5 })` (Chrome MV3
  minimum period is 30 seconds) and keep the pending credential.
- Extract `postPendingCredential(pending, credentialId)` used by both interactive
  `savePending` and the resume loop.
- `resumePendingSaves()`:
  1. Read all `keychainPending:*` entries from `chrome.storage.session`, remove expired.
  2. If none, clear the alarm and return.
  3. `detectDesktopState()` → if not `'ready'`, leave entries and alarm alone.
  4. For each pending entry: `postPendingCredential`, on success `clearPending(origin)`,
     clear retry digest, call `notifySaved(pending, updated)`.
  5. Clear alarm when no pending entries remain.
- `notifySaved(pending, updated)`:
  - `chrome.notifications.create(...)` with title "Key-Chain" and message
    "Saved login for <domain> to Key-Chain." / "Password updated in Key-Chain."
    (**never includes the password**).
  - `chrome.action.setBadgeText({text:'✓'})` (cleared after a few seconds).
  - `chrome.tabs.query({ url: `${pending.origin}/*` })` + `chrome.tabs.sendMessage`
    `{ type: 'keychain:pending:saved', origin, updated }`.
- Register `chrome.alarms.onAlarm` and `chrome.runtime.onStartup` (cleanup + resume).

**No Electron→extension credential channel is needed:** the extension simply polls
the existing `/api/extension/status` until `vaultUnlocked` becomes true, then uses the
existing `/api/extension/credentials` route with its existing pairing token.

### Step 5 — Timeout, cancellation, and failure policy

| Event | Behaviour |
| --- | --- |
| Wrong master password | Backend `loginGuard` rate-limits; vault stays locked; pending stays until TTL; polling continues. |
| Unlock window closed / app quits | Backend dies → status `closed`; pending stays in RAM-only session storage until the 10-minute TTL, then `readPending`/`cleanup` removes it; no save occurs. |
| Cancel / × / Not now / Never | `clearPending(origin)` immediately; alarm cleared if no pending remain; Never also adds domain to `neverSaveDomains`. |
| Successful unlock | `vaultUnlocked` becomes true on next alarm tick (≤30s); pending saved once; cleared; success notification. |
| Expiry (10 min from capture) | Pending removed; alarm cleared; user can sign in again to re-capture. |

### Step 6 — Tests and docs

- `tests/wake-protocol.test.js` — strict argv parsing (accepts `keychain://wake`,
  rejects `keychain://evil`, `keychain://wake?data=...`, non-strings).
- `tests/extension-logic.test.js` — extend with `chrome.storage.session`,
  `chrome.alarms`, `chrome.notifications`, `chrome.action` stubs:
  - pending persists across simulated service-worker restart (shared session Map),
  - `detectDesktopState` returns `ready`/`locked`/`closed`/`unpaired`,
  - offline/locked save arms alarm and retains pending,
  - `resumePendingSaves` saves exactly once when status flips to ready, clears
    pending/alarm, fires notification without password,
  - TTL expiry, Never/dismiss cleanup.
- `npm test --prefix backend` (53/53) unchanged.
- `extension/README.md` — document auto-launch, protocol registration, resume,
  timeout policy, and the fact that the vault still requires the master password.

---

## 8. Security analysis

**Invariants preserved:**
- Master password is typed only into the existing Electron unlock window; it never
  reaches the extension (`keychain://wake` carries no data; IPC channel unchanged).
- Vault authentication is never bypassed: `getActiveSessionKey()` returns `null` until
  `auth:unlock` succeeds, so `/extension/credentials` returns `401 VAULT_LOCKED`.
- All credential writes still go through the existing AES-256-GCM encryption and
  SQLite storage; no new database or storage mechanism.
- All API calls still require the hashed pairing token and pass origin/CORS and
  `Cache-Control: no-store` checks.
- No plaintext password in `console.*`, `localStorage`, `sessionStorage`,
  `chrome.storage.local`, notifications, or protocol URLs.
- Pending passwords live in RAM-backed `chrome.storage.session` with
  `TRUSTED_CONTEXTS`, 10-minute TTL, and immediate clearing on
  save/dismiss/Never/expiry.
- Incoming `second-instance` argv is strictly validated against `keychain://wake`
  before acting; no arbitrary command execution from a URL.

**Remaining threat model (unchanged):** a user with DevTools or malware/keylogger on
the same machine can observe typed passwords; a browser extension cannot prevent that.

---

## 9. Testing strategy for the three states

1. **Unlocked:** start app + unlock, click Save Password → immediate POST, success
   confirmation, pending cleared, encrypted row visible in desktop app.
2. **Locked:** start app (login window open), click Save Password → `keychain://wake`
   focuses the existing login window (verify only one Electron process), enter master
   password → alarm resumes save → OS notification + success status; no duplicate row.
3. **Closed:** quit app entirely (backend also stops), click Save Password →
   `keychain://wake` launches installer/electron → login window appears → enter master
   password → alarm resumes save → encrypted row appears; no second instance.
4. **Failure paths:** wrong master password (rate limit, no save), close unlock window
   (no save, pending expires after TTL), Cancel/Never (immediate clear), app closed for
   >10 minutes (pending expired, no save).
5. **Update path:** repeat login with changed password while locked → after unlock,
   PUT updates existing row (fresh IVs) without creating a duplicate.

---

## 10. How to follow along / learn this codebase

Read in this order:

1. `extension/manifest.json` → permissions, content scripts, host permissions.
2. `extension/content.js` → detection heuristics and Shadow DOM prompt.
3. `extension/background.js` → message router, origin/sender checks, pending lifecycle,
   `apiRequest`.
4. `backend/src/routes/extension.routes.js` → `no-store` and auth middleware split.
5. `backend/src/middleware/require-extension-token.js`,
   `backend/src/services/extension.service.js`, `backend/src/security/session.js` →
   token hashing and how extension requests borrow the desktop vault key.
6. `backend/src/services/credential.service.js`, `backend/src/security/aes-gcm.js` →
   AAD binding and per-field IV encryption.
7. `electron/main.js` → `initialize()`, `startBackend()`, `showLoginWindow()`,
   `showDashboard()`, `setupIpc()`, `startAutoLockTimer()`.
8. `frontend/src/context/VaultContext.jsx`, `frontend/src/pages/LoginPage.jsx`,
   `frontend/src/App.jsx` → how `auth:unlock` drives the UI.

Useful commands (all local; no commits/pushes):

```powershell
npm test --prefix backend          # 53 backend integration/crypto tests
npm run test:extension             # extension background logic harness
npm run build:ui                   # refresh frontend/dist for Electron
node --check extension/background.js
```

To try the extension manually: `chrome://extensions` → reload unpacked `extension/`,
pair a token in Key-Chain **Settings → Browser extension**, and sign in on a test site.

---

## 11. Known limitations & follow-ups

- Chrome may display its standard external-protocol confirmation ("Open Key-Chain?")
  when `keychain://wake` is invoked for the first time. This is browser-controlled
  and cannot be suppressed by the extension.
- In development (unpackaged Electron), the protocol must be registered once with
  `KEYCHAIN_REGISTER_PROTOCOL=1 npm run dev` or via a one-time OS registration; the
  NSIS installer handles it automatically in packaged builds.
- `chrome.alarms` has a 30-second minimum period in modern Chrome, so resume happens
  within ~30 seconds of unlocking (plus an immediate check when the popup/content
  script next interacts).
- Auto-resume requires the browser to stay open; closing the browser clears
  `chrome.storage.session`, and closing the app after >10 minutes expires the pending
  credential by design.
- Electron currently emits no `vault:auto-locked` event even though
  `preload.js`/`VaultContext.jsx` subscribe to it (auto-lock works by replacing the
  window). Not required for this feature, but worth fixing separately.

---

## 12. Implementation summary & verification results

All steps from section 7 were implemented locally:

| Step | Files | Result |
| --- | --- | --- |
| 1. Wake protocol | `electron/wake-protocol.js` (new), `electron/main.js`, `build/nsis-protocol.nsh` (new), `package.json` | Strict `keychain://wake` parser; `second-instance` `argv` and `open-url` handling; `setAsDefaultProtocolClient`; NSIS HKCU registration/uninstall. |
| 2–4. Extension state, launch, resume | `extension/background.js`, `extension/content.js`, `extension/popup.js`, `extension/manifest.json`, `extension/README.md` | `detectDesktopState()` (`ready`/`locked`/`closed`/`unpaired`), `keychain:desktop-state` / `keychain:desktop-wake` messages, direct `POST /api/extension/wake` for locked apps and user-gesture `keychain://wake` only for closed apps, `chrome.storage.session` pending store with `TRUSTED_CONTEXTS`, `chrome.alarms` 30s poll + `resumePendingSaves()` with duplicate-free match/update, `chrome.notifications` + runtime/tab broadcast (auto-closes the in-page prompt and extension popup on success), 10-minute TTL and immediate clearing. |
| 4b. Direct locked-app wake (bug fix) | `backend/src/services/extension.service.js`, `controllers/extension.controller.js`, `routes/extension.routes.js`, `electron/main.js`, `preload.js`, `frontend/src/context/VaultContext.jsx` | `POST /api/extension/wake` (pairing token, `no-store`) writes `[keychain:wake-request]` to backend stdout; Electron watches stdout, calls `showLoginWindow()` + `bringToFront()` (temporary always-on-top + `app.focus({steal:true})`) and sends `keychain:wake-request` to the renderer for a visible notice. Dev builds now auto-register `keychain://` unless `KEYCHAIN_REGISTER_PROTOCOL=0`. |
| 5. Tests | `tests/wake-protocol.test.js` (new), `tests/extension-logic.test.js`, `backend/tests/extension-api.integration.test.js`, `package.json` | 18/18 extension + protocol tests pass; 54/54 backend tests pass. |

**End-to-end verification against a live backend** (`node` harness driving the real
`extension/background.js` + real `backend/src/app` + SQLite):

1. **Running + unlocked:** `desktop-state = ready`, immediate POST, encrypted row in
   SQLite, notification, pending cleared.
2. **Running + locked:** `desktop-state = locked`, save fails `VAULT_LOCKED` with
   `launch: true`, alarm armed, pending kept; wake argv accepted; after
   `POST /api/auth/unlock`, alarm resumes via `/match` + `PUT` (updates the existing
   row — **no duplicate**), notification without password.
3. **Closed:** `desktop-state = closed`, save fails `APP_NOT_RUNNING` with
   `launch: true`, alarm armed, pending survives a simulated service-worker restart;
   backend restart starts locked; after unlock, alarm resumes and saves encrypted.
4. **Cancel/Never:** pending and alarm cleared immediately; domain excluded.

Chrome `--pack-extension` succeeds; all JS files pass `node --check`.

