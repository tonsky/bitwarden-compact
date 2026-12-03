# bitwarden-compact

A custom toolbar popup for the official Bitwarden browser extension (`bitwarden/clients`). Branch `compact`, based on an upstream `browser-vYYYY.M.P` tag.

The popup is a small Preact app in `apps/browser/src/ui/`. It talks to the extension's own background through a small message API, so all crypto, sync and autofill stay upstream code. The standard Angular popup is still in the build, unchanged. The menu (☰) opens it for everything the new popup does not do yet: log in, identities and SSH keys, attachments, folders and collections, the generator, Send, settings, and switching accounts. After add or edit there (Save, Back, Cancel or Delete), it comes back to the custom popup and opens the item.

Branch `dense` is an older approach (a compact skin for the Angular popup). It is kept for reference only. `compact` does not contain it.

## What it does

- **Unlock** with master password, PIN or biometrics. **Lock** from the menu.
- **Current site first.** Logins that match the active tab are listed at the top. **Fill** fills the page. If the item has a verification code, the code is copied after the fill.
- **Copy.** Each row is one line: the name, then the username (or a card's last digits). Click the username to copy it, or the card digits to copy the card number. The key and clock icons copy the password and the verification code. In the item view, click a value to copy it. Bitwarden's clipboard clear setting applies.
- **Item view** shows fields, a live verification code and notes. **Show** reveals a password or another hidden field.
- **Edit** (logins, cards, notes) happens in the item view itself: same rows, same places, values become inputs. Below the rows, links add what is missing: a standard field, a website, a custom field (text, hidden, checkbox), notes. **Gen** fills the password from your generator settings. **Delete item** moves the item to the trash. **New login / card / note** in the menu opens the same form; a new login starts with the current site.
- An unchanged secret is never sent to the popup while editing. It is fetched only when you focus its input or click Show, and only fields you change are sent back.
- **Live state.** When the vault locks or syncs while the popup is open, the popup updates.

Keyboard (the search field has focus when the popup opens):

| Key                        | Action                                                   |
| -------------------------- | -------------------------------------------------------- |
| ↑ / ↓                      | Select an item                                           |
| Enter                      | Fill (for a current-site login), otherwise open the item |
| Shift+Enter                | Open the item                                            |
| Cmd/Ctrl+C                 | Copy password (only when no text is selected)            |
| Cmd/Ctrl+Shift+C           | Copy username (card number for a card)                   |
| Cmd/Ctrl+Alt+C             | Copy verification code                                   |
| Esc                        | Close the item or menu, clear the search                 |
| Cmd/Ctrl+Enter, Cmd/Ctrl+S | Save (edit mode)                                         |
| Esc (edit mode)            | Cancel; with unsaved changes, press it twice             |

## Why

The Angular popup spends most of its time in script start-up, style recalculation and layout. The custom popup does almost none of that. Measured on a 690-item vault (Playwright headless Chromium 145, real action popup, median of 5–8 opens):

|                                          | Custom popup | Angular popup |
| ---------------------------------------- | ------------ | ------------- |
| Click → list painted, background awake   | 317 ms       | 597 ms        |
| Click → list painted, background stopped | 403 ms       | 803 ms        |
| Open item → fields painted               | 23 ms        | 64 ms         |
| Back → list painted                      | 11 ms        | 300 ms        |

About 260 ms of each open is Chrome's own popup overhead: an empty HTML popup takes the same time to start. Unlock, site matching and fill added about 10–25 ms (330 ms awake, 430 ms stopped).

## Files

| File                                                                 | What it does                                                                                                                                                                                                      |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/browser/src/ui/`                                               | The popup: `index.html`, `boot.js`, `main.js`, `ui.css`. Plain ES modules, no build step. Webpack copies the folder as is (and minifies it in production builds).                                                 |
| `apps/browser/src/ui/vendor/standalone.module.js`                    | Preact + hooks + htm in one file (`htm@3.1.1/preact/standalone.module.js`). Vendored because extensions cannot load remote code. htm does not use `eval`, so it works with the extension CSP.                     |
| `apps/browser/src/background/compact-ui.background.ts`               | Message API for the popup (see below).                                                                                                                                                                            |
| `apps/browser/src/platform/background.ts`                            | One line that registers the message API.                                                                                                                                                                          |
| `apps/browser/src/platform/popup/view-cache/`                        | `compact-return.ts`, and a few lines in `popup-router-cache.service.ts` (upstream file): when the Angular popup was opened for add/edit with `?compactreturn=<id>`, leaving the form returns to the custom popup. |
| `apps/browser/src/manifest.v3.json`                                  | `action.default_popup` is `ui/index.html`.                                                                                                                                                                        |
| `apps/browser/webpack.base.js`                                       | Copy rule for `src/ui`, and the `BUILD_DIR` variable.                                                                                                                                                             |
| `eslint.config.mjs`, `.prettierignore`                               | Skip the vendored file.                                                                                                                                                                                           |
| `libs/common/src/platform/services/config/compact-flag-overrides.ts` | Feature flags pinned locally: HTTP Basic Auth autofill on (+3 lines in `default-config.service.ts`).                                                                                                              |

`main.js` has `// @ts-check` with JSDoc types. The webpack build type-checks it, so a type error fails the build.

## Message API

The popup connects a port: `chrome.runtime.connect({ name: "compactUi" })`. Requests are `{ rid, command, ...args }`. Answers are `{ rid, result }` or `{ rid, error }`. The background also pushes `{ event: "status" }` (lock, unlock, logout) and `{ event: "vaultChanged" }` (sync, edit) while the port is open.

| Command                   | Result                                                                            |
| ------------------------- | --------------------------------------------------------------------------------- |
| `hello`                   | Status (`unlocked`, `locked` or `loggedOut`) and email. Starts the pushed events. |
| `unlockOptions`, `unlock` | Which unlock methods are available; unlock with one of them.                      |
| `getVault`                | List items (no secrets) and the current site: host, can fill, matching item ids.  |
| `getItem`                 | One item's fields and notes. Secret values and TOTP seeds are left out.           |
| `reprompt`                | Checks the master password for one item.                                          |
| `reveal`, `copy`, `totp`  | One field's value; copy a field in the background; the current verification code. |
| `fill`, `lock`            | Fill the current tab with a login; lock the vault.                                |
| `save`, `delete`          | Create or update a login, card or note; move an item to the trash.                |
| `generatePassword`        | A password from the user's generator settings (added to the generator history).   |

Rules for the handler:

- Only extension pages can connect. A port from a content script (`sender.tab` set) or another origin is disconnected.
- Secrets leave the background only through `reveal` (the user clicked Show) and `totp`. `copy` writes to the clipboard in the background, so the popup never gets the value.
- **Master password re-prompt**: an item with re-prompt needs `reprompt` before `getItem`, `reveal`, `copy` of a secret, `totp` or `fill`. The grant covers that one item and lasts until the popup closes. As in the Angular popup, accounts without a master password are not re-prompted.
- **Hide passwords** (`viewPassword`, set by an organization) blocks `reveal` and `copy` of passwords and hidden fields. The list hides the copy button for them.
- `save` gets only changed fields (`set`) and the new lists of websites and custom fields (`from` points at an existing entry; a missing value keeps it). It applies them to a fresh decrypted copy and saves with `cipherService.updateWithServer` (or `createWithServer`), like the standard popup, so password history works the same. It checks edit permission, re-prompt and "hide passwords". Linked custom fields, folder, favorite, collections, passkeys and attachments are kept as they are.
- It adds no crypto and stores nothing. It calls existing services: cipher, autofill, unlock, lock, TOTP, generator, event collection.
- Add `?debug` to the popup URL to get timing data in `window.__perf`. Without it, no timing is collected.

**Unlock caveat:** after an unlock in the custom popup, the background runs the sync and the usual "unlocked" handling. The Angular lock screen also runs encryption migrations, key rotation for old accounts and the weak master password policy check. Those run the next time you unlock in the standard popup.

## Why a stopped background answers quickly

Chrome stops the MV3 service worker after about 30 seconds idle. The popup's first message starts it again. Restart costs about 90 ms: script start about 40 ms, WASM SDK about 12 ms, vault about 30 ms.

The vault is fast because upstream already caches the decrypted vault. The cache (`decryptedCiphers`) is stored in `chrome.storage.local`, encrypted with a session key that lives in `chrome.storage.session`. The background reads that one blob. It does not decrypt each item again with the user key. After lock, logout or a sync the cache is empty. The next open then decrypts the vault (65 ms with the background awake, 160 ms right after a restart).

## Build and load

```sh
npm ci
cd apps/browser && npm run build:prod:chrome
```

For daily use, use `build:prod:chrome`. Plain `build:chrome` (and `build:watch:chrome`) is a development build: Angular runs in dev mode, the code is not minified, and it asks the server for its config every 5 seconds.

Then go to `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and pick `apps/browser/build`. After each rebuild, click the reload icon on the extension card. Chrome keeps running the old background service worker until you do.

To build somewhere other than `apps/browser/build` (for example, to test without replacing the extension you use every day), set `BUILD_DIR`:

```sh
BUILD_DIR=/some/dir npm run build:prod:chrome
```

Chrome gives an unpacked extension an ID based on its folder. A build in another folder is a separate extension, with its own login.

## Update to a new upstream release

```sh
git fetch upstream --tags
git rebase --onto browser-vNEW browser-vOLD compact
```

Conflicts can only happen in the few upstream files listed under Files. If the build then fails in `compact-ui.background.ts`, an upstream service that the handler calls has changed. Update the call there. The popup files in `src/ui` do not depend on upstream code.
