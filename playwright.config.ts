import { defineConfig } from "@playwright/test";

// 普通 e2e 用 app.close() 结束实例，跳过退出确认；退出确认专用用例显式清空该变量。
process.env.PANDA_SKIP_QUIT_CONFIRM = "1";

export default defineConfig({
  testDir: "./test/e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
});
