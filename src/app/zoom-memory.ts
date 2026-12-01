import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  DIAGRAM_ZOOM_DEFAULT,
  DIAGRAM_ZOOM_MAX,
  DIAGRAM_ZOOM_MIN,
  measuredBaseWidth,
  useFitWidthResize,
  zoomToFitWidth,
  type PreviewZoomMode,
} from "./DiagramViewerDialog";
import { settingsStore } from "../services/settings-store";

interface ZoomMemory {
  zoom: number;
  mode: PreviewZoomMode;
}

/**
 * 会话级预览缩放记忆：按文档键缓存 {zoom, mode}，切走切回恢复原比例。
 * 纯内存，关闭应用即重置（符合"切走切回"语义，不落盘）。
 */
const zoomMemory = new Map<string, ZoomMemory>();
/** 各文档上次打开时的「图表适配宽度」设置，用于检测设置变化并重置该文档的缩放记忆。 */
const zoomSettingMemory = new Map<string, boolean>();

function memKey(key: unknown): string {
  return String(key);
}

/**
 * 文档重新打开时同步设置：若「图表适配宽度」相比上次打开发生变化，
 * 清除该文档的缩放记忆，让模式按新设置初始化（切走切回、设置未变则保留记忆）。
 */
function syncSettingChange(key: unknown, fitWidth: boolean): void {
  const k = memKey(key);
  const previous = zoomSettingMemory.get(k);
  zoomSettingMemory.set(k, fitWidth);
  if (previous !== undefined && previous !== fitWidth) zoomMemory.delete(k);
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
 * - 挂载时读回该键的 {zoom, mode}（无则用初始值 / initialMode）；
 * - 组件实例未卸载但键变化时（PDF/Office 同实例换文档）重载对应键，避免沿用上一文档比例；
 * - zoom 或 mode 变化时写回缓存。
 */
export function usePreviewZoomMemory(
  key: unknown,
  initialZoom: number = DIAGRAM_ZOOM_DEFAULT,
  initialMode: PreviewZoomMode = "default",
): PreviewZoomMemory {
  const k = memKey(key);
  const [zoom, setZoomState] = useState<number>(() => zoomMemory.get(k)?.zoom ?? initialZoom);
  const [mode, setMode] = useState<PreviewZoomMode>(() => zoomMemory.get(k)?.mode ?? initialMode);

  // 同一实例换文档（键变化）时重载对应记忆。
  const lastKey = useRef(k);
  if (lastKey.current !== k) {
    lastKey.current = k;
    const mem = zoomMemory.get(k);
    setZoomState(mem?.zoom ?? initialZoom);
    setMode(mem?.mode ?? initialMode);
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

/**
 * 页宽显示的基准宽度：优先用自然尺寸；自然尺寸缺失时按实际渲染宽度反推，
 * 保证无法测量自然宽度的内容也能计算页宽比例。
 */
export function zoomBaseWidth(body: HTMLElement | null, natural: number, zoom: number): number {
  if (natural > 0) return natural;
  const sizing = body?.querySelector<HTMLElement>(".diagram-viewer-sizing") ?? null;
  const measured = measuredBaseWidth(sizing, zoom / 100);
  return measured && measured > 0 ? measured : 0;
}

export interface PreviewZoomSync extends PreviewZoomMemory {
  /** 默认显示：固定回到 100% 自然尺寸。 */
  applyDefault(): void;
  /** 页宽显示：按视口可用宽度铺满内容。 */
  applyFitWidth(): void;
}

/**
 * 独立预览面板（图表 / SVG / 图片）共用的缩放同步逻辑，与「放大查看」对话框规则一致：
 * - 打开时读一次「图表适配宽度」设置决定初始模式：勾选 → 页宽显示，未勾选 → 默认显示；
 * - 页宽模式随视口变化重新适配，手动缩放后停止自动适配；
 * - 「默认显示」固定回到 100% 自然尺寸，与 PDF/Office 的容纳语义不同。
 */
export function usePreviewZoomSync(
  key: unknown,
  natural: number,
  bodyRef: RefObject<HTMLElement | null>,
): PreviewZoomSync {
  const [fitWidthOnOpen] = useState(() => settingsStore.getState().appearance.diagramFitWidth);
  syncSettingChange(key, fitWidthOnOpen);
  const memory = usePreviewZoomMemory(key, DIAGRAM_ZOOM_DEFAULT, fitWidthOnOpen ? "fit-width" : "default");
  const { zoom, setZoom, mode, markDefault, markFitWidth } = memory;

  const baseWidth = useCallback(
    (): number => zoomBaseWidth(bodyRef.current, natural, zoom),
    [bodyRef, natural, zoom],
  );

  const applyDefault = useCallback((): void => {
    setZoom(DIAGRAM_ZOOM_DEFAULT);
    markDefault();
  }, [setZoom, markDefault]);

  const applyFitWidth = useCallback((): void => {
    const base = baseWidth();
    const percent = base > 0 ? zoomToFitWidth(bodyRef.current, base, DIAGRAM_ZOOM_MIN, DIAGRAM_ZOOM_MAX) : 100;
    setZoom(percent ?? 100);
    markFitWidth();
  }, [bodyRef, baseWidth, setZoom, markFitWidth]);

  // 勾选设置时初始模式即 fit-width：挂载与自然宽度就绪时自动适配，并随视口变化重算；
  // 手动缩放后模式变 manual，自动适配停止。
  useFitWidthResize(bodyRef, mode, applyFitWidth, natural);

  return { ...memory, applyDefault, applyFitWidth };
}
