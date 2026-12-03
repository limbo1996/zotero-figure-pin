/* Figure Pin - main (chrome scope, loaded from bootstrap.js) */
"use strict";

(function () {
  const PLUGIN_ID = "figure-pin@limbo.local";
  const INSTANCE_KEY = "__figurePin";

  const FP = {
    id: PLUGIN_ID,
    rootURI: null,
    initialized: false,
    readers: new Set(),
    _toolbarHandler: null,
    _devTimer: null,

    log(msg) {
      try {
        Zotero.__fpLog = Zotero.__fpLog || [];
        Zotero.__fpLog.push(new Date().toISOString() + " [main] " + msg);
        if (Zotero.__fpLog.length > 800) {
          Zotero.__fpLog.splice(0, Zotero.__fpLog.length - 800);
        }
        Zotero.File.putContentsAsync("/tmp/figurepin.log", Zotero.__fpLog.join("\n") + "\n");
      } catch (e) {}
    },

    devOn() {
      try {
        return Zotero.Prefs.get("extensions.figurepin.dev") !== false;
      } catch (e) {
        return true;
      }
    },

    async init({ id, version, rootURI }) {
      this.id = id || PLUGIN_ID;
      this.rootURI = rootURI;
      this._toolbarHandler = (event) => this._onRenderToolbar(event);
      Zotero.Reader.registerEventListener("renderToolbar", this._toolbarHandler, this.id);

      // Attach to readers that are already open
      setTimeout(() => {
        try {
          for (let reader of Zotero.Reader._readers || []) {
            this.attach(reader);
          }
        } catch (e) {
          this.log("attach existing failed: " + e);
        }
      }, 800);

      this.initialized = true;
      let tries = 0;
      this._ensureTimer = setInterval(() => {
        tries++;
        for (let reader of Zotero.Reader._readers || []) {
          this.attach(reader);
          try {
            const w = reader._iframeWindow && (reader._iframeWindow.wrappedJSObject || reader._iframeWindow);
            if (w && w[INSTANCE_KEY] && this.devOn() && !w[INSTANCE_KEY]._devRan) {
              w[INSTANCE_KEY]._devRan = true;
              w[INSTANCE_KEY].devAutoTest();
            }
          } catch (e) {}
        }
        if (tries > 40) {
          clearInterval(this._ensureTimer);
          this._ensureTimer = null;
        }
      }, 2000);
      this._startDevReport();
      this._setupDevWatch();
      if (Zotero.Prefs.get("extensions.figurepin.devOpen") === true) {
        setTimeout(() => this._devOpenSample(), 8000);
      }
    },

    async _devOpenSample() {
      try {
        const readers = (Zotero.Reader._readers || []).filter((r) => r.type === "pdf");
        if (readers.length) {
          this.log("sample: reader already open (" + readers.length + ")");
          return;
        }
        const ids = await Zotero.DB.columnQueryAsync(
          "SELECT itemID FROM itemAttachments WHERE contentType='application/pdf' " +
            "AND parentItemID IS NOT NULL AND itemID NOT IN (SELECT itemID FROM deletedItems) " +
            "ORDER BY dateModified DESC LIMIT 1"
        );
        if (!ids || !ids.length) {
          this.log("sample: no pdf found");
          return;
        }
        this.log("sample: opening attachment " + ids[0]);
        Zotero.Reader.open(ids[0]);
      } catch (e) {
        this.log("sample open failed: " + e);
      }
    },

    _onRenderToolbar({ reader, doc, append }) {
      try {
        this.attach(reader);
        if (!doc || doc.querySelector(".figurepin-toggle")) {
          return;
        }
        const button = doc.createElementNS("http://www.w3.org/1999/xhtml", "button");
        button.className = "toolbar-button figurepin-toggle";
        button.title = "Figure Pin: 把图钉在右侧 (点击图中任意图)";
        button.setAttribute("aria-label", "Figure Pin");
        button.innerHTML =
          '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' +
          '<rect x="1.5" y="2.5" width="7" height="6" rx="1"></rect>' +
          '<path d="M9.5 5.5h5M9.5 8.5h5M9.5 11.5h3"></path></svg>';
        button.addEventListener("click", () => {
          try {
            const win = (reader._iframeWindow && (reader._iframeWindow.wrappedJSObject || reader._iframeWindow)) || null;
            if (win && win[INSTANCE_KEY]) {
              win[INSTANCE_KEY].toggle();
            } else {
              this.attach(reader, true);
            }
          } catch (e) {
            this.log("toolbar click failed: " + e);
          }
        });
        append(button);
        this.log("toolbar button appended");
      } catch (e) {
        this.log("renderToolbar failed: " + e);
      }
    },

    attach(reader, focus) {
      try {
        if (!reader) return;
        if (reader.type !== "pdf") {
          this.log("attach skip type=" + reader.type);
          return;
        }
        const win = reader._iframeWindow;
        if (!win) {
          this.log("attach skip: no iframeWindow");
          return;
        }
        const wjs = win.wrappedJSObject || win;
        if (wjs[INSTANCE_KEY]) {
          if (focus) {
            wjs[INSTANCE_KEY].toggle();
          }
          return;
        }
        const cfg = {
          pluginID: this.id,
          rootURI: this.rootURI,
          dev: true,
        };
        try {
          wjs.__figurepin_config = cfg;
        } catch (e) {}
        Services.scriptloader.loadSubScript(this.rootURI + "content/reader.js", win, "UTF-8");
        this.readers.add(reader);
        this.log("injected reader " + (reader.tabID || "?"));
      } catch (e) {
        this.log("inject failed: " + (e && e.stack ? e.stack : e));
      }
    },

    /* ---------------- dev helpers ---------------- */

    _setupDevWatch() {
      if (!this.devOn()) return;
      let lastMtime = 0;
      const tick = async () => {
        try {
          const path = "/tmp/figurepin-cmd.js";
          const f = Zotero.File.pathToFile(path);
          if (!f.exists()) return;
          const mtime = f.lastModifiedTime;
          if (!mtime || mtime === lastMtime) return;
          lastMtime = mtime;
          const code = await Zotero.File.getContentsAsync(path);
          const out = { ts: Date.now(), ok: true, result: null, error: null };
          try {
            const fn = new Function("Zotero", "window", "return (async()=>{" + code + "\n})()");
            const res = await fn(Zotero, Zotero.getMainWindow());
            try {
              out.result = res === undefined ? null : JSON.parse(JSON.stringify(res));
            } catch (e) {
              out.result = String(res);
            }
          } catch (e) {
            out.ok = false;
            out.error = String(e && e.stack ? e.stack : e);
          }
          await Zotero.File.putContentsAsync(
            "/tmp/figurepin-cmd-result.json",
            JSON.stringify(out, null, 2)
          );
        } catch (e) {
          this._dwErr = (this._dwErr || 0) + 1;
          if (this._dwErr <= 3) this.log("devwatch error: " + (e && e.stack ? e.stack : e));
        }
      };
      this._devWatchTimer = setInterval(() => tick.call(this), 1200);
    },

    _startDevReport() {
      if (!this.devOn()) {
        return;
      }
      const write = async () => {
        try {
          const out = { time: new Date().toISOString(), readers: [] };
          for (let reader of Zotero.Reader._readers || []) {
            const win = reader._iframeWindow && (reader._iframeWindow.wrappedJSObject || reader._iframeWindow);
            if (!win || !win[INSTANCE_KEY]) {
              out.readers.push({
                tabID: reader.tabID,
                injected: false,
                type: reader.type,
                hasWin: !!win,
                hasInternal: !!reader._internalReader,
                views: reader._internalReader ? reader._internalReader._views.length : -1,
              });
              continue;
            }
            let status = null;
            try {
              status = win[INSTANCE_KEY].getStatus();
            } catch (e) {
              status = { error: String(e) };
            }
            out.readers.push({ tabID: reader.tabID, injected: true, status });
            const crop = win[INSTANCE_KEY].takeDevCrop && win[INSTANCE_KEY].takeDevCrop();
            if (crop) {
              try {
                const { IOUtils } = ChromeUtils.importESModule(
                  "resource://gre/modules/IOUtils.sys.mjs"
                );
                const bin = atob(crop.replace(/^data:image\/png;base64,/, ""));
                const bytes = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                await IOUtils.write("/tmp/figurepin-crop.png", bytes);
                out.cropWritten = true;
              } catch (e) {
                this.log("write crop failed: " + e);
              }
            }
          }
          await Zotero.File.putContentsAsync(
            "/tmp/figurepin-dev.json",
            JSON.stringify(out, null, 2)
          );
        } catch (e) {
          this.log("dev report failed: " + e);
        }
      };
      write();
      this._devTimer = setInterval(write, 4000);
      setTimeout(() => {
        if (this._devTimer) {
          clearInterval(this._devTimer);
          this._devTimer = null;
        }
        if (this._ensureTimer) {
          clearInterval(this._ensureTimer);
          this._ensureTimer = null;
        }
        if (this._devWatchTimer) {
          clearInterval(this._devWatchTimer);
          this._devWatchTimer = null;
        }
      }, 120000);
    },

    onMainWindowLoad(win) {},
    onMainWindowUnload(win) {},

    shutdown() {
      try {
        if (this._devTimer) {
          clearInterval(this._devTimer);
          this._devTimer = null;
        }
        if (this._ensureTimer) {
          clearInterval(this._ensureTimer);
          this._ensureTimer = null;
        }
        if (this._devWatchTimer) {
          clearInterval(this._devWatchTimer);
          this._devWatchTimer = null;
        }
        if (this._toolbarHandler) {
          Zotero.Reader.unregisterEventListener("renderToolbar", this._toolbarHandler);
          this._toolbarHandler = null;
        }
        for (let reader of Zotero.Reader._readers || []) {
          try {
            const win = reader._iframeWindow;
            if (win && win[INSTANCE_KEY]) {
              win[INSTANCE_KEY].destroy();
            }
          } catch (e) {}
        }
      } catch (e) {
        this.log("shutdown: " + e);
      }
      try {
        delete Zotero.FigurePin;
      } catch (e) {}
    },
  };

  Zotero.FigurePin = FP;
})();
