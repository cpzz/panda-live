import { afterEach, describe, expect, it } from "vitest";
import {
  alertDialog,
  confirmDialog,
  hasPendingConfirmDialog,
  requestConfirm,
  setConfirmDialogHandler,
} from "../../src/services/confirm-dialog";

afterEach(() => setConfirmDialogHandler(null));

describe("主题确认对话框服务", () => {
  it("确认与取消映射为布尔结果", async () => {
    const requests: string[] = [];
    setConfirmDialogHandler(async (request) => {
      requests.push(request.message);
      return request.message === "confirm" ? 0 : null;
    });

    await expect(confirmDialog("confirm")).resolves.toBe(true);
    await expect(confirmDialog("cancel")).resolves.toBe(false);
    expect(requests).toEqual(["confirm", "cancel"]);
  });

  it("多选确认返回按钮序号", async () => {
    setConfirmDialogHandler(async () => 2);
    await expect(requestConfirm({ message: "choice", buttons: ["保存", "丢弃", "取消"] })).resolves.toBe(2);
  });

  it("提示框只等待一次确认", async () => {
    let called = false;
    setConfirmDialogHandler(async (request) => {
      called = true;
      expect(request.alert).toBe(true);
      return 0;
    });

    await alertDialog("notice");
    expect(called).toBe(true);
  });

  it("tracks the active request so application shortcuts can wait", async () => {
    let settle!: (value: number) => void;
    setConfirmDialogHandler(() => new Promise<number>((resolve) => {
      settle = resolve;
    }));

    const result = requestConfirm({ message: "wait" });
    await Promise.resolve();
    expect(hasPendingConfirmDialog()).toBe(true);
    settle(0);
    await result;
    expect(hasPendingConfirmDialog()).toBe(false);
  });
});
