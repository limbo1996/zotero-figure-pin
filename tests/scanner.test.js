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
