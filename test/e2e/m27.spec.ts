import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { selectThemedOption } from "./select";

const CWD = path.resolve(".");

async function prepareUserData(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m27-ud-"));
  await fs.writeFile(
    path.join(dir, "settings.json"),
    `${JSON.stringify({ schemaVersion: 1, editor: { autoSave: false } }, null, 2)}\n`,
    "utf8",
  );
  return dir;
}

async function launch(userDataDir: string): Promise<ElectronApplication> {
  return electron.launch({
    args: ["."],
    cwd: CWD,
    env: { ...process.env, PANDA_USER_DATA_DIR: userDataDir },
  });
}

test("M27：界面语言可在设置中于中英文之间切换", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m27-file-"));
  const userDataDir = await prepareUserData();
  const filePath = path.join(tempDir, "locale.md");
  await fs.writeFile(filePath, "# 语言切换\n\n正文\n", "utf8");

  const app = await launch(userDataDir);
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, filePath);
    await page.locator(".app").waitFor();
    await page.keyboard.press("Control+O");
    await expect(page.locator(".tab-name")).toHaveText("locale.md");

    // 默认中文：工具栏为中文按钮。
    await expect(page.getByRole("button", { name: "源码", exact: true })).toBeVisible();

    // 通过设置对话框切换到英文。
    await page.getByRole("button", { name: "设置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "设置" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "外观", exact: true })).toBeVisible();
    await selectThemedOption(
      dialog.locator(".settings-row", { hasText: "界面语言" }).getByRole("combobox"),
      "en",
    );
    await dialog.getByRole("button", { name: "保存", exact: true }).click();

    await expect(page.getByRole("button", { name: "Source", exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole("button", { name: "New File", exact: true })).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);

    // Reopen Settings to switch the language back to Chinese.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const dialogEn = page.getByRole("dialog", { name: "Settings" });
    await expect(dialogEn).toBeVisible();
    await expect(dialogEn.getByRole("heading", { name: "Appearance", exact: true })).toBeVisible();
    await expect(dialogEn.getByLabel("Markdown image max width")).toHaveValue("50");
    await selectThemedOption(
      dialogEn.locator(".settings-row", { hasText: "Interface language" }).getByRole("combobox"),
      "zh",
    );
    await dialogEn.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);

    await expect(page.getByRole("button", { name: "源码", exact: true })).toBeVisible({
      timeout: 20_000,
    });
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
