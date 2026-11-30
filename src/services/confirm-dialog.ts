export interface ConfirmDialogRequest {
  message: string;
  detail?: string;
  title?: string;
  buttons?: string[];
  defaultId?: number;
  cancelId?: number;
  danger?: boolean;
  alert?: boolean;
}

export interface ConfirmDialogOptions {
  title?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

type ConfirmDialogHandler = (request: ConfirmDialogRequest) => Promise<number | null>;

let handler: ConfirmDialogHandler | null = null;
let queue: Promise<unknown> = Promise.resolve();
let active = false;

export function hasPendingConfirmDialog(): boolean {
  return active;
}

export function setConfirmDialogHandler(next: ConfirmDialogHandler | null): void {
  handler = next;
}

export function requestConfirm(request: ConfirmDialogRequest): Promise<number | null> {
  const result = queue.then(async () => {
    if (!handler) throw new Error("Confirm dialog host is not ready");
    active = true;
    try {
      return await handler(request);
    } finally {
      active = false;
    }
  });
  queue = result.catch(() => undefined);
  return result;
}

export async function confirmDialog(message: string, options: ConfirmDialogOptions = {}): Promise<boolean> {
  const result = await requestConfirm({
    message,
    title: options.title,
    buttons: options.confirmText || options.cancelText
      ? [options.confirmText ?? "", options.cancelText ?? ""]
      : undefined,
    defaultId: 0,
    cancelId: 1,
    danger: options.danger,
  });
  return result === 0;
}

export async function alertDialog(message: string, title?: string): Promise<void> {
  await requestConfirm({
    message,
    title,
    buttons: undefined,
    defaultId: 0,
    cancelId: 0,
    alert: true,
  });
}
