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

test("Task 05: renderCache (max 8) and pageCache (max 30) enforce LRU limits and zero out temporary canvases", async () => {
  const createdCanvases = [];
  const pdfDocument = {
    numPages: 40,
    async getPage() {
      return {
        getViewport({ scale }) {
          return {
            width: 600 * scale,
            height: 800 * scale,
            convertToViewportPoint(x, y) {
              return [x * scale, (800 - y) * scale];
            },
          };
        },
        async getTextContent() {
          return {
            items: [
              { str: "Body text line here", width: 300, height: 10, transform: [10, 0, 0, 10, 72, 700] },
            ],
          };
        },
        render() {
          return { promise: Promise.resolve() };
        },
      };
    },
  };

  const rEnv = createReaderEnv({ pdfDocument });
  await new Promise((r) => setImmediate(r));
  const fp = rEnv.win.__figurePin;

  // Hook viewDoc.createElement('canvas') to inspect canvas lifecycle
  const origCreate = rEnv.viewDoc.createElement;
  rEnv.viewDoc.createElement = (tag) => {
    if (tag === "canvas") {
      const c = {
        width: 0,
        height: 0,
        getContext() {
          return {
            fillStyle: "",
            fillRect() {},
            drawImage() {},
            getImageData(_x, _y, w, h) {
              // Non-white pixel block in center
              const data = new Uint8ClampedArray(w * h * 4).fill(255);
              if (w > 20 && h > 20) {
                for (let py = 5; py < Math.min(h - 5, 50); py++) {
                  for (let px = 5; px < Math.min(w - 5, 80); px++) {
                    const idx = (py * w + px) * 4;
                    data[idx] = 20;
                    data[idx + 1] = 20;
                    data[idx + 2] = 20;
                  }
                }
              }
              return { data };
            },
          };
        },
        toDataURL() {
          return "data:image/png;base64,MOCK_" + createdCanvases.length;
        },
      };
      createdCanvases.push(c);
      return c;
    }
    return origCreate(tag);
  };

  // Analyze 35 pages -> pageCache must cap at 30
  for (let i = 0; i < 35; i++) {
    await fp.analyze(i);
  }
  assert.equal(fp.pageCache.size, 30, "pageCache must cap at 30 entries");
  assert.equal(fp.pageCache.has(0), false, "oldest page should be evicted");
  assert.equal(fp.pageCache.has(34), true, "newest page should be kept");

  // Render 10 distinct regions -> renderCache must cap at 8, with LRU promotion on hit
  await fp.renderRegion(0, { x0: 50, y0: 100, x1: 250, y1: 300 }); // key 0
  for (let i = 1; i <= 7; i++) {
    await fp.renderRegion(i, { x0: 50, y0: 100, x1: 250, y1: 300 });
  }
  // Touch key 0 so it becomes MRU, then add 2 more (8 and 9) -> key 1 & 2 evicted, key 0 survives!
  await fp.renderRegion(0, { x0: 50, y0: 100, x1: 250, y1: 300 });
  await fp.renderRegion(8, { x0: 50, y0: 100, x1: 250, y1: 300 });
  await fp.renderRegion(9, { x0: 50, y0: 100, x1: 250, y1: 300 });

  assert.equal(fp.renderCache.size, 8, "renderCache must cap at 8 entries");
  assert.equal(fp.renderCache.has("0:50:100:250:300"), true, "recently accessed key 0 should survive LRU eviction");
  assert.equal(fp.renderCache.has("1:50:100:250:300"), false, "least recently used key 1 should be evicted");

  assert.ok(createdCanvases.length > 0, "offscreen canvases were created");
  for (const c of createdCanvases) {
    assert.equal(c.width, 0, "temporary canvas width must be zeroed after renderRegion");
    assert.equal(c.height, 0, "temporary canvas height must be zeroed after renderRegion");
  }
});

test("Task 06: ignores clicks on links, active selections, section headings, and blank whitespace crops", async () => {
  let selectionText = "";
  const pdfDocument = {
    numPages: 1,
    async getPage() {
      return {
        getViewport({ scale }) {
          return {
            width: 600 * scale,
            height: 800 * scale,
            convertToViewportPoint(x, y) {
              return [x * scale, (800 - y) * scale];
            },
          };
        },
        async getTextContent() {
          return {
            items: [
              // Large section heading at y=680 (fs=16 vs bodyFs=10)
              { str: "1. Introduction", width: 140, height: 16, transform: [16, 0, 0, 16, 72, 680] },
              // Body paragraph lines establishing contentX0=72..contentX1=528 and bodyFs=10
              { str: "Body line one that spans across the column width nicely.", width: 456, height: 10, transform: [10, 0, 0, 10, 72, 620] },
              { str: "Body line two that spans across the column width nicely.", width: 456, height: 10, transform: [10, 0, 0, 10, 72, 606] },
              { str: "Body line three that spans across the column width nicely.", width: 456, height: 10, transform: [10, 0, 0, 10, 72, 200] },
              { str: "Body line four that spans across the column width nicely.", width: 456, height: 10, transform: [10, 0, 0, 10, 72, 186] },
            ],
          };
        },
        render() {
          return { promise: Promise.resolve() };
        },
      };
    },
  };

  const rEnv = createReaderEnv({
    pdfDocument,
    getSelection: () => ({
      isCollapsed: selectionText.length === 0,
      toString: () => selectionText,
    }),
  });
  await new Promise((r) => setImmediate(r));
  const fp = rEnv.win.__figurePin;

  // Mock page element & canvas for click coordinate mapping (1:1 scale 600x800)
  const canvasEl = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 800 }),
  };
  const pageEl = {
    dataset: { pageNumber: "1" },
    querySelector: (sel) => (sel.includes("canvas") ? canvasEl : null),
  };

  let pinCalled = 0;
  const origPin = fp.pin.bind(fp);
  fp.pin = async (...args) => {
    pinCalled++;
    return origPin(...args);
  };

  // 1) Click on a PDF link annotation -> must bail
  await fp.onClick(rEnv.view, {
    button: 0,
    defaultPrevented: false,
    clientX: 300,
    clientY: 400,
    target: {
      closest(sel) {
        if (sel === ".page") return pageEl;
        if (sel.includes("linkAnnotation") || sel.includes("a")) return {};
        return null;
      },
    },
  });
  assert.equal(pinCalled, 0, "clicking a link annotation must not trigger pin");

  // 2) Click while clearing a non-empty text selection -> must bail
  selectionText = "selected sentence";
  await fp.onClick(rEnv.view, {
    button: 0,
    defaultPrevented: false,
    clientX: 300,
    clientY: 400,
    target: {
      closest(sel) {
        if (sel === ".page") return pageEl;
        return null;
      },
    },
  });
  assert.equal(pinCalled, 0, "clicking to clear active text selection must not trigger pin");
  selectionText = "";

  // 3) Click on a large section heading in textLayer (y=684 in PDF -> clientY = 800 - 684 = 116, x=120) -> must bail
  await fp.onClick(rEnv.view, {
    button: 0,
    defaultPrevented: false,
    clientX: 120,
    clientY: 116,
    target: {
      closest(sel) {
        if (sel === ".page") return pageEl;
        if (sel === ".textLayer") return {};
        return null;
      },
    },
  });
  assert.equal(pinCalled, 0, "clicking a large section heading must not trigger pin");

  // 4) Blank / pure-white region in renderRegion -> returns null and does NOT open panel
  rEnv.viewDoc.createElement = (tag) => {
    if (tag === "canvas") {
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          fillStyle: "",
          fillRect() {},
          drawImage() {},
          // Pure white pixels everywhere
          getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
        }),
        toDataURL: () => "data:image/png;base64,BLANK",
      };
    }
    return rEnv.makeEl(tag);
  };

  const blankUrl = await fp.renderRegion(0, { x0: 100, y0: 300, x1: 400, y1: 500 });
  assert.equal(blankUrl, null, "pure-white crop must return null");

  await origPin(0, { x0: 100, y0: 300, x1: 400, y1: 500 }, null);
  assert.equal(fp.panel, null, "pin() must not open panel when crop is blank/null");
});

test("Task 07: analyze() filters 90-degree rotated arXiv watermarks and header/footer lines from content bounds", async () => {
  const pdfDocument = {
    numPages: 1,
    async getPage() {
      return {
        getViewport({ scale }) {
          return { width: 600 * scale, height: 800 * scale };
        },
        async getTextContent() {
          return {
            items: [
              // 90-deg rotated arXiv stamp at far left margin x=16: transform = [0, 20, -20, 0, 16, 250]
              { str: "arXiv:2501.00001v1 [cs.CV] 1 Jan 2025", width: 320, height: 20, transform: [0, 20, -20, 0, 16, 250] },
              // Wide running header at top margin y=768 (above 0.93 * 800 = 744)
              { str: "JOURNAL OF MACHINE LEARNING RESEARCH", width: 540, height: 8, transform: [8, 0, 0, 8, 30, 768] },
              // Footer page number at bottom margin y=24 (below 0.06 * 800 = 48)
              { str: "42", width: 14, height: 9, transform: [9, 0, 0, 9, 565, 24] },
              // Actual body lines inside x=72..528
              { str: "Main body paragraph line one", width: 456, height: 10, transform: [10, 0, 0, 10, 72, 680] },
              { str: "Main body paragraph line two", width: 456, height: 10, transform: [10, 0, 0, 10, 72, 666] },
            ],
          };
        },
      };
    },
  };

  const rEnv = createReaderEnv({ pdfDocument });
  await new Promise((r) => setImmediate(r));
  const fp = rEnv.win.__figurePin;

  const page = await fp.analyze(0);
  assert.equal(page.contentX0, 72, "rotated watermark and wide header must not pull contentX0 into margin");
  assert.equal(page.contentX1, 528, "footer/header in margin must not pull contentX1 into right margin");
  assert.equal(
    page.lines.some((l) => l.text.includes("arXiv:")),
    false,
    "rotated watermark text must be excluded from lines"
  );
  assert.ok(page.contentY0 > 600 && page.contentY1 < 700, "contentY0/contentY1 must reflect real content bounds");
});

test("Task 08: blockAround excludes caption text from crop, separates stacked figures, and supports clicking caption", async () => {
  const pdfDocument = {
    numPages: 1,
    async getPage() {
      return {
        getViewport({ scale }) {
          return { width: 600 * scale, height: 800 * scale };
        },
        async getTextContent() {
          return {
            items: [
              // Top body paragraph (6 lines so normal branch is active: y=700..760)
              { str: "Body paragraph top line 1 spanning full single column width.", width: 450, height: 10, transform: [10, 0, 0, 10, 72, 750] },
              { str: "Body paragraph top line 2 spanning full single column width.", width: 450, height: 10, transform: [10, 0, 0, 10, 72, 738] },
              { str: "Body paragraph top line 3 spanning full single column width.", width: 450, height: 10, transform: [10, 0, 0, 10, 72, 726] },
              { str: "Body paragraph top line 4 spanning full single column width.", width: 450, height: 10, transform: [10, 0, 0, 10, 72, 714] },
              // [Figure 1 graphic occupies y=520..695]
              // Fig. 1 two-line caption at base=502 and base=490 (fs=8.5)
              { str: "Fig. 1. Overview of the architecture across multiple stages", width: 420, height: 8.5, transform: [8.5, 0, 0, 8.5, 72, 502] },
              { str: "showing encoder and decoder modules in detail.", width: 300, height: 8.5, transform: [8.5, 0, 0, 8.5, 72, 490] },
              // [Figure 2 graphic sits IMMEDIATELY below Fig. 1 caption at y=310..484, with larger gap to its own caption at base=270]
              // Fig. 2 caption at base=270 (fs=8.5)
              { str: "Fig. 2. Quantitative ablation results on benchmark datasets.", width: 410, height: 8.5, transform: [8.5, 0, 0, 8.5, 72, 270] },
              // Bottom body paragraph (y=180..220)
              { str: "Body paragraph bottom line 1 spanning full single column width.", width: 450, height: 10, transform: [10, 0, 0, 10, 72, 210] },
              { str: "Body paragraph bottom line 2 spanning full single column width.", width: 450, height: 10, transform: [10, 0, 0, 10, 72, 198] },
              { str: "Body paragraph bottom line 3 spanning full single column width.", width: 450, height: 10, transform: [10, 0, 0, 10, 72, 186] },
            ],
          };
        },
      };
    },
  };

  const rEnv = createReaderEnv({ pdfDocument });
  await new Promise((r) => setImmediate(r));
  const fp = rEnv.win.__figurePin;

  const page = await fp.analyze(0);
  const bodyFs = await fp.bodyFont();

  // 1) Click Figure 1 (y=600): bottom must stop ABOVE Fig. 1 caption (~509), NOT merge Fig. 2 down to y=220!
  const b1 = fp.blockAround(page, { x: 250, y: 600 }, null, bodyFs);
  assert.ok(b1, "Figure 1 block should be found");
  assert.ok(b1.y0 > 508, `Figure 1 bottom (${b1.y0}) must sit above Fig. 1 caption top (~508.8), excluding caption & Fig. 2`);
  assert.ok(b1.y1 < 714, `Figure 1 top (${b1.y1}) must sit below top body paragraph`);
  const c1 = await fp.findCaption(page, b1);
  assert.equal(c1.label, "Fig. 1");

  // 2) Click Figure 2 (y=390): top must stop BELOW Fig. 1 caption bottom (~488), bottom ABOVE Fig. 2 caption (~277)
  const b2 = fp.blockAround(page, { x: 250, y: 390 }, null, bodyFs);
  assert.ok(b2, "Figure 2 block should be found");
  assert.ok(b2.y1 < 489, `Figure 2 top (${b2.y1}) must sit below Fig. 1 caption second line (~488)`);
  assert.ok(b2.y0 > 276, `Figure 2 bottom (${b2.y0}) must sit above Fig. 2 caption (~276.8)`);
  const c2 = await fp.findCaption(page, b2);
  assert.equal(c2.label, "Fig. 2", "Figure 2 must match Fig. 2 caption below it rather than closer Fig. 1 caption above");

  // 3) Click directly on Fig. 1 caption line (y=504) -> shifts into Figure 1 graphic above
  const capLine = page.lines.find((l) => l.text.startsWith("Fig. 1."));
  const bFromCap = fp.blockAround(page, { x: 200, y: 504 }, capLine, bodyFs);
  assert.ok(bFromCap, "clicking caption directly should locate its figure block");
  assert.ok(bFromCap.y0 > 508 && bFromCap.y1 > 650, "clicking Fig. 1 caption should return Figure 1 graphic box above it");
});

test("Task 09: expands mid-page cross-column figures to full width while keeping single-column figures in one column", async () => {
  function makeTwoColItems({ rightColHasTextInMiddle }) {
    const items = [];
    // Top two-column body text: Left col x=50..280 (y=600..732), Right col x=320..550 (y=580..732)
    for (let y = 732; y >= 600; y -= 12) {
      items.push({ str: "Left top body line filling column width.", width: 230, height: 10, transform: [10, 0, 0, 10, 50, y] });
    }
    for (let y = 732; y >= 580; y -= 12) {
      items.push({ str: "Right top body line filling column width.", width: 230, height: 10, transform: [10, 0, 0, 10, 320, y] });
    }

    if (rightColHasTextInMiddle) {
      // Single-column figure in Left (y=360..590), continuous body text in Right (y=320..568)
      for (let y = 568; y >= 320; y -= 12) {
        items.push({ str: "Right middle continuous body text line.", width: 230, height: 10, transform: [10, 0, 0, 10, 320, y] });
      }
      items.push({ str: "Fig. 3. Single-column figure in left column.", width: 220, height: 8.5, transform: [8.5, 0, 0, 8.5, 50, 340] });
    } else {
      // Cross-column wide figure spanning x=50..550 in middle (y=360..570), wide caption at y=340
      items.push({ str: "Fig. 3. Full-width pipeline figure spanning across both columns in middle of page.", width: 490, height: 8.5, transform: [8.5, 0, 0, 8.5, 50, 340] });
    }

    // Bottom two-column body text: Left & Right cols (y=120..300)
    for (let y = 300; y >= 120; y -= 12) {
      items.push({ str: "Left bottom body line filling column width.", width: 230, height: 10, transform: [10, 0, 0, 10, 50, y] });
      items.push({ str: "Right bottom body line filling column width.", width: 230, height: 10, transform: [10, 0, 0, 10, 320, y] });
    }
    return items;
  }

  // Case A: Mid-page cross-column figure
  const wideEnv = createReaderEnv({
    pdfDocument: {
      numPages: 1,
      async getPage() {
        return {
          getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
          getTextContent: async () => ({ items: makeTwoColItems({ rightColHasTextInMiddle: false }) }),
        };
      },
    },
  });
  await new Promise((r) => setImmediate(r));
  const wideFp = wideEnv.win.__figurePin;
  const widePage = await wideFp.analyze(0);
  const wideBodyFs = await wideFp.bodyFont();

  const wideBlock = wideFp.blockAround(widePage, { x: 150, y: 460 }, null, wideBodyFs);
  assert.ok(wideBlock, "mid-page wide figure block should be found");
  assert.ok(wideBlock.x0 <= 50 && wideBlock.x1 >= 550, `mid-page wide figure must span full width (got ${wideBlock.x0}..${wideBlock.x1})`);
  assert.ok(wideBlock.y1 < 586, `wide figure top (${wideBlock.y1}) must respect lower right-column text at base=588 (vs left base=600)`);

  // Case B: Single-column figure in Left column with continuous text in Right column
  const singleEnv = createReaderEnv({
    pdfDocument: {
      numPages: 1,
      async getPage() {
        return {
          getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
          getTextContent: async () => ({ items: makeTwoColItems({ rightColHasTextInMiddle: true }) }),
        };
      },
    },
  });
  await new Promise((r) => setImmediate(r));
  const singleFp = singleEnv.win.__figurePin;
  const singlePage = await singleFp.analyze(0);
  const singleBodyFs = await singleFp.bodyFont();

  const singleBlock = singleFp.blockAround(singlePage, { x: 150, y: 460 }, null, singleBodyFs);
  assert.ok(singleBlock, "single-column figure block should be found");
  assert.ok(singleBlock.x1 < 300, `single-column figure must stay in left column (got x1=${singleBlock.x1})`);
});

test("Task 10: Table caption stops before multi-column table header and crops full table body below caption", async () => {
  const pdfDocument = {
    numPages: 1,
    async getPage() {
      return {
        getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
        async getTextContent() {
          return {
            items: [
              // Body text above table (y=660..732)
              { str: "Body paragraph above table line 1 spanning full width.", width: 450, height: 10, transform: [10, 0, 0, 10, 72, 732] },
              { str: "Body paragraph above table line 2 spanning full width.", width: 450, height: 10, transform: [10, 0, 0, 10, 72, 720] },
              { str: "Body paragraph above table line 3 spanning full width.", width: 450, height: 10, transform: [10, 0, 0, 10, 72, 708] },
              { str: "Body paragraph above table line 4 spanning full width.", width: 450, height: 10, transform: [10, 0, 0, 10, 72, 696] },
              // Two-line Table 1 caption at base=630 and base=619 (tight gap, fs=9)
              { str: "Table 1: Accuracy and efficiency comparison across backbones", width: 430, height: 9, transform: [9, 0, 0, 9, 72, 630] },
              { str: "evaluated on validation split.", width: 180, height: 9, transform: [9, 0, 0, 9, 72, 619] },
              // Table header row close below caption at base=605 (left cell aligns at x=74!)
              { str: "Method", width: 45, height: 9, transform: [9, 0, 0, 9, 74, 605] },
              { str: "Params (M)", width: 60, height: 9, transform: [9, 0, 0, 9, 230, 605] },
              { str: "Top-1 (%)", width: 55, height: 9, transform: [9, 0, 0, 9, 420, 605] },
              // Table data rows at base=590, 576, 562
              { str: "ResNet-50", width: 55, height: 9, transform: [9, 0, 0, 9, 74, 590] },
              { str: "25.6", width: 25, height: 9, transform: [9, 0, 0, 9, 240, 590] },
              { str: "76.2", width: 25, height: 9, transform: [9, 0, 0, 9, 430, 590] },
              { str: "ViT-B/16", width: 50, height: 9, transform: [9, 0, 0, 9, 74, 576] },
              { str: "86.6", width: 25, height: 9, transform: [9, 0, 0, 9, 240, 576] },
              { str: "81.8", width: 25, height: 9, transform: [9, 0, 0, 9, 430, 576] },
              // Body text below table (y=460..510)
              { str: "Body paragraph below table line 1 spanning full width.", width: 450, height: 10, transform: [10, 0, 0, 10, 72, 510] },
              { str: "Body paragraph below table line 2 spanning full width.", width: 450, height: 10, transform: [10, 0, 0, 10, 72, 498] },
              { str: "Body paragraph below table line 3 spanning full width.", width: 450, height: 10, transform: [10, 0, 0, 10, 72, 486] },
            ],
          };
        },
      };
    },
  };

  const rEnv = createReaderEnv({ pdfDocument });
  await new Promise((r) => setImmediate(r));
  const fp = rEnv.win.__figurePin;
  const page = await fp.analyze(0);
  const bodyFs = await fp.bodyFont();

  // Click inside the table body (y=580)
  const tblBlock = fp.blockAround(page, { x: 250, y: 580 }, null, bodyFs);
  assert.ok(tblBlock, "table block should be detected");
  assert.ok(tblBlock.y1 > 610 && tblBlock.y1 < 619, `table crop top (${tblBlock.y1}) must include header row at base=605 (~612.2) but stop below caption (~617)`);
  assert.ok(tblBlock.y0 > 516 && tblBlock.y0 < 562, `table crop bottom (${tblBlock.y0}) must include data rows down to base=562`);

  const cap = await fp.findCaption(page, tblBlock);
  assert.ok(cap, "table caption should be found");
  assert.equal(cap.label, "Table 1");
  assert.equal(cap.text.includes("Method"), false, "table caption must not swallow table header cells");
  assert.equal(cap.text.includes("ResNet-50"), false, "table caption must not swallow table data cells");
});

test("Task 11: avoids justify-content:center overflow clipping and supports Ctrl/Cmd + wheel zoom", async () => {
  const rEnv = createReaderEnv();
  await new Promise((r) => setImmediate(r));
  const fp = rEnv.win.__figurePin;

  const styleEl = rEnv.doc.getElementById("figurepin-style");
  assert.ok(styleEl, "style element must be injected");
  const wrapRule = (styleEl.textContent.match(/\.fp-canvas-wrap\{[^}]+\}/) || [""])[0];
  const imgRule = (styleEl.textContent.match(/\.fp-img\{[^}]+\}/) || [""])[0];
  assert.equal(
    wrapRule.includes("justify-content:center"),
    false,
    ".fp-canvas-wrap must not use justify-content:center which clips left side on zoom > 100%"
  );
  assert.equal(imgRule.includes("margin:0 auto"), true, ".fp-img should center safely via margin:0 auto");

  const panel = fp.ensurePanel();
  const wrap = panel.querySelector(".fp-canvas-wrap");
  assert.equal(fp.zoom, 1);

  // Normal scroll without Ctrl/Cmd must NOT change zoom or prevent default
  let prevented = false;
  wrap.dispatchEvent({
    type: "wheel",
    ctrlKey: false,
    metaKey: false,
    deltaY: -100,
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(fp.zoom, 1, "unmodified wheel must leave zoom unchanged");
  assert.equal(prevented, false);

  // Ctrl + wheel up zooms in
  wrap.dispatchEvent({
    type: "wheel",
    ctrlKey: true,
    metaKey: false,
    deltaY: -100,
    preventDefault() {
      prevented = true;
    },
  });
  assert.ok(fp.zoom > 1, "Ctrl + wheel up must zoom in");
  assert.equal(prevented, true);

  // Cmd + wheel down zooms out
  const afterIn = fp.zoom;
  wrap.dispatchEvent({
    type: "wheel",
    ctrlKey: false,
    metaKey: true,
    deltaY: 100,
    preventDefault() {},
  });
  assert.ok(fp.zoom < afterIn, "Cmd + wheel down must zoom out");
});

test("Task 12: clamps panel width on window resize, adapts canvas-wrap to dark mode, and jumps to exact XYZ coordinates", async () => {
  const rEnv = createReaderEnv();
  await new Promise((r) => setImmediate(r));
  const fp = rEnv.win.__figurePin;

  // 1) Dark mode CSS variable check
  const styleEl = rEnv.doc.getElementById("figurepin-style");
  const wrapRule = (styleEl.textContent.match(/\.fp-canvas-wrap\{[^}]+\}/) || [""])[0];
  assert.equal(
    wrapRule.includes("var(--material-background"),
    true,
    ".fp-canvas-wrap should use Zotero theme variable instead of hardcoded #fff"
  );

  // 2) Window resize clamping
  fp.ensurePanel();
  fp.panelWidth = 680;
  fp.applyLayout();
  assert.equal(fp.panel.style.width, "680px");

  // Shrink window to 650px -> max 60% = 390px
  rEnv.doc.documentElement.clientWidth = 650;
  rEnv.win.dispatchEvent({ type: "resize" });
  assert.equal(fp.panel.style.width, "390px", "panel width must clamp to 60% of narrow window on resize");
  assert.equal(rEnv.doc.getElementById("split-view").style.insetInlineEnd, "390px");

  // 3) Exact XYZ jump in jumpToPinned()
  fp.pinned = {
    pageIndex: 4,
    rect: { x0: 72, y0: 300, x1: 420, y1: 540 },
    caption: { label: "Fig. 5" },
  };
  fp.jumpToPinned();
  assert.equal(rEnv.pdfViewer.scrollPageIntoViewCalls.length, 1, "should invoke pdfViewer.scrollPageIntoView");
  const call = rEnv.pdfViewer.scrollPageIntoViewCalls[0];
  assert.equal(call.pageNumber, 5);
  assert.deepEqual(JSON.parse(JSON.stringify(call.destArray)), [null, { name: "XYZ" }, 72, 560, null]);
});











