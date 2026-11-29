import { useCallback, useEffect, useRef, useState } from "react";
import type { PreviewZoomMode } from "./DiagramViewerDialog";

interface ZoomMemory {
  zoom: number;
  mode: PreviewZoomMode;
}

/**
 * 会话级预览缩放记忆：按文档键缓存 {zoom, mode}，切走切回恢复原比例。
 * 纯内存，关闭应用即重置（符合"切走切回"语义，不落盘）。
 */
const zoomMemory = new Map<string, ZoomMemory>();
/** 已做过"打开时自动适配"的文档键：保证每个文档一次会话内只自动适配一次。 */
const fittedKeys = new Set<string>();

function memKey(key: unknown): string {
  return String(key);
}

/**
 * 声明"打开时自动适配"。首次对该键返回 true（应自动适配），之后返回 false。
 * 用模块级集合而非组件 ref：文档切换后重新打开不会再次覆盖用户已设的比例。
 */
export function claimAutoFit(key: unknown): boolean {
  const k = memKey(key);
  if (fittedKeys.has(k)) return false;
  fittedKeys.add(k);
  return true;
}

export interface PreviewZoomMemory {
  zoom: number;
  setZoom(zoom: number | ((prev: number) => number)): void;
  mode: PreviewZoomMode;
  markDefault(): void;
  markFitWidth(): void;
  markManual(): void;
}

/**
 * 会话级缩放记忆 hook：替换各预览里的本地 `useState(zoom)` + `usePreviewZoomMode`。
 * - 挂载时读回该键的 {zoom, mode}（无则用初始值 / "default"）；
 * - 组件实例未卸载但键变化时（PDF/Office 同实例换文档）重载对应键，避免沿用上一文档比例；
 * - zoom 或 mode 变化时写回缓存。
 */
export function usePreviewZoomMemory(key: unknown, initialZoom: number): PreviewZoomMemory {
  const k = memKey(key);
  const [zoom, setZoomState] = useState<number>(() => zoomMemory.get(k)?.zoom ?? initialZoom);
  const [mode, setMode] = useState<PreviewZoomMode>(() => zoomMemory.get(k)?.mode ?? "default");

  // 同一实例换文档（键变化）时重载对应记忆。
  const lastKey = useRef(k);
  if (lastKey.current !== k) {
    lastKey.current = k;
    const mem = zoomMemory.get(k);
    setZoomState(mem?.zoom ?? initialZoom);
    setMode(mem?.mode ?? "default");
  }

  // 持久化：zoom 或 mode 变化时写回缓存。
  useEffect(() => {
    zoomMemory.set(k, { zoom, mode });
  }, [k, zoom, mode]);

  // 支持函数式更新（同批次多次步进不丢值），直接透传给内部 setState。
  const setZoom = useCallback(
    (value: number | ((prev: number) => number)): void => setZoomState(value),
    [],
  );
  const markDefault = useCallback((): void => setMode("default"), []);
  const markFitWidth = useCallback((): void => setMode("fit-width"), []);
  const markManual = useCallback((): void => setMode("manual"), []);

  return { zoom, setZoom, mode, markDefault, markFitWidth, markManual };
}
