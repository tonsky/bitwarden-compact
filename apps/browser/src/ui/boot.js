// @ts-check
// Connects to the background and sends the first requests before the UI modules are fetched and
// parsed. Classic script, so it runs before the module graph.
performance.mark("boot");
(() => {
  const debug = new URLSearchParams(location.search).has("debug");
  /** @type {Map<number, {resolve: (v: any) => void, reject: (e: Error) => void}>} */
  const pending = new Map();
  /** @type {Set<(event: string) => void>} */
  const listeners = new Set();
  let nextId = 1;
  /** @type {chrome.runtime.Port | null} */
  let port = null;

  function connect() {
    const p = chrome.runtime.connect({ name: "compactUi" });
    p.onMessage.addListener((msg) => {
      if (msg.event) {
        listeners.forEach((l) => l(msg.event));
        return;
      }
      const req = pending.get(msg.rid);
      if (req == null) {
        return;
      }
      pending.delete(msg.rid);
      if (msg.error != null) {
        req.reject(new Error(msg.error));
      } else {
        req.resolve(msg);
      }
    });
    p.onDisconnect.addListener(() => {
      port = null;
      pending.forEach((req) => req.reject(new Error("Background disconnected")));
      pending.clear();
    });
    return p;
  }

  /**
   * Sends a request; resolves with `{ result, debug? }`.
   * @param {string} command
   * @param {object} [args]
   * @returns {Promise<any>}
   */
  function request(command, args = {}) {
    return new Promise((resolve, reject) => {
      if (port == null) {
        port = connect();
        if (command !== "hello") {
          port.postMessage({ rid: nextId++, command: "hello", debug });
        }
      }
      const rid = nextId++;
      pending.set(rid, { resolve, reject });
      port.postMessage({ ...args, rid, command });
    });
  }

  const w = /** @type {any} */ (window);
  w.__api = { request, on: (/** @type {any} */ l) => listeners.add(l), debug };
  w.__hello = request("hello", { debug });
  w.__vault = request("getVault").then(
    (r) => (performance.mark("vault-received"), r),
    (e) => ({ error: e.message }),
  );
})();
