"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function createChromeEnv(prefs = {}) {
  const filesWritten = [];
  const debugLogs = [];
  const timers = [];
  const intervals = [];
  const loadedScripts = [];

  const Zotero = {
    Prefs: {
      get(key) {
        return prefs[key];
      },
    },
    File: {
      putContentsAsync(filePath, content) {
        filesWritten.push({ filePath, content });
        return Promise.resolve();
      },
      pathToFile(filePath) {
        return {
          exists: () => true,
          lastModifiedTime: 12345,
          path: filePath,
        };
      },
      getContentsAsync() {
        return Promise.resolve("return 'pwned'");
      },
    },
    Reader: {
      _readers: [],
      _listeners: [],
      registerEventListener(type, fn, id) {
        this._listeners.push({ type, fn, id });
      },
      unregisterEventListener(type, fn) {
        this._listeners = this._listeners.filter((l) => !(l.type === type && l.fn === fn));
      },
    },
    debug(msg) {
      debugLogs.push(msg);
    },
    getMainWindow() {
      return {};
    },
  };

  const sandbox = {
    Zotero,
    APP_SHUTDOWN: 2,
    Services: {
      scriptloader: {
        loadSubScript(uri, targetObj) {
          loadedScripts.push({ uri, targetObj });
          if (uri.endsWith("content/main.js")) {
            const code = fs.readFileSync(path.join(ROOT, "content/main.js"), "utf8");
            vm.runInNewContext(code, sandbox, { filename: "content/main.js" });
          }
        },
      },
    },
    setTimeout(fn, ms) {
      const id = { fn, ms, cleared: false };
      timers.push(id);
      return id;
    },
    clearTimeout(id) {
      if (id) id.cleared = true;
    },
    setInterval(fn, ms) {
      const id = { fn, ms, cleared: false };
      intervals.push(id);
      return id;
    },
    clearInterval(id) {
      if (id) id.cleared = true;
    },
    Date,
    Promise,
    Set,
    WeakSet,
    Map,
    JSON,
    String,
    Number,
    Math,
    Array,
    Object,
    Error,
  };

  const bootCode = fs.readFileSync(path.join(ROOT, "bootstrap.js"), "utf8");
  vm.runInNewContext(bootCode, sandbox, { filename: "bootstrap.js" });

  return { sandbox, Zotero, filesWritten, debugLogs, timers, intervals, loadedScripts };
}

test("Task 01: dev mode is disabled by default, writes no /tmp files, and has no /tmp command watcher", async () => {
  const env = createChromeEnv({}); // no prefs set
  await env.sandbox.startup(
    { id: "figure-pin@limbo.local", version: "0.1.20", rootURI: "jar:fake!/" },
    1
  );

  const FP = env.Zotero.FigurePin;
  assert.ok(FP, "Zotero.FigurePin should be defined");
  assert.equal(FP.devOn(), false, "devOn() must default to false when pref is unset");
  assert.equal(typeof FP._setupDevWatch, "undefined", "_setupDevWatch (/tmp code execution) must be removed");
  assert.equal(env.filesWritten.length, 0, "must not write /tmp files when dev mode is off");

  // Attaching a reader should pass dev: false in __figurepin_config
  const readerWin = {};
  const fakeReader = {
    type: "pdf",
    tabID: "tab-1",
    _iframeWindow: { wrappedJSObject: readerWin },
  };
  FP.attach(fakeReader);
  assert.equal(readerWin.__figurepin_config.dev, false, "attached reader config must have dev: false by default");
});
