import { _electron as electron, expect, test } from "@playwright/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const CWD = path.resolve(".");

test("M42：MyST 文档预览渲染 tab-set / grid 并可切换页签", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m42-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m42-ud-"));
  const filePath = path.join(tempDir, "demo.myst");
  await fs.writeFile(
    filePath,
    [
      "# MyST 演示",
      "",
      "````{tab-set}",
      "",
      "```{tab-item} 首页",
      "第一页内容",
      "```",
      "",
      "```{tab-item} 配置",
      "第二页内容",
      "```",
      "````",
      "",
      "````{grid} 2",
      ":outline:",
      "",
      "```{grid-item} 甲",
      "左列内容",
      "```",
      "",
      "```{grid-item} 乙",
      "右列内容",
      "```",
      "````",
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
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, filePath);
    await page.locator(".app").waitFor();
    await page.keyboard.press("Control+O");
    // .myst 识别为 Markdown 格式打开。
    await expect(page.locator(".tab-name")).toHaveText("demo.myst");
    await page.getByRole("button", { name: "预览", exact: true }).click();

    // tab-set 渲染为按钮 + 面板，首项可见、次项隐藏。
    const preview = page.locator(".preview-pane .markdown-body");
    const buttons = preview.locator(".myst-tab-button");
    await expect(buttons).toHaveCount(2, { timeout: 20_000 });
    await expect(buttons.first()).toHaveText("首页");
    // 首次打开时首个页签即为焦点（高亮），与可见内容一致。
    await expect(buttons.first()).toHaveClass(/active/);
    await expect(buttons.nth(1)).not.toHaveClass(/active/);
    const items = preview.locator(".myst-tab-item");
    await expect(items.first()).toBeVisible();
    await expect(items.nth(1)).not.toBeVisible();

    // 点击第二个页签按钮切换激活项。
    await buttons.nth(1).click();
    await expect(items.nth(1)).toBeVisible();
    await expect(items.first()).not.toBeVisible();
    await expect(items.nth(1)).toContainText("第二页内容");

    // grid 渲染列数与 outline。
    const grid = preview.locator(".myst-grid");
    await expect(grid).toHaveAttribute("data-columns", "2");
    await expect(grid).toHaveClass(/myst-grid-outline/);
    await expect(grid.locator(".myst-grid-item")).toHaveCount(2);
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});

test("M42：MyST 所见即所得支持增删改页签与栅格", async () => {
  test.setTimeout(180_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m42-wysiwyg-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m42-wysiwyg-ud-"));
  const filePath = path.join(tempDir, "edit.myst");
  await fs.writeFile(
    filePath,
    [
      "# 结构编辑",
      "",
      "````{tab-set}",
      "",
      "```{tab-item} 首页",
      "第一页内容",
      "```",
      "",
      "```{tab-item} 配置",
      "第二页内容",
      "```",
      "````",
      "",
      "``````{grid} 2",
      ":outline:",
      "",
      "`````{grid-item}",
      "````{tab-set}",
      "",
      "```{tab-item} 嵌套一",
      "嵌套内容一",
      "```",
      "",
      "```{tab-item} 嵌套二",
      "嵌套内容二",
      "```",
      "````",
      "`````",
      "",
      "`````{grid-item}",
      "右列内容",
      "`````",
      "``````",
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
    const page = await app.firstWindow();
    const answerConfirm = async (accept: boolean): Promise<void> => {
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: accept ? "确定" : "取消", exact: true }).click();
    };
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, filePath);
    await page.locator(".app").waitFor();
    await page.keyboard.press("Control+O");
    await expect(page.locator(".tab-name")).toHaveText("edit.myst");
    await page.getByRole("button", { name: "所见即所得", exact: true }).click();

    const editor = page.locator(".prose-editor");
    await expect(editor).toBeVisible({ timeout: 15_000 });
    const tabSet = editor.locator(".myst-tab-set").first();
    const tabButtons = tabSet.locator(".myst-tab-button");
    await expect(tabButtons).toHaveCount(2);

    await tabButtons.nth(1).click();
    const secondTab = tabSet.locator(".myst-tab-item").nth(1);
    await expect(secondTab).toBeVisible();
    await secondTab.locator("p").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" 已编辑");
    await expect(secondTab).toContainText("第二页内容 已编辑");

    await tabButtons.nth(1).dblclick();
    const labelInput = tabSet.locator(".myst-tab-label-input");
    await labelInput.fill("配置二");
    await labelInput.press("Enter");
    await expect(tabButtons.nth(1)).toHaveText("配置二");

    await tabSet.getByRole("button", { name: "新增页签" }).click();
    await expect(tabButtons).toHaveCount(3);
    await tabSet.getByRole("button", { name: "删除当前页签" }).click();
    await expect(page.locator(".confirm-message")).toContainText("确定删除页签");
    await answerConfirm(false);
    await expect(tabButtons).toHaveCount(3);
    await page.waitForTimeout(600);
    await tabSet.getByRole("button", { name: "删除当前页签" }).click();
    await answerConfirm(true);
    await expect(tabButtons).toHaveCount(2);
    await page.keyboard.press("Control+z");
    await expect(tabButtons).toHaveCount(3);
    await tabButtons.nth(2).click();
    await page.keyboard.type("第三页内容");
    await expect(tabSet.locator(".myst-tab-item").nth(2)).toContainText("第三页内容");
    await tabSet.getByRole("button", { name: "删除当前页签" }).click();
    await answerConfirm(true);
    await expect(tabButtons).toHaveCount(2);

    await page.getByRole("button", { name: "源码", exact: true }).click();
    await expect(page.locator(".cm-content")).toContainText("配置二");
    await expect(page.locator(".cm-content")).toContainText("第二页内容 已编辑");
    await page.getByRole("button", { name: "所见即所得", exact: true }).click();

    const grid = editor.locator(".myst-grid-nodeview").first();
    const gridItems = grid.locator(".myst-grid-item");
    await expect(gridItems).toHaveCount(2);
    const dimensions = grid.locator(".myst-grid-dimension");
    await expect(dimensions).toHaveCount(2);
    await expect(dimensions.nth(0)).toContainText("行数");
    await expect(dimensions.nth(1)).toContainText("列数");
    const rowsInput = grid.getByLabel("栅格行数");
    const columnsInput = grid.getByLabel("栅格列数");
    await expect(rowsInput).toHaveAttribute("type", "number");
    await expect(columnsInput).toHaveAttribute("type", "number");
    await expect(rowsInput).toBeEnabled();
    await expect(columnsInput).toBeEnabled();
    await expect(grid.getByRole("button", { name: "新增行" })).toHaveCount(0);
    await expect(grid.getByRole("button", { name: "删除当前行" })).toHaveCount(0);
    await expect(grid.getByRole("button", { name: "新增列" })).toHaveCount(0);
    await expect(grid.getByRole("button", { name: "删除当前列" })).toHaveCount(0);
    const nestedTabSet = gridItems.first().locator(".myst-tab-set");
    const nestedTabButtons = nestedTabSet.locator(".myst-tab-button");
    await expect(nestedTabButtons).toHaveCount(2);
    await nestedTabButtons.nth(1).click();
    const nestedSecondTab = nestedTabSet.locator(".myst-tab-item").nth(1);
    await expect(nestedSecondTab).toBeVisible();
    await nestedSecondTab.locator("p").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" 已编辑");
    await expect(nestedSecondTab).toContainText("嵌套内容二 已编辑");
    await expect(rowsInput).toHaveValue("1");
    await rowsInput.fill("2");
    await rowsInput.press("Enter");
    await expect(gridItems).toHaveCount(4);
    await expect(rowsInput).toHaveValue("2");
    await columnsInput.fill("3");
    await columnsInput.press("Enter");
    await expect(gridItems).toHaveCount(6);
    await expect(columnsInput).toHaveValue("3");
    await expect(rowsInput).toHaveValue("2");

    await rowsInput.fill("1");
    await rowsInput.press("Enter");
    await expect(page.locator(".confirm-message")).toContainText("行数");
    await answerConfirm(false);
    await expect(gridItems).toHaveCount(6);
    await expect(rowsInput).toHaveValue("2");
    await rowsInput.fill("1");
    await rowsInput.press("Enter");
    await answerConfirm(true);
    await expect(gridItems).toHaveCount(3);
    await expect(rowsInput).toHaveValue("1");

    await columnsInput.fill("2");
    await columnsInput.press("Enter");
    await expect(page.locator(".confirm-message")).toContainText("列数");
    await answerConfirm(false);
    await expect(gridItems).toHaveCount(3);
    await expect(columnsInput).toHaveValue("3");
    await columnsInput.fill("2");
    await columnsInput.press("Enter");
    await answerConfirm(true);
    await expect(gridItems).toHaveCount(2);
    await expect(columnsInput).toHaveValue("2");

    await gridItems.nth(1).locator("p").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" 已编辑");
    await expect(gridItems.nth(1)).toContainText("右列内容 已编辑");
    await grid.getByLabel("显示轮廓").uncheck();
    await expect(grid.locator(".myst-grid")).not.toHaveClass(/myst-grid-outline/);
    await grid.getByRole("button", { name: "新增栅格项" }).click();
    await expect(gridItems).toHaveCount(3);
    await page.keyboard.type("第三格内容");
    await expect(gridItems.nth(2)).toContainText("第三格内容");
    await grid.getByRole("button", { name: "删除当前栅格项" }).click();
    await expect(page.locator(".confirm-message")).toContainText("当前栅格项");
    await answerConfirm(true);
    await expect(gridItems).toHaveCount(2);

    await nestedSecondTab.locator("p").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    const gridSlashMenu = page.locator(".slash-menu");
    await expect(gridSlashMenu).toBeVisible();
    await gridSlashMenu.getByRole("option", { name: "插入表格", exact: true }).click();
    const table = gridItems.first().locator("table");
    await expect(table).toBeVisible();
    await expect(table.locator("tr")).toHaveCount(3);
    await expect(table.locator("td")).toHaveCount(9);
    await table.locator("td").first().click();
    const tableToolbar = page.locator(".table-toolbar");
    await expect(tableToolbar).toBeVisible();
    await tableToolbar.getByRole("button", { name: "在下方插入行" }).click();
    await expect(table.locator("tr")).toHaveCount(4);
    await tableToolbar.getByRole("button", { name: "在右侧插入列" }).click();
    await expect(table.locator("td")).toHaveCount(16);
    await tableToolbar.getByRole("button", { name: "删除行" }).click();
    await expect(table.locator("tr")).toHaveCount(3);
    await tableToolbar.getByRole("button", { name: "删除列" }).click();
    await expect(table.locator("td")).toHaveCount(9);
    await tableToolbar.getByRole("button", { name: "居中" }).click();
    await expect(gridItems.first().locator('table [data-align="center"]')).toHaveCount(3);
    await tableToolbar.getByRole("button", { name: "删除表格" }).click();
    await expect(gridItems.first().locator("table")).toHaveCount(0);
    await expect(tableToolbar).toBeHidden();

    await tabSet.getByRole("button", { name: "删除页签集" }).click();
    await expect(page.locator(".confirm-message")).toContainText("整个页签集");
    await answerConfirm(true);
    await expect(editor.locator(".myst-tab-set")).toHaveCount(1);
    await expect(editor.locator(".myst-tab-set").getByRole("tab", { name: "配置二" })).toHaveCount(0);
    await grid.getByRole("button", { name: "删除栅格" }).click();
    await expect(page.locator(".confirm-message")).toContainText("整个栅格");
    await answerConfirm(true);
    await expect(editor.locator(".myst-grid-nodeview")).toHaveCount(0);

    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    const slashMenu = page.locator(".slash-menu");
    await expect(slashMenu).toBeVisible();
    await slashMenu.getByRole("option", { name: "插入页签", exact: true }).click();
    await expect(editor.locator(".myst-tab-set")).toHaveCount(1);

    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    await expect(slashMenu).toBeVisible();
    await slashMenu.getByRole("option", { name: "插入栅格", exact: true }).click();
    await expect(editor.locator(".myst-grid-nodeview")).toHaveCount(1);
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});

test("M42：MyST 冒号围栏（官方语法）多页签预览", async () => {
  test.setTimeout(120_000);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m42c-"));
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-m42c-ud-"));
  const filePath = path.join(tempDir, "colon.myst");
  await fs.writeFile(
    filePath,
    [
      "# 冒号围栏演示",
      "",
      "::::{tab-set}",
      "",
      ":::{tab-item} TSK-01",
      "任务一内容",
      ":::",
      "",
      ":::{tab-item} TSK-02",
      "任务二内容",
      ":::",
      "",
      ":::{tab-item} TSK-03",
      "```js",
      "console.log(\"冒号块内代码\");",
      "```",
      ":::",
      "::::",
      "",
      ":::::{grid} 2",
      ":outline:",
      "",
      "::::{grid-item} 甲",
      "左列内容",
      "::::",
      "",
      "::::{grid-item} 乙",
      "右列内容",
      "::::",
      ":::::",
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
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, filePath);
    await page.locator(".app").waitFor();
    await page.keyboard.press("Control+O");
    await expect(page.locator(".tab-name")).toHaveText("colon.myst");
    await page.getByRole("button", { name: "预览", exact: true }).click();

    const preview = page.locator(".preview-pane .markdown-body");
    const buttons = preview.locator(".myst-tab-button");
    await expect(buttons).toHaveCount(3, { timeout: 20_000 });
    await expect(buttons.nth(0)).toHaveText("TSK-01");
    await expect(buttons.nth(2)).toHaveText("TSK-03");

    // Code fences inside colon directives retain language metadata and syntax highlighting.
    const items = preview.locator(".myst-tab-item");
    const colonCode = preview.locator('.myst-tab-item pre[data-language="js"]');
    await expect(colonCode).toHaveCount(1, { timeout: 20_000 });
    await expect(colonCode).toHaveClass(/shiki/);
    await expect(colonCode).toContainText('console.log("冒号块内代码");');

    // 切换到第三个页签。
    await buttons.nth(2).click();
    await expect(items.nth(2)).toBeVisible();
    await expect(items.first()).not.toBeVisible();
    await expect(items.nth(2)).toContainText("冒号块内代码");

    // 冒号 grid 渲染。
    const grid = preview.locator(".myst-grid");
    await expect(grid).toHaveAttribute("data-columns", "2");
    await expect(grid).toHaveClass(/myst-grid-outline/);
    await expect(grid.locator(".myst-grid-item")).toHaveCount(2);
  } finally {
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
