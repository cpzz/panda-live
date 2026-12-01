import { t } from "../i18n";

/** 放大查看请求事件：Markdown 内嵌图片与 PlantUML/Mermaid SVG 共用。 */
export const VIEWER_OPEN_EVENT = "panda-viewer-open";

/**
 * 旧事件名：仅在 HMR 热更新导致新旧模块混用时保留兼容。
 * 新代码不应直接使用；openViewer 会同时派发旧事件以唤醒尚未刷新的 App 监听器。
 */
export const DIAGRAM_OPEN_EVENT = "panda-diagram-open";
export const IMAGE_OPEN_EVENT = "panda-image-open";

/** 放大查看的载荷：图片取当前 src/alt，图表取已消毒的 SVG 字符串。 */
export type ViewerOpenDetail =
  | { kind: "image"; src: string; alt?: string }
  | { kind: "svg"; svg: string };

export function openViewer(detail: ViewerOpenDetail): void {
  window.dispatchEvent(new CustomEvent(VIEWER_OPEN_EVENT, { detail }));
  // 兼容尚未热更新的旧监听器：载荷形状与旧版保持一致。
  if (detail.kind === "svg") {
    window.dispatchEvent(new CustomEvent(DIAGRAM_OPEN_EVENT, { detail: { svg: detail.svg } }));
  } else {
    window.dispatchEvent(
      new CustomEvent(IMAGE_OPEN_EVENT, { detail: { src: detail.src, alt: detail.alt } }),
    );
  }
}

/** 放大查看按钮图标：与全局线性图标（Lucide）风格一致。 */
const EXPAND_ICON =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline><line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line></svg>';

/**
 * 给可放大内容挂右上角悬停放大按钮。
 * 载荷在点击时才解析：图片 src 可能是异步解析的相对路径，也可能被大图占位替换。
 * 调用方需让宿主成为定位上下文（position: relative）。
 */
export function attachViewerExpandButton(
  host: HTMLElement,
  resolveDetail: () => ViewerOpenDetail | null,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "diagram-expand";
  button.setAttribute("aria-label", t("放大查看"));
  button.title = t("放大查看");
  button.innerHTML = EXPAND_ICON;
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const detail = resolveDetail();
    if (detail) openViewer(detail);
  });
  host.append(button);
  return button;
}
