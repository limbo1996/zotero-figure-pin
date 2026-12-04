"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function loadScanner() {
  const code = fs.readFileSync(path.join(ROOT, "content/scanner.js"), "utf8");
  const win = {};
  const sandbox = {
    window: win,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    Promise,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(code, sandbox, { filename: "content/scanner.js" });
  return win.__figurePinScanner;
}

function makeTextItem(str, x0, base, width, fs = 9, extraTransform = null) {
  return {
    str,
    width,
    height: fs,
    transform: extraTransform || [fs, 0, 0, fs, x0, base],
  };
}

test("Task 13.1: isCaption, captionKind, captionCategory, captionLabel handle Latin, Extended/Supplementary, S/A prefixes, and CJK", () => {
  const S = loadScanner();
  assert.ok(S, "window.__figurePinScanner should be exposed");

  // Positive caption matches
  const cases = [
    ["Extended Data Fig. 1 | Overview of the cohort.", true, "figure", "supp", "Ext. Fig. 1"],
    ["Extended Data Table 2: Patient demographics.", true, "table", "supp", "Ext. Table 2"],
    ["Supplementary Fig. 2. Control experiments.", true, "figure", "supp", "Supp. Fig. 2"],
    ["Supplementary Table 3 | Primer sequences.", true, "table", "supp", "Supp. Table 3"],
    ["Suppl. Fig. 4: Additional traces.", true, "figure", "supp", "Supp. Fig. 4"],
    ["Supporting Table 1. Summary.", true, "table", "supp", "Supp. Table 1"],
    ["Appendix Fig. 1.", true, "figure", "supp", "App. Fig. 1"],
    ["Fig. S1 | Gating strategy.", true, "figure", "supp", "Fig. S1"],
    ["Figure S2a: Representative blots.", true, "figure", "supp", "Fig. S2a"],
    ["Table S1: Dataset statistics.", true, "table", "supp", "Table S1"],
    ["Table A1. Hyperparameters.", true, "table", "supp", "Table A1"],
    ["Fig. 5 | Main experimental result.", true, "figure", "figure", "Fig. 5"],
    ["Table 1: Performance comparison.", true, "table", "table", "Table 1"],
    ["附图 1：实验流程图", true, "figure", "supp", "附图 1"],
    ["附表 2 参数列表", true, "table", "supp", "附表 2"],
    ["补充图 3. 补充对照", true, "figure", "supp", "补充图 3"],
    ["扩展表 1 汇总", true, "table", "supp", "扩展表 1"],
    ["图 1 总体架构", true, "figure", "figure", "图 1"],
    ["表 1 消融实验", true, "table", "table", "表 1"],
  ];

  for (const [text, expectedCap, expectedKind, expectedCat, expectedLabel] of cases) {
    assert.equal(S.isCaption(text), expectedCap, `isCaption(${JSON.stringify(text)})`);
    assert.equal(S.captionKind(text), expectedKind, `captionKind(${JSON.stringify(text)})`);
    assert.equal(S.captionCategory(text), expectedCat, `captionCategory(${JSON.stringify(text)})`);
    assert.equal(S.captionLabel(text), expectedLabel, `captionLabel(${JSON.stringify(text)})`);
  }

  // Non-caption body text should not match
  assert.equal(S.isCaption("Fig. 1 shows that accuracy improves across all benchmarks."), false);
  assert.equal(S.isCaption("Table 2 summarizes the ablation results in detail."), false);
  assert.equal(S.isCaption("In this section we discuss the model."), false);
  assert.equal(S.isCaption(""), false);

  // Prevent single-letter subfigure capture from swallowing next word's initial letter
  assert.equal(S.captionLabel("Fig. 1 Overview"), "Fig. 1");
  assert.equal(S.captionLabel("Fig. 1a Overview"), "Fig. 1a");
  assert.equal(S.captionLabel("Extended Data Fig. 3b | Details"), "Ext. Fig. 3b");
});

test("Task 13.2: extractPageData fixes italic/subscript word spacing, preserves kerning, skips rotated watermarks, splits columns, and filters headers/footers", () => {
  const S = loadScanner();
  const vp = { width: 600, height: 800 };
  const tc = {
    items: [
      // Header outside 0.93 * height (base = 760 -> y0 = 758 > 744)
      makeTextItem("Nature | Vol 610 | Running Header", 60, 760, 200, 8),
      // Footer outside 0.06 * height (base = 30 -> y1 = 36.4 < 48)
      makeTextItem("Page 12", 280, 30, 40, 8),
      // Rotated watermark (t[1] = 10 > t[0] * 0.3)
      makeTextItem("DRAFT WATERMARK", 200, 400, 180, 24, [0, 24, -24, 0, 200, 400]),
      // Tight kerning: "T" + "he" (gap = 0.4 <= 9 * 0.18 = 1.62) => "The"
      makeTextItem("T", 60, 600, 6, 9),
      makeTextItem("he", 66.4, 600, 11, 9),
      // Italic/subscript word gap: "noncoding" + "IRF4" + "regulatory" (gap = 2.0 > 9 * 0.18 = 1.62)
      makeTextItem("noncoding", 80, 600, 44, 9),
      makeTextItem("IRF4", 126.0, 600, 20, 9),
      makeTextItem("regulatory", 148.0, 600, 42, 9),
      // Right column on same baseline (gap = 320 - 190 = 130 > 28)
      makeTextItem("Right column sentence here.", 320, 600, 160, 9),
    ],
  };

  const page = S.extractPageData(0, vp, tc);
  assert.equal(page.pageIndex, 0);
  assert.equal(page.width, 600);
  assert.equal(page.height, 800);

  // Header, footer, and rotated watermark must be excluded
  assert.equal(page.lines.length, 2);
  assert.equal(page.lines[0].text, "The noncoding IRF4 regulatory");
  assert.equal(page.lines[1].text, "Right column sentence here.");
  assert.ok(page.contentX0 <= 60 && page.contentX1 >= 480);
});

test("Task 13.3: makeCaption reads up to 45 same-column lines and up to 90 two-column lines, while table captions stop at multi-column rows", () => {
  const S = loadScanner();
  const vp = { width: 600, height: 800 };

  // Build a 30-line long single-column Nature-style caption (previously truncated at 10 lines)
  const longItems = [
    makeTextItem("Extended Data Fig. 1 | Long multi-panel caption title.", 50, 700, 230, 8),
  ];
  for (let i = 1; i < 30; i++) {
    longItems.push(makeTextItem(`Panel line ${i} describing detailed statistics.`, 50, 700 - i * 10, 225, 8));
  }
  // Add 25 lines in the right column within the same vertical block
  for (let i = 0; i < 25; i++) {
    longItems.push(makeTextItem(`Right-col panel line ${i} continuation text.`, 315, 700 - i * 10, 225, 8));
  }

  const page = S.extractPageData(0, vp, { items: longItems });
  const caps = S.captionBlocks(page);
  assert.equal(caps.length, 1);
  assert.equal(caps[0].label, "Ext. Fig. 1");
  assert.equal(caps[0].kind, "figure");
  assert.equal(caps[0].category, "supp");
  assert.ok(caps[0].text.includes("Panel line 29"), "must not truncate at 10 lines");
  assert.ok(caps[0].text.includes("Right-col panel line 24"), "must include right column lines beyond old 18-line cap");

  // Table caption must stop before sibling cells on the same baseline
  const tblItems = [
    makeTextItem("Table 1: Benchmark comparison across datasets.", 60, 650, 320, 9),
    makeTextItem("All models were trained for 100 epochs.", 60, 639, 240, 9),
    makeTextItem("Method", 60, 625, 45, 9),
    makeTextItem("Accuracy", 180, 625, 50, 9),
    makeTextItem("F1", 280, 625, 20, 9),
  ];
  const tblPage = S.extractPageData(1, vp, { items: tblItems });
  const tblCaps = S.captionBlocks(tblPage);
  assert.equal(tblCaps.length, 1);
  assert.equal(tblCaps[0].kind, "table");
  assert.equal(tblCaps[0].category, "table");
  assert.ok(tblCaps[0].text.includes("100 epochs"));
  assert.equal(tblCaps[0].text.includes("Method"), false, "table caption must stop before table header cells");
});

test("Task 13.4: estimateBodyFont, column, bodyLike, blockAround, and nearestCaption work together", () => {
  const S = loadScanner();
  const vp = { width: 600, height: 800 };
  const items = [];
  // Two-column body text (fs = 9.5) at bottom half y = 100..260
  for (let i = 0; i < 10; i++) {
    const y = 250 - i * 14;
    items.push(makeTextItem("Left column body text spanning full column width here.", 50, y, 230, 9.5));
    items.push(makeTextItem("Right column body text spanning full column width here.", 320, y, 230, 9.5));
  }
  // Wide caption at y = 320 for figure sitting in y = 340..720
  items.push(makeTextItem("Fig. 1. Full-width figure caption above body columns.", 50, 320, 480, 8.5));

  const page = S.extractPageData(0, vp, { items });
  const bodyFs = S.estimateBodyFont([page]);
  assert.equal(bodyFs, 9.5);

  const leftCol = S.column(page, 100);
  const rightCol = S.column(page, 400);
  assert.ok(leftCol.x1 < rightCol.x0, "should detect two columns");

  // Click in figure area (x=150, y=520) -> should auto-widen across both columns and stop above caption
  const block = S.blockAround(page, { x: 150, y: 520 }, null, bodyFs);
  assert.ok(block, "blockAround should locate figure region");
  assert.ok(block.x0 <= 55 && block.x1 >= 545, "figure should span full width across both columns");
  assert.ok(block.y0 > 326, "figure bottom should stop above Fig. 1 caption");

  const cap = S.nearestCaption(page, block);
  assert.ok(cap);
  assert.equal(cap.label, "Fig. 1");
});

test("Task 14.1: scanAllFigures discovers figures, tables, and supplementary figures in document order across single- and two-column pages", async () => {
  const S = loadScanner();
  const vp = { width: 600, height: 800 };

  // Page 0: two-column body at bottom + full-width Fig. 1 above its caption
  const p0Items = [];
  for (let i = 0; i < 8; i++) {
    const y = 260 - i * 14;
    p0Items.push(makeTextItem("Left column body text spanning full column width here.", 50, y, 230, 9.5));
    p0Items.push(makeTextItem("Right column body text spanning full column width here.", 320, y, 230, 9.5));
  }
  p0Items.push(makeTextItem("Fig. 1 | Architecture overview of the pipeline.", 50, 320, 480, 8.5));

  // Page 1: single-column page with Table 1 (caption above table) and Extended Data Fig. 1 (caption below figure)
  const p1Items = [
    makeTextItem("Table 1: Summary of benchmark metrics across cohorts.", 60, 720, 460, 9),
    makeTextItem("Method", 60, 700, 50, 9),
    makeTextItem("AUROC", 260, 700, 50, 9),
    makeTextItem("Baseline", 60, 682, 55, 9),
    makeTextItem("0.88", 260, 682, 30, 9),
    makeTextItem("Ours", 60, 664, 40, 9),
    makeTextItem("0.95", 260, 664, 30, 9),
  ];
  // Body paragraph separating Table 1 and Extended Data Fig. 1
  for (let i = 0; i < 6; i++) {
    p1Items.push(
      makeTextItem(
        "Single column body paragraph text spanning the full content width of the page.",
        60,
        590 - i * 14,
        480,
        9.5
      )
    );
  }
  // Extended Data Fig. 1 graphic at y = 210..500, caption at y = 180
  p1Items.push(makeTextItem("Extended Data Fig. 1 | Subgroup sensitivity analysis.", 60, 180, 450, 8.5));

  const pages = [
    S.extractPageData(0, vp, { items: p0Items }),
    S.extractPageData(1, vp, { items: p1Items }),
  ];

  const results = await S.scanAllFigures({
    numPages: pages.length,
    getPageData: async (i) => pages[i],
    bodyFs: 9.5,
  });

  assert.equal(results.length, 3);

  assert.equal(results[0].label, "Fig. 1");
  assert.equal(results[0].kind, "figure");
  assert.equal(results[0].category, "figure");
  assert.equal(results[0].figPageIndex, 0);
  assert.equal(results[0].id, `0:${Math.round(results[0].rect.y0)}:Fig. 1`);
  assert.ok(results[0].rect.y0 > 325 && results[0].rect.y1 - results[0].rect.y0 >= 45);

  assert.equal(results[1].label, "Table 1");
  assert.equal(results[1].kind, "table");
  assert.equal(results[1].category, "table");
  assert.equal(results[1].figPageIndex, 1);
  assert.ok(results[1].rect.y1 < 720 && results[1].rect.y1 - results[1].rect.y0 >= 45);

  assert.equal(results[2].label, "Ext. Fig. 1");
  assert.equal(results[2].kind, "figure");
  assert.equal(results[2].category, "supp");
  assert.equal(results[2].figPageIndex, 1);
  assert.ok(results[2].rect.y0 > 185 && results[2].rect.y1 - results[2].rect.y0 >= 45);
});

test("Task 14.2: scanAllFigures performs cross-page matching for previous-page full-page figures and next-page figures", async () => {
  const S = loadScanner();
  const vp = { width: 600, height: 800 };

  // Page 0: full-page figure with only tiny axis labels (no body text, no caption)
  const p0 = S.extractPageData(0, vp, {
    items: [
      makeTextItem("A", 60, 720, 10, 11),
      makeTextItem("B", 60, 400, 10, 11),
      makeTextItem("Time (h)", 280, 90, 45, 8),
    ],
  });

  // Page 1: Caption for Fig. 2 at very top (y=735), dense body text right below (y=97..705),
  // and caption for Fig. S1 at very bottom (y=80)
  const p1Items = [
    makeTextItem("Fig. 2 | Full-page multi-panel microscopy results from previous page.", 60, 735, 470, 8.5),
  ];
  for (let i = 0; i < 39; i++) {
    p1Items.push(
      makeTextItem(
        "Dense body text paragraph occupying the middle of page two without space for figures.",
        60,
        705 - i * 16,
        480,
        9.5
      )
    );
  }
  p1Items.push(makeTextItem("Fig. S1 | Supplementary plot rendered on the next page.", 60, 80, 440, 8.5));
  const p1 = S.extractPageData(1, vp, { items: p1Items });

  // Page 2: uncaptioned figure at top half (y=420..760), body text below (y=120..380)
  const p2Items = [makeTextItem("Panel a", 70, 700, 35, 8)];
  for (let i = 0; i < 16; i++) {
    p2Items.push(
      makeTextItem(
        "Continuation body text on page three below the supplementary figure region.",
        60,
        380 - i * 15,
        480,
        9.5
      )
    );
  }
  const p2 = S.extractPageData(2, vp, { items: p2Items });

  const pages = [p0, p1, p2];
  const results = await S.scanAllFigures({
    numPages: pages.length,
    getPageData: async (i) => pages[i],
    bodyFs: 9.5,
  });

  assert.equal(results.length, 2);

  // Fig. 2 caption on page 1 must link to full-page figure on page 0
  assert.equal(results[0].label, "Fig. 2");
  assert.equal(results[0].figPageIndex, 0);
  assert.equal(results[0].caption.pageIndex, 1);
  assert.ok(results[0].rect.y1 - results[0].rect.y0 > 500, "should capture full-page figure on page 0");

  // Fig. S1 caption at bottom of page 1 must link to top figure on page 2
  assert.equal(results[1].label, "Fig. S1");
  assert.equal(results[1].category, "supp");
  assert.equal(results[1].figPageIndex, 2);
  assert.equal(results[1].caption.pageIndex, 1);
  assert.ok(results[1].rect.y0 > 380 && results[1].rect.y1 > 700, "should capture top figure region on page 2");
});

test("Task 14.3: scanAllFigures supports cancellation via isCanceled() and yields across chunks", async () => {
  const S = loadScanner();
  const vp = { width: 600, height: 800 };
  const emptyPage = (i) => S.extractPageData(i, vp, { items: [] });

  let calls = 0;
  let canceled = false;
  const results = await S.scanAllFigures({
    numPages: 12,
    getPageData: async (i) => {
      calls++;
      if (i === 4) canceled = true;
      return emptyPage(i);
    },
    bodyFs: 9,
    yieldEvery: 2,
    isCanceled: () => canceled,
  });

  assert.equal(results.length, 0);
  assert.ok(calls < 12, `should stop early once canceled (called ${calls} times)`);
});

test("Regression (Fig. 2 cross-page): long caption spanning mid-to-bottom of text page skips prev text page margin and matches next-page full figure", async () => {
  const S = loadScanner();
  const vp = { width: 600, height: 800 };

  // Page 0 (p.4 in Nature Immunology): pure two-column body text ending at y=220 with indented tail lines
  const p0Items = [];
  for (let y = 720; y >= 256; y -= 12) {
    p0Items.push(makeTextItem("Left column justified body text paragraph line here.", 50, y, 230, 9.5));
    p0Items.push(makeTextItem("Right column justified body text paragraph line here.", 320, y, 230, 9.5));
  }
  p0Items.push(makeTextItem("to drive cell-state transition.", 50, 242, 110, 9.5));
  p0Items.push(makeTextItem("Inspection of the IRF4 locus revealed a gradual loss of chroma-", 68, 228, 212, 9.5));
  p0Items.push(makeTextItem("tin accessibility at a proximal OCR located within intron 6", 50, 214, 226, 9.5));
  const p0 = S.extractPageData(0, vp, { items: p0Items });

  // Page 1 (p.5 in Nature Immunology): top half is two-column body text (y=480..720);
  // lower 50%+ is a long 34-line two-column Fig. 2 caption (y=70..462 -> blockY1 > 0.55*800 AND blockY0 < 0.45*800!)
  const p1Items = [];
  for (let y = 720; y >= 480; y -= 12) {
    p1Items.push(makeTextItem("Upper half left body text line on caption page.", 50, y, 230, 9.5));
    p1Items.push(makeTextItem("Upper half right body text line on caption page.", 320, y, 230, 9.5));
  }
  for (let i = 0; i < 34; i++) {
    const prefix = i === 0 ? "Fig. 2 | Single-cell multi-omic profiles of gene expression." : "Caption left continuation line " + i;
    p1Items.push(makeTextItem(prefix, 50, 462 - i * 11.5, 225, 8));
    p1Items.push(makeTextItem("Caption right continuation line " + i, 320, 462 - i * 11.5, 225, 8));
  }
  const p1 = S.extractPageData(1, vp, { items: p1Items });

  // Page 2 (p.6 in Nature Immunology): full-page figure a-f with small plot labels and NO caption of its own
  const p2 = S.extractPageData(2, vp, {
    items: [
      makeTextItem("a", 55, 710, 8, 10),
      makeTextItem("UMAP1", 90, 560, 32, 6.5),
      makeTextItem("FOXP3", 140, 280, 28, 6.5),
      makeTextItem("Stable Treg", 350, 120, 45, 7),
    ],
  });

  const pages = [p0, p1, p2];
  const results = await S.scanAllFigures({
    numPages: 3,
    getPageData: async (i) => pages[i],
    bodyFs: 9.5,
  });

  assert.equal(results.length, 1);
  assert.equal(results[0].label, "Fig. 2");
  assert.equal(
    results[0].figPageIndex,
    2,
    "Fig. 2 must match full-page figure on next page (page 2), NOT bottom margin/prose of previous text page (page 0)"
  );
  assert.ok(results[0].rect.y1 - results[0].rect.y0 > 500, "matched rect on page 2 must be the full-page figure");
});


