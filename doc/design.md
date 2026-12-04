# Panda Live 设计文档

| 项目 | 内容 |
|---|---|
| 文档版本 | 0.1 |
| 状态 | 评审中 |
| 更新日期 | 2026-11-22 |
| 适用版本 | v1.0 |
| 参考实现 | `workspace/markdown-viewer`（渲染能力与 Electron 集成参考） |

阅读约定：

- **MUST** 为验收项，**SHOULD** 为可降级项。
- 文中“渲染态”指用户最终看到的排版结果，“源码态”指原始文本。
- 术语首次出现给出英文。

---

## 1. 项目概述

### 1.1 产品定位

Panda Live 是本地优先的桌面文档编辑器，核心特征是**编辑区即渲染结果**。v1 以 Markdown 为主格式，支持 LaTeX 数学、MathML、PlantUML/Mermaid 图表及 MyST 扩展指令；同一文档可在所见即所得（WYSIWYG）与源码模式之间切换。

### 1.2 v1 能力范围

| 能力 | 编辑方式 | 渲染方式 |
|---|---|---|
| Markdown（GFM + frontmatter + 表格 + 任务列表） | WYSIWYG（ProseMirror）；源码模式为完整代码编辑器（CodeMirror 6） | 编辑器内直接排版 |
| LaTeX 数学公式 | WYSIWYG 公式节点（MathLive 编辑） | KaTeX 静态渲染 |
| MathML | XML 源码编辑（代码编辑器，XML 高亮） | Chromium MathML Core 原生渲染 |
| PlantUML / Mermaid | 图表节点内源码编辑 | 隐藏 iframe 沙箱渲染为 SVG |
| MyST 指令（`tab-set` / `tab-item` / `grid` / `grid-item`） | WYSIWYG 容器节点 | 自定义 NodeView |
| `.tex` 文档 | 源码编辑（完整代码编辑器） | 外部引擎编译 PDF（可选能力） |
| 工作区、多标签、会话恢复、查找替换、导出 HTML/PDF | — | — |
| 扩展系统（新增文件格式、语言、渲染器、命令） | 第三方：清单 + 扩展宿主；内置：常量内建 | 内置格式与第三方扩展汇入同一格式注册表，内置优先 |

### 1.3 非目标

- 实时协作、云端同步、账号体系。
- 完整 `.tex` 文档的 WYSIWYG 排版（v1 为源码 + 编译预览，见 §9.5）。
- Word/PDF 反向导入。
- 移动端与浏览器独立版本。
- v1 不提供在线扩展市场；仅支持本地 `.panda` 扩展安装与启用（见 §7.6）。
- 源码面板不做十六进制/二进制编辑，不提供 LSP/语言服务器与跨文件语义补全。

### 1.4 前置假设

- 目标平台：Windows、macOS、Linux。
- 文档以 UTF-8 为主；其他编码按只读打开并提示（v1 不提供转码）。
- 除首次使用 `.tex` 编译需下载 TeX bundle 外，应用可完全离线运行。
- 单窗口多标签；多窗口后续版本再评估。

### 1.5 与参考实现的关系

| `markdown-viewer` 现状 | 本设计处理 |
|---|---|
| `textarea` + 预览 | 替换为 ProseMirror WYSIWYG；源码模式改用 CodeMirror 6 |
| `marked` + KaTeX 扩展 | 替换为 remark/mdast，保留 AST 与源位置 |
| MyST 正则预处理 | 改为解析后的 mdast 转换，避免围栏正则误判 |
| PlantUML 在主线程渲染 | 改为隐藏 iframe 沙箱池 + 结果缓存 |
| IPC 直接暴露多组文件操作 | 保留能力，改为类型化契约 + zod 校验 |
| CDN 加载 Prism、Beautify 等脚本 | 全部本地打包，保证离线可用 |
| 单文件约 5000 行 | 按编辑器 / 格式 / 渲染 / 平台分层 |

---

## 2. 术语

| 术语 | 含义 |
|---|---|
| WYSIWYG | What You See Is What You Get，编辑态与最终排版一致 |
| AST | Abstract Syntax Tree；本项目 Markdown 使用 mdast，MathML 使用 XML DOM |
| NodeView | ProseMirror 中自定义节点的渲染与交互组件 |
| Source of Truth | 当前模式下唯一可写的数据源，详见 §7.2 |
| Round-trip | 源码 → 编辑器模型 → 源码的往返转换 |
| Canonicalization | 序列化时的规范化输出（如分隔符、围栏长度） |
| Sandbox Pool | 隐藏 iframe 渲染池，用于需要 DOM 的图表引擎 |
| Utility Process | Electron 主进程派生的独立 Node 进程，用于运行外部编译器等重任务 |
| Extension Host | 运行扩展代码的 Utility Process，通过受限 RPC 与主进程通信 |
| Diagnostic | 解析/编译产生的错误与警告，含位置与严重级别 |

---

## 3. 需求

### 3.1 功能需求

| ID | 需求 | 优先级 | 验收标准 |
|---|---|---|---|
| FR-01 | 打开、保存、另存为本地文件；保留编码与换行符 | P0 | 打开 UTF-8/CRLF 文件保存后换行符不变 |
| FR-02 | Markdown WYSIWYG 编辑；标题、列表、表格、代码块、图片、链接可直接操作 | P0 | 不显示 Markdown 标记符号，序列化结果可被 remark 重新解析 |
| FR-03 | Markdown 源码模式（完整代码编辑器）与实时预览；单栏/双栏切换 | P0 | 源码输入 150 ms 内更新预览；行号、语法高亮、查找替换、跳转行可用 |
| FR-04 | 数学公式：`$...$`、`$$...$$`、`\(...\)`、`\[...\]`；可视化编辑 | P0 | 公式编辑提交后可撤销，错误公式保留源码并提示 |
| FR-05 | MathML 文件打开、校验、渲染；Markdown 内嵌 MathML 只读渲染 | P1 | 非法 XML 不导致进程崩溃，显示诊断 |
| FR-06 | PlantUML、Mermaid 图表渲染；错误可视化 | P1 | 渲染超时 15 s 后降级为错误卡片，不阻塞输入 |
| FR-07 | MyST `tab-set`/`grid` 指令的解析、编辑与序列化 | P1 | 嵌套围栏长度正确，往返不丢失内容 |
| FR-08 | 工作区目录树、文件监听、外部修改冲突处理 | P1 | 外部修改后未保存文档弹出冲突选择 |
| FR-09 | 自动保存、崩溃恢复、会话恢复 | P1 | 强制退出后重启可恢复未保存内容 |
| FR-10 | 文档内查找替换（区分大小写、正则、全词） | P1 | 替换全部为单个事务，可一次撤销 |
| FR-11 | 导出 HTML、PDF；图表导出 SVG | P2 | 导出 HTML 离线可打开，数学/图表正常显示 |
| FR-12 | 主题（浅色/深色/渐变磨砂）、字号、语言（中/英）、快捷键 | P2 | 切换后无需重启，设置持久化 |
| FR-13 | `.tex` 源码 + 编译 PDF 预览 + 错误定位 | P1（可选模块） | 引擎缺失时给出明确安装引导，不阻塞其他功能 |
| FR-14 | 源码编辑器效率能力：多光标、折叠、注释切换、行移动/复制、选择匹配高亮 | P1 | VS Code 默认键位可用，所有操作可撤销 |
| FR-15 | 扩展系统：本地扩展安装/启用/禁用；贡献格式、语言、渲染器、命令与设置 | P1 | 新增格式无需改主程序；禁用扩展后回退文本打开 |

### 3.2 非功能需求

| 指标 | 目标 | 度量条件 |
|---|---|---|
| 冷启动 | 窗口可交互 ≤ 3 s | 4 核 CPU、SSD、无首次缓存 |
| 打开文件 | 1 MB Markdown 首屏 ≤ 500 ms | 含解析与首次排版 |
| 输入延迟 | 键入到绘制 p95 ≤ 32 ms | 1 MB 文档、常规段落输入 |
| 图表渲染 | p95 ≤ 2 s，硬超时 15 s | 单图 200 行以内 |
| 内存 | 1 MB 文档空闲 ≤ 300 MB | 渲染进程 RSS |
| 崩溃恢复 | 最近 5 s 内的编辑不丢失 | 自动保存草稿 |
| 扩展激活 | 单扩展懒激活 ≤ 100 ms | 20 个已安装扩展、冷启动只扫描清单不执行代码 |
| 安全 | 无脚本执行、无任意路径读写 | 安全用例集全通过；扩展无法直接访问 fs/net/DOM |
| 可访问性 | 键盘可完成全部核心操作；公式有 MathML 语义 | WCAG 2.1 AA 关键项 |

### 3.3 文件类型

| 扩展名 | 格式适配器 | 模式 |
|---|---|---|
| `.md` `.markdown` `.mdown` `.mkd` `.qmd` `.rmd` `.mdx` `.myst` `.mst` | Markdown | WYSIWYG / 源码 / 分栏 / 预览 |
| `.tex` `.latex` | LaTeX | 源码 / 分栏 / 预览（PDF 编译） |
| `.mathml` `.mml` | MathML | 源码 / 分栏 / 预览（渲染） |
| `.puml` `.plantuml` | PlantUML | 源码 / 分栏 / 预览（SVG） |
| `.mmd` `.mermaid` | Mermaid | 源码 / 分栏 / 预览（SVG） |
| `.png` `.apng` `.jpg` `.jpeg` `.jfif` `.gif` `.webp` `.bmp` `.ico` `.avif` | Image | 只读图片预览 |
| `.svg` | SVG | 源码 / 分栏 / 预览（隔离渲染） |
| `.html` `.htm` `.xhtml` | HTML | 源码 / 分栏 / 预览（sandbox iframe 渲染） |
| `.pdf` | PDF | 只读 PDF 预览 |
| `.docx` `.docm` `.dotx` `.dotm` `.doc` | Word | 只读 Word 预览 |
| `.xlsx` `.xlsm` `.xlsb` `.xls` | Excel | 只读 Excel 预览 |
| 代码语言：C/C++（`.c`/`.cc`/`.cpp`/`.hpp`…）、Java（`.java`）、JS/TS（`.js`/`.jsx`/`.mjs`/`.ts`/`.tsx`…）、Python（`.py`/`.pyi`）、Go（`.go`）、Rust（`.rs`）、C#（`.cs`）、Ruby（`.rb`）、Kotlin（`.kt`/`.kts`）、Swift（`.swift`）、Scala（`.scala`/`.sc`）、PHP（`.php`/`.phtml`）、Dart（`.dart`）、Lua（`.lua`）、Perl（`.pl`/`.pm`）、Objective-C（`.m`/`.mm`）、R（`.r`）、Shell（`.sh`/`.bash`/`.zsh`）、SQL（`.sql`） | 各语言独立格式（`CODE_FORMATS`） | 源码 + 符号大纲 |
| 数据 / 标记 / 配置：JSON（`.json`/`.jsonc`/`.json5`）、YAML（`.yaml`/`.yml`）、CSS（`.css`/`.scss`/`.less`/`.sass`）、XML（`.xml`/`.xsd`/`.xsl`/`.xslt`/`.plist`）、INI（`.ini`/`.cfg`/`.properties`）、TOML（`.toml`） | 各语言独立格式（`CODE_FORMATS`） | 源码 + 符号大纲 |
| 扩展提供的格式 | Extension Provider | 按 `capabilities`：源码或 WYSIWYG + 预览 |
| 其他未知扩展 | Text | 源码（纯文本兜底） |

`.mdx` 按 Markdown 处理，JSX 片段作为原始块保留，不执行。`.myst` / `.mst` 同样按 Markdown 处理，额外支持官方冒号围栏写法（`:::{tab-set}`）。`.puml` / `.plantuml` / `.mmd` / `.mermaid` 作为单图表文档打开：源码可写，预览为 SVG，不套用 Markdown schema。`.svg` 作为独立文本格式打开：源码按 XML 编辑，预览以 data URL 放入 `<img>` 隔离渲染，SVG 内脚本不执行、样式不影响应用界面。`.html` / `.htm` / `.xhtml` 作为文本格式打开：源码按 HTML 编辑，预览以微型浏览器方式渲染——每个文档在主进程占用一个随机端口的本地 HTTP 服务，文档所在目录即服务根，iframe 加载真实 `http://127.0.0.1:<port>/<入口文件>` 地址；入口文档返回会话内存内容（含未保存编辑），所有 `text/html` 响应在末尾注入预览脚本（页面内跳转后的文档同样可接收缩放/查找消息），其余资源由浏览器按真实 HTTP 语义解析相对路径、CSS `url()`/`@import`、脚本、XHR、cookie 与嵌套 iframe，应用不再解析 HTML 或改写资源地址。对应 VS Code Simple Browser / Live Preview 的验证过路径。iframe 带 `sandbox="allow-scripts allow-same-origin allow-forms"`，预览源与应用窗口（`file://` 或 dev server）不同源，preload 不注入，脚本拿不到 `window.panda`；页面样式不污染应用界面。iframe 是独立 browsing context，内部点击不会冒泡到父文档；注入脚本在捕获阶段监听 `pointerdown` 并经 `postMessage` 通知父窗口，父窗口在 iframe 元素上补发 `mousedown`，使工作区菜单等「点击外部关闭」浮层照常关闭。文档系统（如 RoboHelp/TL10）常用左右嵌套 frame：注入脚本把子 frame 的 Ctrl+滚轮手势逐级上送到最外层 iframe 再交应用窗口；缩放只作用于顶层文档，由 CSS zoom 连带其中的 frame，避免在子 frame 上重复设置 zoom 造成双重缩放与「默认显示」无法还原；跨源 frame 不注入、不转发。
链接分发遵循浏览器原生语义：注入脚本只拦截跨源 `http(s)` 绝对链接并经 `postMessage` 交父窗口校验后交系统浏览器；相对链接、同源链接、锚点与 `javascript:`/`data:` 一律留在 iframe 内由页面自行导航（RoboHelp 等文档系统依赖相对链接在内部 topic iframe 翻页）。资源请求只服务会话根内的真实文件，入口名命中时用内存文本；`realpath` 校验拒绝路径穿越与符号链接逃逸，父窗口 CSP 的 `frame-src` 放行 `http://127.0.0.1:*`。源码内容变化时防抖同步会话内存并递增 `revision` 触发 iframe 重载；查找请求经 `postMessage` 转发进 iframe，在 iframe 文档内高亮，iframe 内 `Ctrl+F` 也会转发给父窗口。Office 文档（`.docx` / `.xlsx` 及变体）按二进制只读文档打开：不读文本、默认预览模式、跳过编辑与保存，专用面板动态加载渲染库（docx-preview / SheetJS `xlsx`）渲染磁盘字节，库输出 HTML 一律经 DOMPurify 消毒后进入 DOM。Word 采用连续流式布局（不分页、不渲染页眉页脚），扁平化呈现（覆盖库自带的灰色「桌面」背景与页级阴影，内容无边框卡片、直接铺开），Word 带与 PDF/图表/图片预览一致的缩放工具栏（Ctrl+=/−/0），工具栏主控件紧凑靠左，默认显示与页宽显示动作靠右。Word 还支持侧栏大纲：从 docx 包内 styles.xml 解析标题层级，点击大纲项跳转渲染段落。旧版 OLE2 二进制容器（`.doc`）按容器魔数识别并提示「用 Microsoft Office 另存为 `.docx` 后重新打开」；`.xls` 由 SheetJS 直接解析。

---

## 4. 架构决策

### 4.1 ADR-01：桌面框架采用 Electron

| 方案 | 优势 | 代价 | 结论 |
|---|---|---|---|
| Electron | Chromium 版本固定、Node 生态完整、electron-builder/updater 成熟、与参考项目一致 | 安装包约 100–150 MB，内存高于原生 | **采用** |
| Tauri 2 | 安装包小、Rust 后端 | 依赖系统 WebView 版本差异；文件监听、TeX 进程等系统能力需额外 Rust 插件 | 不采用 |
| WebView2 + WinUI | 体积小、系统集成好 | 仅 Windows；跨平台需另写宿主 | 不采用 |

约束：若产品最终确认仅支持 Windows，可替换为 WebView2 宿主以降低体积；本文档按跨平台设计。

### 4.2 ADR-02：编辑器内核采用 ProseMirror + CodeMirror 6

| 方案 | 结论 |
|---|---|
| **ProseMirror（直接依赖）** | **采用**。Schema、事务、NodeView、位置映射可控，适合自定义 Markdown/数学/指令节点 |
| Tiptap 3 | 不采用。封装层的扩展与序列化能力不足以抵消自定义 AST 映射的复杂度 |
| Lexical / Slate | 不采用。Markdown 往返与表格支持需自建较多能力 |
| textarea + 预览（参考项目现状） | 不采用。不满足“编辑区即渲染结果” |

源码模式使用 CodeMirror 6，与 ProseMirror 独立维护撤销栈。

### 4.3 ADR-03：Markdown 解析采用 unified/remark

| 方案 | 结论 |
|---|---|
| **unified + remark-parse + remark-gfm + remark-stringify** | **采用**。产出 mdast，保留源位置，插件生态完整，便于无损往返 |
| marked | 不采用。以 HTML 字符串为中心，难以做节点级映射与未知语法保留 |
| markdown-it | 不采用。同上，且自定义 AST 映射需额外适配 |

### 4.4 ADR-04：数学渲染采用 KaTeX + MathLive + 原生 MathML

- **KaTeX**：静态渲染，速度快，输出 HTML + MathML（`output: 'htmlAndMathml'`），保证可访问性。
- **MathLive**：仅在编辑公式时按需加载，提供可视化公式编辑与 LaTeX 输出。
- **MathML**：`.mathml`/`.mml` 与内嵌 MathML 使用 Chromium 原生 MathML Core 渲染；v1 不做 MathML → LaTeX 自动转换。

### 4.5 ADR-05：图表采用隐藏 iframe 沙箱池

`@plantuml/core` 由 TeaVM 编译，渲染依赖 DOM 与全局状态，无法直接在 Web Worker 中运行；Mermaid 同样依赖 DOM。因此采用隐藏 iframe 作为渲染沙箱：

- 每个 iframe 持有独立 JS 上下文与 DOM，互不污染全局状态。
- 主线程只负责调度、缓存与 SVG 消毒，不执行图表引擎。
- 池大小 2，任务按 iframe 串行，池间并行；超时销毁重建。

### 4.6 ADR-06：`.tex` 文档采用源码 + 外部引擎编译

完整 LaTeX 文档的 WYSIWYG 排版不在 v1 范围。`.tex` 以 CodeMirror 源码为唯一写面，PDF 为派生视图。编译放在 Electron Utility Process 中执行，避免阻塞主进程与渲染进程；优先使用 Tectonic，缺失时允许配置本地 `latexmk`/`xelatex`。

### 4.7 ADR-07：扩展采用声明式清单 + 隔离扩展宿主

| 方案 | 优势 | 代价 | 结论 |
|---|---|---|---|
| **清单 + Utility Process 扩展宿主** | 第三方扩展代码不进入渲染进程；能力与权限可审计；内置格式复用同一 API | 需维护 RPC 契约与宿主生命周期 | **采用** |
| 渲染进程直接 `import()` 扩展 | 实现简单，NodeView 无缝 | 扩展可访问 `window.panda`、DOM 与全部应用状态，无法安全隔离 | 不采用 |
| 纯声明式（无代码） | 最安全 | 无法表达解析/序列化逻辑，新增格式受限 | 不采用 |

边界：扩展宿主只暴露受限 API，不注入 `fs`、`net`、`child_process`；第三方扩展 v1 不能注册自定义 Schema/NodeView，只能输出 ProseMirror JSON 与消毒后的 HTML/SVG。

### 4.8 决策汇总

| 编号 | 决策 | 状态 |
|---|---|---|
| ADR-01 | Electron + Vite + electron-builder | Accepted |
| ADR-02 | ProseMirror + CodeMirror 6 | Accepted |
| ADR-03 | unified/remark 作为 Markdown AST 层 | Accepted |
| ADR-04 | KaTeX 静态渲染 + MathLive 编辑 + 原生 MathML | Accepted |
| ADR-05 | iframe 渲染沙箱池 | Accepted |
| ADR-06 | `.tex` 源码 + Utility Process 编译 | Accepted（可选模块） |
| ADR-07 | 声明式清单 + 隔离扩展宿主 | Accepted |

---

## 5. 总体架构

### 5.1 分层与依赖规则

| 层 | 职责 | 依赖规则 |
|---|---|---|
| 平台层 | 窗口、菜单、文件 IO、对话框、协议 | 只被 Main/Preload 使用 |
| 应用服务层 | 文档管理、工作区、设置、会话、导出、编译任务 | 通过 `PlatformPort` 访问平台，不直接 import Electron |
| 编辑器核心层 | Schema、事务、命令、历史、NodeView 生命周期 | 不依赖 UI 框架与 Electron |
| 格式适配层 | 解析、序列化、格式检测、诊断 | 纯函数，便于单测 |
| 扩展层 | 清单校验、权限、注册表、宿主 RPC | 只通过应用服务层访问平台；第三方扩展代码不在 Renderer 执行，内置格式的特权 UI 作为应用代码随包构建 |
| 渲染层 | 数学、图表、代码高亮、图片、PDF 预览 | 可依赖浏览器 API，不依赖 Node |
| UI 层 | 布局、标签页、工具栏、对话框、状态栏 | 只调用应用服务层 |

强制规则：`src/editor/**` 与 `src/formats/**` 禁止出现 `electron`、`node:fs`、`ipcRenderer` 引用，由 ESLint `no-restricted-imports` 保证。

### 5.2 组件图

```plantuml
@startuml
skinparam componentStyle rectangle
skinparam shadowing false

package "Main Process" {
  [IpcRouter]
  [FileService]
  [WorkspaceService]
  [SettingsService]
  [SessionService]
  [ProtocolService]
  [ExtensionService]
}

package "Preload" {
  [Typed Bridge]
}

package "Renderer" {
  [UI Shell]
  [DocumentManager]
  [ProseMirror Editor]
  [CodeMirror Source]
  [Format Adapters]
  [Extension Registry]
  [NodeViews]
  [Diagram Sandbox Pool]
}

package "Utility Process" {
  [TeX Compiler]
  [Extension Host]
}

database "Local FS" as FS
database "UserData\nsettings / session / cache" as UD

[UI Shell] --> [DocumentManager]
[UI Shell] --> [Typed Bridge]
[DocumentManager] --> [ProseMirror Editor]
[DocumentManager] --> [CodeMirror Source]
[DocumentManager] --> [Format Adapters]
[Format Adapters] --> [Extension Registry]
[Extension Registry] --> [Typed Bridge]
[ProseMirror Editor] --> [NodeViews]
[NodeViews] --> [Diagram Sandbox Pool]
[Typed Bridge] --> [IpcRouter]
[IpcRouter] --> [FileService]
[IpcRouter] --> [WorkspaceService]
[IpcRouter] --> [SettingsService]
[IpcRouter] --> [SessionService]
[IpcRouter] --> [ProtocolService]
[IpcRouter] --> [TeX Compiler]
[IpcRouter] --> [ExtensionService]
[ExtensionService] --> [Extension Host]
[ExtensionService] --> UD
[FileService] --> FS
[WorkspaceService] --> FS
[ProtocolService] --> FS
[SettingsService] --> UD
[SessionService] --> UD
@enduml
```

### 5.3 核心数据流

```text
文件字节 → FormatAdapter.parse → ParsedDocument(AST)
       → FormatAdapter.toEditor → ProseMirror Node → EditorState
       → 用户事务 → EditorState 新版本
       → FormatAdapter.fromEditor → 源码 → 原子写入
```

渲染视图永远由当前 Source of Truth 派生，不反向修改，避免双写冲突。

渲染一致性：WYSIWYG NodeView、源码预览、HTML 导出与 PDF 打印共用同一个纯函数渲染层（输入块节点 attrs，输出 React 元素或 HTML）；NodeView 只负责交互与 DOM 生命周期，避免四套渲染结果分叉。

扩展格式：`ExtensionFormatProvider.parse` 在 Extension Host 返回 `PMJson`，渲染进程用 `schema.nodeFromJSON()` 校验后进入同一数据流；序列化同样经宿主执行，应用主干不感知具体格式。

---

## 6. 进程与运行时模型

### 6.1 进程职责

| 进程/上下文 | 职责 | 禁止事项 |
|---|---|---|
| Main | 窗口生命周期、菜单、文件 IO、工作区监听、协议注册、编译任务调度 | 不解析文档、不执行编辑器逻辑 |
| Preload | 用 `contextBridge` 暴露最小化、类型化的 `window.panda` | 不暴露 `ipcRenderer`、`fs`、`child_process` |
| Renderer | UI、编辑器、格式转换、渲染调度、SVG 消毒、PDF.js 预览 | 不直接访问文件系统 |
| Utility Process | 启动 TeX 引擎、读取日志、产出 PDF、资源限制 | 不持有窗口，不接收渲染进程任意命令 |
| Extension Host | 加载扩展入口、执行解析/序列化/渲染逻辑、受限 RPC | 不注入 `fs`/`net`/`child_process`，不访问 DOM 与 `window.panda` |
| iframe Sandbox | 运行 PlantUML/Mermaid 引擎并返回 SVG | 不加载 preload，不访问 `window.panda`，不执行用户 HTML |

### 6.2 启动序列

```plantuml
@startuml
actor User
participant Main
participant Renderer
participant "SettingsService" as Settings
participant "SessionService" as Session

User -> Main: 启动应用
Main -> Main: app.whenReady()
Main -> Main: 注册 panda-res / panda-pdf / panda-sandbox / panda-ext 协议
Main -> Main: 扫描扩展清单（不执行代码）
Main -> Main: 创建 BrowserWindow（preload + sandbox）
Main -> Renderer: loadURL / loadFile
Renderer -> Renderer: UI 首屏
Renderer -> Session: session:load()
Session --> Renderer: tabs + layout + scroll
Renderer -> Settings: settings:get()
Settings --> Renderer: theme / locale / editor options
Renderer --> User: 恢复工作区与标签页
@enduml
```

### 6.3 打开、编辑、保存序列

```plantuml
@startuml
actor User
participant "UI Shell" as UI
participant "DocumentManager" as DM
participant "FormatAdapter" as FA
participant "ProseMirror" as PM
participant "Bridge" as BR
participant "FileService" as FS

User -> UI: 打开文件
UI -> BR: dialog:openFiles()
BR -> FS: showOpenDialog()
FS --> BR: paths
BR --> UI: FileRef[]
UI -> DM: openFile(path)
DM -> BR: fs:readText(path)
BR -> FS: read + stat + sha256
FS --> BR: content + mtime + hash
BR --> DM: FileSnapshot
DM -> FA: parse(source)
FA --> DM: ParsedDocument
DM -> PM: toEditor + EditorState
DM --> UI: Tab ready
User -> PM: 输入
PM -> DM: transaction（dirty=true）
DM -> DM: 自动保存防抖（可配置 5–30 s，默认 10 s）
DM -> FA: fromEditor(doc)
FA --> DM: markdown
DM -> BR: fs:writeText(path, content, baseHash)
BR -> FS: 临时文件 + rename
FS --> BR: 新 mtime + hash
BR --> DM: ok
DM --> UI: 状态栏显示已保存
@enduml
```

---

## 7. 文档模型与格式适配

### 7.1 运行时对象

```ts
import type { EditorState as PMEditorState } from "prosemirror-state";
import type { Node as PMNode } from "prosemirror-model";
import type { EditorState as CMEditorState } from "@codemirror/state";

type BuiltinDocumentFormat =
  // 文档 / 标记 / 数学
  | "markdown" | "latex" | "mathml"
  // 图表
  | "plantuml" | "mermaid"
  // 二进制与只读预览
  | "pdf" | "image" | "docx" | "xlsx"
  // 标记 / 样式 / 数据（含大纲）
  | "svg" | "html" | "css" | "xml" | "json" | "yaml" | "ini" | "toml"
  // 主流代码语言（各自独立格式，含大纲）
  | "cpp" | "java" | "javascript" | "python" | "sql" | "php"
  | "csharp" | "go" | "rust" | "ruby" | "kotlin" | "swift"
  | "scala" | "dart" | "lua" | "perl" | "objectivec" | "shell" | "r"
  // 纯文本兜底
  | "text";

// 扩展格式的 id 由清单声明；内置格式固定为 BuiltinDocumentFormat
type DocumentFormat = BuiltinDocumentFormat | (string & {});

type EditorMode = "wysiwyg" | "source" | "split" | "preview";

interface DocumentRecord {
  id: string;                    // 会话内唯一 ID
  path: string | null;           // 绝对路径；新建文档为 null
  format: DocumentFormat;
  encoding: string;              // "utf-8"；只读打开时为检测到的编码
  eol: "lf" | "crlf";
  bom: boolean;
  readOnly: boolean;             // 编码不支持或权限不足
  savedHash: string;             // 已落盘内容的 sha256；新建为 ""
  savedMtimeMs: number;
  dirty: boolean;
}

interface DocumentRuntime {
  record: DocumentRecord;
  mode: EditorMode;
  pmState?: PMEditorState;       // mode=wysiwyg
  cmState?: CMEditorState;       // mode=source/split/preview
  parsed?: ParsedDocument;
  diagnostics: Diagnostic[];
  renderGeneration: number;      // 预览/派生视图的过期结果校验
}
```

`DocumentRuntime` 由 `DocumentManager` 持有；React 只订阅摘要状态（标题、dirty、诊断数量），不复制 `EditorState`。

### 7.2 Source of Truth

| 模式 | 可写数据源 | 派生视图 | 说明 |
|---|---|---|---|
| WYSIWYG | ProseMirror `EditorState` | 源码（只读，按需生成） | 主模式 |
| Source | 源码文本（CodeMirror） | Markdown 预览 | 预览只读 |
| Split | 左侧源码（CodeMirror） | 右侧预览 | 仅一个写面 |
| Preview（`.tex`） | 源码（CodeMirror） | PDF | 编译结果只读 |
| Preview（图表文件） | 源码 | SVG | 渲染结果只读 |
| Preview（`.svg`） | 源码 | 隔离渲染的 SVG | 渲染结果只读 |
| MathML | XML 源码 | 原生渲染 | 渲染结果只读 |

**规则：任一时刻只允许一个可写面。** 双写会导致撤销栈、脏标记与选区不同步。

### 7.3 文档生命周期

```plantuml
@startuml
[*] --> Loading
Loading --> Clean: 读取并解析成功
Loading --> LoadError: IO / 解析失败
LoadError --> Loading: 重试
Clean --> Dirty: 编辑事务
Dirty --> Saving: 自动保存 / 手动保存
Saving --> Clean: 写入成功且无新编辑
Saving --> Dirty: 写入成功但有新编辑
Saving --> SaveError: 写入失败
SaveError --> Dirty: 重试或另存为
Clean --> Loading: 外部修改（静默重载）
Dirty --> Conflict: 外部修改且本地有改动
Conflict --> Clean: 重新加载 / 忽略外部修改
Conflict --> Dirty: 保留本地修改
Dirty --> [*]: 进程异常退出
[*] --> Recovery: 启动时扫描到草稿
Recovery --> Dirty: 恢复
Recovery --> [*]: 丢弃
Clean --> [*]: 关闭标签
@enduml
```

### 7.4 格式适配器接口

```ts
interface Diagnostic {
  severity: "error" | "warning" | "info";
  message: string;
  line?: number;     // 1-based；不可得时省略
  column?: number;   // 1-based
  code?: string;     // 附录 A 错误码
}

interface ParsedDocument {
  format: DocumentFormat;
  ast: unknown;          // mdast Root / XML DOM / 图表源码
  source: string;        // 原文，供 raw 切片与序列化
  diagnostics: Diagnostic[];
}

interface ParseContext {
  path: string | null;
  format: DocumentFormat;
}

interface SerializeContext {
  eol: "lf" | "crlf";
}

interface FormatAdapter {
  readonly id: DocumentFormat;
  readonly extensions: readonly string[];
  readonly capabilities: {
    source: boolean;           // 提供源码模式
    wysiwyg: boolean;          // 提供 WYSIWYG 模式
    preview: "inline" | "compiled" | "none";
    outline: boolean;
    exportHtml: boolean;
  };

  detect(input: { path: string; head: string }): number; // 0..1 置信度
  parse(source: string, ctx: ParseContext): ParsedDocument;
  toEditor(parsed: ParsedDocument, schema: PandaSchema): PMNode;
  fromEditor(doc: PMNode, ctx: SerializeContext): string;
  validate?(source: string, ctx: ParseContext): Diagnostic[];
}
```

注册表按 `id` 与扩展名索引；冲突解析规则见 §7.6.4。统一注册表对上层暴露异步接口：`parse` 返回 `Promise<ParsedDocument>`，内置适配器的同步实现由注册表包装，扩展 provider 经宿主 RPC 天然异步；`detect` 同理，仅在扩展名无法唯一判定时调用。`PandaSchema` 指 `src/editor/schema.ts` 导出的 ProseMirror `Schema`。

### 7.5 往返与无损策略

1. **语义往返**而非字节往返。允许的规范化：数学分隔符统一、代码围栏长度、行尾空白、属性顺序。
2. **未知语法保留**：mdast 中无法映射的节点转为 `raw_markdown` 原子节点，保存原始文本切片；序列化时原样输出。
3. **幂等性**：`serialize(parse(x))` 连续执行两次，第二次输出必须与第一次一致。
4. **风险提示**：WYSIWYG 操作可能改变原始排版（如列表符号统一为 `-`），状态栏不承诺字节级还原。

验收性质：对语料库执行 `parse → serialize → parse → serialize`，第二次结果与第一次逐字相等，且两次 AST 语义等价。

### 7.6 扩展模型与格式插件

目标：新增文件格式不改应用主干。内置格式以 TypeScript 常量内建（`src/formats/registry.ts` 定义格式与扩展名，`src/extensions/registry.ts` 的 `BUILTIN_CAPABILITIES` / `BUILTIN_EXTENSIONS` / `BUILTIN_SYNTAX` 登记能力、扩展名与高亮语法），标记 `builtin: true`、无清单、不经扩展宿主；第三方扩展经 `extension.json` 清单 + 独立宿主注册。两类格式最终汇入同一 `FormatEntry` 注册表，检测时内置优先（§7.6.4）。

#### 7.6.1 扩展类型

| 类型 | 位置 | 信任级别 | 能力 |
|---|---|---|---|
| 内置格式 | 源码内建（`src/formats/registry.ts` + `src/extensions/registry.ts` 常量），随应用编译 | 完全信任 | 格式、语言、渲染器、Schema、NodeView |
| 本地扩展 | `userData/extensions/<publisher>.<name>/` | 显式启用 + 权限声明 | v1 仅格式、语言、渲染器、命令、设置；不可注册 Schema/NodeView |
| 市场扩展 | 后续版本 | 本地扩展 + 签名校验 | 同本地扩展 |

Markdown、LaTeX、MathML、图表等内置格式以 TypeScript 常量直接内建（见 `src/extensions/registry.ts` 的 `BUILTIN_CAPABILITIES` / `BUILTIN_EXTENSIONS` / `BUILTIN_SYNTAX`），标记 `builtin: true`，确保公开 API 覆盖真实需求；特权 API `pandaInternal` 仅内置代码可用。内置格式的解析/序列化实现放在 `src/formats/<format>/`，无 `extension.json` 清单、不经过扩展宿主，启动即就绪、零运行时开销。

第三方扩展入口（宿主内）只负责 `detect`/`parse`/`serialize`；Schema 与 NodeView 属于渲染进程代码，由应用通过 `pandaInternal` 注册，扩展（含内置）都不把 UI 代码放入宿主。格式检测统一由 `src/extensions/registry.ts` 的 `detectFormatEntry()` 完成——内置格式优先（`builtinFormatFor()`），未命中再查扩展贡献（`matchExtension()`）；内置格式的类型与能力集合（`PREVIEW_FORMATS` / `CODE_FORMATS`）维护在 `src/formats/registry.ts`。

#### 7.6.2 清单

`extension.json`：

```json
{
  "id": "acme.asciidoc",
  "version": "1.0.0",
  "engines": { "panda": "^1.0.0" },
  "main": "extension.js",
  "activationEvents": ["onFormat:asciidoc"],
  "permissions": ["workspace:read"],
  "contributes": {
    "formats": [{
      "id": "asciidoc",
      "extensions": [".adoc", ".asciidoc"],
      "capabilities": {
        "source": true,
        "wysiwyg": false,
        "preview": "inline",
        "outline": true,
        "exportHtml": true
      },
      "language": "asciidoc"
    }],
    "languages": [{
      "id": "asciidoc",
      "extensions": [".adoc", ".asciidoc"],
      "commentTokens": { "line": "//" },
      "folding": "indentation"
    }],
    "commands": [
      { "id": "asciidoc.exportHtml", "title": "AsciiDoc: 导出 HTML" }
    ],
    "configuration": {
      "asciidoc.strict": { "type": "boolean", "default": false }
    }
  }
}
```

`main` 为 CommonJS 入口，导出 `activate(ctx: ActivationContext): void | Promise<void>` 与可选 `deactivate()`；`ctx.api` 即 §7.6.3 的 API。`publisher` 与 `name` 由 `id` 的 `<publisher>.<name>` 前缀决定；`displayName`、`description` 可选。

#### 7.6.3 扩展 API

```ts
interface PandaExtensionApi {
  readonly version: "1";
  readonly schemaVersion: number;
  formats: {
    registerProvider(provider: ExtensionFormatProvider): Disposable;
  };
  languages: { register(def: LanguageDefinition): Disposable };
  renderers: { register(def: RendererDefinition): Disposable };
  commands: {
    register(id: string, handler: (args?: unknown) => Promise<unknown>): Disposable;
  };
  settings: {
    define(schema: SettingsSchema): Disposable;
    get<T>(key: string): T;
  };
  workspace: {
    onDidOpen(listener: (doc: DocumentSummary) => void): Disposable;
  };
  log: Logger;
}

type PMJson = ReturnType<PMNode["toJSON"]>;

interface ExtensionFormatProvider {
  id: string;
  extensions: readonly string[];
  detect?(input: { path: string; head: string }): number;   // 0..1，与 §7.4 一致
  parse(source: string, ctx: ParseContext): Promise<{
    doc: PMJson;               // 仅使用内置 Schema 节点
    diagnostics: Diagnostic[];
  }>;
  serialize(doc: PMJson, ctx: SerializeContext): Promise<string>;
  renderPreview?(doc: PMJson, ctx: RenderContext): Promise<string>; // 消毒前 HTML
  outline?(doc: PMJson): OutlineNode[];
}

interface LanguageDefinition {
  id: string;
  extensions: string[];
  syntax: "markdown" | "stex" | "xml" | "plain" | "regex";
  tokenRules?: Array<{ regex: string; token: string }>; // syntax="regex" 时使用
  commentTokens?: { line?: string; block?: [string, string] };
  folding?: "indentation" | "syntax";
}

interface RendererDefinition {
  kind: string;                       // 对应 diagram_block.kind
  render(source: string, ctx: RenderContext): Promise<string>; // 返回 SVG
}

interface RenderContext {
  theme: "light" | "dark";
  path: string | null;
}

interface OutlineNode {
  id: string;
  level: number;
  text: string;
  children: OutlineNode[];
}

interface DocumentSummary {
  id: string;
  title: string;
  path: string | null;
  format: DocumentFormat;
}

interface ActivationContext {
  extensionId: string;
  extensionPath: string;
  api: PandaExtensionApi;
  subscriptions: Disposable[];
}

interface ExtensionInfo {
  id: string;
  version: string;
  publisher: string;
  displayName: string;
  builtin: boolean;
  enabled: boolean;
  permissions: string[];
  error?: string;
}

type SettingsSchema = Record<string, {
  type: "boolean" | "string" | "number";
  default: unknown;
  enum?: unknown[];
  description?: string;
}>;

interface Disposable {
  dispose(): void;
}

interface Logger {
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
  debug(message: string, data?: unknown): void;
}
```

- `PMJson` 由渲染进程用当前 `schema.nodeFromJSON()` 校验后接入；扩展不接触 `EditorState`。
- 扩展输出的块节点不写 `nodeId`，由应用侧插件统一分配。
- 第三方扩展只能使用内置 Schema 节点；需要自定义编辑 UI 的格式，可映射到 `code_block`、`html_block`、`raw_markdown`、`diagram_block`，或仅提供源码 + 预览。
- 第三方语言高亮 v1 支持 `plain` 与 `regex` 规则；完整 TextMate/Lezer 语法为后续版本。
- `parse`、`serialize` 在扩展宿主执行；`renderPreview` 返回的 HTML 在渲染进程经 DOMPurify 后插入。
- `wysiwyg:false` 的格式以源码为写面：`serialize` 可原样返回源码，`parse` 仅用于生成大纲或预览，不要求构造可编辑的 `PMJson` 树。
- 清单中的 `configuration` 由设置服务统一持久化；扩展通过 `settings.get` 读取，不自行写盘。
- v1 不支持扩展贡献键位；扩展命令经 `ext:command` IPC 执行，调用超时 10 s（当前无 UI 入口）。

#### 7.6.4 生命周期与冲突

1. 内置格式在启动时以常量静态注册（无清单、无需扫描）；同时扫描 `userData/extensions/` 下的用户扩展目录，校验清单、`engines.panda`、权限、重复 `id`，以及 `contributes.formats[].language` 是否引用已声明语言。
2. 按 `activationEvents` 懒激活（`onFormat:<id>`、`onCommand:<id>`、`onStartup`）；激活超时 5 s。
3. 每次注册表变更生成不可变快照；同一快照内重复格式 `id` 拒绝注册。同一扩展名有多个 provider 时按 `detect` 分数排序；同分时内置格式优先，其次按启用顺序；仍冲突则让用户选择并记住。
4. 启用/禁用扩展立即重建快照：已打开文档持有加载时的快照直至关闭，新打开文档使用新快照；`ext:reload` 仅用于开发期重新加载扩展代码。禁用/卸载时若存在使用该格式的未保存文档，提示先保存或另存；宿主重启后此类文档回退纯文本。
5. 扩展宿主崩溃时重启并退避；同一扩展连续 3 次失败自动禁用并提示。
6. 开发调试：扩展目录可直接放入 `userData/extensions/`，通过 `ext:reload` 重新加载，无需重新打包。

#### 7.6.5 隔离与权限

- 扩展宿主是独立 Utility Process，通过 RPC 暴露受限 API；不注入 `fs`、`net`、`child_process`，不暴露 DOM。
- `permissions` 默认最小：`workspace:read` 经主进程做路径校验；v1 不提供 `network`、`clipboard` 权限。
- 扩展静态资源经 `panda-ext://<extensionId>/<path>` 只读协议加载，禁止 `..`、绝对路径与符号链接逃逸。
- 第三方扩展首次启用时展示发布者、权限、版本；v1 无签名机制，本地扩展统一标记“未验证”。
- 安装包 `.panda` 为 zip：校验清单、路径穿越、解压后总大小 ≤ 50 MB、入口文件必须位于包内。同 `id` 已安装时按 `semver` 比较：更高版本覆盖并保留启用状态，更低版本拒绝并提示。

#### 7.6.6 新增格式的接入步骤

以新增 `.adoc` 为例，最小改动集合：

1. 新建扩展目录，编写 `extension.json`，声明 `id`、`engines.panda`、`main`、`activationEvents`、`permissions` 与 `contributes.formats/languages`。
2. 入口文件导出 `activate(ctx)`：调用 `ctx.api.formats.registerProvider` 与 `ctx.api.languages.register`。
3. 实现 `parse`/`serialize`，返回与接收 `PMJson`；仅使用内置 Schema 节点，非结构化内容映射为 `code_block` 或 `raw_markdown`。
4. 如需渲染，实现 `renderPreview` 返回消毒前 HTML；如需图表能力，注册 `RendererDefinition`。
5. 打包为 `.panda`，在设置中安装并启用；无需修改主程序、Schema 或构建配置。
6. 若为内置格式，不写清单：在 `src/formats/registry.ts` 的 `BuiltinDocumentFormat` 与 `EXTENSION_MAP` 登记格式与扩展名，在 `src/extensions/registry.ts` 的 `BUILTIN_CAPABILITIES` / `BUILTIN_EXTENSIONS` / `BUILTIN_SYNTAX` 登记能力、扩展名与语法，实现放在 `src/formats/<format>/`，并纳入契约测试。

验收：禁用该扩展后，同一文件按纯文本打开，应用其余功能不受影响。

---

## 8. Markdown 实现

### 8.1 解析管线

```plantuml
@startuml
start
:读取源文本;
:BOM / EOL 规范化;
:remark-parse\n+ remark-gfm\n+ remark-frontmatter\n+ remark-math\n+ remark-myst (internal);
if (解析失败?) then (是)
  :生成 ParseDiagnostic\n降级为纯文本文档;
  stop
else (否)
endif
:mdast 规范化\n(delimiter / fence / directive);
:mdast → ProseMirror Node;
:顶层块分配 nodeId;
:创建 EditorState;
stop
@enduml
```

要点：

- 解析在渲染进程执行；超过 5 MB 或 8000 个顶层块时默认切到源码模式并提示，超过 20 MB 强制源码模式，避免长时间主线程占用。
- 解析失败不抛出到 UI 顶层，降级为纯文本并显示诊断。
- 顶层块 `nodeId` 在首次解析时生成；事务中通过 `tr.mapping` 维护，用于 NodeView 复用与缓存键。

### 8.2 扩展语法

| 语法 | 识别方式 | 内部节点 |
|---|---|---|
| YAML frontmatter | `remark-frontmatter` | `frontmatter`（原子） |
| GFM 表格、任务列表、删除线、自动链接 | `remark-gfm` | 表格节点 / `list_item.checked` / `strikethrough` mark |
| 数学 `$...$` `$$...$$` | `remark-math` | `math_inline` / `math_block` |
| 数学 `\(...\)` `\[...\]` | 自定义 micromark 扩展，解析时记录 `delimiter` | 同上；v1 序列化统一为 `$` / `$$` |
| 图表围栏 `plantuml` `puml` `{uml}` `mermaid` | 代码块 lang | `diagram_block` |
| MyST 围栏指令 | 代码块 lang `{tab-set}` 等 + 后置转换 | `tab_set` / `tab_item` / `grid` / `grid_item` |
| 原始 HTML | mdast `html` | `html_block` / `html_inline`（只读，消毒后渲染） |
| 引用式链接/图片 `[文字][id]`、`![alt][id]` | mdast `linkReference` / `imageReference` + `definition` | link mark 的 `reference` 属性 / `image.reference`；定义行按 `raw_markdown` 保留 |
| 脚注 `[^1]` 与 `[^1]: …` | mdast `footnoteReference` / `footnoteDefinition` | `raw_inline` / `raw_markdown`，只保留源码写法（渲染层不支持脚注） |
| 未知 mdast 节点 | 无映射 | `raw_markdown`（原子），行内未知节点用 `raw_inline` |

反引号围栏不需要正则预处理：外层围栏（例如六个反引号 + `{tab-set}`）被 micromark 解析为 `code` 节点，`lang` 为 `{tab-set}`，`value` 为内部文本；后置插件递归解析 `value`，将内部 `{tab-item}` 代码块转换为容器节点。该方式天然处理嵌套围栏，优于字符串替换。

官方同样支持冒号围栏（`::::{tab-set}` / `:::{tab-item}`）。解析前先做一次按行重写：识别冒号块的嵌套关系（外层冒号数更多），按内部出现的反引号围栏长度把支持的指令块改写为等价的加长反引号围栏，其余行保持不动；存在未闭合块或非法嵌套时整体不转换，按普通文本渲染，避免误伤正文。

### 8.3 mdast ↔ ProseMirror 映射

| mdast | ProseMirror | 说明 |
|---|---|---|
| `root` / `paragraph` | `doc` / `paragraph` | 直接映射 |
| `heading` | `heading`（attr `level`） | 生成稳定锚点 ID |
| `blockquote` | `blockquote` | — |
| `list` / `listItem` | `bullet_list` / `ordered_list` / `list_item` | `start` 保留 |
| `table` / `tableRow` / `tableCell` | `table` / `table_row` / `table_cell` | 保留对齐方式 |
| `code` | `code_block` 或 `diagram_block` | 按 `lang` 分流；info string 中语言后的 `meta` 保留 |
| `inlineCode` | `code` mark | — |
| `strong` / `em` / `link` / `delete` | `strong` / `em` / `link` / `strikethrough` | — |
| `linkReference` / `imageReference` | `link` mark（`reference`）/ `image`（`reference`） | 写入定义表解析出的 `href`，同时保留标签与 `referenceType`，序列化回 `[文字][id]` |
| `definition` / `footnoteDefinition` | `raw_markdown` | 定义行原样保留 |
| `footnoteReference` | `raw_inline` | 保留 `[^1]` 原文，避免被转义成 `\[^1]` |
| `image` | `image` | 相对路径经 `panda-res` 解析 |
| `math`（inline/flow） | `math_inline` / `math_block` | 保留 `notation` 与 `source` |
| `yaml` | `frontmatter` | 原子节点 |
| `html` | `html_block` / `html_inline` | 原始文本保留 |
| 未知节点 | `raw_markdown` / `raw_inline` | 记录原始切片与位置 |

### 8.4 序列化

统一路径：`ProseMirror Node → mdast → remark-stringify`。

固定选项：

```ts
{
  bullet: "-",
  fences: true,
  fence: "`",
  quotes: "\"",
  emphasis: "*",
  strong: "*",
  lineWidth: 0, // 关闭自动折行
}
```

特殊规则：

- `math`：v1 统一输出 `$` / `$$`；`delimiter` 仅用于展示原始来源，不参与序列化。
- `diagram_block`：输出代码围栏，`lang` 为 `plantuml` / `mermaid`，`meta` 原样写回 info string。
- 引用式链接/图片：`link` mark / `image` 带 `reference` 时输出 `linkReference` / `imageReference`，`referenceType` 归一为 `full` / `collapsed` / `shortcut`；用户改写地址后 `reference` 丢失，退化为内联链接。
- `raw_inline`：按 mdast `html` 节点原样输出（如 `[^1]`），不再经过文本转义。
- `tab_set` / `tab_item` / `grid` / `grid_item`：自定义序列化，围栏长度取 `max(3, 内部最大围栏长度 + 1)`；`{tab-item}` 标签写在 lang 后的 meta 位。
- `frontmatter`：仅允许位于文档首部；序列化时置于文档开头，结束分隔符后补一个空行。
- `raw_markdown`：跳过 mdast 构建，直接写入原始切片。
- GFM 表格：输出对齐行 `|---|` 时保留列对齐。
- 文件末尾补一个换行；按 `record.eol` 转换。

### 8.5 源码模式与同步

源码模式是完整代码编辑器，基于 CodeMirror 6，不只提供纯文本输入。

编辑器能力：

| 能力 | 实现 |
|---|---|
| 语法高亮 | `@codemirror/lang-markdown`（叠加 GFM）、`@codemirror/legacy-modes/mode/stex`（`.tex`）、`@codemirror/lang-xml`（MathML） |
| 行号与当前行 | `lineNumbers`、`highlightActiveLineGutter`、`highlightActiveLine` |
| 缩进与括号 | `indentOnInput`、`bracketMatching`、`closeBrackets`、缩进参考线（自定义装饰器） |
| 折叠 | `foldGutter` + 语法树原生折叠（主流编程语言）；Markdown 标题分节与围栏代码块折叠；LaTeX 章节命令折叠；PlantUML `@startuml…@enduml` 块折叠；流式解析语言按缩进兜底 |
| 多光标 | `allowMultipleSelections`；`Alt+Click` 加光标，`Ctrl+Alt+↑/↓` 上下加光标 |
| 矩形选择 | `rectangularSelection` + `crosshairCursor`；`Shift+Alt+拖拽` 进入列模式 |
| 查找替换 | `@codemirror/search`；高亮全部匹配、显示匹配计数，支持区分大小写/正则/全词/循环 |
| 跳转行 | 自定义 `gotoLine` 命令与对话框，支持 `行:列` |
| 行操作 | 删除行、上移/下移行、复制行、选中当前行 |
| 注释切换 | 按语言注释符：Markdown `<!-- -->`、LaTeX `%`、PlantUML `'`、Mermaid `%%` |
| 撤销/重做 | `history`；替换全部合并为单次撤销 |
| 选择匹配高亮 | `highlightSelectionMatches`，选中文本后高亮文档内其他出现处 |

- 主题由 CSS 变量注入；Tab 宽度、Tab 键输出单位（空格/硬制表符）、自动换行、行号显示来自设置；Tab 键插入缩进单位（有选区时整行缩进），补全菜单激活时 Tab 接受补全。
- 搜索使用自定义面板（React + CodeMirror panel），与全局 `SearchController` 共用状态；`F3` / `Shift+F3` 在匹配间跳转。
- 数学与图表围栏使用装饰器高亮，不在源码模式内嵌渲染。
- 单文档 > 20 MB 时关闭折叠与选择匹配高亮，仅保留行号、查找与基础编辑。
- 扩展语言由 `LanguageDefinition` 提供：`plain` 不启用高亮，`regex` 通过 `StreamLanguage` 包装；v1 不加载 TextMate/Lezer 语法。

双栏同步：

1. 源码变更后 150 ms 防抖，生成新的 `renderGeneration`。
2. 预览解析为 mdast → 轻量 HTML（或复用 NodeView 渲染器）；旧 generation 结果丢弃。
3. 滚动同步以标题锚点为主、百分比为辅；用户主动滚动后 2 s 内暂停自动同步。
4. 预览中的链接、图表、公式不可编辑。

模式切换算法：

```text
1. flush IME 组合输入
2. 从当前 Source of Truth 序列化/解析到目标格式
3. 依据当前顶层块 nodeId 与光标偏移恢复选区（近似）
4. 目标编辑器建立新的撤销基线
5. 更新 record.dirty 与 renderGeneration
```

撤销历史不跨模式共享，切换时清空目标编辑器历史。该行为需在 UI 首次切换时提示一次。

### 8.6 剪贴板与拖放

- 复制：同时写入 `text/plain`（Markdown/LaTeX）与 `text/html`（渲染结果）。
- 粘贴 HTML：经 DOMPurify 后由 ProseMirror `parseDOM` 接入，未知标签降级为文本；目标位置的内容模型不接受片段时（如表格单元）回退为默认粘贴，不丢内容。
- 粘贴纯文本：设置项 `editor.pasteAsMarkdown`（默认关闭）开启时按 Markdown 解析，否则作为纯文本；单段落解析结果按行内内容插入，避免拆开光标所在段落。
- 粘贴/拖入图片：经 `fs:saveImage` 由主进程校验 MIME（png/jpeg/gif/webp/bmp）与单文件 20 MB 上限，写入当前文档同目录 `assets/`，文件名 `YYYYMMDD-HHmmss-<hash8>.<ext>`，插入相对路径；无文档路径时先弹出另存为，取消则中止。WYSIWYG 的图片 NodeView 与预览把相对路径按文档目录读取为 data URL；超过 1 MB 的图片先显示「图片较大」占位与「加载图片」按钮，点击后才读取。
- 拖入文件：按扩展名新建标签或插入链接。

---

## 9. 数学、MathML 与 LaTeX

### 9.1 数学节点模型

```ts
interface MathAttrs {
  id: string;
  notation: "latex" | "mathml";
  source: string;          // LaTeX 源码或 MathML XML
  display: boolean;        // true = 块级
  delimiter?: "dollar" | "double-dollar" | "paren" | "bracket";
}
```

- 节点类型：`math_inline`（inline atom，`contenteditable=false`）与 `math_block`（block atom）。
- `source` 是唯一数据源；渲染结果不进入文档模型。
- 公式 ID 用于 KaTeX 结果缓存与 NodeView 复用。

### 9.2 渲染

- KaTeX 配置：`throwOnError: false`、`strict: "warn"`、`trust: false`、`output: "htmlAndMathml"`、`macros` 来自用户设置（默认 `\Pr → \operatorname{Pr}`）。
- CSS 与字体随应用打包，禁止 CDN。
- `trust: false` 禁止 `\href`、`\htmlClass` 等可控 HTML 注入；KaTeX 输出视为可信内容，不再经 DOMPurify（避免破坏 MathML 结构）。
- 解析错误：节点显示红色描边与错误消息，保留源码；不阻塞文档保存。

### 9.3 可视化编辑

- 选中公式节点或点击“编辑公式”后打开浮层/对话框。
- 编辑器使用 MathLive `<math-field>`，按需动态 `import()`；打开时以 LaTeX 源码初始化，实时回写预览。
- 提供“LaTeX 源码”切换页签；提交时校验 KaTeX 可解析性，错误定位到字符偏移。
- 提交为单个 ProseMirror 事务（替换节点 attrs），可一次撤销；Esc 取消，Ctrl/Cmd+Enter 提交。
- MathML 公式不进入 MathLive：显示 XML 源码编辑器 + 原生渲染预览，v1 不做自动转 LaTeX。

### 9.4 MathML 支持

`.mathml`、`.mml` 文件流程：

1. `DOMParser` 以 `application/xml` 解析，检测 `parsererror`。
2. 校验根元素为 `math` 且命名空间为 `http://www.w3.org/1998/Math/MathML`。
3. 按白名单消毒：保留结构、布局、运算符与语义元素；移除脚本、事件属性、外部引用。
4. 渲染到只读容器；样式使用应用 CSS，不加载外部 XSLT。

MathML 白名单（节选）：

| 类别 | 允许 |
|---|---|
| 结构 | `math` `mrow` `mfrac` `msqrt` `mroot` `msub` `msup` `msubsup` `munder` `mover` `munderover` `mtable` `mtr` `mtd` `mtext` `mspace` |
| 语义 | `semantics` `annotation` `annotation-xml`（仅保留文本内容） |
| 属性 | `display` `displaystyle` `scriptlevel` `mathvariant` `stretchy` `fence` `separator` `lspace` `rspace` `columnalign` `rowalign` |
| 链接 | `href` 仅允许 `http:` / `https:`，点击经主进程确认后外开 |

Markdown 内嵌 `<math>`：作为 `mathml_block` / `mathml_inline` 只读节点渲染；原始 XML 保留在节点 attrs，编辑需打开源码或对话框。

导出：

- Markdown 公式导出 HTML 时嵌入 KaTeX 的 MathML 分支。
- 公式编辑对话框提供“复制 MathML”。
- 不承诺 MathML 在其他浏览器中的排版与应用内完全一致。

### 9.5 `.tex` 文档模式

能力边界：

| 项 | v1 行为 |
|---|---|
| 编辑 | CodeMirror 源码，LaTeX 语法高亮 |
| 预览 | 外部引擎编译后的 PDF，PDF.js 渲染 |
| 触发 | 手动编译 + 保存后 1.5 s 防抖编译 |
| 诊断 | 解析引擎日志，映射到文件/行/列，问题面板可跳转 |
| 双向 SyncTeX | 不支持，接口预留 |
| 多文件工程 | 以工作区根目录为编译目录，支持相对 `\input` / `\include` |

编译序列：

```plantuml
@startuml
actor User
participant "CodeMirror" as CM
participant "DocumentManager" as DM
participant "Bridge" as BR
participant "TeX Compiler\n(Utility Process)" as TX
participant "PDF Viewer" as PDF

User -> CM: 编辑 .tex
CM -> DM: change（dirty）
DM -> DM: 保存后防抖 1.5 s
DM -> BR: latex:compile({ jobId, rootPath })
BR -> TX: 创建编译任务
TX -> TX: 计算 cacheKey + 创建临时目录
TX -> TX: 执行引擎（超时 60 s，并发 1）
TX --> BR: 日志 / 进度
BR --> DM: diagnostics
TX --> BR: PDF 路径或错误
BR --> DM: 编译结果
DM -> PDF: 加载 panda-pdf://<cacheKey>
DM --> User: PDF 预览 + 问题面板
@enduml
```

编译服务：

- 引擎优先级：Tectonic → 用户配置的 `latexmk` / `xelatex`。
- 未安装引擎：`E_ENGINE_MISSING`，UI 给出安装/配置入口；其他功能不受影响。
- 首次使用 Tectonic 需要下载 bundle，必须由用户显式确认；离线模式仅使用已缓存 bundle。
- 临时目录位于 `userData/compile/<jobId>`，任务结束或取消后清理。
- 并发度 1，队列“新任务替换旧任务”；旧任务收到取消信号并终止子进程。
- 编译只读取磁盘已保存内容：当前根文件在编译前隐式保存；其他标签的未保存修改不参与编译，UI 需提示。
- `cacheKey = sha256(rootSource + includedFilesHash + engineVersion + options)`；PDF 存于 `userData/cache/pdf/`，LRU 上限 2 GB。
- PDF.js worker 作为独立资源打包，初始化前设置 `GlobalWorkerOptions.workerSrc`；切换文档或关闭预览时终止旧 worker。
- PDF.js 关闭内嵌脚本与自动外部链接解析，链接点击走统一协议校验。
- `.pdf` 文档作为二进制只读文档打开：不读文本、跳过编辑与保存，由专用面板复用 PDF.js 渲染磁盘字节；外部更新时仅刷新元数据并提示。
- Office 文档（`.docx` / `.xlsx` 及变体）复用同一二进制只读模式：不读文本、跳过编辑与保存；专用面板按需动态 `import()` docx-preview（Word，连续流式布局不分页，渲染脚注/尾注，样式注入独立隐藏容器避免污染应用；覆盖库注入样式的灰色背景/内边距/页级阴影实现扁平化，容器级 CSS zoom 缩放工具栏与快捷键同 PDF；渲染后按 styles.xml 的 outlineLvl/内建 Heading N/basedOn 继承链解析标题层级，从真实 DOM 提取大纲并打 data-docx-heading 标记，供侧栏大纲跳转）、SheetJS `xlsx`（Excel，工作表切换 + 单元格样式 + 合并单元格，上限 5000 行 × 200 列）。两个库的输出 HTML 一律经 DOMPurify 消毒后进入 DOM；旧版 OLE2 容器（`.doc`）按魔数提示另存为新版格式。
- 安全约束见 §13.4：引擎以受限模式运行（优先启用 Tectonic `--untrusted`），工作目录限定工作区根，禁用 shell-escape 并最小化环境变量；除首次 bundle 下载外禁止网络；超时强杀。

编译契约：

```ts
interface CompileRequest {
  jobId: string;
  rootPath: string;   // 编译根文件，必须是工作区内已保存的 .tex
}

interface CompileResult {
  ok: boolean;
  pdfPath?: string;
  cacheKey?: string;
  diagnostics: Diagnostic[];
}
```

---

## 10. 图表渲染

### 10.1 沙箱协议

```ts
type BuiltinDiagramKind = "plantuml" | "mermaid";

// 扩展 renderer 可注册新的 kind
type DiagramKind = BuiltinDiagramKind | (string & {});

interface RenderRequest {
  id: string;
  kind: DiagramKind;
  source: string;
  theme: "light" | "dark";
  engineVersion: string;
}

type RenderResponse =
  | { id: string; ok: true; svg: string }
  | { id: string; ok: false; error: string; line?: number };
```

- `src/render-sandbox/index.html` + `sandbox.ts` 由 Vite 独立构建，作为 iframe 的 `src`；开发模式由 Vite dev server 提供（同源，仅限本地开发），生产由 `panda-sandbox://` 提供（跨源隔离）。
- iframe 通过 `panda-sandbox://` 独立源加载，与主页面跨源；不启用 preload，无 `window.panda`；引擎为随应用打包的受信代码，不接收用户 HTML。SVG 输出仍视为不可信数据，由父窗口消毒。
- sandbox 页面使用独立 CSP：`default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'`，禁止网络请求与外部资源。
- 消息通道使用 `postMessage`，父窗口校验 `event.source` 与 sandbox origin，sandbox 校验父窗口 origin；不接收非结构化字段。
- 池大小 2；每个 iframe 同时只处理一个任务，避免引擎全局状态竞争；池间并行。
- 任务超时 15 s：销毁该 iframe、重建、返回错误卡片。
- 节点从文档移除，或节点 `id` / 源码 / 主题变化时，取消排队任务并丢弃结果；普通编辑产生的全局版本变化不导致已就绪图表重渲染。
- 仅对进入视口附近（`IntersectionObserver`，前后各 1 屏）的图表发起渲染，其余显示源码占位。

### 10.2 引擎适配

| 项 | PlantUML | Mermaid |
|---|---|---|
| 依赖 | `@plantuml/core`（MIT） | `mermaid`（MIT） |
| 初始化 | 先加载 `viz-global.js`，再调用 `renderToString` | `mermaid.initialize({ startOnLoad: false, securityLevel: "strict", htmlLabels: false })` |
| 源码规范化 | 缺少 `@startuml`/`@enduml` 时自动补齐；拒绝 `!include` / `!import` 与远程 URL | 去除首尾空行；禁止 `click` 外链 |
| 主题 | `render(..., { dark })` | `theme: "dark"` / `"default"` |
| 错误 | 返回异常文本 + 行号（可得时） | `parseError` 行号 |

### 10.3 缓存与消毒

- `cacheKey = sha256(kind + theme + engineVersion + sanitizeVersion + normalizedSource)`；消毒逻辑变化时递增 `sanitizeVersion`，使 IndexedDB 中的旧 SVG 自动失效。
- 内存 LRU（100 项）+ IndexedDB 持久缓存（上限 200 MB）。
- 返回的 SVG 在**父窗口**消毒后缓存：DOMPurify SVG profile，禁止 `script`、`foreignObject`、事件属性、`javascript:` URL、外部 `href`；保留 `style` 仅限引擎生成内容。
- Mermaid 以内联 `max-width` 编码自然宽度，消毒时转写为固定 `width` 属性，使查看器能取到自然尺寸并支持放大；其余内联样式原样保留。
- 消毒后的 SVG 以字符串插入 NodeView；不执行任何内联脚本。
- 图表节点双击或点击「编辑代码」开关进入源码编辑；编辑窗的开/关只由该开关控制（再次点击或 Esc 取消、Ctrl+Enter 提交），失焦不自动关闭。编辑框内的事件不交给 ProseMirror，全选/双击选词不会把焦点抢回文档。
- 查看器（独立图表/图片预览、「放大查看」对话框）以自然尺寸为 100% 基准，按缩放百分比设置内容宽度；超出视口时在查看器内部滚动，工具栏固定在顶部。

---

## 11. 编辑器实现

### 11.1 Schema

节点：

| 节点 | 类型 | 关键属性 |
|---|---|---|
| `doc` / `paragraph` / `heading` / `blockquote` | 结构 | `heading.level` |
| `bullet_list` / `ordered_list` / `list_item` | 结构 | `ordered_list.start`、`list_item.checked` |
| `code_block` | 结构（文本内容） | `language`、`meta`（围栏 info string 中语言之后的部分） |
| `math_inline` / `math_block` | 原子 | §9.1 |
| `diagram_block` | 原子 | `kind`（字符串，内置 `plantuml`/`mermaid`，扩展可注册）、`source`、`meta` |
| `tab_set` / `tab_item` | 容器 | 当前页签由 NodeView 本地状态维护，不进入文档 |
| `grid` / `grid_item` | 容器 | `columns`、`outline` |
| `table` / `table_row` / `table_cell` | 结构 | `align`（按列） |
| `image` | 原子 | `src`（原始相对路径）、`alt`、`title`；引用式图片额外记录 `reference` / `referenceType`；NodeView 把相对路径按文档目录读取为 data URL |
| `frontmatter` | 原子 | `raw` |
| `mathml_block` / `mathml_inline` | 原子 | `source` |
| `html_block` / `html_inline` | 原子 | `raw` |
| `raw_markdown` | 原子 | `raw`、`reason` |
| `raw_inline` | 原子 | `raw`：行内未映射语法的原文（如脚注 `[^1]`），序列化时按 HTML 原样输出 |
| `horizontal_rule` / `hard_break` | 原子 | — |

v1 仅支持 GFM 矩形表格，不提供单元格合并；HTML 表格中的 `colspan` / `rowspan` 以原始块保留或按独立单元格降级，不进入可编辑表格。

Mark：`strong`、`em`、`code`、`link`、`strikethrough`。仅顶层块节点带 `nodeId`；内联节点与 Mark 不带。

Schema 对第三方扩展只读；扩展只能使用上述节点输出 `PMJson`。`schemaVersion` 随节点类型/属性变更递增，扩展清单的 `engines.panda` 必须匹配。

### 11.2 插件清单

| 插件 | 作用 |
|---|---|
| `history` | 撤销/重做，按块合并 |
| `keymap` | 基础键位与平台差异 |
| `inputRules` | 块级 `# `、`- `、`1. `、`> `、任务项 `[ ] ` / `[x] `（列表项内）、代码围栏 ` ```lang␠ `（行尾 Enter 由编辑器 keydown 处理）与行内 `**粗体**`、`*斜体*`/`_斜体_`、`` `代码` ``、`~~删除~~` |
| `schemaList` / `tables` / `gapCursor` / `dropCursor` | 列表、表格、光标兜底；列表内 `Enter` 新建项（任务项重置为未完成）、`Tab` / `Shift+Tab` 缩进；引用内 `Tab` / `Shift+Tab` 加深 / 减少嵌套层级 |
| `blockToolbar` | 顶部块级工具栏（Word 风格，`\|` 分组）：段落样式下拉（正文、H1–H6、代码块）、行内格式、无序列表、有序列表与任务列表、引用、代码块、分割线、插入表格/图片；高亮当前块格式，任务列表与无序列表互斥转换，列表与引用可再次点击取消 |
| `slashMenu` | 空段落输入 `/` 打开的块级命令菜单，支持上下键与 Enter |
| `inputPopover` | 链接/图片地址输入弹层，外部点击或 Esc 关闭；链接弹层提供「移除链接」，光标位于链接内时自动扩展选区 |
| `link` | 链接插入、编辑与移除（地址弹层） |
| `image` | 图片节点与相对路径解析 |
| `pasteSanitizer` | 粘贴图片经 `fs:saveImage` 转存到文档目录 `assets/` 并插入相对路径；粘贴 HTML 经 DOMPurify 消毒（白名单标签/属性，丢弃脚本、样式与内联样式）后由 schema `parseDOM` 解析为片段；纯文本按 `editor.pasteAsMarkdown` 决定是否解析为 Markdown；目标内容模型不接受时（如表格单元）回退默认粘贴 |
| `nodeId` | 顶层块 ID 生成与事务映射维护 |
| `math` | 公式节点命令、校验、编辑入口 |
| `diagram` | 图表节点命令、渲染调度 |
| `directive` | MyST 容器编辑与序列化 |
| `search` | 文档内查找替换（与源码模式共用 UI） |
| `autosave` | 脏标记、防抖保存、外部冲突 |
| `placeholder` | 空文档占位提示 |

任务项：`list_item.checked` 为 `null` 表示普通列表项，布尔值表示任务项；点击列表项左侧 `::before` 绘制的勾选框时由 `handleDOMEvents.mousedown` 切换 `checked`，不移动光标。

页内跳转：WYSIWYG 中点击 `[文字](#锚点)` 由 `scrollToAnchorId` 处理。标题锚点按实时文本用统一 slugger（`src/shared/slug.ts`，与解析共用，重复标题追加 `-1`）计算，并回退到解析时写入的 `id`，因此新建或改名后的标题仍可跳转；计算 slug 的文本会拼回标题内 `html_inline` / `raw_inline` 的原文与公式源码，与解析期 mdast `textContent` 保持一致。同时匹配原始 HTML 的 `id` / `name` 锚点；空锚点 `[回到顶部](#)` 滚动到文档顶部。目标高亮使用 Decoration，直接改节点 class 会被 ProseMirror 的属性观察还原。

代码块插入：工具栏、段落样式下拉、斜杠菜单与行内围栏共用同一命令。列表项首段等不允许替换首段时在段落之后插入；表格单元等无法容纳代码块的位置保持原文不变，并通过提示条说明原因。

视图模式：每个文档记住最近一次使用的模式，切换标签时恢复；当前模式不适用于目标格式（WYSIWYG 仅 markdown；分栏/预览要求格式有渲染预览；PDF/图片为只读预览）时自动回落到源码模式。分栏滚动联动目前只覆盖 Markdown、只同步纵向：预览的块级元素始终带 `data-src-line` / `data-src-end-line`，源码视口 1/3 行据此映射到最近的预览块并置于预览视口 1/3 处，预览视口 1/3 块反查源码行后只滚动源码（不改光标、不抢焦点），两侧使用同一视口比例避免来回拉扯；无可标注块时退回按可滚动范围比例同步。联动用「按位置匹配回写」抑制振荡：每次程序化写入都记录目标面板实际的 `scrollTop`，只有该面板在 250 ms 内以同一位置（-2 ~ +2 px）触发 scroll 才视为回写并忽略；`wheel`、键盘、指针事件会清空待匹配项，因此滚轮、方向键、PageDown、滚动条拖拽均不会被时间冷却吞掉。源码侧行号用 `lineBlockAtHeight` 从高度表读取，避免 CodeMirror 虚拟视口尚未刷新时 `posAtCoords` 返回 null 而错判为第 1 行；源码滚动直接写 `scrollTop`（不派发 `scrollIntoView`），预览反查按锚点**顶边**而非中心匹配，避免高块把源码拉回上一行；只取可见的最外层 `data-src-line` 块（嵌套列表/表格单元格共享行号、隐藏页签零尺寸块均不参与），并要求其源码行号沿 DOM 顺序严格递增：MyST 指令展开出的子块复用相对行号（如 1、6），文末块会错误反查到第 1 行，必须过滤掉。有效锚点为空时退回比例同步。大纲/问题跳转等主动定位不会被联动覆盖。HTML/PDF/图片/图表等其他格式暂不参与联动。

### 11.3 NodeView 约定

- 重节点（公式、图表、代码块、图片、PDF）必须实现 NodeView，复用 DOM，避免每次事务重建。
- 代码块 NodeView 在右上角提供语言下拉（写入 `code_block.language`，序列化为围栏 info string）；围栏 info string 中语言之后的 `meta` 原样保留。代码块内 `Tab` / `Shift+Tab` 插入或删除两个空格。
- 代码块未聚焦时叠加 Shiki 高亮层（与预览共用高亮器缓存与主题，主题切换后重新着色）；聚焦编辑时隐藏高亮层，保证光标与选区可读。高亮层 `contenteditable=false`，横向滚动与底层 `pre` 同步。
- 创建代码块的入口（工具栏、段落样式下拉、斜杠菜单、行内围栏回车）统一走同一命令：当前段落可替换时直接转换，列表项首段等不允许替换时改为在其后插入新代码块；表格单元等内容模型无法容纳时保持原文不变，并通过提示条说明。
- 图表 NodeView 的编辑框与按钮事件不交给 ProseMirror（`stopEvent`），全选、双击选词与方向键都在 textarea 内生效；编辑窗仅由「编辑代码」开关控制，失焦不关闭。
- 图片 NodeView：绝对地址（http/data/blob）直接显示；相对路径按文档目录读取为 data URL；超过 1 MB 时先显示大小占位与「加载图片」按钮；失败时显示占位提示。
- `update(node)` 仅比较 attrs 与主题；选区变化不触发重渲染。
- 异步渲染以节点 `id` + 输入哈希校验，丢弃过期结果；不使用全局编辑版本。
- NodeView 不直接修改文档；所有变更通过 command/transaction。
- `ignoreMutation` 覆盖渲染器写入的子树，避免 ProseMirror 误判外部修改。
- 交互按钮使用 `contenteditable=false`，阻止 DOM 解析。

### 11.4 命令与快捷键

| 快捷键（Windows/Linux） | macOS | 命令 |
|---|---|---|
| `Ctrl+N` / `Ctrl+O` / `Ctrl+S` / `Ctrl+Shift+S` | `Cmd` 同键 | 新建 / 打开 / 保存 / 另存为 |
| `Ctrl+W` | `Cmd+W` | 关闭标签 |
| `Ctrl+Z` / `Ctrl+Shift+Z` | `Cmd+Z` / `Cmd+Shift+Z` | 撤销 / 重做 |
| `Ctrl+F` / `Ctrl+H` | `Cmd+F` / `Cmd+Option+F` | 查找 / 替换 |
| `Ctrl+B` / `Ctrl+I` | `Cmd+B` / `Cmd+I` | 加粗 / 斜体 |
| `Ctrl+E` / `Ctrl+Shift+X` | `Cmd+E` / `Cmd+Shift+X` | 行内代码 / 删除线 |
| `Ctrl+K` | `Cmd+K` | 插入/编辑链接 |
| `Alt+=` | `Option+=` | 插入公式 |
| `Ctrl+Shift+M` | `Cmd+Shift+M` | 插入图表 |
| `Tab` / `Shift+Tab` | 同 | 列表缩进；引用内加深 / 减少嵌套层级 |
| `Alt+Enter` | `Option+Enter` | 编辑当前公式或图表源码 |
| `F2` | `F2` | 切换 WYSIWYG / 源码 |

源码模式专用快捷键（VS Code 默认方案）：

| 快捷键（Windows/Linux） | macOS | 命令 |
|---|---|---|
| `Ctrl+G` | `Ctrl+G` | 跳转行（支持 `行:列`） |
| `F3` / `Shift+F3` | `Cmd+G` / `Shift+Cmd+G` | 下一个 / 上一个匹配 |
| `Ctrl+D` | `Cmd+D` | 选中下一个相同项 |
| `Ctrl+L` | `Cmd+L` | 选中当前行 |
| `Ctrl+Shift+K` | `Cmd+Shift+K` | 删除当前行 |
| `Alt+↑/↓` | `Option+↑/↓` | 上移 / 下移当前行 |
| `Shift+Alt+↑/↓` | `Shift+Option+↑/↓` | 向上 / 向下复制当前行 |
| `Ctrl+/` | `Cmd+/` | 切换行注释 |
| `Ctrl+Shift+\` | `Cmd+Shift+\` | 跳到匹配括号 |
| `Ctrl+Enter` / `Ctrl+Shift+Enter` | `Cmd+Enter` / `Cmd+Shift+Enter` | 下方 / 上方插入空行 |

键位方案以 VS Code 默认为基准；Notepad++/UltraEdit 兼容预设通过设置 `keymapPreset` 切换（P2）。差异示例：VS Code `Ctrl+D` 选中下一个相同项，Notepad++ `Ctrl+D` 复制当前行；VS Code `Ctrl+L` 选中当前行，Notepad++ `Ctrl+L` 删除当前行。

IME：组合输入期间禁用 input rules 与自定义 keymap；`compositionend` 后统一执行延迟事务。

选区同步：原生 `Home` / `End`、`Ctrl+End`、`Shift+End` 等由浏览器改选区，ProseMirror 依赖异步的 `selectionchange` 才更新状态。自定义按键处理（斜杠菜单、`Ctrl+K`）入口先按 DOM 选区（`window.getSelection` + `view.posAtDOM`）重建 EditorState 选区，避免紧随其后的按键基于过期选区判断（否则斜杠菜单可能不弹出）；只使用公开 API，不依赖 `view.domObserver` 内部实现。NodeSelection / AllSelection 与不在文本块内的位置不参与重建。

### 11.5 查找替换

- 查找与替换是同一面板的两种模式：`Ctrl+F` 只显示查找行，`Ctrl+H` 展开替换行；面板左侧箭头可展开/收起替换，切换模式保留已输入的替换文本。
- 面板不提供关闭按钮，`Esc` 关闭；按钮悬停提示包含快捷键（如“上一个（Shift+Enter）”）。macOS 仅绑定 `Cmd+F`，替换通过面板箭头进入。
- `Ctrl+F` / `Ctrl+H` 会把当前单行（≤100 字符）选中文本带入查找框，面板已打开时同样生效；切换编辑模式或标签页会保持面板打开并沿用查找词、替换词与查找选项；`Esc` 关闭后不再自动重开；切换到 Git、PDF、图片等不支持查找的视图时自动关闭。
- 选项：区分大小写、正则、全词、循环查找。
- 替换全部在 ProseMirror 中构建单个事务；CodeMirror 使用批量变更，保证一次撤销。
- 源码模式额外提供跳转行（`Ctrl+G`，支持 `行:列`），不进入文档查找历史。
- 源码模式使用自绘 CodeMirror 面板，与 WYSIWYG 面板共用行布局与模式语义；匹配高亮由 CodeMirror `search` 装饰器负责，`F3` / `Shift+F3` 循环跳转。
- 预览模式支持只读查找：高亮、计数与上下跳转，不提供替换；`Ctrl+H` 在预览中等同于查找。分栏模式下按焦点所在面板查找：焦点在右侧预览时查找预览，否则查找源码。
- 派生视图（PDF）不参与查找/替换。

---

## 12. 文件、工作区与会话

### 12.1 打开

- 入口：菜单、工具栏、拖放、最近文件、系统文件关联/命令行参数。
- 格式判定：注册表按扩展名匹配；`.md`/无扩展名或扩展名不唯一时读取前 1 KB，交由各 provider 的 `detect` 排序（§7.4、§7.6.4）。
- 编码：默认 UTF-8；识别 BOM；不支持的编码只读打开并提示。
- 大小：> 10 MB 弹确认；> 20 MB 强制源码模式；> 50 MB 拒绝打开并提示。
- 去重：按归一化路径（统一分隔符、Windows 盘符小写）判断同一文件——工作区树与 Git 面板对同一文件拼出的路径字符串可能不同，去重保证只开一个标签，再次打开只激活已有标签。
- 新建文档默认 `untitled.md`，未保存前无路径；保存时走另存为。
- `readOnly=true` 时允许滚动与选择，禁止编辑与原位保存；另存为以 UTF-8 写出可写副本。

### 12.2 保存

- 原子写入：同目录创建 `.tmp-<rand>` → `fsync` → `rename` 覆盖；保留原文件权限；按 `record.eol` 与 `record.bom` 还原换行与 BOM。
- 无改动不重写：`dirty=false` 时保存为无操作，不执行序列化，避免无修改文件被重新格式化。
- 冲突检测：写入前读取当前文件并计算 sha256，与 `baseHash` 比对；不一致返回 `E_FILE_CHANGED`，由 UI 处理。`mtime` 仅用于监听与快速跳过。
- 保存成功后更新 `savedHash`、`savedMtimeMs`、`dirty=false`，并刷新外部监听基线。
- 另存为后更新标签标题、工作区节点与监听器，并按新路径重建草稿键 `draftKey`、清理旧草稿。
- 关闭标签或窗口前检查 `dirty`：弹出“保存 / 不保存 / 取消”；批量关闭时逐个处理。

### 12.3 外部修改

- `chokidar`（主进程，跨平台）监听已打开文件与工作区目录，300 ms 防抖；忽略 `.tmp-*` 与写入中的临时文件。
- 文件内容哈希变化：
  - 本地 `dirty=false`：静默重新加载，保留滚动位置。
  - 本地 `dirty=true`：文档级冲突横幅（非状态栏），显示双方修改时间，选项为“重新加载”“覆盖保存”“另存为”。
- 工作区目录变化：刷新树节点；不做自动打开。

### 12.4 自动保存与恢复

- 自动保存（写盘）默认开启：有路径的文档在停止输入后可配置秒数（设置中 5–30 s，默认 10 s）后原子写入磁盘；未命名文档不写盘，仅更新草稿。可在设置中关闭；关闭后仍保留草稿备份，且随时可按 Ctrl+S 手动保存。
- 草稿备份始终开启：`docChanged` 后 30 s 防抖写入 `userData/backups/<draftKey>.json`，包含路径、序列化结果、光标、时间戳；默认保留 7 天。已保存文档的 `draftKey = sha256(realpath)` 前 16 位，未命名文档使用随机 ID 并在草稿内记录路径。`draftKey` 仅用于草稿与恢复，与 `DocumentRecord.id`（会话内 ID）无关。
- 正常关闭时删除对应草稿；异常退出后启动扫描，提供“恢复/丢弃”。
- 草稿与缓存仅写入 `userData`，不写入文档目录，不上传。
- 会话（`userData/session.json`）：标签顺序、路径、模式、光标、滚动位置、分栏宽度、窗口尺寸/位置、最近文件；每 15 s 与退出前保存。
- 正常关闭应用（窗口按钮、菜单「退出」、Ctrl+Q）统一由主进程拦截窗口关闭事件，通过 IPC 请求渲染进程的应用内确认框（「退出 / 取消」，默认选中「取消」）；确认后才真正退出，取消则保持应用运行。启动失败、单实例锁冲突等强制退出路径不弹确认；资源释放放在 `will-quit`，避免取消退出时误释放。

### 12.5 工作区

- 打开目录后建立 `WorkspaceRoot`（id + 绝对路径），目录树懒加载。
- 忽略规则：`.git`、`node_modules`、`dist`、`release`、隐藏目录（可配置）。
- `chokidar` 递归监听；批量变更 500 ms 合并刷新。监听同样跳过忽略目录与符号链接，单个路径的 `EACCES`/`EPERM`/`ENOENT` 仅忽略该路径，不影响其它文件。
- v1 提供打开、刷新、重命名、新建文件/文件夹、删除（二次确认）、在系统文件管理器中显示。
- 工作区状态可保存/加载（路径列表与展开节点）。

侧栏布局（均为图标按钮）：

- 顶层工具栏：`新建文件 打开文件 打开文件夹 保存文件 | 设置 |`（保存无活动文档时置灰；末尾分隔线与 Windows titleBarOverlay 的系统按钮分开）。
- 工作区 tab 的专属工具栏（文件列表顶部，无共用侧栏标题栏）：`{N} 个文件夹 ··· 打开文件夹 | 刷新全部`。label 左对齐、始终显示数字（N=0 时显示「工作区」），按钮右对齐，中间以 `|` 分隔；刷新全部刷新所有根目录。
- 根目录行：`刷新 | 扩展（…）`。扩展菜单：新建文件、新建目录 | 在文件管理器中显示 | 复制路径、复制相对路径 | 从工作区移除（仅从侧栏移除，不删磁盘）。根目录不提供重命名与删除。
- 子目录行：`刷新 | 扩展（…）`。扩展菜单：新建文件、新建目录 | 重命名、在文件管理器中显示 | 复制路径、复制相对路径 | 删除。
- 文件行：`刷新（刷新其所在目录）| 扩展（…）`。扩展菜单：重命名、在文件管理器中显示 | 复制路径、复制相对路径 | 删除。
- 复制路径复制绝对路径；复制相对路径相对于所属工作区根目录（根目录自身为 `.`），统一用 `/` 分隔，经系统剪贴板复制并以通知反馈结果。扩展菜单在点击菜单外、按 Esc 或焦点移出菜单（如转到显示页面）时关闭。
- 行级刷新重读该目录；新建文件/目录后自动展开目标目录；删除与重命名保留确认。

### 12.6 资源协议与链接

注册四个自定义协议（`protocol.registerSchemesAsPrivileged`，必须在 `app.whenReady()` 之前完成）：

| 协议 | 用途 | 规则 |
|---|---|---|
| `panda-res://<rootId>/<relativePath>` | 图片、样式、相对资源 | 仅允许工作区根或已打开文档目录；`realpath` 后校验前缀；禁止 `..`、绝对路径、符号链接逃逸 |
| `panda-pdf://<cacheKey>` | 编译产物 | 仅映射到 PDF 缓存目录内的已知键 |
| `panda-sandbox://render/*` | 图表渲染沙箱静态资源 | 仅映射打包目录内的固定资源；拒绝用户路径与目录遍历 |
| `panda-ext://<extensionId>/<path>` | 已启用扩展的静态资源（图标、样式、预览资源） | 校验扩展已启用；对扩展根目录执行 `realpath` 前缀校验；拒绝 `..`、绝对路径与符号链接逃逸 |

四个 scheme 均声明 `standard: true`、`secure: true`、`stream: true`、`supportFetchAPI: true`，供 `<img>`、PDF.js fetch、沙箱脚本与扩展样式加载使用。

链接点击：

- `http:` / `https:` / `mailto:`：经 `shell:openExternal`，主进程校验协议后外开。
- 相对文件链接：解析为工作区路径，存在则打开新标签。
- `file:`、`javascript:`、`data:`（非图片）一律阻止。
- 预览内锚点在本页跳转。

### 12.7 单实例与文件关联

- `app.requestSingleInstanceLock()`；第二实例把文件路径转发给首实例并聚焦。
- Windows/macOS 打包配置声明 `.md`、`.tex`、`.puml` 等关联；macOS 处理 `open-file` 事件。系统文件关联仅覆盖内置格式；扩展格式通过“打开文件”进入，扩展不能注册系统级关联。

### 12.8 导出

- **HTML**：由渲染进程生成独立 HTML；KaTeX CSS 与字体内联为 data URL，图表 SVG 内联，图片默认转 data URL；超过 256 KB 的图片复制到 `<name>_files/` 并使用相对路径。导出文件不包含脚本，并写入 CSP `meta`。
- **PDF**：Markdown/MathML 导出由 Main 创建隐藏 `BrowserWindow` 执行 `printToPDF`，窗口禁用 JavaScript 与网络；`.tex` 直接使用编译产物。
- **SVG**：图表节点导出消毒后的 SVG，附 `viewBox`，不包含外部引用。
- 导出前重新执行 HTML/SVG/MathML 消毒，禁止直接使用编辑器内部 DOM 快照。
- 扩展格式导出：调用 provider 的 `renderPreview` 生成 HTML，经同一消毒与 CSP 处理；无预览能力时导出纯文本；`panda-ext` 资源按图片规则内联或复制。

---

## 13. IPC 契约与安全

### 13.1 契约组织

- 所有通道定义在 `src/shared/ipc.ts`，请求/响应类型与 zod schema 同文件维护。
- Preload 仅暴露 `window.panda`；渲染进程禁止直接使用 `ipcRenderer`。
- 统一 `invoke` 模式；长任务使用 `jobId` + 事件回传。
- 主进程入口先做 schema 校验，再执行；校验失败返回 `E_PAYLOAD_INVALID`。

主要通道：

| 通道 | 方向 | 请求 | 响应 |
|---|---|---|---|
| `dialog:openFiles` | R→M | `{ filters? }` | `FileRef[]` |
| `dialog:openDirectory` | R→M | — | `FileRef \| null` |
| `dialog:saveAs` | R→M | `{ suggestedName, filters? }` | `FileRef \| null` |
| `fs:readText` | R→M | `{ path }` | `{ content, mtimeMs, hash, eol, bom, encoding, size }` |
| `fs:writeText` | R→M | `{ path, content, baseHash }` | `{ mtimeMs, hash }` |
| `fs:writeBinary` | R→M | `{ path, data: Uint8Array }` | `{ path, mtimeMs }` |
| `fs:saveImage` | R→M | `{ documentPath, data: Uint8Array, mime, fileName? }` | `{ path }`（相对文档的 `assets/…`） |
| `fs:create` | R→M | `{ path, kind: "file" \| "dir" }` | `FileRef` |
| `fs:rename` | R→M | `{ path, newName }` | `FileRef` |
| `fs:delete` | R→M | `{ path, recursive? }` | `void` |
| `fs:trash` | R→M | `{ path }` | `void`（移入系统回收站） |
| `fs:stat` / `fs:readDir` | R→M | `{ path }` | 元数据 / 目录项 |
| `fs:watch` | R→M | `{ paths }` | `{ watchId }` |
| `fs:unwatch` | R→M | `{ watchId }` | `void` |
| `workspace:open` | R→M | `{ path }` | `{ rootId, tree }` |
| `settings:get` / `settings:update` | R→M | — / `Partial<Settings>` | 合并后的设置 |
| `session:load` / `session:save` | R→M | — / SessionState | SessionState / void |
| `recent:list` / `recent:add` | R→M | — / `{ path }` | `RecentEntry[]` |
| `latex:compile` | R→M | `CompileRequest` | `CompileResult`（事件回传日志） |
| `latex:cancel` | R→M | `{ jobId }` | `void` |
| `export:pdf` | R→M | `{ html, path }`（路径由渲染进程先经 `dialog:saveAs` 确认） | `{ path }` |
| `ext:list` | R→M | — | `ExtensionInfo[]`（含启用状态、权限、版本） |
| `ext:install` | R→M | — | `ExtensionInfo` |
| `ext:enable` / `ext:disable` | R→M | `{ id }` | `void` |
| `ext:uninstall` | R→M | `{ id }` | `void` |
| `ext:openFolder` | R→M | `{ id? }` | `void` |
| `ext:reload` | R→M | `{ id }` | `void` |
| `shell:openExternal` | R→M | `{ url }` | `{ ok }` |
| `shell:reveal` | R→M | `{ path }` | `void` |
| `git:snapshot` | R→M | `{ path }` | `GitSnapshot` |
| `git:stage` / `git:unstage` / `git:discard` | R→M | `{ root, paths }` | `GitSnapshot` |
| `git:commit` | R→M | `{ root, message, amend }` | `GitSnapshot` |
| `git:branches` | R→M | `{ root }` | `GitBranch[]` |
| `git:checkout` / `git:deleteBranch` | R→M | `{ root, branch, create? }` | `GitSnapshot` |
| `git:fetch` / `git:abort` / `git:continue` | R→M | `{ root }` | `GitSnapshot` |
| `git:pull` | R→M | `{ root, strategy? }` | `GitSnapshot` |
| `git:push` | R→M | `{ root, setUpstream, force? }` | `GitSnapshot` |
| `git:addRemote` / `git:setRemoteUrl` | R→M | `{ root, name, url }` | `GitSnapshot` |
| `git:log` | R→M | `{ root, limit }` | `GitCommit[]` |
| `git:commitDetail` | R→M | `{ root, hash }` | `GitCommitDetail` |
| `app:getInfo` | R→M | — | 版本、路径、平台 |
| `log:write` | R→M | `{ level, scope, message, data? }` | `void` |

事件（主进程 → 渲染进程）：`fs:changed`、`latex:progress`、`update:status`、`menu:command`、`ext:changed`。

### 13.2 窗口安全配置

```ts
const win = new BrowserWindow({
  webPreferences: {
    preload: path.join(__dirname, "preload.js"),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    nodeIntegrationInSubFrames: false,
    spellcheck: false,
  },
});
```

补充：

- `setWindowOpenHandler` 一律 `deny`，外链走 `shell:openExternal`。
- `will-navigate` / `will-attach-webview` 阻止导航与 webview 挂载。
- 图表 iframe 使用独立 `panda-sandbox://` 源，跨源隔离且不加载 preload，无法访问 `window.panda`。
- 禁用 `webviewTag`、`enableRemoteModule`（新版已移除）。

### 13.3 CSP

```text
default-src 'self';
script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval';
style-src 'self' 'unsafe-inline' panda-ext:;
img-src 'self' data: blob: panda-res: panda-ext:;
font-src 'self' data: panda-ext:;
connect-src 'self' panda-res: panda-pdf: panda-ext:;
worker-src 'self' blob:;
frame-src 'self' panda-pdf: panda-sandbox: http://127.0.0.1:*;
object-src 'none';
base-uri 'none';
form-action 'none';
```

- KaTeX、Mermaid、PlantUML 的样式均为本地资源；`unsafe-inline` 仅用于渲染器生成的内联 `style`。
- HTML 预览由本地 HTTP 服务返回自己的文档，不继承父窗口 CSP；预览源与应用窗口不同源、preload 不注入、无 `window.panda`。`frame-src` 放行 `http://127.0.0.1:*` 仅允许嵌入本机预览服务。
- 应用主体不加载远程字体、CDN 脚本或远程图片；HTML 预览的外链只在点击时交系统浏览器，不在应用窗口内发起网络请求。

### 13.4 威胁模型

| 威胁 | 载体 | 控制 |
|---|---|---|
| XSS | Markdown 原始 HTML、导出 HTML | DOMPurify 白名单；脚本/事件属性剥离；CSP；原始 HTML 只读 |
| SVG 脚本 | PlantUML/Mermaid 输出、`.svg` 文档 | 图表输出经 DOMPurify SVG profile 消毒；`.svg` 文档在 `<img>` 中隔离渲染，禁止 `script`/事件属性生效 |
| 恶意 MathML | `.mathml`、内嵌 MathML | 元素/属性白名单；禁止脚本与外部实体；`href` 协议限制 |
| 路径穿越 | 相对链接、图片、`openExternal` | 主进程 `realpath` + 根目录前缀校验；不接受绝对路径 |
| HTML 预览资源与链接 | 相对路径误解析、外链导航、iframe 脚本越权 | 本地 HTTP 服务只绑定 `127.0.0.1` 随机端口、以文档目录为根，`realpath` 校验拒绝穿越与符号链接逃逸；链接由父窗口按白名单分发；iframe 与应用窗口不同源且无 preload |
| 符号链接逃逸 | 工作区资源 | 校验 `realpath` 后的真实路径，而非链接路径 |
| 外部协议注入 | `javascript:`、`file:`、自定义协议 | 协议白名单；仅主进程调用 `shell.openExternal` |
| TeX 任意执行/资源耗尽 | `.tex` 编译 | Utility Process 隔离；禁用 shell-escape；限制目录与网络；60 s 超时；并发 1 |
| 图表引擎 DoS | 超大/递归图表源码 | 源码长度上限 1 MB；15 s 超时；沙箱销毁重建；视口懒渲染 |
| 图表外联/读文件 | PlantUML `!include`、远程 URL | 拒绝 include/import；sandbox CSP `connect-src 'none'`；SVG 消毒 |
| 导出内容执行脚本 | 导出 HTML、PDF 打印窗口 | 导出前再次消毒；打印窗口禁用 JavaScript 与网络 |
| 恶意扩展 | 本地 `.panda` 扩展 | 清单权限、显式启用、未验证提示；扩展宿主隔离；无 fs/net/DOM；激活与调用超时；连续失败自动禁用 |
| 扩展包路径穿越 | `.panda` zip | 解压前校验条目路径，拒绝 `..`/绝对路径；总大小 ≤ 50 MB；入口必须在包内 |
| 扩展资源逃逸 | `panda-ext://` | `extensionId` 白名单；`realpath` 前缀校验；拒绝符号链接逃逸 |
| 扩展 HTML 注入 | `renderPreview` 返回的 HTML | 渲染前 DOMPurify；CSP；禁止脚本与事件属性 |
| 供应链 | npm 依赖、引擎二进制、扩展包 | 锁文件、`npm audit`、许可证清单、发布签名；扩展签名后续版本 |

### 13.5 路径策略

- 主进程维护 `allowedRoots`：工作区根目录集合 + 已打开文档所在目录（单文件打开时）。
- 所有文件操作先 `fs.realpath`，再 `path.relative(root, target)`；结果含 `..` 或为绝对路径则拒绝。
- 渲染进程只传字符串路径，不接触文件句柄；`FileRef` 含展示名与路径，路径仅用于 IPC。
- `fs:rename` 的 `newName` 必须是纯文件名，包含路径分隔符则拒绝。
- `panda-res` 不接收绝对路径参数，只接收 `rootId + 相对路径`；路径先按 URL 解码，再执行 `realpath` 与前缀校验。
- `panda-ext` 只接收 `extensionId + 相对路径`；先校验扩展已启用，再对扩展根目录执行 `realpath` 前缀校验。
- `ext:install` 不接收渲染进程传入的路径：主进程弹出原生文件对话框，仅允许 `.panda`，随后按 §7.6.5 校验并解压。

### 13.6 日志与隐私

- `electron-log` 写入 `userData/logs/main.log` 与 `renderer.log`，按天轮转，保留 7 天。
- 默认不上传遥测与崩溃转储；崩溃报告为显式 opt-in。
- 日志中不记录文档正文，仅记录路径、大小、耗时、错误码。
- Main 监听 `render-process-gone` 与 `unresponsive`：记录日志、提示重载；重载后从恢复草稿继续。

---

## 14. 性能设计

### 14.1 预算与策略

| 场景 | 预算 | 策略 |
|---|---|---|
| 冷启动 | ≤ 3 s | 延迟加载 MathLive/PDF.js/图表引擎；首屏仅 Markdown + KaTeX |
| 打开 1 MB Markdown | ≤ 500 ms | remark 解析 + 单次 ProseMirror 构建；避免逐节点 dispatch |
| 输入延迟 | p95 ≤ 32 ms | NodeView 复用；选区变化零重渲染；大文档分片解析 |
| 图表 | p95 ≤ 2 s | iframe 池并行；结果缓存；视口懒渲染 |
| 模式切换 | ≤ 1 s（10 万字） | 仅在切换时全量序列化；源码→预览 150 ms 防抖 |
| 内存 | ≤ 300 MB | LRU 缓存上限；关闭标签释放 EditorState；IndexedDB 缓存限额 |
| 扩展激活 | ≤ 100 ms/个 | 懒激活；冷启动只扫描清单不执行代码；宿主常驻复用 |

### 14.2 增量与复用

- 顶层块 `nodeId` 稳定，NodeView 按 ID 复用；事务中仅更新受影响节点。
- KaTeX 结果按 `sha256(source + display + macros)` 缓存；主题切换不重新解析公式（颜色由 CSS 控制）。
- 代码块静态高亮使用 Shiki，按语言动态加载语法包；获得焦点时切换为 CodeMirror 6 编辑态。
- 图片使用 `loading="lazy"` 与尺寸占位，避免布局跳动。

### 14.3 降级阈值

| 条件 | 行为 |
|---|---|
| 文档 > 5 MB 或顶层块 > 8000 | 默认源码模式并提示；> 20 MB 强制源码模式 |
| 单图 > 1 MB | 显示占位与“加载图片”按钮 |
| 图表 > 50 个 | 仅渲染视口附近，队列合并 |
| 公式 > 2000 个 | 关闭公式悬浮编辑预览，改为点击弹窗 |
| 长时间任务 > 200 ms | 显示进度或骨架屏，允许取消 |

### 14.4 观测

- 渲染进程使用 `performance.mark/measure` 记录打开、解析、序列化、图表渲染耗时。
- 开发模式提供性能浮层（FPS、长任务、缓存命中率）。
- 发布版仅写本地日志，不上传。

---

## 15. UI/UX

### 15.1 布局

```text
┌─────────────────────────────────────────────────────────┐
│ ▣ 折叠     |        熊猫 Panda Live        |     + ⚙ —□× │
├──────────┬──────────────────────────────────────────────┤
│ 标签栏    │ [doc.md ×] [main.tex ×]                  [+] │
│ 工作区    ├──────────────────────────────────────────────┤
│ 目录树    │                  [源码][分栏][预览][所见即所得] │
│          ├──────────────────────────────────────────────┤
│          │ [块级工具栏……]                                 │
│          │              编辑 / 预览区                     │
│          │                                              │
├──────────┴──────────────────────────────────────────────┤
│ 状态栏：大小 · 编码/换行 · 格式 · 保存状态 │ 行:列 │ | ± 显示改动 | … │
└─────────────────────────────────────────────────────────┘
```

- 标题栏与工具栏合并为一条 40px：Windows/Linux 用 `titleBarStyle: hidden` + `titleBarOverlay`（系统按钮悬浮右侧，`titlebar-area-*` 环境变量避让），macOS 用 `hiddenInset`；空白区可拖拽/双击最大化。三栏布局：折叠开关固定在最左，应用图标与铭牌居中，新建/设置等入口靠右；文档名、保存按钮与未保存圆点已从标题栏移除，未保存状态仅保留在标签页圆点与状态栏。
- 状态栏为中性底色 24px，只放高频状态与开关；品牌绿只用于活动态。左侧不再显示文档路径，改为「大小 · 编码/换行 · 格式 · 保存状态」；保存状态以 `·` 紧跟文件类型，文件路径只在标签悬停气泡中完整显示。

- 左侧工作区可折叠；编辑区可切换 WYSIWYG / 源码 / 双栏。
- 工作区下方提供大纲面板：Markdown 取标题层级，LaTeX 取 `\section` 等层级；代码格式取类/函数/方法等符号，JSON/YAML/TOML/INI 取嵌套键路径，XML/HTML/SVG 取有结构意义的标签，CSS 取 `@` 规则与选择器，SQL 取 `CREATE`/`ALTER` 对象，Mermaid/PlantUML 取图声明与子图/参与者；点击跳转。面板本身无独立标题行与折叠按钮，折叠通过各分类组头进行。支持格式由 `formats/outline.ts` 的 `OUTLINE_FORMATS` 统一声明，与格式能力位 `capabilities.outline` 保持一致。Word（docx）是二进制只读格式中的例外：无源码可解析，大纲由 `render/office/docx-outline.ts` 在 docx-preview 渲染完成后提取。先读包内 `word/styles.xml`，按 `w:outlineLvl`、内建 `Heading N` / 中文「标题 1」「标题一」名称与样式 ID、`w:basedOn` 继承链得到「样式 css class → 层级」；再遍历真实渲染 DOM 的 `<p>`（docx-preview 把段落一律渲染为 `<p>`，样式名转为 `office-docx_<styleId>` class）按展示顺序生成 `OutlineItem` 并打 `data-docx-heading` 序号。语义提取**结果为空**时依次兜底（注意 Word 默认 `styles.xml` 常含 Heading1–9 定义但文档段落一个都没用，不能只看样式表有没有层级就跳过兜底）：段落自身 `w:outlineLvl`（无标题样式，按文本匹配 DOM）、字号/加粗启发式、纯加粗启发式——因为很多真实 Word 文档不用标题样式。启发式同时读两条来源：段落 inline `font-size`，以及 `styles.xml` 的 `w:sz`/`w:szCs`（半点转 pt）与 `w:b`，经 `w:basedOn` 继承链补全后按 `office-docx_<styleId>` class 映射（docx-preview 把自定义样式的字号写进注入的 `<style>`、DOM 上不留 inline 样式，只查 inline 会全漏）。正文基准字号先按段落数取众数、并列时按文本长度加权、每种字号只出现一次时取最小值，避免短文档把大标题误判为正文；比基准大或「更大且加粗且文本短」的段落按字号降序映射层级，最多 6 级。字号也无差异时最后按加粗推断：整段短文本（≤100 字）几乎全加粗视为一级标题，段首连续加粗且带编号前缀（`1.` / `一、` / `(1)` 等，≤30 字）视为二级标题；跳过自动编号列表（`office-docx-num-*` class）与表格单元格（表头常整格加粗）。侧栏点击时用 `scrollElementToRatio` 滚动到对应段落（无源码行号，不显示行号 tooltip），大纲随文档渲染完成回调上报、切换文档即清空。其余二进制格式（PDF/图片/Excel）、无结构文本与 MathML 不提供大纲。大纲项标注各语言的具体语法类型（类/结构体/接口/枚举/命名空间/模块/函数/方法/键/节/标签/选择器/`@` 规则/表/视图/子图等），另归入用于选图标的粗分类：除 Markdown/LaTeX 纯标题树（维持文档顺序并保留层级缩进）外，所有格式的大纲都按具体语法类型分组、每个分类项都归入对应分类之下（即便只有一种类型，如 JS/Go 纯函数文件也显示「函数」分类），组间以空白分隔（不用分隔线），组头文字加粗且可展开/折叠（箭头在分类名前，不带图标）、计数为纯数字（无圆环），分组视图顶部提供一条只含分类下拉框的工具栏（参考工作区的文件夹定位）：选中分类后展开并滚动定位到该分类、随后复位占位项，纯标题树不显示；组内子项带「文件轮廓 + 类型英文首字母」图标（类 → C、枚举 → E、函数 → F，由 `icons.tsx` 的 `OutlineSymbolIcon` 渲染），且缩进统一（不按层级），方向键自动跳过折叠项。所有支持大纲的格式在点击大纲项后都把目标置于显示区约 1/3 高度处、便于阅读上下文：源码/分栏模式用 `setCursorAtRatio`（内部用 CodeMirror 官方 `EditorView.scrollIntoView({ y: "start", yMargin })`，margin 由 `ratioMargin` 算成视口高的 1/3；这样目标行不在当前视口、尚未被虚拟滚动渲染时也能先滚动到位再定位，不用 `coordsAtPos` 手动算 scrollTop——后者对未渲染行返回 null 会导致远处目标跳不过去），所见即所得与 Markdown 预览用共享的 `scrollElementToRatio`（`shared/scroll.ts`），预览下无标题 DOM 的格式（SVG/图表/LaTeX 等）切回源码按行号定位；源码跳转 effect 位于编辑器创建/模式切换 reset 之后并限定源码类模式，避免 preview→source 切换的 state 重建清掉刚设置的光标、或切到预览时重放旧跳转抢焦点。
- 支持文档内页内目录 `[标题](#id)`：预览用与 WYSIWYG 共用的 `createSlugger` 为标题生成 id（重复标题追加 `-1`、`-2`），同时保留原始 HTML（仍经 DOMPurify 消毒）以便 `<a id="…">` 生效；显式 HTML id 优先，避免与标题 slug 产生重复 id。点击后在当前面板平滑滚动并短暂高亮；WYSIWYG 按标题 id 或锚点节点的 raw 属性定位。
- 文件树与大纲支持上下方向键直接切换：文件树打开上一/下一个文件（目录只移动焦点），大纲跳到上/下一条标题；跳转后焦点保留在侧栏项上，便于连续按键。切换标签时文件树会自动展开当前文件的父目录，并把活动项滚动到文件栏中部（从文件树点开文件时不滚动，避免列表跳动）；手动展开/折叠文件夹不触发定位，视口保持原样。未打开工作区时工作区页只显示提示；工作区 tab 顶部工具栏左侧显示文件夹数量（N=0 时显示「工作区」），右侧提供「打开文件夹」与「刷新全部」。
- 标签支持拖拽排序、中键关闭、未保存标记圆点；文件树与标签的文件图标统一按内置格式映射（Markdown、HTML、JSON、图片、代码、数据库、Shell、Office、PDF、图表、音视频、压缩包各有对应图标，未知类型用通用文件图标）；标签文件图标区承载锁定操作：未锁定时悬停将文件图标替换为闭合锁，已锁定时文件图标右下角常驻小闭合锁角标且悬停时文件图标与角标一起替换为打开锁；标签悬停气泡只显示完整文件路径，不再附加拖拽/固定说明（固定/关闭等入口仍保留各自按钮提示）；「全部标签」按钮常驻 Tab 栏最左侧，做成居中的独立工具按钮（圆角底色 + 边框 + 左右留白），不使用 `|` 分隔线，避免视觉上被当成首个标签；列表溢出时横向滚动，右侧提供成组的左右滚动按钮（居中工具控件：浅底色、边框、圆角、禁用态弱化，随标签区溢出同步显示/隐藏）；下拉列出全部文档（图标、未保存点、名称、当前标记）并带行内关闭按钮，底部提供「关闭全部」（点击先确认，关闭中遇到「取消」即中止剩余）；选择或切换文档时活动标签自动滚动进可视区。
- Tab 栏右侧操作区只保留视图模式按钮（git 模式末尾追加 git 按钮）与导出入口，以 `|` 与标签操作分隔，不再容纳 WYSIWYG 工具栏或 Git 工具栏：Markdown / PlantUML / Mermaid 在按钮组右侧再以 `|` 分隔显示导出按钮（Markdown 点击展开 HTML / PDF 下拉，图表格式单击直接导出 SVG；git 模式下不显示）。WYSIWYG 块级工具栏与 Git 差异工具栏均独立占据显示区顶部一整行，位于滚动容器之外，编辑/差异内容的垂直滚动条从工具栏下方开始；切换模式时随面板隐藏。所有文本格式都显示该组控件：Markdown 为 `所见即所得|源码|分栏|预览|git`，其他支持渲染预览的格式为 `源码|分栏|预览|git`，其余格式只有 `源码|git`；PDF/图片使用专用查看器。主工具栏提供文档操作（新建文件、打开文件、打开文件夹、保存文件）与设置，文件树的行级操作见 §12.5。
- Markdown 文档第一次打开时默认进入预览模式（超大文件强制源码）；切换标签时恢复该标签上次的模式，模式不适用于当前格式时回落源码；每文档模式随会话保存。
- 源码模式显示行号、折叠槽与缩进参考线；搜索面板停靠在编辑区顶部，不遮挡正文。
- 源码支持语法折叠：按语言语法树提供折叠范围（CodeMirror foldGutter + 快捷键）；Markdown 标题分节与围栏代码块折叠，LaTeX 章节命令折叠，PlantUML `@startuml…@enduml` 块折叠，流式解析语言按缩进兜底折叠。
- 渲染预览的代码块右上角提供复制按钮：悬停显示，点击复制代码内容（复制后短暂显示成功态）；差异视图自带「复制原文」，不重复提供。
- 源码编辑器支持多光标与列选择，状态栏显示当前多光标数量。
- 表格获得焦点时显示行列操作工具条（增删行列、对齐、删除表格）。
- 无打开文档时显示欢迎页：新建、打开、最近文件。
- 解析、公式、图表与 TeX 诊断统一汇总到问题面板，状态栏显示错误/警告计数。
- 正文占满渲染面板宽度；图表由自身查看器的工具栏与快捷键控制（见 §10.3）。Markdown 内嵌图片默认最大宽度为内容区宽度的 50%，可在「设置 → 外观」调整为 30%–100%；图片超过该宽度时按比例缩小，小于该宽度时保持自然尺寸。预览与 WYSIWYG 中图片与图表统一通过右上角悬停的「放大查看」按钮打开共用的缩放查看窗口，点击图片本身不再放大；HTML / PDF 导出遵循同一宽度设置。
- 状态栏在窄窗口下按优先级折叠次要信息；保存状态（保存中/已保存/失败）必须可见。
- 通知统一走右下角气泡：最多同时 3 条，每条 3 秒后自动关闭，也可手动关闭；历史记录（ID、类型、内容、时间、重要级别，最多 200 条、仅当前会话；错误为高、信息为低）通过状态栏铃铛按钮查看，支持单条删除与全部清除，Esc、x 或点击外部关闭。需要用户决策的提示（文件冲突、差异基线读取失败、未保存提醒等）继续使用顶部横幅与操作按钮，不进入气泡。
- 设置内提供扩展管理页：安装 `.panda`、启用/禁用、查看权限与版本、打开扩展目录。

### 15.2 主题与排版

CSS 变量定义：

| Token | Light | Dark |
|---|---|---|
| `--bg` | `#ffffff` | `#111418` |
| `--bg-subtle` | `#f6f7f9` | `#171b21` |
| `--fg` | `#1f2328` | `#e6edf3` |
| `--fg-muted` | `#656d76` | `#8b949e` |
| `--border` | `#d0d7de` | `#30363d` |
| `--accent` | `#0969da` | `#58a6ff` |
| `--danger` | `#cf222e` | `#f85149` |

- 正文与界面使用系统 UI 字体栈（`system-ui` → `Segoe UI` / `PingFang SC` / `Microsoft YaHei`），代码与编辑器使用系统等宽字体栈（`ui-monospace` → `Cascadia Code` / `SF Mono` / `Consolas`）；不打包字体文件，跨平台观感由系统栈保证。
- 主题单源：`base.css` 中 `:root` 为浅色值、`:root[data-theme="dark"]` 为深色值；八套渐变磨砂色板独立定义在 `glass.css`，用户主题设置直接写入 `data-theme`。内容渲染按色板映射为浅色或深色，原生文件对话框同步对应的明暗模式。
- 标题栏与工具栏合并：Windows/Linux 使用 `titleBarStyle: hidden` + `titleBarOverlay` 保留系统窗口按钮，macOS 使用 `hiddenInset`；工具栏空白区可拖拽窗口，三栏布局使品牌居中、折叠开关靠左，文档名与保存状态不再占用标题栏。

### 15.3 设置

分组：外观（主题、界面语言、字号、图表适配宽度〔图片类预览与放大窗口的初始缩放〕、Markdown 图片最大宽度〔内嵌图片与渲染 SVG 的正文宽度〕）、编辑（自动保存开关与延迟〔5–30 s，默认 10 s〕、Tab、换行、行号、粘贴为 Markdown、键位方案）、数学（宏、单美元内联公式开关、默认渲染）、图表（缓存上限；图表主题永远跟随应用主题）、LaTeX（引擎路径、编译超时）、Git（默认显示改动、默认对比基线、Git 命令、拉取策略、获取清理远程分支、网络超时、自动刷新、历史每页条数）、扩展（已安装扩展、启用状态、安装/卸载、扩展设置）、隐私（日志级别）。设置对话框「保存」写盘成功后关闭窗口；关闭也可走 Esc、遮罩或标题栏关闭按钮。

设置文件带 `schemaVersion`；启动时按版本迁移，未知字段保留。

### 15.4 国际化与可访问性

- 中英文案以中文原文为 key，英文词典按领域拆分为 `src/i18n/en/*.json`（app、panels、dialogs、services、electron、common）；`t(key, ...args)` 支持 `{0}` 插值，缺词时回退中文。
- 界面语言存于 `appearance.language`（`zh` / `en` / `system`，默认 `zh`）；在设置 → 外观中选择，即时生效。
- 渲染进程在 App 渲染前按偏好设置全局语言；主进程在启动与设置写入后同步语言并重建原生菜单，保证错误信息与菜单一致。
- 所有对话框支持 Esc 关闭与焦点陷阱；工具栏按钮有 `aria-label`。应用内确认、提示和选择层使用主题化组件；文件/文件夹/保存对话框保留操作系统原生外观，并同步浅色/深色模式。
- 应用内自定义窗口统一为单面卡片：标题、正文与操作区共用一张表面，不使用三段配色和横分隔线；标题左对齐，正文与操作区留白统一，主操作靠右。复杂窗口（设置、放大查看）保留功能分区，但不另起色带。
- 公式输出包含 MathML 语义；图表节点提供「编辑代码」开关作为文本替代。
- 颜色对比度符合 WCAG 2.1 AA；键盘焦点可见。

---

## 16. 测试策略

### 16.1 分层

| 层级 | 工具 | 范围 |
|---|---|---|
| 单元测试 | Vitest | 格式适配器、序列化、指令解析、路径校验、缓存键、消毒器 |
| 性质测试 | fast-check + 语料库 | Markdown 往返幂等、随机语法片段不崩溃 |
| 集成测试 | Vitest + ProseMirror/CodeMirror 测试工具 | 命令、事务、撤销、模式切换、源码编辑器键位、脏标记 |
| 扩展契约 | Vitest + 示例扩展 | 清单校验、注册冲突、权限拒绝、宿主超时、崩溃重启 |
| 端到端 | Playwright（Electron） | 打开/编辑/保存/恢复、公式、图表、冲突、主题、扩展安装/禁用 |
| 视觉回归 | Playwright 截图 | 明暗主题、公式、表格、图表卡片关键状态 |
| 性能基准 | 自定义脚本 + `performance` | 大文档打开、输入、图表渲染 |
| 安全测试 | 固定用例集 | XSS、SVG、MathML、路径穿越、恶意 TeX |

### 16.2 往返语料库

`test/fixtures/markdown/` 至少覆盖：

- CommonMark/GFM 官方示例节选。
- frontmatter、任务列表、表格对齐、图片、相对链接。
- 四种数学分隔符、矩阵、`aligned`、错误公式。
- PlantUML/Mermaid 围栏、裸 `@startuml`。
- 嵌套 `tab-set` / `grid`、选项行、深层围栏。
- 原始 HTML、未知 mdast 节点、畸形输入、超长单行。

断言：

```text
parse → serialize → parse → serialize
第二次序列化 == 第一次序列化（逐字）
AST(parse(s1)) 语义等价于 AST(parse(s2))
```

### 16.3 E2E 场景

1. 新建 Markdown → 输入标题/列表/表格 → 保存 → 重启打开，内容一致。
2. WYSIWYG 与源码模式往返切换，内容不丢失，dirty 状态正确。
3. 插入公式 → MathLive 编辑 → 撤销/重做。
4. 插入 PlantUML，渲染成功；非法源码显示错误卡片且可编辑。
5. 外部修改未保存文档 → 冲突条 → 选择覆盖/重新加载。
6. 强制结束进程 → 重启 → 恢复草稿。
7. `.tex` 编译（引擎存在时）→ PDF 预览；引擎缺失时提示。
8. 恶意 Markdown/SVG 用例不执行脚本。
9. 导出 HTML/PDF；HTML 离线打开后数学、图表、图片正常显示。
10. 源码模式：行号、语法高亮、查找替换（正则/全词）、跳转行、多光标、折叠、注释切换、行移动/复制、选择匹配高亮；替换全部一次撤销。
11. 安装示例扩展 → 打开 `.adoc` 显示源码 + 预览 → 保存；禁用扩展后重新打开回退为纯文本。
12. WYSIWYG：工具栏格式化与任务列表、代码块语言切换、嵌套引用、页内锚点跳转、图表源码编辑、粘贴 HTML 消毒，以及引用式链接/图片与脚注写法保持不被打散。
13. 标签切换：Markdown 标签打开后默认进入 WYSIWYG，切回标签恢复上次模式，非 Markdown 标签自动回落到源码；Tab 栏模式控件只保留模式按钮，WYSIWYG 块级工具栏独立显示在编辑区顶部；表格内插入代码块给出提示；引用式链接改地址后定义行同步更新；粘贴纯文本按设置解析 Markdown、粘贴/拖入图片写入 `assets/` 并显示；大图先占位后按需加载；无路径文档粘贴图片先触发另存为。
14. 图片、SVG 与 PDF：PNG / JPG / BMP / GIF 示例按只读图片预览打开（无模式控件）；SVG 示例按文本格式打开，提供源码 / 分栏 / 预览，预览在 `<img>` 中隔离渲染；PDF 示例按只读预览打开；`.txt` 与代码文件只有源码模式，不显示模式控件。
15. 查找/替换：`Ctrl+F` 仅显示查找行，`Ctrl+H` 展开替换行；面板箭头可展开/收起替换且保留替换文本；面板显示匹配计数与当前位置，`Esc` 关闭（不提供关闭按钮）；`Ctrl+F/H` 带入当前单行选中文本；切换模式或标签页保持面板打开并沿用查找词；分栏右侧预览支持查找；按钮提示包含快捷键；源码与所见即所得行为一致。

### 16.4 质量门禁

- 核心模块（`src/formats`、`src/editor`、`src/services`）行覆盖率 ≥ 80%。
- 往返语料库 100% 幂等。
- 安全用例集 100% 通过。
- 扩展契约测试覆盖清单校验、权限拒绝、激活超时、宿主崩溃恢复；示例扩展纳入 CI。
- E2E 冒烟集必须全绿方可打包。

---

## 17. 构建与发布

### 17.1 脚本

| 命令 | 说明 |
|---|---|
| `npm run dev` | Vite + Electron 开发模式，渲染进程 HMR，主进程重启 |
| `npm run build` | 类型检查 + 渲染进程构建 + 主进程/预加载构建 |
| `npm run package` | electron-builder 打包当前平台 |
| `npm run test` / `test:e2e` | 单元/集成；端到端 |
| `npm run lint` | ESLint + 依赖边界规则 |
| `npm run verify` | lint + test + build |

### 17.2 构建配置

- 渲染进程：Vite `build.target = "esnext"`（只面向 Electron Chromium），`sourcemap` 开发开启、发布隐藏。
- 主进程/预加载：`vite-plugin-electron` 分别构建到 `dist-electron/`。
- 代码分割：`mathlive`、`pdfjs-dist`、`mermaid`、`@plantuml/core`、`docx-preview`、`xlsx`、Shiki 语法包独立 chunk，按需加载。
- 内置格式随主包编译，无独立构建、无清单；第三方扩展按 `.panda` 包安装到用户数据目录，不参与应用构建。
- `asar: true`；TeX 引擎随 extraResources 携带当前平台的 Tectonic（`scripts/prepare-tectonic.cjs`）。
- `npm run package` 前置 `scripts/ensure-electron.cjs`：postinstall 下载失败时会静默跳过，而 electron-builder 缺少 `electron .` 的自动补齐兜底，故打包前检测 `node_modules/electron/dist` 缺失即调 `install.js` 补齐（支持 `ELECTRON_MIRROR` 镜像）。
- NSIS 安装包为向导式安装（`oneClick: false`）：可选安装目录、桌面与开始菜单快捷方式默认创建；按用户安装（`perMachine: false`）。
- 资源：`render-sandbox.html`、KaTeX 字体、图标、i18n 字典进入 `dist/`。

```json
{
  "appId": "com.pandalive.app",
  "productName": "Panda Live",
  "directories": { "output": "release" },
  "files": ["dist/**/*", "dist-electron/**/*", "extensions/**/*"],
  "win": { "target": ["nsis"] },
  "nsis": {
    "oneClick": false,
    "perMachine": false,
    "allowToChangeInstallationDirectory": true,
    "createDesktopShortcut": "always",
    "createStartMenuShortcut": true
  },
  "mac": { "target": ["dmg"], "category": "public.app-category.productivity" },
  "linux": { "target": ["AppImage"] }
}
```

### 17.3 发布

- 更新检查功能已移除（无自动/手动检查入口）；新版本发布靠分发安装包。
- 安装包必须签名；Windows 使用代码签名证书，macOS 公证。
- 灰度：先内测通道，再稳定通道；保留上一版本安装包以便回滚。
- CI 矩阵：Windows / macOS / Ubuntu；缓存 Electron 与 npm；运行 `verify` 与打包；产物归档。

---

## 18. 目录结构

```text
panda-live/
├─ doc/
│  └─ design.md
├─ electron/
│  ├─ main.ts
│  ├─ preload.ts
│  ├─ ipc/
│  │  ├─ router.ts
│  │  ├─ files.ts
│  │  ├─ workspace.ts
│  │  ├─ storage.ts
│  │  ├─ export.ts
│  │  ├─ git.ts
│  │  ├─ latex.ts
│  │  └─ extensions.ts
│  ├─ services/
│  │  ├─ file-service.ts
│  │  ├─ protocol-service.ts
│  │  ├─ session-service.ts
│  │  ├─ workspace-service.ts
│  │  ├─ settings-service.ts
│  │  ├─ draft-service.ts
│  │  ├─ atomic-write.ts
│  │  ├─ text-codec.ts
│  │  ├─ git-service.ts
│  │  ├─ git-parse.ts
│  │  ├─ export-service.ts
│  │  └─ extension-service.ts
│  ├─ extensions/
│  │  ├─ host.ts
│  │  ├─ host-runner.cjs
│  │  ├─ manifest.ts
│  │  └─ installer.ts
│  └─ tex/
│     ├─ compiler.ts
│     ├─ engine.ts
│     ├─ log-parser.ts
│     └─ pdf-cache.ts
├─ src/
│  ├─ main.tsx
│  ├─ app/                    # 布局、标签页、工具栏、大纲、Git、工作区、设置
│  ├─ editor/
│  │  ├─ schema.ts
│  │  ├─ editor.ts
│  │  ├─ state.ts
│  │  ├─ paste.ts
│  │  ├─ marks.ts
│  │  ├─ block-toolbar.ts
│  │  ├─ slash-menu.ts
│  │  ├─ search.ts
│  │  ├─ input-popover.ts
│  │  ├─ toolbar-icons.ts
│  │  ├─ plugins/
│  │  │  ├─ anchor.ts
│  │  │  ├─ diff.ts
│  │  │  └─ node-id.ts
│  │  └─ nodeviews/
│  │     ├─ math.ts
│  │     ├─ mathml.ts
│  │     ├─ diagram.ts
│  │     ├─ code-block.ts
│  │     ├─ image.ts
│  │     └─ directive.ts
│  ├─ source/
│  │  ├─ codemirror.ts
│  │  ├─ language.ts
│  │  ├─ ini-mode.ts
│  │  └─ search-panel.ts
│  ├─ formats/
│  │  ├─ registry.ts
│  │  ├─ types.ts
│  │  ├─ outline.ts
│  │  └─ markdown/
│  │     ├─ parse.ts
│  │     ├─ serialize.ts
│  │     ├─ mapping.ts
│  │     ├─ preview.ts
│  │     └─ myst.ts
│  ├─ render/
│  │  ├─ html.ts
│  │  ├─ html-preview.ts
│  │  ├─ code-highlight.ts
│  │  ├─ export-fonts.ts
│  │  ├─ math/
│  │  │  ├─ katex.ts
│  │  │  └─ mathml.ts
│  │  ├─ diagram/
│  │  └─ markdown/
│  ├─ diff/
│  │  ├─ compute.ts
│  │  ├─ markers.ts
│  │  ├─ preview.ts
│  │  └─ wysiwyg.ts
│  ├─ render-sandbox/
│  ├─ services/
│  │  ├─ document-manager.ts
│  │  ├─ search.ts
│  │  ├─ export-service.ts
│  │  ├─ git-store.ts
│  │  ├─ workspace-store.ts
│  │  ├─ problem-store.ts
│  │  ├─ settings-store.ts
│  │  ├─ theme.ts
│  │  ├─ math-settings.ts
│  │  └─ open-policy.ts
│  ├─ extensions/
│  │  └─ registry.ts
│  ├─ shared/
│  │  ├─ ipc.ts
│  │  ├─ extensions.ts
│  │  ├─ events.ts
│  │  ├─ git.ts
│  │  ├─ diff.ts
│  │  ├─ scroll.ts
│  │  ├─ menu.ts
│  │  ├─ settings.ts
│  │  ├─ slug.ts
│  │  ├─ errors.ts
│  │  └─ global.d.ts
│  ├─ utils/
│  │  ├─ clipboard.ts
│  │  └─ paths.ts
│  ├─ types/
│  ├─ styles/
│  └─ i18n/
├─ test/
│  ├─ unit/
│  ├─ e2e/
│  └─ fixtures/
├─ vite.config.ts
├─ vite.config.electron.ts
├─ vitest.config.ts
├─ playwright.config.ts
├─ electron-builder.json
├─ eslint.config.js
├─ tsconfig.json
└─ package.json
```

---

## 19. 里程碑

| 里程碑 | 交付物 | 退出条件 |
|---|---|---|
| M0 骨架 | Electron + Vite + React + 类型化 IPC；打开/保存 Markdown；CodeMirror 源码 + 预览 | E2E 打开、编辑、保存通过 |
| M1 WYSIWYG 内核 | Schema、mdast 映射、序列化、撤销、表格、模式切换 | 往返语料库幂等 100% |
| M2 数学 | KaTeX NodeView、MathLive 编辑、MathML 渲染/消毒 | 公式编辑 E2E、恶意公式用例通过 |
| M3 图表与指令 | iframe 沙箱池、PlantUML/Mermaid、MyST 容器、缓存 | 超时/错误/缓存用例通过 |
| M4 文件与工作区 | 工作区树、监听、冲突、自动保存、恢复、查找替换、设置 | 崩溃恢复与冲突 E2E 通过 |
| M5 扩展系统 | 清单、扩展宿主、注册表、安装/启用/禁用、示例格式扩展 | 示例扩展新增格式通过契约测试；恶意扩展无法绕过权限直接读写文件/网络 |
| M6 发布 | `.tex` 编译（可选）、HTML/PDF 导出、性能调优、打包 | 质量门禁全绿，三平台安装包可运行 |

M1 是风险最高阶段；若往返指标不达标，优先收敛语法子集并保留 `raw_markdown` 兜底，不延期发布骨架。

---

## 20. 风险与开放问题

### 20.1 风险

| 风险 | 影响 | 应对 |
|---|---|---|
| Markdown 往返失真 | 高 | 语料库 + 性质测试；未知节点原文保留；必要时缩减 WYSIWYG 语法子集 |
| 数学分隔符扩展 | 中 | `\(...\)` / `\[...\]` 需自定义 micromark 扩展，与转义、代码块规则易冲突；先做受限预处理 + 源位置映射，不达标时 v1 仅保留 `$...$` / `$$...$$` |
| PlantUML 引擎全局状态/内存 | 中 | iframe 池串行 + 超时重建；限制并发与源码大小 |
| MathLive 体积与首次加载 | 中 | 动态加载；仅编辑时加载；缓存已渲染 KaTeX |
| Tectonic 安装与 bundle 下载 | 中 | 可选能力、显式下载、系统引擎回退、离线缓存提示 |
| Electron 安装包与内存 | 中 | 代码分割、懒加载、缓存上限；接受体积代价 |
| MathML 跨浏览器差异 | 低 | 固定 Chromium 运行时；导出文档注明兼容性 |
| 大文档性能 | 中 | 阈值降级源码模式；分片解析；视口渲染 |
| 扩展 API 稳定性 | 高 | v1 API 只做加法；契约测试 + 示例扩展；破坏性变更走 2.0 |
| 第三方扩展安全 | 高 | 宿主隔离、权限声明、显式启用、调用超时、DOMPurify；签名机制后续 |
| 第三方许可证 | 低 | 许可证清单纳入 CI；仅使用 MIT/Apache-2.0/MPL 双许可依赖 |

### 20.2 开放问题

1. `.tex` 编译是否为 v1 必须项；若必须，是否接受安装包内置 Tectonic 与 TeX bundle 的体积。
2. 是否仅支持 Windows；若仅 Windows，是否改用 WebView2 宿主以减小体积。
3. 导出是否还需 DOCX/PNG 批量导出。
4. 工作区是否需要全文搜索与 Git 状态展示。
5. 是否需要多窗口与跨窗口标签拖拽。
6. 是否需要在 v2 引入 CRDT 协作；当前模型已避免将 React 状态作为文档真相，便于后续替换。
7. 是否需要 GB18030/GBK 读写（v1 仅 UTF-8 可写，其余编码只读打开）。
8. 是否需要 WYSIWYG 与源码同屏（v1 双栏仅源码 + 预览）。
9. 是否开放第三方 Schema/NodeView 扩展（v1 仅内置格式可注册）。
10. 扩展分发方式：本地 zip、私有市场或签名机制；是否引入在线市场。
11. 是否为每个扩展独立宿主进程（当前共享宿主，单个扩展崩溃会影响其余扩展）。

---

## 21. 渲染态 Git 差异展示（设计草案）

> 状态：P0–P4 已实现（源码 gutter、预览与 WYSIWYG 装饰、三种视图粒度、表格/代码块优化、基线与快照模式）；已补齐容器内改动传播、WYSIWYG 列表/表格/代码块标记、代码块重复应用还原、`改动待刷新` 与 2 MB 保护。后续可扩展任意提交基线与块移动检测。目标是在渲染结果上直接看到「与 Git 基线的差异」，而不是只高亮源码行。

### 21.1 目标与范围

- 覆盖 Markdown / MyST 的预览、分栏与所见即所得；
- 非目标：`.tex` 编译产物的像素级对比、二进制与图片差异；`.tex` 仅提供源码行级 diff（§9.5）；
- 默认关闭，按文档开启，不影响正常阅读、编辑与保存。

### 21.2 总体管线

`Git 基线文本` + `当前文本` → 源文本 diff（行 + 词）→ mdast 块映射 → 渲染装饰 / 幽灵块。

**不直接 diff 渲染后的 HTML**：DOM 结构随渲染器与插件版本变化，噪声大且难以稳定映射回文档位置。

### 21.3 取基线（主进程）

新增 IPC 通道 `git:diff`，按 §13.1 的方式登记 schema 与响应类型。**主进程只负责取旧文本，当前文本由渲染进程提供**，这样未保存的修改也能参与比较：

```ts
type DiffBase = "head" | "index" | "commit" | "lastSave";

interface GitDiffRequest {
  path: string;
  base: DiffBase;
  /** base === "commit" 时的引用：HEAD~3、分支名或 commit id。 */
  ref?: string;
  /** 编辑器当前缓冲区（渲染进程提供），用于与基线比较。 */
  newText: string;
}

interface GitDiffResult {
  inRepo: boolean;
  baseLabel: string;
  /** 仓库根目录；非仓库时为 null。 */
  repoRoot: string | null;
  /** null 表示新增文件（基线中不存在）。 */
  oldText: string | null;
}
```

- **仓库定位**：`git -C <文件所在目录> rev-parse --show-toplevel` 求仓库根并按目录缓存；嵌套仓库与 submodule 以最近的仓库根为准。对象路径以**文件所在目录**为工作目录、使用 `./<文件名>` 解析，避免 WSL 返回的 `/mnt/...` 仓库根与 Windows 路径混用：
  - `head`：`git -C <文件目录> cat-file blob HEAD:./<文件名>`；
  - `index`：`git -C <文件目录> cat-file blob :./<文件名>`；
  - `commit`：先用 `rev-parse --verify --quiet <ref>^{commit}` 解析引用，再读取 `<commit>:./<文件名>`；
- **Git 命令可配置**：设置 `git.command` 默认 `git`；找不到时可填绝对路径（含空格用引号）或 `wsl git`、`wsl -d Ubuntu git`。命令解析为「可执行文件 + 前缀参数」，仍使用 `execFile`（`shell: false`）；
- **基线语义**：`head` 比较 HEAD 与编辑器当前内容（含已暂存与未暂存改动）；`index` 比较暂存区与当前内容；`commit` 比较指定引用与当前内容；`lastSave` 使用应用内快照（打开或上次保存时的文本），不依赖 Git；
- **规范化**：两段文本读入后统一 `\r\n → \n`、移除 BOM、统一末尾换行。否则 Windows 的 `core.autocrlf` 会让整篇文档误报为全量修改；
- **边界**：空仓库（无 HEAD）、浅克隆/partial clone（blob 缺失）、LFS 指针文件、未跟踪文件返回 `oldText=null` 并标注原因；无法解析的提交引用返回 `reason: "invalid-ref"` 并提示；未安装 Git 或非仓库返回 `inRepo=false`，界面退化为「上次保存」并提示可在设置中指定 Git 命令；
- **错误码**：`E_GIT_MISSING`、`E_GIT_NOT_REPO`、`E_GIT_TIMEOUT`、`E_GIT_TOO_LARGE`（附录 A）；
- **安全**：固定参数、`shell: false`、5 s 超时、单次输出上限，路径必须已登记且 `realpath` 位于允许根内（§13.5）。

### 21.4 diff 计算（渲染进程）

主进程只返回旧文本，当前文本由渲染进程从编辑器缓冲区提供；diff 在渲染进程计算，便于单测与复用：

1. 行级：`diffLines` 生成 hunk（新增 / 删除 / 修改）；
2. 归组：按空行与 Markdown 块边界合并相邻 hunk，避免「改一行」把上下两个块一起标记；
3. 词级：仅对「修改」hunk 内的文本做 `diffWords`；表格先按 `|` 单元格与对齐空白规范化后再比较；
4. 降级：文件超过 2 MB 或行数超过 2 万时跳过词级，仅做块级并提示；
5. 线程：行/词 diff、两份 mdast 解析与映射全部放入 Web Worker，主线程只负责生成装饰 DOM，避免 500 ms 重算阻塞输入。

### 21.5 映射到渲染结构

- **节点标识**：mdast 节点没有 id，装饰统一使用 `${type}@${start.line}:${start.column}`；删除节点取旧文档的规则并加 `old:` 前缀，保证跨次渲染稳定；
- **粒度**：顶层块用于段落、标题、代码块；容器内子块（`listItem`、`tableRow`、`blockquote > p`）作为独立 diff 单元，容器本身不整体变色；
- **表格行兜底**：能做词级比较时在单元格内标 ins/del；无法词级比较（含图片、公式等）时，在改动行上方插入「改动前」旧行、当前行标「改动后」，确保用户能看到前后内容；仅格式变化时标「仅格式」；
- **行号相交**：新增 / 修改用当前节点 `position.start/end.line` 与 hunk 相交；只有覆盖全文 80% 以上、接近整篇重写时才降级为块级标注，避免大文档局部修改丢失词级信息；
- **位置缺失**：frontmatter、MyST 指令、HTML 块等无可靠 `position` 的节点按文档顺序映射，并整块标记；
- **删除幽灵块**：仅靠 `anchorAfter` 不够，必须按旧范围在新文档中找到第一个 `line ≥ oldStart` 的位置，再按容器类型插入：
  - 块级：插入到根节点对应位置；
  - 列表项：插回对应的 `ul/ol` 内部，保持列表结构；
  - 表格行：插回 `table` 的 `tbody`，保持列数；
- **块内**：按顺序拼接块内 hast 文本节点后计算字符偏移，跨节点的 `ins/del` 按节点边界拆分；图片、行内公式等不可分割节点整体替换，行内代码按文本参与词级比较；
- **代码块**：按行包裹高亮；成对的删除/新增行再做词级标注，便于看出行内具体改了什么；
- **消毒顺序**：装饰在 remark-rehype 阶段生成，`<ins>` / `<del>` 与装饰 class 必须加入 DOMPurify 白名单，否则会被渲染管线清掉；导出、打印、复制前统一剥离（21.8）。

渲染层统一由装饰模型驱动：

```ts
interface RenderedDiff {
  added: Set<string>;
  changed: Set<string>;
  deleted: Array<{
    anchor: string | null;
    container: "root" | "listItem" | "tableRow";
    /** 旧文档节点，id 带 old: 前缀。 */
    mdastNode: Node;
  }>;
  inline: Map<string, Array<{ kind: "ins" | "del"; text: string }>>;
}
```

### 21.6 展示方式

默认渲染**整篇文档**，改动内联标注；提供三个可切换粒度：

| 模式 | 内容 | 用途 |
|---|---|---|
| 全文显示（默认） | 整篇文档，改动处标注 | 保留上下文与结构 |
| 折叠未改动 | 未改动块折叠为「…N 个未改动块…」，每处改动保留前后各 2 块 | 大文档聚焦改动 |
| 仅改动片段 | 只渲染 hunk 片段，附所属标题面包屑 | 快速过 diff |

- 「仅改动片段」必须包含删除块，否则只看到新增会误判；
- 「折叠未改动」的上下文块数固定为前后各 2 块，作为配置常量；
- 「并排对比」：左旧右新两篇完整渲染，复用同一装饰模型。

### 21.7 配色与可访问性

| 类型 | 背景 | 辅助标记 | 文字 |
|---|---|---|---|
| 新增 | `--diff-add-bg`（淡绿） | 左侧绿竖条 + `+` | 正常 |
| 删除 | `--diff-del-bg`（淡红） | 左侧红竖条 + `−` | 删除线 + 降低不透明度 |
| 修改 | 不整块上色 | 左侧琥珀竖条 + `±` | 块内细分：新词绿底、旧词红底删除线 |

- 背景统一使用 14%–18% 透明度，保证正文对比度；明暗主题各一套变量，追加到 §15.2 的变量表；
- 不能只靠颜色区分，必须同时具备符号与边线形状；提供「仅符号、不铺底色」的紧凑模式（§15.3）；
- 删除的整块使用虚线边框 + 红色淡底，悬浮显示「已删除」。

### 21.8 UI 交互细节

#### 21.8.1 状态栏入口

```
[ 大小 · 编码/换行 · 格式 · 保存状态 ]   [ 行:列 ] | [ ± 显示改动 ] [ +12 −4 ] [ ∧ ] [ ∨ ] | [ 缩放 ] | [ 通知 ] [ 性能 ] …
```

- 入口固定在**状态栏右侧**，与左侧「行:列 / 保存状态」之间用 `|` 分隔，自身之后也以 `|` 与缩放控件分隔；工具栏不新增按钮，避免与文件/视图操作混排；
- 「± 显示改动」为开关型 pill：关闭时低调灰字，开启后高亮；
- 基线与提交选择由独立 Git 差异面板负责，状态栏不再重复提供 `HEAD` / `暂存区` / `指定提交…` 下拉与引用输入；
- 计数 `+12 −4` 只统计当前视图可见的块级改动；点击计数展开改动列表（见 21.8.3）；
- `∧` / `∨` 为上一处 / 下一处按钮，无改动时禁用；
- pill 的 5 种状态：`关闭`、`对比中…`、`无改动`、`改动待刷新`、`不可用（不在 Git 仓库）`；
- 「性能」按钮开关性能浮层，默认关闭。

#### 21.8.2 视图粒度切换

- 粒度不放在状态栏，避免拥挤：通过点击计数弹出的面板顶部切换；
- 所见即所得为编辑态，隐藏块会与光标/选区冲突，因此固定使用「全文显示」，面板中不提供粒度下拉；
- **全文显示**：文档正常渲染，改动块内联标注；
- **折叠未改动**：连续未改动区域折叠为一条灰色横条「… 8 个未改动块 …」，点击或回车就地展开（仅当前会话有效，不做持久化）；
- **仅改动片段**：改为卡片列表，每张卡片：
  - 顶部面包屑 `H1 › H2 › 第 3 处 / 共 12 处`；
  - 中部渲染该 hunk（含删除幽灵块）；
  - 底部「上一处 / 下一处 / 返回全文」；
- 切换粒度不重新解析文档，复用同一份 `RenderedDiff`，仅改变可见块集合。

#### 21.8.3 导航与定位

- `F7` / `Shift+F7` 在改动间跳转，到达首/尾后循环，并在状态栏短暂提示「已回到第一处」；
- 跳转后目标块滚动到视口中央，并播放 600 ms 的高亮轮廓脉冲；`prefers-reduced-motion` 时只保留静态轮廓，不做动画；
- 点击 `+12 −4` 展开改动列表（按文档顺序），每项显示「类型图标 + 面包屑 + 摘要文本」，点击即跳转；
- 切换基线、切换粒度后，定位重置到第一处；
- 改动被编辑消除后，列表与计数实时收缩；当前定位项消失时自动落到下一处。

#### 21.8.4 悬停与点击

| 目标 | 行为 |
|---|---|
| 新增 / 修改块 | 悬停显示 tooltip「新增 2 行」「修改 3 处」 |
| 删除幽灵块 | 悬停显示「已删除」，并出现「复制原文」按钮；幽灵块不可编辑、不可选中进入编辑 |
| 折叠横条 | 悬停高亮，点击展开；展开后不自动折叠，除非重新切换粒度 |
| `ins` / `del` 片段 | 单击无行为（不进入编辑态），避免误触；双击定位到源码对应行 |
| 计数 / 上下一处 | 单击立即生效，带 150 ms 的按下反馈 |

#### 21.8.5 状态与反馈

- **对比中**：保留上一次渲染结果，不清空文档；仅在 pill 上显示「对比中…」，超过 2 s 追加「首次对比可能较慢」；
- **无改动**：pill 显示「无改动」，导航按钮禁用，不占用预览空间；
- **含未保存修改**：pill 内追加小圆点，tooltip「包含未保存修改」；
- **暂停刷新**：连续输入超过 3 s 时 pill 变为「改动待刷新」，点击立即重算；
- **不可用**：未安装 Git / 非仓库 / 文件过大时 pill 置灰，tooltip 说明原因，提供「改用上次保存对比」入口（`lastSave` 始终可用）；
- **超时或命令失败**：文档顶部出现一次性 banner「读取 Git 基线失败」+「重试」，不阻塞编辑。

#### 21.8.6 与编辑、搜索、导出的交互

- diff 展示期间允许正常编辑；输入停止 500 ms 后重算，重算期间旧装饰保持，避免闪烁；
- 幽灵块与 `del` 片段不参与光标移动、选区与输入，光标越过时直接跳到锚点另一侧；
- 查找 / 替换跳过删除内容；命中新增内容时正常高亮，但替换不修改 `ins` 标记本身；
- 导出 HTML / PDF、打印、富文本复制统一剥离装饰，产物与未开启 diff 时一致；
- 切换标签保留每个路径的开关与基线；文档关闭后清理其 diff 缓存；
- 源码 / 分栏 / 预览 / 所见即所得共享同一份 diff 数据：源码模式显示 gutter 行标记（P0），其余模式显示渲染装饰。

#### 21.8.7 无障碍与响应式

- 开关使用 `aria-pressed`，导航按钮带 `aria-label`（含「第 3 处，共 12 处」）；改动列表使用 `role="list"`；
- 三类改动同时具备颜色、符号与边线形状，灰度或色弱下仍可区分；
- 焦点环使用 `--accent`，键盘可达全部控件；折叠横条支持 Enter / Space 展开；
- 窄窗口（分栏宽度 < 720 px）时隐藏 pill 文本，仅保留图标与计数，完整文案进入 tooltip；
- 图标脉冲、滚动动画遵循 `prefers-reduced-motion`。

#### 21.8.8 键盘映射

| 快捷键 | 行为 |
|---|---|
| `Ctrl+Shift+D` | 开关「显示改动」 |
| `F7` | 下一处改动 |
| `Shift+F7` | 上一处改动 |
| `Enter` / `Space` | 展开当前聚焦的折叠区域 |
| `Esc` | 关闭改动列表或改动面板（不关闭 diff） |

### 21.9 边界与降级

| 场景 | 处理 |
|---|---|
| 新文件 / 未跟踪 | 全文视为新增 |
| 删除文件 | 旧 AST 全量渲染为删除块 |
| 重命名 | 以路径 + 内容相似度判定，无法判定时按新文件 |
| 代码块内改动 | 行级高亮；成对的删除/新增行再标出词级差异 |
| 表格 | 整行增删染行；单格修改做词级 |
| 图片 | 块级替换，旧新并排呈现 |
| 空仓库 / 浅克隆 / partial clone | `oldText=null` 按新增处理；blob 缺失时提示「基线不可用」 |
| LFS 指针文件 | 基线为指针文本，禁用 diff 并提示 |
| frontmatter / 引用定义 | 渲染中不可见，顶部提示「元数据有改动」并引导切到源码 |
| 图表围栏（Mermaid / PlantUML） | 源码 diff；旧图不重渲染，仅标注源码变化 |
| 数学公式 | 块级替换（KaTeX 无法词级 diff） |
| 大文件 / 二进制 | 禁用按钮并说明原因 |

### 21.10 性能与安全

- diff、mdast 解析与映射放 Web Worker，按 `(path, base, oldHash, newHash)` 缓存；
- 编辑时优先只重算受影响块所在的顶层块，未变化部分复用上次结果；
- 仅装饰可见块，滚动时惰性补齐；
- Git 调用使用参数白名单，禁止拼接用户输入；`realpath` 校验防越界；
- 不调用外部 diff 工具，不执行仓库内脚本。

### 21.11 分阶段实施

| 阶段 | 内容 | 退出条件 |
|---|---|---|
| P0 | 源码模式行级 diff（gutter + 行底色）+ 设置项开关 | 任意文本文件可用；无 Git 自动降级 |
| P1 | 预览块级增删 + 幽灵块 | 删除整段、新增列表项位置正确 |
| P2 | 块内词级 `ins` / `del` | 标题/段落改一个词只标该词 |
| P3 | WYSIWYG 装饰、改动导航、统计 | 三种视图行为一致 |
| P4 | 基线选择、快照模式、复杂块优化 | HEAD/暂存区切换正确，表格与代码块可读 |

### 21.12 验收清单

- 改标题文字 → 仅该标题内出现 `ins` / `del`，其余标题不受影响；
- 删除整段 → 原位置出现虚线删除块；
- 表格改一格 → 仅该单元格标注；
- 代码块改一行 → 该行高亮，并标出该行内变化的词；
- 非 Git 目录 → 按钮禁用或切换到「上次保存」；
- 1 MB 文档 diff < 300 ms，输入不卡顿；
- 关闭 diff 后文档内容与撤销历史完全不变；
- CRLF 文件打开后不出现全量 diff；
- 导出 HTML / PDF 与富文本复制均不含 `ins` / `del` 与幽灵块；
- 空仓库 / 无 HEAD 时按全文新增展示，且不报错。

### 21.13 测试策略

- 单测：行/词 diff、hunk 归组、装饰模型、节点 id 稳定性、EOL/BOM 规范化；
- 集成：临时 git 仓库覆盖「有/无 HEAD、已暂存、未跟踪、浅克隆模拟」；CRLF 文件不得产生全量 diff；
- E2E：全文 / 折叠 / 片段三种模式；改标题、删段落、表格单格、代码块单行；`F7` 导航；导出产物不含 diff 标记；
- 视觉：明暗主题、仅符号模式、色弱模拟下仍能区分新增/删除/修改；
- 性能：1 MB 文档 diff ≤ 300 ms，连续输入不阻塞，Worker 取消后无残留。

### 21.14 开放问题

1. ~~是否支持任意提交 / 分支作为基线~~：已支持 `HEAD~n`、分支、tag 与 commit id（状态栏「指定提交…」）；历史选择器仍可后续补充。
2. 块移动 / 重命名是否做 move 检测；当前按「删除 + 新增」呈现。
3. WYSIWYG 采用 ProseMirror `Decoration` 还是独立只读 diff 视图。
4. 是否提供第三方 diff 视图扩展点。
5. 超大文档是否引入块级虚拟滚动。

### 21.15 独立 Git 差异视图

> 所有带缩放的预览（图表、图片、SVG、HTML、PDF、Word、PPT）的缩放互相独立，与正文排版宽度无关，且共用 `.zoom-toolbar` 基类（统一边框、底色、分组与间距），以 **100% = 基准宽度** 为基准。工具栏分两组——左侧主控件为「百分比输入框 + % + 滑块 + 放大/缩小」，右侧动作为「默认显示 + 页宽显示」，`Ctrl` + `=` / `-` / `0` 与 `Ctrl+滚轮` 等价。两个动作共用同一套视口测量（`zoomToContain` / `zoomToFitWidth`，扣减内边距并夹取范围）与同一个基准宽度：**默认显示** = 图片/图表/SVG 类视图固定 100% 自然尺寸（超宽内容靠拖拽或滚动查看），PDF/Office 仍按基准宽度容纳在视口内（超过视口才缩小到恰好不溢出，不超过则保持 100%，绝不放大）；**页宽显示** = 基准宽度恰好铺满视口可用宽度（小图会放大），内容居中且不产生横向滚动条——滚动容器统一 `scrollbar-gutter: stable`，缩放前后可用宽度不变。基准宽度：图表/图片/SVG 取内容自然宽度，PDF 取 `min(视口可用宽, 820px)`（**实测为固定 px** 再交给 CSS zoom 连续缩放——若用 `min(100%,820px)` 百分比宽度会与 zoom 相乘、超过页宽后被视口封顶而不再变化），PPT 固定 820px，Word 取 docx-preview 渲染页面**含页边距的实际外宽**（由渲染宽度除以当前 zoom 反推，回退 820px；应用后还会按实测宽度再校正一次，避免横向溢出），HTML 因页面自适应视口而两个动作均为默认缩放。`Ctrl+0` 与「默认显示」一致。图表缩放范围 30–1000%，PDF/Office 因位图/版面限制为 50–300%。「设置 → 外观 → 图表适配宽度」只控制图片类文件预览与放大查看窗口打开时是否自动按页宽适配，不影响内嵌内容宽度；Markdown 内嵌图片与 PlantUML/Mermaid 渲染 SVG 的宽度由「Markdown 图片最大宽度」控制（预览、分栏、所见即所得，以及 HTML / PDF 导出）。PDF 工具栏特殊：缩放控件与其他预览一样通栏左主右辅并 portal 到状态栏，页码控件也 portal 到状态栏、位于缩放控件组之前，二者以 `|` 分隔；页码显示为「当前页输入框 / 总页数 页」，输入框宽度按总页数位数固定并采用等宽数字，避免位数变化引起宽度闪烁，数字箭头与键盘上下键均直接跳页而不等回车；转 Markdown 按钮暂不显示。PDF 支持单页/连续两种显示模式，默认单页（一次只挂载当前页）；状态栏页码控件前并列显示「连续模式」「单页模式」两个图标按钮（复用缩放动作按钮外观，tooltip/无障碍名称即按钮名），按钮紧贴且之后以 `|` 分隔，当前模式对应的按钮禁用、另一个可切换到另一模式；连续模式所有页在同一个滚动容器中按需渲染，当前页随滚动位置更新，切换模式保留当前页，模式为全局会话级（多个 PDF 实例同步，重启回到单页）。单页模式下页码输入框与数字箭头、上下键直接换页，预览区聚焦时 Left/PageUp 上一页、Right/PageDown 下一页（连续模式方向键留给原生滚动，输入框聚焦时保留原键位）；两种模式共用同一缩放记忆与页宽测量。

- 新增视图模式「Git 差异」（入口：Tab 栏模式控件最右侧的 git 图标按钮、侧栏 Git 面板行点击、状态栏改动列表「查看完整差异」），对所有支持的文本格式可用；只读，不显示编辑区。git 按钮仅在当前文件位于 Git 仓库内时出现，激活时高亮，再次点击返回编辑视图。
- **Tab 栏模式控件统一布局**：Tab 栏只承载显示模式按钮与导出入口，不再容纳 WYSIWYG 块级工具栏或 Git 工具栏；Markdown 与 PlantUML / Mermaid 在显示模式按钮组右侧以 `|` 分隔显示导出按钮（Markdown 为 HTML / PDF 下拉，图表格式直接导出 SVG），其他格式不显示；git 模式下仍为显示模式按钮 + git 按钮（不显示导出按钮），Git 工具栏改在 GitPane 顶部独占一整行。所有文本格式都显示该组控件（含只有「源码」的代码文件），二进制文件不显示。
  - Markdown：`所见即所得 | 源码 | 分栏 | 预览 | git`
  - 其他支持预览的格式：`源码 | 分栏 | 预览 | git`
  - 其他不支持预览的格式：`源码 | git`
  - git 模式下点击任一显示模式按钮＝退出 git 模式并切换到该模式。
- git 模式下的 Git 工具栏（在 GitPane 顶部独占一整行，内容左对齐，图标按钮除对比方式与粒度外均为图标）：**对比方式 chip**（弹层：未暂存更改 / 已暂存更改 + 当前文件的提交历史）→ **粒度下拉**（所有格式、所有显示方式都显示：`全文显示 | 折叠未改动`；仅在 Markdown 的「预览对比」中额外提供「仅改动片段」）→ `忽略空白 | 忽略空行 | 忽略行尾 CR` → `改动计数 +N −M（点击展开改动位置列表，条目可直接跳转） 上一处 ↑ 下一处 ↓` → `对比 | 预览对比`（仅 Markdown 显示；其他格式固定为对比，不显示该按钮组）。
  - **对比**：源码两栏并排（旧左新右；行级底色之外，修改行内再按字符级加深标记，左栏删除字符深红、右栏新增字符深绿），所有文本格式一致使用源码；缺少内容的一侧插入带 `+N 行` / `−N 行` 提示的占位块，保证左右逐行对齐（对比视图关闭自动换行以统一行高）；删除/修改的旧侧整行红底，新增/修改的新侧整行绿底；两栏滚动联动（纵向逐像素同步，横向同步）；「折叠未改动」把两侧未改动连续行折叠为 `⋯ N 行未改动` 占位（点击展开），逐处跳转前自动展开目标行；该视图不提供「仅改动片段」，若进入前为片段粒度则自动回落为折叠未改动；内容区右侧常显改动概览条（Minimap）：按新文档行号比例绘制增/删/改色块与当前视口，点击色块跳到对应改动，点击空白处按比例滚动；
  - **预览对比**：渲染态标注差异（词级高亮、幽灵块、粒度切换：全文显示 / 折叠未改动 / 仅改动片段）；围栏块（代码块与 PlantUML/Mermaid 图表）一律按纯文本显示改动前后内容，不做语法高亮、不渲染图形，保证差异可直接比较；内容区右侧同样常显改动概览条，点击色块跳到对应改动。
- GitPane 顶部为独立的 Git 工具栏（承载上述差异控件），下方为内容区（差异视图、提示横幅与状态说明）；工具栏不挂在 Tab 栏，文件名由标签页承载。
- `± 显示改动` 开关始终在状态栏：编辑模式显示（不显示基线文字，基线信息保留在 tooltip），git 模式随整组差异控件隐藏，返回编辑模式后恢复。
- 对比方式弹层（与状态栏共享同一份 per-doc 状态，见 §22.9）：
  - **未暂存更改**：工作区 ⇄ 暂存区，等价 `git diff`；新侧读取磁盘内容，忽略未保存修改；
  - **已暂存更改**：HEAD ⇄ 暂存区，等价 `git diff --cached`；
  - **此文件的提交历史**：每页 20 条，`<` `>` 前后翻页；只列改动过当前文件的提交（跟随重命名、包含合并提交），当前正在对比的提交不出现在列表中；点击后以该提交为基线、编辑器缓冲区为新侧；悬停气泡显示完整提交信息；
  - 提交详情或历史中的文件仍以「该提交 ⇄ 父提交」的 refs 模式打开。
- 仅由空白、缩进或 Markdown 标记产生的变化仍显示黄色竖线，并在面板顶部提示「仅格式变化」；是否忽略由下面三个 Git 兼容开关控制。
- 提供三个独立的 Git 兼容开关：`-w`（忽略行内空白）、`--ignore-blank-lines`（忽略纯空行变化）、`--ignore-cr-at-eol`（忽略行尾 CR，默认开启以保持应用内换行统一）。
- Markdown 的预览对比复用预览管线（Sanitize、KaTeX、块级/词级/幽灵块装饰），但围栏块按纯文本显示（跳过图表渲染与代码高亮）；粒度与状态栏共享同一份 `mode`。
- 「对比」对所有文本格式使用并排只读源码差异：左右两栏复用源码编辑器的语法高亮与行标记（新增 / 修改 / 删除），按格式映射语言，未知语法退化为纯文本；旧侧的修改行按删除色显示。
- 非 Markdown 格式在 git 模式下固定为「对比」，不显示视图切换按钮组，粒度下拉只有 `全文显示 | 折叠未改动`；两侧无差异时直接提示没有差异。
- 提交中不存在该文件时按空文本处理，并在面板内提示；提示会区分「文件尚未被 Git 跟踪」与该提交中确实没有此路径。无法解析的引用、非仓库或 Git 命令不可用时显示错误说明并引导到设置。
- 引用解析与「指定提交…」相同，均通过 `rev-parse --verify <ref>^{commit}` 校验。

---

## 22. 源代码管理（Git）

> 状态：首版已实现。覆盖工作区状态、暂存/提交、分支、fetch/pull/push（含强制推送）、远程地址配置、冲突继续/中止、最近提交与详情；不包含内置三方合并编辑器、提交图、stash/tag/submodule，也不在应用内管理凭据。

### 22.1 目标与范围

- **目标**：在应用内完成日常 Git 操作，不必切换终端；与 §21 的渲染态差异共享同一仓库探测与 Git 命令配置。
- **首版包含**：状态列表（已暂存 / 更改 / 未跟踪 / 冲突）、暂存、取消暂存、放弃修改、提交与 Amend、分支列表 / 创建 / 切换 / 删除、fetch / pull / push、merge / rebase / cherry-pick 的继续与中止、提交历史（每页 50 / 100 / 200，可加载更多）与提交详情。
- **非目标**：三方合并编辑器、提交图、逐行暂存、tag / stash / submodule 管理、应用内 Token 或 SSH Key 管理。

### 22.2 入口与布局

- 侧栏第三个标签「Git」，标签上的 badge 显示当前仓库变更总数（`GitSnapshot.changes.length`）；
- 面板内分「更改 / 历史 / 比较」三个子视图；「更改」包含提交框与分组列表，「历史」为最近提交与详情，「比较」用于任意两个版本之间的文件级比较；
- 「更改」列表按「冲突 / 未保存 / 未跟踪 / 更改 / 已暂存」排列，组头显示计数并可整组折叠（折叠状态只存内存，切仓库与自动刷新都保留），空分组不显示；「未保存」列出仓库内尚未落盘的文档（相对路径 + `●` 标记），点击只切回编辑器、不保存也不进差异视图，组头右侧「全部保存」批量写盘；同一文件可同时出现在「未保存」与 Git 分组中——前者是内存状态，后者是磁盘状态，界面不再用常驻提示条重复说明；
- 多根工作区：面板顶部提供仓库切换器，列出所有工作区目录；默认跟随当前文档所在仓库，切换文档时回到该文档所属仓库；
- 状态栏右侧提供分支按钮：分支名 + `↑ahead ↓behind` + 进行中的操作；点击展开侧栏 Git 标签；
- 面板顶部为两行：第一行是分支选择（图标在框外，字段与仓库切换器同宽），第二行是右对齐的同步工具栏 `↑ahead ↓behind`（有值时） `|` `获取 | 拉取 | 推送` `|` `设置远程地址` `|` `刷新`；`↑N` 为领先上游的提交数（待推送），`↓N` 为落后上游的提交数（待拉取），悬停显示说明；「刷新」只重读本地仓库状态；
- 远程地址：仓库没有配置 remote 时，获取 / 拉取 / 推送三个按钮禁用并说明原因，工具栏的链条图标按钮打开「设置远程地址」对话框；已有 remote 时在同一对话框内从下拉选择远程并改地址（`git remote add` / `git remote set-url`）。对话框只写配置，不顺手推送，首次推送时才设置上游；远程列表用百分比等比列宽的表格，加宽对话框时各列按比例增长、保持列宽对比，单元格超长截断为省略号并用气泡显示全文，不产生水平滚动，表头统一使用界面字体；
- 拉取 / 推送确认后窗口只显示执行进度；成功或失败时自动收起窗口，结果通过 toast 提示并记入通知历史，不再要求用户多点一次「完成」；
- 设置 → Git 提供全局选项：默认对比基线（HEAD / 暂存区 / 上次保存，仅影响新文档）、拉取策略（遵循 Git 配置 / rebase）、获取时清理远程已删除分支（`fetch --prune`，默认开启）、网络操作超时（30–600 秒，默认 120）、仓库状态自动刷新（不自动 / 窗口聚焦 / 每 60 秒 / 每 5 分钟）、提交历史每页条数（50 / 100 / 200）；
- 点击变更项打开对应文件并切换到 Git 差异视图（§21.15）：已暂存项默认「HEAD ⇄ 暂存区」，更改与未跟踪项默认「工作区 ⇄ HEAD」；冲突项只打开文件本身（冲突标记需在源码模式处理，不进入只读差异视图）；
- 历史提交行 ▸/▾ 内联展开变更文件列表，文件行点击打开文件并进入「该提交 ⇄ 父提交」差异（首次提交按空文本回退）；合并提交按第一父提交列出文件（与 `git diff HEAD~1 --name-only` 一致），首个提交也能列出文件；
- 「比较」子视图：
  - 顶部「基准」「目标」两个可输入组合框：可手工输入 `HEAD~3`、分支、tag 或 commit id，也可从下拉的最近提交中选择（每次加载条数与历史设置一致，可加载更多）；目标额外支持「工作区」（磁盘内容），基准必须为提交引用；默认 `HEAD~1 ⇄ HEAD`，仓库只有一个提交时自动退回 `HEAD ⇄ 工作区`；
  - `⇄` 交换按钮位于「基准」标签行右侧；目标为工作区时禁用交换；两侧引用相同或无法解析时显示错误提示；
  - 文件列表通过 `git diff --name-status --numstat` 生成，显示状态（A/M/D/R/C/T）、路径（重命名显示旧路径 → 新路径）与增删行数；未跟踪文件在目标为工作区时一并列出；
  - 点击文件打开对应差异：目标为工作区时新侧读取磁盘（忽略未保存修改），双提交使用 refs 模式；已删除、二进制与重命名/复制文件列出但暂不可预览；
- 变更行的状态列保留 porcelain 两位状态码（索引 + 工作区，如 `MM`、`R `、`??`、`UU`），tooltip 显示原始字符；
- 提交框在仓库存在未保存文档时先确认并「全部保存」，并明确提示提交只包含已暂存内容；切换仓库时清空提交草稿与 Amend。

### 22.3 数据契约与刷新

契约集中在 `src/shared/git.ts`：

```ts
interface GitSnapshot {
  inRepo: boolean;
  root: string | null;
  branch: string | null;
  detached: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** 已配置的远程；空数组表示仓库没有任何 remote。 */
  remotes: GitRemote[];
  operation: "merge" | "rebase" | "cherry-pick" | null;
  changes: GitChange[];
}
```

- `GitRemote` 为 `{ name, url }`，`url` 取 fetch 地址；快照与状态一起由 `git remote -v` 读出，界面据此判断能否 fetch / pull / push；
- 推送目标的选取规则收敛在 `pickRemote()`（优先 `origin`，否则第一个 remote，没有则为 `null`）：界面展示的目标与主进程实际推送的 remote 共用同一函数，避免两边各猜一套；
- `GitChange.path` 为**仓库根下的相对路径**，重命名保留 `origPath`；`staged` / `unstaged` / `untracked` / `conflicted` 为派生布尔值，`indexStatus` / `worktreeStatus` 保留 porcelain 原始字符；
- 仓库探测路径：当前活动文档所在目录优先，否则取首个工作区根；探测成功后把仓库根登记为允许根（§22.5）；
- 渲染进程 `GitStore` 以 `useSyncExternalStore` 暴露快照、分支、提交与 `loading` / `busy` / `error`；写操作串行（`busy` 非空时忽略新操作），完成后并行刷新快照、分支与日志；
- 每次成功写操作递增 `version`，已打开的 Git 差异视图据此重新读取基线（HEAD / 索引可能已变化）；
- 刷新时机：窗口重新获得焦点、文档从「未保存」变为「已保存」、每次 Git 操作后、手动刷新；窗口聚焦与定时刷新可在设置 → Git 中配置（默认仅窗口聚焦）；
- `refresh`、提交详情与写操作都以「探测路径 / 仓库根 + 递增 token」双重校验，切换仓库后旧请求的结果一律丢弃；写操作进行中禁用仓库切换器；
- 首版不监听 `.git` 目录，外部终端操作需手动刷新、等待窗口焦点变化或定时刷新。

### 22.4 主进程命令与解析

| 操作 | 命令 | 说明 |
|---|---|---|
| 状态 | `status --porcelain=v2 --branch -z --untracked-files=normal` | NUL 分隔；`1/2/u/?` 记录，`2` 记录额外消费原路径 |
| 暂存 | `--literal-pathspecs add -- <paths>` | 禁止通配符展开 |
| 取消暂存 | `restore --staged -- <paths>` | 空仓库无 HEAD 时回退 `rm -r --cached` |
| 放弃修改 | `restore --source=HEAD --staged --worktree -- <paths>` | 同时恢复工作区与暂存区；HEAD 中不存在的路径（重命名新路径、新增文件）改为 `rm --cached` + 删除工作区文件 |
| 提交 | `commit --file - [--amend]` | 提交信息经 stdin 传入，避免临时文件与引号问题 |
| 分支 | `for-each-ref --format=%(refname)%09%(refname:short)%09%(HEAD)%09%(upstream:short) refs/heads refs/remotes` | 过滤远程 `HEAD` |
| 切换 / 创建 | `check-ref-format --branch <name>` + `switch [ -c ] <name>` | 创建与切换统一走 `switch` |
| 删除分支 | `check-ref-format --branch <name>` + `branch -d <name>` | 只允许安全删除 |
| 获取 | `fetch --prune` / `fetch --no-prune` | 是否清理远程已删除分支由设置控制 |
| 拉取 | `pull` | 策略默认遵循 Git 配置；设置覆盖时追加 `--rebase` |
| 推送 | `push` / `push -u <remote> <branch>` / `push --force` | 无上游时取 `pickRemote()` 的结果（优先 `origin`），同时设置上游；强制推送需在窗口内勾选 |
| 新增远程 | `remote add -- <name> <url>` | `--` 终止选项解析，地址以 `-` 开头也不会被当成参数 |
| 修改远程地址 | `remote get-url [--push]` + `remote set-url [--push] -- <name> <url>` | 单独配置过 pushurl 时一并改，否则推送仍走旧地址 |
| 远程列表 | `remote -v` | 随快照刷新；`parseGitRemoteList()` 按制表符切分，地址含空格也成立 |
| 历史 | `log -n <limit> --pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1e` | `limit` 限制在 1–200 |
| 提交详情 | `show -s --pretty=format:…` + `show --name-only -z --format=` | 元数据与变更文件分两次读取 |
| 继续 / 中止 | `merge/rebase/cherry-pick --continue` / `--abort` | 由 git-dir 下的 `MERGE_HEAD`、`rebase-merge`、`rebase-apply`、`CHERRY_PICK_HEAD` 判定 |

- **超时**：普通只读 5 s、`status` 15 s、`commit` 60 s（可能触发 hooks）、网络命令默认 120 s（设置中可调 30–600 s）；输出上限 8 MB；
- **环境**：`GIT_TERMINAL_PROMPT=0` 禁止终端交互挂起，`GIT_EDITOR=true` 与 `GIT_MERGE_AUTOEDIT=no` 避免等待编辑器，`GIT_PAGER=cat`、`LC_ALL=C` 稳定输出；
- **认证**：依赖系统 Git Credential Manager / SSH Agent，应用不保存任何凭据；
- **错误码**：`E_GIT_MISSING`、`E_GIT_TIMEOUT`、`E_GIT_TOO_LARGE` 沿用 §21.3；命令本身失败（推送被拒、冲突未解决、删除未合并分支等）统一返回 `E_GIT_OPERATION`，消息优先取 stderr；远程配置的重名、非法名称、远程不存在三类失败在服务层翻译为中文，其余（认证、网络、权限）保留原始 stderr；

### 22.5 安全边界

- 所有命令使用 `execFile` + `shell: false` + 固定参数，不拼接 shell 字符串；
- 渲染进程只提交**仓库相对路径**，主进程 `path.resolve` 后校验仍位于仓库根内，否则返回 `E_PATH_OUTSIDE_ROOT`；
- 仓库根在探测成功后登记为允许根，后续 `fs:*` 与路径白名单复用同一套校验（§13.5）；
- 未跟踪文件的「放弃修改」通过 `shell.trashItem` 移入系统回收站，不直接删除；
- 强制推送需在同步窗口显式勾选，并给出「改写远端历史」的警示；不执行任意用户输入命令；提交引用仍受 §21.3 的 `REF_PATTERN` 约束；
- 外部 Git 命令运行时若目标文件在编辑器中未保存，面板的「未保存」分组逐条列出这些文档；checkout / pull / push 前仍二次确认。

### 22.6 冲突处理

首版不内置三方合并编辑器，采用「Git 原生流程 + 应用内引导」：

1. 冲突文件在面板中单独分组，状态显示 `U`，点击按普通文件打开（可用源码或 Git 差异视图查看冲突标记）；
2. 用户在编辑器中自行解决后，点击「标记为已解决」执行 `git add <path>`，冲突项转入已暂存分组；
3. 面板顶部显示当前进行中的 merge / rebase / cherry-pick，提供「继续」与「中止」；
4. 「继续」执行对应 `--continue`，提交信息交给 Git（`GIT_EDITOR=true` 接受默认信息）；仍有未解决冲突时 Git 返回失败，stderr 显示在错误 banner；
5. 「中止」执行对应 `--abort`，恢复操作前状态；面板会先二次确认，避免误触丢弃中间状态。

### 22.7 历史视图

- 首版为「最近提交列表 + 内联展开详情」，不做提交图；
- 列表最多 50 条，显示标题、短 hash、作者与本地化时间；点击行内联展开/折叠（手风琴，一次一个）；
- 展开区包含提交正文与变更文件列表；文件超过 100 个时其余折叠为计数提示，避免大提交阻塞界面；
- 不提供回滚、revert、cherry-pick 到当前分支等写操作。

### 22.8 已知限制

- 大仓库 `status` 可能超过 15 s，此时返回 `E_GIT_TIMEOUT`，面板保留上一次快照；
- 提交 hooks 可能超过 60 s，需在终端处理或调整 hook；
- 未跟踪文件放弃操作不可撤销（可从系统回收站恢复）；
- 工作区在 Git 外部发生变化时，需要窗口焦点变化或手动刷新才能看到。

### 22.9 共享差异状态与视图整合

差异功能整合为「单一状态源、两个视图、一个枢纽」：

- **状态源**：每个文档一份 `DocDiffState`（`src/shared/diff.ts`）：`{ enabled, base, ref, target, mode, flags, paneMode, refA, refB, paneView }`。`enabled/base/ref/mode/flags` 同时驱动状态栏就地标注与 GitPane；`target/paneMode/refA/refB/paneView` 只影响 GitPane 的比较侧与显示方式。`paneView` 只有 `split`（对比）与 `render`（预览对比）两种取值。
- **两个视图**：状态栏「显示改动」图标按钮＝就地标注（`base ⇄ 缓冲区`），按钮不显示基线文字，基线信息保留在 tooltip 中；GitPane ＝ 专用差异视图，Git 工具栏在 GitPane 顶部独占一整行（左对齐），Tab 栏模式控件只保留显示模式按钮与导出入口。对比方式 chip 是基线状态的控制中心，文案按文档 dirty 状态显示「编辑器缓存 ⇄ …」或「工作区 ⇄ …」；粒度与忽略参数在任一视图修改，另一视图即时一致（对比视图不提供片段粒度，进入时自动回落为折叠未改动）。
- **一个枢纽**：侧栏 Git 面板。变更行点击写入 `{base, target}` 并进入 GitPane；历史列表每项 ▸/▾ 内联展开提交正文与变更文件列表，文件行点击写入 `{paneMode: "refs", refA: "<hash>^", refB: "<hash>"}` 进入该提交 ⇄ 父提交差异（首次提交按空文本回退，显示全文新增）。
- **入口**：Tab 栏模式控件最右侧的 git 图标按钮（toggle 进入/返回，激活高亮；仅在文件位于 Git 仓库内时出现）、侧栏行点击、状态栏改动列表底部「查看完整差异」。Git 模式下状态栏差异控件（含「± 显示改动」）整组隐藏；点击任一显示模式按钮即退出 git 模式并恢复状态栏。
- **刷新**：Git 写操作成功 `version++` → `diffRefresh++` → 两个视图重算基线（HEAD/索引可能已变化）。

---

## 23. 附录

### A. 错误码

| 错误码 | 含义 | 处理 |
|---|---|---|
| `E_PAYLOAD_INVALID` | IPC 请求未通过 schema 校验 | 记录日志，拒绝请求 |
| `E_PATH_OUTSIDE_ROOT` | 路径不在允许根目录内 | 拒绝并提示 |
| `E_FILE_NOT_FOUND` | 文件不存在 | 提示并刷新树 |
| `E_FILE_CHANGED` | 写入前检测到外部修改 | 进入冲突流程 |
| `E_PERMISSION_DENIED` | 无读写权限 | 提示只读/另存为 |
| `E_ENCODING_UNSUPPORTED` | 非 UTF-8 且无法安全转换 | 只读打开 |
| `E_PARSE_FAILED` | 文档解析失败 | 降级纯文本 + 诊断 |
| `E_RENDER_TIMEOUT` | 图表渲染超时 | 错误卡片，可重试 |
| `E_ENGINE_MISSING` | TeX 引擎不存在 | 安装/配置引导 |
| `E_COMPILE_FAILED` | TeX 编译失败 | 问题面板 + 日志 |
| `E_EXTENSION_INVALID` | 清单、入口或版本不合法 | 禁用扩展并提示 |
| `E_EXTENSION_INCOMPATIBLE` | `engines.panda` 不匹配 | 禁用并提示升级应用 |
| `E_EXTENSION_ACTIVATION_FAILED` | 激活超时或异常 | 标记失败，展示日志 |
| `E_EXTENSION_PERMISSION_DENIED` | 扩展请求未声明权限 | 拒绝调用并记录 |
| `E_EXTENSION_CRASHED` | 扩展宿主崩溃 | 重启宿主；连续失败自动禁用 |
| `E_CANCELLED` | 任务被用户或新任务取消 | 静默 |
| `E_GIT_MISSING` | 未安装 Git 或不可执行 | 禁用改动视图并提示 |
| `E_GIT_NOT_REPO` | 文件不在 Git 仓库内 | 退化为「上次保存」对比 |
| `E_GIT_OPERATION` | Git 命令执行失败（推送被拒、冲突未解决、分支未合并等） | 显示 stderr 摘要，保留上次状态 |
| `E_GIT_TIMEOUT` | Git 命令超时（5 s / status 15 s / commit 60 s / 网络默认 120 s，可在设置中调整） | 提示重试，不阻塞编辑 |
| `E_GIT_TOO_LARGE` | 基线文本或命令输出超过大小上限 | 跳过词级/禁用 diff 并说明 |

### B. 缓存键

| 缓存 | 键 | 存储 |
|---|---|---|
| KaTeX | `sha256(source + display + macros)` | 内存 LRU（500） |
| 图表 | `sha256(kind + theme + engineVersion + normalizedSource)` | 内存 LRU（100）+ IndexedDB（200 MB） |
| PDF | `sha256(rootSource + includedHash + engineVersion + options)` | `userData/cache/pdf`（2 GB） |
| 代码高亮 | `sha256(language + theme + code)` | 内存 LRU（200） |

### C. 依赖清单

| 依赖 | 用途 | 许可证 |
|---|---|---|
| Electron | 桌面运行时 | MIT |
| React / React DOM | UI | MIT |
| ProseMirror 系列 | 编辑器内核 | MIT |
| CodeMirror 6 系列 | 源码编辑器 | MIT |
| unified / remark 系列 | Markdown AST | MIT |
| KaTeX | 数学渲染 | MIT |
| MathLive | 公式可视化编辑 | MIT |
| @plantuml/core | PlantUML 渲染 | MIT |
| mermaid | Mermaid 渲染 | MIT |
| DOMPurify | HTML/SVG 消毒 | MPL-2.0 OR Apache-2.0 |
| pdfjs-dist | PDF 预览 | Apache-2.0 |
| docx-preview | Word 文档预览 | MIT |
| xlsx（SheetJS） | Excel 工作簿预览 | Apache-2.0 |
| Shiki | 代码高亮 | MIT |
| zod | IPC 校验 | MIT |
| semver | 扩展 `engines.panda` 版本匹配 | ISC |
| jszip | `.panda` 扩展包解压与校验 | MIT |
| chokidar | 跨平台文件监听 | MIT |
| electron-log | 本地日志 | MIT |
| electron-builder | 打包 | MIT |
| Tectonic（可选） | TeX 编译 | MIT |
| Vitest / Playwright / fast-check（dev） | 单元、E2E、性质测试 | MIT / Apache-2.0 |

### D. 关键代码入口

| 入口 | 说明 |
|---|---|
| `src/editor/schema.ts` | 节点与 Mark 定义，所有扩展的单一来源 |
| `src/formats/registry.ts` | 格式适配器注册与检测 |
| `src/formats/outline.ts` | 多语言符号大纲解析 |
| `src/formats/markdown/serialize.ts` | 往返正确性的核心（测试见 `test/unit/markdown-roundtrip.test.ts`） |
| `src/services/document-manager.ts` | 模式切换、脏标记、保存、恢复 |
| `electron/ipc/router.ts` | 通道注册与 zod 校验 |
| `electron/services/protocol-service.ts` | `panda-res` / `panda-pdf` / `panda-sandbox` / `panda-ext` 路径校验 |
| `electron/extensions/host.ts` | 扩展宿主 RPC 与生命周期 |
| `src/extensions/registry.ts` | 格式/语言/渲染器注册与冲突解析 |
| `src/render-sandbox/sandbox.ts` | 图表引擎与消息协议 |

---

文档结束。
