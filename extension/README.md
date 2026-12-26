# Key-Chain browser extension

A Manifest V3 extension that saves a login from the current page into the
Key-Chain desktop app. The extension never writes to SQLite and never sees the
vault key: it sends the form to the local backend, which encrypts the fields
with AES-256-GCM using the unlocked vault key.

```text
login page -> extension -> http://127.0.0.1:3001 -> encrypted SQLite
```

## Requirements

- You must pair the extension once in **Key-Chain -> Settings -> Browser extension**.
- The vault must be unlocked to encrypt credentials. The extension never sees
  your master password and never unlocks the vault for you.
- If the desktop app is closed or locked when you click **Save Password**, the
  extension automatically launches or focuses Key-Chain using the fixed
  `keychain://wake` protocol and brings up the existing unlock window. After you
  enter your master password, the pending save resumes automatically — you do
  not need to return to the website or click Save again.

`keychain://wake` carries only a fixed wake signal: never credentials, tokens,
or master passwords. Chrome may show a one-time "Open Key-Chain?" confirmation.

## Install the extension (Chrome / Edge)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select this `extension/` folder.
4. Pin the Key-Chain extension to the toolbar.

## Connect it to the app

1. Open Key-Chain and unlock the vault.
2. In the app, open **Settings -> Browser extension**.
3. Click **Generate**, then **Copy**. The token is shown only once.
4. In the browser, right-click the Key-Chain icon and choose **Options**
   (or open the popup and click **Extension settings**).
5. Paste the token, click **Save and test**.
   - "Connected. The vault is unlocked" means everything is ready.
   - "The vault is locked" means the token is valid but you need to unlock the
     app before saving.

## Save a login automatically

Open a website -> enter your credentials -> click Login -> **Save password to
Key-Chain?** appears -> click **Save**. You do not type the website or username.

- Detection looks at `autocomplete`, labels, `aria-label`, placeholders, field
  types and form structure, plus open shadow roots, multi-step forms and
  button-based (non-`<form>`) logins. It also recognises password-change forms
  (`current-password` + `new-password`).
- The prompt shows the site's automatically detected favicon (falling back to a
  bundled brand icon), site name, domain, username and a masked password. It
  never displays the plaintext password.
- After saving (whether immediately or automatically after unlocking), the
  success confirmation appears and both the in-page prompt and the extension
  popup close automatically.
- **Save Password** stores the login; **Never** dismisses the prompt and
  excludes that domain from future prompts (manage exclusions in
  **Options -> Never save sites**). The × button (or **Not now** in the popup)
  dismisses just this prompt.
- If the same website and username already exist, the prompt instead asks
  **Update password?** with **Update Password** and **Cancel**, updating the
  existing encrypted record instead of creating a duplicate. When several
  accounts exist for the same site, choose which one to update.
- The prompt appears once you leave the login form, or after a single-page app
  replaces it. If it does not appear on the page, the extension popup shows the
  same one-click Save / Update Password / Never card as a fallback.
- The manual form in the popup remains available for sites detection misses.
  The extension does not autofill anything.
- Sign-up, password-reset, OTP-only, delete-account and payment forms are
  ignored. Failed logins that resubmit identical credentials do not re-prompt.
- Reminders can be turned off in **Options -> Save reminders**.

## Appearance

The popup has a light/dark toggle. **Options -> Appearance** offers
**System**, **Light**, and **Dark**. The choice is stored in the extension's
local storage and is applied before the first paint.

## Site icons

The popup shows a bundled brand icon for popular sites (Google, GitHub,
YouTube, X, Facebook, Instagram, Amazon, Microsoft, Apple, Netflix, LinkedIn,
Reddit, Discord, and Spotify). Other sites get a neutral website icon. Icons are
local SVG files under `icons/brands/`; no external favicon or logo service is
contacted.

Brand names and logos belong to their respective owners and are used only to
identify the site you are saving.

## Errors

| Code | Meaning / fix |
| --- | --- |
| `NO_TOKEN` / `EXTENSION_TOKEN_REQUIRED` | Open extension settings and paste a token. |
| `INVALID_EXTENSION_TOKEN` | The token was revoked or the database was reset. Generate a new token in Key-Chain. |
| `VAULT_LOCKED` | Unlock Key-Chain; the pending save resumes automatically. |
| `APP_NOT_RUNNING` | Key-Chain is launching; unlock it and the pending save resumes. |
| `PENDING_EXPIRED` | The reminder expired; sign in again to save the login. |
| `REMINDERS_DISABLED` | Turn on **Options -> Save reminders**. |
| `INVALID_WEBSITE` / `INVALID_DOMAIN` / `INVALID_USERNAME` / `INVALID_PASSWORD` | Check the fields in the popup. |

## Security notes

- Only a SHA-256 hash of each extension token is stored in the database.
- The plain token lives in `chrome.storage.local` for this browser profile.
  `storage.local` is restricted to trusted extension contexts, so content
  scripts running in web pages cannot read the token.
- The master password, the vault key, and saved credentials are never stored
  by the extension.
- Captured passwords are held only in **memory-only `chrome.storage.session`**
  with `TRUSTED_CONTEXTS` access, never in `localStorage`, `sessionStorage`, or
  `chrome.storage.local`, and are cleared on save, dismiss, **Never**, or after
  10 minutes. Memory-only session storage survives MV3 service-worker restarts
  so pending saves resume after the vault is unlocked. The background worker
  checks that the sender's page origin matches the origin the form came from.
- The `keychain://wake` protocol carries only a fixed signal; the vault is still
  unlocked solely by your master password in the desktop app, and all credential
  saves go through the existing encrypted backend API.
- Existing-account lookup returns only `{id, website, domain, username}`;
  passwords and notes never leave the backend except when saving to encrypted
  SQLite. Updates reuse the existing AES-256-GCM fields with fresh IVs.
- The reminder card's contents render inside a closed Shadow DOM, so a website
  cannot read the card's text or restyle the card itself. Page CSS can still
  hide the outer host element.
- Extension API responses send `Cache-Control: no-store`.
- The token can be revoked at any time in **Settings -> Browser extension**;
  the extension is disconnected immediately.
- Requests from web pages are rejected. Extension origins are accepted, but a
  valid pairing token is still required. To pin one published extension id:

  ```dotenv
  # backend/.env
  EXTENSION_ORIGIN=chrome-extension://<published-extension-id>
  ```

### What this design cannot protect against

A browser extension runs inside your browser profile, so it cannot hide data
from you or from software that already controls your computer.

- If you open DevTools on the login page, you can see the password you typed.
  The extension cannot change that.
- If you inspect the extension's own session storage or service worker, you can
  see a pending password while it exists (up to 10 minutes), or any password
  typed into the page's DOM.
- Malware, a malicious browser extension, or a keylogger on the same machine can
  read credentials before Key-Chain ever receives them.
- The extension deliberately does not autofill, so it does not expose saved
  credentials to page scripts on every login form.
- Until Key-Chain is launched and unlocked by you, the local backend and vault
  key do not exist, so nothing can be encrypted or stored. Pending saves expire
  after 10 minutes.

## Auto-launch and resume

When **Save Password** is clicked, the extension checks `GET /extension/status`:

- **Running + unlocked:** saves immediately.
- **Running + locked:** invokes `keychain://wake`; Electron's single-instance
  handler focuses the existing unlock window.
- **Closed:** invokes `keychain://wake`; Windows launches Key-Chain using the
  protocol registered by the NSIS installer (HKCU `Software\Classes\keychain`).
  In development runs, set `KEYCHAIN_REGISTER_PROTOCOL=1` once to register the
  scheme against the dev Electron executable.

When the app is **running but locked**, the extension calls
`POST /api/extension/wake` (with the existing pairing token). The backend emits
a wake marker on its stdout, which Electron watches to raise the existing
unlock window directly — no OS protocol dialog needed. The unlock screen also
shows a notice explaining that a browser login is waiting.

When the app is **completely closed**, there is no backend to call, so the
extension invokes `keychain://wake` from the Save click, which launches the app.

A 30-second `chrome.alarms` poll watches `/extension/status` while a pending
save exists. Once `vaultUnlocked` is true, the extension posts the pending
credential through `/api/extension/credentials`, clears it, and shows an OS
notification plus a success message on the page (if still open). A wrong master
password, closing the unlock window, or cancelling the operation never saves;
pending data expires 10 minutes after capture.

## Development notes

- After editing a file, click **Reload** on the extension card in
  `chrome://extensions`.
- The backend API base is `http://127.0.0.1:3001/api`.
- `theme.js` must load before `styles.css` so the saved theme is applied before
  the first paint.
- `brands.js` maps hostnames to bundled SVGs. Add a new brand by dropping a file
  in `icons/brands/` and adding an entry to the list.
- Extension endpoints:
  - `POST /api/extension/tokens` (desktop session required)
  - `GET /api/extension/tokens` (desktop session required)
  - `DELETE /api/extension/tokens/:id` (desktop session required)
  - `GET /api/extension/status` (extension token)
  - `POST /api/extension/credentials/match` (extension token)
  - `POST /api/extension/credentials` (extension token)
  - `PUT /api/extension/credentials/:id` (extension token)
