import { _electron as electron, expect, test } from "@playwright/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const CWD = path.resolve(".");

/** M54：无后缀文件按首行 shebang 判定内置格式。 */
test("M54：无后缀文件按 shebang 设置格式", async () => {
  test.setTimeout(180_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-shebang-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-shebang-ud-"));
  await fs.writeFile(path.join(tempDir, "runner"), "#!/usr/bin/env python3\nprint('ok')\n", "utf8");
  await fs.writeFile(path.join(tempDir, "bootstrap"), "#!/bin/bash\necho ok\n", "utf8");
  await fs.writeFile(path.join(tempDir, "plain"), "just text\n", "utf8");

  const app = await electron.launch({
    args: ["."],
    cwd: CWD,
    env: { ...process.env, PANDA_USER_DATA_DIR: userDataDir },
  });
  try {
    const page = await app.firstWindow();
    await page.locator(".app").waitFor();

    const openFile = async (name: string): Promise<void> => {
      await app.evaluate(({ dialog }, target) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
      }, path.join(tempDir, name));
      await page.keyboard.press("Control+O");
      await expect(page.locator(".tab-name", { hasText: new RegExp(`^${name}$`) })).toBeVisible();
    };

    await openFile("runner");
    await expect(page.locator(".cm-content")).toContainText("#!/usr/bin/env python3");
    let icon = page.locator(".tab").filter({ has: page.locator(".tab-name", { hasText: /^runner$/ }) }).locator(".tab-icon.tab-file-icon");
    await expect(icon.locator('path[d="m10 13-2 2 2 2"]')).toHaveCount(1);

    await openFile("bootstrap");
    icon = page
      .locator(".tab")
      .filter({ has: page.locator(".tab-name", { hasText: /^bootstrap$/ }) })
      .locator(".tab-icon.tab-file-icon");
    await expect(icon.locator('path[d="m8.5 13 2.5 2-2.5 2"]')).toHaveCount(1);

    await openFile("plain");
    icon = page
      .locator(".tab")
      .filter({ has: page.locator(".tab-name", { hasText: /^plain$/ }) })
      .locator(".tab-icon.tab-file-icon");
    await expect(icon.locator('path[d="M9 13h6"]')).toHaveCount(1);
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
