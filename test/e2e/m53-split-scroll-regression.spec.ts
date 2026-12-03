import { _electron as electron, expect, test, type Locator } from "@playwright/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const CWD = path.resolve(".");

/** Read the heading number at 1/3 of the source viewport (M53 doc: heading, blank, body, blank). */
function headingAtRatio(source: Locator, ratio: number): Promise<number | null> {
  return source.evaluate((element, ratio) => {
    const host = element as HTMLElement;
    const rect = host.getBoundingClientRect();
    const y = rect.top + rect.height * ratio;
    let best: HTMLElement | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const line of host.querySelectorAll<HTMLElement>(".cm-line")) {
      const lineRect = line.getBoundingClientRect();
      const distance = Math.abs((lineRect.top + lineRect.bottom) / 2 - y);
      if (distance < bestDistance) {
        best = line;
        bestDistance = distance;
      }
    }
    const match = (best?.textContent ?? "").match(/标题 (\d+)/);
    return match ? Number(match[1]) : null;
  }, ratio);
}

test("M53：分栏 Markdown 连续滚轮不卡顿，大纲定位不被联动覆盖", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m53-split-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m53-ud-"));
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
      .poll(() =>
        source.evaluate(
          (element) => (element as HTMLElement).scrollHeight - (element as HTMLElement).clientHeight,
        ),
      )
      .toBeGreaterThan(100);

    // Case 1: consecutive wheel events in the source pane must keep advancing scrollTop.
    const sourceBox = await source.boundingBox();
    expect(sourceBox).not.toBeNull();
    await page.mouse.move(sourceBox!.x + sourceBox!.width / 2, sourceBox!.y + sourceBox!.height / 2);
    let previous = await source.evaluate((element) => (element as HTMLElement).scrollTop);
    for (let step = 0; step < 4; step += 1) {
      await page.mouse.wheel(0, 400);
      await expect
        .poll(() => source.evaluate((element) => (element as HTMLElement).scrollTop))
        .toBeGreaterThan(previous + 20);
      previous = await source.evaluate((element) => (element as HTMLElement).scrollTop);
    }
    // The preview must follow source scrolling; echo suppression must not disable sync.
    await expect
      .poll(() => preview.evaluate((element) => (element as HTMLElement).scrollTop))
      .toBeGreaterThan(0);

    // Case 2: keyboard paging with source focus must not be pulled back by sync.
    await source.click({ position: { x: 20, y: 20 } });
    const beforeKey = await source.evaluate((element) => (element as HTMLElement).scrollTop);
    await page.keyboard.press("PageDown");
    await expect
      .poll(() => source.evaluate((element) => (element as HTMLElement).scrollTop))
      .toBeGreaterThan(beforeKey + 20);
    await page.waitForTimeout(300);
    expect(await source.evaluate((element) => (element as HTMLElement).scrollTop)).toBeGreaterThan(
      beforeKey + 20,
    );

    // Case 3: direct scrollTop assignment (no wheel event) must not bounce back.
    const targetTop = await source.evaluate(
      (element) => ((element as HTMLElement).scrollHeight - (element as HTMLElement).clientHeight) * 0.7,
    );
    await source.evaluate((element, top) => {
      (element as HTMLElement).scrollTop = top;
    }, targetTop);
    await expect
      .poll(() => source.evaluate((element) => (element as HTMLElement).scrollTop))
      .toBeGreaterThan(targetTop - 20);
    await page.waitForTimeout(300);
    expect(await source.evaluate((element) => (element as HTMLElement).scrollTop)).toBeGreaterThan(
      targetTop - 20,
    );

    // Case 4: outline jump to heading 90 must stay stable at the source 1/3 line.
    await page.getByRole("tab", { name: "大纲", exact: true }).click();
    const target = page.locator(".outline-item").filter({ hasText: "标题 90" });
    await expect(target).toBeVisible({ timeout: 15_000 });
    await target.click();

    await expect.poll(() => headingAtRatio(source, 1 / 3)).toBe(90);
    await page.waitForTimeout(500);
    expect(await headingAtRatio(source, 1 / 3)).toBe(90);
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});

test("M53：混合结构文档中键盘滚动不会被预览联动拉回", async () => {
  test.setTimeout(120_000);
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m53-kbd-ud-"));
  const filePath = path.resolve("examples/27-markdown.md");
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
    await expect(page.locator(".tab-name")).toHaveText("27-markdown.md");
    await page.getByRole("button", { name: "分栏", exact: true }).click();

    const source = page.locator(".source-pane .cm-scroller");
    const preview = page.locator(".preview-wrap .preview-pane");
    await expect(preview.locator("[data-src-line]").first()).toBeVisible();
    await source.click({ position: { x: 20, y: 20 } });
    await page.evaluate(() => {
      const host = document.querySelector<HTMLElement>(".source-pane .cm-scroller");
      const store = window as unknown as { __sourceTops: number[] };
      store.__sourceTops = [];
      host?.addEventListener("scroll", () => {
        store.__sourceTops.push((host as HTMLElement).scrollTop);
      }, { passive: true });
    });

    await page.keyboard.press("PageDown");
    await page.waitForTimeout(400);
    const tops = await page.evaluate(
      () => (window as unknown as { __sourceTops: number[] }).__sourceTops,
    );
    expect(tops.length).toBeGreaterThan(1);
    const first = tops[0] ?? 0;
    expect(Math.max(...tops)).toBeGreaterThan(first + 20);
    // With center-based reverse anchoring, each preview echo pulled the source
    // back by ~17px; a real keyboard scroll must stay monotonic.
    for (let index = 1; index < tops.length; index += 1) {
      expect(tops[index] ?? 0).toBeGreaterThanOrEqual((tops[index - 1] ?? 0) - 1);
    }

    // Source bottom must map to preview bottom, not back to the top.
    await source.click({ position: { x: 20, y: 20 } });
    await source.evaluate((element) => {
      const host = element as HTMLElement;
      host.scrollTop = host.scrollHeight - host.clientHeight;
    });
    const previewMax = await preview.evaluate(
      (element) => (element as HTMLElement).scrollHeight - (element as HTMLElement).clientHeight,
    );
    await expect
      .poll(() => preview.evaluate((element) => (element as HTMLElement).scrollTop))
      .toBeGreaterThan(previewMax * 0.6);

    // Preview bottom must map to source bottom. MyST-expanded blocks reuse
    // relative source lines such as 1; they must not pull source back to line 1.
    await preview.click({ position: { x: 20, y: 20 } });
    await preview.evaluate((element) => {
      const host = element as HTMLElement;
      host.scrollTop = host.scrollHeight - host.clientHeight;
    });
    const sourceMax = await source.evaluate(
      (element) => (element as HTMLElement).scrollHeight - (element as HTMLElement).clientHeight,
    );
    await expect
      .poll(() => source.evaluate((element) => (element as HTMLElement).scrollTop))
      .toBeGreaterThan(sourceMax * 0.6);
  } finally {
    await app.close();
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});

test("M53：MyST 指令开头的文档分栏位置一致", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m53-myst-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m53-myst-ud-"));
  const filePath = path.join(tempDir, "myst-start.md");
  const head = [
    "::::{tab-set}",
    ":::{tab-item} 一",
    "第一个页签内容。",
    ":::",
    ":::{tab-item} 二",
    "第二个页签内容。",
    ":::",
    "::::",
    "",
  ].join("\n");
  const body = Array.from(
    { length: 60 },
    (_, index) => `## 标题 ${index + 1}\n\n这是第 ${index + 1} 段正文。\n`,
  ).join("\n");
  await fs.writeFile(filePath, `${head}\n${body}`, "utf8");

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
    await expect(page.locator(".tab-name")).toHaveText("myst-start.md");
    await page.getByRole("button", { name: "分栏", exact: true }).click();

    const source = page.locator(".source-pane .cm-scroller");
    const preview = page.locator(".preview-wrap .preview-pane");
    await expect(preview.locator("[data-src-line]").first()).toBeVisible();
    await page.waitForTimeout(300);

    // Relative line numbers inside a directive at line 1 match absolute lines,
    // so they must remain usable instead of being excluded as invalid anchors.
    await source.click({ position: { x: 20, y: 20 } });
    await source.evaluate((element) => {
      const host = element as HTMLElement;
      host.scrollTop = host.scrollHeight - host.clientHeight;
    });
    const previewMax = await preview.evaluate(
      (element) => (element as HTMLElement).scrollHeight - (element as HTMLElement).clientHeight,
    );
    await expect
      .poll(() => preview.evaluate((element) => (element as HTMLElement).scrollTop))
      .toBeGreaterThan(previewMax * 0.8);

    await preview.click({ position: { x: 20, y: 20 } });
    await preview.evaluate((element) => {
      const host = element as HTMLElement;
      host.scrollTop = host.scrollHeight - host.clientHeight;
    });
    const sourceMax = await source.evaluate(
      (element) => (element as HTMLElement).scrollHeight - (element as HTMLElement).clientHeight,
    );
    await expect
      .poll(() => source.evaluate((element) => (element as HTMLElement).scrollTop))
      .toBeGreaterThan(sourceMax * 0.8);
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
