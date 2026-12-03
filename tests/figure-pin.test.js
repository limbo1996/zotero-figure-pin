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

function createMockEventTarget() {
  const listeners = [];
  return {
    listeners,
    addEventListener(type, fn, opts) {
      const capture = typeof opts === "boolean" ? opts : !!(opts && opts.capture);
      const signal = opts && typeof opts === "object" ? opts.signal : null;
      if (signal && signal.aborted) return;
      const entry = { type, fn, capture };
      listeners.push(entry);
      if (signal) {
        signal.addEventListener("abort", () => {
          const idx = listeners.indexOf(entry);
          if (idx !== -1) listeners.splice(idx, 1);
        });
      }
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === "boolean" ? opts : !!(opts && opts.capture);
      const idx = listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture);
      if (idx !== -1) listeners.splice(idx, 1);
    },
    dispatchEvent(ev) {
      for (const l of [...listeners]) {
        if (l.type === ev.type) l.fn(ev);
      }
    },
  };
}

function createReaderEnv(overrides = {}) {
  const docTarget = createMockEventTarget();
  const viewDocTarget = createMockEventTarget();
  const elements = new Map();
  const bodyChildren = [];
  const headChildren = [];

  function makeEl(tag) {
    const t = createMockEventTarget();
    const children = [];
    const attrs = new Map();
    let html = "";
    const el = {
      tagName: tag.toUpperCase(),
      id: "",
      className: "",
      title: "",
      textContent: "",
      src: "",
      style: {},
      dataset: {},
      isConnected: false,
      children,
      get innerHTML() {
        return html;
      },
      set innerHTML(val) {
        html = String(val);
        children.length = 0;
        // Minimal parser for panel template elements with class attributes
        const stack = [el];
        const tokenRe = /<\/([a-zA-Z0-9]+)>|<([a-zA-Z0-9]+)([^>]*?)(\/?)>/g;
        let m;
        while ((m = tokenRe.exec(html))) {
          if (m[1]) {
            if (stack.length > 1) stack.pop();
          } else {
            const child = makeEl(m[2]);
            const cls = m[3].match(/class="([^"]+)"/);
            if (cls) child.className = cls[1];
            const ttl = m[3].match(/title="([^"]+)"/);
            if (ttl) child.title = ttl[1];
            stack[stack.length - 1].append(child);
            const selfClose = m[4] === "/" || m[2].toLowerCase() === "img" || m[2].toLowerCase() === "path" || m[2].toLowerCase() === "rect";
            if (!selfClose) stack.push(child);
          }
        }
      },
      append(child) {
        child.isConnected = true;
        child.parentNode = el;
        children.push(child);
        if (child.id) elements.set(child.id, child);
      },
      remove() {
        el.isConnected = false;
        if (el.id && elements.get(el.id) === el) elements.delete(el.id);
        if (el.parentNode) {
          const idx = el.parentNode.children.indexOf(el);
          if (idx !== -1) el.parentNode.children.splice(idx, 1);
        }
      },
      setAttribute(k, v) {
        attrs.set(k, v);
      },
      getAttribute(k) {
        return attrs.get(k);
      },
      querySelector(sel) {
        for (const c of children) {
          if (sel.startsWith(".") && (c.className || "").split(/\s+/).includes(sel.slice(1))) return c;
          const sub = c.querySelector && c.querySelector(sel);
          if (sub) return sub;
        }
        return null;
      },
      addEventListener: t.addEventListener,
      removeEventListener: t.removeEventListener,
      dispatchEvent: t.dispatchEvent,
    };
    return el;
  }

  const splitView = makeEl("div");
  splitView.id = "split-view";
  elements.set("split-view", splitView);

  const doc = {
    documentElement: { clientWidth: 1200, clientHeight: 800 },
    defaultView: createMockEventTarget(),
    head: {
      children: headChildren,
      append(el) {
        el.isConnected = true;
        el.parentNode = doc.head;
        headChildren.push(el);
        if (el.id) elements.set(el.id, el);
      },
    },
    body: {
      children: bodyChildren,
      append(el) {
        el.isConnected = true;
        el.parentNode = doc.body;
        bodyChildren.push(el);
        if (el.id) elements.set(el.id, el);
      },
    },
    createElement: makeEl,
    createElementNS: (_ns, tag) => makeEl(tag),
    getElementById(id) {
      return elements.get(id) || null;
    },
    querySelector(sel) {
      for (const c of [...headChildren, ...bodyChildren]) {
        if (sel.startsWith(".") && (c.className || "").split(/\s+/).includes(sel.slice(1))) return c;
        const sub = c.querySelector && c.querySelector(sel);
        if (sub) return sub;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      for (const c of [...headChildren, ...bodyChildren]) {
        if (sel.startsWith(".") && (c.className || "").split(/\s+/).includes(sel.slice(1))) out.push(c);
      }
      return out;
    },
    addEventListener: docTarget.addEventListener,
    removeEventListener: docTarget.removeEventListener,
    dispatchEvent: docTarget.dispatchEvent,
    _listeners: docTarget.listeners,
  };

  const viewDoc = {
    createElement: makeEl,
    querySelector: () => null,
    addEventListener: viewDocTarget.addEventListener,
    removeEventListener: viewDocTarget.removeEventListener,
    dispatchEvent: viewDocTarget.dispatchEvent,
    _listeners: viewDocTarget.listeners,
  };

  const pdfViewer = {
    currentPageNumber: 1,
    scrollPageIntoViewCalls: [],
    scrollPageIntoView(args) {
      this.scrollPageIntoViewCalls.push(args);
    },
  };

  const viewWin = {
    document: viewDoc,
    PDFViewerApplication: overrides.pdfApp || {
      pdfDocument: overrides.pdfDocument || null,
      pdfViewer,
    },
    getSelection: overrides.getSelection || (() => ({ isCollapsed: true, toString: () => "" })),
    MouseEvent: class {
      constructor(type, init) {
        Object.assign(this, { type }, init);
      }
    },
  };

  const view = {
    type: "pdf",
    _iframeWindow: viewWin,
  };

  const readerObj = {
    initializedPromise: Promise.resolve(),
    _views: [view],
    navigateCalls: [],
    navigate(dest) {
      this.navigateCalls.push(dest);
    },
  };

  const timers = [];
  const intervals = [];
  const win = {
    _reader: readerObj,
    document: doc,
    __figurepin_config: { dev: false },
    AbortController,
    WeakSet,
    Set,
    Map,
    Promise,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Error,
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
    addEventListener: doc.defaultView.addEventListener,
    removeEventListener: doc.defaultView.removeEventListener,
    dispatchEvent: doc.defaultView.dispatchEvent,
    _listeners: doc.defaultView.listeners,
  };
  win.window = win;
  doc.defaultView = win;

  const readerCode = fs.readFileSync(path.join(ROOT, "content/reader.js"), "utf8");
  vm.runInNewContext(readerCode, win, { filename: "content/reader.js" });

  return { win, doc, viewDoc, view, viewWin, readerObj, pdfViewer, timers, intervals, makeEl };
}

test("Task 02: shutdown unwraps Xray, removes toolbar button, uses WeakSet, and destroy aborts all listeners", async () => {
  const env = createChromeEnv({});
  await env.sandbox.startup(
    { id: "figure-pin@limbo.local", version: "0.1.20", rootURI: "jar:fake!/" },
    1
  );
  const FP = env.Zotero.FigurePin;
  assert.ok(FP.readers instanceof WeakSet, "FP.readers must be a WeakSet to avoid retaining closed tabs");

  const rEnv = createReaderEnv();
  // Wait for async init() inside reader.js
  await new Promise((r) => setImmediate(r));

  assert.ok(rEnv.viewDoc._listeners.length >= 3, "viewDoc should have pointer/click listeners before destroy");
  assert.ok(rEnv.doc._listeners.length >= 1, "reader doc should have keydown listener before destroy");

  // Add a toolbar button into reader doc as _onRenderToolbar would
  const toggleBtn = rEnv.makeEl("button");
  toggleBtn.className = "toolbar-button figurepin-toggle";
  rEnv.doc.body.append(toggleBtn);
  assert.ok(rEnv.doc.querySelector(".figurepin-toggle"), "toolbar button exists before shutdown");

  // Simulate Firefox Xray wrapper: __figurePin is ONLY on wrappedJSObject, NOT on outer _iframeWindow
  const xrayWrappedWin = {
    document: rEnv.doc,
    wrappedJSObject: rEnv.win,
  };
  const fakeReader = {
    type: "pdf",
    tabID: "tab-xray",
    _iframeWindow: xrayWrappedWin,
  };
  env.Zotero.Reader._readers.push(fakeReader);

  FP.shutdown();

  assert.equal(rEnv.win.__figurePin, undefined, "destroy() must be invoked via wrappedJSObject on shutdown");
  assert.equal(rEnv.viewDoc._listeners.length, 0, "all viewDoc listeners must be removed on destroy");
  assert.equal(rEnv.doc._listeners.length, 0, "all reader doc listeners must be removed on destroy");
  assert.equal(rEnv.doc.querySelector(".figurepin-toggle"), null, "toolbar button must be removed on shutdown");
});

test("Task 03: session-restored reader gets toolbar button via attach() even without renderToolbar event", async () => {
  const env = createChromeEnv({});
  await env.sandbox.startup(
    { id: "figure-pin@limbo.local", version: "0.1.20", rootURI: "jar:fake!/" },
    1
  );
  const FP = env.Zotero.FigurePin;

  const rEnv = createReaderEnv();
  await new Promise((r) => setImmediate(r));

  // Simulate Zotero's #reader-ui .toolbar mounted after initial script injection
  const fakeReader = {
    type: "pdf",
    tabID: "restored-tab-1",
    _iframeWindow: {
      document: rEnv.doc,
      wrappedJSObject: rEnv.win,
    },
  };

  // First attach when toolbar does not exist yet
  FP.attach(fakeReader);
  assert.equal(rEnv.doc.querySelector(".figurepin-toggle"), null);

  // Toolbar mounts shortly after session restore; subsequent attach() sweep must add button
  const toolbar = rEnv.makeEl("div");
  toolbar.className = "toolbar";
  rEnv.doc.body.append(toolbar);

  FP.attach(fakeReader);
  const btn = rEnv.doc.querySelector(".figurepin-toggle");
  assert.ok(btn, "session-restored reader must receive .figurepin-toggle button once .toolbar is present");
});

test("Task 04: rapid consecutive pins on the same page keep the latest figure instead of slow earlier render", async () => {
  const rEnv = createReaderEnv();
  await new Promise((r) => setImmediate(r));
  const fp = rEnv.win.__figurePin;

  let resolveFirst;
  let callCount = 0;
  fp.renderRegion = () => {
    callCount++;
    if (callCount === 1) {
      return new Promise((res) => {
        resolveFirst = res;
      });
    }
    return Promise.resolve("data:image/png;base64,SECOND_FAST");
  };

  const p1 = fp.pin(2, { x0: 10, y0: 10, x1: 200, y1: 200 }, { label: "Fig. 1", title: "First.", text: "First.", pageIndex: 2 });
  const p2 = fp.pin(2, { x0: 10, y0: 300, x1: 200, y1: 450 }, { label: "Fig. 2", title: "Second.", text: "Second.", pageIndex: 2 });

  await p2;
  assert.equal(fp.panel.querySelector(".fp-img").src, "data:image/png;base64,SECOND_FAST");
  assert.equal(fp.panel.querySelector(".fp-badge").textContent, "Fig. 2");

  // Now the slow first render resolves on the SAME pageIndex=2
  resolveFirst("data:image/png;base64,FIRST_SLOW");
  await p1;

  assert.equal(
    fp.panel.querySelector(".fp-img").src,
    "data:image/png;base64,SECOND_FAST",
    "stale render from same page must not overwrite newer pinned figure"
  );
  assert.equal(fp.panel.querySelector(".fp-badge").textContent, "Fig. 2");
});



