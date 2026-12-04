# Panda Live Lite 实施计划

> 状态：已实施，验证通过  
> 日期：2026-12-04  
> 范围：计划已获用户确认；确认内容见 §9。

## 1. 目标

基于当前 `panda-live` 代码库，编译生成两个独立桌面应用：

| 产物 | 定位 | 构建命令 |
|---|---|---|
| `panda-live` | 保持现有全功能行为不变 | `npm run build` / `npm run package` |
| `panda-live-lite` | 只读 Markdown 查看器 | `npm run build:lite` / `npm run package:lite` |

Lite 的硬性约束：

- 只读：不能编辑、保存、另存为、自动保存、创建/重命名/删除文件；不产生草稿。
- 仅预览：只保留 `preview` 模式，不显示源码视图，也不显示 `source` 模式。
- 无分栏：不显示 `split` 模式。
- 无所见即所得：不加载 ProseMirror，不显示 `wysiwyg` 模式。
- 无 Git：不加载 Git UI、Git 服务与 Git IPC。
- 仅 Markdown：只识别和打开 Markdown 文件；不识别 shebang；不加载 PDF/HTML/Office/图表渲染等格式能力，但保留 Markdown 预览所需的数学公式与代码高亮。
- 单代码库：不允许 fork 出第二份应用源码长期维护。

## 2. 当前实现基线

关键现状：

- 入口：`index.html` → `src/main.tsx` → `src/app/App.tsx`；主进程 `electron/main.ts`；预加载 `electron/preload.ts`。
- 视图模式：`EditorMode = "wysiwyg" | "split" | "source" | "preview" | "git"`，定义于 `src/shared/ipc.ts`；模式可用性由 `DocumentManager.modeSupported()` 与 `App.tsx` 的 `modeBarModes` 决定。
- 格式判定：`src/formats/registry.ts` 与 `src/extensions/registry.ts`；当前无后缀文件还会按首行 shebang 推断格式（`src/formats/shebang.ts`）。
- 只读能力已有基础：`DocumentState.readOnly`、`SourceEditor` 的 `readOnly` 配置、二进制文档的只读面板；但没有“应用级只读”。
- IPC：主进程在 `electron/main.ts` 集中注册 App/HTML/File/Workspace/Git/Storage/Extension/Export/LaTeX 处理器；`electron/preload.ts` 统一暴露 `window.panda`。
- 构建：`vite.config.ts` 产出 `dist`，`vite.config.electron.ts` 产出 `dist-electron`；`electron-builder.json` 打包到 `release`。
- 体积：现有安装包约 142 MB，其中 Tectonic 是主要外部资源；渲染层还包含 ProseMirror、PDF.js、Mermaid、PlantUML、docx/xlsx、多语言 CodeMirror 等重型依赖。

结论：现有分层足以支持“构建档位”方案，但需要在 renderer、main、preload、构建配置和打包配置五处同时收口。

## 3. 方案选择

### 3.1 不采用的方案

| 方案 | 不采用原因 |
|---|---|
| 复制一份 `panda-live` 目录改成 `panda-live-lite` | 双份代码长期维护，修复和回归会重复，很快漂移。 |
| 运行时设置里加“Lite 模式”开关 | 用户可以关闭，不是受限产物；而且静态导入仍在，无法减小包体。 |
| 只隐藏 UI | 不能阻止 IPC 写入，也不能减小体积，不满足只读和轻量级目标。 |

### 3.2 推荐方案：单代码库 + 构建档位（product flavor）

用 Vite 的 `--mode full|lite` 作为唯一档位输入，在构建期注入常量：

- `src/shared/product.ts` 暴露 `EDITION`、`FEATURES`、`ALLOWED_FORMATS`、`RENDERER_DIR`。
- `vite.config.ts` 改为工厂函数 `createRendererConfig(edition)`，按档位生成 `define`、CSP、产物目录、复制插件。
- `vite.config.electron.ts` 读取同一 `mode`，renderer 与 main/preload 使用同一档位。
- 所有重型能力通过“静态可消除的条件分支 + 动态 import / stub alias”裁剪，确保 Lite 包里真正没有对应代码，而不是只在界面上隐藏。

档位常量建议：

```ts
type Edition = "full" | "lite";

FEATURES = {
  editing: edition === "full",
  wysiwyg: edition === "full",
  split: edition === "full",
  git: edition === "full",
  extensions: edition === "full",
  diagrams: edition === "full",
  exportHtml: edition === "full",
  exportPdf: edition === "full",
  shebang: edition === "full",
};

ALLOWED_FORMATS = edition === "lite" ? ["markdown"] : [...builtinAndExtensionFormats];
RENDERER_DIR = edition === "lite" ? "../dist-lite" : "../dist";
```

## 4. 能力矩阵（建议值）

| 能力 | Full | Lite |
|---|---|---|
| Markdown 渲染预览 | 是 | 是 |
| Markdown 源码查看 | 是 | 否 |
| 编辑 / 保存 / 另存为 / 自动保存 / 草稿 | 是 | 否 |
| WYSIWYG | 是 | 否 |
| 分栏 | 是 | 否 |
| Git | 是 | 否 |
| 非 Markdown 格式 | 是 | 否 |
| 扩展系统 | 是 | 否 |
| shebang 类型推断 | 是 | 否 |
| Mermaid / PlantUML 图表渲染 | 是 | 否 |
| 数学公式 / 代码高亮 | 是 | 是 |
| 导出 HTML / PDF | 是 | 否 |
| LaTeX / Tectonic | 是 | 否 |

Lite 默认模式：`preview`。  
Lite 可选模式：仅 `preview`。  
Lite 中 `EditorMode` 类型仍保留全集，但运行时可用性由 `FEATURES` 收窄，避免大范围改动类型定义。

## 5. 代码改动点

### 5.1 构建与产品定义

新增：

- `src/shared/product.ts`：唯一的档位事实源。
- `vite.config.lite.ts`（可选）：仅用于覆盖 Lite 的 renderer 配置；优先由 `vite.config.ts` 工厂生成，避免重复。
- `electron-builder.lite.json`：Lite 打包配置。
- `build/icon-lite.*`：Lite 图标（可先复用现有图标，但建议使用独立图标）。

修改：

- `vite.config.ts`
  - 导出 `createRendererConfig(edition)`。
  - `define` 注入档位常量。
  - Lite 产物目录改为 `dist-lite`。
  - Lite 跳过 `copyExtensionHost()` 与 PDF CMap 复制；复制 Lite 图标到 `dist-lite/icon.png`。
  - Lite 收紧 CSP（需以实际资源加载验证为准，不先过度收紧）。
- `vite.config.electron.ts`
  - 从 Vite `mode` 推导 edition。
  - main/preload 输出到 `dist-electron-lite`。
  - Lite 的 dev 启动直接指向 `dist-electron-lite/main.js`，避免依赖根目录 `package.json` 的 `main`。
- `package.json`
  - 增加 `dev:lite`、`build:lite`、`verify:lite`、`package:lite`。
  - `package:lite` 使用 `electron-builder --config electron-builder.lite.json`。
- `electron-builder.lite.json`
  - `appId: com.pandalive.lite`。
  - `productName: Panda Live Lite`。
  - `directories.output: release-lite`。
  - `files` 只包含 `dist-lite/**/*` 与 `dist-electron-lite/**/*`。
  - `extraMetadata.main` 指向 `dist-electron-lite/main.js`。
  - 不包含 `extensions/**/*`，不配置 Tectonic `extraResources`。
  - Windows 文件关联只注册 `.md` / `.markdown`。

### 5.2 渲染层能力收口

主要文件：

- `src/app/App.tsx`
  - `modeBarModes` 按 `FEATURES` 生成；Lite 只保留 `preview`。
  - 移除 Git 按钮、Git 工具栏 portal、Git 侧栏和 Git 面板。
  - WYSIWYG 与分栏面板仅在对应 feature 开启时挂载。
  - 重型面板使用 `React.lazy` + 条件分支；Lite 构建应删除对应动态 import chunk。
- `src/services/document-manager.ts`
  - `modeSupported()` 与会话恢复校验加入 `FEATURES`；Lite 中 `git` / `wysiwyg` / `split` 一律回落。
  - Lite 打开文档时强制 `readOnly: true`，并阻止 dirty 标记、保存、另存为、自动保存、草稿写入。
  - `detectFormatForRef()` 在 Lite 中跳过 shebang，只接受 Markdown 扩展名。
- `src/extensions/registry.ts` / `src/formats/registry.ts`
  - 增加档位感知的格式白名单；Lite 中 `detectFormatEntry()` 只对 Markdown 扩展名返回条目。
  - 打开对话框的文件过滤器同步收窄。
- `src/app/icons.tsx`
  - Lite 中只保留 Markdown/默认文件图标即可；不影响 Full。

### 5.3 只读的强制边界

只做 UI 禁用不够，需要三层：

1. **UI 层**：Lite 不显示保存、编辑、源码、Git、新建/重命名/删除入口；只显示 Markdown 渲染预览。
2. **渲染服务层**：`DocumentManager` 的写入操作在 Lite 中直接返回失败；不注册编辑器输入监听导致的保存链路。
3. **主进程层**：Lite 不注册写通道，或在 `electron/ipc/router.ts` 的 `handle()` 中统一拦截写通道并返回 `E_READ_ONLY`。

需要覆盖的写通道至少包括：

- `fs:writeText`、`fs:create`、`fs:rename`、`fs:delete`、`fs:trash`、`fs:saveImage`
- 草稿写入通道
- Git 全部写通道

`preload.ts` 同步收窄暴露面，避免渲染层调用到未注册 handler 造成挂起。若类型收口成本过高，第一阶段可保留类型、运行时拒绝，但必须写测试验证。

### 5.4 主进程与 IPC 收口

主要文件：`electron/main.ts`、`electron/ipc/files.ts`、`electron/preload.ts`。

Lite 中跳过：

- `registerGitHandlers`
- `registerExtensionHandlers`
- `registerExportHandlers`
- `registerLatexHandlers`
- HTML / PDF / sandbox 自定义协议中与 Lite 无关的部分

同时参数化：

- `loadFile()` 使用 `RENDERER_DIR` 指向 `dist-lite/index.html`。
- 窗口图标使用 `dist-lite/icon.png`。
- 注册协议根目录按 `RENDERER_DIR` 计算。
- Lite 不准备 Tectonic 资源。

### 5.5 体积裁剪验证

构建后必须检查 Lite 产物，而不是只看 UI：

- `dist-lite` 中不应出现 ProseMirror、Git、PDF.js、docx/xlsx、Mermaid、PlantUML、Tectonic 相关 chunk。
- `dist-electron-lite` 中不应包含 Git/Extension/Export/LaTeX handler。
- 安装包不应包含 `tectonic` 与 `extensions` 目录。
- 记录 Full/Lite 的 `dist` 体积和安装包体积；Lite 必须显著小于 Full，具体目标以实测基线为准。

实现手段：

- 条件分支使用构建期常量，避免运行时判断。
- 重型模块改为动态 import，并确保 import 位于会被静态消除的分支内。
- 对无法动态化的模块，在 Lite 构建中用 stub alias 替代。

## 6. 分阶段实施

| 阶段 | 内容 | 验证 |
|---|---|---|
| P0 | 确认本计划与决策点 | 已确认 |
| P1 | 产品档位、双构建配置、打包配置骨架；Full 行为不变 | Full build + 现有关键 e2e |
| P2 | Lite 模式/面板/格式/只读渲染层收口 | Lite e2e + Full 回归 |
| P3 | 主进程/preload/IPC 收口与体积裁剪 | 通道测试 + bundle 扫描 |
| P4 | 单元测试、Lite e2e、CI、design.md 更新 | 完整测试矩阵 |
| P5 | 打包两个产物并对比体积 | 安装包冒烟测试 |

每个阶段结束后保留可运行产物；不在一个提交里混入无关重构。

## 7. 测试计划

新增/调整：

- `test/unit/product.test.ts`：档位常量、格式白名单、模式过滤。
- `test/unit/document-manager-lite.test.ts`：只读、格式拒绝、模式回落。
- `test/e2e/m55-lite-edition.spec.ts`：
  - 打开 Markdown 后默认预览；
  - 无 WYSIWYG / 分栏 / Git 按钮；
  - 不显示源码/WYSIWYG/分栏/Git 模式按钮；
  - 非 Markdown 文件不可打开；
  - 不出现保存成功路径。
- Full 回归：现有 M14/M38/M52/M54 等用例保持通过。
- 构建检查：脚本扫描 Lite 产物中的禁用模块关键字。

## 8. 风险与处理

| 风险 | 处理 |
|---|---|
| 静态 import 导致裁剪无效 | 使用动态 import + bundle 扫描；必要时 stub alias。 |
| `SessionState.mode` 恢复出被裁剪模式 | 在 `modeSupported()` 统一回落。 |
| Lite 调用未注册 IPC 导致挂起 | preload 与 router 双层收口；写通道测试覆盖。 |
| 两个产物共用 `userData/settings.json` | 使用不同 `appId` 隔离；settings 新增字段走 `mergeSettings`。 |
| 文案缺失 | 复用现有 i18n key；新增英文表项。 |
| CSP 过紧影响 Markdown 本地图片 | 分阶段验证，先保持必要协议，再逐步收紧。 |
| 文件关联冲突 | Lite 只关联 `.md`/`.markdown`；Full 配置保持原样。 |

## 9. 已确认决策

用户于 2026-12-04 确认：

1. 按推荐方案实施：单代码库 + Vite 构建档位，不做 fork，不做运行时开关。
2. Lite 只保留渲染预览，不保留源码视图，也不提供 `source` 模式。
3. 非 Markdown 文件直接拒绝打开，不按纯文本显示。
4. 保留数学公式与代码高亮；关闭 Mermaid / PlantUML 图表渲染。
5. 不提供 HTML / PDF 导出，不加载 LaTeX / Tectonic。
6. Lite 使用独立产品名 `Panda Live Lite`；图标在实现阶段补充。

## 10. 确认后的第一刀

确认后第一阶段只做：

- `src/shared/product.ts`
- `vite.config.ts` / `vite.config.electron.ts` 参数化
- `package.json` 增加 `dev:lite` / `build:lite`
- `electron-builder.lite.json`
- 最小冒烟：Full build 与 Lite build 都能启动，Full 行为不变。

不会在这一阶段同时改编辑器、Git 或格式逻辑。

## 11. 实施结果

已完成 P1–P5，应用代码未 fork，两个档位共用同一代码库。

- 构建档位：`src/shared/product.ts`、`vite.config.ts`、`vite.config.electron.ts`、`package.json`、`electron-builder.lite.json`、`build/icon-lite.*`。
- Lite 渲染层：`App.tsx` 与 `document-manager.ts` 按档位收口；仅 `preview` 模式，强制只读，非 Markdown 拒绝打开。
- Lite 主进程：`electron/main.ts` 只注册必要处理器；`ipc/router.ts` 与 `preload.ts` 双层拦截写通道和禁用功能通道。
- Lite 产物裁剪：`src/app/lite-stubs.tsx` 替换 Git/WYSIWYG/PDF/Office/图表/源码编辑器/导出模块；数学公式与代码高亮保留真实实现。
- 测试：`product.test.ts`、`m55-lite-edition.spec.ts`，并保留 Full 档位既有回归。

验证结果：

- `npm run typecheck`、ESLint、`git diff --check` 通过。
- 完整单测 415 passed，1 skipped。
- Lite e2e M55：1 passed。
- Full 关键 e2e M14 / M38 / M42 / M52 / M54：18 passed。
- 体积：`dist-lite` 约 13 MB、`dist-electron-lite` 约 0.9 MB；Full 分别为约 28 MB、2.8 MB。
- `npm run package:lite` 成功生成 `release-lite/Panda Live Lite Setup 1.0.0.exe`（约 119 MB，含 Electron 运行时）。

说明：本环境清空 `dist` 时，系统回收站代理超时导致一次 Full 构建中断；改用等价的不清空输出目录构建完成验证，未修改源码构建配置。
