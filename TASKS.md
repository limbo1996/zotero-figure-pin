# Figure Pin 优化与修复任务清单（TASKS）

> 基线版本：`v0.1.0`（commit `bab0943`）
> 执行约定：按任务逐项开发、验证与提交，每完成一项将 `[ ]` 更新为 `[x]`。

---

## P0：安全收敛与生命周期修复

### [x] Task 01：收敛调试模式并移除 `/tmp` 任意代码执行风险

- **涉及文件**：`bootstrap.js`、`content/main.js`（`devOn`、`attach`、`_setupDevWatch`、`_startDevReport`）、`content/reader.js`（`init`、`devAutoTest`）
- **问题描述**：
  1. `FP.devOn()` 在未配置偏好项时默认返回 `true`，导致 `_setupDevWatch()` 每 1.2s 轮询全局可写的 `/tmp/figurepin-cmd.js` 并通过 `new Function` 在 Zotero Chrome 特权作用域执行任意代码，存在本地提权安全隐患；
  2. `FP.attach()` 硬编码 `dev: true`，每次打开 PDF 都会自动执行 `devAutoTest()` 在后台高倍渲染裁图，并高频覆写 `/tmp/figurepin.log` 与 `/tmp/figurepin-dev.json`。
- **解决方案**：
  1. 删除 `_setupDevWatch()`（如需交互调试，直接使用 Zotero 内置 `Tools -> Developer -> Run JavaScript`）；
  2. `FP.devOn()` 改为仅当 `Zotero.Prefs.get("extensions.figurepin.dev") === true` 时才返回 `true`（默认关闭）；
  3. `FP.attach()` 改为传入 `dev: this.devOn()`，并移除打开 PDF 自动触发的 `devAutoTest()`；
  4. 非 `dev` 模式下不再写 `/tmp` 日志与状态文件，统一改用 `Zotero.debug("[FigurePin] ...")`。
- **验收标准**：默认配置下启动 Zotero 并打开 PDF，`/tmp` 下不再生成 `figurepin*` 文件，且打开文档时无后台静默渲染开销。

---

### [x] Task 02：完善插件卸载、跨文档事件解绑与 `WeakSet` 引用管理

- **涉及文件**：`content/main.js`（`FP.readers`、`FP.shutdown`）、`content/reader.js`（`instrument`、`bindGlobalKeys`、`ensurePanel`、`destroy`）
- **问题描述**：
  1. `FP.shutdown()` 直接访问 `win[INSTANCE_KEY]` 而未走 `win.wrappedJSObject`，受 Firefox Xray 隔离影响，`destroy()` 实际未执行，且未清理阅读器工具栏上的 `.figurepin-toggle` 按钮；
  2. `instrument()` 和 `bindGlobalKeys()` 使用匿名箭头函数注册监听，`destroy()` 时无法解绑，重注入会叠加监听器；
  3. `FP.readers` 使用 `Set` 只增不减，关闭标签页后仍持有已销毁 `reader` 的引用。
- **解决方案**：
  1. 在 `FigurePin` 实例内创建 `this._ac = new AbortController()`，所有 `addEventListener` 统一传入 `{ capture: true, signal: this._ac.signal }`，`destroy()` 中调用 `this._ac.abort()` 一次性清理全部监听；
  2. `FP.shutdown()` 改经 `(win.wrappedJSObject || win)[INSTANCE_KEY]` 调用 `destroy()`，同时查找并移除 `.figurepin-toggle` 按钮；
  3. 将 `FP.readers` 改为 `WeakSet`。
- **验收标准**：在插件页禁用/重新启用插件或重复注入 `reader.js` 时，旧面板、样式、工具栏按钮被干净移除，点击图片不会触发多次监听回调。

---

## P1：稳定性、内存与核心版面/防误触改进

### [x] Task 03：补齐会话恢复标签页的工具栏按钮并解耦巡检定时器

- **涉及文件**：`content/main.js`（`init`、`_onRenderToolbar`、`attach`、`_startDevReport`）
- **问题描述**：
  1. Zotero 启动时自动恢复的 PDF 标签页在插件初始化前已完成工具栏渲染，错过了 `renderToolbar` 事件；`_ensureTimer` 虽补注入了 `reader.js`，但工具栏缺少 `.figurepin-toggle` 开关按钮；
  2. `_startDevReport()` 的 120s 定时器会顺带把 `_ensureTimer` 清除。
- **解决方案**：
  1. 抽取 `_ensureToolbarButton(reader, doc, append)`，在 `_onRenderToolbar()` 中直接调用；在 `attach(reader)` 补注入时若发现阅读器文档中尚无 `.figurepin-toggle`，则定位工具栏右侧按钮区补插该按钮；
  2. 解耦 `_ensureTimer` 与开发报告定时器，仅在启动前 30s 补扫存量标签页，后续新建标签页完全由 `renderToolbar` 事件驱动。
- **验收标准**：保持 PDF 标签页开启并重启 Zotero，恢复后的标签页顶部工具栏依然存在 Figure Pin 按钮且点击功能正常。

---

### [x] Task 04：修复同一页快速连续点图的渲染竞态覆盖

- **涉及文件**：`content/reader.js`（`pin`）
- **问题描述**：`pin()` 在 `await this.renderRegion(...)` 返回后仅校验 `this.pinned.pageIndex !== pageIndex`。若用户在同一页先点大图 A（渲染慢）、紧接着点小图 B（渲染快），A 完成后因 `pageIndex` 相同会反过来覆盖 B。
- **解决方案**：在 `FigurePin` 中维护递增请求号 `this._pinSeq = 0`；每次进入 `pin()` 记录 `const seq = ++this._pinSeq`，异步渲染返回后检查 `if (seq !== this._pinSeq || !this.pinned) return;`。
- **验收标准**：在同一页内快速连续点击两张不同图表，面板最终稳定显示最后一次点击的图与图注。

---

### [x] Task 05：限制缓存容量上限（LRU）并主动释放离屏 Canvas 内存

- **涉及文件**：`content/reader.js`（`analyze`、`renderRegion`）
- **问题描述**：`renderCache` 无上限保存数 MB 级的 PNG DataURL 字符串，`pageCache` 亦无上限；`renderRegion()` 创建的临时 `canvas`、`crop`、`t2` 用完未将宽高置零，长篇多图 PDF 连续点击会造成内存持续堆积。
- **解决方案**：
  1. 封装简单的 LRU 写入辅助函数：限制 `renderCache` 最多保留 8 条记录、`pageCache` 最多保留 30 页，超限时淘汰最早插入的键；
  2. 在 `renderRegion()` 的 `finally` 分支中将所有临时离屏 Canvas 的 `width = 0; height = 0`，促使引擎立即回收图形缓冲。
- **验收标准**：在多图长文档中连续点击 20 张以上图表，`renderCache.size <= 8`，内存不持续膨胀。

---

### [x] Task 06：增强点击入口防误触过滤（超链接、批注、取消选区、标题与空白）

- **涉及文件**：`content/reader.js`（`onClick`、`renderRegion`）
- **问题描述**：`onClick()` 目前只放行了满足 `bodyLike()` 的正文行，导致点击 PDF 内部跳转链接（图号/参考文献）、Zotero 高亮批注弹窗、章节大标题、独立公式块，或在划词选中后单击空白处“取消选区”时，都会误触发钉图。
- **解决方案**：
  1. **交互层放行**：`target.closest("a, .annotationLayer a, .linkAnnotation, .annotationPopup, .popupWrapper")` 命中时直接返回；
  2. **取消选区放行**：检查 viewer `win.getSelection()`，若 `!sel.isCollapsed && sel.toString().trim().length > 0` 则直接返回；
  3. **标题行放行**：点击落在 `.textLayer` 且字号明显大于正文（`line.fs > bodyFs * 1.18`）且非图注行时直接返回；
  4. **空白裁切拦截**：`renderRegion()` 扫描去白边后，若非白像素占比极低或有效高度 `< 36px`，返回 `null` 并在 `pin()` 中放弃展示，避免点空白处钉出白板或单行碎字。
- **验收标准**：点击文内引用链接正常跳转不钉图；划选文字后单击空白正常取消选区不钉图；点击章节标题或页内空白不误弹出面板。

---

### [x] Task 07：过滤旋转水印与页眉页脚，修正版心边界计算

- **涉及文件**：`content/reader.js`（`analyze`、`bodyFont`）
- **问题描述**：arXiv 等预印本首页左侧常有 90° 竖排时间戳水印，且页面顶/底常有页眉与页码；`analyze()` 将全部文本纳入 `contentX0..X1` 统计，导致版心左界被拉到页边，干扰双栏中缝判定、全宽图裁切范围及正文字号统计。
- **解决方案**：
  1. 在 `analyze()` 遍历 `tc.items` 时检查 `transform` 矩阵旋转分量：若 `Math.abs(t[1]) > Math.abs(t[0]) * 0.3`（竖排或大幅倾斜文字），直接跳过；
  2. 计算版心 `contentX0..contentX1` 时，排除位于页顶 `y0 > vp.height * 0.93` 或页底 `y1 < vp.height * 0.06` 的孤立页眉/页脚短行。
- **验收标准**：在带左侧竖排水印的 arXiv 论文上点击图表，裁切框左边界对齐真实正文栏边，不带入页边水印与多余白边。

---

### [x] Task 08：让图注块参与图区定界（消除图内重复图注与同栏上下双图粘连）

- **涉及文件**：`content/reader.js`（`blockAround`、`makeCaption`）
- **问题描述**：`blockAround()` 常规分支仅以成段正文行（`body`）作为上下边界，而图注字号通常偏小不被视为正文行，导致：
  1. 裁出的图下方自带整段图注截图，与面板底部的文字图注重复；
  2. 同一栏上下连续排列 `Fig. 1` 与 `Fig. 2`（中间仅隔 `Fig. 1` 图注、无正文段落）时，点击其中一张会把两张图及中间图注粘连裁成一张大图。
- **解决方案**：
  1. 先提取同栏内所有图注块的完整纵向范围 `[capBottom, capTop]`；
  2. 将图注块一并作为图区纵向阻断边界：点击点下方的 `Fig.` 图注顶边（`capTop + 2`）收紧 `bottom`；点击点上方的其他图注底边（`capBottom - 2`）收紧 `top`；
  3. 若用户直接点击在图注文字上，按图注类型偏移采样点（`Fig.` 移向图注上方，`Table` 移向图注下方）再计算图区。
- **验收标准**：常规图文混排页裁出的图片干净不含图注文字截图；同栏上下紧邻的两张图可分别独立点击钉出。

---

## P2：复杂排版增强与 UI 体验打磨

### [x] Task 09：支持双栏页面中部的跨栏大图自动扩宽

- **涉及文件**：`content/reader.js`（`blockAround`）
- **问题描述**：目前仅在 `above.length === 0 || below.length === 0`（贴页顶/页底）时才将横向范围放宽到整页版心；若跨栏大图浮动在双栏页面中部（上下均有双栏正文），会被按单栏宽度切掉另一半。
- **解决方案**：在双栏页求得当前栏图区纵向范围 `[bottom, top]` 后，检查**另一栏**在 `(bottom + 8, top - 8)` 纵向区间内是否存在成段正文行；若另一栏在该高度区间内同样无正文（说明该图表横跨两栏截断了双栏正文流），自动将横向范围扩宽为 `contentX0..contentX1`。
- **验收标准**：位于双栏论文页面中部的跨栏图/表能完整裁出左右两栏全宽。

---

### [x] Task 10：优化表格（Table）标题续读边界与裁切方向

- **涉及文件**：`content/reader.js`（`isCaption`、`makeCaption`、`blockAround`）
- **问题描述**：表格标题（`Table 1` / `表 1`）通常位于表格上方，`makeCaption()` 向下续读同栏文本时易将表头首列单元格拼入图注；同时表格区域需要优先向标题下方取界。
- **解决方案**：
  1. 增加 `captionKind(text)` 区分 `"table"` 与 `"figure"`；
  2. 当类型为 `"table"` 时，`makeCaption()` 收紧行距阈值（`gap <= fs * 1.35`），且若某行在原始基线聚类中出现了多列横向大间距切分（表头多列特征）立即停止续读；
  3. `blockAround()` 遇到上方紧邻 `Table` 标题时，以该标题底边作为 `top` 向下截取表体。
- **验收标准**：点击论文中的三线表或其上方 `Table` 标题，能准确截取表格区域，且面板下方图注不混入表头数据。

---

### [x] Task 11：修复面板放大 `> 100%` 左侧溢出裁切并支持滚轮缩放

- **涉及文件**：`content/reader.js`（`injectStyle`、`ensurePanel`）
- **问题描述**：`.fp-canvas-wrap` 使用了 `display: flex; justify-content: center; overflow: auto`，当图片放大超过面板宽度（如 `200%`）时，Flex 居中会导致左侧溢出部分无法通过横向滚动条滚到。
- **解决方案**：
  1. 移除 `.fp-canvas-wrap` 的 `justify-content: center`，改为块级 `overflow: auto` 容器配合 `.fp-img { display: block; margin: 0 auto }`；
  2. 在 `.fp-canvas-wrap` 上监听 `wheel` 事件，当 `e.ctrlKey || e.metaKey` 时阻止默认滚动并按比例调用 `this.setZoom()`。
- **验收标准**：放大至 200%–400% 时上下左右四个边缘均可完整滚动查看；支持 `Cmd/Ctrl + 滚轮` 缩放。

---

### [x] Task 12：窗口缩放自适应、深色模式适配与精准跳回图坐标

- **涉及文件**：`content/reader.js`（`init`、`applyLayout`、`injectStyle`、`jumpToPinned`）
- **问题描述**：
  1. 缩小 Zotero 窗口时，固定像素宽度的面板未重新夹紧，可能挤压遮没左侧正文；
  2. `.fp-canvas-wrap` 背景写死 `#fff`，在 Zotero 深色主题下显得刺眼；
  3. 点击 `⌖`（定位到原文）仅调用 `reader.navigate({ pageIndex })` 跳到页首，放大阅读时看不到图在页内的具体位置。
- **解决方案**：
  1. 监听阅读器窗口 `resize` 事件（纳入 `AbortController` 管理），动态将面板宽度夹紧在 `[280, clientWidth * 0.6]` 并同步更新 `#split-view` 的 `insetInlineEnd`；
  2. `.fp-canvas-wrap` 背景改用 `var(--material-background, #f5f5f5)`，仅 `.fp-img` 保留 `#fff` 底色与细边框圆角；
  3. `jumpToPinned()` 优先调用 `app.pdfViewer.scrollPageIntoView({ pageNumber: pageIndex + 1, destArray: [null, { name: "XYZ" }, rect.x0, rect.y1 + 20, null] })` 精准滚到图顶位置，异常时再回退 `reader.navigate`。
- **验收标准**：窄窗口下面板自动按比例收窄；深浅色主题切换视觉协调；点击 `⌖` 能直接滚到原文被钉图表的纵向位置。

---

## P3：全篇图表滚动流（v0.3.0）

### [x] Task 13：抽离 `content/scanner.js` 并强化图注正则与文本拼词间距

- **涉及文件**：`content/scanner.js`、`tests/scanner.test.js`
- **实现要点**：
  1. 抽离纯版面与图注分析模块挂载到 `window.__figurePinScanner`，覆盖 `isCaption`、`captionKind`、`captionCategory`、`captionLabel`、`overlapWidth`、`extractPageData`、`column`、`bodyLike`、`estimateBodyFont`、`makeCaption`、`captionBlocks`、`blockAround`、`nearestCaption`；
  2. 扩展图注正则支持 `Extended Data Fig./Table`、`Supplementary Fig./Table`、`Fig. S1`、`Table S1/A1`、中文 `附图/附表/补充图/扩展图` 等，并在 `captionLabel` 中通过前瞻 `(?![a-zA-Z])` 防止首词首字母误拼；
  3. 优化 `extractPageData` 斜体/下标词间缺空格修复（阈值 `0.18`）与 `makeCaption` 续读行数上限（同栏 `45` 行、双栏非表格 `90` 行）。
- **验收标准**：`tests/scanner.test.js` 单元测试全部通过。

---

### [x] Task 14：实现分片异步全篇图表扫描器 `scanAllFigures`

- **涉及文件**：`content/scanner.js`、`tests/scanner.test.js`
- **实现要点**：
  1. 分片遍历全篇页面（每 `yieldEvery = 4` 页让出主线程），支持 `isCanceled()` 取消；
  2. 自上而下按本页主方向 → 本页反方向 → 上/下一页跨页关联探测图区，返回文档顺序的图表清单（含 `id`、`figPageIndex`、`rect`、`caption`、`label`、`kind`、`category`）。
- **验收标准**：单栏/双栏、正文/表格/补充图、跨页图注及取消中断场景单测全部通过。

---

### [x] Task 15：注入 `scanner.js`、动态缓存扩容与单并发懒渲染队列

- **涉及文件**：`content/main.js`、`content/reader.js`、`tests/gallery-ui.test.js`
- **实现要点**：
  1. `content/main.js` 的 `attach()` 先于 `reader.js` 注入 `content/scanner.js`；
  2. `content/reader.js` 优先委托 `window.__figurePinScanner`，保留内置回退；默认缓存上限保持 `30/8`，进入全篇图表流 `openGallery()` 后自动扩容至 `60/24`；
  3. 基于 `IntersectionObserver`（`rootMargin: "450px 0px"`）实现单并发 LIFO 懒渲染队列，空白裁切自动加 `.fp-card-empty` 隐藏，`destroy()` 时断开并清空队列。
- **验收标准**：缓存扩容、单并发 LIFO 渲染、空白隐藏与销毁清理单测全部通过。

---

### [x] Task 16：实现「全篇图表滚动流」双视图面板、筛选胶囊与交互联动

- **涉及文件**：`content/reader.js`、`tests/gallery-ui.test.js`
- **实现要点**：
  1. 面板支持 `gallery`（全篇图表滚动流）与 `single`（单图专注）双视图；点击工具栏按钮默认打开全篇图表流；0 图注时展示友好空状态引导；
  2. 提供多类别筛选条（`全部` / `图` / `表` / `补充`）、横向锚点胶囊栏（`.fp-chips`）、统一缩放、独立图注展开/收起及精确 `XYZ` 原文跳转；
  3. 点击卡片图片保存 `.fp-feed.scrollTop` 进入 `single` 专注视图，`← 全部` 无缝返回并恢复滚动位置；在 `gallery` 视图下点击左侧正文图可自动高亮并滚到对应卡片（无图注图则切入 `single` 视图）。
- **验收标准**：`tests/gallery-ui.test.js` 交互单测全部通过。

---

### [x] Task 17：升级 `v0.3.0`、全量测试、打包 `.xpi` 并刷新重启 Zotero

- **涉及文件**：`manifest.json`、`PROJECT.md`、`TASKS.md`、`figure-pin.xpi`
- **实现要点**：升级版本号至 `0.3.0`，同步文档，通过全部 3 套测试套件，构建干净的 `figure-pin.xpi` 并打 `v0.3.0` 标签，覆盖安装至 Zotero 并以 `-purgecaches` 重启。
- **验收标准**：全量测试 100% 通过，`figure-pin.xpi` 包含全部核心文件，Zotero 成功重启加载 `v0.3.0`。
