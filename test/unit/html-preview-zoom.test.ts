import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import {
  buildHtmlPreviewDoc,
  clampHtmlZoom,
  HTML_ZOOM_DEFAULT,
  HTML_ZOOM_MAX,
  HTML_ZOOM_MIN,
  htmlPreviewInjectScript,
  MSG_FIT_WIDTH_REQUEST,
  MSG_PREVIEW_POINTER,
  MSG_ZOOM_APPLY,
  MSG_ZOOM_GESTURE,
  MSG_ZOOM_READY,
} from "../../src/render/html-preview";

describe("HTML 预览缩放协议", () => {
  it("注入脚本内联了消息类型与范围常量，且监听键盘/滚轮", () => {
    const script = htmlPreviewInjectScript();
    expect(script).toContain(MSG_ZOOM_GESTURE);
    expect(script).toContain(MSG_ZOOM_READY);
    expect(script).toContain(MSG_ZOOM_APPLY);
    expect(script).toContain(String(HTML_ZOOM_MIN));
    expect(script).toContain(String(HTML_ZOOM_MAX));
    expect(script).toContain('addEventListener("keydown"');
    expect(script).toContain('addEventListener("wheel"');
    expect(script).toContain("document.documentElement.style.zoom");
    // 校验来源，避免被其他 postMessage 伪造手势。
    expect(script).toContain("event.source !== window.parent");
    // 嵌套 frame：手势逐级上送；缩放只作用于顶层，不在子 frame 上重复设置 zoom。
    expect(script).toContain("data.type === GESTURE");
    expect(script).not.toContain('querySelectorAll("iframe, frame")');
  });

  it("注入脚本在捕获阶段转发 iframe 内点击事件", () => {
    const script = htmlPreviewInjectScript();
    expect(script).toContain(MSG_PREVIEW_POINTER);
    expect(script).toContain('addEventListener("pointerdown"');
    // 捕获阶段监听：即使页面脚本 stopPropagation 也能转发。
    expect(script).toMatch(/addEventListener\("pointerdown"[\s\S]*?\}, true\)/);
    expect(script).toContain("postMessage({ type: POINTER }");
  });

  it("页宽显示随 iframe 视口变化重算，手动缩放后停止跟随", () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      runScripts: "outside-only",
    });
    const { window } = dom;
    let available = 400;
    let resizeCallback: (() => void) | undefined;
    let animationFrame: FrameRequestCallback | undefined;
    Object.defineProperty(window.document.documentElement, "clientWidth", {
      configurable: true,
      get: () => available,
    });
    Object.defineProperty(window.document.documentElement, "scrollWidth", {
      configurable: true,
      value: 800,
    });
    window.postMessage = vi.fn();
    window.requestAnimationFrame = (callback) => {
      animationFrame = callback;
      return 1;
    };
    window.cancelAnimationFrame = (): void => {
      animationFrame = undefined;
    };
    window.ResizeObserver = class {
      constructor(callback: () => void) {
        resizeCallback = callback;
      }
      observe(): void {}
    } as unknown as typeof ResizeObserver;
    window.eval(htmlPreviewInjectScript());

    const send = (type: string, zoom?: number): void => {
      const event = new window.MessageEvent("message", { data: { type, zoom } });
      Object.defineProperty(event, "source", { value: window });
      window.dispatchEvent(event);
    };

    const runFrame = (): void => {
      const callback = animationFrame;
      animationFrame = undefined;
      callback?.(0);
    };

    send(MSG_FIT_WIDTH_REQUEST);
    expect(window.document.documentElement.style.zoom).toBe("0.5");
    available = 600;
    resizeCallback?.();
    runFrame();
    expect(window.document.documentElement.style.zoom).toBe("0.75");

    send(MSG_ZOOM_APPLY, 110);
    expect(window.document.documentElement.style.zoom).toBe("1.1");
    available = 700;
    resizeCallback?.();
    runFrame();
    expect(window.document.documentElement.style.zoom).toBe("1.1");
    window.close();
  });

  it("注入脚本插到 </body> 之前，保留原文档内容", () => {
    const source = "<!doctype html><html><body><h1>Hi</h1></body></html>";
    const built = buildHtmlPreviewDoc(source);
    expect(built.indexOf("<script>")).toBeLessThan(built.indexOf("</body>"));
    expect(built).toContain("<h1>Hi</h1>");
    expect(built).toMatch(/<\/body><\/html>$/);
  });

  it("无 </body> 时插到 </html> 之前；纯片段追加到末尾", () => {
    const noBody = "<html><p>only</p></html>";
    const builtNoBody = buildHtmlPreviewDoc(noBody);
    expect(builtNoBody.indexOf("<script>")).toBeLessThan(builtNoBody.indexOf("</html>"));

    const fragment = "<div>frag</div>";
    const builtFragment = buildHtmlPreviewDoc(fragment);
    expect(builtFragment.startsWith(fragment)).toBe(true);
    expect(builtFragment).toContain("<script>");
  });

  it("缩放值被 clamp 到 [30, 500] 且取整", () => {
    expect(clampHtmlZoom(HTML_ZOOM_DEFAULT)).toBe(100);
    expect(clampHtmlZoom(1)).toBe(HTML_ZOOM_MIN);
    expect(clampHtmlZoom(9999)).toBe(HTML_ZOOM_MAX);
    expect(clampHtmlZoom(105.6)).toBe(106);
  });

  it("页宽适配可保留精确百分比", () => {
    expect(clampHtmlZoom(105.6, true)).toBe(105.6);
    expect(clampHtmlZoom(1, true)).toBe(HTML_ZOOM_MIN);
    expect(clampHtmlZoom(9999, true)).toBe(HTML_ZOOM_MAX);
  });
});
