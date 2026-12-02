/**
 * 用户设置。见 doc/design.md §15.3。
 * 本版本覆盖外观、编辑、数学、图表、LaTeX、改动对比与隐私分组；未知分组在读取时保留，避免升级后丢数据。
 */
/** 保存时的换行符策略；`preserve` 沿用文件已有换行。 */
export type SaveEol = "preserve" | "lf" | "crlf";

/** 界面语言：中文、英文，或跟随系统。 */
export type LanguagePreference = "system" | "zh" | "en";

export const GLASS_THEMES = [
  "glass",
  "glass-light-blue",
  "glass-forest",
  "glass-mint",
  "glass-amber",
  "glass-wheat",
  "glass-red",
  "glass-pink",
] as const;

export type GlassTheme = (typeof GLASS_THEMES)[number];
export type ThemePreference = "light" | "dark" | GlassTheme;

export const GLASS_THEME_LABELS: Record<GlassTheme, string> = {
  glass: "深海蓝",
  "glass-light-blue": "浅蓝晨雾",
  "glass-forest": "森林深绿",
  "glass-mint": "薄荷浅绿",
  "glass-amber": "深琥珀",
  "glass-wheat": "浅麦黄",
  "glass-red": "绯红",
  "glass-pink": "樱粉",
};

export const GLASS_TOOLBAR_COLORS: Record<GlassTheme, string> = {
  glass: "#111827",
  "glass-light-blue": "#edf5ff",
  "glass-forest": "#0d211a",
  "glass-mint": "#edf9f4",
  "glass-amber": "#241a0d",
  "glass-wheat": "#fdf8eb",
  "glass-red": "#2a1016",
  "glass-pink": "#2a1226",
};

const LIGHT_GLASS_THEMES: readonly GlassTheme[] = ["glass-light-blue", "glass-mint", "glass-wheat"];

export function isGlassTheme(value: string): value is GlassTheme {
  return (GLASS_THEMES as readonly string[]).includes(value);
}

export function themeUsesDarkColors(theme: ThemePreference): boolean {
  return theme === "dark" || (isGlassTheme(theme) && !LIGHT_GLASS_THEMES.includes(theme));
}

/** 拉取策略：遵循 Git 配置（git pull），或改用变基（git pull --rebase）。 */
export type GitPullStrategy = "config" | "rebase";

/** 仓库状态自动刷新时机；`60s` / `300s` 仍在窗口聚焦时刷新。 */
export type GitAutoRefresh = "off" | "focus" | "60s" | "300s";

export interface Settings {
  schemaVersion: number;
  appearance: {
    theme: ThemePreference;
    /** 编辑器正文字号（px） */
    fontSize: number;
    /**
     * 图表适配宽度：勾选时打开图片类文件预览/放大查看窗口自动适配面板宽度（工具栏按钮可重新适配）；
     * 取消后按自然宽度显示。不影响 Markdown 内嵌图片/图表的正文宽度。
     */
    diagramFitWidth: boolean;
    /** Markdown 预览/分栏/所见即所得中内嵌图片与 PlantUML/Mermaid 渲染 SVG 的最大宽度（内容区百分比）。 */
    markdownImageMaxWidth: number;
    /** 界面语言；默认中文，可切换英文或跟随系统。 */
    language: LanguagePreference;
  };
  editor: {
    /** 有路径的文档在停止输入后自动写盘。 */
    autoSave: boolean;
    /** 自动保存延迟（秒）：停止输入后等待写盘的时间，范围 5–30。 */
    autoSaveDelay: number;
    tabSize: number;
    /** Tab 键输出空格（true）或硬制表符（false）。 */
    insertSpaces: boolean;
    showLineNumbers: boolean;
    /** 保存时的换行符；`preserve` 沿用文件已有换行。 */
    eol: SaveEol;
    /** 粘贴纯文本时按 Markdown 解析（关闭时按纯文本插入）。 */
    pasteAsMarkdown: boolean;
  };
  math: {
    /** KaTeX 宏定义，每行一条 `\命令 = 定义`；空行与 `%` 注释行忽略。 */
    macros: string;
    /** `$…$` 单美元内联公式；关闭后仅识别 `$$…$$` 与 `\(…\)`。 */
    singleDollar: boolean;
  };
  diagram: {
    /** 内存 SVG 缓存条目上限（10–1000）。 */
    memoryCacheLimit: number;
  };
  latex: {
    /** TeX 引擎命令；为空时按 Tectonic → latexmk → xelatex 自动探测。 */
    engineCommand: string;
    /** 编译超时（秒）；Tectonic 首次编译自动放宽到至少 600 s。 */
    timeoutSeconds: number;
  };
  diff: {
    /** 新打开的文档默认显示与 Git 基线的差异。见 doc/design.md §21.11。 */
    defaultOn: boolean;
    /** 新打开文档的默认对比基线。 */
    defaultBase: "head" | "index" | "lastSave";
  };
  git: {
    /**
     * Git 命令。默认 `git`；找不到时可填绝对路径或 `wsl git` / `wsl -d Ubuntu git`。
     * 见 doc/design.md §21.3。
     */
    command: string;
    /**
     * 默认拉取方式，决定拉取确认窗口里「拉取方式」的初值（窗口内可改，不改设置）。
     * `config` 执行裸 `git pull`（遵循用户 Git 配置），`rebase` 执行 `git pull --rebase`。
     */
    pullStrategy: GitPullStrategy;
    /** pull / push 的超时（秒）。 */
    networkTimeoutSeconds: number;
    /** 仓库状态自动刷新时机。 */
    autoRefresh: GitAutoRefresh;
    /** 提交历史每页条数。 */
    historyPageSize: number;
  };
  privacy: {
    logLevel: "error" | "warn" | "info" | "debug";
  };
  [key: string]: unknown;
}

export const SETTINGS_SCHEMA_VERSION = 1;

export const DEFAULT_SETTINGS: Settings = {
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  appearance: { theme: "light", fontSize: 15, diagramFitWidth: true, markdownImageMaxWidth: 50, language: "zh" },
  editor: {
    autoSave: true,
    autoSaveDelay: 10,
    tabSize: 2,
    insertSpaces: true,
    showLineNumbers: true,
    eol: "preserve",
    pasteAsMarkdown: false,
  },
  math: {
    // KaTeX 内置已支持 \Pr，这里作为默认示例展示宏写法（design.md §9.2）。
    macros: "\\Pr = \\operatorname{Pr}",
    singleDollar: true,
  },
  diagram: { memoryCacheLimit: 100 },
  latex: { engineCommand: "", timeoutSeconds: 60 },
  diff: { defaultOn: false, defaultBase: "head" },
  git: {
    command: "git",
    pullStrategy: "rebase",
    networkTimeoutSeconds: 120,
    autoRefresh: "focus",
    historyPageSize: 50,
  },
  privacy: { logLevel: "info" },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function pickNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

/**
 * 把磁盘上的设置与默认值合并：逐字段校正类型与范围，未知字段原样保留。
 * 版本号仅用于迁移，当前版本无迁移项。见 doc/design.md §15.3。
 */
export function mergeSettings(raw: unknown): Settings {
  const source = isRecord(raw) ? raw : {};
  const appearance = isRecord(source.appearance) ? source.appearance : {};
  const editor = isRecord(source.editor) ? source.editor : {};
  const math = isRecord(source.math) ? source.math : {};
  const diagram = isRecord(source.diagram) ? source.diagram : {};
  const latex = isRecord(source.latex) ? source.latex : {};
  const diff = isRecord(source.diff) ? source.diff : {};
  const git = isRecord(source.git) ? source.git : {};
  const privacy = isRecord(source.privacy) ? source.privacy : {};

  return {
    ...source,
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    appearance: (() => {
      const rest = { ...appearance };
      // 内容宽度（lineWidth / lineWidthUnit）已移除：正文固定占满面板宽度。
      delete rest.lineWidth;
      delete rest.lineWidthUnit;
      return {
        ...rest,
        theme: pickEnum(appearance.theme, ["light", "dark", ...GLASS_THEMES] as const, "light"),
        fontSize: pickNumber(appearance.fontSize, DEFAULT_SETTINGS.appearance.fontSize, 12, 28),
        diagramFitWidth:
          typeof appearance.diagramFitWidth === "boolean"
            ? appearance.diagramFitWidth
            : DEFAULT_SETTINGS.appearance.diagramFitWidth,
        markdownImageMaxWidth: pickNumber(
          appearance.markdownImageMaxWidth,
          DEFAULT_SETTINGS.appearance.markdownImageMaxWidth,
          30,
          100,
        ),
        language: pickEnum(
          appearance.language,
          ["system", "zh", "en"] as const,
          DEFAULT_SETTINGS.appearance.language,
        ),
      };
    })(),
    editor: {
      ...editor,
      autoSave: typeof editor.autoSave === "boolean" ? editor.autoSave : DEFAULT_SETTINGS.editor.autoSave,
      autoSaveDelay: pickNumber(
        editor.autoSaveDelay,
        DEFAULT_SETTINGS.editor.autoSaveDelay,
        5,
        30,
      ),
      tabSize: pickNumber(editor.tabSize, DEFAULT_SETTINGS.editor.tabSize, 1, 8),
      insertSpaces:
        typeof editor.insertSpaces === "boolean"
          ? editor.insertSpaces
          : DEFAULT_SETTINGS.editor.insertSpaces,
      showLineNumbers:
        typeof editor.showLineNumbers === "boolean"
          ? editor.showLineNumbers
          : DEFAULT_SETTINGS.editor.showLineNumbers,
      eol: pickEnum(editor.eol, ["preserve", "lf", "crlf"] as const, "preserve"),
      pasteAsMarkdown:
        typeof editor.pasteAsMarkdown === "boolean"
          ? editor.pasteAsMarkdown
          : DEFAULT_SETTINGS.editor.pasteAsMarkdown,
    },
    math: {
      ...math,
      macros:
        typeof math.macros === "string"
          ? math.macros.slice(0, 8_000)
          : DEFAULT_SETTINGS.math.macros,
      singleDollar:
        typeof math.singleDollar === "boolean"
          ? math.singleDollar
          : DEFAULT_SETTINGS.math.singleDollar,
    },
    diagram: (() => {
      const rest = { ...diagram };
      // 主题覆盖字段已废弃：图表主题永远跟随应用主题。
      delete rest.theme;
      return {
        ...rest,
        memoryCacheLimit: pickNumber(
          diagram.memoryCacheLimit,
          DEFAULT_SETTINGS.diagram.memoryCacheLimit,
          10,
          1000,
        ),
      };
    })(),
    latex: {
      ...latex,
      engineCommand:
        typeof latex.engineCommand === "string" && latex.engineCommand.trim().length > 0
          ? latex.engineCommand.trim().slice(0, 260)
          : "",
      timeoutSeconds: pickNumber(latex.timeoutSeconds, DEFAULT_SETTINGS.latex.timeoutSeconds, 10, 1800),
    },
    diff: {
      ...diff,
      defaultOn:
        typeof diff.defaultOn === "boolean" ? diff.defaultOn : DEFAULT_SETTINGS.diff.defaultOn,
      defaultBase: pickEnum(
        diff.defaultBase,
        ["head", "index", "lastSave"] as const,
        DEFAULT_SETTINGS.diff.defaultBase,
      ),
    },
    git: {
      ...git,
      command:
        typeof git.command === "string" && git.command.trim().length > 0
          ? git.command.trim().slice(0, 260)
          : DEFAULT_SETTINGS.git.command,
      pullStrategy: pickEnum(
        git.pullStrategy,
        ["config", "rebase"] as const,
        DEFAULT_SETTINGS.git.pullStrategy,
      ),
      networkTimeoutSeconds: pickNumber(
        git.networkTimeoutSeconds,
        DEFAULT_SETTINGS.git.networkTimeoutSeconds,
        30,
        600,
      ),
      autoRefresh: pickEnum(
        git.autoRefresh,
        ["off", "focus", "60s", "300s"] as const,
        DEFAULT_SETTINGS.git.autoRefresh,
      ),
      // 只允许预设档位，避免历史分页出现异常页大小。
      historyPageSize:
        git.historyPageSize === 100 || git.historyPageSize === 200
          ? git.historyPageSize
          : DEFAULT_SETTINGS.git.historyPageSize,
    },
    privacy: {
      ...privacy,
      logLevel: pickEnum(privacy.logLevel, ["error", "warn", "info", "debug"] as const, "info"),
    },
  };
}

/** 深度合并一组设置补丁；用于设置对话框只提交修改过的分组。 */
export function patchSettings(base: Settings, patch: unknown): Settings {
  if (!isRecord(patch)) return mergeSettings(base);
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const current = base[key];
    merged[key] = isRecord(value) && isRecord(current) ? { ...current, ...value } : value;
  }
  return mergeSettings(merged);
}
