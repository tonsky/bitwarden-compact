// @ts-check
// bitwarden-dense fork: custom popup. Plain ES modules, no build step.
import { html, render, useState, useEffect, useMemo, useRef } from "./vendor/standalone.module.js";

performance.mark("main");

/** @typedef {{id: string, name: string, subtitle: string, type: number, icon: string | null}} ListItem */
/** @typedef {{label: string, value: string, secret?: boolean, url?: boolean}} Field */
/** @typedef {{id: string, name: string, type: number, fields: Field[], notes: string}} Item */

const OLD_POPUP = "../popup/index.html?uilocation=popup";
const params = new URLSearchParams(location.search);
// ?cv=0 turns off content-visibility on rows (for measuring).
if (params.get("cv") === "0") {
  document.documentElement.classList.add("no-cv");
}

/** @type {Record<number, string>} */
const TYPE_GLYPH = { 1: "L", 2: "N", 3: "C", 4: "I", 5: "K", 6: "B", 7: "P", 8: "D" };

/** @param {string} command @param {object} [extra] */
async function send(command, extra = {}) {
  const r = await chrome.runtime.sendMessage({ command: "denseUi." + command, ...extra });
  if (r == null) {
    throw new Error("no response from background");
  }
  if (r.error) {
    throw new Error(r.error);
  }
  return r;
}

/** Resolves after the next frame has been painted. */
const afterPaint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

/** Timings read by the measurement harness. @type {any} */
const perf = { marks: {} };
const win = /** @type {any} */ (window);
win.__perf = perf;
/** @param {string} name */
function mark(name) {
  performance.mark(name);
  perf.marks[name] = Math.round(performance.now() * 10) / 10;
}

/** @param {string} text */
async function copy(text) {
  await navigator.clipboard.writeText(text);
}

function App() {
  const [state, setState] = useState(/** @type {any} */ ({ status: "loading" }));
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState(/** @type {string | null} */ (null));

  useEffect(() => {
    const req = win.__vault ?? send("getVault");
    req.then(
      (/** @type {any} */ r) => {
        if (r?.error) {
          throw new Error(r.error);
        }
        const { result, ...meta } = r;
        perf.vault = { ...meta, timing: result.timing, count: result.items?.length };
        setState(r.result);
      },
      (/** @type {any} */ e) => setState({ status: "error", message: String(e?.message ?? e) }),
    );
  }, []);

  useEffect(() => {
    if (state.status === "unlocked") {
      mark("list-rendered");
      void afterPaint().then(() => mark("list-painted"));
    }
  }, [state]);

  /** @type {ListItem[]} */
  const items = state.items ?? [];
  const index = useMemo(
    () => items.map((it) => (it.name + "\n" + it.subtitle).toLowerCase()),
    [items],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return items;
    }
    return items.filter((_, i) => index[i].includes(q));
  }, [items, index, query]);

  const openItem = openId ? items.find((it) => it.id === openId) : null;

  return html`
    <div class="app">
      <header class="bar">
        <input
          class="search"
          type="search"
          placeholder="Search vault"
          autofocus
          value=${query}
          disabled=${openId != null}
          onInput=${(/** @type {any} */ e) => setQuery(e.target.value)}
          onKeyDown=${(/** @type {KeyboardEvent} */ e) => {
            if (e.key === "Enter" && filtered[0]) {
              setOpenId(filtered[0].id);
            }
          }}
        />
        <a class="bar-link" href=${OLD_POPUP} title="Open the standard Bitwarden popup">Old UI</a>
      </header>
      <main class="body" inert=${openId != null}>
        ${
          state.status === "unlocked"
            ? html`<${List} items=${filtered} onOpen=${setOpenId} />`
            : html`<${Status} state=${state} />`
        }
      </main>
      ${openItem && html`<${Detail} listItem=${openItem} onBack=${() => setOpenId(null)} />`}
    </div>
  `;
}

/** @param {{state: any}} props */
function Status({ state }) {
  const text = /** @type {Record<string, string>} */ ({
    loading: "Loading…",
    locked: "Vault is locked.",
    loggedOut: "Not logged in.",
    error: "Error: " + state.message,
  })[state.status];
  return html`
    <div class="status">
      <p>${text}</p>
      ${state.status !== "loading" && html`<p><a href=${OLD_POPUP}>Open the standard popup</a></p>`}
    </div>
  `;
}

/** @param {{items: ListItem[], onOpen: (id: string) => void}} props */
function List({ items, onOpen }) {
  if (items.length === 0) {
    return html`<div class="status"><p>No items</p></div>`;
  }
  return html`
    <ul class="list">
      ${items.map((it) => html`<${Row} key=${it.id} it=${it} onOpen=${onOpen} />`)}
    </ul>
  `;
}

/** @param {{it: ListItem, onOpen: (id: string) => void}} props */
function Row({ it, onOpen }) {
  return html`
    <li class="row" onClick=${() => onOpen(it.id)}>
      ${
        it.icon
          ? html`<img class="icon" src=${it.icon} loading="lazy" decoding="async" alt="" />`
          : html`<span class="icon glyph">${TYPE_GLYPH[it.type] ?? "?"}</span>`
      }
      <span class="name">${it.name}</span>
      <span class="sub">${it.subtitle}</span>
    </li>
  `;
}

/** @param {{listItem: ListItem, onBack: () => void}} props */
function Detail({ listItem, onBack }) {
  const [item, setItem] = useState(/** @type {Item | null} */ (null));
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const back = useRef(/** @type {HTMLButtonElement | null} */ (null));

  useEffect(() => {
    back.current?.focus();
    send("getItem", { id: listItem.id }).then(
      (r) => {
        perf.item = { swMs: r.swMs, timing: r.result.timing };
        setItem(r.result.item);
      },
      (e) => setError(String(e.message)),
    );
    /** @param {KeyboardEvent} e */
    const onKey = (e) => e.key === "Escape" && (e.preventDefault(), onBack());
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [listItem.id]);

  useEffect(() => {
    if (item) {
      void afterPaint().then(() => mark("item-painted"));
    }
  }, [item]);

  return html`
    <section class="detail">
      <header class="detail-bar">
        <button ref=${back} class="back" onClick=${onBack}>‹ Back</button>
        <h1 class="title">${listItem.name}</h1>
      </header>
      <div class="detail-body">
        ${error && html`<p class="status">Error: ${error}</p>`}
        ${
          item &&
          html`
            <table class="fields">
              ${item.fields.map((/** @type {Field} */ f) => html`<${FieldRow} key=${f.label} f=${f} />`)}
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

/** @param {{f: Field}} props */
function FieldRow({ f }) {
  const [shown, setShown] = useState(!f.secret);
  return html`
    <tr>
      <th>${f.label}</th>
      <td
        class=${"val" + (shown ? "" : " masked")}
        title="Click to copy"
        onClick=${() => {
          void copy(f.value);
        }}
      >
        ${shown ? f.value : "••••••••"}
      </td>
      <td class="acts">
        ${f.secret && html`<button onClick=${() => setShown(!shown)}>${shown ? "Hide" : "Show"}</button>`}
        ${f.url && /^https?:\/\//i.test(f.value) && html`<a href=${f.value} target="_blank" rel="noreferrer">Open</a>`}
      </td>
    </tr>
  `;
}

render(html`<${App} />`, /** @type {HTMLElement} */ (document.getElementById("app")));
mark("shell-rendered");
void afterPaint().then(() => mark("shell-painted"));
