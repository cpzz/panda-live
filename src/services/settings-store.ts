import { DEFAULT_SETTINGS, patchSettings, type Settings } from "../shared/settings";

/**
 * 渲染进程设置仓库：启动时从主进程加载，变更后立即应用 CSS 变量并广播。
 * 见 doc/design.md §15.2、§15.3。
 */
export class SettingsStore {
  private state: Settings = DEFAULT_SETTINGS;
  private readonly listeners = new Set<() => void>();
  private loaded = false;
  private lastSyncedTitlebarColor: string | null = null;

  readonly getState = (): Settings => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  async load(): Promise<Settings> {
    if (this.loaded) return this.state;
    try {
      this.state = await window.panda.settings.get();
    } catch {
      this.state = DEFAULT_SETTINGS;
    }
    this.loaded = true;
    this.apply();
    this.emit();
    return this.state;
  }

  async update(patch: unknown): Promise<Settings> {
    const merged = patchSettings(this.state, patch);
    try {
      this.state = await window.panda.settings.update(merged);
    } catch {
      // 写入失败时仍应用本地值，避免界面回退；下次启动会重新读取磁盘设置。
      this.state = merged;
    }
    this.apply();
    this.emit();
    return this.state;
  }

  private apply(): void {
    // Node 环境（单元测试）无 DOM，跳过 CSS 应用。
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const { theme, fontSize, markdownImageMaxWidth } = this.state.appearance;
    root.dataset["theme"] = theme;
    root.style.setProperty("--markdown-image-max-width", `${markdownImageMaxWidth}%`);
    // 「图表适配宽度」由缩放 hook 直接读取设置值，不再写入 CSS 分支。
    root.style.setProperty("--editor-font-size", `${fontSize}px`);
    root.style.setProperty("--prose-font-size", `${fontSize}px`);
    root.style.setProperty("--cm-tab-size", String(this.state.editor.tabSize));
    this.syncTitleBarColor(root);
  }

  /**
   * 主题颜色单一源在 base.css / glass.css。这里读取工具栏的实际计算色推送给主进程，
   * 让 Windows 系统标题栏与自绘工具栏同色；同一颜色只推送一次。
   */
  private syncTitleBarColor(root: HTMLElement): void {
    const color = getComputedStyle(root).getPropertyValue("--toolbar-bg").trim();
    if (!color || color === this.lastSyncedTitlebarColor) return;
    const setTitleBarColor = window.panda?.app?.setTitleBarColor;
    // 主进程不支持该通道（旧版 preload / 测试桩）时跳过，不影响渲染。
    if (typeof setTitleBarColor !== "function") return;
    this.lastSyncedTitlebarColor = color;
    void Promise.resolve(setTitleBarColor.call(window.panda.app, { color })).catch(() => {
      this.lastSyncedTitlebarColor = null;
    });
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

export const settingsStore = new SettingsStore();
