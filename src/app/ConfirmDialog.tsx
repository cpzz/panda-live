import { useCallback, useEffect, useId, useRef, useState } from "react";
import { t } from "../i18n";
import {
  setConfirmDialogHandler,
  type ConfirmDialogRequest,
} from "../services/confirm-dialog";
import { useFocusTrap } from "./useFocusTrap";

interface PendingConfirm {
  request: ConfirmDialogRequest;
  resolve(value: number | null): void;
}

export function ConfirmDialogHost() {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const pendingRef = useRef<PendingConfirm | null>(null);
  const descriptionId = useId();
  const dialogRef = useFocusTrap(Boolean(pending), '[data-default="true"]');

  useEffect(() => {
    setConfirmDialogHandler((request) => new Promise<number | null>((resolve) => {
      const next = { request, resolve };
      pendingRef.current = next;
      setPending(next);
    }));
    return () => setConfirmDialogHandler(null);
  }, []);

  const settle = useCallback((value: number | null): void => {
    const current = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    current?.resolve(value);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!pendingRef.current || event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      settle(pendingRef.current.request.cancelId ?? null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [settle]);

  if (!pending) return null;
  const buttons = (pending.request.buttons ?? [t("确定"), ...(pending.request.alert ? [] : [t("取消")])])
    .map((label, index) => label || t(index === 0 ? "确定" : "取消"));
  const defaultId = pending.request.defaultId ?? 0;

  return (
    <div className="modal-backdrop confirm-dialog-backdrop" role="presentation">
      <div
        ref={dialogRef}
        className="modal confirm-modal"
        role="alertdialog"
        aria-modal="true"
        aria-label={pending.request.title ?? t("确认")}
        aria-describedby={descriptionId}
      >
        <header className="modal-header">
          <h2>{pending.request.title ?? t("确认")}</h2>
        </header>
        <div className="modal-body" id={descriptionId}>
          <p className="confirm-message">{pending.request.message}</p>
          {pending.request.detail ? <p className="confirm-detail">{pending.request.detail}</p> : null}
        </div>
        <footer className="modal-footer">
          {buttons.map((label, index) => (
            <button
              key={`${label}:${index}`}
              type="button"
              className={`button${index === defaultId ? (pending.request.danger ? " danger" : " primary") : ""}`}
              data-default={index === defaultId ? "true" : undefined}
              onClick={() => settle(index)}
            >
              {label}
            </button>
          ))}
        </footer>
      </div>
    </div>
  );
}
