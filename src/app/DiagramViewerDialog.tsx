import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { svgNaturalWidth } from "../render/diagram/sanitize";
import { settingsStore } from "../services/settings-store";
import { t } from "../i18n";
import { useFocusTrap } from "./useFocusTrap";
import { Icon } from "./icons";

/** 图表/图片缩放范围（百分比）；100% = 自然尺寸，这是缩放基准。 */
export const DIAGRAM_ZOOM_MIN = 30;
export const DIAGRAM_ZOOM_MAX = 1000;
/** 图片/图表类视图的「默认显示」= 100% 自然尺寸；PDF/Office 仍按容纳语义计算。 */
export const DIAGRAM_ZOOM_DEFAULT = 100;
const ZOOM_STEP = 10;

export function clampDiagramZoom(value: number): number {
  return Math.min(DIAGRAM_ZOOM_MAX, Math.max(DIAGRAM_ZOOM_MIN, Math.round(value)));
}

/**
 * 当前缩放来源；工具栏据此禁用已生效的按钮。
 * - default：默认显示已生效（新打开的页面即处于此状态）
 * - fit-width：页宽显示已生效
 * - manual：用户手动设置过缩放比例（输入、滑块、±、快捷键、滚轮）
 */
export type PreviewZoomMode = "default" | "fit-width" | "manual";

export function useFitWidthResize(
  viewportRef: RefObject<HTMLElement | null>,
  mode: PreviewZoomMode,
  applyFitWidth: () => void,
  contentKey?: unknown,
): void {
  const applyRef = useRef(applyFitWidth);
  applyRef.current = applyFitWidth;

  useEffect(() => {
    const viewport = viewportRef.current;
    if (mode !== "fit-width" || !viewport) return;
    let frame = 0;
    const schedule = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => applyRef.current());
    };
    schedule();
    const observer = new ResizeObserver(schedule);
    observer.observe(viewport);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [viewportRef, mode, contentKey]);
}

/** 预览缩放模式：新页面按初始模式开始，文档标识变化时重置。 */
export function usePreviewZoomMode(
  resetKey?: unknown,
  initialMode: PreviewZoomMode = "default",
): {
  mode: PreviewZoomMode;
  markDefault(): void;
  markFitWidth(): void;
  markManual(): void;
} {
  const [mode, setMode] = useState<PreviewZoomMode>(initialMode);
  useEffect(() => setMode(initialMode), [resetKey, initialMode]);
  const markDefault = useCallback(() => setMode("default"), []);
  const markFitWidth = useCallback(() => setMode("fit-width"), []);
  const markManual = useCallback(() => setMode("manual"), []);
  return { mode, markDefault, markFitWidth, markManual };
}

/**
 * 页宽显示：按视口可用宽度与内容基准宽度算出百分比（含内边距扣减），夹取到 [min, max]。
 * 供 PDF/Office 等有固定基准页宽、以容器级缩放显示的视图复用；无法测量时返回 null。
 */
export function zoomToFitWidth(
  viewport: HTMLElement | null,
  baseWidth: number,
  min: number,
  max: number,
  precise = false,
): number | null {
  if (!viewport || !(baseWidth > 0)) return null;
  const style = getComputedStyle(viewport);
  const available =
    viewport.clientWidth -
    Number.parseFloat(style.paddingLeft) -
    Number.parseFloat(style.paddingRight);
  if (!(available > 0)) return null;
  const percent = (available / baseWidth) * 100;
  return Math.min(max, Math.max(min, precise ? percent : Math.round(percent)));
}

/**
 * 从渲染后的可视宽度反推 100% 基准宽度。CSS zoom 会缩放 getBoundingClientRect，
 * 因此必须除以当前 zoom；行内 style.width 可能只含内容区（如 docx 页面不含页边距），
 * 不能直接当基准宽度用。
 */
export function measuredBaseWidth(content: HTMLElement | null, currentZoom: number): number | null {
  if (!content || !(currentZoom > 0)) return null;
  const visual = content.getBoundingClientRect().width;
  if (!(visual > 0)) return null;
  return visual / currentZoom;
}

/**
 * 默认显示：按基准宽度「容纳」在视口内——内容超过视口时缩小到刚好不溢出，
 * 不超过时保持 100%（不放大）。与页宽显示共用同一套视口测量与夹取规则。
 */
export function zoomToContain(
  viewport: HTMLElement | null,
  baseWidth: number,
  min: number,
  max: number,
  precise = false,
): number | null {
  const fit = zoomToFitWidth(viewport, baseWidth, min, max, precise);
  if (fit === null) return null;
  return Math.min(max, Math.max(min, Math.min(100, fit)));
}

/**
 * 图表/图片缩放快捷键：Ctrl+= 放大、Ctrl+- 缩小、Ctrl+0 默认显示、Ctrl+滚轮缩放。
 * 仅在调用方挂载期间生效；对话框传 capture=true 抢占事件，避免底层预览同时响应。
 */
export interface DiagramZoomShortcutOptions {
  /** Ctrl+0 的默认显示动作；未提供时回到 100%。 */
  onReset?(): void;
  /** 抢占事件（对话框用），避免底层视图同时响应。 */
  capture?: boolean;
  /** 缩放下限（百分比），默认 30。 */
  min?: number;
  /** 缩放上限（百分比），默认 1000。 */
  max?: number;
  /** 缩放步进（百分比），默认 10。 */
  step?: number;
}

export function useDiagramZoomShortcuts(
  zoom: number,
  onZoomChange: (zoom: number) => void,
  options: DiagramZoomShortcutOptions = {},
): void {
  const {
    capture = false,
    min = DIAGRAM_ZOOM_MIN,
    max = DIAGRAM_ZOOM_MAX,
    step = ZOOM_STEP,
    onReset,
  } = options;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const changeRef = useRef(onZoomChange);
  changeRef.current = onZoomChange;
  const resetRef = useRef(onReset);
  resetRef.current = onReset;

  useEffect(() => {
    const clamp = (value: number): number => Math.min(max, Math.max(min, Math.round(value)));
    const stepBy = (delta: number): void => {
      changeRef.current(clamp(zoomRef.current + delta));
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key;
      if (key === "=" || key === "+") {
        event.preventDefault();
        if (capture) event.stopPropagation();
        stepBy(step);
      } else if (key === "-" || key === "_") {
        event.preventDefault();
        if (capture) event.stopPropagation();
        stepBy(-step);
      } else if (key === "0") {
        event.preventDefault();
        if (capture) event.stopPropagation();
        if (resetRef.current) resetRef.current();
        else changeRef.current(clamp(100));
      }
    };
    const onWheel = (event: WheelEvent): void => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      if (capture) event.stopPropagation();
      stepBy(event.deltaY < 0 ? step : -step);
    };
    window.addEventListener("keydown", onKeyDown, capture);
    window.addEventListener("wheel", onWheel, { passive: false, capture });
    return () => {
      window.removeEventListener("keydown", onKeyDown, capture);
      window.removeEventListener("wheel", onWheel, capture);
    };
  }, [capture, min, max, step]);
}

/** 缩放视图的内容宽度：自然尺寸 × 缩放百分比；超出视口时由视口滚动。 */
export function diagramViewerWidth(natural: number, zoom: number): string {
  return `${Math.round((natural * zoom) / 100)}px`;
}

export interface DiagramZoomControls {
  /** 缩放百分比；100 = 自然尺寸。 */
  zoom: number;
  onZoomChange(zoom: number): void;
  /** 默认显示（一次性动作）：由调用方定义；图片/图表类视图为 100% 自然尺寸，PDF/Office 仍为容纳显示。 */
  onFit(): void;
  /** Fit to width follows viewport size changes. */
  onFitWidth(): void;
  /** 缩放下限（百分比），默认 30。 */
  min?: number;
  /** 缩放上限（百分比），默认 1000。 */
  max?: number;
  /** 缩放步进（百分比），默认 10。 */
  step?: number;
  /** 当前缩放模式；已生效的动作按钮会被禁用。默认新页面为「默认显示」。 */
  mode?: PreviewZoomMode;
  /** 工具栏容器类名；PDF 等复用时传入自己的布局类。 */
  className?: string;
  /** 缩放控件的无障碍标签（默认「图表缩放」）。 */
  label?: string;
  /** 工具栏左侧附加内容（如 PPT 页数），与缩放主控件同组靠左。 */
  leading?: ReactNode;
}

/**
 * 缩放工具栏：左侧为主控件（百分比输入框、%、滑块、放大/缩小），右侧为动作（复位、页宽显示）。
 * 独立图表/图片预览、「放大查看」对话框、PDF 与 Office 预览共用。
 */
export function DiagramZoomToolbar({
  zoom,
  onZoomChange,
  onFit,
  onFitWidth,
  min = DIAGRAM_ZOOM_MIN,
  max = DIAGRAM_ZOOM_MAX,
  step = ZOOM_STEP,
  mode = "default",
  className = "diagram-viewer-toolbar",
  label = t("图表缩放"),
  leading,
}: DiagramZoomControls) {
  const [input, setInput] = useState(String(zoom));
  // 外部 zoom 变化（滑块/±/适配）时同步输入框；输入过程中以本地文本为准。
  useEffect(() => setInput(String(zoom)), [zoom]);

  const clamp = (value: number): number => Math.min(max, Math.max(min, Math.round(value)));

  const commit = (): void => {
    const parsed = Number(input);
    if (input.trim() !== "" && Number.isFinite(parsed)) {
      onZoomChange(clamp(parsed));
    } else {
      setInput(String(zoom));
    }
  };

  return (
    <div className={`zoom-toolbar ${className}`}>
      <div className="diagram-zoom-primary">
        {leading ? <span className="zoom-toolbar-leading">{leading}</span> : null}
        <span className="diagram-zoom-value">
          <input
            type="number"
            className="diagram-zoom-input"
            min={min}
            max={max}
            value={input}
            aria-label={label}
            onChange={(event) => setInput(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commit();
              }
            }}
          />
          <span className="diagram-zoom-label">%</span>
        </span>
        <input
          type="range"
          className="diagram-zoom-range"
          min={min}
          max={max}
          step={step}
          value={zoom}
          aria-label={label}
          onChange={(event) => onZoomChange(clamp(Number(event.target.value)))}
        />
        <button
          type="button"
          className="icon-button zoom-step-button"
          aria-label={t("放大")}
          title={t("放大")}
          disabled={zoom >= max}
          onClick={() => onZoomChange(clamp(zoom + step))}
        >
          <Icon name="zoom-in" />
        </button>
        <button
          type="button"
          className="icon-button zoom-step-button"
          aria-label={t("缩小")}
          title={t("缩小")}
          disabled={zoom <= min}
          onClick={() => onZoomChange(clamp(zoom - step))}
        >
          <Icon name="zoom-out" />
        </button>
      </div>
      <div className="diagram-zoom-actions">
        <button
          type="button"
          className="icon-button zoom-action-button"
          aria-label={t("默认显示")}
          title={t("默认显示")}
          disabled={mode === "default"}
          onClick={onFit}
        >
          <Icon name="default-view" />
        </button>
        <button
          type="button"
          className="icon-button zoom-action-button"
          aria-label={t("页宽显示")}
          title={t("页宽显示")}
          disabled={mode === "fit-width"}
          onClick={onFitWidth}
        >
          <Icon name="fit-width" />
        </button>
      </div>
    </div>
  );
}

interface DiagramViewerDialogProps {
  /** 已消毒的 SVG 字符串；与 imageSrc 二选一。 */
  svg?: string;
  /** 内嵌图片的加载地址；与 svg 二选一。 */
  imageSrc?: string;
  /** 内嵌图片的替代文本（markdown alt）；缺省时回退到标题。 */
  imageAlt?: string;
  /** 对话框标题（通常为文档名）。 */
  title: string;
  onClose(): void;
}

/**
 * 「放大查看」对话框：应用内模态窗口，可拖拽调整大小、可最大化。
 * 打开时按「图表适配宽度」设置进入默认显示或页宽显示模式；页宽模式随视口变化重新适配，
 * 手动缩放后停止自动适配；「默认显示」固定回到 100% 自然尺寸。
 */
export function DiagramViewerDialog({ svg, imageSrc, imageAlt, title, onClose }: DiagramViewerDialogProps) {
  const dialogRef = useFocusTrap(true);
  const bodyRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(DIAGRAM_ZOOM_DEFAULT);
  const [imageNaturalWidth, setImageNaturalWidth] = useState(0);
  /** 拖拽平移偏移；缩放/默认显示/页宽显示时复位，避免图片被移出视口后无法恢复。 */
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    baseX: number;
    baseY: number;
  } | null>(null);
  // 打开瞬间读取设置：勾选「图表适配宽度」→ 页宽显示模式；否则 → 默认显示模式。
  const [fitWidthOnOpen] = useState(() => settingsStore.getState().appearance.diagramFitWidth);
  const [maximized, setMaximized] = useState(true);
  const contentKey = imageSrc ?? svg ?? "";
  const { mode, markDefault, markFitWidth, markManual } = usePreviewZoomMode(
    contentKey,
    fitWidthOnOpen ? "fit-width" : "default",
  );
  const natural = useMemo(
    () => imageSrc ? imageNaturalWidth : svgNaturalWidth(svg ?? ""),
    [imageSrc, svg, imageNaturalWidth],
  );
  /** 自然尺寸缺失时（图片未触发 onLoad / 部分 SVG 无固定宽度），按实际渲染宽度反推基准。 */
  const baseWidth = useCallback((): number => {
    if (natural > 0) return natural;
    const measured = measuredBaseWidth(contentRef.current, zoom / 100);
    return measured && measured > 0 ? measured : 0;
  }, [natural, zoom]);
  const changeZoom = useCallback(
    (value: number): void => {
      setOffset({ x: 0, y: 0 });
      markManual();
      setZoom(value);
    },
    [markManual],
  );
  /** 默认显示：固定回到 100% 自然尺寸；超宽内容靠拖拽或滚动查看。 */
  const applyDefault = useCallback((): void => {
    setOffset({ x: 0, y: 0 });
    setZoom(DIAGRAM_ZOOM_DEFAULT);
    markDefault();
  }, [markDefault]);
  // 对话框独占缩放快捷键；Ctrl+0 与「默认显示」一致。
  useDiagramZoomShortcuts(zoom, changeZoom, { capture: true, onReset: applyDefault });

  /** 页宽显示：按视口可用宽度铺满内容（小图也会放大）。 */
  const applyFitWidth = useCallback((): void => {
    setOffset({ x: 0, y: 0 });
    const base = baseWidth();
    const percent = base > 0 ? zoomToFitWidth(bodyRef.current, base, DIAGRAM_ZOOM_MIN, DIAGRAM_ZOOM_MAX) : 100;
    setZoom(percent ?? 100);
    markFitWidth();
  }, [baseWidth, markFitWidth]);
  // 勾选「图表适配宽度」时模式初始即为 fit-width，此 hook 在挂载/自然宽度就绪时各适配一次，
  // 并随视口尺寸变化重新适配；手动缩放后模式变 manual，自动适配即停止。
  useFitWidthResize(bodyRef, mode, applyFitWidth, natural);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  /** 鼠标拖拽平移：按住内容拖动，双击复位；缩放类操作也会复位。 */
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseX: offset.x,
      baseY: offset.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setOffset({
      x: drag.baseX + event.clientX - drag.startX,
      y: drag.baseY + event.clientY - drag.startY,
    });
  };
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={dialogRef}
        className={`modal diagram-viewer-modal${maximized ? " maximized" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={imageSrc ? t("图片查看") : t("图表查看")}
        style={maximized ? { width: "100vw", height: "100vh", maxHeight: "100vh" } : undefined}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="modal-header">
          <h2>{title || (imageSrc ? t("图片") : t("图表"))}</h2>
          <span className="diagram-viewer-esc-hint">{t("按Esc键退出")}</span>
          <div className="modal-header-actions">
            <button
              type="button"
              className="icon-button"
              onClick={() => setMaximized((value) => !value)}
              aria-label={maximized ? t("还原") : t("最大化")}
              title={maximized ? t("还原") : t("最大化")}
            >
              <Icon name={maximized ? "minimize" : "maximize"} />
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={onClose}
              aria-label={t("关闭")}
              title={t("关闭")}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        </header>
        <DiagramZoomToolbar
          zoom={zoom}
          mode={mode}
          onZoomChange={changeZoom}
          onFit={applyDefault}
          onFitWidth={applyFitWidth}
          label={imageSrc ? t("图片缩放") : t("图表缩放")}
        />
        <div className="diagram-viewer-body" ref={bodyRef}>
          <div
            ref={contentRef}
            className={`diagram-viewer-sizing${dragging ? " dragging" : ""}`}
            style={{
              ...(natural > 0 ? { width: diagramViewerWidth(natural, zoom) } : undefined),
              transform: `translate(${offset.x}px, ${offset.y}px)`,
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onDoubleClick={() => setOffset({ x: 0, y: 0 })}
          >
            {imageSrc ? (
              <img
                src={imageSrc}
                alt={imageAlt || title || t("图片")}
                draggable={false}
                onLoad={(event) => setImageNaturalWidth(event.currentTarget.naturalWidth)}
              />
            ) : (
              <div dangerouslySetInnerHTML={{ __html: svg ?? "" }} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
