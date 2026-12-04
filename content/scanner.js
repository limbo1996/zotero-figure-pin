/* Figure Pin - scanner (pure layout & caption analysis, runs inside the Zotero reader window) */
"use strict";

(function (root) {
  /* ------------------------------------------------------------------ */
  /* caption regexes & text helpers                                      */
  /* ------------------------------------------------------------------ */

  const CAP_LATIN =
    /^\s*(?:(?:extended(?:\s+data)?|supplementary|suppl\.?|supporting|appendix)\s+)?(?:fig(?:ure)?s?|tab(?:le)?s?|scheme|chart|plate|box|algorithm)\s*[.．:：]?\s*(?:[SA]\s*[0-9]{1,3}|[0-9]{1,3}|[IVXLC]{1,6})(?:\s*[.\-]\s*[0-9]{1,3})?(?:\s*[a-zA-Z](?![a-zA-Z]))?\s*(?:[.．:：|—–]\s*|\s*$)/i;

  const CAP_CJK =
    /^\s*(?:附|补充|扩展)?\s*(?:图|表)\s*[.．:：]?\s*(?:[SA]\s*[0-9]{1,3}|[0-9]{1,3}|[一二三四五六七八九十]{1,3})(?:\s*[.\-]\s*[0-9]{1,3})?(?:\s+|[.．:：、，,]|$)/i;

  function isCaption(text) {
    if (!text || text.length < 2) return false;
    return CAP_LATIN.test(text) || CAP_CJK.test(text);
  }

  function captionKind(text) {
    if (!text) return "figure";
    if (
      /^\s*(?:(?:extended(?:\s+data)?|supplementary|suppl\.?|supporting|appendix)\s+)?tab(?:le)?s?\b/i.test(
        text
      ) ||
      /^\s*(?:附|补充|扩展)?\s*表/.test(text)
    ) {
      return "table";
    }
    return "figure";
  }

  function captionCategory(text) {
    if (!text) return "figure";
    if (
      /^\s*(?:extended(?:\s+data)?|supplementary|suppl\.?|supporting|appendix)\b/i.test(text) ||
      /^\s*(?:fig(?:ure)?s?|tab(?:le)?s?|scheme|chart|plate|box|algorithm)\s*[.．:：]?\s*[SA]\s*[0-9]/i.test(
        text
      ) ||
      /^\s*(?:附|补充|扩展)\s*(?:图|表)/.test(text) ||
      /^\s*(?:图|表)\s*[.．:：]?\s*[SA]\s*[0-9]/i.test(text)
    ) {
      return "supp";
    }
    return captionKind(text);
  }

  function captionLabel(text) {
    if (!text) return "";
    let m = text.match(
      /^\s*(?:(extended(?:\s+data)?|supplementary|suppl\.?|supporting|appendix)\s+)?(fig(?:ure)?s?|tab(?:le)?s?|scheme|chart|plate|box|algorithm)[\s.．:：]*((?:[SA]\s*)?[0-9]{1,3}(?:\s*[.\-]\s*[0-9]{1,3})?|[IVXLC]{1,6})(?:\s*([a-zA-Z])(?![a-zA-Z]))?/i
    );
    if (m) {
      let prefix = "";
      if (m[1]) {
        const p = m[1].trim().toLowerCase();
        if (p.startsWith("extended")) prefix = "Ext. ";
        else if (p.startsWith("supp")) prefix = "Supp. ";
        else if (p.startsWith("appendix")) prefix = "App. ";
      }
      const word = m[2].toLowerCase();
      const name =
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
      const num = m[3].replace(/\s+/g, "").replace(/^[sa]/, (ch) => ch.toUpperCase());
      return prefix + name + " " + num + (m[4] ? m[4] : "");
    }
    m = text.match(
      /((?:附|补充|扩展)?\s*(?:图|表))\s*[.．:：]?\s*((?:[SA]\s*)?[0-9]{1,3}(?:\s*[.\-]\s*[0-9]{1,3})?|[一二三四五六七八九十]{1,3})/i
    );
    if (m) {
      return (
        m[1].replace(/\s+/g, "") +
        " " +
        m[2].replace(/\s+/g, "").replace(/^[sa]/, (ch) => ch.toUpperCase())
      );
    }
    return text.slice(0, 12);
  }

  function overlapWidth(a0, a1, b0, b1) {
    return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  }

  /* ------------------------------------------------------------------ */
  /* page text-layer extraction                                          */
  /* ------------------------------------------------------------------ */

  function extractPageData(pageIndex, vp, tc) {
    const items = [];
    const rawItems = (tc && tc.items) || [];
    for (const it of rawItems) {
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
          if (
            gap > Math.min(prev.fs, it.fs) * 0.18 &&
            !/\s$/.test(text) &&
            !/^\s/.test(it.str)
          ) {
            text += " ";
          }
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
    return {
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

  /* ------------------------------------------------------------------ */
  /* column & body-font heuristics                                       */
  /* ------------------------------------------------------------------ */

  function column(page, x) {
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

  function bodyLike(page, l, col, bodyFs) {
    const colW = col.x1 - col.x0;
    const w = l.x1 - l.x0;
    if (w < colW * 0.5) return false;
    if (Math.abs(l.fs - bodyFs) > Math.max(0.9, bodyFs * 0.16)) return false;
    const leftAligned = Math.abs(l.x0 - col.x0) <= 14;
    const rightFull = Math.abs(l.x1 - col.x1) <= 14;
    const indentedFirst = l.x0 > col.x0 && l.x0 - col.x0 <= 28 && rightFull && w >= colW * 0.7;
    if (!leftAligned && !indentedFirst) return false;
    if (!rightFull && w < colW * 0.8) return false;
    return true;
  }

  function estimateBodyFont(pages) {
    const counts = new Map();
    for (const p of pages || []) {
      if (!p || !p.lines) continue;
      for (const l of p.lines) {
        if (isCaption(l.text)) continue;
        const col = column(p, l.x0);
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
    return best || 9;
  }

  /* ------------------------------------------------------------------ */
  /* caption blocks & figure region localization                         */
  /* ------------------------------------------------------------------ */

  function makeCaption(page, line) {
    const kind = captionKind(line.text);
    const category = captionCategory(line.text);
    const fs = line.fs;
    const col = column(page, line.x0);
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

  function captionBlocks(page) {
    if (!page._captionBlocks) {
      page._captionBlocks = page.lines
        .filter((l) => isCaption(l.text))
        .map((l) => makeCaption(page, l));
    }
    return page._captionBlocks;
  }

  function computeBlock(page, probeX, probeY, line, bodyFs, allCaps) {
    const col = column(page, probeX);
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
      let bottom = page.height * 0.065;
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
        bodyLike(page, l, col, bodyFs)
    );
    const body = cands.filter((l) =>
      cands.some((o) => o !== l && Math.abs(o.y0 - l.y0) < Math.max(l.fs, o.fs) * 2.2)
    );
    const above = body.filter((l) => l.y0 >= probeY);
    const below = body.filter((l) => l.y1 <= probeY);

    let top = above.length ? Math.min.apply(null, above.map((l) => l.y0)) - 1 : page.height * 0.925;
    let bottom = below.length ? Math.max.apply(null, below.map((l) => l.y1)) + 1 : page.height * 0.065;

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
      const otherCol = column(page, otherX);
      const otherCands = page.lines.filter(
        (l) =>
          !inAnyCap(l) &&
          overlapWidth(l.x0, l.x1, otherCol.x0, otherCol.x1) >= (l.x1 - l.x0) * 0.5 &&
          bodyLike(page, l, otherCol, bodyFs)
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
        : page.height * 0.065;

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

  function blockAround(page, point, line, bodyFs) {
    const allCaps = captionBlocks(page);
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
        computeBlock(page, point.x, primaryY, null, bodyFs, allCaps) ||
        computeBlock(page, point.x, fallbackY, null, bodyFs, allCaps)
      );
    }
    return computeBlock(page, point.x, point.y, line, bodyFs, allCaps);
  }

  function nearestCaption(page, block) {
    const caps = captionBlocks(page);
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

  /* ------------------------------------------------------------------ */
  /* full-document async figure discovery                                */
  /* ------------------------------------------------------------------ */

  function isPlausibleFigureRect(page, rect, bodyFs, allCaps, minHeight = 45) {
    if (!rect || rect.y1 - rect.y0 < minHeight || rect.x1 - rect.x0 < 40) return false;
    const rh = rect.y1 - rect.y0;
    const inCap = (l) =>
      allCaps.some(
        (c) =>
          l.y1 <= c.blockY1 + 1 &&
          l.y0 >= c.blockY0 - 1 &&
          overlapWidth(l.x0, l.x1, c.blockX0, c.blockX1) > 4
      );
    let proseLines = 0;
    let proseVertical = 0;
    for (const l of page.lines) {
      if (l.y0 < rect.y0 - 2 || l.y1 > rect.y1 + 2) continue;
      if (overlapWidth(l.x0, l.x1, rect.x0, rect.x1) < 20) continue;
      if (inCap(l) || isCaption(l.text)) continue;
      if (Math.abs(l.fs - bodyFs) > Math.max(1.0, bodyFs * 0.18)) continue;
      const col = column(page, l.x0);
      const colW = Math.max(60, col.x1 - col.x0);
      if (l.x1 - l.x0 < colW * 0.42) continue;
      const hasTableCellSibling = page.lines.some(
        (o) => o !== l && Math.abs(o.base - l.base) <= 2.5 && overlapWidth(o.x0, o.x1, col.x0, col.x1) > 8
      );
      if (hasTableCellSibling) continue;
      proseLines++;
      proseVertical += l.y1 - l.y0;
    }
    if (proseLines >= 3 && rh < 130) return false;
    if (proseLines >= 2 && proseVertical / rh >= 0.42) return false;
    return true;
  }

  function countPageBodyLines(page, bodyFs, allCaps) {
    const inCap = (l) =>
      allCaps.some(
        (c) =>
          l.y1 <= c.blockY1 + 1 &&
          l.y0 >= c.blockY0 - 1 &&
          overlapWidth(l.x0, l.x1, c.blockX0, c.blockX1) > 4
      );
    let n = 0;
    for (const l of page.lines) {
      if (inCap(l) || isCaption(l.text)) continue;
      const col = column(page, l.x0);
      if (bodyLike(page, l, col, bodyFs)) n++;
    }
    return n;
  }

  function rectOverlapRatio(a, b) {
    const ow = overlapWidth(a.x0, a.x1, b.x0, b.x1);
    const oh = overlapWidth(a.y0, a.y1, b.y0, b.y1);
    if (ow <= 0 || oh <= 0) return 0;
    const inter = ow * oh;
    const areaA = Math.max(1, (a.x1 - a.x0) * (a.y1 - a.y0));
    const areaB = Math.max(1, (b.x1 - b.x0) * (b.y1 - b.y0));
    return inter / Math.min(areaA, areaB);
  }

  async function scanAllFigures({
    numPages,
    getPageData,
    bodyFs,
    isCanceled,
    yieldEvery = 4,
  } = {}) {
    if (!numPages || numPages <= 0 || typeof getPageData !== "function") return [];
    if (isCanceled && isCanceled()) return [];

    const pageCache = new Map();
    const fetchPage = async (idx) => {
      if (idx < 0 || idx >= numPages) return null;
      if (pageCache.has(idx)) return pageCache.get(idx);
      const data = await getPageData(idx);
      pageCache.set(idx, data || null);
      return data || null;
    };

    let resolvedBodyFs = bodyFs;
    if (!resolvedBodyFs) {
      const sampleCount = Math.min(numPages, 6);
      const samplePages = [];
      for (let i = 0; i < sampleCount; i++) {
        if (isCanceled && isCanceled()) return [];
        const p = await fetchPage(i);
        if (p) samplePages.push(p);
      }
      resolvedBodyFs = estimateBodyFont(samplePages);
    }

    const claimedByPage = new Map();
    const markClaimed = (pageIdx, rect) => {
      let arr = claimedByPage.get(pageIdx);
      if (!arr) {
        arr = [];
        claimedByPage.set(pageIdx, arr);
      }
      arr.push(rect);
    };
    const isAlreadyClaimed = (pageIdx, rect) => {
      const arr = claimedByPage.get(pageIdx);
      if (!arr) return false;
      return arr.some((r) => rectOverlapRatio(r, rect) > 0.6);
    };

    const probeAdjacentPage = async (adjIdx, yRatios) => {
      const adjPage = await fetchPage(adjIdx);
      if (!adjPage) return null;
      const adjCaps = captionBlocks(adjPage);
      const adjBodyCount = countPageBodyLines(adjPage, resolvedBodyFs, adjCaps);
      const isFigurePage = adjBodyCount < 6;
      // On a text-heavy adjacent page, only accept substantial uncaptioned figure regions (>= 28% page height),
      // never small bottom/top page margins!
      const minH = isFigurePage ? 45 : adjPage.height * 0.28;
      const probeX = adjPage.width / 2;
      for (const ratio of yRatios) {
        const cand = computeBlock(
          adjPage,
          probeX,
          adjPage.height * ratio,
          null,
          resolvedBodyFs,
          adjCaps
        );
        if (!isPlausibleFigureRect(adjPage, cand, resolvedBodyFs, adjCaps, minH)) continue;
        if (isAlreadyClaimed(adjIdx, cand)) continue;
        if (nearestCaption(adjPage, cand)) continue;
        return {
          figPageIndex: adjIdx,
          rect: cand,
          score: (isFigurePage && adjCaps.length === 0 ? 10000 : 0) + (cand.y1 - cand.y0),
        };
      }
      return null;
    };

    const results = [];
    for (let p = 0; p < numPages; p++) {
      if (isCanceled && isCanceled()) return [];
      if (yieldEvery > 0 && p > 0 && p % yieldEvery === 0) {
        await new Promise((r) => setTimeout(r, 0));
        if (isCanceled && isCanceled()) return [];
      }

      const page = await fetchPage(p);
      if (!page) continue;
      if (isCanceled && isCanceled()) return [];

      const allCaps = captionBlocks(page);
      if (!allCaps.length) continue;

      const sortedCaps = allCaps
        .slice()
        .sort((a, b) => b.blockY1 - a.blockY1 || a.blockX0 - b.blockX0);

      for (const cap of sortedCaps) {
        const probeX = (cap.blockX0 + cap.blockX1) / 2;
        const primaryY = cap.kind === "table" ? cap.blockY0 - 16 : cap.blockY1 + 16;
        const fallbackY = cap.kind === "table" ? cap.blockY1 + 16 : cap.blockY0 - 16;

        let figPageIndex = p;
        let rect = computeBlock(page, probeX, primaryY, null, resolvedBodyFs, allCaps);
        if (!isPlausibleFigureRect(page, rect, resolvedBodyFs, allCaps, 45)) {
          rect = computeBlock(page, probeX, fallbackY, null, resolvedBodyFs, allCaps);
        }
        if (!isPlausibleFigureRect(page, rect, resolvedBodyFs, allCaps, 45)) {
          rect = null;
        }

        if (!rect) {
          const candidates = [];
          if (cap.blockY1 > page.height * 0.48 && p > 0) {
            const prevCross = await probeAdjacentPage(p - 1, [0.5, 0.25]);
            if (prevCross) candidates.push(prevCross);
          }
          if (cap.blockY0 < page.height * 0.48 && p + 1 < numPages) {
            const nextCross = await probeAdjacentPage(p + 1, [0.75, 0.5]);
            if (nextCross) candidates.push(nextCross);
          }
          if (candidates.length) {
            candidates.sort((a, b) => b.score - a.score);
            figPageIndex = candidates[0].figPageIndex;
            rect = candidates[0].rect;
          }
        }

        if (!rect) continue;

        markClaimed(figPageIndex, rect);
        results.push({
          id: `${figPageIndex}:${Math.round(rect.y0)}:${cap.label}`,
          figPageIndex,
          rect,
          caption: cap,
          label: cap.label,
          kind: cap.kind,
          category: cap.category,
        });
      }
    }

    if (isCanceled && isCanceled()) return [];
    return results;
  }

  root.__figurePinScanner = {
    isCaption,
    captionKind,
    captionCategory,
    captionLabel,
    overlapWidth,
    extractPageData,
    column,
    bodyLike,
    estimateBodyFont,
    makeCaption,
    captionBlocks,
    blockAround,
    nearestCaption,
    scanAllFigures,
  };
})(typeof window !== "undefined" ? window : globalThis);
