/* Figure Pin - bootstrap for Zotero 7 / 8 / 9 / 10 */
"use strict";

var chromeHandle;

function fpDevEnabled() {
  try {
    return !!(Zotero && Zotero.Prefs && Zotero.Prefs.get("extensions.figurepin.dev") === true);
  } catch (e) {
    return false;
  }
}

function fpLog(line) {
  try {
    var msg = "[FigurePin] " + line;
    if (Zotero && typeof Zotero.debug === "function") {
      Zotero.debug(msg);
    }
    if (fpDevEnabled()) {
      Zotero.__fpLog = Zotero.__fpLog || [];
      Zotero.__fpLog.push(new Date().toISOString() + " " + line);
      if (Zotero.__fpLog.length > 800) {
        Zotero.__fpLog.splice(0, Zotero.__fpLog.length - 800);
      }
      Zotero.File.putContentsAsync("/tmp/figurepin.log", Zotero.__fpLog.join("\n") + "\n");
    }
  } catch (e) {
    // ignore
  }
}

function install(data, reason) {}

async function startup({ id, version, rootURI }, reason) {
  fpLog("startup version=" + version + " reason=" + reason + " root=" + rootURI);
  try {
    Services.scriptloader.loadSubScript(rootURI + "content/main.js", this, "UTF-8");
    await Zotero.FigurePin.init({ id: id, version: version, rootURI: rootURI });
    fpLog("init ok");
  } catch (e) {
    fpLog("startup error: " + (e && e.stack ? e.stack : e));
  }
}

function onMainWindowLoad({ window }, reason) {
  try {
    Zotero.FigurePin && Zotero.FigurePin.onMainWindowLoad(window);
  } catch (e) {
    fpLog("onMainWindowLoad error: " + e);
  }
}

function onMainWindowUnload({ window }, reason) {
  try {
    Zotero.FigurePin && Zotero.FigurePin.onMainWindowUnload(window);
  } catch (e) {
    fpLog("onMainWindowUnload error: " + e);
  }
}

function shutdown({ id, version, rootURI }, reason) {
  fpLog("shutdown reason=" + reason);
  if (reason === APP_SHUTDOWN) {
    return;
  }
  try {
    Zotero.FigurePin && Zotero.FigurePin.shutdown();
  } catch (e) {
    fpLog("shutdown error: " + e);
  }
  if (chromeHandle) {
    chromeHandle.destruct();
    chromeHandle = null;
  }
}

function uninstall(data, reason) {}
