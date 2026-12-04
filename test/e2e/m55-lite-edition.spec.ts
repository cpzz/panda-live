import { _electron as electron, expect, test } from "@playwright/test";
import { existsSync } from "node:fs";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const CWD = path.resolve(".");
const LITE_MAIN = path.resolve("dist-electron-lite/main.js");

/** M55：Lite 档位只提供 Markdown 只读预览。 */
test.skip(!existsSync(LITE_MAIN), "Lite build is not available");

test("M55：Lite 仅提供 Markdown 只读预览", async () => {
  test.setTimeout(180_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-lite-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-lite-ud-"));
  const markdown = path.join(tempDir, "readme.md");
  const textFile = path.join(tempDir, "notes.txt");
  const content = [
    "# Lite Title",
    "",
    "$$x^2 + y^2 = z^2$$",
    "",
    "```mermaid",
    "graph TD",
    "  A --> B",
    "```",
    "",
  ].join("\n");
  await fs.writeFile(markdown, content, "utf8");
  await fs.writeFile(textFile, "plain text\n", "utf8");

  const app = await electron.launch({
    args: [LITE_MAIN],
    cwd: CWD,
    env: { ...process.env, PANDA_USER_DATA_DIR: userDataDir },
  });

  try {
    const page = await app.firstWindow();
    await page.locator(".app").waitFor({ timeout: 20_000 });
    await expect(page.locator(".brand-name")).toHaveText("Panda Live Lite");
    await expect(page).toHaveTitle("Panda Live Lite");
    await expect(page.locator(".empty-state")).toContainText("打开一个 Markdown 文件开始阅读");
    const shortcutHints = (await page.locator(".welcome-shortcut").allInnerTexts()).join("\n");
    expect(shortcutHints).not.toContain("Ctrl+S");

    const openFile = async (filePath: string): Promise<void> => {
      await app.evaluate(({ dialog }, target) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
      }, filePath);
      await page.keyboard.press("Control+O");
    };

    await openFile(markdown);
    await expect(page.locator(".tab-name", { hasText: /^readme\.md$/ })).toBeVisible();
    await expect(page.locator(".mode-button")).toHaveCount(1);
    await expect(page.locator(".mode-button")).toHaveAttribute("aria-label", "预览");
    await expect(page.locator(".cm-content")).toHaveCount(0);
    await expect(page.locator(".prose-editor")).toHaveCount(0);
    await expect(page.locator(".git-pane")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Git", exact: true })).toHaveCount(0);
    await expect(page.locator(".statusbar")).toContainText("只读");

    await page.getByRole("button", { name: "设置", exact: true }).click();
    await expect(page.locator(".settings-modal")).toBeVisible();
    await expect(page.locator(".settings-nav-item")).toHaveCount(4);
    const navTitles = (await page.locator(".settings-nav-item").allInnerTexts()).map((value) => value.trim());
    expect(navTitles).toEqual(["外观", "数学", "隐私", "关于"]);
    await expect(page.locator(".settings-pane")).not.toContainText("图表适配宽度");
    await page.keyboard.press("Escape");
    await expect(page.locator(".settings-modal")).toHaveCount(0);

    await expect(page.locator("h1")).toContainText("Lite Title");
    await expect(page.locator(".katex")).toHaveCount(1);
    await expect(page.locator("pre > code")).toContainText("graph TD");

    await page.keyboard.press("Control+S");
    expect(await fs.readFile(markdown, "utf8")).toBe(content);

    await openFile(textFile);
    await expect(page.locator(".toast", { hasText: /不支持的文件格式：notes\.txt/ })).toBeVisible();
    await expect(page.locator(".tab-name", { hasText: /^notes\.txt$/ })).toHaveCount(0);
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
