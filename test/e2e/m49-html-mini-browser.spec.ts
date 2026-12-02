import { _electron as electron, expect, test } from "@playwright/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const CWD = path.resolve(".");
const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** M49：HTML 预览解析本地相对资源，外链交系统浏览器且同源链接在 iframe 内导航，查找作用于 iframe 文档。 */
test("M49：HTML mini 浏览器资源、链接与查找", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m49-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m49-ud-"));
  const assetsDir = path.join(tempDir, "assets");
  await fs.mkdir(assetsDir);
  const htmlPath = path.join(tempDir, "index.html");
  await fs.writeFile(
    htmlPath,
    [
      "<!doctype html><html><head><meta charset='utf-8'><title>Portal</title>",
      "<link rel='stylesheet' href='assets/site.css'>",
      "<link rel='icon' href='assets/icon.png'></head><body>",
      "<h1 id='heading'>Hello Portal</h1>",
      "<img id='logo' src='assets/logo.png' alt='logo'>",
      "<div id='decor' class='decor'></div>",
      "<p id='target'>Findable phrase</p>",
      "<a id='local' href='child.html'>Local page</a>",
      "<a id='external' href='https://example.com/docs'>External</a>",
      "<a id='hash' href='#section'>Section</a>",
      "<div id='section' style='margin-top:1200px'>Section body</div>",
      "<script src='assets/site.js'></script></body></html>",
    ].join(""),
    "utf8",
  );
  await fs.writeFile(path.join(tempDir, "child.html"), "<!doctype html><h1 id='child'>Child page</h1>", "utf8");
  await fs.writeFile(
    path.join(assetsDir, "site.css"),
    [
      "body { background-color: rgb(1, 2, 3); }",
      ".decor { background-image: url('tile.png'); width: 4px; height: 4px; }",
    ].join(""),
    "utf8",
  );
  await fs.writeFile(path.join(assetsDir, "site.js"), "document.getElementById('heading').textContent = 'Hello from JS';", "utf8");
  for (const name of ["logo.png", "icon.png", "tile.png"]) {
    await fs.writeFile(path.join(assetsDir, name), Buffer.from(PNG_1PX, "base64"));
  }

  const app = await electron.launch({
    args: ["."],
    cwd: CWD,
    env: {
      ...process.env,
      PANDA_USER_DATA_DIR: userDataDir,
      PANDA_SKIP_QUIT_CONFIRM: "1",
    },
  });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, htmlPath);
    await page.locator(".app").waitFor();
    await page.keyboard.press("Control+O");
    await expect(page.locator(".tab-item.active .tab-name")).toHaveText("index.html");

    const inner = page.frameLocator(".html-preview-frame");
    await expect(inner.locator("#heading")).toHaveText("Hello from JS", { timeout: 15_000 });
    expect(
      await inner.locator("#logo").evaluate((el) => (el as HTMLImageElement).naturalWidth),
    ).toBe(1);
    // 本地样式表与背景图由浏览器按 HTTP 相对路径原生加载，无需改写为 data URL。
    expect(
      await inner.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor),
    ).toBe("rgb(1, 2, 3)");
    expect(
      await inner.locator("#decor").evaluate((el) => getComputedStyle(el).backgroundImage),
    ).toContain("tile.png");

    // 外链交给系统浏览器，应用内不导航。
    await app.evaluate(({ shell }) => {
      (globalThis as { opened?: string[] }).opened = [];
      shell.openExternal = async (url: string) => {
        const holder = globalThis as { opened?: string[] };
        (holder.opened ??= []).push(url);
      };
    });
    await inner.locator("#external").click();
    await expect
      .poll(() => app.evaluate(() => (globalThis as { opened?: string[] }).opened ?? []))
      .toEqual(["https://example.com/docs"]);
    await expect(page.locator(".tab-item")).toHaveCount(1);

    // 查找进入 iframe 文档本身，父文档 TreeWalker 无法穿透。
    await page.keyboard.press("Control+f");
    const search = page.locator(".preview-search-panel .search-input");
    await expect(search).toBeVisible();
    await search.fill("Findable");
    const count = page.locator(".preview-search-panel .search-count");
    await expect(count).toContainText("1 / 1");
    await expect(inner.locator("mark.panda-html-find-active")).toHaveCount(1);
    await search.fill("");

    // 同源相对链接由 iframe 原生导航，不开新标签（文档系统靠它做站内翻页）。
    await inner.locator("#local").click();
    await expect(page.locator(".tab-item")).toHaveCount(1);
    await expect(inner.locator("#child")).toHaveText("Child page");

    // 跳转后的目标页同样注入预览脚本，缩放工具栏继续生效。
    const toolbar = page.locator(".statusbar-zoom-slot .diagram-viewer-toolbar");
    await expect(toolbar).toBeVisible();
    const zoomInput = toolbar.locator(".diagram-zoom-input");
    await expect(zoomInput).toHaveValue("100");
    await toolbar.getByRole("button", { name: "放大" }).click();
    await expect(zoomInput).toHaveValue("110");
    const htmlZoom = (): Promise<string> =>
      inner.locator("html").evaluate((el) => (el as HTMLElement).style.zoom);
    await expect.poll(htmlZoom).toBe("1.1");

    // 鼠标缩放：跳转后的页面仍由注入脚本转发 Ctrl+滚轮手势。
    const frame = page.locator(".html-preview-frame");
    const box = await frame.boundingBox();
    if (!box) throw new Error("iframe has no bounding box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -120);
    await page.keyboard.up("Control");
    await expect(zoomInput).toHaveValue("120");
    await expect.poll(htmlZoom).toBe("1.2");
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
