import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { t } from "../i18n";
import { onThemeChange, resolveTheme, type AppTheme } from "../services/theme";
import {
  DiagramZoomToolbar,
  useDiagramZoomShortcuts,
  useFitWidthResize,
  zoomToContain,
  zoomToFitWidth,
} from "./DiagramViewerDialog";
import { Icon } from "./icons";
import { StatusZoomToolbar } from "./status-zoom-slot";
import { usePreviewZoomMemory } from "./zoom-memory";

interface PageSlot {
  pageNumber: number;
  /** 高宽比，用于在渲染前预留版面，避免滚动跳动。 */
  ratio: number;
}

/** PDF 显示模式：连续滚动全部页面，或一次只显示当前页。 */
export type PdfViewMode = "continuous" | "single";

/** PDF 数据来源：TeX 编译产物走自定义协议，磁盘文档走内存字节。 */
export type PdfSource = { url: string } | { data: Uint8Array };

/**
 * 会话级 PDF 显示模式：模块变量跨所有预览实例共享，重启应用回到单页模式。
 * 用 useSyncExternalStore 让已打开的多个 PDF 实例同步切换。
 */
let pdfViewMode: PdfViewMode = "single";
const pdfViewModeListeners = new Set<() => void>();

function setPdfViewMode(mode: PdfViewMode): void {
  if (pdfViewMode === mode) return;
  pdfViewMode = mode;
  for (const listener of pdfViewModeListeners) listener();
}

function subscribePdfViewMode(listener: () => void): () => void {
  pdfViewModeListeners.add(listener);
  return () => pdfViewModeListeners.delete(listener);
}

function getPdfViewMode(): PdfViewMode {
  return pdfViewMode;
}

function usePdfViewMode(): [PdfViewMode, (mode: PdfViewMode) => void] {
  const mode = useSyncExternalStore(subscribePdfViewMode, getPdfViewMode, getPdfViewMode);
  return [mode, setPdfViewMode];
}

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3;
const ZOOM_STEP = 0.1;
/** 与 CSS `.pdf-page` 的 max-width 保持一致，缩放时同步放宽。 */
const PAGE_MAX_WIDTH = 820;

function clampZoom(value: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value * 10) / 10));
}

function clampFitZoom(value: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
}

/**
 * PDF 预览：PDF.js 按需渲染。
 * worker 作为独立资源打包，切换文档或关闭预览时销毁文档实例以终止 worker。
 * 不渲染注释链接层，因此不存在外部链接自动跳转。见 doc/design.md §9.5、§13.4。
 */
export function PdfPreview({
  source,
  onConvert,
  zoomVisible = true,
  zoomKey,
}: {
  source: PdfSource;
  /** 传入后才在工具栏显示「转 Markdown」按钮（磁盘 PDF 才提供，TeX 编译产物不提供）。 */
  onConvert?: () => Promise<void> | void;
  /** 缩放工具栏是否 portal 到状态栏；TeX 编译预览在源码模式下不显示。 */
  zoomVisible?: boolean;
  /** 缩放记忆键（磁盘 PDF 用路径，TeX 用文档 id）；缺省时按来源对象区分。 */
  zoomKey?: unknown;
}) {
  const [converting, setConverting] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const documentRef = useRef<PDFDocumentProxy | null>(null);
  const loadingTaskRef = useRef<ReturnType<typeof import("pdfjs-dist")["getDocument"]> | null>(null);
  const [slots, setSlots] = useState<PageSlot[]>([]);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // 基准页宽（固定 px）= min(视口可用宽, 820)。必须用固定宽度而非 min(100%,820px)：
  // 百分比宽度与 CSS zoom 相乘时，超过页宽后视觉宽度会被视口封顶，继续放大不再变化。
  const [baseWidth, setBaseWidth] = useState<number>(PAGE_MAX_WIDTH);
  // 缩放比例会话级记忆：同一文档切走切回恢复原比例（键=路径/文档 id）。
  const { zoom, setZoom, mode, markDefault, markFitWidth, markManual } = usePreviewZoomMemory(
    zoomKey ?? source,
    1,
  );
  const [pageInput, setPageInput] = useState("1");
  const [viewMode, setViewMode] = usePdfViewMode();
  // 单页模式当前页：连续模式由滚动位置驱动，单页模式由页码控件/键盘驱动。
  const [currentPage, setCurrentPage] = useState(1);
  // 区分「点击数字箭头」与「手动输入」：只有箭头触发的 change 才立即跳页。
  const pageSpinnerRef = useRef(false);
  const [theme, setTheme] = useState<AppTheme>(resolveTheme);
  useEffect(() => onThemeChange(setTheme), []);
  // PDF 是固定白底位图，深色主题下自动反转，避免白纸刺眼。
  const invert = theme === "dark";
  const total = slots.length;
  // 输入框宽度按总页数位数固定，翻页时从 9 到 10 也不会改变控件宽度。
  const pageDigits = Math.max(1, String(total).length);

  useEffect(() => {
    let cancelled = false;
    setSlots([]);
    setProgress(0);
    setError(null);
    // 不再在此重置 zoom：比例由 usePreviewZoomMemory 按文档键恢复，避免每次加载都归 100%。
    setPageInput("1");
    setCurrentPage(1);

    const load = async (): Promise<void> => {
      const [pdfjs, workerModule] = await Promise.all([
        import("pdfjs-dist"),
        import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
      ]);
      pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;
      // data 源会被 pdfjs transfer 到 worker（buffer 变 detached），每次加载复制一份，保证 source 可复用。
      const params =
        "url" in source ? { url: source.url } : { data: new Uint8Array(source.data) };
      const loadingTask = pdfjs.getDocument({
        ...params,
        // 中文等 CID 字体需要 Adobe CMap 才能正确映射字形。
        cMapUrl: "panda-cmaps://local/",
        cMapPacked: true,
        disableAutoFetch: "url" in source,
      });
      loadingTaskRef.current = loadingTask;
      const pdf = await loadingTask.promise;
      if (cancelled) {
        void loadingTask.destroy();
        return;
      }
      documentRef.current = pdf;

      const dimensions: PageSlot[] = [];
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const base = page.getViewport({ scale: 1 });
        dimensions.push({ pageNumber, ratio: base.height / base.width });
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }
      }
      setSlots(dimensions);
      setProgress(pdf.numPages);
    };

    void load().catch((reason: unknown) => {
      if (cancelled) return;
      setError(reason instanceof Error ? reason.message : String(reason));
    });

    return () => {
      cancelled = true;
      void documentRef.current?.cleanup();
      void loadingTaskRef.current?.destroy();
      documentRef.current = null;
      loadingTaskRef.current = null;
    };
  }, [source]);

  // 测量基准页宽 = min(视口可用宽, 820)，固定为 px 供 CSS zoom 连续缩放；
  // 分栏拖动 / 窗口变化时重新测量。视口宽度不随 zoom 改变，故无需监听 zoom。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = (): void => {
      const style = getComputedStyle(el);
      const available =
        el.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight);
      const base = Math.round(available > 0 ? Math.min(available, PAGE_MAX_WIDTH) : PAGE_MAX_WIDTH);
      setBaseWidth((prev) => (prev === base ? prev : base));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 占位元素渲染完成后再观察可见性；否则首帧 children 为空，页面永远不会绘制。
  // zoom 或基准宽变化时重跑：清除已渲染标记并按新宽度重绘（两者均参与依赖）。
  useEffect(() => {
    const host = pagesRef.current;
    const pdf = documentRef.current;
    if (!host || !pdf || slots.length === 0) return;

    let cancelled = false;
    const tasks = new Set<RenderTask>();

    const renderPage = async (target: HTMLElement): Promise<void> => {
      if (target.dataset.rendered) return;
      const pageNumber = Number(target.dataset.page);
      if (!pageNumber) return;
      target.dataset.rendered = "1";
      const page = await pdf.getPage(pageNumber);
      if (cancelled) return;
      // 重绘（缩放变化）时先清掉上一次生成的位图与文字层，保留页面编号标签。
      target.querySelector(".pdf-page-canvas")?.remove();
      target.querySelector(".pdf-text-layer")?.remove();
      const baseViewport = page.getViewport({ scale: 1 });
      // 版面宽度固定 820px，CSS zoom 负责显示缩放；位图按缩放后的实际宽度渲染以保持清晰。
      const width = Math.round((target.clientWidth || PAGE_MAX_WIDTH) * zoom);
      // 至少 2 倍超采样：PDF 内容为位图，按 CSS 像素 1:1 渲染后再放大会发虚。
      const pixelRatio = Math.max(window.devicePixelRatio || 1, 2);
      const scale = (width / baseViewport.width) * pixelRatio;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.className = "pdf-page-canvas";
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = "100%";
      canvas.style.display = "block";
      canvas.setAttribute("aria-label", t("第 {0} 页", pageNumber));
      const context = canvas.getContext("2d");
      if (!context) return;
      const task = page.render({ canvasContext: context, viewport, canvas });
      tasks.add(task);
      try {
        await task.promise;
      } catch (reason) {
        // 取消渲染（切换文档）属于正常流程。
        if (!cancelled) {
          target.dataset.rendered = "";
          console.warn("PDF 页面渲染失败", reason);
        }
        return;
      } finally {
        tasks.delete(task);
      }
      if (cancelled) return;
      target.appendChild(canvas);

      // 文字层：透明可点选，覆盖在位图之上，选中后可直接 Ctrl+C 复制。
      // 用与位图 CSS 盒等宽的视口（scale 使视口宽 = 位图 CSS 宽）保证字形对齐；
      // 祖先 .pdf-pages 的 CSS zoom 同时缩放位图与文字层，任意缩放下都保持对齐。
      const textLayer = document.createElement("div");
      textLayer.className = "pdf-text-layer";
      target.appendChild(textLayer);
      // 文字层显示缩放：CSS 像素 / PDF 用户单位，与位图 display 宽（= clientWidth）一致。
      // 注入 --total-scale-factor 让 .pdf-text-layer 的字号公式按显示宽换算；
      // 祖先 .pdf-pages 的 CSS zoom 同时缩放位图与文字层，任意缩放下仍保持对齐。
      const cssScale = (target.clientWidth || PAGE_MAX_WIDTH) / baseViewport.width;
      textLayer.style.setProperty("--total-scale-factor", String(cssScale));
      const textViewport = page.getViewport({ scale: cssScale });
      try {
        const { TextLayer } = await import("pdfjs-dist");
        const layer = new TextLayer({
          textContentSource: page.streamTextContent(),
          container: textLayer,
          viewport: textViewport,
        });
        await layer.render();
      } catch (reason) {
        // 文字层失败不影响位图显示；该页仅不可选中复制。
        if (!cancelled) console.warn("PDF 文字层渲染失败", reason);
      }
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const target = entry.target as HTMLElement;
          observer.unobserve(target);
          void renderPage(target);
        }
      },
      { root: scrollRef.current, rootMargin: "600px 0px" },
    );
    for (const slot of host.children) {
      const target = slot as HTMLElement;
      if (!target.dataset.page) continue;
      // 重跑（缩放变化）时清除渲染标记，让页面按新宽度重新绘制。
      target.dataset.rendered = "";
      observer.observe(target);
    }

    // 当前页跟踪：连续模式滚动时更新页码输入框与单页模式起始页。见 doc/design.md §13.4。
    // 单页模式只有一页在 DOM 中，滚动同步无意义，且会覆盖键盘/按钮翻页的页码。
    let removeScrollSync: (() => void) | undefined;
    if (viewMode === "continuous") {
      const scroller = scrollRef.current;
      const syncCurrentPage = (): void => {
        if (!scroller) return;
        const scrollerTop = scroller.getBoundingClientRect().top;
        let current = 1;
        for (const child of host.children) {
          const element = child as HTMLElement;
          const page = Number(element.dataset.page);
          if (!page) continue;
          if (element.getBoundingClientRect().top - scrollerTop <= 96) current = page;
          else break;
        }
        // 滚动跟随：输入框显示视口顶部所在页（值不变时 React 跳过渲染）。
        setPageInput((prev) => (prev === String(current) ? prev : String(current)));
        setCurrentPage((prev) => (prev === current ? prev : current));
      };
      scroller?.addEventListener("scroll", syncCurrentPage, { passive: true });
      syncCurrentPage();
      removeScrollSync = () => scroller?.removeEventListener("scroll", syncCurrentPage);
    }

    let lastWidth = host.clientWidth;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const resizeObserver = new ResizeObserver(() => {
      if (cancelled) return;
      const width = host.clientWidth;
      if (Math.abs(width - lastWidth) < 24) return;
      lastWidth = width;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        if (cancelled) return;
        for (const slot of host.children) {
          const target = slot as HTMLElement;
          if (target.dataset.rendered !== "1") continue;
          target.dataset.rendered = "";
          void renderPage(target);
        }
      }, 200);
    });
    resizeObserver.observe(host);

    return () => {
      cancelled = true;
      observer.disconnect();
      resizeObserver.disconnect();
      removeScrollSync?.();
      if (resizeTimer) clearTimeout(resizeTimer);
      for (const task of tasks) task.cancel();
      tasks.clear();
    };
    // 单页模式用当前页作为渲染键；连续模式的当前页由滚动同步驱动，不参与依赖，
    // 否则滚动时 setCurrentPage 会反复重建渲染任务与 IntersectionObserver。
  }, [slots, zoom, baseWidth, viewMode, viewMode === "single" ? currentPage : 0]);

  // 从单页切回连续：先把当前页滚动到视口顶部，再让滚动同步据此更新页码，
  // 否则沿用单页模式的 scrollTop=0 会被同步成第 1 页。
  const previousViewMode = useRef(viewMode);
  useEffect(() => {
    if (previousViewMode.current === "single" && viewMode === "continuous" && total > 0) {
      pagesRef.current
        ?.querySelector<HTMLElement>(`[data-page="${currentPage}"]`)
        ?.scrollIntoView({ block: "start" });
    }
    previousViewMode.current = viewMode;
  }, [viewMode, currentPage, total]);

  const changeZoom = (value: number): void => {
    setZoom(clampZoom(value / 100));
    markManual();
  };

  /** 默认显示：基准页宽容纳在视口内（超过才缩小，不放大）。 */
  const applyDefault = (): void => {
    const percent = zoomToContain(
      scrollRef.current,
      baseWidth,
      Math.round(ZOOM_MIN * 100),
      Math.round(ZOOM_MAX * 100),
      true,
    );
    if (percent !== null) setZoom(clampFitZoom(percent / 100));
    markDefault();
  };

  // 缩放快捷键与工具栏一致：Ctrl += 放大、Ctrl -= 缩小、Ctrl+0 默认显示、Ctrl+滚轮缩放。
  useDiagramZoomShortcuts(
    Math.round(zoom * 100),
    changeZoom,
    {
      min: Math.round(ZOOM_MIN * 100),
      max: Math.round(ZOOM_MAX * 100),
      step: Math.round(ZOOM_STEP * 100),
      onReset: applyDefault,
    },
  );

  /** Fit to width follows viewport size changes. */
  const applyFitWidth = (): void => {
    const percent = zoomToFitWidth(
      scrollRef.current,
      baseWidth,
      Math.round(ZOOM_MIN * 100),
      Math.round(ZOOM_MAX * 100),
      true,
    );
    if (percent !== null) setZoom(clampFitZoom(percent / 100));
    markFitWidth();
  };
  useFitWidthResize(scrollRef, mode, applyFitWidth, baseWidth);

  /** 跳转到指定页（表单提交；越界夹取）。连续模式滚动定位，单页模式切换当前页。 */
  const goToPage = useCallback(
    (raw: string): void => {
      const target = Number.parseInt(raw, 10);
      if (!Number.isFinite(target)) return;
      const bounded = Math.min(Math.max(1, target), Math.max(1, total));
      setPageInput(String(bounded));
      if (viewMode === "single") {
        setCurrentPage(bounded);
        scrollRef.current?.scrollTo({ top: 0 });
      } else {
        pagesRef.current
          ?.querySelector<HTMLElement>(`[data-page="${bounded}"]`)
          ?.scrollIntoView({ block: "start" });
      }
    },
    [total, viewMode],
  );

  /** 上下键直接跳页，不等回车；越界时夹取到首页/末页。 */
  const onPageKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const current = Number.parseInt(pageInput, 10);
    const base = Number.isFinite(current) ? current : 1;
    goToPage(String(base + (event.key === "ArrowUp" ? 1 : -1)));
  };

  /**
   * 预览区聚焦时方向键翻页：Left/PageUp 上一页，Right/PageDown 下一页。
   * 仅单页模式启用；连续模式的方向键留给页面自身滚动。
   */
  const onViewerKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (viewMode !== "single") return;
    const delta =
      event.key === "ArrowLeft" || event.key === "PageUp"
        ? -1
        : event.key === "ArrowRight" || event.key === "PageDown"
          ? 1
          : 0;
    if (delta === 0) return;
    event.preventDefault();
    goToPage(String(currentPage + delta));
  };

  /** 原生数字箭头区域在输入框右侧约 20px；记录点击来源以区分手动输入。 */
  const onPagePointerDown = (event: PointerEvent<HTMLInputElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect();
    pageSpinnerRef.current = event.clientX >= rect.right - 20;
  };

  const onPageValueChange = (value: string): void => {
    setPageInput(value);
    if (!pageSpinnerRef.current) return;
    pageSpinnerRef.current = false;
    goToPage(value);
  };

  if (error) {
    return (
      <div className="pdf-viewer">
        <p className="placeholder">{t("PDF 加载失败：{0}", error)}</p>
      </div>
    );
  }

  return (
    <div className="pdf-stack">
      {total > 0 && (
        <StatusZoomToolbar visible={zoomVisible}>
          <span className="pdf-view-mode-switch">
            <button
              type="button"
              className="icon-button zoom-action-button pdf-view-mode-button"
              data-mode="continuous"
              title={t("连续模式")}
              aria-label={t("连续模式")}
              disabled={viewMode === "continuous"}
              onClick={() => setViewMode("continuous")}
            >
              <Icon name="list" />
            </button>
            <button
              type="button"
              className="icon-button zoom-action-button pdf-view-mode-button"
              data-mode="single"
              title={t("单页模式")}
              aria-label={t("单页模式")}
              disabled={viewMode === "single"}
              onClick={() => setViewMode("single")}
            >
              <Icon name="file" />
            </button>
          </span>
          <span className="statusbar-divider" aria-hidden="true" />
          <form
            className="pdf-page-jump"
            onSubmit={(event) => {
              event.preventDefault();
              goToPage(pageInput);
            }}
          >
            <input
              type="number"
              min={1}
              max={total}
              value={pageInput}
              aria-label={t("跳转到页")}
              style={{ width: `calc(${pageDigits}ch + 28px)` }}
              onPointerDown={onPagePointerDown}
              onKeyDown={onPageKeyDown}
              onBlur={() => { pageSpinnerRef.current = false; }}
              onChange={(event) => onPageValueChange(event.target.value)}
            />
            <span className="pdf-page-total">/ {total} {t("页")}</span>
          </form>
          <span className="statusbar-divider" aria-hidden="true" />
          <DiagramZoomToolbar
            className="pdf-zoom-controls"
            label={t("页面缩放")}
            mode={mode}
            zoom={Math.round(zoom * 100)}
            min={Math.round(ZOOM_MIN * 100)}
            max={Math.round(ZOOM_MAX * 100)}
            step={Math.round(ZOOM_STEP * 100)}
            onZoomChange={changeZoom}
            onFit={applyDefault}
            onFitWidth={applyFitWidth}
          />
          {/* 转换入口暂不展示：保留回调接线，不占用状态栏空间。 */}
          {onConvert && (
            <button
              type="button"
              className="icon-button pdf-convert-button"
              title={t("导出为 Markdown 文件")}
              aria-label={t("转 Markdown")}
              disabled={converting}
              hidden
              onClick={() => {
                setConverting(true);
                void Promise.resolve(onConvert()).finally(() => setConverting(false));
              }}
            >
              <Icon name="export-markdown" />
            </button>
          )}
        </StatusZoomToolbar>
      )}
      <div
        className={`pdf-viewer${invert ? " pdf-invert" : ""}`}
        ref={scrollRef}
        tabIndex={viewMode === "single" ? 0 : -1}
        onKeyDown={onViewerKeyDown}
      >
        {progress === 0 && <p className="placeholder">{t("正在加载 PDF…")}</p>}
        <div className="pdf-pages" ref={pagesRef} style={{ width: baseWidth, zoom }}>
          {(viewMode === "single"
            ? slots.filter((slot) => slot.pageNumber === currentPage)
            : slots
          ).map((slot) => (
            <div
              key={slot.pageNumber}
              className="pdf-page"
              data-page={slot.pageNumber}
              style={{ aspectRatio: `${1 / slot.ratio}` }}
            >
              <span className="pdf-page-label">{slot.pageNumber}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * 打开的 PDF 文档：经 fs.readBase64 读取磁盘字节后交给 PdfPreview 渲染。
 * 路径或修改时间变化（含外部更新）时自动重新加载。
 */
export function PdfDocumentPreview({
  path,
  mtimeMs,
  onConvert,
}: {
  path: string;
  mtimeMs: number;
  /** 转换回调，接收已加载的 PDF 字节，避免重复读盘。 */
  onConvert?: (data: Uint8Array) => Promise<void> | void;
}) {
  const [state, setState] = useState<{ data: Uint8Array } | { error: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState(null);
    void (async () => {
      try {
        const file = await window.panda.fs.readBase64({ path });
        if (cancelled) return;
        // base64 → Uint8Array：pdfjs 的 data 源要求二进制。
        const binary = atob(file.data);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
          bytes[index] = binary.charCodeAt(index);
        }
        setState({ data: bytes });
      } catch (reason) {
        if (!cancelled) {
          setState({ error: reason instanceof Error ? reason.message : String(reason) });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, mtimeMs]);

  // 稳定 source 引用：bytes 加载完成后不再因父组件重渲染而重建。
  const source = useMemo<PdfSource | null>(
    () => (state && "data" in state ? { data: state.data } : null),
    [state],
  );

  // 与 source 同源的字节：供转换回调复用，避免重复读盘。
  const data = state && "data" in state ? state.data : null;

  if (!source || !data) {
    return (
      <div className="pdf-viewer">
        <p className="placeholder">
          {state && "error" in state ? t("PDF 加载失败：{0}", state.error) : t("正在加载 PDF…")}
        </p>
      </div>
    );
  }
  return (
    <PdfPreview
      source={source}
      zoomKey={path}
      onConvert={onConvert ? () => onConvert(data) : undefined}
    />
  );
}
