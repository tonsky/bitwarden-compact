// bitwarden-compact fork: return to the custom popup (`src/ui`) after add/edit.
//
// The custom popup opens add/edit here with `?compactreturn=<item id or empty>` in the URL. When the
// user leaves the form (back, cancel, save, delete), go back to the custom popup instead of the
// Angular vault, and open the item there. Wired up in `PopupRouterCacheService` (next to this file).
import { BrowserApi } from "../../browser/browser-api";

/** `null` when this popup was not opened by the custom popup for add/edit. */
export const compactReturnItem = new URLSearchParams(location.search).get("compactreturn");

/** The add/edit form. Other routes reached from it (attachments) are left alone. */
export function isCompactFormRoute(url: string) {
  return /^\/(add|edit)-cipher(\?|$)/.test(url);
}

/** Where the form goes when it is done: the new item's view after add, the vault after delete. */
export function isCompactLeaveRoute(url: string) {
  return url === "" || url === "/" || /^\/(view-cipher|tabs\/|trash|archive)/.test(url);
}

/** Item to open after leaving to `url`: the saved new item, or the one that was edited. */
export function compactReturnTarget(url: string) {
  const saved = url.startsWith("/view-cipher")
    ? new URLSearchParams(url.split("?")[1] ?? "").get("cipherId")
    : null;
  return saved || compactReturnItem || null;
}

export function leaveToCompactPopup(openId: string | null) {
  // The form sends this after its navigation finishes, which this page will not live to see.
  void BrowserApi.sendMessage("addEditCipherSubmitted");
  location.replace("../ui/index.html" + (openId ? "#open=" + encodeURIComponent(openId) : ""));
}
