import { _electron as electron, expect, test } from "@playwright/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const CWD = path.resolve(".");

/** M51：HTML 预览中嵌套 frame 的 Ctrl+滚轮缩放。 */
test("M51：HTML 嵌套 frame 内 Ctrl+滚轮缩放", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m51-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m51-ud-"));
  const htmlPath = path.join(tempDir, "index.html");
  await fs.writeFile(
    htmlPath,
    [
      "<!doctype html><html><head><meta charset='utf-8'><title>Frames</title></head>",
      "<body style='margin:0'>",
      "<iframe id='right' src='wide.html' style='width:100%;height:320px;border:0'></iframe>",
      "</body></html>",
    ].join(""),
    "utf8",
  );
  await fs.writeFile(
    path.join(tempDir, "wide.html"),
    [
      "<!doctype html><html><head><meta charset='utf-8'></head>",
      "<body style='margin:0'><div style='width:2000px;height:80px'>Wide content</div></body></html>",
    ].join(""),
    "utf8",
  );

  const app = await electron.launch({
    args: ["."],
    cwd: CWD,
    env: { ...process.env, PANDA_USER_DATA_DIR: userDataDir },
  });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, htmlPath);
    await page.locator(".app").waitFor();
    await page.keyboard.press("Control+O");
    await expect(page.locator(".tab-item.active .tab-name")).toHaveText("index.html");

    const right = page.frameLocator(".html-preview-frame").frameLocator("#right");
    await expect(right.locator("div")).toHaveText("Wide content", { timeout: 15_000 });

    const toolbar = page.locator(".statusbar-zoom-slot .diagram-viewer-toolbar");
    await expect(toolbar).toBeVisible();
    const zoomInput = toolbar.locator(".diagram-zoom-input");

    // 嵌套 frame 内的缩放手势逐级上送。
    await expect(zoomInput).toHaveValue("100");

    // Ctrl+滚轮：嵌套 frame 的手势逐级上送到应用窗口。
    const box = await page.locator(".html-preview-frame").boundingBox();
    if (!box) throw new Error("iframe has no bounding box");
    await page.mouse.move(box.x + box.width / 2, box.y + 60);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -120);
    await page.keyboard.up("Control");
    await expect(zoomInput).toHaveValue("110");
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
