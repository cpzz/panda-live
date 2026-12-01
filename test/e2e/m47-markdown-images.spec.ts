import { _electron as electron, expect, test } from "@playwright/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const CWD = path.resolve(".");

test("M47：Markdown 图片宽度设置与缩放查看", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m47-images-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m47-images-ud-"));
  const filePath = path.join(tempDir, "images.md");
  await fs.writeFile(
    path.join(tempDir, "small.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect width="100" height="50" fill="#0b6b4f"/></svg>',
    "utf8",
  );
  await fs.writeFile(
    filePath,
    [
      "# 图片",
      "",
      "![wide](wide.png)",
      "",
      "![small](small.svg)",
      "",
      "```mermaid",
      "flowchart LR",
      "  A[第一个非常非常长的节点] --> B[第二个非常非常长的节点]",
      "  B --> C[第三个非常非常长的节点]",
      "  C --> D[第四个非常非常长的节点]",
      "  D --> E[第五个非常非常长的节点]",
      "```",
      "",
    ].join("\n"),
    "utf8",
  );

  const app = await electron.launch({
    args: ["."],
    cwd: CWD,
    env: { ...process.env, PANDA_USER_DATA_DIR: userDataDir },
  });
  try {
    const widePng = await app.evaluate(({ nativeImage }, { width, height }) => {
      const bitmap = Buffer.alloc(width * height * 4);
      for (let offset = 0; offset < bitmap.length; offset += 4) {
        bitmap[offset] = 79;
        bitmap[offset + 1] = 107;
        bitmap[offset + 2] = 11;
        bitmap[offset + 3] = 255;
      }
      return nativeImage.createFromBitmap(bitmap, { width, height }).toPNG().toString("base64");
    }, { width: 1200, height: 120 });
    await fs.writeFile(path.join(tempDir, "wide.png"), Buffer.from(widePng, "base64"));

    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, filePath);
    await page.locator(".app").waitFor();
    await page.keyboard.press("Control+O");

    const preview = page.locator(".preview-pane .markdown-body");
    const widePreview = preview.locator('img[alt="wide"]');
    const smallPreview = preview.locator('img[alt="small"]');
    await expect(widePreview).toBeVisible({ timeout: 15_000 });
    await expect(smallPreview).toBeVisible({ timeout: 15_000 });

    const widthRatio = async (image: typeof widePreview): Promise<number> => image.evaluate((element) => {
      const parent = element.closest("p") ?? element.parentElement;
      if (!parent) return 0;
      return element.getBoundingClientRect().width / parent.clientWidth;
    });
    expect(await widthRatio(widePreview)).toBeLessThanOrEqual(0.51);
    expect(await smallPreview.evaluate((element) => element.getBoundingClientRect().width)).toBe(100);

    // 内嵌 PlantUML/Mermaid 渲染 SVG 与图片共用「Markdown 图片最大宽度」。
    const diagram = preview.locator(".preview-diagram.diagram-svg-preview");
    await expect(diagram.locator("svg.flowchart")).toBeVisible({ timeout: 30_000 });
    const diagramRatio = async (): Promise<number> => diagram.evaluate((element) => {
      const paragraph = element.closest(".markdown-body")?.querySelector("p");
      return paragraph ? element.getBoundingClientRect().width / paragraph.clientWidth : 0;
    });
    const diagramRatioBefore = await diagramRatio();

    await widePreview.hover();
    await page.locator(".preview-pane .markdown-body .image-viewer-host .diagram-expand").first().click();
    const previewViewer = page.getByRole("dialog", { name: "图片查看" });
    await expect(previewViewer).toBeVisible();
    await expect(previewViewer.locator(".diagram-zoom-input")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(previewViewer).toHaveCount(0);

    await page.getByRole("button", { name: "设置", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "设置" });
    await settings.getByLabel("Markdown 图片最大宽度").fill("80");
    await settings.getByRole("button", { name: "保存", exact: true }).click();
    await expect(settings).toHaveCount(0);
    await expect.poll(() => widthRatio(widePreview)).toBeGreaterThan(0.79);
    await expect.poll(diagramRatio).toBeGreaterThan(diagramRatioBefore + 0.05);
    expect(await smallPreview.evaluate((element) => element.getBoundingClientRect().width)).toBe(100);

    await page.getByRole("button", { name: "所见即所得", exact: true }).click();
    const editor = page.locator(".prose-editor");
    const wideEditor = editor.locator('img[alt="wide"]');
    await expect(wideEditor).toBeVisible({ timeout: 15_000 });
    expect(await widthRatio(wideEditor)).toBeLessThanOrEqual(0.81);

    await page.evaluate(() => {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src")!;
      Reflect.set(window, "__pandaImageSrcDescriptor", descriptor);
      Object.defineProperty(HTMLImageElement.prototype, "src", {
        configurable: true,
        enumerable: descriptor.enumerable,
        get() {
          return descriptor.get!.call(this);
        },
        set(value: string) {
          setTimeout(() => descriptor.set!.call(this, value), 500);
        },
      });
    });
    await wideEditor.hover();
    await editor.locator(".image-node .diagram-expand").first().click();
    const editorViewer = page.getByRole("dialog", { name: "图片查看" });
    await expect(editorViewer).toBeVisible();
    const zoomInput = editorViewer.locator(".diagram-zoom-input");
    await zoomInput.fill("200");
    await zoomInput.press("Enter");
    await expect.poll(() => editorViewer.locator("img").evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(1200);
    await expect(zoomInput).toHaveValue("200");

    // 放大窗口支持鼠标拖拽平移，双击复位。
    const sizing = editorViewer.locator(".diagram-viewer-sizing");
    // 放大 200% 后内容宽于视口，用视口中心而非内容中心取拖拽起点，确保落在可见图片上。
    const box = await editorViewer.locator(".diagram-viewer-body").boundingBox();
    if (!box) throw new Error("viewer body box not found");
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 40, startY + 30, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => sizing.evaluate((element) => (element as HTMLElement).style.transform)).not.toBe("translate(0px, 0px)");
    await sizing.dblclick();
    await expect.poll(() => sizing.evaluate((element) => (element as HTMLElement).style.transform)).toBe("translate(0px, 0px)");

    await page.evaluate(() => {
      const descriptor = Reflect.get(window, "__pandaImageSrcDescriptor") as PropertyDescriptor | undefined;
      if (descriptor) Object.defineProperty(HTMLImageElement.prototype, "src", descriptor);
      Reflect.deleteProperty(window, "__pandaImageSrcDescriptor");
    });
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});

test("M47：内嵌 JPG 放大窗口「默认显示」复位到 100%", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m47-jpg-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m47-jpg-ud-"));
  const filePath = path.join(tempDir, "photo.md");
  await fs.writeFile(filePath, "# JPG\n\n![photo](wide.jpg)\n", "utf8");

  const app = await electron.launch({
    args: ["."],
    cwd: CWD,
    env: { ...process.env, PANDA_USER_DATA_DIR: userDataDir },
  });
  try {
    const jpeg = await app.evaluate(({ nativeImage }) => {
      const width = 1200;
      const height = 120;
      const bitmap = Buffer.alloc(width * height * 4);
      for (let offset = 0; offset < bitmap.length; offset += 4) {
        bitmap[offset] = 79;
        bitmap[offset + 1] = 107;
        bitmap[offset + 2] = 11;
        bitmap[offset + 3] = 255;
      }
      return nativeImage.createFromBitmap(bitmap, { width, height }).toJPEG(80).toString("base64");
    });
    await fs.writeFile(path.join(tempDir, "wide.jpg"), Buffer.from(jpeg, "base64"));

    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, filePath);
    await page.locator(".app").waitFor();
    await page.keyboard.press("Control+O");

    const image = page.locator('.preview-pane .markdown-body img[alt="photo"]');
    await expect(image).toBeVisible({ timeout: 15_000 });
    await image.hover();
    await page.locator(".preview-pane .markdown-body .image-viewer-host .diagram-expand").first().click();
    const viewer = page.getByRole("dialog", { name: "图片查看" });
    await expect(viewer).toBeVisible();
    await expect.poll(() => viewer.locator("img").evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(1200);
    const zoomInput = viewer.locator(".diagram-zoom-input");
    await zoomInput.fill("250");
    await zoomInput.press("Enter");
    await expect(zoomInput).toHaveValue("250");
    await viewer.getByRole("button", { name: "默认显示" }).click();
    await expect(zoomInput).toHaveValue("100");
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});

test("M47：自然宽度缺失时「默认显示」仍复位缩放", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m47-no-natural-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m47-no-natural-ud-"));
  const filePath = path.join(tempDir, "image.md");
  await fs.writeFile(
    filePath,
    '# 图片\n\n![wide](wide.png)\n',
    "utf8",
  );

  const app = await electron.launch({
    args: ["."],
    cwd: CWD,
    env: { ...process.env, PANDA_USER_DATA_DIR: userDataDir },
  });
  try {
    const page = await app.firstWindow();
    await page.locator(".app").waitFor();
    const widePng = await app.evaluate(({ nativeImage }) => {
      const width = 1200;
      const height = 120;
      const bitmap = Buffer.alloc(width * height * 4);
      for (let offset = 0; offset < bitmap.length; offset += 4) {
        bitmap[offset] = 79;
        bitmap[offset + 1] = 107;
        bitmap[offset + 2] = 11;
        bitmap[offset + 3] = 255;
      }
      return nativeImage.createFromBitmap(bitmap, { width, height }).toPNG().toString("base64");
    });
    await fs.writeFile(path.join(tempDir, "wide.png"), Buffer.from(widePng, "base64"));
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, filePath);
    await page.keyboard.press("Control+O");

    // 模拟 onLoad 拿到 0 自然宽度的图片格式：默认显示必须仍然复位缩放。
    await page.evaluate(() => {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalWidth");
      if (descriptor) Reflect.set(window, "__pandaNaturalWidthDescriptor", descriptor);
      Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", {
        configurable: true,
        get: () => 0,
      });
    });
    try {
      const image = page.locator('.preview-pane .markdown-body img[alt="wide"]');
      await expect(image).toBeVisible({ timeout: 15_000 });
      await image.hover();
      await page.locator(".preview-pane .markdown-body .image-viewer-host .diagram-expand").first().click();
      const viewer = page.getByRole("dialog", { name: "图片查看" });
      await expect(viewer).toBeVisible();
      const zoomInput = viewer.locator(".diagram-zoom-input");
      await zoomInput.fill("300");
      await zoomInput.press("Enter");
      await expect(zoomInput).toHaveValue("300");
      await viewer.getByRole("button", { name: "默认显示" }).click();
      await expect(zoomInput).toHaveValue("100");
    } finally {
      await page.evaluate(() => {
        const descriptor = Reflect.get(window, "__pandaNaturalWidthDescriptor") as PropertyDescriptor | undefined;
        if (descriptor) Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", descriptor);
        Reflect.deleteProperty(window, "__pandaNaturalWidthDescriptor");
      });
    }
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});

test("M47：放大窗口缩放模式跟随「图表适配宽度」设置", async () => {
  test.setTimeout(180_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m47-modes-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m47-modes-ud-"));
  const filePath = path.join(tempDir, "modes.md");
  await fs.writeFile(
    filePath,
    [
      "# 缩放模式",
      "",
      "![wide](wide.png)",
      "",
      "```mermaid",
      "flowchart LR",
      "  A[开始] --> B[结束]",
      "```",
      "",
    ].join("\n"),
    "utf8",
  );

  const app = await electron.launch({
    args: ["."],
    cwd: CWD,
    env: { ...process.env, PANDA_USER_DATA_DIR: userDataDir },
  });
  try {
    const png = await app.evaluate(({ nativeImage }) => {
      const width = 1200, height = 120;
      const bitmap = Buffer.alloc(width * height * 4);
      for (let o = 0; o < bitmap.length; o += 4) {
        bitmap[o] = 79; bitmap[o + 1] = 107; bitmap[o + 2] = 11; bitmap[o + 3] = 255;
      }
      return nativeImage.createFromBitmap(bitmap, { width, height }).toPNG().toString("base64");
    });
    await fs.writeFile(path.join(tempDir, "wide.png"), Buffer.from(png, "base64"));

    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, filePath);
    await page.locator(".app").waitFor();
    await page.keyboard.press("Control+O");
    await page.getByRole("button", { name: "预览", exact: true }).click();

    const preview = page.locator(".preview-pane .markdown-body");
    const image = preview.locator('img[alt="wide"]');
    await expect(image).toBeVisible({ timeout: 15_000 });

    // 设置默认开启：图片放大窗口以「页宽显示」打开，按钮状态同步。
    await image.hover();
    await preview.locator(".image-viewer-host .diagram-expand").first().click();
    const viewer = page.getByRole("dialog", { name: "图片查看" });
    await expect(viewer).toBeVisible();
    await expect.poll(() => viewer.locator("img").evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(1200);
    const zoomInput = viewer.locator(".diagram-zoom-input");
    await expect(viewer.getByRole("button", { name: "页宽显示" })).toBeDisabled();
    await expect(viewer.getByRole("button", { name: "默认显示" })).toBeEnabled();

    // 「默认显示」固定回到 100% 自然尺寸，不受页宽适配完成时序影响。
    await viewer.getByRole("button", { name: "默认显示" }).click();
    await expect(zoomInput).toHaveValue("100");

    // 缩放后「默认显示」必须精确复位到 100%。
    await zoomInput.fill("250");
    await zoomInput.press("Enter");
    await expect(zoomInput).toHaveValue("250");
    await viewer.getByRole("button", { name: "默认显示" }).click();
    await expect(zoomInput).toHaveValue("100");
    await expect(viewer.getByRole("button", { name: "默认显示" })).toBeDisabled();
    await expect(viewer.getByRole("button", { name: "页宽显示" })).toBeEnabled();
    await page.keyboard.press("Escape");

    // 内嵌 Mermaid SVG 与图片共用同一套模式：同样跟随设置。
    const block = preview.locator(".preview-diagram.diagram-svg-preview").first();
    await expect(block.locator("svg.flowchart")).toBeVisible({ timeout: 30_000 });
    const diagramWidthBefore = await block.evaluate((element) => element.getBoundingClientRect().width);
    await block.hover();
    await block.locator(".diagram-expand").click();
    const svgViewer = page.getByRole("dialog", { name: "图表查看" });
    await expect(svgViewer).toBeVisible();
    await expect(svgViewer.getByRole("button", { name: "页宽显示" })).toBeDisabled();
    await expect(svgViewer.getByRole("button", { name: "默认显示" })).toBeEnabled();
    await page.keyboard.press("Escape");

    // 关闭设置后重开：回到「默认显示」模式，自然宽度 100%。
    await page.getByRole("button", { name: "设置", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "设置" });
    await settings.getByLabel("图表适配宽度").uncheck();
    await settings.getByRole("button", { name: "保存", exact: true }).click();
    await expect(settings).toHaveCount(0);
    // 内嵌图表宽度由「Markdown 图片最大宽度」控制，切换「图表适配宽度」不改变它。
    expect(Math.abs(await block.evaluate((element) => element.getBoundingClientRect().width) - diagramWidthBefore)).toBeLessThanOrEqual(2);
    await image.hover();
    await preview.locator(".image-viewer-host .diagram-expand").first().click();
    await expect(viewer).toBeVisible();
    await expect.poll(() => viewer.locator("img").evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(1200);
    await expect(zoomInput).toHaveValue("100");
    await expect(viewer.getByRole("button", { name: "默认显示" })).toBeDisabled();
    await expect(viewer.getByRole("button", { name: "页宽显示" })).toBeEnabled();
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});

test("M47：独立预览面板缩放模式跟随「图表适配宽度」设置", async () => {
  test.setTimeout(180_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m47-panes-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m47-panes-ud-"));
  const mmdPath = path.join(tempDir, "flow.mmd");
  const svgPath = path.join(tempDir, "shape.svg");
  const pngPath = path.join(tempDir, "wide.png");
  await fs.writeFile(mmdPath, "flowchart LR\n  A[开始] --> B[结束]\n", "utf8");
  await fs.writeFile(
    svgPath,
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="120"><rect width="1200" height="120" fill="#0b6b4f"/></svg>',
    "utf8",
  );

  const app = await electron.launch({
    args: ["."],
    cwd: CWD,
    env: { ...process.env, PANDA_USER_DATA_DIR: userDataDir },
  });
  try {
    const png = await app.evaluate(({ nativeImage }) => {
      const width = 1200, height = 120;
      const bitmap = Buffer.alloc(width * height * 4);
      for (let o = 0; o < bitmap.length; o += 4) {
        bitmap[o] = 79; bitmap[o + 1] = 107; bitmap[o + 2] = 11; bitmap[o + 3] = 255;
      }
      return nativeImage.createFromBitmap(bitmap, { width, height }).toPNG().toString("base64");
    });
    await fs.writeFile(pngPath, Buffer.from(png, "base64"));

    const page = await app.firstWindow();
    await page.locator(".app").waitFor();
    const zoomInput = page.locator(".diagram-zoom-input");
    const defaultButton = page.getByRole("button", { name: "默认显示", exact: true });
    const fitButton = page.getByRole("button", { name: "页宽显示", exact: true });

    const open = async (target: string): Promise<void> => {
      await app.evaluate(({ dialog }, t) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [t] });
      }, target);
      await page.keyboard.press("Control+O");
      await page.locator(".preview-pane .diagram-viewer").waitFor({ timeout: 20_000 });
      await page.waitForTimeout(500);
    };

    // 设置默认开启：图表 / SVG / 图片三类独立预览均以「页宽显示」模式打开。
    for (const target of [mmdPath, svgPath, pngPath]) {
      await open(target);
      await expect(fitButton).toBeDisabled();
      await expect(defaultButton).toBeEnabled();
    }

    // 手动缩放后「默认显示」复位到 100% 自然尺寸，按钮状态同步。
    await open(pngPath);
    await zoomInput.fill("250");
    await zoomInput.press("Enter");
    await expect(zoomInput).toHaveValue("250");
    await defaultButton.click();
    await expect(zoomInput).toHaveValue("100");
    await expect(defaultButton).toBeDisabled();
    await expect(fitButton).toBeEnabled();

    // 关闭设置后重开：三类面板都回到「默认显示」模式、自然宽度 100%。
    await page.getByRole("button", { name: "设置", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "设置" });
    await settings.getByLabel("图表适配宽度").uncheck();
    await settings.getByRole("button", { name: "保存", exact: true }).click();
    await expect(settings).toHaveCount(0);

    for (const target of [mmdPath, svgPath, pngPath]) {
      await open(target);
      await expect(zoomInput).toHaveValue("100");
      await expect(defaultButton).toBeDisabled();
      await expect(fitButton).toBeEnabled();
    }
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
