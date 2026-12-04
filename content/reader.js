/* Figure Pin - reader side (runs inside the Zotero reader window) */
"use strict";

(function () {
  const KEY = "__figurePin";
  const CFG = window.__figurepin_config || {};
  const LOG = [];

  function log() {
    try {
      const msg = Array.prototype.map.call(arguments, String).join(" ");
      LOG.push(new Date().toISOString().slice(11, 23) + " " + msg);
      if (LOG.length > 400) {
        LOG.shift();
      }
    } catch (e) {}
  }

  if (window[KEY]) {
    try {
      window[KEY].destroy();
    } catch (e) {}
  }

  /* ------------------------------------------------------------------ */
  /* text helpers                                                        */
  /* ------------------------------------------------------------------ */

  function getScanner() {
    return window.__figurePinScanner || null;
  }

  const CAP_LATIN =
    /^\s*(?:(?:extended(?:\s+data)?|supplementary|suppl\.?|supporting|appendix)\s+)?(?:fig(?:ure)?s?|tab(?:le)?s?|scheme|chart|plate|box|algorithm)\s*[.．:：]?\s*(?:[SA]\s*)?(?:[0-9]{1,3}|[IVXLC]{1,6})(?:\s*[.\-]\s*[0-9]{1,3})?(?:\s*[a-zA-Z](?![a-zA-Z]))?\s*(?:[.．:：|]\s*|\s*$)/i;

  const CAP_CJK =
    /^\s*(?:附|补充|扩展)?\s*(?:图|表)\s*[.．:：]?\s*(?:[0-9]{1,3}|[一二三四五六七八九十]{1,3})(?:\s*[.\-]\s*[0-9]{1,3})?(?:\s+|[.．:：、，,]|$)/;

  function isCaption(text) {
    const sc = getScanner();
    if (sc && typeof sc.isCaption === "function") return sc.isCaption(text);
    if (!text || text.length < 2) return false;
    return CAP_LATIN.test(text) || CAP_CJK.test(text);
  }

  function captionKind(text) {
    const sc = getScanner();
    if (sc && typeof sc.captionKind === "function") return sc.captionKind(text);
    if (!text) return "figure";
    if (
      /^\s*(?:(?:extended(?:\s+data)?|supplementary|suppl\.?|supporting|appendix)\s+)?tab(?:le)?s?\b/i.test(text) ||
      /^\s*(?:附|补充|扩展)?\s*表/.test(text)
    ) {
      return "table";
    }
    return "figure";
  }

  function captionCategory(text) {
    const sc = getScanner();
    if (sc && typeof sc.captionCategory === "function") return sc.captionCategory(text);
    if (!text) return "figure";
    if (
      /^\s*(?:extended(?:\s+data)?|supplementary|suppl\.?|supporting|appendix)\b/i.test(text) ||
      /^\s*(?:fig(?:ure)?s?|tab(?:le)?s?)\s*[.．:：]?\s*S\s*[0-9]/i.test(text) ||
      /^\s*(?:附|补充|扩展)\s*(?:图|表)/.test(text)
    ) {
      return "supp";
    }
    return captionKind(text);
  }

  function captionLabel(text) {
    const sc = getScanner();
    if (sc && typeof sc.captionLabel === "function") return sc.captionLabel(text);
    if (!text) return "";
    let m = text.match(
      /((?:extended(?:\s+data)?|supplementary|suppl\.?|supporting|appendix)\s+)?(fig(?:ure)?s?|tab(?:le)?s?|scheme|chart|plate|box|algorithm)[\s.．:：]*((?:[SA]\s*)?(?:[0-9]{1,3}(?:\s*[.\-]\s*[0-9]{1,3})?)|[IVXLC]{1,6})(?:\s*([a-zA-Z])(?![a-zA-Z]))?/i
    );
    if (m) {
      let prefix = "";
      if (m[1]) {
        const p = m[1].trim().toLowerCase();
        if (p.startsWith("ext")) prefix = "Ext. ";
        else if (p.startsWith("supp")) prefix = "Supp. ";
        else if (p.startsWith("app")) prefix = "App. ";
      }
      let word = m[2].toLowerCase();
      let name =
        {
          fig: "Fig.",
          figure: "Fig.",
          figs: "Fig.",
          figures: "Fig.",
          tab: "Table",
          table: "Table",
          tabs: "Table",
          tables: "Table",
        }[word] || m[2];
      return prefix + name + " " + m[3].replace(/\s+/g, "") + (m[4] ? m[4] : "");
    }
    m = text.match(/((?:附|补充|扩展)?\s*(?:图|表))\s*[.．:：]?\s*([0-9一二三四五六七八九十]{1,3})/);
    if (m) return m[1].replace(/\s+/g, "") + " " + m[2];
    return text.slice(0, 12);
  }

  function overlapWidth(a0, a1, b0, b1) {
    const sc = getScanner();
    if (sc && typeof sc.overlapWidth === "function") return sc.overlapWidth(a0, a1, b0, b1);
    return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  }

  const MAX_PAGE_CACHE = 30;
  const MAX_RENDER_CACHE = 8;

  function lruGet(map, key) {
    if (!map.has(key)) return undefined;
    const val = map.get(key);
    map.delete(key);
    map.set(key, val);
    return val;
  }

  function lruSet(map, key, val, max) {
    if (map.has(key)) map.delete(key);
    map.set(key, val);
    while (map.size > max) {
      map.delete(map.keys().next().value);
    }
  }

  /* ------------------------------------------------------------------ */
  /* FigurePin                                                           */
  /* ------------------------------------------------------------------ */

  class FigurePin {
    constructor() {
      this.reader = window._reader || null;
      this.doc = window.document;
      this.pageCache = new Map();
      this.renderCache = new Map();
      this.maxPageCache = MAX_PAGE_CACHE;
      this.maxRenderCache = MAX_RENDER_CACHE;
      this.boundDocs = new WeakSet();
      this.pinned = null;
      this.panel = null;
      this.panelWidth = 0;
      this.zoom = 1;
      this.mode = "single";
      this.galleryItems = [];
      this.activeFilter = "all";
      this._hasScanned = false;
      this._galleryScrollTop = 0;
      this._scanSeq = 0;
      this._renderQueue = [];
      this._renderQueueSet = new Set();
      this._renderRunning = false;
      this._observer = null;
      this._cardEntries = new Map();
      this.errors = [];
      this._instrumentTimer = null;
      this._pointer = null;
      this._pinSeq = 0;
      this._ac = new AbortController();
      this._destroyed = false;
    }

    async init() {
      log("init; reader=" + !!this.reader);
      this.injectStyle();
      this.bindGlobalKeys();
      const t0 = Date.now();
      while (!window._reader && Date.now() - t0 < 5000) {
        await new Promise((r) => setTimeout(r, 100));
      }
      this.reader = window._reader || this.reader;
      try {
        if (this.reader && this.reader.initializedPromise) {
          await Promise.race([
            this.reader.initializedPromise,
            new Promise((r) => setTimeout(r, 2500)),
          ]);
        }
      } catch (e) {
        this.errors.push("reader init: " + e);
      }
      log("reader initialized; views=" + this.views().length);
      setTimeout(() => this.bodyFont().catch(() => {}), 1500);
      this._instrumentTimer = setInterval(() => this.instrument(), 1200);
      this.instrument();
    }

    views() {
      try {
        return (this.reader && this.reader._views) || [];
      } catch (e) {
        return [];
      }
    }

    activeView() {
      const views = this.views();
      return views[views.length - 1] || null;
    }

    app(view) {
      try {
        const win = view && view._iframeWindow;
        if (!win) return null;
        return win.PDFViewerApplication || null;
      } catch (e) {
        return null;
      }
    }

    pdfDocument() {
      for (const view of this.views()) {
        const app = this.app(view);
        if (app && app.pdfDocument) return app.pdfDocument;
      }
      return null;
    }

    /* ---------------- view instrumentation ---------------- */

    instrument() {
      if (this._destroyed) return;
      for (const view of this.views()) {
        const win = view && view._iframeWindow;
        if (!win) continue;
        try {
          const viewDoc = win.document;
          if (!viewDoc) continue;
          if (this.boundDocs.has(viewDoc)) continue;
          this.boundDocs.add(viewDoc);
          const opts = { capture: true, signal: this._ac.signal };
          viewDoc.addEventListener("pointerdown", (e) => this.onPointerDown(e), opts);
          viewDoc.addEventListener("pointermove", (e) => this.onPointerMove(e), opts);
          viewDoc.addEventListener("click", (e) => this.onClick(view, e), opts);
          log("instrumented doc " + (view.type || "?"));
        } catch (e) {
          this.errors.push("instrument: " + e);
        }
      }
    }

    onPointerDown(e) {
      this._pointer = { x: e.clientX, y: e.clientY, moved: false };
    }

    onPointerMove(e) {
      if (!this._pointer) return;
      if (Math.abs(e.clientX - this._pointer.x) > 5 || Math.abs(e.clientY - this._pointer.y) > 5) {
        this._pointer.moved = true;
      }
    }

    async onClick(view, e) {
      try {
        if (e.button !== 0 || e.defaultPrevented) return;
        if (this._pointer && this._pointer.moved) return;
        if (!this.pdfDocument()) return;

        const target = e.target;
        if (!target || !target.closest) {
          log("click bail: no target");
          return;
        }
        if (
          target.closest(
            "a, .annotationLayer a, .linkAnnotation, .annotationPopup, .popupWrapper, .annotationLayer .annotation"
          )
        ) {
          return;
        }
        const win = view && view._iframeWindow;
        const sel = win && win.getSelection ? win.getSelection() : null;
        if (sel && !sel.isCollapsed && String(sel.toString()).trim().length > 0) {
          return;
        }
        const pageEl = target.closest(".page");
        if (!pageEl) {
          log("click bail: no page (target=" + (target.className || target.tagName) + ")");
          return;
        }

        const app = this.app(view);
        if (!app || !app.pdfViewer) return;
        const pageIndex = Number(pageEl.dataset.pageNumber) - 1;
        if (!(pageIndex >= 0)) return;

        const isTextClick = !!(target.closest && target.closest(".textLayer"));
        const page = await this.analyze(pageIndex);
        if (!page) return;

        // map click to PDF user space
        let point = null;
        let rect = null;
        try {
          const canvas = pageEl.querySelector(".canvasWrapper canvas") || pageEl.querySelector("canvas");
          if (canvas) {
            rect = canvas.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              const sx = page.width / rect.width;
              const sy = page.height / rect.height;
              point = {
                x: (e.clientX - rect.left) * sx,
                y: page.height - (e.clientY - rect.top) * sy,
              };
            }
          }
        } catch (err) {
          this.errors.push("map click: " + err);
        }
        if (!point) {
          log("click bail: no point");
          return;
        }

        if (
          point.x < page.contentX0 - 8 ||
          point.x > page.contentX1 + 8 ||
          point.y < page.height * 0.04 ||
          point.y > page.height * 0.96
        ) {
          log(
            "click bail: margin raw=" +
              Math.round(e.clientX) +
              "," +
              Math.round(e.clientY) +
              " rect=" +
              Math.round(rect ? rect.left : -1) +
              "," +
              Math.round(rect ? rect.top : -1) +
              "," +
              Math.round(rect ? rect.width : -1) +
              "," +
              Math.round(rect ? rect.height : -1) +
              " x=" +
              Math.round(point.x) +
              " y=" +
              Math.round(point.y) +
              " content=" +
              Math.round(page.contentX0) +
              "-" +
              Math.round(page.contentX1) +
              " h=" +
              Math.round(page.height)
          );
          return;
        }
        log("click page=" + pageIndex + " at " + Math.round(point.x) + "," + Math.round(point.y));
        const line = page.lines.find(
          (l) => l.y0 <= point.y && point.y <= l.y1 && l.x0 <= point.x && point.x <= l.x1
        );

        const bodyFs = await this.bodyFont();
        if (isTextClick && line && !isCaption(line.text)) {
          if (line.fs > bodyFs * 1.18) {
            return; // section or paper heading
          }
          if (this.bodyLike(page, line, this.column(page, point.x), bodyFs)) {
            return; // normal body-text click: leave selection alone
          }
        }

        const block = this.blockAround(page, point, line, bodyFs);
        if (!block) {
          log("click bail: no block");
          return;
        }

        const cap = await this.findCaption(page, block);
        log(
          `pin page=${pageIndex} rect=${block.x0.toFixed(0)},${block.y0.toFixed(0)},${block.x1.toFixed(
            0
          )},${block.y1.toFixed(0)} caption=${cap ? cap.label : "none"}`
        );
        await this.pin(pageIndex, block, cap);
      } catch (err) {
        this.errors.push("click: " + (err && err.stack ? err.stack : err));
        log("click error " + err);
      }
    }

    /* ---------------- page analysis ---------------- */

    async analyze(pageIndex) {
      const cached = lruGet(this.pageCache, pageIndex);
      if (cached !== undefined) return cached;
      const doc = this.pdfDocument();
      if (!doc) return null;
      const page = await doc.getPage(pageIndex + 1);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const sc = getScanner();
      let data;
      if (sc && typeof sc.extractPageData === "function") {
        data = sc.extractPageData(pageIndex, vp, tc);
      } else {
        const items = [];
        for (const it of tc.items) {
          if (!it.str || !it.str.trim() || !it.width) continue;
          const t = it.transform;
          if (!t || t.length < 6) continue;
          if (Math.abs(t[1]) > Math.abs(t[0]) * 0.3) continue; // skip vertical/rotated watermarks
          const fs = Math.hypot(t[0], t[1]) || it.height || 10;
          const x0 = t[4];
          const base = t[5];
          items.push({
            str: it.str,
            x0,
            x1: x0 + it.width,
            y0: base - fs * 0.22,
            y1: base + fs * 0.8,
            base,
            fs,
          });
        }
        items.sort((a, b) => b.base - a.base || a.x0 - b.x0);
        const lines = [];
        for (const it of items) {
          const last = lines[lines.length - 1];
          if (last && Math.abs(last.base - it.base) <= Math.max(1.5, Math.min(last.fs, it.fs) * 0.45)) {
            last.items.push(it);
            last.fs = Math.max(last.fs, it.fs);
          } else {
            lines.push({ base: it.base, fs: it.fs, items: [it] });
          }
        }
        const outLines = [];
        const pushRun = (run, base, fs) => {
          if (!run.length) return;
          const its = run.sort((a, b) => a.x0 - b.x0);
          let text = "";
          let prev = null;
          for (const it of its) {
            if (prev) {
              const gap = it.x0 - prev.x1;
              if (gap > Math.min(prev.fs, it.fs) * 0.18 && !/\s$/.test(text) && !/^\s/.test(it.str)) text += " ";
            }
            text += it.str;
            prev = it;
          }
          text = text.replace(/\s+/g, " ").trim();
          if (!text) return;
          outLines.push({
            text,
            x0: Math.min.apply(null, its.map((i) => i.x0)),
            x1: Math.max.apply(null, its.map((i) => i.x1)),
            y0: Math.min.apply(null, its.map((i) => i.y0)),
            y1: Math.max.apply(null, its.map((i) => i.y1)),
            base,
            fs,
          });
        };
        for (const l of lines) {
          const its = l.items.sort((a, b) => a.x0 - b.x0);
          // Split a baseline into separate lines across column gaps
          let run = [];
          for (const it of its) {
            const prev = run[run.length - 1];
            if (prev && it.x0 - prev.x1 > Math.max(28, it.fs * 2.4)) {
              pushRun(run, l.base, l.fs);
              run = [];
            }
            run.push(it);
          }
          pushRun(run, l.base, l.fs);
        }
        outLines.sort((a, b) => b.y1 - a.y1 || a.x0 - b.x0);
        const filtered = outLines.filter(
          (l) => isCaption(l.text) || (l.y0 <= vp.height * 0.93 && l.y1 >= vp.height * 0.06)
        );
        const coreLines = filtered.length ? filtered : outLines;
        const xs0 = coreLines.length
          ? Math.min.apply(null, coreLines.map((l) => l.x0))
          : vp.width * 0.05;
        const xs1 = coreLines.length
          ? Math.max.apply(null, coreLines.map((l) => l.x1))
          : vp.width * 0.95;
        const ys0 = coreLines.length
          ? Math.min.apply(null, coreLines.map((l) => l.y0))
          : vp.height * 0.05;
        const ys1 = coreLines.length
          ? Math.max.apply(null, coreLines.map((l) => l.y1))
          : vp.height * 0.95;
        data = {
          pageIndex,
          width: vp.width,
          height: vp.height,
          lines: coreLines,
          contentX0: xs0,
          contentX1: xs1,
          contentY0: ys0,
          contentY1: ys1,
        };
      }
      lruSet(this.pageCache, pageIndex, data, this.maxPageCache);
      return data;
    }

    async bodyFont() {
      if (this._bodyFs) return this._bodyFs;
      if (this._bodyFsPromise) return this._bodyFsPromise;
      this._bodyFsPromise = (async () => {
        try {
          const doc = this.pdfDocument();
          const n = Math.min(doc.numPages, 6);
          const datas = await Promise.all(
            Array.from({ length: n }, (_, i) => this.analyze(i).catch(() => null))
          );
          const sc = getScanner();
          if (sc && typeof sc.estimateBodyFont === "function") {
            this._bodyFs = sc.estimateBodyFont(datas);
          } else {
            const counts = new Map();
            for (const p of datas) {
              if (!p) continue;
              for (const l of p.lines) {
                const col = this.column(p, l.x0);
                const colW = col.x1 - col.x0;
                if (l.x1 - l.x0 < colW * 0.6) continue;
                if (l.fs < 6.5) continue;
                const k = Math.round(l.fs * 2) / 2;
                counts.set(k, (counts.get(k) || 0) + 1);
              }
            }
            let best = 0;
            let bestN = 0;
            for (const [k, v] of counts) {
              if (v > bestN) {
                bestN = v;
                best = k;
              }
            }
            this._bodyFs = best || 9;
          }
        } catch (e) {
          this._bodyFs = 9;
        }
        log("body font = " + this._bodyFs);
        return this._bodyFs;
      })();
      return this._bodyFsPromise;
    }

    column(page, x) {
      const sc = getScanner();
      if (sc && typeof sc.column === "function") return sc.column(page, x);
      const mid = page.width / 2;
      const fullW = page.contentX1 - page.contentX0;
      const minLineW = Math.max(80, fullW * 0.3);
      let leftMax = -Infinity;
      let rightMin = Infinity;
      let leftCount = 0;
      let rightCount = 0;
      let crossCount = 0;
      for (const l of page.lines) {
        const lw = l.x1 - l.x0;
        if (!isCaption(l.text) && l.x0 < mid - 40 && l.x1 > mid + 40 && lw >= fullW * 0.65) {
          crossCount++;
        }
        if (lw < minLineW) continue;
        if (l.x1 <= mid + 8) {
          leftMax = Math.max(leftMax, l.x1);
          leftCount++;
        } else if (l.x0 >= mid - 8) {
          rightMin = Math.min(rightMin, l.x0);
          rightCount++;
        }
      }
      if (
        leftCount >= 3 &&
        rightCount >= 3 &&
        crossCount < leftCount + rightCount &&
        Number.isFinite(leftMax) &&
        Number.isFinite(rightMin) &&
        rightMin - leftMax > 12 &&
        leftMax > page.contentX0 + 30 &&
        rightMin < page.contentX1 - 30
      ) {
        return x <= (leftMax + rightMin) / 2
          ? { x0: page.contentX0, x1: leftMax }
          : { x0: rightMin, x1: page.contentX1 };
      }
      return { x0: page.contentX0, x1: page.contentX1 };
    }

    bodyLike(page, l, col, bodyFs) {
      const sc = getScanner();
      if (sc && typeof sc.bodyLike === "function") return sc.bodyLike(page, l, col, bodyFs);
      const colW = col.x1 - col.x0;
      const w = l.x1 - l.x0;
      if (w < colW * 0.5) return false;
      if (Math.abs(l.fs - bodyFs) > Math.max(0.9, bodyFs * 0.16)) return false;
      const leftAligned = Math.abs(l.x0 - col.x0) <= 14;
      const rightFull = Math.abs(l.x1 - col.x1) <= 14;
      if (!leftAligned) return false;
      if (!rightFull && w < colW * 0.8) return false;
      return true;
    }

    isBodyText(page, l, col, bodyFs) {
      return this.bodyLike(page, l, col, bodyFs);
    }

    captionBlocks(page) {
      const sc = getScanner();
      if (sc && typeof sc.captionBlocks === "function") return sc.captionBlocks(page);
      if (!page._captionBlocks) {
        page._captionBlocks = page.lines
          .filter((l) => isCaption(l.text))
          .map((l) => this.makeCaption(page, l));
      }
      return page._captionBlocks;
    }

    _computeBlock(page, probeX, probeY, line, bodyFs, allCaps) {
      const col = this.column(page, probeX);
      const colW = col.x1 - col.x0;
      const inAnyCap = (l) =>
        allCaps.some(
          (c) =>
            l.y1 <= c.blockY1 + 1 &&
            l.y0 >= c.blockY0 - 1 &&
            overlapWidth(l.x0, l.x1, c.blockX0, c.blockX1) > 4
        );

      // --- figure-dominant page: capture the whole figure, bound by captions ---
      const bodyInCol = page.lines.filter(
        (l) =>
          !inAnyCap(l) &&
          l.x1 - l.x0 >= colW * 0.5 &&
          Math.abs(l.fs - bodyFs) <= Math.max(0.9, bodyFs * 0.16) &&
          overlapWidth(l.x0, l.x1, col.x0, col.x1) >= (l.x1 - l.x0) * 0.5
      );
      if (bodyInCol.length < 6) {
        let top = page.height * 0.925;
        let bottom = page.height * 0.05;
        for (const cap of allCaps) {
          if (cap.blockY1 <= probeY + 1) bottom = Math.max(bottom, cap.blockY1 + 2);
          else if (cap.blockY0 >= probeY - 1) top = Math.min(top, cap.blockY0 - 2);
        }
        const x0 = Math.max(0, page.contentX0 - 2);
        const x1 = Math.min(page.width, page.contentX1 + 2);
        if (top - bottom < 36) return null;
        return { x0, y0: bottom, x1, y1: top };
      }

      // --- normal page: use body-text and caption-block boundaries per column ---
      const cands = page.lines.filter(
        (l) =>
          l !== line &&
          !inAnyCap(l) &&
          overlapWidth(l.x0, l.x1, col.x0, col.x1) >= (l.x1 - l.x0) * 0.5 &&
          this.bodyLike(page, l, col, bodyFs)
      );
      const body = cands.filter((l) =>
        cands.some((o) => o !== l && Math.abs(o.y0 - l.y0) < Math.max(l.fs, o.fs) * 2.2)
      );
      const above = body.filter((l) => l.y0 >= probeY);
      const below = body.filter((l) => l.y1 <= probeY);

      let top = above.length ? Math.min.apply(null, above.map((l) => l.y0)) - 1 : page.height * 0.925;
      let bottom = below.length ? Math.max.apply(null, below.map((l) => l.y1)) + 1 : page.height * 0.05;

      const colCaps = allCaps.filter((c) => overlapWidth(c.blockX0, c.blockX1, col.x0, col.x1) > 8);
      for (const cap of colCaps) {
        if (cap.blockY1 <= probeY + 1) {
          bottom = Math.max(bottom, cap.blockY1 + 2);
        } else if (cap.blockY0 >= probeY - 1) {
          top = Math.min(top, cap.blockY0 - 2);
        }
      }

      const fullW = page.contentX1 - page.contentX0;
      const isTwoCol = fullW > 80 && colW < fullW * 0.75;
      let spanFull = !isTwoCol;

      if (isTwoCol && top - bottom >= 26) {
        const otherX = col.x0 <= page.contentX0 + 8 ? page.contentX1 - 8 : page.contentX0 + 8;
        const otherCol = this.column(page, otherX);
        const otherCands = page.lines.filter(
          (l) =>
            !inAnyCap(l) &&
            overlapWidth(l.x0, l.x1, otherCol.x0, otherCol.x1) >= (l.x1 - l.x0) * 0.5 &&
            this.bodyLike(page, l, otherCol, bodyFs)
        );
        const otherBody = otherCands.filter((l) =>
          otherCands.some((o) => o !== l && Math.abs(o.y0 - l.y0) < Math.max(l.fs, o.fs) * 2.2)
        );
        const otherAbove = otherBody.filter((l) => l.y0 >= probeY);
        const otherBelow = otherBody.filter((l) => l.y1 <= probeY);
        let otherTop = otherAbove.length
          ? Math.min.apply(null, otherAbove.map((l) => l.y0)) - 1
          : page.height * 0.925;
        let otherBottom = otherBelow.length
          ? Math.max.apply(null, otherBelow.map((l) => l.y1)) + 1
          : page.height * 0.05;

        const otherCaps = allCaps.filter(
          (c) => overlapWidth(c.blockX0, c.blockX1, otherCol.x0, otherCol.x1) > 8
        );
        for (const cap of otherCaps) {
          if (cap.blockY1 <= probeY + 1) {
            otherBottom = Math.max(otherBottom, cap.blockY1 + 2);
          } else if (cap.blockY0 >= probeY - 1) {
            otherTop = Math.min(otherTop, cap.blockY0 - 2);
          }
        }

        const sharedTop = Math.min(top, otherTop);
        const sharedBottom = Math.max(bottom, otherBottom);
        const sideBySideSeparateCaps =
          colCaps.some((c) => c.blockX1 <= col.x1 + 10 && Math.abs(c.blockY1 - bottom) < 40) &&
          otherCaps.some(
            (c) => c.blockX0 >= otherCol.x0 - 10 && Math.abs(c.blockY1 - otherBottom) < 40
          );

        if (
          !sideBySideSeparateCaps &&
          sharedTop - sharedBottom >= Math.max(36, (top - bottom) * 0.55)
        ) {
          spanFull = true;
          top = sharedTop;
          bottom = sharedBottom;
        }
      }

      const x0 = Math.max((spanFull ? page.contentX0 : col.x0) - 4, 0);
      const x1 = Math.min((spanFull ? page.contentX1 : col.x1) + 4, page.width);
      if (top - bottom < 26) return null;
      if (x1 - x0 < 40) return null;
      return { x0, y0: bottom, x1, y1: top };
    }

    blockAround(page, point, line, bodyFs) {
      const sc = getScanner();
      if (sc && typeof sc.blockAround === "function") return sc.blockAround(page, point, line, bodyFs);
      const allCaps = this.captionBlocks(page);
      const clickedCap = allCaps.find(
        (c) =>
          point.x >= c.blockX0 - 6 &&
          point.x <= c.blockX1 + 6 &&
          point.y >= c.blockY0 - 3 &&
          point.y <= c.blockY1 + 3
      );
      if (clickedCap) {
        const primaryY =
          clickedCap.kind === "table" ? clickedCap.blockY0 - 16 : clickedCap.blockY1 + 16;
        const fallbackY =
          clickedCap.kind === "table" ? clickedCap.blockY1 + 16 : clickedCap.blockY0 - 16;
        return (
          this._computeBlock(page, point.x, primaryY, null, bodyFs, allCaps) ||
          this._computeBlock(page, point.x, fallbackY, null, bodyFs, allCaps)
        );
      }
      return this._computeBlock(page, point.x, point.y, line, bodyFs, allCaps);
    }

    nearestCaption(page, block) {
      const sc = getScanner();
      if (sc && typeof sc.nearestCaption === "function") return sc.nearestCaption(page, block);
      const caps = this.captionBlocks(page);
      let best = null;
      let bestScore = Infinity;
      for (const c of caps) {
        if (overlapWidth(c.blockX0, c.blockX1, block.x0 - 12, block.x1 + 12) <= 0) continue;
        let d = 0;
        if (c.blockY1 < block.y0) {
          d = block.y0 - c.blockY1;
        } else if (c.blockY0 > block.y1) {
          d = c.blockY0 - block.y1;
        }
        if (d > 160) continue;
        const natural =
          c.kind === "table" ? c.blockY0 >= block.y1 - 8 : c.blockY1 <= block.y0 + 8;
        const score = d + (natural ? 0 : 80);
        if (score < bestScore) {
          bestScore = score;
          best = c;
        }
      }
      return best;
    }

    async findCaption(page, block) {
      const same = this.nearestCaption(page, block);
      if (same) return same;
      const doc = this.pdfDocument();
      for (const idx of [page.pageIndex - 1, page.pageIndex + 1]) {
        if (idx < 0 || idx >= doc.numPages) continue;
        let p;
        try {
          p = await this.analyze(idx);
        } catch (e) {
          continue;
        }
        const caps = p.lines.filter((l) => isCaption(l.text));
        if (!caps.length) continue;
        const edge = idx < page.pageIndex ? caps[caps.length - 1] : caps[0];
        const nearEdge =
          idx < page.pageIndex ? edge.y0 < p.height * 0.45 : edge.y1 > p.height * 0.55;
        if (!nearEdge) continue;
        log("caption from adjacent page " + (idx + 1));
        return this.makeCaption(p, edge);
      }
      return null;
    }

    makeCaption(page, line) {
      const sc = getScanner();
      if (sc && typeof sc.makeCaption === "function") return sc.makeCaption(page, line);
      const kind = captionKind(line.text);
      const category = captionCategory(line.text);
      const fs = line.fs;
      const col = this.column(page, line.x0);
      const spanRight = Math.max(line.x1 + 24, col.x1 + 8);
      const usedLines = [line];
      const parts = [line.text];
      let prev = line;

      // continue down the same column
      const sameCol = page.lines
        .filter((l) => l !== line && l.y0 < line.y1 + 1 && Math.abs(l.x0 - line.x0) <= fs * 3)
        .sort((a, b) => b.y1 - a.y1);

      const maxGap = kind === "table" ? Math.max(6, fs * 1.25) : Math.max(8, fs * 1.8);
      for (const l of sameCol) {
        if (l.y1 > prev.y0 + 1) continue; // must sit below the previous line
        if (isCaption(l.text)) break;
        const gap = prev.y0 - l.y1;
        if (gap > maxGap) break;
        if (l.fs > fs * 1.3) break;
        if (kind === "table") {
          const hasSiblingCell = page.lines.some(
            (o) =>
              o !== l &&
              Math.abs(o.base - l.base) <= 2.5 &&
              o.x0 >= line.x0 - 12 &&
              o.x0 <= spanRight
          );
          if (hasSiblingCell) break;
        }
        parts.push(l.text);
        usedLines.push(l);
        prev = l;
        if (parts.length >= 45) break;
      }

      // two-column caption: pick up the other column within the same block (figures only)
      if (kind !== "table") {
        const mid = page.width / 2;
        const leftCol = line.x0 < mid;
        const blockTop = line.y1 + 1;
        const blockBottom = prev.y0 - 2;
        const other = page.lines
          .filter(
            (l) =>
              l !== line &&
              (leftCol ? l.x0 >= mid - 10 : l.x1 <= mid + 10) &&
              l.y0 >= blockBottom &&
              l.y1 <= blockTop &&
              !isCaption(l.text) &&
              Math.abs(l.fs - fs) <= Math.max(1.2, fs * 0.3)
          )
          .sort((a, b) => b.y1 - a.y1);
        for (const l of other) {
          parts.push(l.text);
          usedLines.push(l);
          if (parts.length >= 90) break;
        }
      }

      const text = parts.join(" ").replace(/\s+/g, " ").trim();
      const m = text.match(/^([\s\S]{8,420}?[.。](?=\s|$))/);
      const title = m ? m[1] : text.slice(0, 240);

      return {
        kind,
        category,
        label: captionLabel(line.text),
        title,
        text,
        pageIndex: page.pageIndex,
        x0: line.x0,
        x1: line.x1,
        y0: line.y0,
        y1: line.y1,
        blockX0: Math.min.apply(null, usedLines.map((l) => l.x0)),
        blockX1: Math.max.apply(null, usedLines.map((l) => l.x1)),
        blockY0: Math.min.apply(null, usedLines.map((l) => l.y0)),
        blockY1: Math.max.apply(null, usedLines.map((l) => l.y1)),
      };
    }

    async scanAllFigures(seq) {
      const doc = this.pdfDocument();
      if (!doc || !doc.numPages) return [];
      const bodyFs = await this.bodyFont();
      const isCanceled = () => this._destroyed || (seq !== undefined && seq !== this._scanSeq);
      const sc = getScanner();
      if (sc && typeof sc.scanAllFigures === "function") {
        return await sc.scanAllFigures({
          numPages: doc.numPages,
          getPageData: (idx) => this.analyze(idx),
          bodyFs,
          isCanceled,
        });
      }
      // Built-in fallback when scanner.js is not loaded
      const results = [];
      for (let p = 0; p < doc.numPages; p++) {
        if (isCanceled()) return [];
        const page = await this.analyze(p);
        if (page) {
          const caps = this.captionBlocks(page);
          for (const cap of caps) {
            const probeX = (cap.blockX0 + cap.blockX1) / 2;
            const primaryY = cap.kind === "table" ? cap.blockY0 - 16 : cap.blockY1 + 16;
            const fallbackY = cap.kind === "table" ? cap.blockY1 + 16 : cap.blockY0 - 16;
            let rect = this._computeBlock(page, probeX, primaryY, null, bodyFs, caps);
            if (!rect || rect.y1 - rect.y0 < 45) {
              const alt = this._computeBlock(page, probeX, fallbackY, null, bodyFs, caps);
              if (alt && (!rect || alt.y1 - alt.y0 > rect.y1 - rect.y0)) rect = alt;
            }
            if (rect && rect.y1 - rect.y0 >= 36) {
              const cat = cap.category || captionCategory(cap.text || cap.label);
              results.push({
                id: `${p}:${Math.round(rect.y0)}:${cap.label}`,
                figPageIndex: p,
                rect,
                caption: cap,
                label: cap.label,
                kind: cap.kind,
                category: cat,
              });
            }
          }
        }
        if ((p + 1) % 4 === 0) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      return results;
    }

    /* ---------------- rendering ---------------- */

    async renderRegion(pageIndex, rect) {
      const key = [pageIndex, rect.x0, rect.y0, rect.x1, rect.y1]
        .map((v) => Math.round(v * 10) / 10)
        .join(":");
      const cached = lruGet(this.renderCache, key);
      if (cached !== undefined) return cached;

      const tempCanvases = [];
      try {
        const doc = this.pdfDocument();
        const page = await doc.getPage(pageIndex + 1);
        // Render in the PDF viewer's own document so embedded fonts resolve correctly
        let targetDoc = this.doc;
        for (const view of this.views()) {
          const app = this.app(view);
          if (app && app.pdfDocument === doc && view._iframeWindow && view._iframeWindow.document) {
            targetDoc = view._iframeWindow.document;
            break;
          }
        }
        const rw = rect.x1 - rect.x0;
        let scale = Math.min(3, Math.max(1.6, 1500 / Math.max(1, rw)));
        const baseVp = page.getViewport({ scale: 1 });
        const area = baseVp.width * scale * (baseVp.height * scale);
        if (area > 26e6) scale = Math.max(1.2, Math.sqrt(26e6 / (baseVp.width * baseVp.height)));

        const vp = page.getViewport({ scale });
        const canvas = targetDoc.createElement("canvas");
        tempCanvases.push(canvas);
        canvas.width = Math.max(1, Math.ceil(vp.width));
        canvas.height = Math.max(1, Math.ceil(vp.height));
        const ctx = canvas.getContext("2d", { alpha: false });
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;

        const [ax, ay] = vp.convertToViewportPoint(rect.x0, rect.y1);
        const [bx, by] = vp.convertToViewportPoint(rect.x1, rect.y0);
        const sx = Math.max(0, Math.min(ax, bx));
        const sy = Math.max(0, Math.min(ay, by));
        const sw = Math.min(canvas.width - sx, Math.abs(bx - ax));
        const sh = Math.min(canvas.height - sy, Math.abs(by - ay));

        const crop = targetDoc.createElement("canvas");
        tempCanvases.push(crop);
        crop.width = Math.max(1, Math.floor(sw));
        crop.height = Math.max(1, Math.floor(sh));
        const cctx = crop.getContext("2d", { alpha: false });
        cctx.fillStyle = "#ffffff";
        cctx.fillRect(0, 0, crop.width, crop.height);
        cctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, crop.width, crop.height);

        // trim near-white margins and reject blank/trivial crops
        let trimmed = crop;
        let validCrop = true;
        try {
          const img = cctx.getImageData(0, 0, crop.width, crop.height);
          const d = img.data;
          const W = crop.width;
          const H = crop.height;
          let minX = W;
          let minY = H;
          let maxX = -1;
          let maxY = -1;
          let inkPixels = 0;
          for (let y = 0; y < H; y += 1) {
            for (let x = 0; x < W; x += 1) {
              const i = (y * W + x) * 4;
              if (d[i] < 246 || d[i + 1] < 246 || d[i + 2] < 246) {
                inkPixels += 1;
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
              }
            }
          }
          const contentW = maxX - minX + 1;
          const contentH = maxY - minY + 1;
          if (maxX <= minX || maxY <= minY || contentH < 36 || contentW < 48 || inkPixels < 100) {
            validCrop = false;
          } else {
            const pad = 6;
            const tx = Math.max(0, minX - pad);
            const ty = Math.max(0, minY - pad);
            const tw = Math.min(W - tx, contentW + pad * 2);
            const th = Math.min(H - ty, contentH + pad * 2);
            const t2 = targetDoc.createElement("canvas");
            tempCanvases.push(t2);
            t2.width = tw;
            t2.height = th;
            const c2 = t2.getContext("2d", { alpha: false });
            c2.fillStyle = "#ffffff";
            c2.fillRect(0, 0, tw, th);
            c2.drawImage(crop, tx, ty, tw, th, 0, 0, tw, th);
            trimmed = t2;
          }
        } catch (e) {
          log("trim failed " + e);
        }

        if (!validCrop) {
          lruSet(this.renderCache, key, null, this.maxRenderCache);
          return null;
        }

        const url = trimmed.toDataURL("image/png");
        lruSet(this.renderCache, key, url, this.maxRenderCache);
        return url;
      } finally {
        for (const c of tempCanvases) {
          c.width = 0;
          c.height = 0;
        }
      }
    }

    /* ---------------- lazy render queue (concurrency = 1) ---------------- */

    clearRenderQueue() {
      if (this._observer) {
        try {
          this._observer.disconnect();
        } catch (e) {}
        this._observer = null;
      }
      this._renderQueue.length = 0;
      this._renderQueueSet.clear();
    }

    setupLazyRender(feedEl, entries) {
      this.clearRenderQueue();
      this._cardEntries.clear();
      if (!entries || !entries.length) return;
      for (const entry of entries) {
        if (entry && entry.item && entry.item.id) {
          this._cardEntries.set(entry.item.id, entry);
        }
      }
      if (typeof window.IntersectionObserver === "function") {
        this._observer = new window.IntersectionObserver(
          (ioEntries) => {
            const batch = [];
            for (const ioEntry of ioEntries) {
              if (!ioEntry.isIntersecting) continue;
              const target = ioEntry.target;
              const id = target && target.dataset && target.dataset.fpId;
              const entry = id ? this._cardEntries.get(id) : null;
              if (entry && !entry.rendered) {
                if (this._observer && typeof this._observer.unobserve === "function") {
                  try {
                    this._observer.unobserve(target);
                  } catch (e) {}
                }
                batch.push(entry);
              }
            }
            // Push batch in reverse so LIFO queue renders visible cards top-to-bottom
            for (let i = batch.length - 1; i >= 0; i--) {
              const entry = batch[i];
              const id = entry.item && entry.item.id;
              if (id && this._renderQueueSet.has(id)) {
                const idx = this._renderQueue.indexOf(entry);
                if (idx !== -1) this._renderQueue.splice(idx, 1);
              } else if (id) {
                this._renderQueueSet.add(id);
              }
              this._renderQueue.push(entry);
            }
            if (batch.length) {
              this._drainRenderQueue();
            }
          },
          { root: feedEl || null, rootMargin: "450px 0px" }
        );
        for (const entry of entries) {
          if (entry && entry.cardEl && !entry.rendered) {
            this._observer.observe(entry.cardEl);
          }
        }
      } else {
        // Push in reverse order so top-to-bottom renders first when popping LIFO
        for (let i = entries.length - 1; i >= 0; i--) {
          const entry = entries[i];
          if (!entry || entry.rendered || !entry.item) continue;
          const id = entry.item.id;
          if (id) this._renderQueueSet.add(id);
          this._renderQueue.push(entry);
        }
        this._drainRenderQueue();
      }
    }

    enqueueRender(entry) {
      if (!entry || entry.rendered || this._destroyed || !entry.item) return;
      const id = entry.item.id;
      if (id && this._renderQueueSet.has(id)) {
        const idx = this._renderQueue.indexOf(entry);
        if (idx !== -1) this._renderQueue.splice(idx, 1);
      } else if (id) {
        this._renderQueueSet.add(id);
      }
      this._renderQueue.push(entry);
      this._drainRenderQueue();
    }

    async _drainRenderQueue() {
      if (this._renderRunning) return;
      this._renderRunning = true;
      try {
        while (this._renderQueue.length && !this._destroyed) {
          const entry = this._renderQueue.pop();
          if (!entry || !entry.item) continue;
          if (entry.item.id) this._renderQueueSet.delete(entry.item.id);
          if (entry.rendered) continue;
          if (entry.scanSeq !== undefined && entry.scanSeq !== this._scanSeq) continue;

          let url = null;
          try {
            url = await this.renderRegion(entry.item.figPageIndex, entry.item.rect);
          } catch (e) {
            log("lazy render error " + e);
            url = null;
          }
          if (this._destroyed) break;
          if (entry.scanSeq !== undefined && entry.scanSeq !== this._scanSeq) continue;

          entry.rendered = true;
          if (!url) {
            entry.item._empty = true;
            if (entry.cardEl) {
              const cls = entry.cardEl.className || "";
              if (!/\bfp-card-empty\b/.test(cls)) {
                entry.cardEl.className = (cls + " fp-card-empty").trim();
              }
              entry.cardEl.style.display = "none";
            }
            if (typeof this._onCardEmpty === "function") {
              this._onCardEmpty(entry);
            }
          } else {
            entry.url = url;
            if (entry.imgEl) {
              entry.imgEl.src = url;
              entry.imgEl.style.width = Math.round(this.zoom * 100) + "%";
              entry.imgEl.style.display = "";
            }
            if (entry.placeholderEl) {
              entry.placeholderEl.style.display = "none";
            }
          }
          await new Promise((r) => setTimeout(r, 0));
        }
      } finally {
        this._renderRunning = false;
      }
    }

    _onCardEmpty(entry) {
      if (!this.panel || !this.panel.isConnected) return;
      this.renderGalleryNav();
    }

    async openGallery() {
      this.maxPageCache = Math.max(this.maxPageCache, 60);
      this.maxRenderCache = Math.max(this.maxRenderCache, 24);
      this.ensurePanel();
      this.applyLayout();
      this.setMode("gallery");

      const seq = ++this._scanSeq;
      this.clearRenderQueue();

      const feed = this.panel.querySelector(".fp-feed");
      if (feed) {
        feed.innerHTML = '<div class="fp-empty">正在扫描全篇图表…</div>';
      }
      const badge = this.panel.querySelector(".fp-badge");
      if (badge) badge.textContent = "全部图表";

      const items = await this.scanAllFigures(seq);
      if (this._destroyed || seq !== this._scanSeq) return [];
      this.galleryItems = items || [];
      this._hasScanned = true;
      if (
        this.activeFilter !== "all" &&
        !this.galleryItems.some((it) => it.category === this.activeFilter)
      ) {
        this.activeFilter = "all";
      }
      this.renderGallery();
      return this.galleryItems;
    }

    setMode(mode) {
      this.mode = mode === "gallery" ? "gallery" : "single";
      if (!this.panel || !this.panel.isConnected) return;
      const isGallery = this.mode === "gallery";
      const backBtn = this.panel.querySelector(".fp-back");
      const pageEl = this.panel.querySelector(".fp-page");
      const toSingleBtn = this.panel.querySelector(".fp-to-single");
      const jumpBtn = this.panel.querySelector(".fp-jump");
      const galleryView = this.panel.querySelector(".fp-gallery-view");
      const canvasWrap = this.panel.querySelector(".fp-canvas-wrap");
      const captionEl = this.panel.querySelector(".fp-caption");

      if (backBtn) backBtn.style.display = isGallery ? "none" : "";
      if (pageEl) pageEl.style.display = isGallery ? "none" : "";
      if (toSingleBtn) toSingleBtn.style.display = isGallery && this.pinned ? "" : "none";
      if (jumpBtn) jumpBtn.style.display = isGallery ? "none" : "";
      if (galleryView) galleryView.style.display = isGallery ? "flex" : "none";
      if (canvasWrap) canvasWrap.style.display = isGallery ? "none" : "";
      if (captionEl) captionEl.style.display = isGallery ? "none" : "";

      if (isGallery) {
        const validCount = this.galleryItems.filter((it) => !it._empty).length;
        const badge = this.panel.querySelector(".fp-badge");
        if (badge) badge.textContent = "全部图表 (" + validCount + ")";
      } else if (this.pinned) {
        this.renderCaption(this.pinned.caption, this.pinned.pageIndex);
      }
    }

    renderGalleryNav() {
      if (!this.panel || !this.panel.isConnected) return;
      const validItems = this.galleryItems.filter((it) => !it._empty);
      if (this.mode === "gallery") {
        const badge = this.panel.querySelector(".fp-badge");
        if (badge) badge.textContent = "全部图表 (" + validItems.length + ")";
      }

      const counts = { figure: 0, table: 0, supp: 0 };
      for (const it of validItems) {
        const cat = it.category || "figure";
        if (counts[cat] !== undefined) counts[cat]++;
        else counts.figure++;
      }
      const presentCats = ["figure", "table", "supp"].filter((c) => counts[c] > 0);
      const filtersEl = this.panel.querySelector(".fp-filters");
      if (filtersEl) {
        filtersEl.innerHTML = "";
        if (presentCats.length >= 2) {
          filtersEl.style.display = "flex";
          const defs = [
            { key: "all", label: "全部 (" + validItems.length + ")" },
            { key: "figure", label: "图 (" + counts.figure + ")", count: counts.figure },
            { key: "table", label: "表 (" + counts.table + ")", count: counts.table },
            { key: "supp", label: "补充 (" + counts.supp + ")", count: counts.supp },
          ];
          for (const d of defs) {
            if (d.key !== "all" && !d.count) continue;
            const btn = this.doc.createElement("button");
            btn.className =
              "fp-filter-btn" + (this.activeFilter === d.key ? " fp-filter-active" : "");
            btn.dataset.filter = d.key;
            btn.textContent = d.label;
            btn.addEventListener("click", () => this.setFilter(d.key));
            filtersEl.append(btn);
          }
        } else {
          filtersEl.style.display = "none";
        }
      }

      const filtered =
        this.activeFilter === "all"
          ? validItems
          : validItems.filter((it) => (it.category || "figure") === this.activeFilter);
      const chipsEl = this.panel.querySelector(".fp-chips");
      if (chipsEl) {
        chipsEl.innerHTML = "";
        if (!filtered.length) {
          chipsEl.style.display = "none";
        } else {
          chipsEl.style.display = "flex";
          for (const item of filtered) {
            const chip = this.doc.createElement("button");
            chip.className = "fp-chip";
            chip.dataset.fpId = item.id;
            chip.textContent = item.label || "Figure";
            chip.addEventListener("click", () => this.highlightCard(item.id));
            chipsEl.append(chip);
          }
        }
      }
    }

    setFilter(cat) {
      this.activeFilter = cat || "all";
      if (!this.panel || !this.panel.isConnected) return;
      this.renderGalleryNav();
      for (const entry of this._cardEntries.values()) {
        if (!entry || !entry.cardEl || !entry.item) continue;
        if (entry.item._empty) {
          entry.cardEl.style.display = "none";
          continue;
        }
        const visible =
          this.activeFilter === "all" || (entry.item.category || "figure") === this.activeFilter;
        entry.cardEl.style.display = visible ? "" : "none";
        if (visible && !entry.rendered && typeof window.IntersectionObserver !== "function") {
          this.enqueueRender(entry);
        }
      }
    }

    highlightCard(id) {
      if (!this.panel || !this.panel.isConnected) return;
      const cards = this.panel.querySelectorAll(".fp-card");
      for (const c of cards) {
        c.className = (c.className || "").replace(/\bfp-card-active\b/g, "").replace(/\s+/g, " ").trim();
      }
      const entry = this._cardEntries.get(id);
      if (entry && entry.cardEl) {
        entry.cardEl.className = ((entry.cardEl.className || "") + " fp-card-active").trim();
        if (typeof entry.cardEl.scrollIntoView === "function") {
          entry.cardEl.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }
    }

    renderGallery() {
      if (!this.panel || !this.panel.isConnected) return;
      this.renderGalleryNav();
      const feed = this.panel.querySelector(".fp-feed");
      if (!feed) return;
      feed.innerHTML = "";
      this.clearRenderQueue();
      this._cardEntries.clear();

      const validItems = this.galleryItems.filter((it) => !it._empty);
      if (!validItems.length) {
        const empty = this.doc.createElement("div");
        empty.className = "fp-empty";
        empty.textContent = "未自动识别到标准图注（Fig. / Table）— 可直接在左侧点击任意图表手动钉住";
        feed.append(empty);
        return;
      }

      const entries = [];
      const seq = this._scanSeq;
      for (const item of validItems) {
        const cardEl = this.doc.createElement("div");
        cardEl.className = "fp-card";
        cardEl.dataset.fpId = item.id;
        cardEl.dataset.category = item.category || "figure";
        const visible =
          this.activeFilter === "all" || (item.category || "figure") === this.activeFilter;
        if (!visible) cardEl.style.display = "none";

        const head = this.doc.createElement("div");
        head.className = "fp-card-head";
        const labelEl = this.doc.createElement("span");
        labelEl.className = "fp-card-label";
        labelEl.textContent = item.label || "Figure";
        const pageEl = this.doc.createElement("span");
        pageEl.className = "fp-card-page";
        const samePage = !item.caption || item.caption.pageIndex === item.figPageIndex;
        pageEl.textContent = samePage
          ? "p." + (item.figPageIndex + 1)
          : "p." + (item.figPageIndex + 1) + " · 图注 p." + (item.caption.pageIndex + 1);
        const spacer = this.doc.createElement("span");
        spacer.className = "fp-spacer";
        const jumpBtn = this.doc.createElement("button");
        jumpBtn.className = "fp-btn fp-card-jump";
        jumpBtn.title = "定位到原文";
        jumpBtn.textContent = "⌖";
        jumpBtn.addEventListener("click", () => this.jumpToTarget(item.figPageIndex, item.rect));
        head.append(labelEl, pageEl, spacer, jumpBtn);

        const imgWrap = this.doc.createElement("div");
        imgWrap.className = "fp-card-img-wrap";
        const placeholderEl = this.doc.createElement("div");
        placeholderEl.className = "fp-card-placeholder";
        if (item.rect) {
          const rw = Math.max(1, item.rect.x1 - item.rect.x0);
          const rh = Math.max(1, item.rect.y1 - item.rect.y0);
          placeholderEl.style.minHeight =
            Math.max(120, Math.min(520, Math.round(320 * (rh / rw)))) + "px";
        }
        placeholderEl.textContent = "正在加载…";
        const imgEl = this.doc.createElement("img");
        imgEl.className = "fp-card-img";
        imgEl.style.display = "none";
        imgEl.style.width = Math.round(this.zoom * 100) + "%";
        imgWrap.append(placeholderEl, imgEl);

        const capWrap = this.doc.createElement("div");
        capWrap.className = "fp-card-cap";
        const capTextEl = this.doc.createElement("div");
        capTextEl.className = "fp-card-cap-text";
        const full = (item.caption && item.caption.text) || "";
        const title = (item.caption && item.caption.title) || full;
        capTextEl.textContent = title;
        capWrap.append(capTextEl);

        const hasMore = full.length > title.length + 8;
        if (hasMore) {
          let expanded = false;
          const expandBtn = this.doc.createElement("button");
          expandBtn.className = "fp-expand";
          expandBtn.textContent = "展开图注";
          expandBtn.addEventListener("click", () => {
            expanded = !expanded;
            capTextEl.textContent = expanded ? full : title;
            expandBtn.textContent = expanded ? "收起图注" : "展开图注";
          });
          capWrap.append(expandBtn);
        }

        cardEl.append(head, imgWrap, capWrap);
        feed.append(cardEl);

        const entry = {
          scanSeq: seq,
          rendered: false,
          url: null,
          item,
          cardEl,
          imgEl,
          placeholderEl,
        };
        imgWrap.addEventListener("click", () => this.openSingleFromCard(entry));
        entries.push(entry);
      }

      this.setupLazyRender(feed, entries);
    }

    async openSingleFromCard(entry) {
      if (!entry || !entry.item) return;
      const feed = this.panel && this.panel.querySelector(".fp-feed");
      if (feed) {
        this._galleryScrollTop = feed.scrollTop || 0;
      }
      const { figPageIndex, rect, caption } = entry.item;
      this.pinned = { pageIndex: figPageIndex, rect, caption };
      this.captionExpanded = false;
      this.ensurePanel();
      this.setMode("single");
      this.applyLayout();
      if (entry.url) {
        this.setImage(entry.url);
        this.renderCaption(caption, figPageIndex);
        return;
      }
      this.setLoading();
      const seq = ++this._pinSeq;
      const url = await this.renderRegion(figPageIndex, rect);
      if (seq !== this._pinSeq || this._destroyed || !url) return;
      entry.url = url;
      entry.rendered = true;
      if (entry.imgEl) {
        entry.imgEl.src = url;
        entry.imgEl.style.display = "";
      }
      if (entry.placeholderEl) entry.placeholderEl.style.display = "none";
      this.setImage(url);
      this.renderCaption(caption, figPageIndex);
    }

    async returnToGallery() {
      if (!this._hasScanned) {
        return this.openGallery();
      }
      this.ensurePanel();
      this.setMode("gallery");
      this.applyLayout();
      const feed = this.panel && this.panel.querySelector(".fp-feed");
      if (feed) {
        feed.scrollTop = this._galleryScrollTop || 0;
      }
    }

    findMatchingGalleryItem(pageIndex, rect, caption) {
      const capLabel = caption && caption.label ? caption.label : null;
      for (const item of this.galleryItems) {
        if (!item || item._empty) continue;
        if (capLabel && ((item.caption && item.caption.label === capLabel) || item.label === capLabel)) {
          return item;
        }
        if (
          item.figPageIndex === pageIndex &&
          rect &&
          item.rect &&
          overlapWidth(rect.x0, rect.x1, item.rect.x0, item.rect.x1) > 0 &&
          overlapWidth(rect.y0, rect.y1, item.rect.y0, item.rect.y1) > 0
        ) {
          return item;
        }
      }
      return null;
    }

    /* ---------------- pinning / panel ---------------- */

    async pin(pageIndex, rect, caption) {
      // When panel is open in gallery mode, try syncing to matching card first
      if (this.panel && this.panel.isConnected && this.mode === "gallery") {
        const matched = this.findMatchingGalleryItem(pageIndex, rect, caption);
        if (matched) {
          if (this.activeFilter !== "all" && (matched.category || "figure") !== this.activeFilter) {
            this.setFilter("all");
          }
          this.highlightCard(matched.id);
          return;
        }
        const feed = this.panel.querySelector(".fp-feed");
        if (feed) this._galleryScrollTop = feed.scrollTop || 0;
      }

      const seq = ++this._pinSeq;
      if (this.panel && this.panel.isConnected && this.mode === "single") {
        this.setLoading();
      }
      const url = await this.renderRegion(pageIndex, rect);
      if (seq !== this._pinSeq) return;
      if (!url) {
        if (this.panel && this.panel.isConnected && this.mode === "single" && this.pinned) {
          this.renderCaption(this.pinned.caption, this.pinned.pageIndex);
        }
        return;
      }
      this.pinned = { pageIndex, rect, caption };
      this.captionExpanded = false;
      this.ensurePanel();
      this.setMode("single");
      this.setImage(url);
      this.renderCaption(caption, pageIndex);
      this.applyLayout();
    }

    ensurePanel() {
      if (this.panel && this.panel.isConnected) return this.panel;
      const p = this.doc.createElement("div");
      p.id = "figurepin-panel";
      p.className = "figurepin-panel";
      p.innerHTML = [
        '<div class="fp-resizer"></div>',
        '<div class="fp-header">',
        '  <button class="fp-btn fp-back" title="返回全部图表">← 全部</button>',
        '  <span class="fp-badge">—</span>',
        '  <span class="fp-page"></span>',
        '  <button class="fp-btn fp-to-single" title="回到单图视图">单图</button>',
        '  <span class="fp-spacer"></span>',
        '  <button class="fp-btn fp-zoom-out" title="缩小">−</button>',
        '  <button class="fp-btn fp-zoom-in" title="放大">+</button>',
        '  <button class="fp-btn fp-jump" title="定位到原文">⌖</button>',
        '  <button class="fp-btn fp-close" title="关闭">✕</button>',
        "</div>",
        '<div class="fp-gallery-view"><div class="fp-filters"></div><div class="fp-chips"></div><div class="fp-feed"></div></div>',
        '<div class="fp-canvas-wrap"><img class="fp-img" alt="" /></div>',
        '<div class="fp-caption"><div class="fp-caption-text"></div><div class="fp-hint"></div></div>',
      ].join("");
      this.doc.body.append(p);
      this.panel = p;

      p.querySelector(".fp-back").addEventListener("click", () => this.returnToGallery());
      p.querySelector(".fp-to-single").addEventListener("click", () => {
        if (!this.pinned) return;
        const feed = p.querySelector(".fp-feed");
        if (feed) this._galleryScrollTop = feed.scrollTop || 0;
        this.setMode("single");
      });
      p.querySelector(".fp-close").addEventListener("click", () => this.hide());
      p.querySelector(".fp-zoom-in").addEventListener("click", () => this.setZoom(this.zoom * 1.25));
      p.querySelector(".fp-zoom-out").addEventListener("click", () => this.setZoom(this.zoom / 1.25));
      p.querySelector(".fp-jump").addEventListener("click", () => this.jumpToPinned());

      const wheelZoom = (e) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          this.setZoom(this.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12));
        }
      };
      p.querySelector(".fp-canvas-wrap").addEventListener("wheel", wheelZoom, {
        passive: false,
        signal: this._ac.signal,
      });
      p.querySelector(".fp-feed").addEventListener("wheel", wheelZoom, {
        passive: false,
        signal: this._ac.signal,
      });

      const resizer = p.querySelector(".fp-resizer");
      resizer.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        const startX = e.clientX;
        const startW = this.currentWidth();
        const move = (ev) => {
          const dx = startX - ev.clientX;
          const maxW = Math.max(280, Math.round(this.doc.documentElement.clientWidth * 0.6));
          this.panelWidth = Math.round(Math.max(280, Math.min(maxW, startW + dx)));
          this.applyLayout();
        };
        const up = () => {
          win.removeEventListener("pointermove", move, true);
          win.removeEventListener("pointerup", up, true);
        };
        const win = this.doc.defaultView;
        win.addEventListener("pointermove", move, { capture: true, signal: this._ac.signal });
        win.addEventListener("pointerup", up, { capture: true, signal: this._ac.signal });
      });

      this.setMode(this.mode || "single");
      return p;
    }

    currentWidth() {
      const clientW = (this.doc.documentElement && this.doc.documentElement.clientWidth) || 900;
      const maxW = Math.max(280, Math.round(clientW * 0.6));
      const desired = this.panelWidth || Math.max(300, Math.min(Math.round(clientW * 0.4), 720));
      return Math.max(280, Math.min(desired, maxW));
    }

    applyLayout() {
      if (!this.panel) return;
      const w = this.currentWidth();
      this.panel.style.width = w + "px";
      const split = this.doc.getElementById("split-view");
      if (split) split.style.insetInlineEnd = w + "px";
    }

    setLoading() {
      const cap = this.panel && this.panel.querySelector(".fp-caption-text");
      if (cap) cap.textContent = "正在渲染…";
      const hint = this.panel && this.panel.querySelector(".fp-hint");
      if (hint) hint.textContent = "";
    }

    setImage(url) {
      const img = this.panel.querySelector(".fp-img");
      img.src = url;
      this.setZoom(this.zoom);
    }

    setZoom(z) {
      this.zoom = Math.max(0.5, Math.min(4, z));
      const pct = Math.round(this.zoom * 100) + "%";
      const img = this.panel && this.panel.querySelector(".fp-img");
      if (img) {
        img.style.width = pct;
      }
      if (this.panel && typeof this.panel.querySelectorAll === "function") {
        for (const cimg of this.panel.querySelectorAll(".fp-card-img")) {
          cimg.style.width = pct;
        }
      }
    }

    renderCaption(caption, pageIndex) {
      const badge = this.panel.querySelector(".fp-badge");
      const pageEl = this.panel.querySelector(".fp-page");
      const textEl = this.panel.querySelector(".fp-caption-text");
      const hint = this.panel.querySelector(".fp-hint");
      badge.textContent = caption ? caption.label : "Figure";
      pageEl.textContent = "p." + (pageIndex + 1);

      const full = (caption && caption.text) || "";
      const title = (caption && caption.title) || full;
      const hasMore = full.length > title.length + 8;

      textEl.textContent = this.captionExpanded ? full : title;

      let toggle = this.panel.querySelector(".fp-caption .fp-expand") || this.panel.querySelector(".fp-caption").querySelector(".fp-expand");
      if (!toggle) {
        toggle = this.doc.createElement("button");
        toggle.className = "fp-expand";
        this.panel.querySelector(".fp-caption").append(toggle);
      }
      toggle.style.display = hasMore ? "" : "none";
      toggle.textContent = this.captionExpanded ? "收起图注" : "展开图注";
      toggle.onclick = () => {
        this.captionExpanded = !this.captionExpanded;
        this.renderCaption(caption, pageIndex);
      };

      if (caption && caption.text) {
        const same = caption.pageIndex === pageIndex;
        hint.textContent = same ? "" : "图注位于第 " + (caption.pageIndex + 1) + " 页";
      } else {
        hint.textContent = "未识别到图注 — 可点击图注文字再次尝试";
      }
    }

    jumpToTarget(pageIndex, rect) {
      try {
        const app = this.app(this.activeView());
        if (app && app.pdfViewer && typeof app.pdfViewer.scrollPageIntoView === "function" && rect) {
          app.pdfViewer.scrollPageIntoView({
            pageNumber: pageIndex + 1,
            destArray: [null, { name: "XYZ" }, rect.x0, rect.y1 + 20, null],
          });
          return;
        }
      } catch (e) {
        log("scrollPageIntoView failed " + e);
      }
      try {
        this.reader.navigate({ pageIndex });
      } catch (e) {
        log("navigate failed " + e);
      }
    }

    jumpToPinned() {
      if (!this.pinned) return;
      this.jumpToTarget(this.pinned.pageIndex, this.pinned.rect);
    }

    showLast() {
      if (!this.pinned) return false;
      this.ensurePanel();
      this.setMode("single");
      this.applyLayout();
      this.setZoom(this.zoom);
      return true;
    }

    async toggle() {
      if (this.panel && this.panel.isConnected) {
        this.hide();
        return;
      }
      await this.openGallery();
    }

    hide() {
      this.clearRenderQueue();
      if (this.panel) {
        this.panel.remove();
        this.panel = null;
      }
      const split = this.doc.getElementById("split-view");
      if (split) split.style.insetInlineEnd = "";
    }

    toast(msg) {
      const t = this.doc.createElement("div");
      t.className = "figurepin-toast";
      t.textContent = msg;
      this.doc.body.append(t);
      setTimeout(() => t.remove(), 2600);
    }

    bindGlobalKeys() {
      this.doc.addEventListener(
        "keydown",
        (e) => {
          if (e.key === "Escape" && this.panel && this.panel.isConnected) {
            this.hide();
          }
        },
        { capture: true, signal: this._ac.signal }
      );
      window.addEventListener(
        "resize",
        () => {
          if (this.panel && this.panel.isConnected) {
            this.applyLayout();
          }
        },
        { signal: this._ac.signal }
      );
    }

    /* ---------------- dev ---------------- */

    devClick(pageNumber, fx = 0.5, fy = 0.5) {
      const view = this.activeView();
      if (!view || !view._iframeWindow) return "no view";
      const d = view._iframeWindow.document;
      const pe = d.querySelector('.page[data-page-number="' + pageNumber + '"]');
      if (!pe) return "no page";
      const cv = pe.querySelector("canvas");
      if (!cv) return "no canvas";
      const rect = cv.getBoundingClientRect();
      const ev = new view._iframeWindow.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: rect.left + rect.width * fx,
        clientY: rect.top + rect.height * fy,
      });
      cv.dispatchEvent(ev);
      return "dispatched";
    }

    getStatus() {
      return {
        reader: !!this.reader,
        views: this.views().length,
        instrumented: this.boundDocs ? "yes" : "no",
        hasPdf: !!this.pdfDocument(),
        panel: !!(this.panel && this.panel.isConnected),
        pinned: this.pinned
          ? { page: this.pinned.pageIndex, rect: this.pinned.rect, label: this.pinned.caption && this.pinned.caption.label }
          : null,
        errors: this.errors.slice(0, 10),
        log: LOG.slice(-40),
      };
    }

    injectStyle() {
      if (this.doc.getElementById("figurepin-style")) return;
      const css = `
.figurepin-panel{position:absolute;top:41px;bottom:var(--bottom-placeholder-height,0px);inset-inline-end:0;
  min-width:280px;display:flex;flex-direction:column;z-index:24;
  background:var(--material-background,#fff);color:var(--fill-primary,#222);
  border-inline-start:1px solid var(--material-panedivider,rgba(0,0,0,.15));
  box-shadow:-2px 0 8px rgba(0,0,0,.06);}
.figurepin-panel .fp-resizer{position:absolute;inset-inline-start:-4px;top:0;bottom:0;width:8px;cursor:ew-resize;z-index:2;}
.figurepin-panel .fp-header{display:flex;align-items:center;gap:6px;height:36px;padding:0 8px;flex:none;
  border-bottom:1px solid var(--material-panedivider,rgba(0,0,0,.1));font-size:12px;}
.figurepin-panel .fp-badge{font-weight:600;color:var(--fill-primary,#222);}
.figurepin-panel .fp-page{color:var(--fill-tertiary,#888);}
.figurepin-panel .fp-spacer{flex:1;}
.figurepin-panel .fp-btn{border:0;background:transparent;color:var(--fill-secondary,#555);width:24px;height:24px;
  border-radius:4px;cursor:pointer;font-size:14px;line-height:1;display:flex;align-items:center;justify-content:center;}
.figurepin-panel .fp-btn:hover{background:var(--fill-quinary,rgba(0,0,0,.08));}
.figurepin-panel .fp-back,.figurepin-panel .fp-to-single{width:auto;padding:0 6px;font-size:12px;gap:2px;}
.figurepin-panel .fp-gallery-view{flex:1;display:flex;flex-direction:column;min-height:0;overflow:hidden;}
.figurepin-panel .fp-filters{display:flex;align-items:center;gap:4px;padding:6px 8px;flex:none;
  border-bottom:1px solid var(--material-panedivider,rgba(0,0,0,.08));flex-wrap:wrap;}
.figurepin-panel .fp-filter-btn{border:1px solid var(--material-panedivider,rgba(0,0,0,.14));background:transparent;
  color:var(--fill-secondary,#555);border-radius:12px;padding:2px 9px;font-size:11.5px;cursor:pointer;}
.figurepin-panel .fp-filter-btn:hover{background:var(--fill-quinary,rgba(0,0,0,.06));}
.figurepin-panel .fp-filter-btn.fp-filter-active{background:var(--accent-blue,#2563eb);color:#fff;border-color:transparent;}
.figurepin-panel .fp-chips{display:flex;align-items:center;gap:5px;padding:6px 8px;flex:none;overflow-x:auto;scrollbar-width:thin;
  border-bottom:1px solid var(--material-panedivider,rgba(0,0,0,.08));white-space:nowrap;}
.figurepin-panel .fp-chip{border:0;background:var(--fill-quinary,rgba(0,0,0,.06));color:var(--fill-primary,#222);
  border-radius:10px;padding:2px 8px;font-size:11px;cursor:pointer;flex:none;}
.figurepin-panel .fp-chip:hover{background:var(--accent-blue,#2563eb);color:#fff;}
.figurepin-panel .fp-feed{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:12px;background:var(--material-background,#f5f5f5);display:block;}
.figurepin-panel .fp-empty{padding:28px 16px;text-align:center;color:var(--fill-tertiary,#888);font-size:12.5px;line-height:1.6;}
.figurepin-panel .fp-card{display:block;flex:none;margin:0 0 16px 0;background:var(--material-background,#fff);border:1px solid var(--material-panedivider,rgba(0,0,0,.12));
  border-radius:6px;transition:box-shadow .18s ease,border-color .18s ease;}
.figurepin-panel .fp-card:last-child{margin-bottom:0;}
.figurepin-panel .fp-card.fp-card-active{border-color:var(--accent-blue,#2563eb);box-shadow:0 0 0 2px rgba(37,99,235,.22);}
.figurepin-panel .fp-card-head{display:flex;align-items:center;gap:6px;padding:6px 10px;font-size:12px;
  border-bottom:1px solid var(--material-panedivider,rgba(0,0,0,.08));}
.figurepin-panel .fp-card-label{font-weight:600;color:var(--fill-primary,#222);}
.figurepin-panel .fp-card-page{color:var(--fill-tertiary,#888);font-size:11px;}
.figurepin-panel .fp-card-img-wrap{overflow-x:auto;overflow-y:visible;padding:10px;background:var(--material-background,#fff);cursor:zoom-in;box-sizing:border-box;}
.figurepin-panel .fp-card-placeholder{min-height:120px;display:flex;align-items:center;justify-content:center;
  color:var(--fill-tertiary,#999);font-size:11.5px;}
.figurepin-panel .fp-card-img{display:block;margin:0 auto;width:100%;max-width:none;height:auto;background:#fff;border-radius:3px;}
.figurepin-panel .fp-card-cap{padding:8px 10px;font-size:12px;line-height:1.55;color:var(--fill-primary,#222);white-space:pre-wrap;
  border-top:1px solid var(--material-panedivider,rgba(0,0,0,.08));}
.figurepin-panel .fp-canvas-wrap{flex:1;overflow:auto;background:var(--material-background,#f5f5f5);padding:10px;}
.figurepin-panel .fp-img{display:block;margin:0 auto;max-width:none;height:auto;background:#fff;border-radius:3px;box-shadow:0 0 0 1px rgba(0,0,0,.08);}
.figurepin-panel .fp-caption{flex:none;max-height:38%;overflow:auto;padding:10px 12px;font-size:12.5px;line-height:1.6;
  border-top:1px solid var(--material-panedivider,rgba(0,0,0,.1));white-space:pre-wrap;}
.figurepin-panel .fp-caption-text{color:var(--fill-primary,#222);}
.figurepin-panel .fp-hint{margin-top:6px;font-size:11px;color:var(--fill-tertiary,#999);}
.figurepin-panel .fp-expand{margin-top:6px;font-size:11px;color:var(--accent-blue,#2563eb);background:none;border:0;padding:0;cursor:pointer;}
.figurepin-panel .fp-expand:hover{text-decoration:underline;}
.figurepin-toast{position:absolute;left:50%;bottom:40px;transform:translateX(-50%);z-index:40;
  background:rgba(30,30,30,.9);color:#fff;padding:8px 14px;border-radius:8px;font-size:12.5px;}
`;
      const style = this.doc.createElement("style");
      style.id = "figurepin-style";
      style.textContent = css;
      this.doc.head.append(style);
    }

    destroy() {
      this._destroyed = true;
      this.clearRenderQueue();
      this._ac.abort();
      if (this._instrumentTimer) clearInterval(this._instrumentTimer);
      this.hide();
      const style = this.doc.getElementById("figurepin-style");
      if (style) style.remove();
      delete window[KEY];
    }
  }

  const instance = new FigurePin();
  window[KEY] = instance;
  instance.init().catch((e) => log("init rejected " + e));
})();
