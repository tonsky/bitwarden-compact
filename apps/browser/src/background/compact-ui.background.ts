// bitwarden-compact fork: API for the custom popup in `apps/browser/src/ui/`.
//
// The popup connects a port named "compactUi". Requests are `{ rid, command, ...args }`, answers are
// `{ rid, result }` or `{ rid, error }`, pushed events are `{ event }`.
//
// Security rules:
// - Only extension pages may connect (never content scripts).
// - Secrets (passwords, card numbers, hidden fields, TOTP codes) leave the background only through
//   `reveal`, and are copied to the clipboard here, by `copy`. List and item answers never carry them.
// - Items with master password re-prompt need `reprompt` first. The grant lasts while this popup
//   stays open (the port is connected) and covers that one item.
// - The organization's "hide passwords" setting (`viewPassword`) blocks reveal and copy.
// - No new crypto. Everything goes through existing services. Nothing is stored.
import {
  concat,
  debounceTime,
  distinctUntilChanged,
  firstValueFrom,
  NEVER,
  of,
  skip,
  Subscription,
} from "rxjs";

import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import { isUrlInList } from "@bitwarden/common/autofill/utils";
import { EventType } from "@bitwarden/common/dirt/event-logs";
import { SdkLoadService } from "@bitwarden/common/platform/abstractions/sdk/sdk-load.service";
import { CipherId, UserId } from "@bitwarden/common/types/guid";
import {
  CipherRepromptType,
  CipherType,
  FieldType,
  SecureNoteType,
} from "@bitwarden/common/vault/enums";
import { buildCipherIcon } from "@bitwarden/common/vault/icon/build-cipher-icon";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { FieldView } from "@bitwarden/common/vault/models/view/field.view";
import { LoginUriView } from "@bitwarden/common/vault/models/view/login-uri.view";
import { CipherViewLikeUtils } from "@bitwarden/common/vault/utils/cipher-view-like-utils";
import { Type } from "@bitwarden/generator-core";
import { BiometricsStatus } from "@bitwarden/key-management";
import { LockSource } from "@bitwarden/unlock";

import { PageDetail } from "../autofill/services/abstractions/autofill.service";
import { trackGeneratedCredential } from "../autofill/utils/credential-history-utils";
import { BrowserApi } from "../platform/browser/browser-api";

import type MainBackground from "./main.background";

const PORT_NAME = "compactUi";
const MAX_INVALID_PIN_ATTEMPTS = 5; // same as the Angular lock screen

type Field = {
  key: string;
  label: string;
  value: string;
  /** Masked until revealed; the value is not sent with the item. */
  secret?: boolean;
  /** Blocked by the organization ("hide passwords"): no reveal, no copy. */
  hidden?: boolean;
  url?: boolean;
  /** Live TOTP code, fetched with the `totp` command. */
  totp?: boolean;
  copyEvent?: EventType;
  revealEvent?: EventType;
  /** Custom fields only. */
  fieldType?: FieldType;
  fieldName?: string;
};

type Session = {
  port: chrome.runtime.Port;
  /** Items whose re-prompt was passed while this popup is open. */
  reprompted: Set<string>;
  invalidPinAttempts: number;
  tab?: chrome.tabs.Tab;
  pageDetails?: Promise<PageDetail[]>;
  subs: Subscription[];
  debug: boolean;
};

class CompactUiError extends Error {}

/** Must be called synchronously during service worker start, so wake-up connections are not lost. */
export function registerCompactUiMessages(main: MainBackground) {
  // Service worker clock (ms since worker start), reported to the popup in debug mode.
  const boot: Record<string, number> = { registered: performance.now() };
  const ready = (async () => {
    await SdkLoadService.Ready;
    boot.sdkReady = performance.now();
    await main.migrationRunner.waitForCompletion();
    boot.migrated = performance.now();
  })();

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== PORT_NAME) {
      return;
    }
    if (!isExtensionPage(port.sender)) {
      port.disconnect();
      return;
    }
    const session: Session = {
      port,
      reprompted: new Set(),
      invalidPinAttempts: 0,
      subs: [],
      debug: false,
    };
    port.onDisconnect.addListener(() => {
      session.subs.forEach((s) => s.unsubscribe());
      session.reprompted.clear();
    });
    port.onMessage.addListener((msg) => {
      const t0 = performance.now();
      handle(main, ready, session, msg).then(
        (result) => {
          const reply: any = { rid: msg.rid, result };
          if (session.debug) {
            reply.debug = {
              swMs: performance.now() - t0,
              swReceived: t0,
              swUptime: performance.now(),
              swTimeOrigin: performance.timeOrigin,
              boot,
            };
          }
          safePost(port, reply);
        },
        (e) => {
          const known = e instanceof CompactUiError;
          if (!known) {
            main.logService.error("[compactUi] " + msg?.command, e);
          }
          safePost(port, { rid: msg.rid, error: known ? e.message : "Something went wrong" });
        },
      );
    });
  });
}

function safePost(port: chrome.runtime.Port, msg: unknown) {
  try {
    port.postMessage(msg);
  } catch {
    // popup closed
  }
}

function isExtensionPage(sender: chrome.runtime.MessageSender | undefined): boolean {
  return (
    sender != null &&
    sender.id === chrome.runtime.id &&
    sender.tab == null &&
    typeof sender.url === "string" &&
    sender.url.startsWith(chrome.runtime.getURL(""))
  );
}

async function activeUser(main: MainBackground) {
  const account = await firstValueFrom(main.accountService.activeAccount$);
  if (account == null) {
    return { userId: null as UserId | null, status: "loggedOut" as const, email: undefined };
  }
  const userId = account.id as UserId;
  const auth = await firstValueFrom(main.authService.authStatusFor$(userId));
  const status =
    auth === AuthenticationStatus.Unlocked
      ? ("unlocked" as const)
      : auth === AuthenticationStatus.Locked
        ? ("locked" as const)
        : ("loggedOut" as const);
  return { userId, status, email: account.email };
}

async function handle(main: MainBackground, ready: Promise<void>, session: Session, msg: any) {
  await ready;
  const { userId, status, email } = await activeUser(main);

  // Commands that work while locked.
  switch (msg.command) {
    case "hello":
      session.debug = msg.debug === true;
      watch(main, session, userId);
      return { status, email };
    case "unlockOptions":
      return userId != null && status === "locked" ? await unlockOptions(main, userId) : null;
    case "unlock":
      if (userId == null || status !== "locked") {
        return { ok: status === "unlocked" };
      }
      return await unlock(main, session, userId, msg);
  }

  if (userId == null || status !== "unlocked") {
    throw new CompactUiError(status === "locked" ? "Vault is locked" : "Not logged in");
  }

  switch (msg.command) {
    case "getVault":
      return await getVault(main, session, userId);
    case "getItem": {
      const view = await getView(main, userId, msg.id);
      if (needsReprompt(session, view) && (await repromptEnabled(main))) {
        return { id: view.id, name: view.name, type: view.type, reprompt: true };
      }
      void collect(main, EventType.Cipher_ClientViewed, view);
      return publicItem(view, await canUseTotp(main, userId, view));
    }
    case "reprompt": {
      const ok = await main.masterPasswordUnlockService.proofOfDecryption(
        String(msg.password ?? ""),
        userId,
      );
      if (ok) {
        session.reprompted.add(String(msg.itemId));
      }
      return { ok };
    }
    case "reveal": {
      const { view, field } = await protectedField(main, session, userId, msg);
      if (field.revealEvent != null) {
        void collect(main, field.revealEvent, view);
      }
      return { value: field.value };
    }
    case "copy": {
      const { view, field } = await protectedField(main, session, userId, msg);
      const value = field.totp
        ? (await firstValueFrom(main.totpService.getCode$(field.value))).code
        : field.value;
      // Background copy goes through the offscreen document and schedules the clipboard clear.
      main.platformUtilsService.copyToClipboard(value);
      if (field.copyEvent != null) {
        void collect(main, field.copyEvent, view);
      }
      return { ok: true };
    }
    case "totp": {
      const { field } = await protectedField(main, session, userId, {
        ...msg,
        key: "login.totp",
      });
      const res = await firstValueFrom(main.totpService.getCode$(field.value));
      const period = res.period || 30;
      return {
        code: res.code,
        period,
        remaining: period - (Math.floor(Date.now() / 1000) % period),
      };
    }
    case "fill":
      return await fill(main, session, userId, msg.id);
    case "lock":
      await main.lockService.lock(userId, LockSource.Manual);
      return { ok: true };
    case "save":
      return await save(main, session, userId, msg);
    case "delete": {
      const view = await getView(main, userId, msg.id);
      if (!canDelete(view)) {
        throw new CompactUiError("You cannot delete this item");
      }
      if (needsReprompt(session, view) && (await repromptEnabled(main))) {
        throw new CompactUiError("reprompt");
      }
      // Moves it to the trash, like the standard popup.
      await main.cipherService.softDeleteWithServer(view.id, userId);
      return { ok: true };
    }
    case "generatePassword":
      return { value: await generatePassword(main) };
    default:
      throw new CompactUiError("Unknown command " + msg.command);
  }
}

/** Push `status` and `vaultChanged` events while the popup is open. */
function watch(main: MainBackground, session: Session, userId: UserId | null) {
  if (session.subs.length > 0) {
    return;
  }
  session.subs.push(
    main.authService.activeAccountStatus$
      .pipe(distinctUntilChanged(), skip(1))
      .subscribe(() => safePost(session.port, { event: "status" })),
  );
  if (userId != null) {
    session.subs.push(
      main.cipherService
        .ciphers$(userId)
        .pipe(skip(1), debounceTime(300))
        .subscribe(() => safePost(session.port, { event: "vaultChanged" })),
    );
  }
}

async function unlockOptions(main: MainBackground, userId: UserId) {
  const [masterPassword, pin, biometricsEnabled] = await Promise.all([
    firstValueFrom(main.userDecryptionOptionsService.hasMasterPasswordById$(userId)),
    main.pinService.isPinDecryptionAvailable(userId),
    firstValueFrom(main.biometricStateService.biometricUnlockEnabled$(userId)),
  ]);
  let biometrics = false;
  if (biometricsEnabled) {
    // Asks the desktop app over native messaging; give up quickly if it does not answer.
    const timeout = new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), 1500);
    });
    const status: BiometricsStatus | null = await Promise.race([
      main.biometricsService.getBiometricsStatusForUser(userId),
      timeout,
    ]).catch((): null => null);
    biometrics = status === BiometricsStatus.Available;
  }
  return { masterPassword, pin, biometrics };
}

async function unlock(main: MainBackground, session: Session, userId: UserId, msg: any) {
  try {
    switch (msg.method) {
      case "masterPassword":
        await main.unlockService.unlockWithMasterPassword(userId, String(msg.secret ?? ""));
        break;
      case "pin":
        await main.unlockService.unlockWithPin(userId, String(msg.secret ?? ""));
        break;
      case "biometrics":
        await main.biometricStateService.setUserPromptCancelled(userId);
        await main.unlockService.unlockWithBiometrics(userId);
        break;
      default:
        throw new CompactUiError("Unknown unlock method");
    }
  } catch (e) {
    if (e instanceof CompactUiError) {
      throw e;
    }
    if (msg.method === "pin" && ++session.invalidPinAttempts >= MAX_INVALID_PIN_ATTEMPTS) {
      main.messagingService.send("logout");
      return { ok: false, error: "Too many invalid PIN attempts. Logging out." };
    }
    const error =
      msg.method === "masterPassword"
        ? "Invalid master password"
        : msg.method === "pin"
          ? "Invalid PIN"
          : "Biometric unlock failed";
    return { ok: false, error };
  }
  // The rest of what the Angular lock screen does after an unlock that matters here.
  // (Encryption migrations, key regeneration and the weak-password policy check live in the
  // Angular popup only; they run the next time you unlock there.)
  await main.biometricStateService.resetUserPromptCancelled(userId);
  main.messagingService.send("unlocked");
  void main.syncService.fullSync(false);
  return { ok: true };
}

async function getVault(main: MainBackground, session: Session, userId: UserId) {
  // Reads the existing decrypted-cipher cache, or decrypts and refills it.
  const ciphers = (await main.cipherService.getAllDecrypted(userId)).filter(
    (c) => !CipherViewLikeUtils.isDeleted(c) && !CipherViewLikeUtils.isArchived(c),
  );
  const [env, showFavicons, premium] = await Promise.all([
    firstValueFrom(main.environmentService.environment$),
    firstValueFrom(main.domainSettingsService.showFavicons$),
    firstValueFrom(main.billingAccountProfileStateService.hasPremiumFromAnySource$(userId)),
  ]);
  const iconsUrl = env.getIconsUrl();
  const items = ciphers
    .map((c) => {
      const login = c.type === CipherType.Login ? c.login : null;
      return {
        id: c.id,
        name: c.name,
        subtitle: CipherViewLikeUtils.subtitle(c) ?? "",
        type: c.type,
        icon: buildCipherIcon(iconsUrl, c, showFavicons).image ?? null,
        reprompt: c.reprompt !== CipherRepromptType.None,
        // Field that clicking the subtitle copies: the username, or a card's number.
        subtitleKey: login?.username
          ? "login.username"
          : c.type === CipherType.Card && c.card.number
            ? "card.number"
            : null,
        copy: {
          password: !!login?.password && c.viewPassword,
          totp: !!login?.totp && (premium || c.organizationUseTotp),
        },
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { items, site: await currentSite(main, session, ciphers) };
}

/** Logins matching the active tab, most recently used first; starts collecting page details. */
async function currentSite(main: MainBackground, session: Session, ciphers: CipherView[]) {
  session.tab ??= await BrowserApi.getTabFromCurrentWindow();
  const tab = session.tab;
  if (tab?.url == null || !/^https?:\/\//i.test(tab.url)) {
    return null;
  }
  const blocked = await firstValueFrom(main.domainSettingsService.blockedInteractionsUris$);
  const canFill = !(blocked && isUrlInList(tab.url, blocked));
  if (canFill) {
    session.pageDetails ??= collectPageDetails(main, tab);
  }
  const matches = await main.cipherService.filterCiphersForUrl(
    ciphers.filter((c) => c.type === CipherType.Login),
    tab.url,
  );
  matches.sort((a, b) => main.cipherService.sortCiphersByLastUsedThenName(a, b));
  let host = tab.url;
  let url = tab.url;
  try {
    host = new URL(tab.url).hostname;
    url = new URL(tab.url).origin;
  } catch {
    // keep the raw URL
  }
  return { host, url, canFill, matches: matches.map((c) => c.id) };
}

function collectPageDetails(main: MainBackground, tab: chrome.tabs.Tab) {
  // Collects every frame's answer; settles 150 ms after the last one. Emits [] after 1 s when no
  // frame answers (no content script yet).
  return firstValueFrom(
    main.autofillService.collectPageDetailsFromTab$(tab).pipe(debounceTime(150)),
  ).catch(() => [] as PageDetail[]);
}

async function fill(main: MainBackground, session: Session, userId: UserId, id: string) {
  const view = await getView(main, userId, id);
  if (needsReprompt(session, view) && (await repromptEnabled(main))) {
    return { ok: false, reprompt: true };
  }
  // The page may have navigated since the popup opened; autofill skips a stale URL.
  const tab =
    session.tab?.id != null
      ? await BrowserApi.getTab(session.tab.id).catch((): null => null)
      : null;
  if (tab == null || view.type !== CipherType.Login) {
    throw new CompactUiError("Nothing to fill here");
  }
  if (tab.url !== session.tab?.url) {
    session.tab = tab;
    session.pageDetails = undefined;
  }
  const site = await currentSite(main, session, [view]);
  if (site == null || !site.canFill || !site.matches.includes(view.id)) {
    throw new CompactUiError("This item does not match the current page");
  }
  // Page details are collected when the popup opens; the page may have changed since (or had no
  // content script yet), so a failed attempt collects again once.
  let result = await autofillWith(main, tab, view, await (session.pageDetails ?? []));
  if (result == null || !result.didAutofill) {
    session.pageDetails = collectPageDetails(main, tab);
    result = await autofillWith(main, tab, view, await session.pageDetails);
  }
  if (result == null) {
    throw new CompactUiError("Could not find a form on this page");
  }
  if (!result.didAutofill) {
    throw new CompactUiError("Could not fill this page");
  }
  if (result.totp != null) {
    main.platformUtilsService.copyToClipboard(result.totp);
  }
  return { ok: true, copiedTotp: result.totp != null };
}

async function autofillWith(
  main: MainBackground,
  tab: chrome.tabs.Tab,
  cipher: CipherView,
  pageDetails: PageDetail[],
) {
  if (pageDetails.length === 0) {
    return null;
  }
  return await main.autofillService.doAutoFill({
    tab,
    cipher,
    pageDetails,
    fillNewPassword: true,
    allowTotpAutofill: true,
  });
}

async function getView(main: MainBackground, userId: UserId, id: unknown): Promise<CipherView> {
  const cipher = await main.cipherService.get(String(id) as CipherId, userId);
  if (cipher == null) {
    throw new CompactUiError("Item not found");
  }
  return await main.cipherService.decrypt(cipher, userId);
}

function needsReprompt(session: Session, view: CipherView) {
  return view.reprompt !== CipherRepromptType.None && !session.reprompted.has(view.id);
}

/** Like the Angular popup: users without a master password are never re-prompted. */
async function repromptEnabled(main: MainBackground) {
  return await main.userVerificationService.hasMasterPassword();
}

async function canUseTotp(main: MainBackground, userId: UserId, view: CipherView) {
  return (
    view.organizationUseTotp ||
    (await firstValueFrom(main.billingAccountProfileStateService.hasPremiumFromAnySource$(userId)))
  );
}

async function protectedField(main: MainBackground, session: Session, userId: UserId, msg: any) {
  const view = await getView(main, userId, msg.id);
  const field = allFields(view, await canUseTotp(main, userId, view)).find(
    (f) => f.key === msg.key,
  );
  if (field == null) {
    throw new CompactUiError("No such field");
  }
  // Like the Angular popup, plain fields (username, website) need no re-prompt.
  if (
    (field.secret || field.totp) &&
    needsReprompt(session, view) &&
    (await repromptEnabled(main))
  ) {
    throw new CompactUiError("reprompt");
  }
  if (field.hidden) {
    throw new CompactUiError("Hidden by your organization");
  }
  return { view, field };
}

function collect(main: MainBackground, type: EventType, view: CipherView) {
  return main.eventCollectionService
    .collect(type, view.id, false, view.organizationId)
    .catch(() => {});
}

/** Every displayable field of an item, with full values. Never sent as is. */
function allFields(c: CipherView, totpAllowed: boolean): Field[] {
  const f: Field[] = [];
  const add = (key: string, label: string, value: unknown, opts: Partial<Field> = {}) => {
    if (value != null && value !== "") {
      f.push({ key, label, value: String(value), ...opts });
    }
  };
  const E = EventType;
  switch (c.type) {
    case CipherType.Login:
      add("login.username", "Username", c.login.username);
      add("login.password", "Password", c.login.password, {
        secret: true,
        hidden: !c.viewPassword,
        copyEvent: E.Cipher_ClientCopiedPassword,
        revealEvent: E.Cipher_ClientToggledPasswordVisible,
      });
      if (totpAllowed) {
        add("login.totp", "Verification code", c.login.totp, { totp: true });
      }
      c.login.uris?.forEach((u, i) =>
        add("login.uri." + i, i === 0 ? "Website" : "Website " + (i + 1), u.uri, { url: true }),
      );
      break;
    case CipherType.Card:
      add("card.cardholderName", "Cardholder", c.card.cardholderName);
      add("card.brand", "Brand", c.card.brand);
      add("card.number", "Number", c.card.number, {
        secret: true,
        revealEvent: E.Cipher_ClientToggledCardNumberVisible,
      });
      add("card.exp", "Expires", [c.card.expMonth, c.card.expYear].filter(Boolean).join(" / "));
      add("card.code", "Security code", c.card.code, {
        secret: true,
        copyEvent: E.Cipher_ClientCopiedCardCode,
        revealEvent: E.Cipher_ClientToggledCardCodeVisible,
      });
      break;
    case CipherType.Identity:
      add("identity.name", "Name", c.identity.fullName);
      add("identity.username", "Username", c.identity.username);
      add("identity.company", "Company", c.identity.company);
      add("identity.email", "Email", c.identity.email);
      add("identity.phone", "Phone", c.identity.phone);
      add("identity.address", "Address", c.identity.fullAddressForCopy);
      add("identity.ssn", "SSN", c.identity.ssn, { secret: true });
      add("identity.passport", "Passport", c.identity.passportNumber, { secret: true });
      add("identity.license", "License", c.identity.licenseNumber, { secret: true });
      break;
    case CipherType.SshKey:
      add("ssh.publicKey", "Public key", c.sshKey.publicKey);
      add("ssh.fingerprint", "Fingerprint", c.sshKey.keyFingerprint);
      add("ssh.privateKey", "Private key", c.sshKey.privateKey, { secret: true });
      break;
  }
  c.fields?.forEach((fld, i) => {
    if (fld.type === FieldType.Linked) {
      return;
    }
    const hiddenType = fld.type === FieldType.Hidden;
    // Listed even when empty: editing sends back the whole list, so every field must be in it.
    f.push({
      key: "field." + i,
      label: fld.name || "Field",
      fieldName: fld.name ?? "",
      value: fld.value ?? "",
      fieldType: fld.type,
      secret: hiddenType,
      hidden: hiddenType && !c.viewPassword,
      copyEvent: hiddenType ? E.Cipher_ClientCopiedHiddenField : undefined,
      revealEvent: hiddenType ? E.Cipher_ClientToggledHiddenFieldVisible : undefined,
    });
  });
  return f;
}

/** Item for the popup: secret values and TOTP seeds stripped. */
function publicItem(c: CipherView, totpAllowed: boolean) {
  return {
    id: c.id,
    name: c.name,
    type: c.type,
    reprompt: false,
    fields: allFields(c, totpAllowed).map(
      ({ key, label, value, secret, hidden, url, totp, fieldType, fieldName }) => ({
        key,
        label,
        value: secret || totp ? null : value,
        secret,
        hidden,
        url,
        totp,
        fieldType,
        fieldName,
      }),
    ),
    notes: c.notes ?? "",
    edit: c.edit,
    editHere: EDITABLE_TYPES.has(c.type),
    canDelete: canDelete(c),
    // Parts of combined rows, for editing.
    card:
      c.type === CipherType.Card
        ? { expMonth: c.card.expMonth ?? "", expYear: c.card.expYear ?? "" }
        : undefined,
  };
}

/** Item types the custom popup can edit. Others open the standard popup. */
const EDITABLE_TYPES = new Set<CipherType>([
  CipherType.Login,
  CipherType.Card,
  CipherType.SecureNote,
]);

function canDelete(c: CipherView) {
  return c.permissions != null ? c.permissions.delete : c.edit;
}

/** Fields `save` may set, by item type. */
const SETTABLE: Record<string, CipherType> = {
  "login.username": CipherType.Login,
  "login.password": CipherType.Login,
  "login.totp": CipherType.Login,
  "card.cardholderName": CipherType.Card,
  "card.brand": CipherType.Card,
  "card.number": CipherType.Card,
  "card.expMonth": CipherType.Card,
  "card.expYear": CipherType.Card,
  "card.code": CipherType.Card,
};

/**
 * Creates or updates an item. The popup sends only what changed: `set` holds changed fields
 * (secrets the user did not touch never pass through the popup), `uris` and `fields` the full
 * new lists, where `from` points at an existing entry and a missing `value` keeps its value.
 * Saving goes through the same cipher service calls as the standard popup (password history,
 * server update); nothing new is encrypted here.
 */
async function save(main: MainBackground, session: Session, userId: UserId, msg: any) {
  const str = (v: unknown) => (v == null ? "" : String(v));
  let original: CipherView | undefined;
  let view: CipherView;
  if (msg.id == null) {
    view = new CipherView();
    view.type = Number(msg.type) as CipherType;
    if (view.type === CipherType.SecureNote) {
      view.secureNote.type = SecureNoteType.Generic;
    }
  } else {
    original = await getView(main, userId, msg.id);
    if (!original.edit) {
      throw new CompactUiError("You cannot edit this item");
    }
    if (needsReprompt(session, original) && (await repromptEnabled(main))) {
      throw new CompactUiError("reprompt");
    }
    // A second copy to change; `original` stays as it was, for password history.
    view = await getView(main, userId, msg.id);
  }
  if (!EDITABLE_TYPES.has(view.type)) {
    throw new CompactUiError("Edit this item in the standard popup");
  }

  view.name = str(msg.name).trim();
  if (view.name === "") {
    throw new CompactUiError("Name is required");
  }
  view.notes = str(msg.notes) || null;

  for (const [key, raw] of Object.entries(msg.set ?? {})) {
    if (SETTABLE[key] !== view.type) {
      throw new CompactUiError("Unknown field " + key);
    }
    if (key === "login.password" && !view.viewPassword) {
      throw new CompactUiError("Hidden by your organization");
    }
    const value = str(raw) || null;
    const [part, prop] = key.split(".");
    if (part === "login") {
      (view.login as any)[prop] = value;
    } else {
      (view.card as any)[prop] = value;
    }
  }

  if (Array.isArray(msg.uris) && view.type === CipherType.Login) {
    const old = view.login.uris ?? [];
    view.login.uris = msg.uris
      .filter((e: any) => str(e?.uri).trim() !== "")
      .map((e: any) => {
        const u = new LoginUriView();
        u.uri = str(e.uri).trim();
        u.match = e.from != null ? (old[Number(e.from)]?.match ?? null) : null;
        return u;
      });
  }

  if (Array.isArray(msg.fields)) {
    const old = view.fields ?? [];
    const fields = msg.fields.map((e: any) => {
      const base = e.from != null ? old[Number(e.from)] : undefined;
      if (e.from != null && (base == null || base.type === FieldType.Linked)) {
        throw new CompactUiError("Field not found");
      }
      const type =
        base?.type ??
        ([FieldType.Text, FieldType.Hidden, FieldType.Boolean].includes(e.type)
          ? (e.type as FieldType)
          : FieldType.Text);
      if (base != null && type === FieldType.Hidden && !view.viewPassword && e.value != null) {
        throw new CompactUiError("Hidden by your organization");
      }
      const f = new FieldView();
      f.type = type;
      f.name = str(e.name);
      f.value = e.value == null ? (base?.value ?? null) : str(e.value);
      f.linkedId = base?.linkedId;
      return f;
    });
    // Linked fields are not shown in the custom popup; keep them as they are.
    view.fields = [...fields, ...old.filter((f) => f.type === FieldType.Linked)];
  }

  const saved =
    original == null
      ? await main.cipherService.createWithServer(view, userId)
      : await main.cipherService.updateWithServer(view, userId, original);
  return { ok: true, id: saved?.id ?? view.id };
}

/** A password from the user's generator settings, recorded in the generator history. */
async function generatePassword(main: MainBackground): Promise<string> {
  if (main.credentialGeneratorService == null) {
    throw new CompactUiError("The generator is not ready");
  }
  const generated = await firstValueFrom(
    main.credentialGeneratorService.generate$({
      on$: concat(of({ source: "compact-popup", type: Type.password }), NEVER),
      account$: main.accountService.activeAccount$,
    }),
  );
  await trackGeneratedCredential(
    main.generatorHistoryService,
    main.accountService.activeAccount$,
    generated,
  ).catch((): void => undefined);
  return generated.credential;
}
