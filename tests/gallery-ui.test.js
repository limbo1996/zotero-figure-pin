"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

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
      const event = ev || {};
      if (event.type === "click" && typeof this.onclick === "function") {
        this.onclick(event);
      }
      for (const l of [...listeners]) {
        if (l.type === event.type) l.fn(event);
      }
    },
  };
}

function matchesSelector(el, sel) {
  if (!sel) return false;
  const s = sel.trim();
  if (s.startsWith("#")) return el.id === s.slice(1);
  if (s.startsWith(".")) {
    const cls = (el.className || "").split(/\s+/).filter(Boolean);
    return s
      .slice(1)
      .split(".")
      .every((c) => cls.includes(c));
  }
  return el.tagName === s.toUpperCase();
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
      scrollTop: 0,
      style: {},
      dataset: {},
      isConnected: false,
      children,
      onclick: null,
      scrollIntoViewCalls: [],
      scrollIntoView(opts) {
        this.scrollIntoViewCalls.push(opts || {});
      },
      get innerHTML() {
        return html;
      },
      set innerHTML(val) {
        html = String(val);
        children.length = 0;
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
            const selfClose =
              m[4] === "/" ||
              m[2].toLowerCase() === "img" ||
              m[2].toLowerCase() === "path" ||
              m[2].toLowerCase() === "rect";
            if (!selfClose) stack.push(child);
          }
        }
      },
      append(...nodes) {
        for (const child of nodes) {
          if (!child) continue;
          child.isConnected = true;
          child.parentNode = el;
          children.push(child);
          if (child.id) elements.set(child.id, child);
        }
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
          if (matchesSelector(c, sel)) return c;
          const sub = c.querySelector && c.querySelector(sel);
          if (sub) return sub;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        for (const c of children) {
          if (matchesSelector(c, sel)) out.push(c);
          if (c.querySelectorAll) out.push(...c.querySelectorAll(sel));
        }
        return out;
      },
      addEventListener: t.addEventListener,
      removeEventListener: t.removeEventListener,
      dispatchEvent(ev) {
        t.dispatchEvent.call(el, ev);
      },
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
        if (matchesSelector(c, sel)) return c;
        const sub = c.querySelector && c.querySelector(sel);
        if (sub) return sub;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      for (const c of [...headChildren, ...bodyChildren]) {
        if (matchesSelector(c, sel)) out.push(c);
        if (c.querySelectorAll) out.push(...c.querySelectorAll(sel));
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

  const win = {
    _reader: readerObj,
    document: doc,
    __figurepin_config: { dev: false },
    __figurePinScanner: overrides.scanner || undefined,
    IntersectionObserver: overrides.IntersectionObserver || undefined,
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
    setTimeout,
    clearTimeout,
    setInterval(fn, ms) {
      return { fn, ms, cleared: false };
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

  return { win, doc, viewDoc, view, viewWin, readerObj, pdfViewer, makeEl };
}

test("Task 15: main.js attach() injects scanner.js before reader.js and ignores missing scanner.js errors", async () => {
  const loaded = [];
  const Zotero = {
    Prefs: { get: () => false },
    Reader: {
      _readers: [],
      registerEventListener() {},
      unregisterEventListener() {},
    },
    debug() {},
  };
  const sandbox = {
    Zotero,
    Services: {
      scriptloader: {
        loadSubScript(uri) {
          loaded.push(uri);
          if (uri.endsWith("content/scanner.js")) {
            throw new Error("scanner.js not found yet");
          }
        },
      },
    },
    setTimeout() {},
    clearTimeout() {},
    setInterval() {},
    clearInterval() {},
    Date,
    Promise,
    WeakSet,
  };
  const mainCode = fs.readFileSync(path.join(ROOT, "content/main.js"), "utf8");
  vm.runInNewContext(mainCode, sandbox, { filename: "content/main.js" });
  const FP = sandbox.Zotero.FigurePin;
  FP.rootURI = "jar:fake!/";

  const fakeWin = { wrappedJSObject: {} };
  FP.attach({ type: "pdf", tabID: "t1", _iframeWindow: fakeWin });

  assert.deepEqual(loaded, ["jar:fake!/content/scanner.js", "jar:fake!/content/reader.js"]);
});

test("Task 15: dynamic cache scaling keeps default 30/8 and expands to 60/24 on openGallery()", async () => {
  const pdfDocument = {
    numPages: 65,
    async getPage() {
      return {
        getViewport: ({ scale }) => ({
          width: 600 * scale,
          height: 800 * scale,
          convertToViewportPoint: (x, y) => [x * scale, (800 - y) * scale],
        }),
        async getTextContent() {
          return {
            items: [{ str: "Body text line here", width: 300, height: 10, transform: [10, 0, 0, 10, 72, 700] }],
          };
        },
        render: () => ({ promise: Promise.resolve() }),
      };
    },
  };

  const rEnv = createReaderEnv({ pdfDocument });
  await new Promise((r) => setImmediate(r));
  const fp = rEnv.win.__figurePin;

  assert.equal(fp.maxPageCache, 30, "default maxPageCache must remain 30");
  assert.equal(fp.maxRenderCache, 8, "default maxRenderCache must remain 8");

  // Open gallery -> scales caches up
  await fp.openGallery();
  assert.ok(fp.maxPageCache >= 60, "openGallery must scale maxPageCache to at least 60");
  assert.ok(fp.maxRenderCache >= 24, "openGallery must scale maxRenderCache to at least 24");

  // Verify pageCache can now hold 60 entries
  for (let i = 0; i < 65; i++) {
    await fp.analyze(i);
  }
  assert.equal(fp.pageCache.size, 60, "pageCache must retain 60 entries after gallery scaling");

  // Verify renderCache can now hold 24 entries
  rEnv.viewDoc.createElement = (tag) => {
    if (tag === "canvas") {
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          fillStyle: "",
          fillRect() {},
          drawImage() {},
          getImageData: (_x, _y, w, h) => {
            const data = new Uint8ClampedArray(w * h * 4).fill(255);
            for (let py = 5; py < Math.min(h - 5, 50); py++) {
              for (let px = 5; px < Math.min(w - 5, 80); px++) {
                const idx = (py * w + px) * 4;
                data[idx] = 20;
                data[idx + 1] = 20;
                data[idx + 2] = 20;
              }
            }
            return { data };
          },
        }),
        toDataURL: () => "data:image/png;base64,OK",
      };
    }
    return rEnv.makeEl(tag);
  };
  for (let i = 0; i < 26; i++) {
    await fp.renderRegion(i, { x0: 50, y0: 100, x1: 250, y1: 300 });
  }
  assert.equal(fp.renderCache.size, 24, "renderCache must retain 24 entries after gallery scaling");
});

test("Task 15: single-concurrency LIFO render queue, IntersectionObserver wiring, blank card hiding, and destroy cleanup", async () => {
  const observerInstances = [];
  class MockIntersectionObserver {
    constructor(cb, opts) {
      this.cb = cb;
      this.opts = opts;
      this.observed = [];
      this.unobserved = [];
      this.disconnected = false;
      observerInstances.push(this);
    }
    observe(el) {
      this.observed.push(el);
    }
    unobserve(el) {
      this.unobserved.push(el);
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger(entries) {
      this.cb(entries);
    }
  }

  const rEnv = createReaderEnv({ IntersectionObserver: MockIntersectionObserver });
  await new Promise((r) => setImmediate(r));
  const fp = rEnv.win.__figurePin;

  let active = 0;
  let maxConcurrent = 0;
  const startedOrder = [];
  const resolvers = new Map();

  fp.renderRegion = (pageIndex) => {
    active++;
    maxConcurrent = Math.max(maxConcurrent, active);
    startedOrder.push(pageIndex);
    return new Promise((res) => {
      resolvers.set(pageIndex, (val) => {
        active--;
        res(val);
      });
    });
  };

  const feedEl = rEnv.makeEl("div");
  const makeEntry = (idx) => {
    const cardEl = rEnv.makeEl("div");
    cardEl.className = "fp-card";
    cardEl.dataset.fpId = `id-${idx}`;
    const imgEl = rEnv.makeEl("img");
    cardEl.append(imgEl);
    return {
      scanSeq: fp._scanSeq,
      rendered: false,
      cardEl,
      imgEl,
      item: { id: `id-${idx}`, figPageIndex: idx, rect: { x0: 10, y0: 10, x1: 100, y1: 100 } },
    };
  };

  const entries = [makeEntry(0), makeEntry(1), makeEntry(2)];
  fp.setupLazyRender(feedEl, entries);

  assert.equal(observerInstances.length, 1, "IntersectionObserver should be constructed");
  assert.equal(observerInstances[0].opts.root, feedEl);
  assert.equal(observerInstances[0].opts.rootMargin, "450px 0px");
  assert.equal(observerInstances[0].observed.length, 3);
  assert.equal(startedOrder.length, 0, "no renders should start before intersection");

  // Card 0 intersects first -> starts immediately
  observerInstances[0].trigger([{ target: entries[0].cardEl, isIntersecting: true }]);
  assert.deepEqual(startedOrder, [0]);

  // While card 0 is in-flight, cards 1 and 2 become visible -> queued; LIFO should pick card 2 next
  observerInstances[0].trigger([
    { target: entries[1].cardEl, isIntersecting: true },
    { target: entries[2].cardEl, isIntersecting: true },
  ]);
  assert.equal(maxConcurrent, 1, "concurrency must stay strictly 1");
  assert.deepEqual(startedOrder, [0], "queued items must wait until active render completes");

  // Resolve card 0 with valid image -> yields via setTimeout(0) -> renders batch [1, 2] top-to-bottom (1 then 2)
  resolvers.get(0)("data:image/png;base64,CARD0");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(entries[0].imgEl.src, "data:image/png;base64,CARD0");
  assert.deepEqual(startedOrder, [0, 1], "batch of visible cards must render top-to-bottom (1 before 2)");
  assert.equal(maxConcurrent, 1);

  // Resolve card 1 -> starts card 2
  resolvers.get(1)("data:image/png;base64,CARD1");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(entries[1].imgEl.src, "data:image/png;base64,CARD1");
  assert.deepEqual(startedOrder, [0, 1, 2]);

  // Resolve card 2 with null (blank crop) -> card 2 gets .fp-card-empty and display:none
  resolvers.get(2)(null);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(entries[2].cardEl.className.includes("fp-card-empty"), "blank crop must add .fp-card-empty");
  assert.equal(entries[2].cardEl.style.display, "none", "blank crop card must be hidden");
  assert.equal(maxConcurrent, 1);

  // destroy() must disconnect observer and clear queue
  fp.destroy();
  assert.equal(observerInstances[0].disconnected, true, "destroy() must disconnect IntersectionObserver");
  assert.equal(fp._renderQueue.length, 0, "destroy() must clear render queue");
});

test("Task 16: toggle() opens gallery by default, hides when open, and shows friendly empty state for 0 figures", async () => {
  const pdfDocument = {
    numPages: 1,
    async getPage() {
      return {
        getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
        async getTextContent() {
          return {
            items: [{ str: "Plain body text with no figure captions.", width: 300, height: 10, transform: [10, 0, 0, 10, 72, 700] }],
          };
        },
      };
    },
  };

  const rEnv = createReaderEnv({ pdfDocument });
  await new Promise((r) => setImmediate(r));
  const fp = rEnv.win.__figurePin;

  await fp.toggle();
  assert.ok(fp.panel && fp.panel.isConnected, "toggle() on closed panel must open panel");
  assert.equal(fp.mode, "gallery", "toggle() must default to gallery mode");
  const empty = fp.panel.querySelector(".fp-empty");
  assert.ok(empty, "empty state element should be rendered when 0 figures found");
  assert.ok(
    empty.textContent.includes("未自动识别到标准图注（Fig. / Table）— 可直接在左侧点击任意图表手动钉住"),
    "empty state must show friendly hint"
  );

  await fp.toggle();
  assert.equal(fp.panel, null, "toggle() on open panel must hide panel");
});

test("Task 16: category filters, anchor chips, card jump, zoom, caption expand, and single-view round-trip with scrollTop restore", async () => {
  const sampleItems = [
    {
      id: "0:500:Fig. 1",
      figPageIndex: 0,
      rect: { x0: 60, y0: 500, x1: 540, y1: 720 },
      label: "Fig. 1",
      kind: "figure",
      category: "figure",
      caption: {
        label: "Fig. 1",
        title: "Fig. 1. Overview of architecture.",
        text: "Fig. 1. Overview of architecture. This extended description has many additional details about all sub-panels a-d.",
        pageIndex: 0,
      },
    },
    {
      id: "1:400:Table 1",
      figPageIndex: 1,
      rect: { x0: 60, y0: 400, x1: 540, y1: 620 },
      label: "Table 1",
      kind: "table",
      category: "table",
      caption: {
        label: "Table 1",
        title: "Table 1. Benchmark results.",
        text: "Table 1. Benchmark results.",
        pageIndex: 1,
      },
    },
    {
      id: "4:300:Ext. Fig. 1",
      figPageIndex: 4,
      rect: { x0: 60, y0: 300, x1: 540, y1: 600 },
      label: "Ext. Fig. 1",
      kind: "figure",
      category: "supp",
      caption: {
        label: "Ext. Fig. 1",
        title: "Extended Data Fig. 1. Ablation curves.",
        text: "Extended Data Fig. 1. Ablation curves.",
        pageIndex: 4,
      },
    },
  ];

  let scannerCalled = 0;
  const mockScanner = {
    async scanAllFigures() {
      scannerCalled++;
      return sampleItems;
    },
    estimateBodyFont: () => 10,
  };

  const pdfDocument = { numPages: 5, async getPage() { return { getViewport: () => ({ width: 600, height: 800 }), getTextContent: async () => ({ items: [] }) }; } };
  const rEnv = createReaderEnv({ pdfDocument, scanner: mockScanner });
  await new Promise((r) => setImmediate(r));
  const fp = rEnv.win.__figurePin;
  fp.renderRegion = async (p) => `data:image/png;base64,PAGE_${p}`;

  await fp.openGallery();
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(scannerCalled, 1, "openGallery must delegate to window.__figurePinScanner.scanAllFigures");
  assert.equal(fp.panel.querySelector(".fp-badge").textContent, "全部图表 (3)");

  // Filter bar shown (>= 2 categories: figure, table, supp)
  const filterBtns = fp.panel.querySelectorAll(".fp-filter-btn");
  assert.equal(filterBtns.length, 4, "should show all, figure, table, supp filter buttons");
  assert.equal(fp.panel.querySelector(".fp-filters").style.display, "flex");

  // Click 'table' filter -> only Table 1 chip & card visible
  const tableFilter = filterBtns.find((b) => b.dataset.filter === "table");
  tableFilter.dispatchEvent({ type: "click" });
  assert.equal(fp.activeFilter, "table");
  const tableChips = fp.panel.querySelectorAll(".fp-chip");
  assert.equal(tableChips.length, 1);
  assert.equal(tableChips[0].textContent, "Table 1");
  const allCards = fp.panel.querySelectorAll(".fp-card");
  assert.equal(allCards[0].style.display, "none");
  assert.equal(allCards[1].style.display, "");
  assert.equal(allCards[2].style.display, "none");

  // Switch back to 'all'
  filterBtns.find((b) => b.dataset.filter === "all").dispatchEvent({ type: "click" });
  assert.equal(fp.panel.querySelectorAll(".fp-chip").length, 3);

  // Clicking chip scrolls card into view and highlights .fp-card-active
  const chip2 = fp.panel.querySelectorAll(".fp-chip")[2];
  chip2.dispatchEvent({ type: "click" });
  assert.ok(allCards[2].scrollIntoViewCalls.length >= 1, "clicking chip must call scrollIntoView");
  assert.ok(allCards[2].className.includes("fp-card-active"), "clicked chip's card must get .fp-card-active");

  // Card jump button uses exact XYZ coordinates
  const jumpBtn0 = allCards[0].querySelector(".fp-card-jump");
  jumpBtn0.dispatchEvent({ type: "click" });
  assert.equal(rEnv.pdfViewer.scrollPageIntoViewCalls.length, 1);
  assert.equal(rEnv.pdfViewer.scrollPageIntoViewCalls[0].pageNumber, 1);
  assert.deepEqual(
    JSON.parse(JSON.stringify(rEnv.pdfViewer.scrollPageIntoViewCalls[0].destArray)),
    [null, { name: "XYZ" }, 60, 740, null]
  );

  // Unified zoom updates all .fp-card-img widths
  fp.panel.querySelector(".fp-zoom-in").dispatchEvent({ type: "click" });
  assert.equal(allCards[0].querySelector(".fp-card-img").style.width, "125%");

  // Independent caption expand/collapse on card 0
  const capText0 = allCards[0].querySelector(".fp-card-cap-text");
  const expand0 = allCards[0].querySelector(".fp-expand");
  assert.equal(capText0.textContent, sampleItems[0].caption.title);
  assert.equal(expand0.textContent, "展开图注");
  expand0.dispatchEvent({ type: "click" });
  assert.equal(capText0.textContent, sampleItems[0].caption.text);
  assert.equal(expand0.textContent, "收起图注");
  expand0.dispatchEvent({ type: "click" });
  assert.equal(capText0.textContent, sampleItems[0].caption.title);

  // Click card image -> saves feed.scrollTop and enters single view
  const feed = fp.panel.querySelector(".fp-feed");
  feed.scrollTop = 420;
  allCards[1].querySelector(".fp-card-img-wrap").dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fp.mode, "single", "clicking card image must enter single mode");
  assert.equal(fp.panel.querySelector(".fp-badge").textContent, "Table 1");
  assert.equal(fp.panel.querySelector(".fp-img").src, "data:image/png;base64,PAGE_1");

  // Click '← 全部' -> returns to gallery and restores scrollTop
  feed.scrollTop = 0;
  fp.panel.querySelector(".fp-back").dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fp.mode, "gallery", "clicking ← 全部 must return to gallery");
  assert.equal(feed.scrollTop, 420, "returning to gallery must restore .fp-feed.scrollTop");
  assert.equal(fp.panel.querySelector(".fp-to-single").style.display, "", "单图 button must be visible when pinned exists");
});

test("Task 16: gallery-mode pin() syncs matching figures (auto-resetting filter) and falls back to single view for uncaptioned diagrams", async () => {
  const sampleItems = [
    {
      id: "0:500:Fig. 1",
      figPageIndex: 0,
      rect: { x0: 60, y0: 500, x1: 540, y1: 720 },
      label: "Fig. 1",
      kind: "figure",
      category: "figure",
      caption: { label: "Fig. 1", title: "Fig. 1.", text: "Fig. 1.", pageIndex: 0 },
    },
    {
      id: "1:400:Table 1",
      figPageIndex: 1,
      rect: { x0: 60, y0: 400, x1: 540, y1: 620 },
      label: "Table 1",
      kind: "table",
      category: "table",
      caption: { label: "Table 1", title: "Table 1.", text: "Table 1.", pageIndex: 1 },
    },
  ];

  const mockScanner = {
    scanAllFigures: async () => sampleItems,
    estimateBodyFont: () => 10,
  };
  const pdfDocument = { numPages: 3, async getPage() { return { getViewport: () => ({ width: 600, height: 800 }), getTextContent: async () => ({ items: [] }) }; } };
  const rEnv = createReaderEnv({ pdfDocument, scanner: mockScanner });
  await new Promise((r) => setImmediate(r));
  const fp = rEnv.win.__figurePin;
  fp.renderRegion = async (p) => `data:image/png;base64,P_${p}`;

  await fp.openGallery();
  await new Promise((r) => setTimeout(r, 20));

  // Filter to 'table' so Fig. 1 is currently hidden
  fp.setFilter("table");
  assert.equal(fp.activeFilter, "table");

  // 1) Pinning Fig. 1 while in gallery mode resets filter to 'all', highlights Fig. 1 card, and stays in gallery
  await fp.pin(0, { x0: 60, y0: 500, x1: 540, y1: 720 }, { label: "Fig. 1", title: "Fig. 1.", text: "Fig. 1.", pageIndex: 0 });
  assert.equal(fp.mode, "gallery", "matching pin in gallery mode must stay in gallery");
  assert.equal(fp.activeFilter, "all", "matching hidden card must reset activeFilter to 'all'");
  const card0 = fp.panel.querySelectorAll(".fp-card")[0];
  assert.ok(card0.className.includes("fp-card-active"), "matched card must receive .fp-card-active");
  assert.ok(card0.scrollIntoViewCalls.length >= 1, "matched card must be scrolled into view");

  // 2) Pinning by overlapping rect without caption also matches Table 1
  await fp.pin(1, { x0: 100, y0: 450, x1: 300, y1: 550 }, null);
  assert.equal(fp.mode, "gallery", "overlapping rect match must stay in gallery");
  const card1 = fp.panel.querySelectorAll(".fp-card")[1];
  assert.ok(card1.className.includes("fp-card-active"), "rect-matched card must receive .fp-card-active");

  // 3) Pinning an uncaptioned diagram on page 2 (unmatched) enters single view; ← 全部 returns to gallery
  const feed = fp.panel.querySelector(".fp-feed");
  feed.scrollTop = 260;
  await fp.pin(2, { x0: 80, y0: 200, x1: 300, y1: 350 }, null);
  assert.equal(fp.mode, "single", "unmatched diagram must switch to single mode");
  assert.equal(fp.panel.querySelector(".fp-img").src, "data:image/png;base64,P_2");

  feed.scrollTop = 0;
  fp.panel.querySelector(".fp-back").dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fp.mode, "gallery");
  assert.equal(feed.scrollTop, 260);
});

test("Regression: gallery cards never flex-squish vertically and top figure bound excludes running header rule", async () => {
  const scannerCode = fs.readFileSync(path.join(ROOT, "content/scanner.js"), "utf8");
  const scannerCtx = {};
  vm.runInNewContext(scannerCode, scannerCtx, { filename: "content/scanner.js" });

  const pdfDocument = {
    numPages: 1,
    async getPage() {
      return {
        getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
        async getTextContent() {
          return {
            items: [
              // Figure caption at bottom of page (full-page figure above)
              { str: "Fig. 1 | Full-page figure with running header rule at y=755.", width: 420, height: 8.5, transform: [8.5, 0, 0, 8.5, 50, 120] },
            ],
          };
        },
      };
    },
  };

  const rEnv = createReaderEnv({ pdfDocument, scanner: scannerCtx.__figurePinScanner });
  await new Promise((r) => setImmediate(r));
  const fp = rEnv.win.__figurePin;

  // 1) CSS must NOT put .fp-card inside a flex-direction:column .fp-feed with overflow:hidden (which squishes all cards to ~40px)
  const css = rEnv.doc.getElementById("figurepin-style").textContent;
  const feedRule = (css.match(/\.figurepin-panel \.fp-feed\{[^}]+\}/) || [""])[0];
  const cardRule = (css.match(/\.figurepin-panel \.fp-card\{[^}]+\}/) || [""])[0];
  assert.equal(
    feedRule.includes("flex-direction:column"),
    false,
    ".fp-feed must use block flow instead of flex-direction:column so cards never shrink vertically"
  );
  assert.equal(
    cardRule.includes("overflow:hidden"),
    false,
    ".fp-card must not clip vertical height with overflow:hidden"
  );

  // 2) Unbound top edge of a top-of-page figure must stay <= 0.925 * height (740) to exclude journal header rules at ~0.94-0.955 * height
  const items = await fp.openGallery();
  assert.equal(items.length, 1);
  assert.ok(
    items[0].rect.y1 <= 800 * 0.925 + 0.1,
    `unbound figure top (${items[0].rect.y1}) must stay <= 740 to exclude running header horizontal rule`
  );
});

