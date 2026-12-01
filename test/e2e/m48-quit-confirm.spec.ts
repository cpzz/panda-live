import { _electron as electron, expect, test } from "@playwright/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const CWD = path.resolve(".");

/** M48：正常关闭应用前弹出应用内确认框，取消保持运行，退出才结束进程。 */
test("M48：关闭应用显示确认窗口", async () => {
  test.setTimeout(120_000);
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m48-quit-"));
  const app = await electron.launch({
    args: ["."],
    cwd: CWD,
    env: {
      ...process.env,
      PANDA_USER_DATA_DIR: userDataDir,
      // 覆盖 playwright.config.ts 的全局跳过值，真正验证确认流程。
      PANDA_SKIP_QUIT_CONFIRM: "",
    },
  });
  try {
    const page = await app.firstWindow();
    await page.locator(".app").waitFor();
    const dialog = page.getByRole("alertdialog", { name: "退出应用" });
    const requestClose = async (): Promise<void> => {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
    };

    await requestClose();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("确定退出应用吗？");
    const cancel = dialog.getByRole("button", { name: "取消", exact: true });
    await expect(cancel).toHaveAttribute("data-default", "true");
    await cancel.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".app")).toBeVisible();

    await requestClose();
    await expect(dialog).toBeVisible();
    const closed = app.waitForEvent("close");
    await dialog.getByRole("button", { name: "退出", exact: true }).click();
    await closed;
  } finally {
    await app.close().catch(() => undefined);
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});

/** M48：菜单「退出」与窗口按钮走同一确认逻辑。 */
test("M48：菜单退出显示确认窗口", async () => {
  test.setTimeout(120_000);
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m48-menu-"));
  const app = await electron.launch({
    args: ["."],
    cwd: CWD,
    env: {
      ...process.env,
      PANDA_USER_DATA_DIR: userDataDir,
      PANDA_SKIP_QUIT_CONFIRM: "",
    },
  });
  try {
    const page = await app.firstWindow();
    await page.locator(".app").waitFor();
    const dialog = page.getByRole("alertdialog", { name: "退出应用" });
    const requestQuit = async (): Promise<void> => {
      await app.evaluate(({ app: electronApp }) => electronApp.quit());
    };

    await requestQuit();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".app")).toBeVisible();

    await requestQuit();
    await expect(dialog).toBeVisible();
    const closed = app.waitForEvent("close");
    await dialog.getByRole("button", { name: "退出", exact: true }).click();
    await closed;
  } finally {
    await app.close().catch(() => undefined);
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
