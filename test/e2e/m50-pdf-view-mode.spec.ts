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

test("M50：PDF 单页与连续模式", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m50-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m50-ud-"));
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
    const continuousButton = page.locator(
      '.statusbar .pdf-view-mode-button[data-mode="continuous"]',
    );
    const singleButton = page.locator('.statusbar .pdf-view-mode-button[data-mode="single"]');
    await expect(continuousButton).toBeVisible();
    await expect(singleButton).toBeVisible();
    await expect(continuousButton).toHaveAttribute("aria-label", "连续模式");
    await expect(singleButton).toHaveAttribute("aria-label", "单页模式");
    await expect(
      page.locator(".statusbar-zoom-slot .pdf-view-mode-switch + .statusbar-divider"),
    ).toBeVisible();

    // 默认单页：只挂载第 1 页；当前模式按钮禁用，另一个可切换。
    await expect(continuousButton).toBeEnabled();
    await expect(singleButton).toBeDisabled();
    await expect(viewer.locator(".pdf-page")).toHaveCount(1, { timeout: 30_000 });
    await expect(viewer.locator(".pdf-page")).toHaveAttribute("data-page", "1");
    const pageJump = page.locator(".statusbar .pdf-page-jump");
    const input = pageJump.locator("input");
    await expect(input).toHaveValue("1");

    // 单页模式跳页：输入框值变化且页面槽位跟随。
    await input.fill("5");
    await input.press("Enter");
    await expect(input).toHaveValue("5");
    await expect(viewer.locator(".pdf-page")).toHaveAttribute("data-page", "5");

    // 状态栏上下键换页。
    await input.focus();
    await page.keyboard.press("ArrowUp");
    await expect(input).toHaveValue("6");
    await expect(viewer.locator(".pdf-page")).toHaveAttribute("data-page", "6");
    await page.keyboard.press("ArrowDown");
    await expect(input).toHaveValue("5");
    await expect(viewer.locator(".pdf-page")).toHaveAttribute("data-page", "5");

    // 预览区聚焦时左右键与 PageUp/PageDown 翻页。
    await viewer.click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("ArrowRight");
    await expect(viewer.locator(".pdf-page")).toHaveAttribute("data-page", "6");
    await page.keyboard.press("PageDown");
    await expect(viewer.locator(".pdf-page")).toHaveAttribute("data-page", "7");
    await page.keyboard.press("ArrowLeft");
    await expect(viewer.locator(".pdf-page")).toHaveAttribute("data-page", "6");
    await page.keyboard.press("PageUp");
    await expect(viewer.locator(".pdf-page")).toHaveAttribute("data-page", "5");

    // 切到连续模式：恢复全部页，当前页保持 5（滚动定位到该页）。
    await continuousButton.click();
    await expect(continuousButton).toBeDisabled();
    await expect(singleButton).toBeEnabled();
    await expect(viewer.locator(".pdf-page")).toHaveCount(12);
    await expect.poll(async () => Number(await input.inputValue())).toBe(5);

    // 连续模式滚到第 9 页后切回单页：保留当前页，只挂载第 9 页。
    await input.fill("9");
    await input.press("Enter");
    await expect
      .poll(() =>
        viewer.evaluate((el) => {
          const target = el.querySelector<HTMLElement>('[data-page="9"]');
          if (!target) return Number.POSITIVE_INFINITY;
          return Math.abs(target.getBoundingClientRect().top - el.getBoundingClientRect().top);
        }),
      )
      .toBeLessThan(96);
    await singleButton.click();
    await expect(singleButton).toBeDisabled();
    await expect(continuousButton).toBeEnabled();
    await expect(viewer.locator(".pdf-page")).toHaveCount(1);
    await expect(viewer.locator(".pdf-page")).toHaveAttribute("data-page", "9");
    await expect(input).toHaveValue("9");
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
