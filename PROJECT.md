# Figure Pin — Zotero 图表对照阅读插件

> 版本：0.3.2　｜　目标平台：Zotero 7 / 8 / 9 / 10（本机验证于 Zotero 10.0.9 / macOS）
> 源码目录：`/Users/limbo/Project/MyAgent/zotero-figure-pin`

---

## 1. 背景与目标

阅读 PDF 文献时，图（figure）和讨论它的正文常常不在同一屏，甚至不在同一页（图在下一页、图注在上一页页脚）。Zotero 自带的阅读器只有两种相关能力：

- 点击图号链接会**跳转**到图所在页；
- Zotero 7 起，鼠标悬停图号链接会弹出一个**临时预览**（显示整页截图，尺寸小、会遮挡正文）。

Zotero 官方在论坛明确表示「常驻浮窗」不在计划内。于是目标定为：

1. 在阅读器里**点一下图**，右侧出现一个常驻面板，显示这张图；
2. 左侧正文继续正常滚动，右侧图**固定不动**；
3. 图注与图**不在同一页**时，也要把图注文字取出来放在图下面；
4. 面板可调宽、可缩放、可关闭，不破坏 Zotero 原有布局。

---

## 2. 调研：为什么必须写插件

拆开 Zotero 10 的 `app/omni.ja` 后确认：

- 阅读器是一个独立页面 `resource/reader/reader.html`，结构极简：

  ```html
  <body class="sidebar-open">
    <div id="reader-ui"></div>
    <div id="split-view">
      <div id="primary-view" class="primary-view"></div>
      <div id="secondary-view" class="secondary-view"></div>
    </div>
    <div id="printContainer"></div>
  </body>
  ```

- 每个 view 内部是一个 **pdf.js viewer iframe**，`window._reader` 是 Reader 实例，`_reader._views[i]._iframeWindow.PDFViewerApplication` 即 pdf.js 应用。
- 原生「分屏」(`toggleVerticalSplit`) 只是把同一个 PDF 渲染成两个 iframe，**不能把图钉住**：右侧仍是连续页面，会随页面滚动，且两栏共享缩放逻辑。
- 因此「固定图 + 滚动正文」必须由插件自己实现。

**方案取舍**：

| 方案 | 说明 | 结论 |
| --- | --- | --- |
| 操作原生分屏，把右侧滚到图的位置 | 复用 pdf.js 渲染，代码最少 | 右侧仍是整页、无法只显示图，图的缩放/定位不可控 |
| 复制一个隐藏 Reader 只为图渲染 | 官方预览弹窗就是这么做的 | 重、生命周期复杂，仍只能显示整页 |
| **自定义右侧面板 + 从 PDF 重渲染图区** | 剪裁精确、图注可单独排版、与正文滚动解耦 | 采用 |

最终方案：**在阅读器文档里插入一个 docked 面板；点击图时，用 pdf.js 把该页按高倍率渲染成 canvas，裁出图区，转成 PNG 显示在面板里；图注通过文字层提取，单独排版在图下方。**

---

## 3. 总体方案

### 3.1 架构

```
bootstrap.js                （插件生命周期，Zotero 主进程）
   │  loadSubScript(content/main.js)
   ▼
Zotero.FigurePin            （chrome 作用域，常驻）
   │  监听 Zotero.Reader 的 renderToolbar 事件
   │  Services.scriptloader.loadSubScript(content/reader.js, reader._iframeWindow)
   ▼
reader.js                   （运行在阅读器 iframe 内，一个阅读器一份）
   ├─ 监听 pdf.js viewer 文档的 pointer/click
   ├─ page.getTextContent() 做版面分析
   ├─ page.render() 渲染 + 裁剪
   └─ 在阅读器 document 里插入 #figurepin-panel
```

三个文件各司其职：

| 文件 | 作用域 | 职责 |
| --- | --- | --- |
| `bootstrap.js` | 插件沙箱 | startup/shutdown、错误日志、加载 main.js |
| `content/main.js` | chrome（主进程） | 注册阅读器事件、注入 reader.js、工具栏按钮、开发调试通道 |
| `content/reader.js` | 阅读器 iframe | 点击命中、图区/图注识别、渲染裁剪、面板 UI |

### 3.2 一次点击的完整链路

```
用户点击 PDF 上的图
  → reader.js onClick()
  → 坐标换算：屏幕坐标 → PDF 用户坐标
  → analyze(page)：取文字层，重建「文本行」→ 估计正文字号 / 分栏
  → blockAround()：以点击点为中心，找上下最近的「正文行」，得到图区矩形
  → findCaption()：本页找图注，找不到去相邻页找（图注在页脚/页眉的跨页情形）
  → renderRegion()：整页渲染 → 裁图区 → 去白边 → PNG dataURL
  → 面板显示：图 + 图注首句（可展开全文）+ 页号/跳转/缩放/关闭
  → #split-view 的 inset-inline-end 让出面板宽度，正文区自动缩窄
```

---

## 4. 关键实现

### 4.1 注入与生命周期

Zotero 7+ 的插件没有 overlay，只能在 bootstrap 里注册。阅读器 UI 渲染时，Zotero 会向外派发 `renderToolbar` 事件（`Zotero.Reader.registerEventListener`），这是官方推荐的注入点。

但有两个坑：

1. **会话恢复的阅读器不会重放事件**。Zotero 启动时会恢复上次的 PDF 标签，这些阅读器在插件 `init()` 之前就已经创建，`renderToolbar` 早已派发完毕。因此插件额外维护一个每 2 秒的巡检，对 `Zotero.Reader._readers` 逐个补注入，40 次后停止。
2. **注入脚本的全局对象在 chrome 侧被 Xray 包裹**。`reader._iframeWindow.__figurePin` 在 chrome 里读不到，必须走 `win.wrappedJSObject.__figurePin`。所有跨作用域访问（工具栏按钮点击、开发巡检）统一用 `wrappedJSObject`。

`reader.js` 的启动不依赖 `reader.initializedPromise`（实测在注入时机下可能永远 pending），改为：

```js
while (!window._reader && Date.now() - t0 < 5000) await sleep(100);
await Promise.race([reader.initializedPromise, sleep(2500)]);  // 超时也继续
```

### 4.2 点击命中与坐标换算

监听的是 **pdf.js viewer iframe 的 document**（捕获阶段），而不是阅读器文档——点击不会跨 iframe 冒泡。

命中判断顺序：

1. 只处理左键、未 `defaultPrevented`、且按下后位移 < 5px（避免拖拽/框选误触）；
2. `target.closest('.page')` 取页号；
3. 点击落在**正文文本行**上则直接返回（把选择文字的行为还给阅读器）；落在图/图注/图内标签上才继续；
4. `< 4%` 或 `> 96%` 页高、左右超出文字区的点击视为页边距，忽略。

坐标换算早期用 `viewport.convertToPdfPoint()`，在页面滚动/缩放后实测会得到负值（`x=-327, y=791`）。改为**比例换算**，只依赖页面自身尺寸，最稳：

```js
const rect = canvas.getBoundingClientRect();      // CSS 像素
const sx = page.width / rect.width;               // page.width 来自 getViewport({scale:1})
const sy = page.height / rect.height;
point = {
  x: (e.clientX - rect.left) * sx,
  y: page.height - (e.clientY - rect.top) * sy,   // PDF 坐标 y 轴向上
};
```

### 4.3 版面分析

`analyze(pageIndex)` 用 `page.getTextContent()` 重建文本行，结果按页缓存：

1. 每个 text item 用其 `transform` 求字号 `fs = hypot(a,b)`、基线、包围盒；
2. 按基线聚类成「视觉行」（同一基线的 item 合并）；
3. **同一基线内按横向间距再切分**：间距 `> max(28, fs*2.4)` 就断成两行。这一步是双栏论文的关键，否则左右两栏会被并成一行，图注标题会出现「左栏 + 右栏」拼接的乱句；
4. 行内 item 按 x 排序拼接，间距 `> fs*0.28` 补空格（处理 pdf.js 把单词拆成 item 的情况）。

由此得到：页宽高、所有文本行（含 bbox/字号/文本）、内容区包围盒。

**正文字号** `bodyFont()`：取前 6 页并行分析，统计「宽度 ≥ 内容宽 60% 且字号 ≥ 6.5」的行的字号众数（这本书是 8.5pt）。它用于区分正文行与图内标签（5.5–7pt）。

**分栏** `column(page, x)`：按页中线找左右两簇的间隙，间隙 > 12pt 且两侧都有足够内容则判为双栏，再按点击 x 选栏；否则视为单栏。

### 4.4 图区定位（三档策略）

`blockAround(page, point, line, bodyFs)`：

**A. 整页图分支（最关键）**
统计当前栏内「像正文」的行数，若 `< 6`，说明这页基本是图 → 直接取整页文字区宽度，纵向按图注位置定界：

```js
top = 0.96 * page.height;  bottom = 0.04 * page.height;
if (cap.y1 <= point.y) bottom = cap.y1 + 4;   // 图注在图下方：裁到图注上方
else if (cap.y0 >= point.y) top = cap.y0 - 4; // 图注在图上方（表格常见）
```

**B. 常规分支**
在所选栏内，用 `bodyLike()` 过滤出正文行：

- 宽度 ≥ 栏宽 50%；
- 字号与 `bodyFs` 相差 ≤ max(0.9, 16%)；
- 左对齐到栏左边界（±14pt），且右边界到位或宽度 ≥ 栏宽 80%；
- 必须「成段」（1.5 行内有同伴），排除孤立的图内标签。

以点击点为界，取上方最近正文行的底边为 `top`、下方最近正文行的顶边为 `bottom`。

**C. 贴边修正**
若点击上方或下方**没有任何正文行**（图贴着页面顶/底），则横向放宽到整页文字区——避免双栏页面把跨栏大图裁掉一半。

**D. 去白边**
渲染后按像素扫描，把近白（RGB 均 < 246）以外的区域裁掉，四周留 6px。这一步同时兜住了启发式留下的多余空白。

### 4.5 图注定位与标题抽取

`findCaption()`：

1. 本页找「图注行」，取与图区垂直距离最近且在 160pt 内的；
2. 找不到则查相邻页：
   - 上一页：取该页最靠下的图注，且需位于该页下 45% 区域（图在下一页顶部的典型排版）；
   - 下一页：取最靠上的图注，且需位于该页上 55% 区域。

图注识别用两条正则（中英），要求编号后有标点或行尾，避免把正文里的 "Figure 1 shows…" 误判为图注：

```js
// 英文：Fig./Figure/Table/Scheme… + 编号 + 1 个可选字母，后接 . : | 或行尾
/^\s*(?:(?:extended|supplementary|suppl\.?|supporting|appendix)\s+)?(?:fig(?:ure)?s?|tab(?:le)?s?|scheme|chart|plate|box|algorithm)\s*[.．:：]?\s*(?:[0-9]{1,3}|[IVXLC]{1,6})(?:\s*[.\-]\s*[0-9]{1,3})?(?:\s*[a-zA-Z])?\s*(?:[.．:：|]\s*|\s*$)/
// 中文：图/表 + 编号，后接空白或标点
/^\s*(?:附|补充|扩展)?\s*(?:图|表)\s*[.．:：]?\s*(?:[0-9]{1,3}|[一二三四五六七八九十]{1,3})(?:\s*[.\-]\s*[0-9]{1,3})?(?:\s+|[.．:：、，,]|$)/
```

`makeCaption()` 抽取正文：

1. 沿**同一栏**向下续读（同一左边界 ±3 字号、行距 ≤ 1.8 字号、字号不突增、遇到新图注停止）；
2. 若是双栏图注，再把**另一栏**中与图注块纵向重叠的行按 y 序拼到后面（左栏读完读右栏）；
3. 标题 = **第一个完整句子**（匹配到第一个句号，8–420 字符），而不是第一行——双栏排版里第一句往往跨两行；
4. 全文供「展开图注」使用。

### 4.6 渲染与裁剪

```js
scale = clamp(1500 / 图区宽, 1.6, 3);           // 目标约 1500px 宽
if (pageW*scale * pageH*scale > 26e6) 降 scale; // 控制 canvas 面积
整页渲染 → 按图区在 viewport 中的像素位置 drawImage 裁切 → 像素去白边 → toDataURL('image/png')
```

**必须把 canvas 建在 pdf.js viewer 自己的 document 里**：

```js
targetDoc = view._iframeWindow.document;   // 不是阅读器 document
const canvas = targetDoc.createElement('canvas');
```

早期把 canvas 建在阅读器文档里、跨文档传给 pdf.js 渲染，结果**嵌入字体全部错乱**（图上文字变成方块/重影）。原因是 pdf.js 加载字体时依赖 `canvas.ownerDocument`，跨文档导致字体表注册到错误的文档。改为在 viewer 文档内渲染后，文字完美。

### 4.7 面板 UI 与布局兼容

- 面板挂在阅读器 `document.body`，`position:absolute; top:41px`（reader 工具栏高度）；`bottom: var(--bottom-placeholder-height, 0)`；
- 关键：把 `#split-view` 的 `inset-inline-end` 设成面板宽度，正文区**真正变窄**而不是被盖住。`reader.css` 里 `#split-view` 是 `position:absolute; inset-inline-start/end:0`，所以行内样式可以安全覆盖；
- 宽度默认 `0.4 × 阅读器宽度`，夹在 300–720px，左边缘可拖拽调整；
- 面板头：图号徽标（`Fig. 3`）、页号（`p.7`）、缩放（0.5×–4×）、跳回原文、关闭；
- 图注区：默认一行标题，超长时出现「展开图注 / 收起图注」；
- `Esc` 或 ✕ 关闭，同时恢复 `#split-view` 的 `inset-inline-end`。

---

## 5. 踩过的坑与解决办法

| # | 现象 | 根因 | 解决 |
| --- | --- | --- | --- |
| 1 | 安装报「可能无法与该版本的 Zotero 兼容」 | Zotero 10 的 `Extension.sys.mjs` 强制要求 `applications.zotero.update_url`，缺失即 manifest 错误 | 补上 `update_url`（必填，非可选） |
| 2 | 同上，改版本号后仍失败 | `strict_max_version: "10.*"` 通配符不被版本比较器接受 | 写成具体版本 `10.99.99` |
| 3 | 直接往 profile/extensions 放 XPI 不生效 | Zotero 把 `extensions.startupScanScopes` 设为 0，关闭了侧载扫描 | 改为通过插件页安装；开发期用「覆盖 profile 里的 XPI + 重启」加载新代码 |
| 4 | macOS 文件选择器里 `.xpi` 是灰的 | 系统 UTI 不认 `.xpi`，Zotero 的过滤器是 `*.xpi;*.jar;*.zip` | 提供同内容的 `.zip` 副本，或 `⌘⇧G` 直接输路径 |
| 5 | 想用调试桥执行 JS，`zotero://ztoolkit-debug` 无反应 | 已装插件没有初始化 toolkit 的 DebugBridge，协议扩展没注册 | 自己实现开发通道：插件轮询 `/tmp/figurepin-cmd.js`，用 `new Function` 执行并回写结果 JSON |
| 6 | 注入后 chrome 读不到 `win.__figurePin` | content 窗口对 chrome 有 Xray 包裹 | 统一用 `win.wrappedJSObject.__figurePin` |
| 7 | 插件 init 永远不完成，点击无监听 | `reader.initializedPromise` 在注入时机下不 resolve | `Promise.race` 加 2.5s 超时；并先等 `window._reader` 出现 |
| 8 | 重启 Zotero 后点击完全没反应 | 会话恢复时 pdf.js iframe 被重建，监听绑在已销毁的旧 document 上 | 记录**绑定过的 document**（WeakSet），每 1.2s 检查当前 document，重建后自动重绑 |
| 9 | 裁出的图文字变成方块/重影 | canvas 建在阅读器文档，跨文档渲染导致 pdf.js 字体加载错位 | canvas 改在 pdf.js viewer 的 document 内创建 |
| 10 | 滚动/换页后点击坐标离谱（负值） | `viewport.convertToPdfPoint()` 在缩放后不可靠 | 改用「页面 PDF 尺寸 / canvas CSS 尺寸」比例换算 |
| 11 | 整页大图（Fig.2）左边和底部被切 | 双栏判定把整页图当成一栏，且用「正文行」当边界 | 增加整页图分支：正文行 < 6 时按整页宽度取图，纵向用图注定界；贴边时也放宽到整页宽 |
| 12 | 图注标题是「左栏 + 右栏」拼起来的乱句 | 文本行只按基线聚类，双栏同一基线的两行被合并 | 同一基线内按横向大间距（> max(28, 2.4×字号)）再切分 |
| 13 | 标题只显示半句（"…gene expression and chromatin"） | 取的是「第一行」，而第一句跨两行 | 标题改为取**第一个完整句子**，并跨栏拼接 |
| 14 | 图注文字被面板高度截断、显示不全 | 长图注整段塞进固定高度区域 | 默认只显示标题句，提供「展开图注」 |
| 15 | 开发巡检 2 分钟后停止、IOUtils 不可用 | 我写了 120s 上限；Zotero 构建里没有 `resource://gre/modules/IOUtils.sys.mjs` | 延长时限；改用 `Zotero.File.putContentsAsync` 写 base64 文本，外部再解码 |
| 16 | 补丁误删 `column()` 方法 → `this.column is not a function` | 批量替换时把中间方法一起删了 | 恢复方法并加语法检查（`node --check`）作为每次构建前的步骤 |

---

## 6. 当前状态与已知限制

**已可用**

- **全篇图表滚动流（v0.3.0）**：点击工具栏按钮默认展开右侧「全篇图表滚动流」，自动分片扫描整篇 PDF 中的正文图、表格与补充/扩展图（含跨页图注关联），按文档顺序展示；支持按类别筛选（`全部` / `图` / `表` / `补充`）、横向图号锚点胶囊快速定位、单并发 LIFO 视口懒渲染、点击卡片进入单图专注视图并用 `← 全部` 保持滚动位置返回，以及左侧点图联动高亮；
- 单栏 / 双栏论文的图区自动定位，整页大图、贴边图、跨栏大图、表格与跨页图注均可处理；
- 图区 2–3 倍矢量渲染，文字清晰；
- 面板与正文滚动解耦、可调宽、可缩放（含 `Ctrl/Cmd + 滚轮`）、深色模式适配、可精准跳回原文 `XYZ` 坐标；
- 图注标题（首句）+ 展开全文；跨页图注标注「图注位于第 X 页」。

**已知限制**

1. 表格类图注（Table 常在图**上方**）只做了方向判断，未专门优化；
2. 一页多图时只按点击位置就近取图，同一图注下的多面板会被整体框选（通常符合预期）；
3. 双栏页面中部、跨两栏的图仍可能按单栏裁剪（仅页顶/页底贴边情形做了全宽处理）；
4. 极复杂的图注排版（旁注、图注分栏跨页续写）只能启发式拼接；
5. 面板宽度/缩放不持久化，关闭后重开回到默认；
6. 不支持 EPUB，仅 PDF；
7. 当前构建仍带开发调试（写 `/tmp/figurepin-*.log`、轮询命令文件），正式分发前应移除；
8. 每次改代码需要「覆盖 XPI + 重启 Zotero」才能生效，尚未做热重载。

---

## 7. 安装、构建与调试

### 构建

```bash
cd /Users/limbo/Project/MyAgent/zotero-figure-pin
node --test tests/figure-pin.test.js
rm -f figure-pin.xpi
zip -q -r figure-pin.xpi bootstrap.js manifest.json content -x "*/.*"
```

### 安装

Zotero → 工具 → 插件 → 齿轮 → Install Plugin From File… → 选 `figure-pin.xpi`
（若文件被系统灰掉，用同内容的 `figure-pin-plugin.zip`）

### 开发期加载新代码

```bash
cp figure-pin.xpi \
  ~/Library/Application\ Support/Zotero/Profiles/lu3sq9ga.default/extensions/figure-pin@limbo.local.xpi
# 然后重启 Zotero
```

### 调试通道

插件内实现了两个开发通道（仅 `extensions.figurepin.dev !== false` 时启用）：

- **命令**：写一段返回 JSON 的 JS 到 `/tmp/figurepin-cmd.js`，插件 1.2s 内执行，结果写到 `/tmp/figurepin-cmd-result.json`；
- **状态**：每 4s 把各阅读器的面板/钉图状态写到 `/tmp/figurepin-dev.json`；
- **日志**：`/tmp/figurepin.log`。

命令示例（在真实 Zotero 里点图并抓取当前面板图）：

```js
const r = Zotero.Reader._readers[0];
const w = r._iframeWindow.wrappedJSObject;
w.__figurePin.devClick(3, 0.5, 0.5);      // 在 page 3 中心派发真实 click
await new Promise(res => setTimeout(res, 3000));
return w.__figurePin.getStatus();
```

---

## 8. 后续计划

1. **正式构建**：移除开发日志/监听，补图标与 update.json，做版本化发布；
2. **表格支持**：图注在图上方时的裁切与标题规则单独处理；
3. **多图对照**：允许并排钉 2 张图（方法图 + 结果图）；
4. **持久化**：按 tab 记住面板宽度、缩放与最后钉的图；
5. **热重载**：开发期从 `file://` 加载 reader.js，改完即生效，避免反复重启；
6. **工具栏按钮**：确保会话恢复的阅读器也有入口，并支持「上一个/下一个图」浏览；
7. **定位高亮**：在 PDF 页面上给被钉的图区画半透明框，点击框可取消钉图。

---

## 附录：文件清单

```
zotero-figure-pin/
├── PROJECT.md            本文档
├── TASKS.md              优化与功能任务清单
├── manifest.json         插件清单（id: figure-pin@limbo.local）
├── bootstrap.js          生命周期入口 / 日志
├── content/
│   ├── main.js           阅读器事件、注入、工具栏、开发通道
│   ├── scanner.js        纯版面分析、图注识别与全篇异步图表扫描器
│   └── reader.js         点击联动、双视图面板 UI、单并发懒渲染队列
└── tests/
    ├── figure-pin.test.js  基础生命周期、版面与交互回归单测
    ├── scanner.test.js     scanner.js 图注/排版与全篇扫描单测
    └── gallery-ui.test.js  全篇图表滚动流、懒渲染队列与联动单测
```
