/**
 * 把元素滚动到其滚动容器的指定高度比例处（默认约 1/3）。
 *
 * `scrollIntoView({ block: "start" | "center" })` 只能贴顶/居中，
 * 大纲跳转需要把目标行留在视口上方一点、留出阅读上下文，因此手动计算 scrollTop。
 * 从元素向上找到第一个真正可滚动的祖先作为容器；找不到时退回原生 scrollIntoView。
 *
 * 见 doc/design.md §15.1。
 */
export function scrollElementToRatio(element: HTMLElement, ratio = 1 / 3): void {
  let container: HTMLElement | null = element.parentElement;
  while (container) {
    const style = window.getComputedStyle(container);
    const overflowY = style.overflowY;
    const scrollable = overflowY === "auto" || overflowY === "scroll";
    if (scrollable && container.scrollHeight > container.clientHeight) break;
    container = container.parentElement;
  }
  if (!container) {
    element.scrollIntoView({ block: "center", behavior: "smooth" });
    return;
  }
  const rect = container.getBoundingClientRect();
  const target = element.getBoundingClientRect();
  container.scrollTo({
    top: ratioScrollTop(container.scrollTop, target.top - rect.top, rect.height, ratio),
    behavior: "smooth",
  });
}

/**
 * 计算目标滚动位置：让元素落在容器高度的 ratio 处，且不低于顶部。
 * 拆成纯函数便于在无 DOM 环境下验证 1/3 定位。
 */
export function ratioScrollTop(
  scrollTop: number,
  elementOffsetFromTop: number,
  containerHeight: number,
  ratio = 1 / 3,
): number {
  return Math.max(0, scrollTop + elementOffsetFromTop - containerHeight * ratio);
}

/**
 * CodeMirror `scrollIntoView({ y: "start", yMargin })` 的 margin：让目标行
 * 落在视口高度的 ratio 处。与 ratioScrollTop 同一套 1/3 语义，拆出便于测试。
 * CodeMirror 要求 yMargin 小于编辑器高度，故最多取 height - 1。
 */
export function ratioMargin(height: number, ratio = 1 / 3): number {
  return Math.min(Math.max(0, height * ratio), Math.max(0, height - 1));
}

/** 当前滚动位置在可滚动范围中的比例；内容未溢出时返回 null。 */
export function elementScrollRatio(element: HTMLElement): number | null {
  const max = element.scrollHeight - element.clientHeight;
  if (max <= 0) return null;
  return Math.min(1, Math.max(0, element.scrollTop / max));
}

/** 把比例换算为目标元素的 scrollTop，并钳到其可滚动范围。 */
export function scrollTopForRatio(element: HTMLElement, ratio: number): number {
  const max = Math.max(0, element.scrollHeight - element.clientHeight);
  const safeRatio = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  return Math.min(max, Math.max(0, safeRatio * max));
}

/**
 * 预览块与源码行的对应几何信息。top/bottom 相对滚动内容顶部（已含 scrollTop）。
 * data-src-line / data-src-end-line 提供 start/end，getBoundingClientRect 提供像素位置。
 */
export interface LineAnchorGeometry {
  start: number;
  end: number;
  top: number;
  bottom: number;
}

function lineDistance(line: number, start: number, end: number): number {
  if (line < start) return start - line;
  if (line > end) return line - end;
  return 0;
}

/** 返回块级范围与源码行号最接近的锚点下标；没有锚点时返回 null。 */
export function nearestAnchorForLine(
  anchors: readonly LineAnchorGeometry[],
  line: number,
): number | null {
  let best: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < anchors.length; index += 1) {
    const anchor = anchors[index];
    if (!anchor) continue;
    const distance = lineDistance(line, anchor.start, anchor.end);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
      if (distance === 0) break;
    }
  }
  return best;
}

/** 返回纵向中心最接近给定内容坐标的锚点下标；用于预览视口中心反查源码行。 */
export function nearestAnchorForViewport(
  anchors: readonly LineAnchorGeometry[],
  center: number,
): number | null {
  let best: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < anchors.length; index += 1) {
    const anchor = anchors[index];
    if (!anchor) continue;
    const distance = Math.abs((anchor.top + anchor.bottom) / 2 - center);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Find the anchor whose top edge is closest to a viewport marker.
 *
 * Source-to-preview sync places an anchor's *top* at the viewport ratio, so the
 * reverse lookup must use the same edge. Comparing centers maps tall blocks to
 * an earlier line and makes the two panes pull each other back and forth.
 */
export function nearestAnchorForViewportTop(
  anchors: readonly LineAnchorGeometry[],
  y: number,
): number | null {
  let best: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < anchors.length; index += 1) {
    const anchor = anchors[index];
    if (!anchor) continue;
    const distance = Math.abs(anchor.top - y);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Return anchors whose source line ranges advance strictly in DOM order.
 *
 * MyST directive expansion reuses relative line numbers (1, 6, ...) for generated
 * children. Those anchors can sit at the bottom of the preview while still
 * pointing at line 1, which makes reverse sync jump to the top of the document.
 * Strictly increasing starts also drops nested fragments that share a line.
 */
export function monotonicAnchorIndices(anchors: readonly LineAnchorGeometry[]): number[] {
  const indices: number[] = [];
  let lastStart = 0;
  for (let index = 0; index < anchors.length; index += 1) {
    const anchor = anchors[index];
    if (!anchor || anchor.end < anchor.start || anchor.start <= lastStart) continue;
    indices.push(index);
    lastStart = anchor.start;
  }
  return indices;
}
