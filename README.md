# Figure Pin

[![Zotero Plugins grade](https://zoteroplugins.org/badge/zotero-figure-pin.svg)](https://zoteroplugins.org/p/zotero-figure-pin)

Zotero 7–10 PDF 图表对照阅读插件。读论文时把图和图注钉在右侧常驻面板，左侧正文照常滚动，省去在正文和跨页图表之间来回翻页。

兼容 **Zotero 7 / 8 / 9 / 10**（仅支持内置 PDF 阅读器）。

---

## 功能与用法

### 1. 一键提取全篇图表（全篇滚动流）

点击阅读器右上角工具栏的 **Figure Pin** 图标，右侧面板会自动扫描整篇 PDF 的文字层，按文档顺序把所有图表排成可上下滚动的卡片流：

- **覆盖类型**：正文图（`Fig.` / `Scheme` 等）、表格（`Table` / `表`）、补充材料图表（`Extended Data Fig./Table`、`Supplementary Fig.`、`Fig. S1`、`附图/附表`）。
- **分类筛选与快速定位**：当文档包含多种图表类别时，顶部自动出现 `全部 / 图 / 表 / 补充` 筛选条；下方提供 `Fig. 1`、`Fig. 2` 等横向胶囊栏，点一下直接滚到对应图卡片。
- **按需懒加载**：全篇索引只读文字层，卡片进入可视区域前后才触发高清矢量渲染，几十页的长论文也不会卡住正文滚动。
- **与正文联动**：全篇列表打开时，在左侧正文点击某张图会自动把右侧列表滚到对应卡片并高亮；若点击的是没有编号图注的示意图，则临时切入单图视图展示。

### 2. 点击钉住单张图（单图专注模式）

面板关闭时，直接在 PDF 页面上**点击任意图片或图注**，即可将该图单独钉在右侧（点正文普通段落、超链接或批注不会误触发，不影响正常划词）：

- 在全篇滚动流中点击任意卡片的图片，也会进入该图的单图视图方便放大细看；点面板左上角 **`← 全部`** 可回到列表原滚动位置。
- 图区按 `1.6×–3×` 倍率由 pdf.js 离屏矢量重渲染并自动裁掉多余白边，图内小字依然清晰。
- 图注通过文字层提取排在图下方，默认展示首句，长图注可点击「展开图注 / 收起图注」；图与图注跨页排布时也能自动从相邻页取回图注。

### 3. 面板操作

- **推窄正文不遮挡**：面板打开后会自动收缩左侧阅读区宽度，拖住面板左边缘可自由调节宽度，缩窄窗口时自动按比例限宽。
- **缩放**：点击面板顶部的 `−` / `+`，或在图片区域使用 `Ctrl / ⌘ + 滚轮`（范围 `0.5×–4×`）。
- **跳回原文**：点击 `⌖` 直接将左侧 PDF 滚动到该图所在页的精确纵向位置。
- **关闭**：按 `Esc`、点面板右上角 `✕` 或再次点击工具栏图标。

---

## 安装

1. 从 [GitHub Releases](https://github.com/limbo1996/zotero-figure-pin/releases/latest) 下载最新的 [**`figure-pin.xpi`**](https://github.com/limbo1996/zotero-figure-pin/releases/latest/download/figure-pin.xpi)（或按下方步骤从源码打包）。
2. 打开 Zotero，依次进入 **工具 → 插件**，点击右上角齿轮图标，选择 **Install Plugin From File…**，选中下载好的 `figure-pin.xpi`。

> **macOS 提示**：部分系统版本的文件选择器里 `.xpi` 可能呈灰色不可选。此时可在选择窗口按 `⌘⇧G` 直接粘贴文件路径，或将 `.xpi` 复制一份改名为 `.zip` 后安装。

---

## 从源码构建与测试

项目没有任何第三方依赖，不需要 `npm install`，只需要系统装有 `node`（用于运行测试）和 `zip`。

```bash
# 1. 运行全部单元测试
node --test tests/figure-pin.test.js tests/scanner.test.js tests/gallery-ui.test.js

# 2. 打包生成 figure-pin.xpi
rm -f figure-pin.xpi
zip -q -r figure-pin.xpi bootstrap.js manifest.json content -x "*/.*"
```

### 本地开发调试

Zotero 关闭了扩展目录自动侧载扫描，首次安装请走上面的插件界面；后续修改代码重新打包后，可直接覆盖 Profile 下的 XPI 并带 `-purgecaches` 重启 Zotero 以刷新脚本缓存：

```bash
cp figure-pin.xpi \
  "$HOME/Library/Application Support/Zotero/Profiles/<你的Profile目录>/extensions/figure-pin@limbo.local.xpi"

osascript -e 'tell application "Zotero" to quit'
open -a Zotero --args -purgecaches
```

默认只通过 `Zotero.debug` 输出基础日志。如需落盘调试日志（`/tmp/figurepin.log` 与 `/tmp/figurepin-dev.json`），可在 Zotero 高级设置（Config Editor）中新增布尔项 `extensions.figurepin.dev` 并设为 `true`。

---

## 目录结构

```text
zotero-figure-pin/
├── manifest.json          插件清单（ID: figure-pin@limbo.local）
├── bootstrap.js           Zotero 7–10 插件生命周期入口
├── content/
│   ├── main.js            主进程侧：阅读器工具栏按钮挂载、脚本按序注入与卸载清理
│   ├── scanner.js         阅读器侧算法：文字层行重建、分栏判断、图注识别与跨页全篇发现
│   └── reader.js          阅读器侧渲染与 UI：Canvas 裁剪去白边、单并发懒渲染队列、双视图面板
├── tests/                 基于 node:test + node:vm 的零依赖单元测试套件
└── PROJECT.md             架构设计、方案取舍与踩坑记录
```

更详细的内部实现原理与早期调研记录见 [PROJECT.md](PROJECT.md)。
