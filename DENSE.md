# bitwarden-dense

A small patch set on top of the official Bitwarden browser extension (`bitwarden/clients`).
Branch `dense`, based on an upstream `browser-vYYYY.M.P` tag.

## What it changes

| Change                                                                                                                                                   | Where                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Dense re-skin (32px rows, 22px section headers, dark 36px header, table-style item view, compact forms)                                                  | `apps/browser/src/popup/scss/dense.css` (+1 line in `scss/index.ts`)                       |
| Row click opens the item at once (no 200ms double-click wait, no double-click launch), never autofills; row height 32px; virtual-scroll buffer 300/600px | `vault-list-items-container.component.{html,ts}`                                           |
| Click username / card number in a row to copy it                                                                                                         | `vault-list-items-container.component.{html,ts}`                                           |
| Row icons: key = password (card: CVV), clock = TOTP                                                                                                      | `item-copy-action/item-copy-actions.component.{html,ts}`                                   |
| Bottom tabs: Vault, Generator, Settings only                                                                                                             | `popup/tabs-v2.component.ts`                                                               |
| HTTP Basic Auth autofill on; keep classic list UI                                                                                                        | `libs/common/.../config/dense-flag-overrides.ts` (+3 lines in `default-config.service.ts`) |

Perf fix: hidden loading spinners stop animating (`dense.css`, last rule). Upstream keeps an invisible spinning icon on every popup page; in a real (auto-sized) extension popup that forces two full layouts per frame and keeps the main thread ~100% busy, which made clicks and scrolling laggy.

Fill buttons, the launch-website button and the "⋯" menu in list rows are hidden with CSS rather than removed from templates, so upstream template edits rarely conflict.

## Build and load

```sh
npm ci
cd apps/browser && npm run build:prod:chrome
```

For daily use, use `build:prod:chrome`. Plain `build:chrome` (and `build:watch:chrome`) is a development build: Angular runs in dev mode, the code is not minified (17 MB vs 4 MB popup bundle), and it asks the server for its config every 5 seconds.

Then go to `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and pick `apps/browser/build`. After each rebuild, click the reload icon on the extension card. Chrome keeps running the old background service worker until you do.

## Update to a new upstream release

```sh
git fetch upstream --tags
git rebase --onto browser-vNEW browser-vOLD dense
```

If the rebase conflicts, the conflict is almost always in one of the files listed above. After rebasing, check the popup visually: a selector in `dense.css` that no longer matches just stops applying, without any error.

One upstream change to watch for: Bitwarden is migrating the popup list to a new table (`VFO1Foundation` flag, `vault-popup-list-table`). The fork pins that flag off. When upstream removes the old list, the row patches need to be ported to the new component.
