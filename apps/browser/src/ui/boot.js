// @ts-check
// Starts the vault request before the UI modules are fetched and parsed.
performance.mark("boot");
/** @type {any} */ (window).__vault = chrome.runtime
  .sendMessage({ command: "denseUi.getVault" })
  .then((r) => (performance.mark("vault-received"), r));
