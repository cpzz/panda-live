import { _electron as electron, expect, test } from "@playwright/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const CWD = path.resolve(".");

/** 构造带正确 xref 的最小 PDF，供 PDF.js 解析。 */
function buildSamplePdf(pageCount = 1): Buffer {
  const fontId = 3 + pageCount * 2;
  const pageRefs = Array.from({ length: pageCount }, (_, index) => `${3 + index * 2} 0 R`);
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    `<</Type/Pages/Kids[${pageRefs.join(" ")}]/Count ${pageCount}>>`,
  ];
  for (let index = 0; index < pageCount; index += 1) {
    const pageId = 3 + index * 2;
    const contentId = pageId + 1;
    const stream = `BT /F1 24 Tf 20 40 Td (Hello Panda ${index + 1}) Tj ET`;
    objects.push(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents ${contentId} 0 R/Resources<</Font<</F1 ${fontId} 0 R>>>>>>`,
    );
    objects.push(`<</Length ${stream.length}>>\nstream\n${stream}\nendstream`);
  }
  objects.push("<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>");
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, "latin1"));
    body += `${index + 1} 0 obj${object}endobj\n`;
  });
  const xrefStart = Buffer.byteLength(body, "latin1");
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    xref += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  body += `${xref}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

test("M32：打开 PDF 文档显示只读预览", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m32-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m32-ud-"));
  const filePath = path.join(tempDir, "sample.pdf");
  await fs.writeFile(filePath, buildSamplePdf());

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
    await expect(page.locator(".tab-name")).toHaveText("sample.pdf");

    // PDF 面板可见，页面槽位与 canvas 渲染完成（首次加载需拉起 pdfjs chunk 与 worker）。
    const viewer = page.locator(".pdf-viewer");
    await expect(viewer).toBeVisible({ timeout: 30_000 });
    await expect(viewer.locator(".pdf-page")).toHaveCount(1, { timeout: 30_000 });
    await expect(viewer.locator("canvas")).toBeVisible({ timeout: 30_000 });

    // 只读 PDF：没有可切换的文本模式，顶部模式条整体隐藏。
    await expect(page.locator(".tabstrip-modes")).toHaveCount(0);
    await expect(page.locator(".statusbar")).toContainText("PDF");
    await expect(page.locator(".statusbar")).toContainText("只读");

    // 缩放控件与图表预览一致（输入框、滑块、±、默认显示/页宽显示），并已 portal 到状态栏。
    const zoomControls = page.locator(".pdf-zoom-controls");
    await expect(zoomControls).toBeVisible();
    await expect(zoomControls.locator(".diagram-zoom-input")).toHaveValue("100");
    await expect(zoomControls.locator(".diagram-zoom-range")).toBeVisible();
    const defaultView = zoomControls.getByRole("button", { name: "默认显示", exact: true });
    const fitWidth = zoomControls.getByRole("button", { name: "页宽显示" });
    await expect(defaultView).toBeVisible();
    await expect(fitWidth).toBeVisible();
    // 新打开的页面：默认显示已生效，按钮禁用；页宽显示可用。
    await expect(defaultView).toBeDisabled();
    await expect(fitWidth).toBeEnabled();
    // 转 Markdown 按钮暂不展示。
    await expect(page.getByRole("button", { name: "转 Markdown" })).toBeHidden();
    // 缩放快捷键：Ctrl+= 放大到 110%，Ctrl+0 复位到 100%。
    const zoomInput = zoomControls.locator(".diagram-zoom-input");
    await page.keyboard.press("Control+=");
    await expect(zoomInput).toHaveValue("110");
    await expect(defaultView).toBeEnabled();
    await expect(fitWidth).toBeEnabled();
    await page.keyboard.press("Control+0");
    await expect(zoomInput).toHaveValue("100");
    await expect(defaultView).toBeDisabled();
    await expect(fitWidth).toBeEnabled();
    // 页宽显示：页面恰好铺满视口，不应产生横向滚动条。
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1400, 800));
    await expect.poll(() => viewer.evaluate((el) => el.clientWidth)).toBeGreaterThan(900);
    await fitWidth.click();
    await expect(fitWidth).toBeDisabled();
    await expect(defaultView).toBeEnabled();
    await expect
      .poll(() =>
        page.locator(".pdf-viewer").evaluate((el) => el.scrollWidth <= el.clientWidth),
      )
      .toBe(true);
    const fittedZoom = await zoomInput.inputValue();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1000, 700));
    await expect.poll(() => zoomInput.inputValue()).not.toBe(fittedZoom);
    await expect(fitWidth).toBeDisabled();
    await expect
      .poll(() =>
        page.locator(".pdf-viewer").evaluate((el) => el.scrollWidth <= el.clientWidth),
      )
      .toBe(true);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1160, 700));
    await expect
      .poll(() =>
        page.locator(".pdf-viewer").evaluate((el) => el.scrollWidth <= el.clientWidth),
      )
      .toBe(true);
    // 页码控件位于状态栏，在缩放控件组之前，并以 | 分隔。
    const pageJump = page.locator(".statusbar .pdf-page-jump");
    await expect(pageJump).toBeVisible();
    await expect(pageJump).toContainText("/ 1 页");
    await expect(page.locator(".statusbar .pdf-zoom-controls")).toBeVisible();
    const pageJumpBox = await pageJump.boundingBox();
    const zoomBox = await page.locator(".statusbar .pdf-zoom-controls").boundingBox();
    expect(pageJumpBox).not.toBeNull();
    expect(zoomBox).not.toBeNull();
    expect(pageJumpBox!.x + pageJumpBox!.width).toBeLessThan(zoomBox!.x);
    const divider = page.locator(".statusbar-zoom-slot .statusbar-divider:not([hidden])");
    await expect(divider).toBeVisible();
    const dividerBox = await divider.boundingBox();
    expect(dividerBox).not.toBeNull();
    expect(dividerBox!.x).toBeGreaterThanOrEqual(pageJumpBox!.x + pageJumpBox!.width - 1);
    expect(dividerBox!.x).toBeLessThanOrEqual(zoomBox!.x + 1);
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});

test("M32b：PDF 预览放大到超过页宽后页面仍随缩放增大", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m32b-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m32b-ud-"));
  const filePath = path.join(tempDir, "sample.pdf");
  await fs.writeFile(filePath, buildSamplePdf());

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
    await expect(page.locator(".tab-name")).toHaveText("sample.pdf");

    const viewer = page.locator(".pdf-viewer");
    const pageEl = viewer.locator(".pdf-page");
    await expect(pageEl).toHaveCount(1, { timeout: 30_000 });
    await expect(viewer.locator("canvas")).toBeVisible({ timeout: 30_000 });

    // 100% 时页面视觉宽 = 基准页宽（min(视口可用宽, 820)）。
    await expect.poll(async () => (await pageEl.boundingBox())?.width ?? 0).toBeGreaterThan(0);
    const widthAt100 = (await pageEl.boundingBox())!.width;

    // 放大到 200%：视觉宽应随之约翻倍，而不是被视口可用宽封顶后不再变化。
    const zoomInput = page.locator(".pdf-zoom-controls .diagram-zoom-input");
    await zoomInput.fill("200");
    await zoomInput.press("Enter");
    await expect(zoomInput).toHaveValue("200");

    await expect
      .poll(async () => (await pageEl.boundingBox())?.width ?? 0)
      .toBeGreaterThan(widthAt100 * 1.5);
    const widthAt200 = (await pageEl.boundingBox())!.width;

    const ratio = widthAt200 / widthAt100;
    expect(ratio).toBeGreaterThan(1.8);
    expect(ratio).toBeLessThan(2.2);

    // 超过页宽后出现横向滚动，证明缩放真实生效（旧实现会卡在视口宽不滚动）。
    await expect
      .poll(() => viewer.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeGreaterThan(1);
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});

test("M32c：PDF 页码上下键即时跳页且输入宽度稳定", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m32c-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m32c-ud-"));
  const filePath = path.join(tempDir, "sample.pdf");
  await fs.writeFile(filePath, buildSamplePdf(12));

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
    await expect(page.locator(".tab-name")).toHaveText("sample.pdf");

    const viewer = page.locator(".pdf-viewer");
    // 用例覆盖连续模式的滚动定位；默认单页，先切到连续。
    await page.locator('.statusbar .pdf-view-mode-button[data-mode="continuous"]').click();
    await expect(viewer.locator(".pdf-page")).toHaveCount(12, { timeout: 30_000 });
    const pageJump = page.locator(".statusbar .pdf-page-jump");
    await expect(pageJump).toContainText("/ 12 页");
    const input = pageJump.locator("input");
    expect(await input.evaluate((el) => getComputedStyle(el).fontSize)).toBe("12px");

    await input.fill("9");
    await input.press("Enter");
    await expect(input).toHaveValue("9");
    const widthBefore = (await input.boundingBox())!.width;
    const scrollBefore = await viewer.evaluate((el) => el.scrollTop);

    await input.focus();
    await page.keyboard.press("ArrowUp");
    await expect(input).toHaveValue("10");
    const widthAfter = (await input.boundingBox())!.width;
    expect(widthAfter).toBe(widthBefore);
    await expect.poll(() => viewer.evaluate((el) => el.scrollTop)).toBeGreaterThan(scrollBefore);

    // 原生上下箭头恢复且点击后立即跳页，不等回车。
    const inputBox = (await input.boundingBox())!;
    await page.mouse.click(inputBox.x + inputBox.width - 6, inputBox.y + 4);
    await expect(input).toHaveValue("11");

    await input.focus();
    await page.keyboard.press("ArrowDown");
    await expect(input).toHaveValue("10");
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
