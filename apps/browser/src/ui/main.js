// @ts-check
// bitwarden-compact fork: custom popup. Plain ES modules, no build step.
// Talks to `apps/browser/src/background/compact-ui.background.ts` through the port opened in boot.js.
import {
  Component,
  html,
  render,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "./vendor/standalone.module.js";

performance.mark("main");

/**
 * @typedef {{password: boolean, totp: boolean}} CopyFlags
 * @typedef {{id: string, name: string, subtitle: string, subtitleKey: string | null, type: number, icon: string | null, reprompt: boolean, copy: CopyFlags}} ListItem
 * @typedef {{host: string, url: string, canFill: boolean, matches: string[]}} Site
 * @typedef {{key: string, label: string, value: string | null, secret?: boolean, hidden?: boolean, url?: boolean, totp?: boolean}} Field
 * @typedef {{id: string, name: string, type: number, reprompt: boolean, fields?: Field[], notes?: string}} Item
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
  useEffect(() => {
    /** @param {KeyboardEvent} e */
    const onKey = (e) => {
      if (prompt != null || state.status !== "unlocked") {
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
    if (openId == null && prompt == null && state.status === "unlocked") {
      search.current?.focus();
    }
  }, [openId, prompt, state.status]);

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
        ${menu && html`<${Menu} unlocked=${unlocked} site=${site} onClose=${() => setMenu(false)} />`}
      </header>
      <main class="body" inert=${openId != null || prompt != null}>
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
        openItem &&
        html`<${Detail}
          listItem=${openItem}
          canFill=${canFill(openItem.id)}
          onBack=${() => setOpenId(null)}
          onFill=${fill}
          onCopy=${copy}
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

/** @param {{unlocked: boolean, site: Site | null, onClose: () => void}} props */
function Menu({ unlocked, site, onClose }) {
  const lock = async () => {
    onClose();
    await call("lock");
  };
  const newItem = "/add-cipher?type=1" + (site ? "&uri=" + encodeURIComponent(site.url) : "");
  return html`
    <div class="menu-backdrop" onClick=${onClose}></div>
    <div class="menu" role="menu">
      ${
        unlocked &&
        html`
          <button onClick=${() => openOldUi(newItem, "")}>New item</button>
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
            it.copy.password
              ? html`<button title="Copy password (⌘C)" onClick=${copyKey("login.password")}>
                  <${Icon} name="key" />
                </button>`
              : html`<span class="slot"></span>`
          }
          ${
            it.copy.totp
              ? html`<button title="Copy verification code (⌥⌘C)" onClick=${copyKey("login.totp")}>
                  <${Icon} name="clock" />
                </button>`
              : html`<span class="slot"></span>`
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
 * @param {{listItem: ListItem, canFill: boolean, onBack: () => void, onFill: (it: ListItem) => void,
 *   onCopy: (it: Item, key: string, label?: string) => void,
 *   askReprompt: (id: string, name: string) => Promise<boolean>,
 *   withReprompt: (it: Item, fn: () => Promise<any>) => Promise<any>}} props
 */
function Detail({ listItem, canFill, onBack, onFill, onCopy, askReprompt, withReprompt }) {
  const [item, setItem] = useState(/** @type {Item | null} */ (null));
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const back = useRef(/** @type {HTMLButtonElement | null} */ (null));

  useEffect(() => {
    back.current?.focus();
    let cancelled = false;
    const load = async () => {
      try {
        let it = await call("getItem", { id: listItem.id });
        if (it.reprompt) {
          if (!(await askReprompt(listItem.id, listItem.name))) {
            onBack();
            return;
          }
          it = await call("getItem", { id: listItem.id });
        }
        if (!cancelled) {
          setItem(it);
        }
      } catch (e) {
        setError(errorText(e));
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [listItem.id]);

  useEffect(() => {
    if (item) {
      void afterPaint().then(() => mark("item-painted"));
    }
  }, [item]);

  return html`
    <section class="detail">
      <header class="detail-bar">
        <button ref=${back} class="back" title="Back (Esc)" onClick=${onBack}>‹</button>
        <h1 class="title">${listItem.name}</h1>
        ${canFill && html`<button class="fill" onClick=${() => onFill(listItem)}>Fill</button>`}
        <button
          class="bar-btn"
          title="Edit in the standard popup"
          onClick=${() => openOldUi(`/edit-cipher?cipherId=${listItem.id}&type=${listItem.type}`, listItem.id)}
        >
          Edit
        </button>
      </header>
      <div class="detail-body">
        ${error && html`<p class="status">Error: ${error}</p>`}
        ${
          item?.fields &&
          html`
            <table class="fields">
              ${item.fields.map(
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
      </div>
    </section>
  `;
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
