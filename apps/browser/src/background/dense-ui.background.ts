// bitwarden-dense fork: message API for the custom popup in `apps/browser/src/ui/`.
//
// Read-only. Answers only extension pages (never content scripts). Builds plain objects from the
// background's existing decrypted cipher cache and does not store anything itself.
import { firstValueFrom } from "rxjs";

import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { SdkLoadService } from "@bitwarden/common/platform/abstractions/sdk/sdk-load.service";
import { CipherId, UserId } from "@bitwarden/common/types/guid";
import { CipherType } from "@bitwarden/common/vault/enums";
import { buildCipherIcon } from "@bitwarden/common/vault/icon/build-cipher-icon";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";

import type MainBackground from "./main.background";

const PREFIX = "denseUi.";

type Field = { label: string; value: string; secret?: boolean; url?: boolean };

/** Must be called synchronously during service worker start, so wake-up messages are not lost. */
export function registerDenseUiMessages(main: MainBackground) {
  // Service worker clock (ms since worker start), reported to the popup for profiling.
  const boot: Record<string, number> = { registered: performance.now() };
  const ready = (async () => {
    await SdkLoadService.Ready;
    boot.sdkReady = performance.now();
    await main.migrationRunner.waitForCompletion();
    boot.migrated = performance.now();
  })();

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (typeof msg?.command !== "string" || !msg.command.startsWith(PREFIX)) {
      return false;
    }
    if (!isExtensionPage(sender)) {
      sendResponse({ error: "forbidden" });
      return false;
    }
    const t0 = performance.now();
    handle(main, ready, msg).then(
      (result) =>
        sendResponse({
          result,
          swMs: performance.now() - t0,
          swReceived: t0,
          swUptime: performance.now(),
          swTimeOrigin: performance.timeOrigin,
          boot,
        }),
      (e) => sendResponse({ error: String(e?.message ?? e) }),
    );
    return true;
  });
}

function isExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  return (
    sender.id === chrome.runtime.id &&
    sender.tab == null &&
    typeof sender.url === "string" &&
    sender.url.startsWith(chrome.runtime.getURL(""))
  );
}

async function handle(main: MainBackground, ready: Promise<void>, msg: any) {
  const timing: Record<string, number> = {};
  let t = performance.now();
  const lap = (name: string) => {
    const now = performance.now();
    timing[name] = Math.round((now - t) * 10) / 10;
    t = now;
  };

  await ready;
  lap("ready");
  const account = await firstValueFrom(main.accountService.activeAccount$);
  if (account == null) {
    return { status: "loggedOut", timing };
  }
  const userId = account.id as UserId;
  const status = await firstValueFrom(main.authService.authStatusFor$(userId));
  lap("auth");
  if (status !== AuthenticationStatus.Unlocked) {
    return { status: status === AuthenticationStatus.Locked ? "locked" : "loggedOut", timing };
  }

  switch (msg.command) {
    case PREFIX + "getVault": {
      // Reads the existing decrypted-cipher cache, or decrypts and refills it. (cipherListViews$
      // is the same path while the SDK list-view flag is off, but stays null after a bare cache
      // clear until the encrypted state changes.)
      const ciphers = await main.cipherService.getAllDecrypted(userId);
      lap("decrypt");
      const env = await firstValueFrom(main.environmentService.environment$);
      const showFavicons = await firstValueFrom(main.domainSettingsService.showFavicons$);
      const iconsUrl = env.getIconsUrl();
      const items = ciphers
        .filter((c) => !CipherViewLikeUtils.isDeleted(c) && !CipherViewLikeUtils.isArchived(c))
        .map((c) => ({
          id: c.id,
          name: c.name,
          subtitle: CipherViewLikeUtils.subtitle(c) ?? "",
          type: CipherViewLikeUtils.getType(c),
          icon: buildCipherIcon(iconsUrl, c, showFavicons).image ?? null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      lap("map");
      return { status: "unlocked", items, timing };
    }
    case PREFIX + "getItem": {
      const cipher = await main.cipherService.get(msg.id as CipherId, userId);
      if (cipher == null) {
        return { status: "unlocked", item: null, timing };
      }
      const view = await main.cipherService.decrypt(cipher, userId);
      lap("decrypt");
      return { status: "unlocked", item: itemDetails(view), timing };
    }
    default:
      throw new Error("unknown command " + msg.command);
  }
}

function itemDetails(c: CipherView) {
  const f: Field[] = [];
  const add = (label: string, value: string | undefined | null, opts: Partial<Field> = {}) => {
    if (value != null && value !== "") {
      f.push({ label, value: String(value), ...opts });
    }
  };
  switch (c.type) {
    case CipherType.Login:
      add("Username", c.login.username);
      add("Password", c.login.password, { secret: true });
      add("TOTP secret", c.login.totp, { secret: true });
      c.login.uris?.forEach((u, i) =>
        add(i === 0 ? "Website" : "Website " + (i + 1), u.uri, { url: true }),
      );
      break;
    case CipherType.Card:
      add("Cardholder", c.card.cardholderName);
      add("Brand", c.card.brand);
      add("Number", c.card.number, { secret: true });
      add("Expires", [c.card.expMonth, c.card.expYear].filter(Boolean).join(" / "));
      add("Security code", c.card.code, { secret: true });
      break;
    case CipherType.Identity:
      add("Name", c.identity.fullName);
      add("Username", c.identity.username);
      add("Company", c.identity.company);
      add("Email", c.identity.email);
      add("Phone", c.identity.phone);
      add("Address", c.identity.fullAddressForCopy);
      break;
    case CipherType.SshKey:
      add("Public key", c.sshKey.publicKey);
      add("Fingerprint", c.sshKey.keyFingerprint);
      add("Private key", c.sshKey.privateKey, { secret: true });
      break;
  }
  c.fields?.forEach((fld) => add(fld.name || "Field", fld.value, { secret: fld.type === 1 }));
  return {
    id: c.id,
    name: c.name,
    type: c.type,
    fields: f,
    notes: c.notes ?? "",
    revisionDate: c.revisionDate?.toISOString?.() ?? null,
  };
}
