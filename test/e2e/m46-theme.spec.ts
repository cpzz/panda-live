import { _electron as electron, expect, test, type Locator } from "@playwright/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { selectThemedOption } from "./select";

const CWD = path.resolve(".");

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string): number => {
    const channels = color.match(/\d+/g)!.slice(0, 3).map((value) => Number(value) / 255);
    const linear = channels.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
  };
  const [high, low] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (high! + 0.05) / (low! + 0.05);
}

test("M46：基础主题与八套渐变磨砂主题可切换且样式隔离", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m46-theme-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m46-theme-ud-"));
  const filePath = path.join(tempDir, "theme.md");
  const secondFilePath = path.join(tempDir, "theme-2.md");
  await fs.writeFile(filePath, "# 主题切换\n\n正文\n", "utf8");
  await fs.writeFile(secondFilePath, "# 主题切换二\n\n正文\n", "utf8");

  const app = await electron.launch({
    args: ["."],
    cwd: CWD,
    env: { ...process.env, PANDA_USER_DATA_DIR: userDataDir },
  });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, targets) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: targets });
    }, [filePath, secondFilePath]);
    await page.locator(".app").waitFor();
    await page.keyboard.press("Control+O");
    await expect(page.locator(".tab-item")).toHaveCount(2);
    await expect(page.locator(".tab-item.active .tab-name")).toHaveText("theme-2.md");
    // 「全部标签」按钮常驻 Tab 栏最左侧，无需制造标签溢出。
    await expect(page.getByRole("button", { name: "全部标签" })).toBeVisible();

    // Escape must not reach an already-open search panel while confirmation is pending.
    await page.getByRole("button", { name: "源码", exact: true }).click();
    await page.keyboard.press("Control+f");
    const sourceSearch = page.locator(".source-search-panel");
    await expect(sourceSearch).toBeVisible();
    await page.getByRole("button", { name: "全部标签" }).click();
    await page.getByRole("menuitem", { name: "关闭全部" }).click();
    const searchConfirmation = page.getByRole("alertdialog");
    await expect(searchConfirmation).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(searchConfirmation).toHaveCount(0);
    await expect(sourceSearch).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sourceSearch).toHaveCount(0);

    await page.getByRole("button", { name: "设置", exact: true }).click();

    const dialog = page.getByRole("dialog", { name: "设置" });
    await expect(dialog).toBeVisible();
    const themeSelect = dialog.locator(".settings-row", { hasText: "主题" }).getByRole("combobox");
    const saveAndReopen = async (theme?: string): Promise<void> => {
      await dialog.getByRole("button", { name: "保存", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      if (theme) await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await expect(dialog).toBeVisible();
    };
    await themeSelect.click();
    await expect(page.locator(".themed-select-option")).toHaveCount(10);
    await expect(page.locator(".themed-select-group")).toHaveCount(2);
    await expect(page.locator(".themed-select-group").nth(0)).toHaveText("基础主题");
    await expect(page.locator(".themed-select-group").nth(1)).toHaveText("渐变磨砂");
    expect(await page.locator(".themed-select-option").evaluateAll((options) => options.map((option) => option.getAttribute("data-value")))).toEqual([
      "light",
      "dark",
      "glass",
      "glass-light-blue",
      "glass-forest",
      "glass-mint",
      "glass-amber",
      "glass-wheat",
      "glass-red",
      "glass-pink",
    ]);
    await page.keyboard.press("Escape");
    await expect(themeSelect).toHaveAttribute("data-value", "light");

    for (const theme of [
      "glass-pink",
      "glass-red",
      "glass-wheat",
      "glass-amber",
      "glass-mint",
      "glass-forest",
      "glass-light-blue",
      "glass",
      "dark",
      "light",
    ]) {
      await selectThemedOption(themeSelect, theme);
      await saveAndReopen(theme);
    }

    await selectThemedOption(themeSelect, "dark");
    await saveAndReopen("dark");
    await expect(page.locator(".toolbar")).toHaveCSS("background-color", "rgb(37, 37, 38)");
    expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe("dark");
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundImage))
      .toBe("none");

    await selectThemedOption(themeSelect, "glass");
    await saveAndReopen("glass");
    await expect(page.locator(".toolbar")).toHaveCSS("background-color", "rgb(17, 24, 39)");
    await expect(page.locator(".app")).toHaveCSS("color", "rgb(230, 237, 247)");
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundImage))
      .toContain("radial-gradient");
    await expect(page.locator(".sidebar")).toHaveCSS("background-color", "rgba(15, 23, 42, 0.66)");
    expect(await dialog.evaluate((element) => getComputedStyle(element).boxShadow)).not.toContain("rgba(255, 255, 255, 0.72)");

    await selectThemedOption(themeSelect, "glass-red");
    await saveAndReopen("glass-red");
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--warning-fg").trim())).toBe("#d29922");
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--select-chevron").trim())).toContain("%23cbd5e1");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
    });
    await themeSelect.click();
    const selectMenu = page.locator(".themed-select-menu");
    expect(await selectMenu.evaluate((element) => getComputedStyle(element).backdropFilter)).toBe("none");
    expect(await selectMenu.evaluate((element) => getComputedStyle(element).backgroundColor)).toMatch(/^rgb\(/);
    const reducedStyles = await page.evaluate(() => {
      const read = (selector: string) => {
        const style = getComputedStyle(document.querySelector(selector)!);
        return { backgroundColor: style.backgroundColor, backdropFilter: style.backdropFilter };
      };
      return {
        trigger: read(".settings-row .themed-select-trigger"),
        sidebarTabs: read(".sidebar-tabs"),
        modalBackdrop: read(".modal-backdrop"),
      };
    });
    expect(reducedStyles.trigger.backgroundColor).toMatch(/^rgb\(/);
    expect(reducedStyles.trigger.backdropFilter).toBe("none");
    expect(reducedStyles.sidebarTabs.backgroundColor).toMatch(/^rgb\(/);
    expect(reducedStyles.sidebarTabs.backdropFilter).toBe("none");
    expect(reducedStyles.modalBackdrop.backgroundColor).toBe("rgba(10, 12, 14, 0.72)");
    expect(reducedStyles.modalBackdrop.backdropFilter).toBe("none");
    await cdp.send("Emulation.setEmulatedMedia", { features: [] });
    await cdp.detach();
    await expect(page.locator(".themed-select-option.selected")).toHaveCSS("background-color", "rgb(251, 113, 133)");
    await expect(page.locator(".themed-select-option.selected")).toHaveCSS("color", "rgb(4, 17, 31)");
    await page.keyboard.press("Escape");

    // Escape must dismiss only the confirmation, not the Settings dialog underneath it.
    // The Settings modal covers the tab strip, so trigger both clicks via DOM.
    await page.evaluate(() => {
      document.querySelector<HTMLButtonElement>('button[aria-label="全部标签"]')?.click();
    });
    await page.evaluate(() => {
      document.querySelector<HTMLButtonElement>(".tab-menu-footer .tab-menu-action")?.click();
    });
    const nestedConfirmation = page.getByRole("alertdialog");
    await expect(nestedConfirmation).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(nestedConfirmation).toHaveCount(0);
    await expect(dialog).toBeVisible();

    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await page.getByRole("button", { name: "全部标签" }).click();
    await page.getByRole("menuitem", { name: "关闭全部" }).click();
    const confirmation = page.getByRole("alertdialog");
    await expect(confirmation).toBeVisible();
    expect(await confirmation.evaluate((element) => getComputedStyle(element).boxShadow)).not.toContain("rgba(255, 255, 255, 0.72)");
    const descriptionId = await confirmation.getAttribute("aria-describedby");
    expect(descriptionId).toBeTruthy();
    expect(await page.evaluate((id) => document.getElementById(id)?.textContent, descriptionId!)).not.toBe("");
    await page.keyboard.press("Control+W");
    await confirmation.getByRole("button", { name: "取消", exact: true }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "全部标签" })).toBeFocused();

    await page.getByRole("button", { name: "设置", exact: true }).click();
    for (const theme of ["glass-wheat", "glass-mint", "glass-light-blue"]) {
      await selectThemedOption(themeSelect, theme);
      const saveButton = dialog.getByRole("button", { name: "保存", exact: true });
      await saveAndReopen(theme);
      const diagramFit = dialog.locator(".settings-row", { hasText: "图表适配宽度" }).getByRole("checkbox");
      await diagramFit.click();
      await expect(saveButton).toBeEnabled();
      const restingColors = await saveButton.evaluate((element) => {
        const style = getComputedStyle(element);
        return { color: style.color, backgroundColor: style.backgroundColor };
      });
      expect(contrastRatio(restingColors.color, restingColors.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      await saveButton.hover();
      await expect(saveButton).toHaveCSS("color", "rgb(255, 255, 255)");
      const hoverColors = await saveButton.evaluate((element) => {
        const style = getComputedStyle(element);
        return { color: style.color, backgroundColor: style.backgroundColor };
      });
      expect(contrastRatio(hoverColors.color, hoverColors.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      await saveAndReopen();
    }
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    const activeMode = page.locator(".mode-button.active").first();
    await activeMode.hover();
    await expect(activeMode).toHaveCSS("background-color", "rgb(2, 132, 199)");
    await expect(activeMode).toHaveCSS("color", "rgb(4, 17, 31)");

    await page.getByRole("button", { name: "设置", exact: true }).click();
    await selectThemedOption(themeSelect, "light");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe("light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(page.locator(".toolbar")).toHaveCSS("background-color", "rgb(248, 248, 248)");
    await expect(page.locator(".sidebar")).toHaveCSS("background-color", "rgb(248, 248, 248)");
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundImage))
      .toBe("none");
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});

test("M46：磨砂主题模式条气泡显示在编辑器内容之上", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m46-tooltip-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m46-tooltip-ud-"));
  const filePath = path.join(tempDir, "tooltip.md");
  await fs.writeFile(filePath, "# 气泡\n\n正文\n", "utf8");

  const app = await electron.launch({
    args: ["."],
    cwd: CWD,
    env: { ...process.env, PANDA_USER_DATA_DIR: userDataDir },
  });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, filePath);
    await page.locator(".app").waitFor();
    await page.keyboard.press("Control+O");
    await expect(page.locator(".markdown-body h1")).toHaveText("气泡");
    await page.getByRole("button", { name: "所见即所得", exact: true }).click();
    await expect(page.locator(".prose-editor")).toBeVisible();

    await page.getByRole("button", { name: "设置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "设置" });
    const themeSelect = dialog.locator(".settings-row", { hasText: "主题" }).getByRole("combobox");
    await selectThemedOption(themeSelect, "glass");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "glass");

    const tabstrip = page.locator(".tabstrip");
    await expect(tabstrip).toHaveCSS("position", "relative");
    await expect(tabstrip).toHaveCSS("z-index", "14");
    const modeBar = page.locator(".tabstrip-modes");
    await expect(modeBar).toHaveCSS("position", "relative");
    await expect(modeBar).toHaveCSS("z-index", "13");

    // Pseudo-elements ignore pointer events by default; enable them to verify paint order.
    await page.addStyleTag({ content: "[data-tip]:hover::after, [data-tip]:focus-visible::after { pointer-events: auto !important; }" });
    const expectTooltip = async (button: Locator, text: string): Promise<void> => {
      await button.hover();
      await expect.poll(() => button.evaluate((element) => getComputedStyle(element, "::after").opacity)).toBe("1");
      expect(await button.evaluate((element) => getComputedStyle(element, "::after").content)).toBe(JSON.stringify(text));
      expect(await button.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return document.elementFromPoint(rect.left + rect.width / 2, rect.bottom + 12) === element;
      })).toBe(true);
    };

    await expectTooltip(page.locator('.block-toolbar-button[data-tip^="粗体"]'), "粗体 (Ctrl+B)");
    await expectTooltip(page.getByRole("button", { name: "预览", exact: true }), "预览");
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
