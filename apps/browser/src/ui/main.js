// @ts-check
// bitwarden-compact fork: custom popup. Plain ES modules, no build step.
// Talks to `apps/browser/src/background/compact-ui.background.ts` through the port opened in boot.js.
import {
  Component,
  html,
  render,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "./vendor/standalone.module.js";

performance.mark("main");

/**
 * @typedef {{password: boolean, totp: boolean}} CopyFlags
 * @typedef {{id: string, name: string, subtitle: string, subtitleKey: string | null, type: number, icon: string | null, reprompt: boolean, copy: CopyFlags}} ListItem
 * @typedef {{host: string, url: string, canFill: boolean, matches: string[]}} Site
 * @typedef {{key: string, label: string, value: string | null, secret?: boolean, hidden?: boolean, url?: boolean,
 *   totp?: boolean, fieldType?: number, fieldName?: string}} Field
 * @typedef {{id: string | null, name: string, type: number, reprompt: boolean, fields?: Field[], notes?: string,
 *   edit?: boolean, editHere?: boolean, canDelete?: boolean, card?: {expMonth: string, expYear: string}}} Item
 * @typedef {{it: ListItem, match: boolean}} Entry
 */

const win = /** @type {any} */ (window);
const api = win.__api;
const params = new URLSearchParams(location.search);
// ?cv=0 turns off content-visibility on rows (for measuring).
if (params.get("cv") === "0") {
  document.documentElement.classList.add("no-cv");
}

/** Timings read by the measurement harness (?debug). @type {any} */
const perf = { marks: {} };
if (api.debug) {
  win.__perf = perf;
}
/** @param {string} name */
function mark(name) {
  performance.mark(name);
  perf.marks[name] = Math.round(performance.now() * 10) / 10;
}

/** @param {string} command @param {object} [args] @returns {Promise<any>} */
async function call(command, args) {
  const r = await api.request(command, args);
  return r.result;
}

/** @param {unknown} e */
const errorText = (e) => String(/** @type {any} */ (e)?.message ?? e);

/** Resolves after the next frame has been painted. */
const afterPaint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

/** Opens a page of the standard (Angular) popup in this popup window. @param {string} [route] */
/**
 * Opens the standard (Angular) popup in place of this one.
 * @param {string} route
 * @param {string | null} comeBack after the add/edit form closes, return here and open this item
 *   ("" for the list). See popup/compact-return.ts.
 */
function openOldUi(route = "", comeBack = /** @type {string | null} */ (null)) {
  location.href =
    "../popup/index.html?uilocation=popup" +
    (comeBack != null ? "&compactreturn=" + encodeURIComponent(comeBack) : "") +
    (route ? "#" + route : "");
}

/** Item to open on start, set by the standard popup after an edit: `#open=<id>`. */
const startItem = new URLSearchParams(location.hash.slice(1)).get("open");

const TYPE = { Login: 1, SecureNote: 2, Card: 3, Identity: 4, SshKey: 5 };

const TYPE_GLYPH = /** @type {Record<number, string>} */ ({
  1: "L",
  2: "N",
  3: "C",
  4: "I",
  5: "K",
  6: "B",
  7: "P",
  8: "D",
});

const ICONS = {
  back: html`<path d="M10 3 5 8l5 5" />`,
  key: html`<circle cx="5" cy="8" r="2.8" /><path d="M7.8 8H15M12.5 8v2.6M14.6 8v1.8" />`,
  clock: html`<circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.4 1.6" />`,
  dots: html`<circle cx="3" cy="8" r="1" /><circle cx="8" cy="8" r="1" /><circle
      cx="13"
      cy="8"
      r="1"
    />`,
};
/** @param {{name: keyof ICONS}} props */
function Icon({ name }) {
  return html`<svg class="ic" viewBox="0 0 16 16" aria-hidden="true">${ICONS[name]}</svg>`;
}

/** @type {Record<string, string>} */
const COPY_LABEL = {
  "login.username": "Username",
  "card.number": "Card number",
  "login.password": "Password",
  "login.totp": "Verification code",
};
/**
 * Whether the list says the item has this field to copy.
 * @param {ListItem} it
 * @param {string | null | undefined} key
 */
function canCopy(it, key) {
  return key === "login.password"
    ? it.copy.password
    : key === "login.totp"
      ? it.copy.totp
      : key != null && key === it.subtitleKey;
}

/** Favicon URLs that failed to load; their rows show the type letter instead. */
const brokenIcons = new Set();

function App() {
  const [state, setState] = useState(/** @type {any} */ ({ status: "loading" }));
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const [openId, setOpenId] = useState(/** @type {string | null} */ (startItem));
  const [toast, setToast] = useState(/** @type {string | null} */ (null));
  const [prompt, setPrompt] = useState(
    /** @type {{itemId: string, name: string, resolve: (ok: boolean) => void} | null} */ (null),
  );
  const [menu, setMenu] = useState(false);
  /** New item being created in the item view: its type. */
  const [creating, setCreating] = useState(/** @type {number | null} */ (null));
  /** The item view is in edit mode: list shortcuts are off. */
  const [editing, setEditing] = useState(false);
  const search = useRef(/** @type {HTMLInputElement | null} */ (null));
  const toastTimer = useRef(0);

  const showToast = useCallback((/** @type {string} */ text) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 1600);
  }, []);

  /** Loads status and, when unlocked, the vault. */
  const load = useCallback(async (/** @type {any} */ first) => {
    try {
      const hello = (await (first?.hello ?? api.request("hello", { debug: api.debug }))).result;
      if (hello.status !== "unlocked") {
        setOpenId(null);
        setState({ status: hello.status, email: hello.email });
        return;
      }
      const r = await (first?.vault ?? api.request("getVault"));
      if (r.error) {
        throw new Error(r.error);
      }
      if (r.debug) {
        perf.vault = { ...r.debug, count: r.result.items.length };
      }
      setState({ status: "unlocked", email: hello.email, ...r.result });
    } catch (e) {
      setState({ status: "error", message: errorText(e) });
    }
  }, []);

  useEffect(() => {
    void load({ hello: win.__hello, vault: win.__vault });
    api.on((/** @type {string} */ event) => {
      if (event === "status" || event === "vaultChanged") {
        void load();
      }
    });
  }, []);

  useEffect(() => {
    if (state.status === "unlocked" && !perf.marks["list-rendered"]) {
      mark("list-rendered");
      void afterPaint().then(() => mark("list-painted"));
    }
  }, [state]);

  /** @type {ListItem[]} */
  const items = state.items ?? [];
  /** @type {Site | null} */
  const site = state.site ?? null;
  const byId = useMemo(() => new Map(items.map((it) => [it.id, it])), [items]);
  const matchIds = useMemo(() => new Set(site?.matches ?? []), [site]);
  const index = useMemo(
    () => items.map((it) => (it.name + "\n" + it.subtitle).toLowerCase()),
    [items],
  );
  // Site matches first (when not searching), then all items.
  const { entries, siteCount } = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q) {
      const found = items.filter((_, i) => index[i].includes(q));
      found.sort((a, b) => Number(matchIds.has(b.id)) - Number(matchIds.has(a.id)));
      return {
        entries: found.map((it) => ({ it, match: matchIds.has(it.id) })),
        siteCount: 0,
      };
    }
    /** @type {Entry[]} */
    const top = [];
    for (const id of site?.matches ?? []) {
      const it = byId.get(id);
      if (it) {
        top.push({ it, match: true });
      }
    }
    return {
      entries: [...top, ...items.map((it) => ({ it, match: matchIds.has(it.id) }))],
      siteCount: top.length,
    };
  }, [items, index, query, site, byId, matchIds]);

  useEffect(() => setSel(0), [query]);
  const selected = entries[Math.min(sel, entries.length - 1)];

  /** Shows the master password re-prompt; resolves true when it passed. */
  const askReprompt = useCallback(
    (/** @type {string} */ itemId, /** @type {string} */ name) =>
      new Promise((/** @type {(ok: boolean) => void} */ resolve) =>
        setPrompt({ itemId, name, resolve }),
      ),
    [],
  );

  /** Runs `fn`; if the background asks for re-prompt, asks and retries once. */
  const withReprompt = useCallback(
    async (/** @type {{id: string, name: string}} */ it, /** @type {() => Promise<any>} */ fn) => {
      try {
        return await fn();
      } catch (e) {
        if (errorText(e) !== "reprompt") {
          throw e;
        }
        if (!(await askReprompt(it.id, it.name))) {
          return null;
        }
        return await fn();
      }
    },
    [],
  );

  const copy = useCallback(
    async (
      /** @type {{id: string, name: string}} */ it,
      /** @type {string} */ key,
      /** @type {string | undefined} */ label = COPY_LABEL[key],
    ) => {
      try {
        const r = await withReprompt(it, () => call("copy", { id: it.id, key }));
        if (r?.ok) {
          showToast("Copied " + (label ?? "value").toLowerCase());
        }
      } catch (e) {
        showToast(errorText(e));
      }
    },
    [],
  );

  const fill = useCallback(async (/** @type {{id: string, name: string}} */ it) => {
    try {
      let r = await call("fill", { id: it.id });
      if (r.reprompt) {
        if (!(await askReprompt(it.id, it.name))) {
          return;
        }
        r = await call("fill", { id: it.id });
      }
      if (r.ok) {
        window.close();
      }
    } catch (e) {
      showToast(errorText(e));
    }
  }, []);

  const canFill = (/** @type {string} */ id) => site?.canFill === true && matchIds.has(id);

  // Keyboard: arrows move, Enter fills (site matches) or opens, Shift+Enter opens,
  // Cmd/Ctrl+C copies the password, +Shift the username, +Alt the verification code.
  // A layout effect, so the handler sees the new state as soon as the DOM shows it.
  useLayoutEffect(() => {
    /** @param {KeyboardEvent} e */
    const onKey = (e) => {
      if (prompt != null || state.status !== "unlocked" || editing || creating != null) {
        return;
      }
      const current = openId ? byId.get(openId) : selected?.it;
      if ((e.metaKey || e.ctrlKey) && e.code === "KeyC" && current) {
        const el = /** @type {HTMLInputElement | null} */ (document.activeElement);
        const hasSelection =
          (el?.selectionStart != null && el.selectionStart !== el.selectionEnd) ||
          !!window.getSelection()?.toString();
        if (hasSelection) {
          return;
        }
        const key = e.altKey ? "login.totp" : e.shiftKey ? current.subtitleKey : "login.password";
        if (key != null && canCopy(current, key)) {
          e.preventDefault();
          void copy(current, key);
        }
        return;
      }
      if (openId != null) {
        if (e.key === "Escape") {
          e.preventDefault();
          setOpenId(null);
        }
        return;
      }
      if (menu) {
        if (e.key === "Escape") {
          e.preventDefault();
          setMenu(false);
        }
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        const next = Math.max(0, Math.min(entries.length - 1, sel + step));
        setSel(next);
        document.querySelector(`[data-idx="${next}"]`)?.scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter" && selected) {
        e.preventDefault();
        if (!e.shiftKey && canFill(selected.it.id)) {
          void fill(selected.it);
        } else {
          setOpenId(selected.it.id);
        }
      } else if (e.key === "Escape" && query) {
        e.preventDefault();
        setQuery("");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    if (openId == null && creating == null && prompt == null && state.status === "unlocked") {
      search.current?.focus();
    }
  }, [openId, creating, prompt, state.status]);

  const openItem = openId ? byId.get(openId) : null;
  // An item opened by id (after an edit) may be gone, e.g. deleted: show the list.
  useEffect(() => {
    if (openId != null && state.status === "unlocked" && openItem == null) {
      setOpenId(null);
    }
  }, [openId, openItem, state.status]);
  const unlocked = state.status === "unlocked";

  return html`
    <div class="app">
      <header class="bar">
        ${
          unlocked
            ? html`<input
                ref=${search}
                class="search"
                type="search"
                placeholder="Search vault"
                autofocus
                value=${query}
                onInput=${(/** @type {any} */ e) => setQuery(e.target.value)}
              />`
            : html`<span class="bar-title">Bitwarden</span>`
        }
        <button class="bar-btn" title="Menu" onClick=${() => setMenu(!menu)}>
          <${Icon} name="dots" />
        </button>
        ${
          menu &&
          html`<${Menu}
            unlocked=${unlocked}
            onNew=${(/** @type {number} */ type) => {
              setMenu(false);
              setOpenId(null);
              setCreating(type);
            }}
            onClose=${() => setMenu(false)}
          />`
        }
      </header>
      <main class="body" inert=${openId != null || creating != null || prompt != null}>
        ${
          unlocked
            ? html`<${List}
                entries=${entries}
                siteCount=${siteCount}
                site=${site}
                sel=${sel}
                onSelect=${setSel}
                onOpen=${setOpenId}
                onFill=${fill}
                onCopy=${copy}
                canFill=${canFill}
              />`
            : state.status === "locked"
              ? html`<${Unlock} email=${state.email} onUnlocked=${() => load()} />`
              : html`<${Status} state=${state} />`
        }
      </main>
      ${
        (openItem || creating != null) &&
        html`<${Detail}
          key=${openItem?.id ?? "new"}
          listItem=${openItem ?? { id: null, name: "", type: creating }}
          site=${site}
          canFill=${openItem != null && canFill(openItem.id)}
          onBack=${() => {
            setOpenId(null);
            setCreating(null);
            setEditing(false);
          }}
          onSaved=${async (/** @type {string} */ id) => {
            await load();
            setCreating(null);
            setOpenId(id);
          }}
          onDeleted=${async () => {
            setOpenId(null);
            setEditing(false);
            showToast("Moved to trash");
            await load();
          }}
          onEditing=${setEditing}
          onFill=${fill}
          onCopy=${copy}
          showToast=${showToast}
          askReprompt=${askReprompt}
          withReprompt=${withReprompt}
        />`
      }
      ${
        prompt &&
        html`<${Reprompt}
          name=${prompt.name}
          itemId=${prompt.itemId}
          onDone=${(/** @type {boolean} */ ok) => {
            prompt.resolve(ok);
            setPrompt(null);
          }}
        />`
      }
      ${toast && html`<div class="toast">${toast}</div>`}
    </div>
  `;
}

/** @param {{unlocked: boolean, onNew: (type: number) => void, onClose: () => void}} props */
function Menu({ unlocked, onNew, onClose }) {
  const lock = async () => {
    onClose();
    await call("lock");
  };
  return html`
    <div class="menu-backdrop" onClick=${onClose}></div>
    <div class="menu" role="menu">
      ${
        unlocked &&
        html`
          <button onClick=${() => onNew(TYPE.Login)}>New login</button>
          <button onClick=${() => onNew(TYPE.Card)}>New card</button>
          <button onClick=${() => onNew(TYPE.SecureNote)}>New note</button>
          <button onClick=${() => openOldUi("/add-cipher?type=4", "")}>New identity…</button>
          <hr />
          <button onClick=${() => openOldUi("/tabs/generator")}>Generator</button>
          <button onClick=${() => openOldUi("/tabs/send")}>Send</button>
        `
      }
      <button onClick=${() => openOldUi("/tabs/settings")}>Settings</button>
      ${
        unlocked &&
        html`<button
          onClick=${() => {
            void lock();
          }}
        >
          Lock
        </button>`
      }
      <hr />
      <button onClick=${() => openOldUi()}>Standard popup</button>
    </div>
  `;
}

/** @param {{state: any}} props */
function Status({ state }) {
  if (state.status === "loading") {
    return null;
  }
  const loggedOut = state.status === "loggedOut";
  return html`
    <div class="status">
      <p>${loggedOut ? "Not logged in." : "Error: " + state.message}</p>
      <p>
        <button class="primary" onClick=${() => openOldUi()}>
          ${loggedOut ? "Log in" : "Open the standard popup"}
        </button>
      </p>
    </div>
  `;
}

/** @param {{email: string, onUnlocked: () => void}} props */
function Unlock({ email, onUnlocked }) {
  const [options, setOptions] = useState(/** @type {any} */ (null));
  const [method, setMethod] = useState(/** @type {"masterPassword" | "pin" | null} */ (null));
  const [secret, setSecret] = useState("");
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const [busy, setBusy] = useState(false);
  const input = useRef(/** @type {HTMLInputElement | null} */ (null));

  useEffect(() => {
    void call("unlockOptions").then(
      (o) => {
        setOptions(o ?? {});
        setMethod(o?.pin ? "pin" : o?.masterPassword ? "masterPassword" : null);
      },
      (e) => setError(errorText(e)),
    );
  }, []);
  // Disabling the input while busy drops focus; give it back so a retry can be typed right away.
  useEffect(() => {
    if (!busy) {
      input.current?.focus();
    }
  }, [method, busy]);

  const unlock = async (/** @type {string} */ m, /** @type {string} */ s = "") => {
    setBusy(true);
    setError(null);
    try {
      const r = await call("unlock", { method: m, secret: s });
      if (r.ok) {
        onUnlocked();
        return;
      }
      setError(r.error);
      setSecret("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return html`
    <form
      class="unlock"
      onSubmit=${(/** @type {Event} */ e) => {
        e.preventDefault();
        if (method && secret) {
          void unlock(method, secret);
        }
      }}
    >
      <p class="unlock-title">Vault is locked</p>
      <p class="muted">${email}</p>
      ${
        method &&
        html`
          <input
            ref=${input}
            class="unlock-input"
            type="password"
            inputmode=${method === "pin" ? "numeric" : "text"}
            placeholder=${method === "pin" ? "PIN" : "Master password"}
            value=${secret}
            disabled=${busy}
            onInput=${(/** @type {any} */ e) => setSecret(e.target.value)}
          />
          <button class="primary" type="submit" disabled=${busy || !secret}>Unlock</button>
        `
      }
      ${
        options?.biometrics &&
        html`<button
          type="button"
          disabled=${busy}
          onClick=${() => {
            void unlock("biometrics");
          }}
        >
          Unlock with biometrics
        </button>`
      }
      ${
        options?.pin &&
        options?.masterPassword &&
        html`<button
          type="button"
          class="link"
          onClick=${() => {
            setMethod(method === "pin" ? "masterPassword" : "pin");
            setSecret("");
            setError(null);
          }}
        >
          ${method === "pin" ? "Use master password" : "Use PIN"}
        </button>`
      }
      ${error && html`<p class="error">${error}</p>`}
      ${
        options &&
        !method &&
        !options.biometrics &&
        html`<p class="muted">This account unlocks in the standard popup.</p>`
      }
      <button type="button" class="link" onClick=${() => openOldUi()}>
        Other options (standard popup)
      </button>
    </form>
  `;
}

/**
 * @param {{entries: Entry[], siteCount: number, site: Site | null, sel: number,
 *   onSelect: (i: number) => void, onOpen: (id: string) => void, onFill: (it: ListItem) => void,
 *   onCopy: (it: ListItem, key: string) => void, canFill: (id: string) => boolean}} props
 */
function List({ entries, siteCount, site, sel, onSelect, onOpen, onFill, onCopy, canFill }) {
  if (entries.length === 0) {
    return html`<div class="status"><p>No items</p></div>`;
  }
  /** @param {Entry} e @param {number} i */
  const row = (e, i) =>
    html`<${Row}
      key=${(i < siteCount ? "s:" : "a:") + e.it.id}
      it=${e.it}
      idx=${i}
      selected=${i === sel}
      fillable=${canFill(e.it.id)}
      onSelect=${onSelect}
      onOpen=${onOpen}
      onFill=${onFill}
      onCopy=${onCopy}
    />`;
  return html`
    ${
      siteCount > 0 &&
      html`<h2 class="section">${site?.host}</h2>
        <ul class="list">
          ${entries.slice(0, siteCount).map(row)}
        </ul>
        <h2 class="section">All items</h2>`
    }
    <ul class="list">
      ${entries.slice(siteCount).map((e, i) => row(e, i + siteCount))}
    </ul>
  `;
}

/** List row. A class component so unchanged rows skip re-rendering when the selection moves. */
class Row extends Component {
  /** @param {any} next @param {any} nextState */
  shouldComponentUpdate(next, nextState) {
    const p = /** @type {any} */ (this.props);
    return (
      p.it !== next.it ||
      p.selected !== next.selected ||
      p.fillable !== next.fillable ||
      p.idx !== next.idx ||
      /** @type {any} */ (this).state.broken !== nextState.broken
    );
  }

  render() {
    const p = /** @type {any} */ (this.props);
    const it = /** @type {ListItem} */ (p.it);
    /** @param {string} key @returns {(e: Event) => void} */
    const copyKey = (key) => (e) => {
      e.stopPropagation();
      p.onCopy(it, key);
    };
    const icon = it.icon && !brokenIcons.has(it.icon) ? it.icon : null;
    // Actions stack from the right in a fixed order (clock, key, Fill); absent ones take no space.
    return html`
      <li
        class=${"row" + (p.selected ? " sel" : "")}
        data-idx=${p.idx}
        onClick=${() => p.onOpen(it.id)}
        onMouseMove=${() => !p.selected && p.onSelect(p.idx)}
      >
        ${
          icon
            ? html`<img
                class="icon"
                src=${icon}
                loading="lazy"
                decoding="async"
                alt=""
                onError=${() => {
                  brokenIcons.add(icon);
                  this.setState({ broken: true });
                }}
              />`
            : html`<span class="icon glyph">${TYPE_GLYPH[it.type] ?? "?"}</span>`
        }
        <span class="line">
          <span class="name">${it.name}</span>
          ${
            it.subtitle &&
            (it.subtitleKey
              ? html`<span
                  class="sub copyable"
                  title=${"Copy " + (COPY_LABEL[it.subtitleKey] ?? "value").toLowerCase() + " (⇧⌘C)"}
                  onClick=${copyKey(it.subtitleKey)}
                  >${it.subtitle}</span
                >`
              : html`<span class="sub">${it.subtitle}</span>`)
          }
        </span>
        <span class="acts">
          ${
            it.copy.totp &&
            html`<button title="Copy verification code (⌥⌘C)" onClick=${copyKey("login.totp")}>
              <${Icon} name="clock" />
            </button>`
          }
          ${
            it.copy.password &&
            html`<button title="Copy password (⌘C)" onClick=${copyKey("login.password")}>
              <${Icon} name="key" />
            </button>`
          }
          ${
            p.fillable &&
            html`<button
              class="fill"
              title="Fill (Enter)"
              onClick=${(/** @type {Event} */ e) => {
                e.stopPropagation();
                p.onFill(it);
              }}
            >
              Fill
            </button>`
          }
        </span>
      </li>
    `;
  }
}

/**
 * Standard fields the custom popup edits, per item type, in the order the item view shows them.
 * `kind`: text, secret (masked, fetched on focus or Show), brand (select), exp (month / year).
 * @type {Record<number, {key: string, label: string, kind: string}[]>}
 */
const EDIT_FIELDS = {
  1: [
    { key: "login.username", label: "Username", kind: "text" },
    { key: "login.password", label: "Password", kind: "secret" },
    { key: "login.totp", label: "Authenticator key", kind: "secret" },
  ],
  2: [],
  3: [
    { key: "card.cardholderName", label: "Cardholder", kind: "text" },
    { key: "card.brand", label: "Brand", kind: "brand" },
    { key: "card.number", label: "Number", kind: "secret" },
    { key: "card.exp", label: "Expires", kind: "exp" },
    { key: "card.code", label: "Security code", kind: "secret" },
  ],
};
const CARD_BRANDS = [
  "Visa",
  "Mastercard",
  "Amex",
  "Discover",
  "Diners Club",
  "JCB",
  "Maestro",
  "UnionPay",
  "RuPay",
  "Other",
];
const FIELD_TEXT = 0;
const FIELD_HIDDEN = 1;
const FIELD_BOOLEAN = 2;

/**
 * One row of the edit form. `value` undefined: a secret not fetched yet (unchanged).
 * @typedef {{id: string, kind: string, key?: string, label: string, value?: string, secret?: boolean,
 *   hidden?: boolean, shown?: boolean, from?: number, fieldType?: number, name?: string,
 *   month?: string, year?: string, dirty?: boolean}} EditRow
 * @typedef {{name: string, notes: string | null, rows: EditRow[], changed: boolean}} Draft
 */

/**
 * Edit form state from the item as shown. Rows keep the view's order, so nothing moves.
 * @param {Item} item
 * @param {{name?: string, uri?: string}} [init] defaults for a new item
 * @returns {Draft}
 */
function makeDraft(item, init) {
  const isNew = item.id == null;
  const byKey = new Map((item.fields ?? []).map((f) => [f.key, f]));
  /** @type {EditRow[]} */
  const rows = [];
  for (const def of EDIT_FIELDS[item.type] ?? []) {
    const f = byKey.get(def.key);
    if (def.kind === "exp") {
      if (f || isNew) {
        rows.push({
          id: def.key,
          kind: "exp",
          label: def.label,
          month: item.card?.expMonth ?? "",
          year: item.card?.expYear ?? "",
        });
      }
    } else if (f || isNew) {
      const secret = def.kind === "secret";
      rows.push({
        id: def.key,
        kind: def.kind,
        key: def.key,
        label: def.label,
        value: f == null ? "" : secret ? undefined : (f.value ?? ""),
        secret,
        hidden: f?.hidden,
      });
    }
  }
  for (const f of item.fields ?? []) {
    const uri = /^login\.uri\.(\d+)$/.exec(f.key);
    const field = /^field\.(\d+)$/.exec(f.key);
    if (uri) {
      rows.push({ id: f.key, kind: "uri", label: "", from: +uri[1], value: f.value ?? "" });
    } else if (field) {
      rows.push({
        id: f.key,
        kind: "field",
        label: "",
        from: +field[1],
        name: f.fieldName ?? "",
        fieldType: f.fieldType,
        secret: f.secret,
        hidden: f.hidden,
        value: f.secret ? undefined : (f.value ?? ""),
      });
    }
  }
  if (isNew && item.type === TYPE.Login) {
    rows.push({ id: "uri.new", kind: "uri", label: "", value: init?.uri ?? "", dirty: true });
  }
  return {
    name: isNew ? (init?.name ?? "") : item.name,
    notes: isNew && item.type === TYPE.SecureNote ? "" : item.notes ? item.notes : null,
    rows,
    changed: false,
  };
}

/** What `save` needs: changed fields only; secrets nobody touched stay in the background. */
function savePayload(/** @type {Item} */ item, /** @type {Draft} */ d) {
  /** @type {Record<string, string>} */
  const set = {};
  for (const r of d.rows) {
    if (r.kind === "exp" && r.dirty) {
      set["card.expMonth"] = r.month ?? "";
      set["card.expYear"] = r.year ?? "";
    } else if (r.key && r.dirty && r.value !== undefined) {
      set[r.key] = r.value;
    }
  }
  return {
    id: item.id,
    type: item.type,
    name: d.name,
    notes: d.notes ?? "",
    set,
    uris: d.rows.filter((r) => r.kind === "uri").map((r) => ({ from: r.from, uri: r.value })),
    fields: d.rows
      .filter((r) => r.kind === "field")
      .map((r) => ({
        from: r.from,
        name: r.name,
        type: r.fieldType,
        value: r.dirty || r.from == null ? (r.value ?? "") : undefined,
      })),
  };
}

/**
 * Item view. Edit mode keeps the same table and turns values into inputs in place.
 * @param {{listItem: {id: string | null, name: string, type: number}, site: Site | null,
 *   canFill: boolean, onBack: () => void, onSaved: (id: string) => Promise<void>,
 *   onDeleted: () => Promise<void>, onEditing: (on: boolean) => void,
 *   onFill: (it: any) => void, onCopy: (it: Item, key: string, label?: string) => void,
 *   showToast: (text: string) => void,
 *   askReprompt: (id: string, name: string) => Promise<boolean>,
 *   withReprompt: (it: Item, fn: () => Promise<any>) => Promise<any>}} props
 */
function Detail(props) {
  const { listItem, canFill, onBack, onFill, onCopy, askReprompt, withReprompt, showToast } = props;
  const isNew = listItem.id == null;
  const [item, setItem] = useState(
    /** @type {Item | null} */ (
      isNew
        ? {
            id: null,
            name: "",
            type: listItem.type,
            reprompt: false,
            fields: [],
            notes: "",
            edit: true,
            editHere: true,
          }
        : null
    ),
  );
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const [draft, setDraft] = useState(
    /** @type {Draft | null} */ (
      isNew && item
        ? makeDraft(item, {
            name: listItem.type === TYPE.Login ? (props.site?.host ?? "") : "",
            uri: props.site?.url ?? "",
          })
        : null
    ),
  );
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The panel itself takes focus (no visible ring), so the list's hidden search field lets go
  // and Tab starts from the top of the item.
  const panel = useRef(/** @type {HTMLElement | null} */ (null));
  const title = useRef(/** @type {HTMLInputElement | null} */ (null));
  const escAt = useRef(0);
  const editing = draft != null;

  const loadItem = async () => {
    let it = await call("getItem", { id: listItem.id });
    if (it.reprompt) {
      if (!(await askReprompt(/** @type {string} */ (listItem.id), listItem.name))) {
        onBack();
        return null;
      }
      it = await call("getItem", { id: listItem.id });
    }
    return /** @type {Item} */ (it);
  };

  useEffect(() => {
    if (isNew) {
      return;
    }
    panel.current?.focus();
    let cancelled = false;
    void loadItem().then(
      (it) => {
        if (!cancelled && it) {
          setItem(it);
        }
      },
      (e) => setError(errorText(e)),
    );
    return () => {
      cancelled = true;
    };
  }, [listItem.id]);

  useEffect(() => {
    if (item && !editing) {
      void afterPaint().then(() => mark("item-painted"));
    }
  }, [item]);

  useEffect(() => {
    props.onEditing(editing);
    // Runs after paint: if the name already has focus, typing may have started; leave it alone.
    const el = title.current;
    if (editing && isNew && el && document.activeElement !== el) {
      el.focus();
      el.select();
    }
  }, [editing]);

  /** @param {(d: Draft) => Draft} fn */
  const update = (fn) =>
    setDraft((/** @type {Draft | null} */ d) => (d ? { ...fn(d), changed: true } : d));
  /** @param {string} id @param {Partial<EditRow>} patch */
  const patchRow = (id, patch) =>
    update((d) => ({ ...d, rows: d.rows.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));

  const startEdit = () => {
    if (!item) {
      return;
    }
    if (!item.editHere) {
      openOldUi(`/edit-cipher?cipherId=${item.id}&type=${item.type}`, item.id);
      return;
    }
    setConfirmDelete(false);
    setDraft(makeDraft(item));
  };

  const cancel = () => {
    if (isNew) {
      onBack();
      return;
    }
    setDraft(null);
    panel.current?.focus();
  };

  const save = async () => {
    if (!item || !draft || busy) {
      return;
    }
    if (draft.name.trim() === "") {
      showToast("Name is required");
      title.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const r = await withReprompt(item, () => call("save", savePayload(item, draft)));
      if (r?.ok) {
        showToast("Saved");
        if (isNew) {
          await props.onSaved(r.id);
          return;
        }
        const fresh = await loadItem();
        if (fresh) {
          setItem(fresh);
        }
        setDraft(null);
        void props.onSaved(r.id);
      }
    } catch (e) {
      showToast(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!item) {
      return;
    }
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    try {
      const r = await withReprompt(item, () => call("delete", { id: item.id }));
      if (r?.ok) {
        await props.onDeleted();
      }
    } catch (e) {
      showToast(errorText(e));
    }
  };

  // Edit mode keys: Esc cancels (twice when there are changes), Cmd/Ctrl+Enter or +S saves.
  useLayoutEffect(() => {
    if (!editing) {
      return;
    }
    /** @param {KeyboardEvent} e */
    const onKey = (e) => {
      if (document.querySelector(".modal")) {
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (draft?.changed && Date.now() - escAt.current > 2000) {
          escAt.current = Date.now();
          showToast("Unsaved changes. Esc again to discard");
          return;
        }
        cancel();
      } else if ((e.metaKey || e.ctrlKey) && (e.key === "Enter" || e.code === "KeyS")) {
        e.preventDefault();
        e.stopImmediatePropagation();
        void save();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  /** Fetches a secret into the form (on focus or Show). @param {EditRow} r */
  const fetchSecret = async (r) => {
    if (!item?.id || r.value !== undefined || (!r.key && r.kind !== "field")) {
      return r.value;
    }
    const key = r.key ?? `field.${r.from}`;
    try {
      const res = await withReprompt(item, () => call("reveal", { id: item.id, key }));
      if (res) {
        setDraft((/** @type {Draft | null} */ d) =>
          d
            ? {
                ...d,
                rows: d.rows.map((/** @type {EditRow} */ x) =>
                  x.id === r.id && x.value === undefined ? { ...x, value: res.value } : x,
                ),
              }
            : d,
        );
        return res.value;
      }
    } catch (e) {
      showToast(errorText(e));
    }
    return undefined;
  };

  const generate = async (/** @type {EditRow} */ r) => {
    try {
      const res = await call("generatePassword");
      patchRow(r.id, { value: res.value, shown: true, dirty: true });
    } catch (e) {
      showToast(errorText(e));
    }
  };

  /** Inserts a missing standard field at its place among the standard rows. */
  const addStandard = (/** @type {{key: string, label: string, kind: string}} */ def) => {
    const defs = EDIT_FIELDS[listItem.type] ?? [];
    const order = defs.findIndex((x) => x.key === def.key);
    update((d) => {
      const at = d.rows.filter(
        (r) =>
          defs.findIndex((x) => x.key === r.id) >= 0 &&
          defs.findIndex((x) => x.key === r.id) < order,
      ).length;
      /** @type {EditRow} */
      const row =
        def.kind === "exp"
          ? { id: def.key, kind: "exp", label: def.label, month: "", year: "", dirty: true }
          : {
              id: def.key,
              kind: def.kind,
              key: def.key,
              label: def.label,
              value: "",
              secret: def.kind === "secret",
              shown: true,
              dirty: true,
            };
      const rows = [...d.rows];
      rows.splice(at, 0, row);
      return { ...d, rows };
    });
    focusRow(def.key);
  };

  const addRow = (/** @type {EditRow} */ row) => {
    update((d) => {
      const rows = [...d.rows];
      // Websites go after the last website (or the standard rows), fields at the end.
      let at = rows.length;
      if (row.kind === "uri") {
        at = rows.findIndex((r) => r.kind === "field");
        at = at < 0 ? rows.length : at;
      }
      rows.splice(at, 0, row);
      return { ...d, rows };
    });
    focusRow(row.id, row.kind === "field" ? "th" : "td");
  };

  const focusRow = (/** @type {string} */ id, cell = "td") => {
    void afterPaint().then(() => {
      /** @type {HTMLElement | null} */ (
        document.querySelector(`[data-row="${id}"] ${cell} .ed`)
      )?.focus();
    });
  };

  let uriIndex = 0;
  const shownRows = item?.fields && !editing;
  const missing = editing
    ? (EDIT_FIELDS[listItem.type] ?? []).filter(
        (def) => !draft.rows.some((/** @type {EditRow} */ r) => r.id === def.key),
      )
    : [];

  return html`
    <section ref=${panel} class="detail" tabindex="-1">
      <header class="detail-bar">
        <button
          class="back"
          title=${editing ? "Cancel (Esc)" : "Back (Esc)"}
          onClick=${editing ? cancel : onBack}
        >
          <${Icon} name="back" />
        </button>
        ${
          editing
            ? html`<input
                ref=${title}
                class="title title-ed"
                value=${draft.name}
                placeholder="Name"
                onInput=${(/** @type {any} */ e) => update((d) => ({ ...d, name: e.target.value }))}
              />`
            : html`<h1 class="title">${item?.name ?? listItem.name}</h1>`
        }
        ${!editing && canFill && html`<button class="fill" onClick=${() => onFill(listItem)}>Fill</button>`}
        ${
          editing
            ? html`<button
                class="bar-btn save"
                title="Save (⌘Enter)"
                disabled=${busy}
                onClick=${() => {
                  void save();
                }}
              >
                Save
              </button>`
            : item?.edit &&
              html`<button
                class="bar-btn"
                title=${item.editHere ? "Edit" : "Edit in the standard popup"}
                onClick=${startEdit}
              >
                Edit
              </button>`
        }
      </header>
      <div class="detail-body">
        ${error && html`<p class="status">Error: ${error}</p>`}
        ${
          shownRows &&
          html`
            <table class="fields">
              ${item.fields?.map(
                (/** @type {Field} */ f) =>
                  html`<${FieldRow}
                    key=${f.key}
                    f=${f}
                    item=${item}
                    onCopy=${onCopy}
                    withReprompt=${withReprompt}
                  />`,
              )}
            </table>
            ${
              item.notes &&
              html`<h2 class="notes-h">Notes</h2>
                <pre class="notes">${item.notes}</pre>`
            }
          `
        }
        ${
          editing &&
          html`
            <table class="fields editing">
              ${draft.rows.map((/** @type {EditRow} */ r) => {
                const label =
                  r.kind === "uri"
                    ? uriIndex++ === 0
                      ? "Website"
                      : "Website " + uriIndex
                    : r.label;
                return html`<${EditFieldRow}
                  key=${r.id}
                  r=${r}
                  label=${label}
                  onPatch=${(/** @type {Partial<EditRow>} */ patch) => patchRow(r.id, patch)}
                  onRemove=${() => update((d) => ({ ...d, rows: d.rows.filter((x) => x.id !== r.id) }))}
                  onFetch=${() => fetchSecret(r)}
                  onGenerate=${r.key === "login.password" ? () => generate(r) : null}
                />`;
              })}
            </table>
            ${
              draft.notes != null &&
              html`<h2 class="notes-h">Notes</h2>
                <${NotesInput}
                  value=${draft.notes}
                  onInput=${(/** @type {string} */ v) => update((d) => ({ ...d, notes: v }))}
                />`
            }
            <div class="add-bar">
              ${missing.map(
                (def) =>
                  html`<button class="link" onClick=${() => addStandard(def)}>
                    + ${def.label}
                  </button>`,
              )}
              ${
                listItem.type === TYPE.Login &&
                html`<button
                  class="link"
                  onClick=${() =>
                    addRow({
                      id: "uri." + Date.now(),
                      kind: "uri",
                      label: "",
                      value: "",
                      dirty: true,
                    })}
                >
                  + Website
                </button>`
              }
              <button
                class="link"
                onClick=${() =>
                  addRow({
                    id: "field." + Date.now(),
                    kind: "field",
                    label: "",
                    name: "",
                    fieldType: FIELD_TEXT,
                    value: "",
                    dirty: true,
                  })}
              >
                + Field
              </button>
              <button
                class="link"
                onClick=${() =>
                  addRow({
                    id: "field." + Date.now(),
                    kind: "field",
                    label: "",
                    name: "",
                    fieldType: FIELD_HIDDEN,
                    secret: true,
                    shown: true,
                    value: "",
                    dirty: true,
                  })}
              >
                + Hidden field
              </button>
              <button
                class="link"
                onClick=${() =>
                  addRow({
                    id: "field." + Date.now(),
                    kind: "field",
                    label: "",
                    name: "",
                    fieldType: FIELD_BOOLEAN,
                    value: "false",
                    dirty: true,
                  })}
              >
                + Checkbox
              </button>
              ${
                draft.notes == null &&
                html`<button class="link" onClick=${() => update((d) => ({ ...d, notes: "" }))}>
                  + Notes
                </button>`
              }
            </div>
            ${
              !isNew &&
              item?.canDelete &&
              html`<div class="delete-bar">
                <button
                  class="link danger"
                  onClick=${() => {
                    void remove();
                  }}
                >
                  ${confirmDelete ? "Click again to move to trash" : "Delete item"}
                </button>
              </div>`
            }
          `
        }
      </div>
    </section>
  `;
}

/**
 * One row in edit mode. Same cells as the view row; values become inputs in place.
 * @param {{r: EditRow, label: string, onPatch: (p: Partial<EditRow>) => void, onRemove: () => void,
 *   onFetch: () => Promise<string | undefined>, onGenerate: (() => Promise<void>) | null}} props
 */
function EditFieldRow({ r, label, onPatch, onRemove, onFetch, onGenerate }) {
  const set = (/** @type {Partial<EditRow>} */ p) => onPatch({ ...p, dirty: true });
  let value;
  if (r.hidden) {
    value = html`<span class="muted">Hidden by your organization</span>`;
  } else if (r.kind === "exp") {
    value = html`<span class="exp"
      ><input
        class="ed ed-mm"
        inputmode="numeric"
        placeholder="MM"
        value=${r.month}
        onInput=${(/** @type {any} */ e) => set({ month: e.target.value })} />
      /
      <input
        class="ed ed-yy"
        inputmode="numeric"
        placeholder="YYYY"
        value=${r.year}
        onInput=${(/** @type {any} */ e) => set({ year: e.target.value })}
    /></span>`;
  } else if (r.kind === "brand") {
    value = html`<select
      class="ed"
      value=${r.value ?? ""}
      onChange=${(/** @type {any} */ e) => set({ value: e.target.value })}
    >
      <option value="">—</option>
      ${CARD_BRANDS.map((b) => html`<option value=${b}>${b}</option>`)}
    </select>`;
  } else if (r.kind === "field" && r.fieldType === FIELD_BOOLEAN) {
    value = html`<input
      class="ed-check"
      type="checkbox"
      checked=${r.value === "true"}
      onChange=${(/** @type {any} */ e) => set({ value: e.target.checked ? "true" : "false" })}
    />`;
  } else {
    value = html`<input
      class=${"ed" + (r.secret && !r.shown ? " masked" : "")}
      type=${r.secret && !r.shown ? "password" : "text"}
      value=${r.value ?? ""}
      placeholder=${r.value === undefined ? "••••••••" : ""}
      autocomplete="off"
      spellcheck="false"
      onFocus=${() => {
        if (r.value === undefined) {
          void onFetch();
        }
      }}
      onInput=${(/** @type {any} */ e) => set({ value: e.target.value })}
    />`;
  }
  return html`
    <tr data-row=${r.id}>
      <th>
        ${
          r.kind === "field"
            ? html`<input
                class="ed"
                value=${r.name}
                placeholder="Name"
                onInput=${(/** @type {any} */ e) => set({ name: e.target.value })}
              />`
            : label
        }
      </th>
      <td class="val edit">${value}</td>
      <td class="acts">
        ${
          r.secret &&
          !r.hidden &&
          html`<button
            onClick=${async () => {
              if (!r.shown && r.value === undefined && (await onFetch()) === undefined) {
                return;
              }
              onPatch({ shown: !r.shown });
            }}
          >
            ${r.shown ? "Hide" : "Show"}
          </button>`
        }
        ${
          onGenerate &&
          !r.hidden &&
          html`<button
            title="Generate a password"
            onClick=${() => {
              void onGenerate();
            }}
          >
            Gen
          </button>`
        }
        ${
          (r.kind === "uri" || r.kind === "field") &&
          html`<button class="remove" title="Remove" onClick=${onRemove}>×</button>`
        }
      </td>
    </tr>
  `;
}

/**
 * Notes textarea that grows with its text, in the place of the notes block.
 * @param {{value: string, onInput: (v: string) => void}} props
 */
function NotesInput({ value, onInput }) {
  const ref = useRef(/** @type {HTMLTextAreaElement | null} */ (null));
  useEffect(() => {
    const el = ref.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = el.scrollHeight + 2 + "px";
    }
  }, [value]);
  return html`<textarea
    ref=${ref}
    class="notes notes-ed"
    rows="1"
    value=${value}
    onInput=${(/** @type {any} */ e) => onInput(e.target.value)}
  ></textarea>`;
}

/**
 * @param {{f: Field, item: Item, onCopy: (it: Item, key: string, label?: string) => void,
 *   withReprompt: (it: Item, fn: () => Promise<any>) => Promise<any>}} props
 */
function FieldRow({ f, item, onCopy, withReprompt }) {
  const [revealed, setRevealed] = useState(/** @type {string | null} */ (null));
  const toggle = async () => {
    if (revealed != null) {
      setRevealed(null);
      return;
    }
    try {
      const r = await withReprompt(item, () => call("reveal", { id: item.id, key: f.key }));
      if (r) {
        setRevealed(r.value);
      }
    } catch {
      // hidden or locked; nothing to show
    }
  };
  let value;
  if (f.hidden) {
    value = html`<span class="muted">Hidden by your organization</span>`;
  } else if (f.totp) {
    value = html`<${Totp} id=${item.id} />`;
  } else if (f.secret) {
    value = revealed ?? "••••••••";
  } else {
    value = f.value;
  }
  const masked = f.secret && !f.hidden && revealed == null;
  return html`
    <tr>
      <th>${f.label}</th>
      <td
        class=${"val" + (masked ? " masked" : "") + (f.hidden ? "" : " copyable")}
        title=${f.hidden ? "" : "Click to copy"}
        onClick=${() => {
          if (!f.hidden) {
            onCopy(item, f.key, f.label);
          }
        }}
      >
        ${value}
      </td>
      <td class="acts">
        ${
          f.secret &&
          !f.hidden &&
          html`<button
            onClick=${() => {
              void toggle();
            }}
          >
            ${revealed != null ? "Hide" : "Show"}
          </button>`
        }
        ${
          f.url &&
          f.value &&
          /^https?:\/\//i.test(f.value) &&
          html`<a href=${f.value} target="_blank" rel="noreferrer">Open</a>`
        }
      </td>
    </tr>
  `;
}

/** Live verification code with a countdown. @param {{id: string}} props */
function Totp({ id }) {
  const [code, setCode] = useState(/** @type {{code: string, remaining: number} | null} */ (null));
  useEffect(() => {
    let timer = 0;
    let stopped = false;
    const refresh = async () => {
      try {
        const r = await call("totp", { id });
        if (stopped) {
          return;
        }
        let remaining = r.remaining;
        setCode({ code: r.code, remaining });
        clearInterval(timer);
        timer = window.setInterval(() => {
          remaining -= 1;
          if (remaining <= 0) {
            clearInterval(timer);
            void refresh();
          } else {
            setCode({ code: r.code, remaining });
          }
        }, 1000);
      } catch {
        // locked or closed
      }
    };
    void refresh();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [id]);
  if (code == null) {
    return html`<span class="muted">…</span>`;
  }
  const c = code.code;
  return html`<span class="totp">${c.length === 6 ? c.slice(0, 3) + " " + c.slice(3) : c}</span>
    <span class="muted"> ${code.remaining}s</span>`;
}

/** @param {{name: string, itemId: string, onDone: (ok: boolean) => void}} props */
function Reprompt({ name, itemId, onDone }) {
  const [pw, setPw] = useState("");
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const [busy, setBusy] = useState(false);
  const input = useRef(/** @type {HTMLInputElement | null} */ (null));
  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    /** @param {KeyboardEvent} e */
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onDone(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  const submit = async (/** @type {Event} */ e) => {
    e.preventDefault();
    if (!pw) {
      return;
    }
    setBusy(true);
    const r = await call("reprompt", { itemId, password: pw }).catch(() => ({ ok: false }));
    setBusy(false);
    if (r.ok) {
      onDone(true);
    } else {
      setError("Invalid master password");
      setPw("");
      setTimeout(() => input.current?.focus(), 0);
    }
  };
  return html`
    <div class="modal-backdrop">
      <form class="modal" onSubmit=${submit}>
        <p class="modal-title">Master password re-prompt</p>
        <p class="muted">“${name}” is protected. Enter your master password to continue.</p>
        <input
          ref=${input}
          class="unlock-input"
          type="password"
          placeholder="Master password"
          value=${pw}
          disabled=${busy}
          onInput=${(/** @type {any} */ e) => setPw(e.target.value)}
        />
        ${error && html`<p class="error">${error}</p>`}
        <div class="modal-buttons">
          <button type="button" onClick=${() => onDone(false)}>Cancel</button>
          <button type="submit" class="primary" disabled=${busy || !pw}>Confirm</button>
        </div>
      </form>
    </div>
  `;
}

render(html`<${App} />`, /** @type {HTMLElement} */ (document.getElementById("app")));
mark("shell-rendered");
void afterPaint().then(() => mark("shell-painted"));
