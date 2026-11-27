import { createContext, useContext } from "react";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";

/**
 * 状态栏预览缩放工具栏的 portal 挂载点。
 * 各内联预览把原本嵌在预览顶部的缩放工具栏 portal 到此容器（见 App 状态栏），
 * 「放大查看」对话框不使用（其工具栏保持在对话框内）。
 */
export const StatusZoomSlotContext = createContext<HTMLElement | null>(null);

export function useStatusZoomSlot(): HTMLElement | null {
  return useContext(StatusZoomSlotContext);
}

/**
 * 预览缩放工具栏包装：visible 且状态栏挂载点已就绪时 portal 到状态栏；否则不渲染。
 * 挂载点随 App 首帧提交后回填（context 更新），故首帧先不渲染，次帧即 portal 生效，
 * 避免工具栏先在预览顶部闪现再跳到状态栏的布局抖动。
 */
export function StatusZoomToolbar({
  visible = true,
  children,
}: {
  visible?: boolean;
  children: ReactNode;
}) {
  const slot = useStatusZoomSlot();
  if (!visible || !slot) return null;
  return createPortal(children, slot);
}
