import { _electron as electron, expect, test, type Locator } from "@playwright/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const CWD = path.resolve(".");

/**
 * 按视口高度比例读取源码行号。
 * M52 文档每段固定 4 行：标题(4n-3)、空行、正文(4n-1)、空行。
 */
function sourceLineAtRatio(source: Locator, ratio: number): Promise<number | null> {
  return source.evaluate((element, ratio) => {
    const host = element as HTMLElement;
    const rect = host.getBoundingClientRect();
    const y = rect.top + rect.height * ratio;
    let best: HTMLElement | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const line of host.querySelectorAll<HTMLElement>(".cm-line")) {
      const text = line.textContent ?? "";
      // Skip blank lines: the target ratio may land on one and yield no source line.
      if (!/标题 \d+|第 \d+ 段/.test(text)) continue;
      const lineRect = line.getBoundingClientRect();
      const distance = Math.abs((lineRect.top + lineRect.bottom) / 2 - y);
      if (distance < bestDistance) {
        best = line;
        bestDistance = distance;
      }
    }
    const text = best?.textContent ?? "";
    const match = text.match(/标题 (\d+)/) ?? text.match(/第 (\d+) 段/);
    if (!match) return null;
    const index = Number(match[1]);
    return text.includes("标题") ? 4 * index - 3 : 4 * index - 1;
  }, ratio);
}

/** 取预览中与源码行号最接近的锚点块，以及它在预览视口中的相对高度。 */
function previewAnchorForLine(
  preview: Locator,
  line: number,
): Promise<{ line: number; ratio: number } | null> {
  return preview.evaluate((element, line) => {
    const host = element as HTMLElement;
    const hostRect = host.getBoundingClientRect();
    let best: HTMLElement | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const block of host.querySelectorAll<HTMLElement>("[data-src-line]")) {
      const start = Number(block.dataset.srcLine);
      const end = Number(block.dataset.srcEndLine ?? block.dataset.srcLine);
      const distance = line < start ? start - line : line > end ? line - end : 0;
      if (distance < bestDistance) {
        best = block;
        bestDistance = distance;
        if (distance === 0) break;
      }
    }
    if (!best) return null;
    const rect = best.getBoundingClientRect();
    return {
      line: Number(best.dataset.srcLine),
      ratio: ((rect.top + rect.bottom) / 2 - hostRect.top) / hostRect.height,
    };
  }, line);
}

test("M52：分栏模式下源码与预览按源码行号双向定位", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m52-split-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m52-ud-"));
  const filePath = path.join(tempDir, "long.md");
  const body = Array.from(
    { length: 120 },
    (_, index) => `## 标题 ${index + 1}\n\n这是第 ${index + 1} 段正文，用于让预览内容超过一屏。\n`,
  ).join("\n");
  await fs.writeFile(filePath, body, "utf8");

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
    await expect(page.locator(".tab-name")).toHaveText("long.md");

    await page.getByRole("button", { name: "分栏", exact: true }).click();
    const source = page.locator(".source-pane .cm-scroller");
    const preview = page.locator(".preview-wrap .preview-pane");
    await expect(preview.locator("[data-src-line]").first()).toBeVisible();
    await expect
      .poll(() => source.evaluate((element) => (element as HTMLElement).scrollHeight - (element as HTMLElement).clientHeight))
      .toBeGreaterThan(100);
    await expect
      .poll(() => preview.evaluate((element) => (element as HTMLElement).scrollHeight - (element as HTMLElement).clientHeight))
      .toBeGreaterThan(100);

    // 源码滚到 60%：源码视口 1/3 行对应的预览块应落到预览视口 1/3 附近，而不是同一滚动比例。
    await source.evaluate((element) => {
      const host = element as HTMLElement;
      host.scrollTop = (host.scrollHeight - host.clientHeight) * 0.6;
    });
    // CodeMirror updates its virtual viewport after the scroll event; wait for
    // the rendered .cm-line nodes to catch up before reading them from the DOM.
    await page.waitForTimeout(200);
    await expect.poll(() => sourceLineAtRatio(source, 1 / 3)).not.toBeNull();
    const syncLine = await sourceLineAtRatio(source, 1 / 3);
    await expect.poll(() => previewAnchorForLine(preview, syncLine!)).not.toBeNull();
    const anchor = await previewAnchorForLine(preview, syncLine!);
    expect(anchor!.line).toBeCloseTo(syncLine!, -1);
    expect(anchor!.ratio).toBeGreaterThan(0.1);
    expect(anchor!.ratio).toBeLessThan(0.6);

    // 预览把标题 40（源码第 157 行）滚到视口 1/3：源码 1/3 行应与之对应。
    const targetLine = 4 * 40 - 3;
    await preview.evaluate((element, line) => {
      const host = element as HTMLElement;
      const target = [...host.querySelectorAll<HTMLElement>("[data-src-line]")].find(
        (block) => Number(block.dataset.srcLine) === line,
      );
      if (target) {
        host.scrollTop +=
          target.getBoundingClientRect().top -
          host.getBoundingClientRect().top -
          host.clientHeight / 3;
      }
    }, targetLine);
    await page.waitForTimeout(200);
    await expect.poll(() => sourceLineAtRatio(source, 1 / 3)).not.toBeNull();
    const sourceLine = await sourceLineAtRatio(source, 1 / 3);
    expect(Math.abs(sourceLine! - targetLine)).toBeLessThanOrEqual(4);
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
