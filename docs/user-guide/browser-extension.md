# Browser Extension

The Key-Chain browser extension saves logins you use in Chrome or Edge straight into your local Key-Chain vault. It detects the website, username, and password for you — you do not type them into the extension.

```text
login page → browser extension → http://127.0.0.1:3001 → encrypted SQLite
```

The extension never writes to SQLite and never sees your vault key. It sends credentials to the local Key-Chain backend, which encrypts them with AES-256-GCM using the key from your unlocked desktop session. Nothing is uploaded to an external server.

## Install the extension

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the `extension/` folder from the Key-Chain project.
4. Pin **Key-Chain** to your browser toolbar.

## Connect it to the desktop app

1. Open Key-Chain and unlock your vault.
2. Go to **Settings → Browser extension**.
3. Click **Generate**, then **Copy**. The token is shown once.
4. Right-click the Key-Chain toolbar icon and choose **Options** (or open the popup and click **Extension settings**).
5. Paste the token into **Extension token** and click **Save and test**.
   - *"Connected. The vault is unlocked"* means everything is ready.
   - *"The vault is locked"* means the token is valid; unlock the app to save logins.

::: tip
Only a SHA-256 hash of each extension token is stored in the database. You can revoke a token at any time with the trash icon in **Settings → Browser extension**, which disconnects that browser immediately.
:::

## Save a password automatically

1. Open a website and sign in as usual.
2. After the login form is submitted, a small **Save password to Key-Chain?** card appears in the corner of the page.
3. Review the detected site name, favicon, domain, username, and masked password.
4. Click **Save Password**.

The card shows a masked password — never the plaintext password — and closes automatically after saving. A desktop notification confirms the result.

Detection uses `autocomplete`, labels, `aria-label`, placeholders, field types, and form structure rather than relying on input names alone. It works with dynamic forms, open shadow roots, multi-step logins, button-based forms, and password-change forms (`current-password` + `new-password`). Sign-up, password-reset, OTP-only, delete-account, and payment forms are ignored.

If the in-page card does not appear, the toolbar popup shows the same one-click **Save Password** card as a fallback. The popup also keeps a manual form for sites detection misses; it does not autofill credentials.

## Update an existing password

Before saving, Key-Chain checks for an account with the same website domain and username.

- If it already exists, the prompt asks **Update password?** with **Update Password** and **Cancel**. Updating re-encrypts the existing record with fresh IVs instead of creating a duplicate.
- If several accounts exist for the same site, choose which one to update from the dropdown.
- **Cancel** dismisses the prompt without excluding the site.

## Never save a site

Click **Never** on a save prompt to dismiss it and exclude that domain from future prompts. Manage exclusions in **Options → Never save sites**, where you can remove individual domains or clear the list.

The **×** button on the card (or **Not now** in the popup) dismisses just this prompt without adding the site to the exclusion list.

## Automatic launch and unlock

You do not have to open Key-Chain manually before saving:

| Desktop app state | What happens when you click **Save Password** |
| --- | --- |
| Running + unlocked | The credential is saved immediately. |
| Running + locked | Key-Chain is called directly to bring the existing unlock window forward with a notice. Enter your master password and the pending login saves automatically. |
| Completely closed | Windows launches Key-Chain and shows its existing unlock screen. Enter your master password and the pending login saves automatically. |

You never have to return to the website, re-enter credentials, or click Save again. A wrong master password keeps the vault locked; closing the unlock window or cancelling does not save anything.

::: warning
The extension never receives or stores your master password and never bypasses vault authentication. Windows may show a one-time *"Open Key-Chain?"* confirmation when launching a fully closed app via the `keychain://` protocol. That protocol carries only a fixed wake signal — never credentials or tokens.
:::

Pending credentials are kept in memory-only browser session storage (never `localStorage`, `sessionStorage`, or disk) for up to **10 minutes**, and are cleared on save, dismiss, **Never**, or expiry. Once the vault unlocks, a background check saves the pending login within about 30 seconds.

## Appearance and site icons

The toolbar popup has a light/dark toggle. **Options → Appearance** offers **System**, **Light**, and **Dark**.

The popup and save prompt show a bundled brand icon for popular sites (Google, GitHub, YouTube, X, Facebook, Instagram, Amazon, Microsoft, Apple, Netflix, LinkedIn, Reddit, Discord, and Spotify) or the site's own same-origin favicon. Other sites use a neutral website icon. No external favicon or logo service is contacted.

## Troubleshooting

| Message | What to do |
| --- | --- |
| *Connect the extension to Key-Chain first* | Generate a token in **Settings → Browser extension** and paste it in extension Options. |
| *This token is no longer valid* | Generate a new token in Key-Chain and paste it into Options. |
| *Unlock Key-Chain to finish saving* | Enter your master password in the Key-Chain window that comes to the front. The save finishes automatically. |
| *Opening Key-Chain…* | The app is launching. Unlock it and the save finishes automatically. |
| *The reminder expired* | Sign in again to capture the credentials; pending data expires after 10 minutes. |
| *Save reminders are turned off* | Enable **Options → Save reminders**. |

::: tip
If a site is unusual enough that automatic detection misses it, click the Key-Chain toolbar icon and use the manual form. The website, username, and password are prefilled from the page when possible.
:::
