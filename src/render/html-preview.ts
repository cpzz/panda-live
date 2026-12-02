/**
 * HTML 预览的 iframe 缩放协议。
 *
 * 预览 iframe 加载本地 HTTP 服务的文档，与应用窗口不同源：父窗口无法通过
 * contentDocument 改它的样式。因此缩放分两侧协作：
 *  - 父窗口（HtmlPreviewPane）持有缩放百分比这一唯一数据源，监听快捷键/滚轮并计算新值；
 *  - iframe 内注入的这段脚本监听自身文档的事件转发给父窗口，并接收父窗口下发的
 *    绝对缩放值，作用到 `document.documentElement.style.zoom`。
 * 嵌套 frame（文档系统的左右分栏）中，子 frame 的缩放手势逐级上送；
 * 缩放本身只作用于顶层文档，由浏览器按 CSS zoom 连带 frame，避免双重缩放。
 * 用 postMessage + event.source 校验通信。见 doc/design.md §3.3。
 */

/** 消息前缀，避免与图表沙箱池等其他 postMessage 混淆。 */
const MSG_PREFIX = "panda:html-preview:";
/** 子 → 父：iframe 内的缩放手势（in/out/reset），父据此按步进计算。 */
export const MSG_ZOOM_GESTURE = `${MSG_PREFIX}gesture`;
/** 子 → 父：iframe 脚本已就绪，可接收当前缩放值。 */
export const MSG_ZOOM_READY = `${MSG_PREFIX}ready`;
/** 父 → 子：应用绝对缩放百分比。 */
export const MSG_ZOOM_APPLY = `${MSG_PREFIX}apply`;
/**
 * 子 → 父：iframe 内发生了指针按下。iframe 是独立 browsing context，内部点击
 * 不冒泡到父文档，父窗口据此补发事件以关闭工作区菜单等浮层。
 */
export const MSG_PREVIEW_POINTER = `${MSG_PREFIX}pointer`;
/** 父 → 子：请求按内容宽度铺满（页宽显示）。 */
export const MSG_FIT_WIDTH_REQUEST = `${MSG_PREFIX}fit-width-request`;
/** 子 → 父：页宽显示已应用，回报所用缩放百分比（父据此同步工具栏/记忆）。 */
export const MSG_FIT_WIDTH_RESULT = `${MSG_PREFIX}fit-width-result`;
/** 子 → 父：页面内链接点击，携带已由父进程改写为绝对的 URL。 */
export const MSG_NAVIGATE = `${MSG_PREFIX}navigate`;
/** 子 → 父：iframe 内按下 Ctrl/Cmd+F，父窗口据此打开查找面板。 */
export const MSG_FIND_SHORTCUT = `${MSG_PREFIX}find-shortcut`;
/** 父 → 子：在 iframe 文档内执行查找。 */
export const MSG_FIND_REQUEST = `${MSG_PREFIX}find-request`;
/** 子 → 父：iframe 文档内查找结果。 */
export const MSG_FIND_RESULT = `${MSG_PREFIX}find-result`;

export const HTML_ZOOM_MIN = 30;
export const HTML_ZOOM_MAX = 500;
export const HTML_ZOOM_STEP = 10;
export const HTML_ZOOM_DEFAULT = 100;

export function clampHtmlZoom(value: number, precise = false): number {
  const bounded = Math.min(HTML_ZOOM_MAX, Math.max(HTML_ZOOM_MIN, value));
  return precise ? bounded : Math.round(bounded);
}

/**
 * 生成注入 iframe 文档的缩放脚本（不含 <script> 标签）。
 * 常量内联为字面量，使脚本在预览文档中独立可用。
 */
export function htmlPreviewInjectScript(): string {
  return `
(function () {
  "use strict";
  var GESTURE = ${JSON.stringify(MSG_ZOOM_GESTURE)};
  var READY = ${JSON.stringify(MSG_ZOOM_READY)};
  var APPLY = ${JSON.stringify(MSG_ZOOM_APPLY)};
  var POINTER = ${JSON.stringify(MSG_PREVIEW_POINTER)};
  var FIT_REQ = ${JSON.stringify(MSG_FIT_WIDTH_REQUEST)};
  var FIT_RES = ${JSON.stringify(MSG_FIT_WIDTH_RESULT)};
  var NAV = ${JSON.stringify(MSG_NAVIGATE)};
  var FIND_SHORT = ${JSON.stringify(MSG_FIND_SHORTCUT)};
  var FIND_REQ = ${JSON.stringify(MSG_FIND_REQUEST)};
  var FIND_RES = ${JSON.stringify(MSG_FIND_RESULT)};
  var MIN = ${HTML_ZOOM_MIN};
  var MAX = ${HTML_ZOOM_MAX};

  function send(action) {
    try { window.parent.postMessage({ type: GESTURE, action: action }, "*"); } catch (e) {}
  }
  var fitWidth = false;
  var fitAvail = -1;
  var fitFrame = 0;
  function setZoom(value) {
    document.documentElement.style.zoom = String(value / 100);
  }
  function apply(zoom) {
    fitWidth = false;
    fitAvail = -1;
    setZoom(Math.min(MAX, Math.max(MIN, Number(zoom) || 100)));
  }
  // Measure the body's natural content width without the viewport-width floor.
  function measureContentWidth() {
    var body = document.body;
    if (!body) return document.documentElement.scrollWidth;
    var width = body.style.getPropertyValue("width");
    var priority = body.style.getPropertyPriority("width");
    body.style.setProperty("width", "fit-content", "important");
    var style = getComputedStyle(body);
    var contentWidth = body.scrollWidth + (Number.parseFloat(style.marginLeft) || 0) + (Number.parseFloat(style.marginRight) || 0);
    if (width) body.style.setProperty("width", width, priority);
    else body.style.removeProperty("width");
    return contentWidth > 0 ? contentWidth : document.documentElement.scrollWidth;
  }
  function doFitWidth(force) {
    fitWidth = true;
    var avail = document.documentElement.clientWidth;
    if (!force && avail === fitAvail) return;
    fitAvail = avail;
    document.documentElement.style.zoom = "";
    var contentWidth = measureContentWidth();
    var fit = 100;
    if (contentWidth > 0 && avail > 0) fit = Math.min(MAX, Math.max(MIN, (avail / contentWidth) * 100));
    setZoom(fit);
    try { window.parent.postMessage({ type: FIT_RES, zoom: fit }, "*"); } catch (e) {}
  }
  function scheduleFitWidth(force) {
    if (!fitWidth) return;
    cancelAnimationFrame(fitFrame);
    fitFrame = requestAnimationFrame(function () { doFitWidth(force); });
  }

  var findMarks = [];
  function reportFind(count, token, active) {
    try { window.parent.postMessage({ type: FIND_RES, count: count, token: token, active: active || 0 }, "*"); } catch (e) {}
  }
  function clearFind() {
    for (var i = 0; i < findMarks.length; i += 1) {
      var mark = findMarks[i];
      var holder = mark.parentNode;
      if (!holder) continue;
      while (mark.firstChild) holder.insertBefore(mark.firstChild, mark);
      holder.removeChild(mark);
      holder.normalize();
    }
    findMarks = [];
  }
  function collectFind(term, options) {
    var hits = [];
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      var node = walker.currentNode;
      var parent = node.parentElement;
      if (!parent || parent.closest("script, style")) continue;
      if (typeof parent.className === "string" && parent.className.indexOf("panda-html-find") >= 0) continue;
      var text = node.nodeValue || "";
      var hay = options.caseSensitive ? text : text.toLowerCase();
      var needle = options.caseSensitive ? term : term.toLowerCase();
      var regex = null;
      if (options.regex) {
        try { regex = new RegExp(term, options.caseSensitive ? "g" : "gi"); } catch (e) { return hits; }
      }
      var from = 0;
      while (from <= hay.length) {
        var index = -1;
        var length = 0;
        if (regex) {
          regex.lastIndex = from;
          var found = regex.exec(hay);
          if (!found || found[0].length === 0) break;
          index = found.index;
          length = found[0].length;
        } else {
          index = hay.indexOf(needle, from);
          length = needle.length;
        }
        if (index < 0 || length === 0) break;
        hits.push({ node: node, start: index, end: index + length });
        from = index + length;
      }
    }
    return hits;
  }
  function runFind(payload) {
    clearFind();
    var term = String(payload.query || "");
    if (!term) { reportFind(0, payload.token, 0); return; }
    var options = payload.options || {};
    var hits = collectFind(term, options);
    if (hits.length > 0) {
      var byNode = new Map();
      hits.forEach(function (hit, index) {
        if (!byNode.has(hit.node)) byNode.set(hit.node, []);
        byNode.get(hit.node).push({ start: hit.start, end: hit.end, index: index });
      });
      byNode.forEach(function (items, node) {
        items.sort(function (a, b) { return b.start - a.start; });
        items.forEach(function (item) {
          var range = document.createRange();
          range.setStart(node, item.start);
          range.setEnd(node, item.end);
          var mark = document.createElement("mark");
          mark.className = "panda-html-find";
          mark.setAttribute("data-find-index", String(item.index));
          try { range.surroundContents(mark); findMarks.push(mark); } catch (e) {}
        });
      });
      var total = hits.length;
      var active = ((Number(payload.step) || 0) % total + total) % total;
      var current = document.querySelector('[data-find-index="' + active + '"]');
      if (current) {
        current.className = "panda-html-find panda-html-find-active";
        current.scrollIntoView({ block: "center" });
      }
      reportFind(total, payload.token, active);
    } else {
      reportFind(0, payload.token, 0);
    }
  }

  // Only cross-origin http(s) links are handed to the parent for the system browser.
  // Relative and same-origin links are left to the page itself: RoboHelp and other
  // document systems use them for in-page/section navigation and dynamic topic loading.
  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!target || target.nodeType !== 1) target = target ? target.parentElement : null;
    if (!target || !target.closest) return;
    var anchor = target.closest("a[href], area[href]");
    if (!anchor) return;
    var href = anchor.getAttribute("href") || "";
    if (!href) return;
    var absolute;
    try { absolute = new URL(href, document.baseURI); } catch (e) { return; }
    if (absolute.protocol !== "http:" && absolute.protocol !== "https:") return;
    if (absolute.origin === window.location.origin) return;
    event.preventDefault();
    try { window.parent.postMessage({ type: NAV, href: absolute.href }, "*"); } catch (e) {}
  }, true);

  // 嵌套 frame：子 frame 的缩放手势逐级上送，直到最外层 iframe 发给应用窗口。
  // 只转发 GESTURE；FIT_RES/FIND_RES 等结果消息不转发，避免应用窗口误把子 frame 的结果当成顶层结果。
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || typeof data !== "object") return;
    if (event.source !== window.parent) {
      if (data.type === GESTURE) {
        try { window.parent.postMessage(data, "*"); } catch (e) {}
      }
      return;
    }
    if (data.type === APPLY) apply(data.zoom);
    else if (data.type === FIT_REQ) doFitWidth();
    else if (data.type === FIND_REQ) runFind(data);
  });
  window.addEventListener("resize", function () { scheduleFitWidth(false); });
  window.addEventListener("load", function () { scheduleFitWidth(true); });
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(function () { scheduleFitWidth(false); }).observe(document.documentElement);
  }

  // iframe 是独立 browsing context，内部点击不会冒泡到父文档。用捕获阶段
  // 监听并通知父窗口，父窗口据此关闭工作区菜单等"点击外部关闭"浮层。
  window.addEventListener("pointerdown", function () {
    try { window.parent.postMessage({ type: POINTER }, "*"); } catch (e) {}
  }, true);

  window.addEventListener("keydown", function (event) {
    if (!(event.ctrlKey || event.metaKey)) return;
    var key = event.key;
    if (key === "=" || key === "+") { event.preventDefault(); send("in"); }
    else if (key === "-" || key === "_") { event.preventDefault(); send("out"); }
    else if (key === "0") { event.preventDefault(); send("reset"); }
    else if (key === "f" || key === "F") {
      event.preventDefault();
      try { window.parent.postMessage({ type: FIND_SHORT }, "*"); } catch (e) {}
    }
  });

  window.addEventListener("wheel", function (event) {
    if (!(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    send(event.deltaY < 0 ? "in" : "out");
  }, { passive: false });

  try { window.parent.postMessage({ type: READY }, "*"); } catch (e) {}
})();
`.trim();
}

/**
 * 把缩放脚本注入用户 HTML 文档，由本地 HTTP 服务作为入口文档返回。
 * 优先插到 </body> 前，其次 </html> 前，都没有则追加到末尾（兼容 HTML 片段）。
 */
const FIND_STYLE =
  "<style>.panda-html-find{background:#ffe08a;color:#111;border-radius:2px;}" +
  ".panda-html-find-active{background:#ff9f43;color:#111;outline:1px solid #d97706;}</style>";

export function buildHtmlPreviewDoc(source: string): string {
  const script = `${FIND_STYLE}<script>${htmlPreviewInjectScript()}</script>`;
  const lowered = source.toLowerCase();
  const bodyIdx = lowered.lastIndexOf("</body");
  if (bodyIdx >= 0) return source.slice(0, bodyIdx) + script + source.slice(bodyIdx);
  const htmlIdx = lowered.lastIndexOf("</html");
  if (htmlIdx >= 0) return source.slice(0, htmlIdx) + script + source.slice(htmlIdx);
  return source + script;
}
