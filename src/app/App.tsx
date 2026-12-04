import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent as ReactDragEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent } from "react";
import type { EditorState } from "@codemirror/state";
import { renderMarkdownToHtml } from "../formats/markdown/preview";
import { parseMarkdown } from "../formats/markdown/parse";
import { buildOutline, formatSupportsOutline, type OutlineItem } from "../formats/outline";
import { isBinaryFormat } from "../formats/registry";
import { EMPTY_PROBLEMS, problemStore, type Problem } from "../services/problem-store";
import { mathOptionsSignature } from "../services/math-settings";
import { formatHasPreview, getFormatEntry, refreshExtensionFormats } from "../extensions/registry";
import { sanitizeHtml } from "../render/html";
import {
  clampHtmlZoom,
  HTML_ZOOM_DEFAULT,
  HTML_ZOOM_MAX,
  HTML_ZOOM_MIN,
  HTML_ZOOM_STEP,
  MSG_FIND_SHORTCUT,
  MSG_FIT_WIDTH_REQUEST,
  MSG_FIT_WIDTH_RESULT,
  MSG_NAVIGATE,
  MSG_PREVIEW_POINTER,
  MSG_ZOOM_APPLY,
  MSG_ZOOM_GESTURE,
  MSG_ZOOM_READY,
} from "../render/html-preview";
import { RenderedMarkdown } from "./RenderedMarkdown";
import {
  DocumentManager,
  type DocumentState,
  type EditorMode,
} from "../services/document-manager";
import { settingsStore } from "../services/settings-store";
import { confirmDialog, hasPendingConfirmDialog, requestConfirm } from "../services/confirm-dialog";
import { GitStore } from "../services/git-store";
import type { SearchMode, SearchOptions, SearchRequest } from "../services/search";
import { WorkspaceStore } from "../services/workspace-store";
import { SourceEditor, type DiffLineMarker, type SelectionInfo, type SourceLanguage } from "../source/codemirror";
import { sourceLanguageForFormat } from "../source/language";
import { renderMathml } from "../render/math/mathml";
import {
  applyDiagramMemoryLimit,
  currentDiagramTheme,
  getDiagramService,
  onDiagramThemeChange,
} from "../render/diagram";
import type { DraftEntry, RecentEntry, SessionState } from "../shared/ipc";
import type { CompileResult, EngineStatus } from "../shared/ipc";
import { themeUsesDarkColors, type Settings } from "../shared/settings";
import { FEATURES, PRODUCT_NAME, IS_LITE } from "../shared/product";
import { describeError } from "../shared/errors";
import { pathKey } from "../utils/paths";
import { getLocale, localeTag, resolveLocale, setLocale, t } from "../i18n";
import { RecoveryDialog } from "./RecoveryDialog";
import { ConfirmDialogHost } from "./ConfirmDialog";
import { DiffControls, type DiffListItem } from "./DiffControls";
import { diffLineMarkers, describeHunk, useDocumentDiff } from "./useDocumentDiff";
import { hunkAnchorLine, type DiffHunk } from "../diff/compute";
import type { PreviewDiffModel } from "../diff/preview";
import { DEFAULT_DOC_DIFF, type DiffViewMode, type DocDiffState } from "../shared/diff";
import {
  elementScrollRatio,
  monotonicAnchorIndices,
  nearestAnchorForLine,
  nearestAnchorForViewportTop,
  ratioScrollTop,
  scrollElementToRatio,
  scrollTopForRatio,
  type LineAnchorGeometry,
} from "../shared/scroll";
import { Icon, PandaMark, fileIconForPath, type IconName } from "./icons";
import { OutlinePanel } from "./OutlinePanel";
import { PdfPreview, PdfDocumentPreview } from "./PdfPreview";
import { OfficeDocumentPreview } from "./OfficePreview";
import { StatusZoomSlotContext, StatusZoomToolbar } from "./status-zoom-slot";
import {
  DiagramZoomToolbar,
  DiagramViewerDialog,
  diagramViewerWidth,
  useDiagramZoomShortcuts,
} from "./DiagramViewerDialog";
import { usePreviewZoomMemory, usePreviewZoomSync } from "./zoom-memory";
import { svgNaturalWidth } from "../render/diagram/sanitize";
import {
  DIAGRAM_OPEN_EVENT,
  IMAGE_OPEN_EVENT,
  VIEWER_OPEN_EVENT,
  type ViewerOpenDetail,
} from "../shared/viewer-events";
import { PerformanceOverlay } from "./PerformanceOverlay";
import { ProblemPanel } from "./ProblemPanel";
import { SettingsDialog } from "./SettingsDialog";
import { SIDEBAR_TAB_ICON, WorkspacePanel, type SidebarTab } from "./WorkspacePanel";
import { GitPanel } from "./GitPanel";
import { WysiwygPane } from "./WysiwygPane";
import { GitPane } from "./GitPane";
import { PreviewSearchPanel } from "./PreviewSearchPanel";

const MODE_LABELS: Record<EditorMode, string> = {
  wysiwyg: "所见即所得",
  source: "源码",
  split: "分栏",
  preview: "预览",
  git: "Git 差异",
};

const MODE_ICONS: Record<EditorMode, IconName> = {
  wysiwyg: "pencil",
  source: "code",
  split: "split",
  preview: "eye",
  git: "git",
};

/** 通知类型与重要级别的显示文案。 */
const NOTICE_KIND_LABELS = { info: "信息", error: "错误" } as const;
const NOTICE_LEVEL_LABELS = {
  low: { zh: "低", en: "Low" },
  medium: { zh: "中", en: "Medium" },
  high: { zh: "高", en: "High" },
} as const;

/** macOS 使用 Cmd+F；系统占用 Cmd+H，替换只通过搜索面板进入。 */
const IS_MAC = typeof navigator !== "undefined" && navigator.platform.startsWith("Mac");

const ENCODING_LABELS: Record<string, string> = {
  "utf-8": "UTF-8",
  "utf-8-bom": "UTF-8 (BOM)",
  "utf-16le": "UTF-16 LE",
  "utf-16be": "UTF-16 BE",
  unknown: "未知编码",
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleString(localeTag(), { hour12: false });
}

/** 通知历史里的时间列：只显示时分秒。 */
function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString(localeTag(), { hour12: false });
}

const EMPTY_DIFF_HUNKS: DiffHunk[] = [];

/** 预览面板滚动位置记忆：key = document.id；tab 切换时恢复。 */
const previewScrollMem = new Map<string, number>();

/** 计算文本行数；末尾换行不额外计入一行，与 diff 的行号口径一致。 */
function textLineCount(text: string): number {
  if (!text) return 1;
  const normalized = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  return normalized.split("\n").length;
}

interface SavedEditorState {
  state: EditorState;
  revision: number;
  language: SourceLanguage;
}

/** 内容宽度与滑块刻度的旧实现已移除；图表/图片缩放快捷键见 useDiagramZoomShortcuts。 */

function SourcePane({
  document,
  mode,
  searchRequest,
  jump,
  tabSize,
  insertSpaces,
  showLineNumbers,
  diffMarkers,
  onChange,
  onSelection,
  onFolds,
  editorApiRef,
}: {
  document: DocumentState;
  mode: EditorMode;
  searchRequest: SearchRequest | null;
  jump: { line: number; column: number; token: number; ratio?: number } | null;
  tabSize: number;
  /** Tab 键输出空格（false = 硬制表符）。 */
  insertSpaces: boolean;
  showLineNumbers: boolean;
  diffMarkers: readonly DiffLineMarker[];
  onChange(content: string): void;
  onSelection(info: SelectionInfo): void;
  onFolds(lines: number[]): void;
  /** 供 App 的分栏行号锚点读取视口行、反向只滚动源码。 */
  editorApiRef?: MutableRefObject<SourceEditor | null>;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<SourceEditor | null>(null);
  const savedRef = useRef(new Map<string, SavedEditorState>());
  const cursorRef = useRef(document.cursor);
  cursorRef.current = document.cursor;
  const foldsRef = useRef(document.folds);
  foldsRef.current = document.folds;
  const appliedFoldsRef = useRef<string | null>(null);
  /** 已消费的查找请求 token；模式切换不应重放旧请求。 */
  const handledSearchRef = useRef(0);
  /** 上一次编辑模式；切换模式时关闭源码查找面板。 */
  const previousModeRef = useRef(mode);

  /** 把已保存的折叠行应用到编辑器（创建或切换标签重建时）。 */
  const applySavedFolds = (): void => {
    const editor = editorRef.current;
    const folds = foldsRef.current;
    if (!editor || !folds || folds.length === 0) return;
    appliedFoldsRef.current = folds.join(",");
    editor.setFolds(folds);
  };
  const lastRef = useRef<{
    id: string;
    revision: number;
    mode: EditorMode;
    language: SourceLanguage;
  } | null>(null);
  const callbacksRef = useRef({ onChange, onSelection, onFolds });
  callbacksRef.current = { onChange, onSelection, onFolds };
  const diffMarkersRef = useRef(diffMarkers);
  diffMarkersRef.current = diffMarkers;
  const [gotoOpen, setGotoOpen] = useState(false);
  const [gotoValue, setGotoValue] = useState("");

  const language: SourceLanguage = sourceLanguageForFormat(document.format);

  useEffect(() => {
    return () => {
      editorRef.current?.destroy();
      editorRef.current = null;
      if (editorApiRef) editorApiRef.current = null;
    };
  }, []);

  // 会话恢复：折叠数据可能在编辑器创建后经 patchDocument 才到位，单独响应。
  useEffect(() => {
    const folds = document.folds;
    if (!folds || folds.length === 0) return;
    const key = folds.join(",");
    if (appliedFoldsRef.current === key || !editorRef.current) return;
    appliedFoldsRef.current = key;
    editorRef.current.setFolds(folds);
  }, [document.folds]);

  // 设置变更即时应用到现有编辑器。
  useEffect(() => {
    editorRef.current?.setTabSize(tabSize);
  }, [tabSize]);

  useEffect(() => {
    editorRef.current?.setInsertSpaces(insertSpaces);
  }, [insertSpaces]);

  useEffect(() => {
    editorRef.current?.setShowLineNumbers(showLineNumbers);
  }, [showLineNumbers]);

  // diff 行标记随对比结果更新；重置编辑器后由重建分支补回。
  useEffect(() => {
    editorRef.current?.setDiffMarkers(diffMarkers);
  }, [diffMarkers]);

  // Ctrl/Cmd+G 跳转行；不依赖 window.prompt（Electron 不支持）。见 §11.5。
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "g") {
        event.preventDefault();
        setGotoValue("");
        setGotoOpen(true);
      }
    };
    host.addEventListener("keydown", onKeyDown, true);
    return () => {
      host.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);

  // 跳转行浮层：Esc 取消，不需要额外的取消按钮。
  useEffect(() => {
    if (!gotoOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setGotoOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [gotoOpen]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let editor = editorRef.current;
    if (!editor) {
      editor = new SourceEditor({
        parent: host,
        doc: document.content,
        readOnly: document.readOnly,
        language,
        tabSize,
        insertSpaces,
        showLineNumbers,
        onChange: (content) => callbacksRef.current.onChange(content),
        onSelection: (info) => callbacksRef.current.onSelection(info),
        onFolds: (lines) => callbacksRef.current.onFolds(lines),
      });
      editorRef.current = editor;
      if (editorApiRef) editorApiRef.current = editor;
      if (cursorRef.current) editor.setCursor(cursorRef.current);
      applySavedFolds();
    } else {
      const previous = lastRef.current;
      if (previous && previous.id !== document.id) {
        savedRef.current.set(previous.id, {
          state: editor.state,
          revision: previous.revision,
          language: previous.language,
        });
        const saved = savedRef.current.get(document.id);
        if (saved && saved.revision === document.revision && saved.language === language) {
          editor.setState(saved.state);
        } else {
          editor.reset(document.content, document.readOnly, language);
          if (cursorRef.current) editor.setCursor(cursorRef.current);
          // 模式切换会重建状态；重建后恢复最近的折叠范围，避免折叠丢失。
          applySavedFolds();
        }
        savedRef.current.delete(document.id);
      } else if (
        previous &&
        (previous.revision !== document.revision ||
          previous.language !== language ||
          (previous.mode !== mode &&
            mode !== "preview" &&
            mode !== "wysiwyg" &&
            mode !== "git"))
      ) {
        editor.reset(document.content, document.readOnly, language);
        // 模式切换/外部重载会重建状态；重建后恢复折叠范围，避免折叠丢失。
        applySavedFolds();
      }
    }
    lastRef.current = { id: document.id, revision: document.revision, mode, language };
    editor.setDiffMarkers(diffMarkersRef.current);
    // 只响应标签切换、模式切换、外部重载与只读变化；普通输入由编辑器自身维护。
  }, [document.id, document.revision, document.readOnly, mode, language, document.content]);

  // 大纲/问题跳转：放在编辑器创建与 reset 之后，避免 preview→source 切换时
  // 模式切换触发的 state 重建把刚设置的光标/滚动位置清掉。带 ratio 时把目标行放到视口指定高度。
  // 限定源码类模式：切到 preview 时不重放旧跳转，也不抢焦点到隐藏的编辑器。
  useEffect(() => {
    if (!jump || (mode !== "source" && mode !== "split")) return;
    if (jump.ratio !== undefined) {
      editorRef.current?.setCursorAtRatio(
        { line: jump.line, column: jump.column },
        jump.ratio,
      );
      return;
    }
    editorRef.current?.setCursor({ line: jump.line, column: jump.column });
  }, [jump, mode]);

  // 切换编辑模式时关闭源码查找面板；若新请求随后到达会重新打开。
  useEffect(() => {
    if (previousModeRef.current === mode) return;
    previousModeRef.current = mode;
    editorRef.current?.closeSearch();
  }, [mode]);

  // 查找请求在编辑器创建之后处理，避免首次挂载时 editorRef 尚未赋值。
  useEffect(() => {
    if (!searchRequest) {
      editorRef.current?.closeSearch();
      return;
    }
    if (searchRequest.token === handledSearchRef.current) return;
    handledSearchRef.current = searchRequest.token;
    // 请求只在发起它的编辑模式生效，避免切换模式后重放。
    if (
      searchRequest.editorMode &&
      searchRequest.editorMode !== "source" &&
      searchRequest.editorMode !== "split"
    ) {
      return;
    }
    // 分栏模式下请求可能指向右侧预览，源码面板关闭自身并交给预览。
    if (searchRequest.surface === "preview") {
      editorRef.current?.closeSearch();
      return;
    }
    if (mode === "wysiwyg" || mode === "preview" || mode === "git") return;
    editorRef.current?.openSearch(
      searchRequest.mode,
      searchRequest.seed,
      searchRequest.replacement,
      searchRequest.options,
    );
  }, [searchRequest, mode]);

  return (
    <div className="source-wrap">
      {gotoOpen && (
        <form
          className="goto-line"
          onSubmit={(event) => {
            event.preventDefault();
            const [lineText, columnText] = gotoValue.split(":");
            const line = Number(lineText);
            const column = Number(columnText);
            if (Number.isFinite(line) && line > 0) {
              editorRef.current?.setCursor({
                line,
                column: Number.isFinite(column) && column > 0 ? column : 1,
              });
            }
            setGotoOpen(false);
          }}
        >
          <input
            autoFocus
            className="goto-input"
            placeholder={t("行:列")}
            aria-label={t("跳转到行")}
            value={gotoValue}
            onChange={(event) => setGotoValue(event.target.value)}
          />
          <button type="submit" className="button small">
            {t("跳转")}
          </button>
        </form>
      )}
      <div className="editor-host" ref={hostRef} />
    </div>
  );
}

function MathmlPreviewPane({ document, enabled }: { document: DocumentState; enabled: boolean }) {
  const [html, setHtml] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => {
      const rendered = renderMathml(document.content);
      if (rendered.ok) {
        setHtml(rendered.html);
        setError(null);
      } else {
        setHtml("");
        setError(rendered.error);
      }
    }, 150);
    return () => {
      clearTimeout(timer);
    };
  }, [document.content, enabled]);

  return (
    <div className="preview-pane">
      {error ? (
        <p className="placeholder">{t("MathML 诊断：{0}", error)}</p>
      ) : (
        <div className="mathml-preview" dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </div>
  );
}

function DiagramPreviewPane({ document, enabled }: { document: DocumentState; enabled: boolean }) {
  const [svg, setSvg] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [theme, setTheme] = useState(currentDiagramTheme);
  // 独立图表预览的缩放：会话级记忆，模式与「图表适配宽度」设置同步（见 usePreviewZoomSync）。
  const bodyRef = useRef<HTMLDivElement>(null);
  const kind = document.format === "mermaid" ? "mermaid" : "plantuml";
  const requestId = `preview:${document.id}`;

  useEffect(() => onDiagramThemeChange(setTheme), []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void getDiagramService()
        .render({ id: requestId, kind, source: document.content, theme })
        .then((result) => {
          if (cancelled) return;
          if (result.ok) {
            setSvg(result.svg);
            setError(null);
          } else {
            setSvg("");
            setError(result.error);
          }
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      getDiagramService().cancel(requestId);
    };
  }, [document.content, requestId, kind, theme, enabled]);

  // 格式级图表预览错误汇入问题面板。
  useEffect(() => {
    problemStore.setEntry(
      document.id,
      "diagram",
      "preview",
      enabled && error ? [{ severity: "error", message: t("图表渲染失败：{0}", error) }] : [],
    );
  }, [document.id, error, enabled]);

  const natural = useMemo(() => (svg ? svgNaturalWidth(svg) : 0), [svg]);
  const { zoom, setZoom, mode, applyDefault, applyFitWidth, markManual } = usePreviewZoomSync(
    document.id,
    natural,
    bodyRef,
  );
  const changeZoom = useCallback(
    (value: number): void => {
      markManual();
      setZoom(value);
    },
    [markManual, setZoom],
  );
  // 图表/图片缩放快捷键：仅在支持缩放的显示里生效；Ctrl+0 与「默认显示」一致。
  useDiagramZoomShortcuts(zoom, changeZoom, { onReset: applyDefault });

  const width = natural > 0 ? diagramViewerWidth(natural, zoom) : undefined;

  return (
    <div className="preview-pane diagram-pane">
      {error ? (
        <p className="placeholder">{t("图表诊断：{0}", error)}</p>
      ) : (
        <div className="diagram-viewer">
          <StatusZoomToolbar visible={enabled}>
            <DiagramZoomToolbar
              zoom={zoom}
              mode={mode}
              onZoomChange={changeZoom}
              onFit={applyDefault}
              onFitWidth={applyFitWidth}
            />
          </StatusZoomToolbar>
          <div className="diagram-viewer-body" ref={bodyRef}>
            <div
              className="diagram-viewer-sizing"
              style={width ? { width } : undefined}
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/** SVG 源码 → data URL：在 `<img>` 中渲染，脚本与内部样式不会进入应用文档。 */
function svgDataUrl(source: string): string {
  const bytes = new TextEncoder().encode(source);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x2000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x2000));
  }
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

/** SVG 文档预览：源码按 XML 编辑，预览用隔离的图片视图渲染。 */
function SvgPreviewPane({ document, enabled }: { document: DocumentState; enabled: boolean }) {
  const [src, setSrc] = useState("");
  const [error, setError] = useState<string | null>(null);
  // 缩放比例会话级记忆：切走切回恢复原比例，模式随设置同步。
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => {
      if (!document.content.trim()) {
        setSrc("");
        setError(t("SVG 内容为空"));
        return;
      }
      setSrc(svgDataUrl(document.content));
      setError(null);
    }, 150);
    return () => clearTimeout(timer);
  }, [document.content, enabled]);

  const natural = useMemo(
    () => (document.content.trim() ? svgNaturalWidth(document.content) : 0),
    [document.content],
  );
  const { zoom, setZoom, mode, applyDefault, applyFitWidth, markManual } = usePreviewZoomSync(
    document.id,
    natural,
    bodyRef,
  );
  const changeZoom = useCallback(
    (value: number): void => {
      markManual();
      setZoom(value);
    },
    [markManual, setZoom],
  );
  // 图片视图缩放快捷键：仅在支持缩放的显示里生效；Ctrl+0 与「默认显示」一致。
  useDiagramZoomShortcuts(zoom, changeZoom, { onReset: applyDefault });

  const width = natural > 0 ? diagramViewerWidth(natural, zoom) : undefined;

  return (
    <div className="preview-pane diagram-pane">
      {error ? (
        <p className="placeholder">{t("图表诊断：{0}", error)}</p>
      ) : (
        <div className="diagram-viewer">
          <StatusZoomToolbar visible={enabled}>
            <DiagramZoomToolbar
              zoom={zoom}
              mode={mode}
              onZoomChange={changeZoom}
              onFit={applyDefault}
              onFitWidth={applyFitWidth}
            />
          </StatusZoomToolbar>
          <div className="diagram-viewer-body" ref={bodyRef}>
            <div className="diagram-viewer-sizing" style={width ? { width } : undefined}>
              {src ? (
                <img src={src} alt={document.name} onError={() => setError(t("SVG 解析失败"))} />
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * HTML 文档预览：完整 HTML 在本地 HTTP 服务中渲染，不注入应用 DOM。
 * iframe 给 allow-scripts + allow-same-origin，JS 驱动的页面与 cookie/localStorage 可用；
 * 但预览源与应用窗口（file:// 或 dev server）不同源，preload 不注入，脚本拿不到 window.panda。
 *
 * 缩放：父窗口持有百分比单一数据源，父侧与 iframe 内的快捷键/滚轮都汇聚到这里，
 * 再经 postMessage 下发给注入脚本作用到 iframe 文档。见 doc/design.md §3.3、
 * src/render/html-preview.ts。
 */
function HtmlPreviewPane({
  document,
  enabled,
  onFindShortcut,
  searchRequest,
}: {
  document: DocumentState;
  enabled: boolean;
  onFindShortcut?: () => void;
  searchRequest: SearchRequest | null;
}) {
  // 本地 HTTP 预览会话：iframe 加载真实 http://127.0.0.1:<port> 地址。
  const [session, setSession] = useState<{ id: string; url: string } | null>(null);
  const [revision, setRevision] = useState(0);
  const [resourceErrors, setResourceErrors] = useState<string[]>([]);
  // 加载态：首屏渲染慢时显示"加载中…"占位，iframe onLoad 后清除。
  const [loading, setLoading] = useState(true);
  const sessionIdRef = useRef<string | null>(null);
  const contentRef = useRef(document.content);
  const syncedContentRef = useRef(document.content);
  contentRef.current = document.content;
  // 缩放比例会话级记忆：切走切回恢复原比例。
  const { zoom, setZoom, mode, markDefault, markFitWidth, markManual } = usePreviewZoomMemory(
    document.id,
    HTML_ZOOM_DEFAULT,
  );
  const frameRef = useRef<HTMLIFrameElement>(null);
  const frameHostRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(zoom);
  const modeRef = useRef(mode);
  zoomRef.current = zoom;
  modeRef.current = mode;

  const changeZoom = useCallback(
    (value: number): void => {
      markManual();
      setZoom(value);
    },
    [markManual],
  );
  /** 步进缩放用函数式更新，避免同批次内多个滚轮/快捷键事件丢失步进。 */
  const stepZoomBy = useCallback(
    (delta: number): void => {
      markManual();
      setZoom((value) => clampHtmlZoom(value + delta));
    },
    [markManual],
  );
  /** Reset the iframe to its default zoom. */
  const applyDefault = useCallback((): void => {
    markDefault();
    setZoom(HTML_ZOOM_DEFAULT);
  }, [markDefault]);
  // 页宽显示：请求 iframe 按内容宽度铺满；子脚本量算并回报缩放值（onMessage 的 FIT_RESULT 分支同步状态）。
  const applyFitWidth = useCallback((): void => {
    try {
      frameRef.current?.contentWindow?.postMessage({ type: MSG_FIT_WIDTH_REQUEST }, "*");
    } catch {
      // 跨源 iframe 用 postMessage 通信；失败时跳过本次适配。
    }
  }, []);

  // 打开协议会话：iframe 有真实 base URL，本地资源、动态脚本、嵌套 iframe 全部按目录解析。
  useEffect(() => {
    if (!enabled || !document.path) return;
    let cancelled = false;
    setLoading(true);
    setResourceErrors([]);
    void window.panda.html
      .openSession({ path: document.path, content: document.content })
      .then((result) => {
        if (cancelled) {
          void window.panda.html.closeSession({ id: result.id }).catch(() => undefined);
          return;
        }
        sessionIdRef.current = result.id;
        setSession(result);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setLoading(false);
        setResourceErrors([reason instanceof Error ? reason.message : String(reason)]);
      });
    return () => {
      cancelled = true;
      const id = sessionIdRef.current;
      sessionIdRef.current = null;
      setSession(null);
      if (id) void window.panda.html.closeSession({ id }).catch(() => undefined);
    };
  }, [document.id, document.path, enabled]);

  // 内容变化：同步会话内存文本并触发预览重载；防抖避免分栏逐字重载。
  useEffect(() => {
    if (!enabled || !session || document.content === syncedContentRef.current) return;
    const timer = setTimeout(() => {
      const id = session.id;
      void window.panda.html
        .updateSession({ id, content: document.content })
        .then(() => {
          if (sessionIdRef.current !== id) return;
          syncedContentRef.current = document.content;
          setRevision((value) => value + 1);
          setLoading(true);
        })
        .catch(() => undefined);
    }, 250);
    return () => clearTimeout(timer);
  }, [document.content, enabled, session]);

  // 父 → 子：缩放值变化时下发；iframe 每次加载后也会发 READY，再由这里回推当前值。
  const applyZoom = useCallback((value: number, fitWidth = false): void => {
    try {
      frameRef.current?.contentWindow?.postMessage(
        fitWidth ? { type: MSG_FIT_WIDTH_REQUEST } : { type: MSG_ZOOM_APPLY, zoom: value },
        "*",
      );
    } catch {
      // 跨源 iframe 用 postMessage 通信；失败时仅跳过本次同步。
    }
  }, []);

  useEffect(() => {
    applyZoom(zoom, mode === "fit-width");
  }, [zoom, session?.url, revision, mode, applyZoom]);

  /** 跨源外链交系统浏览器；只接受合法绝对 URL 与白名单协议，其余静默忽略。 */
  const dispatchNavigate = useCallback((href: string): void => {
    let parsed: URL;
    try {
      parsed = new URL(href);
    } catch {
      return;
    }
    if (!["http:", "https:", "mailto:"].includes(parsed.protocol)) return;
    void window.panda.shell.openExternal(href).catch((reason: unknown) => {
      setResourceErrors((previous) => [
        ...previous,
        reason instanceof Error ? reason.message : String(reason),
      ]);
    });
  }, []);

  // 子 → 父：接收 iframe 内注入脚本转发的缩放手势与就绪通知。严格校验来源与消息类型。
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as
        | { type?: string; action?: string; zoom?: number; href?: string }
        | null;
      if (!data || typeof data !== "object") return;
      if (data.type === MSG_ZOOM_READY) {
        setLoading(false);
        applyZoom(zoomRef.current, modeRef.current === "fit-width");
      } else if (data.type === MSG_ZOOM_GESTURE) {
        if (data.action === "reset") applyDefault();
        else if (data.action === "in") stepZoomBy(HTML_ZOOM_STEP);
        else if (data.action === "out") stepZoomBy(-HTML_ZOOM_STEP);
      } else if (data.type === MSG_FIT_WIDTH_RESULT) {
        // iframe 已按内容宽度铺满并回报所用缩放，这里同步工具栏/记忆状态。
        const fitted = Number(data.zoom);
        if (Number.isFinite(fitted)) {
          markFitWidth();
          setZoom(clampHtmlZoom(fitted, true));
        }
      } else if (data.type === MSG_PREVIEW_POINTER) {
        // iframe 是独立 browsing context，内部点击不冒泡到父文档，父侧 mousedown/focusin
        // 监听收不到。这里在 iframe 元素上补发一个冒泡的 mousedown，触发工作区菜单等
        // 基于 document mousedown 的"点击外部关闭"逻辑（iframe 不在菜单容器内，会被关闭）。
        frameRef.current?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      } else if (data.type === MSG_NAVIGATE && typeof data.href === "string") {
        dispatchNavigate(data.href);
      } else if (data.type === MSG_FIND_SHORTCUT) {
        onFindShortcut?.();
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [applyZoom, applyDefault, stepZoomBy, markFitWidth, setZoom, dispatchNavigate, onFindShortcut]);

  // 父侧快捷键：焦点/指针不在 iframe 内时（如刚打开、切到预览栏）同样能缩放。
  // 带 enabled 门控：源码/分栏的源码栏等隐藏预览时不拦截全局快捷键。
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key;
      if (key === "=" || key === "+") {
        event.preventDefault();
        stepZoomBy(HTML_ZOOM_STEP);
      } else if (key === "-" || key === "_") {
        event.preventDefault();
        stepZoomBy(-HTML_ZOOM_STEP);
      } else if (key === "0") {
        event.preventDefault();
        applyDefault();
      }
    };
    const onWheel = (event: WheelEvent): void => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      stepZoomBy(event.deltaY < 0 ? HTML_ZOOM_STEP : -HTML_ZOOM_STEP);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("wheel", onWheel);
    };
  }, [enabled, applyDefault, stepZoomBy]);

  return (
    <div className="preview-pane html-preview-pane">
      <div className="diagram-viewer">
        <PreviewSearchPanel
          containerRef={frameHostRef}
          request={searchRequest}
          contentKey={`${session?.url ?? ""}#${revision}`}
          iframeRef={frameRef}
        />
        <StatusZoomToolbar visible={enabled}>
          <DiagramZoomToolbar
            zoom={Math.round(zoom)}
            mode={mode}
            onZoomChange={changeZoom}
            onFit={applyDefault}
            onFitWidth={applyFitWidth}
            min={HTML_ZOOM_MIN}
            max={HTML_ZOOM_MAX}
            step={HTML_ZOOM_STEP}
            label={t("HTML 缩放")}
          />
        </StatusZoomToolbar>
        <div className="html-preview-host" ref={frameHostRef}>
          <iframe
            ref={frameRef}
            className="html-preview-frame"
            title={t("HTML 预览")}
            // 独立本地 HTTP 源：allow-same-origin 让页面内的 cookie / localStorage 可用，
            // 但与应用窗口（file:// 或 dev server）不同源，页面拿不到 window.panda。
            sandbox="allow-scripts allow-same-origin allow-forms"
            src={session ? `${session.url}?rev=${revision}` : undefined}
            onLoad={() => setLoading(false)}
          />
          {loading ? (
            <div className="html-preview-loading" role="status">
              <span>{t("正在加载 HTML…")}</span>
            </div>
          ) : null}
          {resourceErrors.length > 0 ? (
            <div className="html-preview-errors" role="status">
              {resourceErrors.map((message, index) => (
                <span key={`${index}-${message}`}>{message}</span>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** 图片文件预览：readBase64 读取磁盘字节，缩放/适配与图表视图共用同一工具栏。 */
function ImagePreviewPane({ document }: { document: DocumentState }) {
  const [src, setSrc] = useState("");
  const [natural, setNatural] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // 缩放比例会话级记忆（键用文档路径，图片文件预览无稳定 id），模式随设置同步。
  const bodyRef = useRef<HTMLDivElement>(null);
  const path = document.path;

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setSrc("");
    setNatural(0);
    setError(null);
    void (async () => {
      try {
        const file = await window.panda.fs.readBase64({ path });
        if (cancelled) return;
        setSrc(`data:${file.mime};base64,${file.data}`);
      } catch (reason) {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : String(reason));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, document.mtimeMs]);

  const { zoom, setZoom, mode, applyDefault, applyFitWidth, markManual } = usePreviewZoomSync(
    document.path,
    natural,
    bodyRef,
  );
  const changeZoom = useCallback(
    (value: number): void => {
      markManual();
      setZoom(value);
    },
    [markManual, setZoom],
  );

  const width = natural > 0 ? diagramViewerWidth(natural, zoom) : undefined;
  // 图片缩放快捷键：仅在支持缩放的显示里生效；Ctrl+0 与「默认显示」一致。
  useDiagramZoomShortcuts(zoom, changeZoom, { onReset: applyDefault });

  return (
    <div className="preview-pane diagram-pane">
      {error ? (
        <p className="placeholder">{t("图片加载失败：{0}", error)}</p>
      ) : (
        <div className="diagram-viewer">
          <StatusZoomToolbar>
            <DiagramZoomToolbar
              zoom={zoom}
              mode={mode}
              onZoomChange={changeZoom}
              onFit={applyDefault}
              onFitWidth={applyFitWidth}
            />
          </StatusZoomToolbar>
          <div className="diagram-viewer-body" ref={bodyRef}>
            <div className="diagram-viewer-sizing" style={width ? { width } : undefined}>
              <img
                src={src}
                alt={document.name}
                onLoad={(event) => setNatural(event.currentTarget.naturalWidth)}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ExtensionPreviewPane({
  document,
  enabled,
}: {
  document: DocumentState;
  enabled: boolean;
}) {
  const entry = getFormatEntry(document.format);
  const [html, setHtml] = useState("");
  const [error, setError] = useState<string | null>(null);
  const extensionId = entry?.extensionId ?? null;
  const providerId = entry?.id ?? "";

  useEffect(() => {
    if (!enabled || !extensionId) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const parsed = await window.panda.ext.parse({
            extensionId,
            providerId,
            source: document.content,
            path: document.path,
          });
          const preview = await window.panda.ext.preview({
            extensionId,
            providerId,
            doc: parsed.doc,
            path: document.path,
          });
          if (cancelled) return;
          setHtml(sanitizeHtml(preview.html));
          const diagnostic = preview.diagnostics.find((item) => item.severity === "error");
          setError(diagnostic?.message ?? null);
          problemStore.setSource(
            document.id,
            "extension",
            [...parsed.diagnostics, ...preview.diagnostics].map((item) => ({
              severity: item.severity,
              message: item.message,
              line: item.line,
              column: item.column,
            })),
          );
        } catch (reason) {
          if (cancelled) return;
          const message = reason instanceof Error ? reason.message : String(reason);
          setHtml("");
          setError(message);
          problemStore.setSource(document.id, "extension", [{ severity: "error", message }]);
        }
      })();
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [document.content, document.path, document.id, extensionId, providerId, enabled]);

  useEffect(() => {
    if (!enabled || !extensionId) problemStore.setSource(document.id, "extension", []);
  }, [document.id, extensionId, enabled]);

  if (!entry?.extensionId) {
    return (
      <div className="preview-pane">
        <p className="placeholder">{t("该格式的扩展已被禁用，按纯文本打开")}</p>
      </div>
    );
  }

  return (
    <div className="preview-pane">
      {error ? (
        <p className="placeholder">{t("扩展预览诊断：{0}", error)}</p>
      ) : (
        <article className="markdown-body extension-preview" dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </div>
  );
}

function TexPreviewPane({
  document,
  enabled,
  compileSignal,
}: {
  document: DocumentState;
  enabled: boolean;
  compileSignal: number;
}) {
  const [engines, setEngines] = useState<EngineStatus | null>(null);
  const [result, setResult] = useState<CompileResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 编译诊断汇入问题面板。见 doc/design.md §15.1。
  useEffect(() => {
    if (!enabled) {
      problemStore.setSource(document.id, "latex", []);
      return;
    }
    problemStore.setSource(
      document.id,
      "latex",
      (result?.diagnostics ?? []).map((item) => ({
        severity: item.severity,
        message: item.message,
        line: item.line,
        column: item.column,
      })),
    );
  }, [document.id, result, enabled]);

  const detect = async (): Promise<void> => {
    try {
      setEngines(await window.panda.latex.detect());
    } catch {
      setEngines({ available: false, engines: [] });
    }
  };

  const compile = async (): Promise<void> => {
    if (!document.path) {
      setError(t("请先保存 .tex 文件后再编译"));
      return;
    }
    setBusy(true);
    try {
      const compiled = await window.panda.latex.compile({
        jobId: `tex:${document.id}:${Date.now()}`,
        rootPath: document.path,
      });
      setResult(compiled);
      setError(null);
    } catch (reason) {
      setResult(null);
      setError(describeError(reason));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (enabled) void detect();
  }, [enabled]);

  // 保存后 1.5 s 防抖编译；dirty 时提示并等待下次保存。见 §9.5。
  useEffect(() => {
    if (!enabled || !document.path || document.dirty || !engines?.available) return;
    const timer = setTimeout(() => {
      void compile();
    }, 1500);
    return () => {
      clearTimeout(timer);
    };
  }, [document.path, document.savedContent, document.dirty, enabled, engines?.available]);

  useEffect(() => {
    if (compileSignal > 0) void compile();
  }, [compileSignal]);

  // 稳定 source 引用：避免父组件重渲染时 PdfPreview 反复销毁重载。
  const texSource = useMemo(
    () => (result && result.ok && result.pdfKey ? { url: `panda-pdf://${result.pdfKey}` } : null),
    [result],
  );

  if (engines && !engines.available) {
    return (
      <div className="preview-pane">
        <div className="tex-placeholder">
          <p>{t("未检测到 TeX 引擎（Tectonic / latexmk / xelatex）。")}</p>
          <p className="placeholder">
            {t("安装任一引擎后点击“重新检测”；其他功能不受影响。")}
          </p>
          <button type="button" className="button small" onClick={() => void detect()}>
            {t("重新检测")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="preview-pane tex-preview">
      {error && <p className="placeholder">{error}</p>}
      {document.dirty && (
        <p className="placeholder">{t("当前有未保存修改，编译仅使用磁盘内容。")}</p>
      )}
      {busy && (
        <p className="placeholder">{t("编译中…（首次编译需下载 TeX 宏包，可能需要几分钟）")}</p>
      )}
      {texSource ? (
        <PdfPreview source={texSource} zoomVisible={enabled} zoomKey={document.id} />
      ) : null}
      {result && !result.ok && result.diagnostics.length > 0 && (
        <ul className="tex-diagnostics">
          {result.diagnostics.map((diagnostic, index) => (
            <li key={`${index}-${diagnostic.message}`} className={`tex-diagnostic ${diagnostic.severity}`}>
              {diagnostic.line !== undefined ? t("第 {0} 行：", diagnostic.line) : ""}
              {diagnostic.message}
            </li>
          ))}
        </ul>
      )}
      {!result && engines?.available && !busy && (
        <p className="placeholder">{t("保存后自动编译。")}</p>
      )}
    </div>
  );
}

function PreviewPane({
  document,
  enabled,
  compileSignal,
  diff,
  mathKey,
  searchRequest,
  onDiffModeChange,
  onDiffJump,
  onOpenLocalFile,
  onRequestSearch,
}: {
  document: DocumentState;
  enabled: boolean;
  compileSignal: number;
  diff: PreviewDiffModel | null;
  /** 数学设置签名（宏 + 单美元）；变化时用新设置重渲染预览。 */
  mathKey: string;
  /** 仅预览模式传入；查找只读渲染结果。 */
  searchRequest: SearchRequest | null;
  onDiffModeChange(mode: DiffViewMode): void;
  onDiffJump(line: number): void;
  onOpenLocalFile?: (path: string) => void;
  onRequestSearch?: (mode: SearchMode) => void;
}) {
  const [html, setHtml] = useState("");
  const [error, setError] = useState<string | null>(null);
  const searchHostRef = useRef<HTMLDivElement>(null);
  const requestFind = useCallback(() => onRequestSearch?.("find"), [onRequestSearch]);
  const supported = document.format === "markdown";
  // tab 切换恢复预览滚动位置：从 previewScrollMem 恢复；新文件没有记忆，从 0 开始。
  // 只在 document.id / enabled 变化时触发，不跟随 html（html 变化时 DOM 节点可能已替换，
  // 强行设旧 scrollTop 会跳错位置；让浏览器自己滚动更安全）。
  useEffect(() => {
    const host = searchHostRef.current;
    if (!host) return;
    const saved = previewScrollMem.get(document.id);
    if (saved != null) {
      requestAnimationFrame(() => {
        host.scrollTop = saved;
      });
    }
    return () => {
      previewScrollMem.set(document.id, host.scrollTop);
    };
  }, [document.id, enabled]);

  useEffect(() => {
    if (!supported || !enabled) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      renderMarkdownToHtml(document.content, { annotateSource: true })
        .then((result) => {
          if (cancelled) return;
          setHtml(result);
          setError(null);
        })
        .catch((reason: unknown) => {
          if (cancelled) return;
          setError(reason instanceof Error ? reason.message : String(reason));
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [document.content, supported, enabled, mathKey]);

  const entry = getFormatEntry(document.format);
  if (entry?.extensionId) {
    return <ExtensionPreviewPane document={document} enabled={enabled} />;
  }
  if (document.format === "latex") {
    return <TexPreviewPane document={document} enabled={enabled} compileSignal={compileSignal} />;
  }
  if (document.format === "mathml") {
    return <MathmlPreviewPane document={document} enabled={enabled} />;
  }
  if (document.format === "plantuml" || document.format === "mermaid") {
    return <DiagramPreviewPane key={document.id} document={document} enabled={enabled} />;
  }
  if (document.format === "svg") {
    return <SvgPreviewPane key={document.id} document={document} enabled={enabled} />;
  }
  if (document.format === "html") {
    return (
      <HtmlPreviewPane
        key={document.id}
        document={document}
        enabled={enabled}
        searchRequest={searchRequest}
        onFindShortcut={requestFind}
      />
    );
  }
  if (!supported) {
    return (
      <div className="preview-pane">
        <p className="placeholder">{t("该格式暂不支持渲染预览")}</p>
      </div>
    );
  }

  return (
    <div className="preview-wrap">
      <PreviewSearchPanel
        containerRef={searchHostRef}
        request={searchRequest}
        contentKey={html}
      />
      <div className="preview-pane" ref={searchHostRef}>
        {error ? (
          <p className="placeholder">{t("预览渲染失败：{0}", error)}</p>
        ) : (
          <RenderedMarkdown
            html={html}
            filePath={document.path}
            sourceKey={`md-preview:${document.id}`}
            diff={diff}
            onDiffModeChange={onDiffModeChange}
            onDiffJump={onDiffJump}
            onOpenLocalFile={onOpenLocalFile}
          />
        )}
      </div>
    </div>
  );
}

export function App() {
  const managerRef = useRef<DocumentManager | null>(null);
  if (!managerRef.current) managerRef.current = new DocumentManager();
  const manager = managerRef.current;
  const workspaceRef = useRef<WorkspaceStore | null>(null);
  if (!workspaceRef.current) workspaceRef.current = new WorkspaceStore();
  const workspaces = workspaceRef.current;
  const gitRef = useRef<GitStore | null>(null);
  if (!gitRef.current) gitRef.current = new GitStore();
  const git = gitRef.current;

  const state = useSyncExternalStore(manager.subscribe, manager.getState);
  const settings = useSyncExternalStore(settingsStore.subscribe, settingsStore.getState);
  const workspace = useSyncExternalStore(workspaces.subscribe, workspaces.getState);
  const gitState = useSyncExternalStore(git.subscribe, git.getState);

  // 界面语言在父组件渲染前写入全局，子组件直接调用 t() 即可拿到当前语言。
  useMemo(() => {
    const resolved = resolveLocale(settings.appearance.language, navigator.language);
    setLocale(resolved);
    if (typeof document !== "undefined") {
      document.documentElement.lang = resolved === "zh" ? "zh-CN" : "en";
    }
  }, [settings.appearance.language]);

  // 图表内存缓存上限跟随设置即时生效（服务已创建时调整容量）。
  useEffect(() => {
    applyDiagramMemoryLimit();
  }, [settings.diagram.memoryCacheLimit]);

  const [cursor, setCursor] = useState<SelectionInfo>({ line: 1, column: 1 });
  const [searchRequest, setSearchRequest] = useState<SearchRequest | null>(null);
  /** 查找面板最近一次的用户输入，用于切换模式后沿用。 */
  const searchActiveRef = useRef(false);
  const searchTermRef = useRef("");
  const searchReplacementRef = useRef("");
  const searchKindRef = useRef<SearchMode>("find");
  const searchOptionsRef = useRef<SearchOptions>({
    caseSensitive: false,
    regex: false,
    wholeWord: false,
  });
  /** 分栏模式下最近一次点击的编辑面板。 */
  const searchSurfaceRef = useRef<"source" | "preview">("source");
  const requestSearch = useCallback(
    (mode: SearchMode): void => {
      const editorMode = manager.getState().mode;
      const focused = window.document.activeElement;
      const insidePanel =
        focused instanceof Element &&
        focused.closest(".search-panel, .source-search-panel, .preview-search-panel") !== null;
      // 选中文本优先；没有选区时沿用已打开面板里的查找词。
      const selected = insidePanel ? "" : (window.getSelection()?.toString() ?? "").trim();
      const seed =
        selected.length > 0 && selected.length <= 100 && !/[\r\n]/.test(selected)
          ? selected
          : undefined;
      const activeDoc = manager
        .getState()
        .documents.find((doc) => doc.id === manager.getState().activeId);
      const previewAvailable = activeDoc?.format === "markdown";
      const surface =
        editorMode === "wysiwyg"
          ? "wysiwyg"
          : editorMode === "preview"
            ? "preview"
            : editorMode === "split"
              ? previewAvailable
                ? searchSurfaceRef.current
                : "source"
              : "source";
      const panel = window.document.querySelector(
        surface === "preview"
          ? ".preview-search-panel"
          : surface === "wysiwyg"
            ? ".search-panel"
            : ".source-search-panel",
      );
      const openFind = panel?.querySelector<HTMLInputElement>(
        'input[aria-label="查找内容"], input[name="search"]',
      );
      const openReplace = panel?.querySelector<HTMLInputElement>(
        'input[aria-label="替换内容"], input[name="replace"]',
      );
      const term = seed ?? openFind?.value ?? searchTermRef.current;
      // 收起替换行时输入框不在 DOM 中，沿用上一次的替换文本。
      const replacement = openReplace ? openReplace.value : searchReplacementRef.current;
      const options: SearchOptions = { ...searchOptionsRef.current };
      panel?.querySelectorAll<HTMLButtonElement>("button.find-toggle[aria-pressed]").forEach((button) => {
        const text = button.textContent?.trim();
        const pressed = button.getAttribute("aria-pressed") === "true";
        if (text === "Aa") options.caseSensitive = pressed;
        else if (text === ".*") options.regex = pressed;
        else if (text === "ab") options.wholeWord = pressed;
      });
      searchOptionsRef.current = options;
      searchActiveRef.current = true;
      searchKindRef.current = mode;
      searchTermRef.current = term;
      searchReplacementRef.current = replacement;
      setSearchRequest((current) => ({
        mode,
        token: (current?.token ?? 0) + 1,
        editorMode,
        surface,
        seed: term || undefined,
        replacement,
        options,
      }));
    },
    [manager],
  );
  // 记录面板内的输入，切换模式时沿用；Esc 表示用户主动关闭，不再自动重开。
  useEffect(() => {
    const onInput = (event: Event): void => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement)) return;
      if (target.name === "search" || target.getAttribute("aria-label") === "查找内容") {
        searchTermRef.current = target.value;
      } else if (target.name === "replace" || target.getAttribute("aria-label") === "替换内容") {
        searchReplacementRef.current = target.value;
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") searchActiveRef.current = false;
    };
    const onClick = (event: MouseEvent): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      // 点击展开/收起或选项时同步持久状态；capture 阶段读取点击前的 aria 值。
      const expand = target.closest("button.find-toggle[aria-expanded]");
      if (expand) {
        searchKindRef.current =
          expand.getAttribute("aria-expanded") === "true" ? "find" : "replace";
      }
      const option = target.closest("button.find-toggle[aria-pressed]");
      if (option) {
        const glyph = option.textContent?.trim();
        const next = option.getAttribute("aria-pressed") !== "true";
        if (glyph === "Aa") {
          searchOptionsRef.current = { ...searchOptionsRef.current, caseSensitive: next };
        } else if (glyph === ".*") {
          searchOptionsRef.current = { ...searchOptionsRef.current, regex: next };
        } else if (glyph === "ab") {
          searchOptionsRef.current = { ...searchOptionsRef.current, wholeWord: next };
        }
      }
    };
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".preview-wrap, .preview-pane")) searchSurfaceRef.current = "preview";
      else if (target.closest(".source-pane, .wysiwyg-pane")) searchSurfaceRef.current = "source";
    };
    window.addEventListener("input", onInput, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("click", onClick, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("input", onInput, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);
  // 切换编辑模式或标签时保持查找面板：在新目标中按上一次的查找词/替换词重开。
  const previousSearchTargetRef = useRef({ mode: state.mode, id: state.activeId });
  useEffect(() => {
    const previous = previousSearchTargetRef.current;
    const changed = previous.mode !== state.mode || previous.id !== state.activeId;
    previousSearchTargetRef.current = { mode: state.mode, id: state.activeId };
    if (!changed || !searchActiveRef.current) return;
    const activeDoc = manager.getState().documents.find((doc) => doc.id === state.activeId);
    if (
      !activeDoc ||
      isBinaryFormat(activeDoc.format) ||
      ((state.mode === "wysiwyg" || state.mode === "preview") && activeDoc.format !== "markdown")
    ) {
      searchActiveRef.current = false;
      setSearchRequest(null);
      return;
    }
    if (state.mode === "git") {
      searchActiveRef.current = false;
      setSearchRequest(null);
      return;
    }
    const surface =
      state.mode === "wysiwyg"
        ? "wysiwyg"
        : state.mode === "preview"
          ? "preview"
          : state.mode === "split"
            ? activeDoc.format === "markdown"
              ? searchSurfaceRef.current
              : "source"
            : "source";
    setSearchRequest((current) => ({
      mode: searchKindRef.current,
      token: (current?.token ?? 0) + 1,
      editorMode: state.mode,
      surface,
      seed: searchTermRef.current.trim() || undefined,
      replacement: searchReplacementRef.current,
      options: searchOptionsRef.current,
    }));
  }, [state.mode, state.activeId, manager]);
  const openSourceControl = useCallback((): void => {
    if (!FEATURES.git) return;
    setSidebarTab("source-control");
    workspaces.setVisible(true);
  }, [workspaces]);
  const [compileSignal, setCompileSignal] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** 进入 Git 差异前的模式，用于工具栏按钮切回。 */
  const modeBeforeGitRef = useRef<EditorMode>("source");
  // 「放大查看」对话框：承载内嵌图表块的放大视图；svg 已由图表服务消毒。
  const [diagramViewer, setDiagramViewer] = useState<{
    id: number;
    svg?: string;
    imageSrc?: string;
    imageAlt?: string;
    title: string;
  } | null>(null);
  const diagramViewerSeq = useRef(0);
  const [recoveries, setRecoveries] = useState<DraftEntry[]>([]);
  const [recent, setRecent] = useState<RecentEntry[]>([]);
  const [perfVisible, setPerfVisible] = useState(false);
  const [problemsOpen, setProblemsOpen] = useState(false);
  /** 模式条导出下拉（仅 Markdown：HTML / PDF）。 */
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  /** 状态栏通知历史浮层。 */
  const [noticesOpen, setNoticesOpen] = useState(false);
  const [tabsOverflow, setTabsOverflow] = useState(false);
  const [canScrollTabs, setCanScrollTabs] = useState<{ left: boolean; right: boolean }>({
    left: false,
    right: false,
  });
  const [tabMenu, setTabMenu] = useState<{ top: number; left: number } | null>(null);
  /** 标签右键菜单：固定/取消固定单个标签。 */
  const [tabContextMenu, setTabContextMenu] = useState<{ top: number; left: number; docId: string } | null>(
    null,
  );
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>(() =>
    workspaces.getState().roots.length > 0 ? "files" : "outline",
  );
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const stored = Number(localStorage.getItem("panda.sidebarWidth"));
    return Number.isFinite(stored) && stored >= 120 ? Math.min(480, stored) : 260;
  });
  const [splitRatio, setSplitRatio] = useState(50);
  const appRef = useRef<HTMLDivElement>(null);
  const workspacePaneRef = useRef<HTMLElement>(null);
  const sourcePaneRef = useRef<HTMLElement>(null);
  const sourceEditorRef = useRef<SourceEditor | null>(null);
  const previewPaneRef = useRef<HTMLElement>(null);
  const sidebarWidthRef = useRef(sidebarWidth);
  sidebarWidthRef.current = sidebarWidth;
  const splitRatioRef = useRef(splitRatio);
  splitRatioRef.current = splitRatio;
  const tabScrollRef = useRef<HTMLDivElement>(null);
  const tabItemsRef = useRef<HTMLDivElement>(null);
  const tabActionsRef = useRef<HTMLDivElement>(null);
  const tabMenuButtonRef = useRef<HTMLButtonElement>(null);
  const exportWrapRef = useRef<HTMLDivElement>(null);
  const problemsState = useSyncExternalStore(problemStore.subscribe, problemStore.getState);
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  /** Word 是二进制只读文档，大纲由 docx 渲染完成后回调上报（无源码可解析）。 */
  const [officeOutline, setOfficeOutline] = useState<OutlineItem[]>([]);
  const [sourceJump, setSourceJump] = useState<{
    line: number;
    column: number;
    token: number;
    ratio?: number;
  } | null>(
    null,
  );
  const [wysiwygJump, setWysiwygJump] = useState<{ index: number; token: number } | null>(null);
  const [wysiwygDiffJump, setWysiwygDiffJump] = useState<{ line: number; token: number } | null>(
    null,
  );
  const jumpTokenRef = useRef(0);

  const stateRef = useRef(state);
  stateRef.current = state;
  const workspaceStateRef = useRef(workspace);
  workspaceStateRef.current = workspace;
  const recentRef = useRef(recent);
  recentRef.current = recent;
  const dragTabRef = useRef<string | null>(null);

  const active = state.documents.find((doc) => doc.id === state.activeId) ?? null;
  // PDF 是二进制只读文档：所有编辑/预览面板隐藏，由专用 PDF 面板展示。
  const activeIsPdf = active?.format === "pdf";
  // 图片同理：二进制只读，由专用图片面板展示。
  const activeIsImage = active?.format === "image";
  // Office 同理：二进制只读，由专用 Office 面板渲染 HTML 预览。
  const activeIsOffice = active?.format === "docx" || active?.format === "xlsx";
  const activeIsBinary = active ? isBinaryFormat(active.format) : false;
  const activeRef = useRef(active);
  activeRef.current = active;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // 内嵌图表与图片统一通过窗口事件请求打开放大查看对话框。
  // 同时监听旧事件名：HMR 热更新时新旧模块可能短暂共存，避免点击按钮无响应。
  useEffect(() => {
    const onOpen = (event: Event): void => {
      const raw = (event as CustomEvent).detail as unknown;
      if (!raw || typeof raw !== "object") return;
      const data = raw as Record<string, unknown>;
      let detail: ViewerOpenDetail | null = null;
      if (data["kind"] === "svg" && typeof data["svg"] === "string") {
        detail = { kind: "svg", svg: data["svg"] };
      } else if (data["kind"] === "image" && typeof data["src"] === "string") {
        detail = { kind: "image", src: data["src"], alt: typeof data["alt"] === "string" ? data["alt"] : undefined };
      } else if (typeof data["svg"] === "string" && data["svg"]) {
        detail = { kind: "svg", svg: data["svg"] };
      } else if (typeof data["src"] === "string" && data["src"]) {
        detail = { kind: "image", src: data["src"], alt: typeof data["alt"] === "string" ? data["alt"] : undefined };
      }
      if (!detail) return;
      diagramViewerSeq.current += 1;
      const next = {
        id: diagramViewerSeq.current,
        title: activeRef.current?.name ?? "",
      };
      if (detail.kind === "svg") {
        setDiagramViewer({ ...next, svg: detail.svg });
      } else {
        setDiagramViewer({ ...next, imageSrc: detail.src, imageAlt: detail.alt });
      }
    };
    window.addEventListener(VIEWER_OPEN_EVENT, onOpen);
    window.addEventListener(DIAGRAM_OPEN_EVENT, onOpen);
    window.addEventListener(IMAGE_OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener(VIEWER_OPEN_EVENT, onOpen);
      window.removeEventListener(DIAGRAM_OPEN_EVENT, onOpen);
      window.removeEventListener(IMAGE_OPEN_EVENT, onOpen);
    };
  }, []);

  const conflict = state.conflict;
  const activeContent = active?.content ?? "";
  const activeFormat = active?.format ?? "";
  const activeId = active?.id ?? "";
  // 模式控件：所有文本格式都显示（含只有「源码」的代码文件）；二进制由专用只读面板展示。
  // Tab 栏右侧保留模式/导出/git 入口；Git 工具栏由 GitPane 在显示区顶部独立渲染。见 §21.15。
  const modeBarVisible = Boolean(active) && !activeIsBinary;
  const sidebarTabs: readonly SidebarTab[] = FEATURES.git
    ? ["files", "outline", "source-control"]
    : ["files", "outline"];
  const modeBarModes: EditorMode[] = IS_LITE
    ? ["preview"]
    : active?.format === "markdown"
      ? ["wysiwyg", "source", "split", "preview"]
      : formatHasPreview(activeFormat)
        ? ["source", "split", "preview"]
        : ["source"];
  // 模式条导出入口：Markdown 为 HTML / PDF 下拉，PlantUML / Mermaid 直接导出 SVG。
  const exportAsMarkdown = active?.format === "markdown";
  const exportAsDiagram = active?.format === "plantuml" || active?.format === "mermaid";
  const showExportButton =
    !IS_LITE &&
    modeBarVisible &&
    state.mode !== "git" &&
    (exportAsMarkdown || exportAsDiagram);

  // Tab 栏右侧保留模式/导出/git 入口；Git 与 WYSIWYG 工具栏均在显示区顶部独占一行，不占用 Tab 栏。
  const modeControls = modeBarVisible ? (
    <>
      <div className="mode-bar-modes" role="group" aria-label={t("视图模式")}>
        {modeBarModes.map((mode) => (
          <button
            key={mode}
            type="button"
            className={state.mode === mode ? "mode-button active" : "mode-button"}
            aria-pressed={state.mode === mode}
            aria-label={t(MODE_LABELS[mode]!)}
            data-tip={t(MODE_LABELS[mode]!)}
            onClick={() => {
              // git 模式下点其它显示模式＝退出 git 并切换模式。
              if (state.mode === "git") leaveGitView();
              manager.setMode(mode);
            }}
            disabled={mode === "wysiwyg" && active?.format !== "markdown"}
          >
            <Icon name={MODE_ICONS[mode]} />
          </button>
        ))}
        {FEATURES.git && gitState.snapshot?.inRepo && (
          <button
            type="button"
            className={
              state.mode === "git"
                ? "mode-button mode-button-git active"
                : "mode-button mode-button-git"
            }
            aria-pressed={state.mode === "git"}
            aria-label={t("Git 差异")}
            data-tip={state.mode === "git" ? t("退出 Git 差异") : t("打开 Git 差异")}
            onClick={() => {
              if (state.mode === "git") leaveGitView();
              else enterGitView();
            }}
          >
            <Icon name={MODE_ICONS.git} />
          </button>
        )}
      </div>
      {showExportButton && (
        <>
          <span className="mode-bar-divider" aria-hidden="true" />
          <div className={exportMenuOpen ? "mode-bar-export open" : "mode-bar-export"} ref={exportWrapRef}>
            <button
              type="button"
              className={
                exportMenuOpen
                  ? "mode-button mode-bar-export-button active"
                  : "mode-button mode-bar-export-button"
              }
              aria-label={exportAsMarkdown ? t("导出") : t("导出 SVG")}
              data-tip={exportAsMarkdown ? t("导出") : t("导出 SVG")}
              aria-haspopup={exportAsMarkdown ? "menu" : undefined}
              aria-expanded={exportAsMarkdown ? exportMenuOpen : undefined}
              onClick={() => {
                if (exportAsMarkdown) setExportMenuOpen((open) => !open);
                else void exportSvgActive();
              }}
            >
              <Icon name="download" />
            </button>
            {exportAsMarkdown && exportMenuOpen && (
              <div className="export-menu" role="menu" aria-label={t("导出")}>
                <button
                  type="button"
                  role="menuitem"
                  className="export-menu-item"
                  onClick={() => {
                    setExportMenuOpen(false);
                    void exportHtmlActive();
                  }}
                >
                  <Icon name="export-html" size={14} className="export-menu-icon" />
                  <span>{t("导出 HTML…")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="export-menu-item"
                  onClick={() => {
                    setExportMenuOpen(false);
                    void exportPdfActive();
                  }}
                >
                  <Icon name="file-pdf" size={14} className="export-menu-icon" />
                  <span>{t("导出 PDF…")}</span>
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </>
  ) : null;

  // 状态栏预览缩放工具栏的 portal 挂载点（挂载后回填到 context 供各预览消费）。
  const [zoomSlotEl, setZoomSlotEl] = useState<HTMLElement | null>(null);
  // 稳定 ref 回调 + 同值短路：避免内联 ref 每次渲染被反复 detach/attach 引起多余渲染。
  const attachZoomSlot = useCallback((el: HTMLDivElement | null): void => {
    setZoomSlotEl((prev) => (prev === el ? prev : el));
  }, []);
  // 源代码管理：工作区由用户选择且保持稳定；切换当前文件/文档不会改变已选工作区。
  const [gitRepoChoice, setGitRepoChoice] = useState<string | null>(null);
  const gitRepoOptions = useMemo(
    () =>
      workspace.roots.map((entry) => ({
        path: entry.root.path,
        name: entry.root.name,
        probe: entry.root.path,
      })),
    [workspace.roots],
  );
  const gitRepoSelected = gitRepoOptions.some((option) => option.path === gitRepoChoice)
    ? gitRepoChoice
    : (gitRepoOptions[0]?.path ?? null);
  const gitProbePath =
    gitRepoOptions.find((option) => option.path === gitRepoSelected)?.probe ?? null;
  useEffect(() => {
    if (!FEATURES.git) return;
    void git.setPath(gitProbePath);
  }, [git, gitProbePath]);
  /** 打开仓库内文件并进入 GitPane：target 决定「新」侧是工作区还是暂存区。 */
  const openGitFile = (filePath: string, target: "buffer" | "index"): void => {
    if (!FEATURES.git) return;
    void manager.openPath(filePath).then(() => {
      const current = manager.getState();
      const doc = current.documents.find((item) => item.id === current.activeId);
      if (!doc || !doc.path || pathKey(doc.path) !== pathKey(filePath)) return;
      updateDiffOption(doc.id, { base: "head", ref: "", target, paneMode: "baseline" });
      if (!isBinaryFormat(doc.format)) {
        if (current.mode !== "git") modeBeforeGitRef.current = current.mode;
        manager.setMode("git");
      }
    });
  };
  /** 打开提交详情中的文件：对比该提交与其父提交（只看这次改动）。 */
  const openCommitFile = (shortHash: string, file: string): void => {
    if (!FEATURES.git || !gitRoot) return;
    const filePath = `${gitRoot.replace(/[\\/]+$/u, "")}/${file}`;
    void manager.openPath(filePath).then(() => {
      const current = manager.getState();
      const doc = current.documents.find((item) => item.id === current.activeId);
      if (!doc || !doc.path || pathKey(doc.path) !== pathKey(filePath)) return;
      updateDiffOption(doc.id, { paneMode: "refs", refA: `${shortHash}^`, refB: shortHash });
      if (!isBinaryFormat(doc.format)) {
        if (current.mode !== "git") modeBeforeGitRef.current = current.mode;
        manager.setMode("git");
      }
    });
  };
  /** 打开「比较」视图中的文件：目标是工作区时读磁盘，双提交时对比两个引用。 */
  const openCompareFile = (filePath: string, base: string, target: string | null): void => {
    if (!FEATURES.git) return;
    void manager.openPath(filePath).then(() => {
      const current = manager.getState();
      const doc = current.documents.find((item) => item.id === current.activeId);
      if (!doc || !doc.path || pathKey(doc.path) !== pathKey(filePath)) return;
      if (target) {
        updateDiffOption(doc.id, { paneMode: "refs", refA: base, refB: target });
      } else {
        updateDiffOption(doc.id, {
          paneMode: "baseline",
          base: "commit",
          ref: base,
          target: "worktree",
        });
      }
      if (!isBinaryFormat(doc.format)) {
        if (current.mode !== "git") modeBeforeGitRef.current = current.mode;
        manager.setMode("git");
      }
    });
  };
  /** 从 Git 栏打开冲突文件：与其它 Git 入口一致进入差异视图。 */
  const openConflictFile = (filePath: string): void => {
    if (!FEATURES.git) return;
    void manager.openPath(filePath).then(() => {
      const current = manager.getState();
      const doc = current.documents.find((item) => item.id === current.activeId);
      if (!doc || !doc.path || pathKey(doc.path) !== pathKey(filePath)) return;
      updateDiffOption(doc.id, {
        paneMode: "baseline",
        base: "head",
        ref: "",
        target: "worktree",
      });
      if (!isBinaryFormat(doc.format)) {
        if (current.mode !== "git") modeBeforeGitRef.current = current.mode;
        manager.setMode("git");
      }
    });
  };
  /** 进入 GitPane（保持当前共享基线）。 */
  const enterGitView = (): void => {
    if (!FEATURES.git) return;
    const current = manager.getState();
    const doc = current.documents.find((item) => item.id === current.activeId);
    if (!doc || isBinaryFormat(doc.format)) return;
    if (current.mode !== "git") modeBeforeGitRef.current = current.mode;
    manager.setMode("git");
  };
  /** 返回 GitPane 之前的编辑视图。 */
  const leaveGitView = (): void => {
    if (!FEATURES.git) return;
    const target = modeBeforeGitRef.current;
    manager.setMode(
      (target === "split" || target === "preview") && !formatHasPreview(active?.format ?? "")
        ? "source"
        : target,
    );
  };
  // 仓库状态自动刷新：设置决定是否在窗口聚焦时刷新，以及是否定时刷新。见 §22.3。
  useEffect(() => {
    if (!FEATURES.git) return;
    const mode = settings.git.autoRefresh;
    if (mode === "off") return;
    const onFocus = (): void => {
      void git.refresh();
    };
    window.addEventListener("focus", onFocus);
    const intervalMs = mode === "60s" ? 60_000 : mode === "300s" ? 300_000 : 0;
    const timer =
      intervalMs > 0
        ? window.setInterval(() => {
            if (!document.hidden) void git.refresh();
          }, intervalMs)
        : null;
    return () => {
      window.removeEventListener("focus", onFocus);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [git, settings.git.autoRefresh]);

  // 历史分页大小随设置生效；变更后按新页大小重新加载第一页。
  useEffect(() => {
    if (!FEATURES.git) return;
    git.setHistoryPageSize(settings.git.historyPageSize);
  }, [git, settings.git.historyPageSize]);
  // 通知历史浮层：Esc 关闭。
  useEffect(() => {
    if (!noticesOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setNoticesOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [noticesOpen]);
  const gitRoot = gitState.snapshot?.root ?? null;
  // 只在文档集合或仓库根变化时重算，避免每次 App 渲染都全量扫描，也让下游 GitPanel 的 useMemo 真正命中。
  const gitDirtyFiles = useMemo(
    () => (gitRoot ? manager.dirtyDocumentsInRoot(gitRoot) : []),
    [manager, gitRoot, state.documents],
  );
  const previousDirtyRef = useRef<Map<string, boolean>>(new Map());
  // 文档从“未保存”变为“已保存”时刷新 Git 状态，覆盖保存/自动保存。
  useEffect(() => {
    let saved = false;
    const next = new Map<string, boolean>();
    for (const doc of state.documents) {
      next.set(doc.id, doc.dirty);
      if (previousDirtyRef.current.get(doc.id) === true && !doc.dirty) saved = true;
    }
    previousDirtyRef.current = next;
    if (saved && FEATURES.git) void git.refresh();
  }, [state.documents, git]);

  // 渲染态差异：每个文档一份共享状态，驱动状态栏就地标注与 GitPane。见 §21.8.1、§22.9。
  const [diffOptions, setDiffOptions] = useState<Record<string, DocDiffState>>({});
  const [diffIndex, setDiffIndex] = useState(-1);
  const [diffRefresh, setDiffRefresh] = useState(0);
  // Git 写操作成功后刷新已打开的差异视图，避免基线（HEAD/索引）变更后仍显示旧结果。
  useEffect(() => {
    if (gitState.version === 0) return;
    setDiffRefresh((value) => value + 1);
  }, [gitState.version]);
  const activeDiff = activeId ? diffOptions[activeId] : undefined;
  const diffEnabled = activeDiff?.enabled ?? false;
  const diffBase = activeDiff?.base ?? "head";
  const diffMode = activeDiff?.mode ?? "full";
  const diffRef = activeDiff?.ref ?? "";
  const diffFlags = activeDiff?.flags ?? DEFAULT_DOC_DIFF.flags;
  const diffBaselineLabel = !activeDiff
    ? ""
    : activeDiff.base === "head"
      ? "⇄ HEAD"
      : activeDiff.base === "index"
        ? `⇄ ${t("暂存区")}`
        : activeDiff.base === "commit"
          ? `⇄ ${(activeDiff.ref.trim() || "HEAD").slice(0, 8)}`
          : `⇄ ${t("上次保存")}`;

  useEffect(() => {
    if (!activeId) return;
    setDiffOptions((current) =>
      current[activeId]
        ? current
        : {
            ...current,
            [activeId]: {
              ...DEFAULT_DOC_DIFF,
              enabled: settingsRef.current.diff.defaultOn,
              base: settingsRef.current.diff.defaultBase,
            },
          },
    );
  }, [activeId]);

  // 文档关闭后清理其 diff 选项，避免长期运行时状态无限增长。见 §21.8.6。
  useEffect(() => {
    const openIds = new Set(state.documents.map((doc) => doc.id));
    setDiffOptions((current) => {
      const keys = Object.keys(current);
      if (keys.every((id) => openIds.has(id))) return current;
      const next: typeof current = {};
      for (const id of keys) {
        if (openIds.has(id)) next[id] = current[id]!;
      }
      return next;
    });
  }, [state.documents]);

  const updateDiffOption = (id: string, patch: Partial<DocDiffState>): void => {
    if (!id) return;
    setDiffOptions((current) => {
      const previous = current[id] ?? DEFAULT_DOC_DIFF;
      return { ...current, [id]: { ...previous, ...patch } };
    });
    setDiffIndex(-1);
  };

  const diffState = useDocumentDiff({
    document: active,
    // PDF 是二进制只读文档，不参与差异对比。
    enabled: diffEnabled && !activeIsBinary,
    base: diffBase,
    ref: diffRef,
    flags: diffFlags,
    refreshKey: diffRefresh,
    onFallback: () => {
      const id = activeRef.current?.id;
      if (id) updateDiffOption(id, { base: "lastSave" });
    },
  });

  const sourceDiffMarkers = useMemo(() => diffLineMarkers(diffState.diff), [diffState.diff]);
  const diffHunks = diffState.diff?.hunks ?? EMPTY_DIFF_HUNKS;
  const activeLineCount = active ? textLineCount(active.content) : 1;
  const diffAnchors = useMemo(
    () => diffHunks.map((hunk) => hunkAnchorLine(hunk, activeLineCount)),
    [diffHunks, activeLineCount],
  );
  const diffItems = useMemo<DiffListItem[]>(() => {
    // 改动列表显示所属标题面包屑。见 §21.8.3。
    const breadcrumbAt = (line: number): string => {
      const stack: OutlineItem[] = [];
      for (const heading of outline) {
        if (heading.line > line) break;
        while (stack.length > 0 && stack[stack.length - 1]!.level >= heading.level) stack.pop();
        stack.push(heading);
      }
      return stack.map((heading) => heading.text).join(" › ");
    };
    return diffHunks.map((hunk, index) => {
      const line = diffAnchors[index] ?? hunk.newStart;
      return {
        line,
        label: describeHunk(hunk),
        kind: hunk.kind,
        breadcrumb: breadcrumbAt(line),
      };
    });
  }, [diffHunks, diffAnchors, outline]);

  // 预览装饰只在对比就绪时启用；关闭后传 null 由渲染层清理。
  const previewDiff = useMemo<PreviewDiffModel | null>(() => {
    if (!diffEnabled) return null;
    if (diffState.status !== "ready" && diffState.status !== "stale") return null;
    if (!diffState.diff || diffState.oldText === null) return null;
    return {
      oldText: diffState.oldText,
      newText: activeRef.current?.content ?? "",
      diff: diffState.diff,
      mode: diffMode,
    };
  }, [diffEnabled, diffState.status, diffState.diff, diffState.oldText, diffMode]);

  useEffect(() => {
    setDiffIndex(-1);
  }, [diffState.diff, diffBase, diffEnabled, activeId]);


  // 大纲随内容变化防抖重建；支持格式由 OUTLINE_FORMATS 统一声明。见 doc/design.md §15.1。
  useEffect(() => {
    if (!activeId || !formatSupportsOutline(activeFormat)) {
      setOutline([]);
      return;
    }
    const timer = setTimeout(() => setOutline(buildOutline(activeContent, activeFormat)), 200);
    return () => {
      clearTimeout(timer);
    };
  }, [activeId, activeContent, activeFormat]);

  // 切换文档立即清空 Word 大纲，避免渲染完成前显示上一份文档的标题。
  useEffect(() => {
    setOfficeOutline([]);
  }, [activeId]);

  const problems = activeId ? (problemsState.byDocument[activeId] ?? EMPTY_PROBLEMS) : EMPTY_PROBLEMS;
  const errorCount = problems.filter((problem) => problem.severity === "error").length;
  const warningCount = problems.filter((problem) => problem.severity === "warning").length;

  // Markdown 解析诊断汇入问题面板。见 doc/design.md §15.1。
  useEffect(() => {
    if (!activeId) return;
    if (activeFormat !== "markdown") {
      problemStore.setSource(activeId, "markdown", []);
      return;
    }
    const timer = setTimeout(() => {
      problemStore.setSource(
        activeId,
        "markdown",
        parseMarkdown(activeContent).diagnostics.map((item) => ({
          severity: item.severity,
          message: item.message,
          line: item.line,
          column: item.column,
        })),
      );
    }, 300);
    return () => {
      clearTimeout(timer);
    };
  }, [activeId, activeContent, activeFormat]);

  const jumpToProblem = (problem: Problem): void => {
    if (problem.line === undefined) return;
    if (state.mode === "wysiwyg" || state.mode === "preview" || state.mode === "git") {
      manager.setMode("source");
    }
    jumpTokenRef.current += 1;
    setSourceJump({ line: problem.line, column: problem.column ?? 1, token: jumpTokenRef.current });
  };

  const jumpToOutline = (item: OutlineItem): void => {
    jumpTokenRef.current += 1;
    const token = jumpTokenRef.current;
    // Word：二进制只读无源码行号，按渲染时标记的 data-docx-heading 序号定位。
    if (activeFormat === "docx") {
      const heading = document.querySelector<HTMLElement>(
        `.pane.office-pane [data-docx-heading="${item.index}"]`,
      );
      if (heading) scrollElementToRatio(heading, 1 / 3);
      return;
    }
    if (state.mode === "wysiwyg") {
      setWysiwygJump({ index: item.index, token });
      return;
    }
    if (state.mode === "source" || state.mode === "split") {
      setSourceJump({ line: item.line, column: 1, token, ratio: 1 / 3 });
      return;
    }
    const headings = document.querySelectorAll<HTMLElement>(
      ".pane:not([hidden]) .markdown-body :is(h1,h2,h3,h4,h5,h6)",
    );
    const heading = headings[item.index];
    if (heading) {
      scrollElementToRatio(heading, 1 / 3);
      return;
    }
    // 代码 / SVG / 图表类格式没有标题 DOM，退回源码按行号定位。
    manager.setMode("source");
    setSourceJump({ line: item.line, column: 1, token, ratio: 1 / 3 });
  };

  /** 定位到渲染预览中覆盖指定源码行号的块。见 doc/design.md §21.8.3。 */
  const scrollPreviewToLine = (line: number): void => {
    const blocks = [
      ...document.querySelectorAll<HTMLElement>(
        ".pane:not([hidden]) .markdown-body [data-src-line]",
      ),
    ].filter((element) => element.closest("[data-diff-ghost]") === null);
    if (blocks.length === 0) return;
    const exact = blocks.find((element) => {
      const start = Number(element.dataset["srcLine"]);
      const end = Number(element.dataset["srcEndLine"] ?? element.dataset["srcLine"]);
      return Number.isFinite(start) && line >= start && line <= (Number.isFinite(end) ? end : start);
    });
    const fallback = [...blocks]
      .reverse()
      .find((element) => Number(element.dataset["srcLine"]) <= line);
    const target = exact ?? fallback;
    target?.scrollIntoView({ block: "center", behavior: "smooth" });
    if (target) {
      // 目标块短暂高亮，便于在长文档中定位。见 §21.8.3。
      target.classList.add("diff-target");
      setTimeout(() => target.classList.remove("diff-target"), 600);
    }
  };

  const revealDiffAt = (line: number): void => {
    if (!active) return;
    jumpTokenRef.current += 1;
    const token = jumpTokenRef.current;
    if (state.mode === "source" || state.mode === "split") {
      setSourceJump({ line, column: 1, token });
      return;
    }
    if (state.mode === "wysiwyg") {
      setWysiwygDiffJump({ line, token });
      return;
    }
    scrollPreviewToLine(line);
  };

  const navigateDiff = (direction: 1 | -1): void => {
    if (diffAnchors.length === 0) return;
    const next =
      diffIndex < 0
        ? direction === 1
          ? 0
          : diffAnchors.length - 1
        : (diffIndex + direction + diffAnchors.length) % diffAnchors.length;
    // 从首/尾绕回时给出短暂提示。见 §21.8.3。
    if (diffIndex >= 0 && next === (direction === 1 ? 0 : diffAnchors.length - 1)) {
      manager.showNotice("info", direction === 1 ? t("已回到第一处") : t("已回到最后一处"));
    }
    setDiffIndex(next);
    const line = diffAnchors[next];
    if (line !== undefined) revealDiffAt(line);
  };

  const saveSession = async (): Promise<void> => {
    const snapshot: SessionState = manager.buildSession({
      mode: stateRef.current.mode,
      sidebarVisible: workspaceStateRef.current.visible,
      recent: recentRef.current,
      workspace:
        workspaceStateRef.current.roots.length > 0
          ? { roots: workspaces.collectRoots() }
          : undefined,
    });
    await manager.saveSession(snapshot);
  };

  const exportTheme = (): "light" | "dark" => {
    const theme = settingsRef.current.appearance.theme;
    return themeUsesDarkColors(theme) ? "dark" : "light";
  };

  const exportHtmlActive = async (): Promise<void> => {
    if (!FEATURES.exportHtml) return;
    const doc = activeRef.current;
    if (!doc) return;
    if (doc.format !== "markdown") {
      manager.showNotice("error", t("仅 Markdown 文档支持导出 HTML"));
      return;
    }
    try {
      // 先弹另存为窗口确认，用户选定位置后再构建 HTML 并写盘，避免导出期间干等。
      const { buildDocumentHtml, chooseHtmlSavePath, writeHtmlFile } = await import("../services/export-service");
      const savedPath = await chooseHtmlSavePath(doc);
      if (!savedPath) return; // 用户取消另存
      const html = await buildDocumentHtml(doc, {
        theme: exportTheme(),
        markdownImageMaxWidth: settingsRef.current.appearance.markdownImageMaxWidth,
      });
      await writeHtmlFile(savedPath, html);
      manager.showNotice("info", t("已导出 HTML：{0}", savedPath));
    } catch (reason) {
      manager.showNotice("error", describeError(reason));
    }
  };

  const exportPdfActive = async (): Promise<void> => {
    if (!FEATURES.exportPdf) return;
    const doc = activeRef.current;
    if (!doc) return;
    if (doc.format !== "markdown") {
      manager.showNotice("error", t("仅 Markdown 文档支持导出 PDF"));
      return;
    }
    try {
      // 先弹另存为窗口确认，用户选定位置后再构建 HTML 交给主进程打印，避免导出期间干等。
      const ref = await window.panda.dialog.saveAs({
        suggestedName: `${doc.name.replace(/\.[^.]+$/, "")}.pdf`,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (!ref) return; // 用户取消另存
      const { buildDocumentHtml } = await import("../services/export-service");
      const html = await buildDocumentHtml(doc, {
        theme: exportTheme(),
        markdownImageMaxWidth: settingsRef.current.appearance.markdownImageMaxWidth,
      });
      const result = await window.panda.export.pdf({ html, path: ref.path });
      manager.showNotice("info", t("已导出 PDF：{0}", result.path));
    } catch (reason) {
      manager.showNotice("error", describeError(reason));
    }
  };

  const exportSvgActive = async (): Promise<void> => {
    if (!FEATURES.diagrams) return;
    const doc = activeRef.current;
    if (!doc) return;
    if (doc.format !== "plantuml" && doc.format !== "mermaid") {
      manager.showNotice("error", t("仅 PlantUML / Mermaid 文档支持导出 SVG"));
      return;
    }
    try {
      const { exportDiagramSvg } = await import("../services/export-service");
      const savedPath = await exportDiagramSvg(doc);
      if (savedPath) manager.showNotice("info", t("已导出 SVG：{0}", savedPath));
    } catch (reason) {
      manager.showNotice("error", describeError(reason));
    }
  };

  /** 把当前 PDF 的文本层提取为 Markdown，另存为新文档并打开。 */
  const convertPdfToMarkdown = async (data: Uint8Array): Promise<void> => {
    if (IS_LITE) return;
    const doc = activeRef.current;
    if (!doc || doc.format !== "pdf" || !doc.path) {
      manager.showNotice("error", t("当前文档不是 PDF"));
      return;
    }
    try {
      // 先弹另存为窗口确认保存位置，用户选定后再转换并写盘，避免点击后先干等转换。
      const { chooseMarkdownSavePath, writeMarkdownFile } = await import("../services/export-service");
      const savedPath = await chooseMarkdownSavePath(doc);
      if (!savedPath) return; // 用户取消另存
      const { extractPdfMarkdown } = await import("../services/pdf-to-markdown");
      const markdown = await extractPdfMarkdown(data);
      await writeMarkdownFile(savedPath, markdown);
      manager.showNotice("info", t("已转换为 Markdown：{0}", savedPath));
      await manager.openPath(savedPath);
    } catch (reason) {
      // 文案经 t() 以便英文模式翻译；未知错误 key 会原样回退。
      manager.showNotice("error", t(describeError(reason)));
    }
  };

  useEffect(() => {
    manager.onSessionTick = saveSession;
    manager.openWorkspaceFolder = () => workspaces.openPicker();
    return () => {
      manager.onSessionTick = null;
      manager.openWorkspaceFolder = async () => undefined;
    };
  }, [manager, workspaces]);

  useEffect(() => {
    let disposed = false;
    const bootstrap = async (): Promise<void> => {
      const loaded = await settingsStore.load();
      manager.setAutoSave(loaded.editor.autoSave);
      manager.setAutoSaveDelay(loaded.editor.autoSaveDelay);
      manager.setSaveEol(loaded.editor.eol);
      manager.ensureSessionTimer();
      await refreshExtensionFormats();
      const session = await window.panda.session.load();
      if (session && !disposed) {
        if (!session.sidebarVisible) workspaces.setVisible(false);
        if (session.workspace) {
          const roots =
            session.workspace.roots ??
            (session.workspace.rootPath
              ? [{ rootPath: session.workspace.rootPath, expanded: session.workspace.expanded ?? [] }]
              : []);
          for (const root of roots) {
            await workspaces.openPath(root.rootPath, root.expanded);
          }
        }
        await manager.restoreSession(session);
      }
      const drafts = await window.panda.drafts.list();
      if (!disposed && drafts.length > 0) setRecoveries(drafts);
      const list = await window.panda.recent.list();
      if (!disposed) setRecent(list);
      // 文件关联/启动参数带来的文档
      const pending = await window.panda.app.pendingOpenPaths();
      for (const filePath of pending) {
        await manager.openPath(filePath);
      }
    };
    void bootstrap();

    const offFsChanged = window.panda.onFsChanged((event) => {
      manager.handleFsChanged(event);
      workspaces.handleFsChanged(event);
    });
    const onPageHide = (): void => {
      void saveSession();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      disposed = true;
      offFsChanged();
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [manager, workspaces]);

  // 关闭最后一个文档回到欢迎页时刷新最近文件，避免展示打开前的旧列表。
  useEffect(() => {
    if (state.documents.length > 0) return;
    let disposed = false;
    void window.panda.recent
      .list()
      .then((list) => {
        if (!disposed) setRecent(list);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [state.documents.length]);

  useEffect(() => {
    return window.panda.onOpenPath((filePath) => {
      void manager.openPath(filePath);
    });
  }, [manager]);

  // 应用退出确认：主进程拦截窗口关闭后请求此弹窗，选择通过 IPC 回传。
  useEffect(() => {
    return window.panda.onQuitConfirm(() => {
      void (async () => {
        try {
          const choice = await requestConfirm({
            title: t("退出应用"),
            message: t("确定退出应用吗？"),
            buttons: [t("退出"), t("取消")],
            defaultId: 1,
            cancelId: 1,
          });
          await window.panda.app.respondQuitConfirm(choice === 0);
        } catch {
          await window.panda.app.respondQuitConfirm(false).catch(() => undefined);
        }
      })();
    });
  }, []);

  // 导出下拉：点击外部或按 Esc 关闭；切换文档 / 显示模式时自动收起。
  useEffect(() => {
    if (!exportMenuOpen) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && !exportWrapRef.current?.contains(event.target)) {
        setExportMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setExportMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [exportMenuOpen]);

  useEffect(() => {
    setExportMenuOpen(false);
  }, [state.activeId, state.mode]);

  // 标签超出滚动区宽度时显示左右滚动按钮；「全部标签」始终固定在 Tab 栏最左侧。见 doc/design.md §15.1。
  useLayoutEffect(() => {
    const host = tabScrollRef.current;
    const items = tabItemsRef.current;
    const actions = tabActionsRef.current;
    if (!host || !items) return;
    let frame = 0;
    const measure = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!host.isConnected) return;
        const overflow = Math.max(host.scrollWidth, items.scrollWidth) > host.clientWidth + 1;
        setTabsOverflow(overflow);
        setCanScrollTabs({
          left: host.scrollLeft > 1,
          right: overflow && host.scrollLeft < host.scrollWidth - host.clientWidth - 1,
        });
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    observer.observe(items);
    if (actions) observer.observe(actions);
    host.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      host.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [state.documents.length]);

  const scrollTabs = (direction: -1 | 1): void => {
    tabScrollRef.current?.scrollBy({ left: direction * 240, behavior: "smooth" });
  };

  // 活动标签滚动到可视区：溢出菜单、搜索跳转、固定或拖拽重排标签时同样生效。
  // 依赖含 tabsOverflow：溢出按钮出现/消失会挤占（或释放）滚动区宽度，
  // 刚滚到位的活动标签可能被再次挤出可视区，需再校正一次。
  const tabLayoutKey = state.documents.map((doc) => `${doc.id}:${doc.pinned ? "pinned" : "regular"}`).join("|");
  useEffect(() => {
    tabItemsRef.current
      ?.querySelector<HTMLElement>(".tab-item.active")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [state.activeId, tabLayoutKey, tabsOverflow]);

  /** 关闭全部文档：固定标签保留；dirty 时弹四选一（全部保存 / 全部丢弃 / 逐个询问 / 取消）。 */
  const closeAllDocuments = async (): Promise<void> => {
    const docs = manager.getState().documents.filter((doc) => !doc.pinned);
    if (docs.length === 0) return;
    const dirtyCount = docs.filter((doc) => doc.dirty).length;
    const ids = docs.map((doc) => doc.id);

    try {
      let mode: "saveAll" | "discardAll" | "askOneByOne" | "cancel" | null = null;
      if (dirtyCount > 0) {
        const choice = await requestConfirm({
          message: t("关闭全部 {0} 个文档（其中 {1} 个有未保存修改）", ids.length, dirtyCount),
          detail: t("“逐个询问”会对每个未保存文档逐一弹出三选一对话框。"),
          buttons: [t("全部保存"), t("全部丢弃"), t("逐个询问"), t("取消")],
          defaultId: 0,
          cancelId: 3,
        });
        mode = choice === null ? "cancel" : (["saveAll", "discardAll", "askOneByOne", "cancel"] as const)[choice] ?? "cancel";
        if (mode === "cancel") return;
      } else {
        if (!(await confirmDialog(t("确定关闭全部 {0} 个文档吗？", ids.length)))) return;
        mode = "saveAll";
      }

      if (mode === "saveAll") {
        for (const id of ids) {
          await manager.closeDocument(id, { saveAll: true });
        }
      } else if (mode === "discardAll") {
        for (const id of ids) {
          await manager.closeDocument(id, { discardAll: true });
        }
      } else {
        // askOneByOne：保留原 for...of await，让每个 dirty 弹三选一 dialog
        for (const id of ids) {
          await manager.closeDocument(id);
          // 文档仍在列表中说明关闭被取消，中止剩余关闭。
          if (manager.getState().documents.some((item) => item.id === id)) break;
        }
      }
    } finally {
      setTabMenu(null);
      tabMenuButtonRef.current?.focus();
    }
  };

  useEffect(() => {
    return window.panda.onMenuCommand((command) => {
      switch (command) {
        case "view.find":
          requestSearch("find");
          return;
        case "view.replace":
          requestSearch("replace");
          return;
        case "view.settings":
          setSettingsOpen(true);
          return;
        case "workspace.open":
          void workspaces.openPicker();
          return;
        case "latex.compile":
          setCompileSignal((value) => value + 1);
          return;
        case "file.exportHtml":
          void exportHtmlActive();
          return;
        case "file.exportPdf":
          void exportPdfActive();
          return;
        case "file.exportSvg":
          void exportSvgActive();
          return;
        case "view.performance":
          setPerfVisible((visible) => !visible);
          return;
        default:
          void manager.runMenuCommand(command);
      }
    });
  }, [manager, workspaces, requestSearch]);

  // 原生窗口菜单已关闭，常用快捷键改由渲染层统一处理。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (hasPendingConfirmDialog()) {
        if (event.ctrlKey || event.metaKey) event.preventDefault();
        return;
      }
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === "p" && event.shiftKey) return;
      if (key === "n" && !event.shiftKey) {
        event.preventDefault();
        void manager.runMenuCommand("file.new");
      } else if (key === "o") {
        event.preventDefault();
        void manager.runMenuCommand(event.shiftKey ? "workspace.open" : "file.open");
      } else if (key === "s") {
        event.preventDefault();
        void manager.runMenuCommand(event.shiftKey ? "file.saveAs" : "file.save");
      } else if (key === "w") {
        event.preventDefault();
        void manager.runMenuCommand("file.close");
      } else if (key === "f") {
        event.preventDefault();
        requestSearch("find");
      } else if (key === "h" && !IS_MAC) {
        event.preventDefault();
        requestSearch("replace");
      } else if (key === "b") {
        event.preventDefault();
        setCompileSignal((value) => value + 1);
      } else if (key === ",") {
        event.preventDefault();
        setSettingsOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [manager, workspaces, requestSearch]);

  // 改动导航：Ctrl+Shift+D 开关，F7 / Shift+F7 在改动间循环。见 §21.8.8。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "d") {
        if (!activeId) return;
        event.preventDefault();
        updateDiffOption(activeId, { enabled: !diffEnabled });
        return;
      }
      if (event.key === "F7" && diffEnabled) {
        event.preventDefault();
        navigateDiff(event.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [activeId, diffEnabled, diffAnchors, diffIndex, state.mode, active]);

  useEffect(() => {
    setCursor({ line: 1, column: 1 });
  }, [state.activeId]);

  // 把拖拽结果写入 CSS 变量；不在 inline style 中重复声明，避免其他重渲染把拖拽中的宽度覆盖。
  useLayoutEffect(() => {
    appRef.current?.style.setProperty("--sidebar-width", `${sidebarWidth}px`);
  }, [sidebarWidth]);

  useLayoutEffect(() => {
    const element = workspacePaneRef.current;
    if (!element || state.mode !== "split") return;
    element.style.setProperty("--split-ratio", `${splitRatio}%`);
  }, [splitRatio, state.mode, state.activeId]);

  // Markdown split-view scroll sync: preview blocks carry data-src-line anchors,
  // and both panes map the same viewport ratio (1/3) onto source lines.
  // Other formats do not participate. Only vertical scrolling is synced.
  //
  // Echo suppression is position-based, not time-based. Every programmatic write
  // records the exact scrollTop of the target pane. Its scroll event is ignored
  // only if it arrives at that position within ECHO_MS. Any real user input
  // (wheel, keyboard, pointer) clears pending echoes, so keyboard scrolling and
  // scrollbar dragging are never swallowed by a stale cooldown window.
  useEffect(() => {
    if (state.mode !== "split" || active?.format !== "markdown") return;
    const source = sourcePaneRef.current?.querySelector<HTMLElement>(".cm-scroller");
    const preview = previewPaneRef.current?.querySelector<HTMLElement>(".preview-pane");
    if (!source || !preview) return;
    const RATIO = 1 / 3;
    const ECHO_MS = 250;
    type Pane = "source" | "preview";
    const expected = new Map<Pane, { top: number; until: number }>();
    const panes: Record<Pane, HTMLElement> = { source, preview };

    // Read live DOM on every sync: preview HTML is rendered asynchronously and
    // code-block enhancement replaces nodes, so element references go stale.
    // Only visible outermost blocks with forward-moving source lines are used:
    // nested list/table cells share ranges, hidden MyST tabs have zero geometry,
    // and expanded directives reuse relative line numbers such as 1 or 6.
    const readAnchors = (): { elements: HTMLElement[]; anchors: LineAnchorGeometry[] } => {
      const elements = [...preview.querySelectorAll<HTMLElement>("[data-src-line]")].filter(
        (element) => {
          const rect = element.getBoundingClientRect();
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            !element.parentElement?.closest("[data-src-line]")
          );
        },
      );
      const hostRect = preview.getBoundingClientRect();
      const scrollTop = preview.scrollTop;
      const candidates = elements.map((element) => {
        const rect = element.getBoundingClientRect();
        const start = Number(element.dataset.srcLine);
        const end = Number(element.dataset.srcEndLine ?? element.dataset.srcLine);
        return {
          start: Number.isFinite(start) ? start : 1,
          end: Number.isFinite(end) ? end : start,
          top: rect.top - hostRect.top + scrollTop,
          bottom: rect.bottom - hostRect.top + scrollTop,
        };
      });
      const indices = monotonicAnchorIndices(candidates);
      return {
        elements: indices.map((index) => elements[index]!),
        anchors: indices.map((index) => candidates[index]!),
      };
    };

    const writeScroll = (pane: Pane, top: number): void => {
      const host = panes[pane];
      if (Math.abs(host.scrollTop - top) < 1) return;
      host.scrollTop = top;
      expected.set(pane, { top: host.scrollTop, until: performance.now() + ECHO_MS });
    };

    const isEcho = (pane: Pane): boolean => {
      const pending = expected.get(pane);
      if (!pending) return false;
      expected.delete(pane);
      return (
        performance.now() <= pending.until &&
        Math.abs(panes[pane].scrollTop - pending.top) <= 2
      );
    };

    const ratioSync = (from: Pane, to: Pane): void => {
      const ratio = elementScrollRatio(panes[from]);
      if (ratio === null) return;
      writeScroll(to, scrollTopForRatio(panes[to], ratio));
    };

    const apply = (from: Pane): void => {
      const to: Pane = from === "source" ? "preview" : "source";
      const { elements, anchors } = readAnchors();
      if (anchors.length === 0) {
        ratioSync(from, to);
        return;
      }
      if (from === "source") {
        // Source line at 1/3 viewport -> nearest preview block at 1/3 viewport.
        const line = sourceEditorRef.current?.getViewportLineAtRatio(RATIO);
        if (!line) return;
        const index = nearestAnchorForLine(anchors, line);
        const target = index === null ? undefined : elements[index];
        if (!target) return;
        const rect = target.getBoundingClientRect();
        const hostRect = preview.getBoundingClientRect();
        writeScroll(
          "preview",
          ratioScrollTop(
            preview.scrollTop,
            rect.top - hostRect.top,
            preview.clientHeight,
            RATIO,
          ),
        );
        return;
      }
      // Preview marker at 1/3 viewport -> source line at the same ratio.
      const marker = preview.scrollTop + preview.clientHeight * RATIO;
      const index = nearestAnchorForViewportTop(anchors, marker);
      const anchor = index === null ? undefined : anchors[index];
      if (!anchor?.start) return;
      if (sourceEditorRef.current?.getViewportLineAtRatio(RATIO) === anchor.start) return;
      sourceEditorRef.current?.revealLineAtRatio(anchor.start, RATIO);
      expected.set("source", { top: source.scrollTop, until: performance.now() + ECHO_MS });
    };

    const onSource = (): void => {
      if (isEcho("source")) return;
      apply("source");
    };
    const onPreview = (): void => {
      if (isEcho("preview")) return;
      apply("preview");
    };

    // Real input always outranks a pending programmatic echo.
    const clearEcho = (): void => expected.clear();
    source.addEventListener("scroll", onSource, { passive: true });
    preview.addEventListener("scroll", onPreview, { passive: true });
    source.addEventListener("wheel", clearEcho, { passive: true });
    preview.addEventListener("wheel", clearEcho, { passive: true });
    source.addEventListener("pointerdown", clearEcho, { passive: true });
    preview.addEventListener("pointerdown", clearEcho, { passive: true });
    source.addEventListener("keydown", clearEcho, { passive: true });
    preview.addEventListener("keydown", clearEcho, { passive: true });
    window.addEventListener("pointerdown", clearEcho, true);
    return () => {
      source.removeEventListener("scroll", onSource);
      preview.removeEventListener("scroll", onPreview);
      source.removeEventListener("wheel", clearEcho);
      preview.removeEventListener("wheel", clearEcho);
      source.removeEventListener("pointerdown", clearEcho);
      preview.removeEventListener("pointerdown", clearEcho);
      source.removeEventListener("keydown", clearEcho);
      preview.removeEventListener("keydown", clearEcho);
      window.removeEventListener("pointerdown", clearEcho, true);
    };
  }, [state.mode, state.activeId, active?.format]);

  /** 拖拽侧栏分隔条调整宽度，并记住用户选择。 */
  const beginSidebarResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarWidthRef.current;
    const app = appRef.current;
    const move = (moveEvent: PointerEvent): void => {
      const next = Math.max(120, Math.min(480, startWidth + moveEvent.clientX - startX));
      sidebarWidthRef.current = next;
      // 拖拽期间直接写 CSS 变量，避免 React 每帧重渲染导致闪烁。
      app?.style.setProperty("--sidebar-width", `${next}px`);
    };
    const end = (): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      document.body.classList.remove("resizing");
      setSidebarWidth(sidebarWidthRef.current);
      try {
        localStorage.setItem("panda.sidebarWidth", String(sidebarWidthRef.current));
      } catch {
        // 忽略无痕模式下的存储失败。
      }
    };
    document.body.classList.add("resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
  };

  /** 分栏模式下拖拽中间分隔条调整源码/预览比例。 */
  const beginSplitResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    const container = event.currentTarget.parentElement;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const move = (moveEvent: PointerEvent): void => {
      const ratio = Math.max(25, Math.min(75, ((moveEvent.clientX - rect.left) / rect.width) * 100));
      splitRatioRef.current = ratio;
      container.style.setProperty("--split-ratio", `${ratio}%`);
    };
    const end = (): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      document.body.classList.remove("resizing");
      setSplitRatio(splitRatioRef.current);
    };
    document.body.classList.add("resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
  };

  // 将外部文件/目录拖入主显示区时打开（与侧栏拖放行为一致）。
  const dropDepthRef = useRef(0);
  const [dropActive, setDropActive] = useState(false);
  const dropHasFiles = (event: ReactDragEvent<HTMLElement>): boolean =>
    Array.from(event.dataTransfer.types).includes("Files");
  const handleEditorDragEnter = (event: ReactDragEvent<HTMLElement>): void => {
    if (!dropHasFiles(event)) return;
    event.preventDefault();
    dropDepthRef.current += 1;
    setDropActive(true);
  };
  const handleEditorDragOver = (event: ReactDragEvent<HTMLElement>): void => {
    if (!dropHasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };
  const handleEditorDragLeave = (event: ReactDragEvent<HTMLElement>): void => {
    if (!dropHasFiles(event)) return;
    dropDepthRef.current = Math.max(0, dropDepthRef.current - 1);
    if (dropDepthRef.current === 0) setDropActive(false);
  };
  const handleEditorDrop = (event: ReactDragEvent<HTMLElement>): void => {
    if (!dropHasFiles(event)) return;
    // 若内部编辑器已消费该拖放（如正文拖入图片以插入），则不再打开为文档。
    if (event.defaultPrevented) {
      dropDepthRef.current = 0;
      setDropActive(false);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    dropDepthRef.current = 0;
    setDropActive(false);
    const paths = Array.from(event.dataTransfer.files)
      .map((file) => window.panda.getPathForFile(file))
      .filter((filePath) => filePath.length > 0);
    for (const filePath of paths) {
      void window.panda.fs
        .inspectDrop({ path: filePath })
        .then((info) => {
          if (info.isFile) {
            void manager.openPath(info.ref.path, info.ref.rootId);
          } else {
            void workspaces.openPath(info.ref.path, []);
          }
        })
        .catch(() => undefined);
    }
  };

  return (
    <StatusZoomSlotContext.Provider value={zoomSlotEl}>
    <div className="app" ref={appRef}>
      <header className="toolbar">
        {/* 三栏布局：左侧折叠开关、中间品牌、右侧操作按钮；品牌相对窗口居中。 */}
        <div className="toolbar-start">
          {/* 折叠/展开边栏：单一开关，图标随状态切换，固定在标题栏最左。 */}
          <button
            type="button"
            className="icon-button toolbar-icon"
            aria-label={workspace.visible ? t("折叠工作区") : t("展开工作区")}
            data-tip={workspace.visible ? t("折叠工作区") : t("展开工作区")}
            onClick={() => workspaces.setVisible(!workspace.visible)}
          >
            <Icon name={workspace.visible ? "sidebar-close" : "sidebar-open"} />
          </button>
          {/* 边栏折叠时，在开关后用 | 分隔并把各标签图标移到后面；点图标展开并切换到对应标签。 */}
          {!workspace.visible && (
            <>
              <span className="toolbar-divider" aria-hidden="true" />
              {sidebarTabs.map((key) => {
                const label =
                  key === "files" ? t("工作区") : key === "outline" ? t("大纲") : t("Git");
                const count = key === "source-control" ? gitState.snapshot?.changes.length ?? 0 : 0;
                return (
                  <button
                    key={key}
                    type="button"
                    className="icon-button toolbar-icon toolbar-tab"
                    aria-label={label}
                    aria-pressed={sidebarTab === key}
                    data-tip={label}
                    onClick={() => {
                      setSidebarTab(key);
                      workspaces.setVisible(true);
                    }}
                  >
                    <Icon name={SIDEBAR_TAB_ICON[key]} />
                    {count > 0 && <span className="toolbar-tab-badge">{count}</span>}
                  </button>
                );
              })}
            </>
          )}
        </div>
        <div className="brand" title={PRODUCT_NAME}>
          <PandaMark size={19} />
          <span className="brand-name">{PRODUCT_NAME}</span>
        </div>
        <div className="toolbar-end">
          {/* Git 显示模式入口已移到编辑区模式条最右侧的 git 按钮。见 §21.15。 */}
          {/* 文档操作常驻顶层：新建文件；打开文件的入口在工作区工具栏。 */}
          {FEATURES.editing && (
            <>
              <button
                type="button"
                className="icon-button toolbar-icon tip-left"
                aria-label={t("新建文件")}
                data-tip={t("新建文件")}
                onClick={() => manager.newDocument()}
              >
                <Icon name="file-plus" />
              </button>
              <span className="toolbar-divider" aria-hidden="true" />
            </>
          )}
          <button
            type="button"
            className="icon-button toolbar-icon tip-left"
            aria-label={t("设置")}
            data-tip={t("设置（Ctrl+,）")}
            onClick={() => setSettingsOpen(true)}
          >
            <Icon name="settings" />
          </button>
          {/* 与 Windows titleBarOverlay 的系统按钮（最小化/最大化/关闭）视觉分隔。 */}
          <span className="toolbar-divider" aria-hidden="true" />
        </div>
      </header>

      <div className="main-row">
        {workspace.visible ? (
          <>
            <WorkspacePanel
              store={workspaces}
              activePath={
                state.documents.find((doc) => doc.id === state.activeId)?.path ?? null
              }
              onOpenFile={(node, rootId) => void manager.openWorkspaceFile(node.path, rootId)}
              onOpenFiles={() => void manager.openFiles()}
              onOpenPath={(filePath, rootId) => void manager.openPath(filePath, rootId)}
              onRenamed={(oldPath, ref) => void manager.repathDocument(oldPath, ref)}
              onDeleted={(filePath) => {
                void manager.removeDocumentByPath(filePath);
              }}
              onNotice={(kind, message) => manager.showNotice(kind, message)}
              outline={
                <OutlinePanel
                  items={activeFormat === "docx" ? officeOutline : outline}
                  onSelect={jumpToOutline}
                />
              }
              sourceControl={FEATURES.git ? (
                <GitPanel
                  store={git}
                  state={gitState}
                  dirtyFiles={gitDirtyFiles}
                  pullStrategy={settings.git.pullStrategy}
                  onRecord={(kind, message) => manager.recordNotice(kind, message)}
                  onNotice={(kind, message) => manager.showNotice(kind, message)}
                  repos={gitRepoOptions}
                  selectedRepo={gitRepoSelected}
                  onSelectRepo={setGitRepoChoice}
                  onSaveAll={async () => {
                    if (!gitRoot) return true;
                    const saved = await manager.saveDocumentsInRoot(gitRoot);
                    await git.refresh();
                    return saved;
                  }}
                  onOpenFile={(filePath) => openGitFile(filePath, "buffer")}
                  onOpenDocument={(filePath) => void manager.openPath(filePath).catch(() => undefined)}
                  onOpenStagedFile={(filePath) => openGitFile(filePath, "index")}
                  onOpenCommitFile={(shortHash, file) => openCommitFile(shortHash, file)}
                  onOpenCompareFile={openCompareFile}
                  onOpenConflictFile={(filePath) => openConflictFile(filePath)}
                />
              ) : null}
              sourceControlCount={FEATURES.git ? gitState.snapshot?.changes.length ?? 0 : 0}
              tab={sidebarTab}
              onTabChange={setSidebarTab}
            />
            <div
              className="resizer sidebar-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label={t("调整侧栏宽度")}
              onPointerDown={beginSidebarResize}
            />
          </>
        ) : null}

        <div
          className={dropActive ? "editor-area dragging" : "editor-area"}
          onDragEnter={handleEditorDragEnter}
          onDragOver={handleEditorDragOver}
          onDragLeave={handleEditorDragLeave}
          onDrop={handleEditorDrop}
        >
          {dropActive && (
            <div className="editor-drop-hint" aria-hidden="true">
              <Icon name="folder-open" size={22} />
              <span>{t("松开以打开文件或文件夹")}</span>
            </div>
          )}
          <div className="tabstrip">
            {/* Standalone tool button; spacing and surface isolate it from the tab list. */}
            <button
              ref={tabMenuButtonRef}
              type="button"
              className="tab-overflow-button"
              aria-label={t("全部标签")}
              title={t("全部标签")}
              aria-expanded={tabMenu !== null}
              onClick={(event) => {
                if (tabMenu) {
                  setTabMenu(null);
                  return;
                }
                const rect = event.currentTarget.getBoundingClientRect();
                setTabMenu({ top: rect.bottom + 2, left: rect.left });
              }}
            >
              <Icon name="list" size={14} />
            </button>
            <div className="tabstrip-scroll" ref={tabScrollRef} data-overflow={tabsOverflow ? "true" : "false"}>
              <div
                className="tabstrip-items"
                role="tablist"
                aria-label={t("打开的文档")}
                ref={tabItemsRef}
              >
                {state.documents.map((doc) => (
                  <div
                    key={doc.id}
                    className={doc.id === state.activeId ? "tab-item active" : "tab-item"}
                    draggable
                    title={doc.path ?? doc.name}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      const margin = 170;
                      setTabContextMenu({
                        top: Math.min(event.clientY, window.innerHeight - 100),
                        left: Math.min(event.clientX, window.innerWidth - margin),
                        docId: doc.id,
                      });
                    }}
                    onMouseDown={(event) => {
                      // 阻止中键在标签上触发自动滚动。
                      if (event.button === 1) event.preventDefault();
                    }}
                    onAuxClick={(event) => {
                      if (event.button !== 1) return;
                      // 固定标签不允许中键关闭，与 VS Code 行为一致。
                      if (doc.pinned) return;
                      event.preventDefault();
                      void manager.closeDocument(doc.id);
                    }}
                    onDragStart={(event) => {
                      dragTabRef.current = doc.id;
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", doc.id);
                    }}
                    onDragOver={(event) => {
                      if (!dragTabRef.current || dragTabRef.current === doc.id) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      const fromId = dragTabRef.current ?? event.dataTransfer.getData("text/plain");
                      dragTabRef.current = null;
                      if (fromId) manager.moveDocument(fromId, doc.id);
                    }}
                    onDragEnd={() => {
                      dragTabRef.current = null;
                    }}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={doc.id === state.activeId}
                      className={doc.pinned ? "tab tab-pinned" : "tab"}
                      onClick={() => manager.setActive(doc.id)}
                    >
                      <span
                        role="button"
                        tabIndex={-1}
                        className="tab-pin-slot"
                        aria-label={doc.pinned ? t("取消固定 {0}", doc.name) : t("固定 {0}", doc.name)}
                        title={doc.pinned ? t("取消固定 {0}", doc.name) : t("固定 {0}", doc.name)}
                        onClick={(event) => {
                          event.stopPropagation();
                          manager.togglePinDocument(doc.id);
                        }}
                        onKeyDown={(event) => {
                          if (event.key !== "Enter" && event.key !== " ") return;
                          event.preventDefault();
                          event.stopPropagation();
                          manager.togglePinDocument(doc.id);
                        }}
                      >
                        <Icon name={fileIconForPath(doc.path, doc.format)} size={13} className="tab-icon tab-file-icon" />
                        <Icon
                          name={doc.pinned ? "unlock" : "lock"}
                          size={12}
                          className={`tab-pin-hover ${doc.pinned ? "tab-unlock-icon" : "tab-lock-icon"}`}
                        />
                        {doc.pinned && <Icon name="lock" size={9} className="tab-pin-badge tab-lock-icon" />}
                      </span>
                      {doc.dirty && <span className="tab-dot" aria-label={t("未保存")} />}
                      <span className="tab-name">{doc.name}</span>
                    </button>
                    {!doc.pinned && (
                      <button
                        type="button"
                        className="tab-close"
                        aria-label={t("关闭 {0}", doc.name)}
                        title={t("关闭 {0}", doc.name)}
                        onClick={(event) => {
                          event.stopPropagation();
                          void manager.closeDocument(doc.id);
                        }}
                      >
                        <Icon name="close" size={12} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {state.documents.length === 0 && (
                <span className="tabstrip-empty">{t("未打开文档")}</span>
              )}
            </div>
            <div className="tabstrip-actions" ref={tabActionsRef}>
              {tabsOverflow && (
                <div className="tab-scroll-group" role="group" aria-label={t("标签滚动")}>
                  <button
                    type="button"
                    className="tab-scroll"
                    aria-label={t("向左滚动标签")}
                    title={t("向左滚动标签")}
                    disabled={!canScrollTabs.left}
                    onClick={() => scrollTabs(-1)}
                  >
                    <Icon name="chevron-left" size={14} />
                  </button>
                  <button
                    type="button"
                    className="tab-scroll"
                    aria-label={t("向右滚动标签")}
                    title={t("向右滚动标签")}
                    disabled={!canScrollTabs.right}
                    onClick={() => scrollTabs(1)}
                  >
                    <Icon name="chevron-right" size={14} />
                  </button>
                </div>
              )}
              {modeControls && (
                <>
                  <span className="tabstrip-divider" aria-hidden="true" />
                  <div className="tabstrip-modes">{modeControls}</div>
                </>
              )}
            </div>
          </div>

      {tabMenu && (
        <>
          <div className="tab-menu-backdrop" onClick={() => setTabMenu(null)} />
          <div
            className="tab-menu"
            role="menu"
            aria-label={t("全部标签")}
            style={{ top: tabMenu.top, left: tabMenu.left }}
          >
            {state.documents.map((doc) => (
              <div
                key={doc.id}
                className={doc.id === state.activeId ? "tab-menu-item active" : "tab-menu-item"}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="tab-menu-open"
                  title={doc.path ?? doc.name}
                  onClick={() => {
                    manager.setActive(doc.id);
                    setTabMenu(null);
                  }}
                >
                  <Icon name={fileIconForPath(doc.path, doc.format)} size={13} className="tab-menu-icon" />
                  {doc.pinned && <Icon name="pin" size={11} className="tab-menu-pin" />}
                  {doc.dirty && <span className="tab-dot" aria-label={t("未保存")} />}
                  <span className="tab-menu-name">{doc.name}</span>
                  {doc.id === state.activeId && (
                    <span className="tab-menu-mark">{t("当前")}</span>
                  )}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tab-menu-close"
                  aria-label={t("关闭 {0}", doc.name)}
                  title={doc.pinned ? t("固定标签需先取消固定") : t("关闭 {0}", doc.name)}
                  disabled={doc.pinned}
                  onClick={(event) => {
                    event.stopPropagation();
                    void manager.closeDocument(doc.id).then(() => {
                      // 关掉最后一个文档时同步收起菜单。
                      if (manager.getState().documents.length === 0) setTabMenu(null);
                    });
                  }}
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
            ))}
            {state.documents.length > 0 && (
              <div className="tab-menu-footer">
                <button
                  type="button"
                  role="menuitem"
                  className="tab-menu-action"
                  onClick={() => void closeAllDocuments()}
                >
                  <Icon name="close" size={12} />
                  {t("关闭全部")}
                </button>
              </div>
            )}
          </div>
        </>
      )}

      {tabContextMenu && (
        <>
          <div className="tab-menu-backdrop" onClick={() => setTabContextMenu(null)} />
          <div
            className="tab-menu tab-context-menu"
            role="menu"
            aria-label={t("标签操作")}
            style={{ top: tabContextMenu.top, left: tabContextMenu.left }}
          >
            <button
              type="button"
              role="menuitem"
              className="tab-menu-action"
              onClick={() => {
                manager.togglePinDocument(tabContextMenu.docId);
                setTabContextMenu(null);
              }}
            >
              <Icon name="pin" size={12} />
              {state.documents.find((doc) => doc.id === tabContextMenu.docId)?.pinned
                ? t("取消固定")
                : t("固定标签")}
            </button>
          </div>
        </>
      )}

      {conflict && (
        <div className="banner banner-warning" role="alert">
          <span className="banner-text">
            {conflict.message}
            {conflict.diskMtimeMs !== undefined && conflict.localMtimeMs !== undefined
              ? t("（本地修改于 {0}）", formatTime(conflict.localMtimeMs))
              : ""}
          </span>
          <button
            type="button"
            className="button small"
            onClick={() => void manager.reloadFromDisk(conflict.documentId)}
          >
            {t("重新加载")}
          </button>
          <button
            type="button"
            className="button small"
            onClick={() => void manager.overwriteFromDisk(conflict.documentId)}
          >
            {t("覆盖保存")}
          </button>
          <button
            type="button"
            className="button small"
            onClick={() => {
              manager.dismissConflict();
              void manager.saveDocumentAs(conflict.documentId);
            }}
          >
            {t("另存为")}
          </button>
          <button type="button" className="button small ghost" onClick={() => manager.dismissConflict()}>
            {t("忽略")}
          </button>
        </div>
      )}

      {state.toasts.length > 0 && (
        <div className="toast-stack" role="region" aria-label={t("通知")}>
          {state.toasts.map((toast) => (
            <div
              key={toast.id}
              className={`toast toast-${toast.kind}`}
              role={toast.kind === "error" ? "alert" : "status"}
            >
              <span className="toast-text">{toast.message}</span>
              <button
                type="button"
                className="toast-close"
                aria-label={t("关闭")}
                onClick={() => manager.dismissToast(toast.id)}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          ))}
        </div>
      )}

      {noticesOpen && (
        <>
          <div
            className="notice-overlay"
            aria-hidden="true"
            onClick={() => setNoticesOpen(false)}
          />
          <div className="notice-popover" role="dialog" aria-label={t("通知历史")}>
            <div className="notice-popover-head">
              <span className="notice-popover-title">{t("通知历史")}</span>
              <button
                type="button"
                className="button small ghost"
                disabled={state.notices.length === 0}
                onClick={() => manager.clearNotices()}
              >
                {t("全部清除")}
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={t("关闭")}
                onClick={() => setNoticesOpen(false)}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
            {state.notices.length === 0 ? (
              <p className="placeholder notice-empty">{t("暂无通知记录")}</p>
            ) : (
              <>
                <div className="notice-head" aria-hidden="true">
                  <span>ID</span>
                  <span>{t("类型")}</span>
                  <span>{t("内容")}</span>
                  <span>{t("时间")}</span>
                  <span>{t("重要级别")}</span>
                  <span />
                </div>
                <ul className="notice-list">
                  {state.notices.map((entry) => (
                    <li key={entry.id} className="notice-item">
                      <span className="notice-id">#{entry.id}</span>
                      <span className={`notice-kind notice-kind-${entry.kind}`}>
                        {t(NOTICE_KIND_LABELS[entry.kind])}
                      </span>
                      <span className="notice-message" title={entry.message}>
                        {entry.message}
                      </span>
                      <span className="notice-time">{formatClock(entry.at)}</span>
                      <span className={`notice-level notice-level-${entry.level}`}>
                        {getLocale() === "en"
                          ? NOTICE_LEVEL_LABELS[entry.level].en
                          : NOTICE_LEVEL_LABELS[entry.level].zh}
                      </span>
                      <button
                        type="button"
                        className="icon-button notice-remove"
                        aria-label={t("删除此条通知")}
                        title={t("删除此条通知")}
                        onClick={() => manager.removeNotice(entry.id)}
                      >
                        <Icon name="close" size={10} />
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </>
      )}

      {diffEnabled && diffState.status === "error" && (
        <div className="banner banner-warning" role="status">
          <span className="banner-text">
            {t("读取差异基线失败：{0}", diffState.message ?? t("未知错误"))}
          </span>
          <button
            type="button"
            className="button small"
            onClick={() => setDiffRefresh((value) => value + 1)}
          >
            {t("重试")}
          </button>
          <button
            type="button"
            className="button small ghost"
            onClick={() => updateDiffOption(activeId, { base: "lastSave" })}
          >
            {t("改用上次保存")}
          </button>
        </div>
      )}

        {active ? (
          <div className="editor-area">
          <main ref={workspacePaneRef} className={`workspace mode-${state.mode}`}>
            {FEATURES.wysiwyg && (
            <section
              className="pane wysiwyg-pane"
              hidden={activeIsBinary || active.format !== "markdown" || state.mode !== "wysiwyg"}
              aria-label={t("所见即所得编辑")}
            >
              <WysiwygPane
                document={active}
                mode={state.mode}
                searchRequest={searchRequest}
                jump={wysiwygJump}
                diff={previewDiff}
                diffJump={wysiwygDiffJump}
                onChange={(content) => manager.updateContent(active.id, content)}
                onNotice={(message) => manager.showNotice("info", message)}
                pasteAsMarkdown={settings.editor.pasteAsMarkdown}
                onRequestDocumentPath={async () => {
                  const current = activeRef.current;
                  if (!current) return null;
                  if (current.path) return current.path;
                  await manager.saveDocumentAs(current.id);
                  return (
                    manager.getState().documents.find((item) => item.id === current.id)?.path ?? null
                  );
                }}
              />
            </section>
            )}
            {FEATURES.source && (
            <section
              ref={sourcePaneRef}
              className="pane source-pane"
              hidden={
                activeIsBinary ||
                state.mode === "preview" ||
                state.mode === "wysiwyg" ||
                state.mode === "git"
              }
              aria-label={t("源码编辑")}
            >
              <SourcePane
                document={active}
                mode={state.mode}
                searchRequest={
                  state.mode === "source" || state.mode === "split" ? searchRequest : null
                }
                jump={sourceJump}
                tabSize={settings.editor.tabSize}
                insertSpaces={settings.editor.insertSpaces}
                showLineNumbers={settings.editor.showLineNumbers}
                diffMarkers={sourceDiffMarkers}
                onChange={(content) => manager.updateContent(active.id, content)}
                onSelection={(info) => {
                  setCursor(info);
                  manager.updateCursor(active.id, info);
                }}
                onFolds={(lines) => manager.updateFolds(active.id, lines)}
                editorApiRef={sourceEditorRef}
              />
            </section>
            )}
            {FEATURES.split && state.mode === "split" && !activeIsBinary && (
              <div
                className="resizer split-resizer"
                role="separator"
                aria-orientation="vertical"
                aria-label={t("调整分栏宽度")}
                onPointerDown={beginSplitResize}
              />
            )}
            <section
              ref={previewPaneRef}
              className="pane"
              hidden={
                activeIsBinary ||
                state.mode === "source" ||
                state.mode === "wysiwyg" ||
                state.mode === "git"
              }
              aria-label={t("渲染预览")}
            >
              <PreviewPane
                document={active}
                enabled={(state.mode === "split" || state.mode === "preview") && !activeIsBinary}
                compileSignal={compileSignal}
                diff={previewDiff}
                mathKey={mathOptionsSignature()}
                searchRequest={
                  state.mode === "preview" || state.mode === "split" ? searchRequest : null
                }
                onDiffModeChange={(mode) => updateDiffOption(active.id, { mode })}
                onDiffJump={(line) => {
                  if (state.mode === "preview") manager.setMode("source");
                  jumpTokenRef.current += 1;
                  setSourceJump({ line, column: 1, token: jumpTokenRef.current });
                }}
                onOpenLocalFile={(path) => void manager.openPath(path)}
                onRequestSearch={(mode) => requestSearch(mode)}
              />
            </section>
            {FEATURES.git && (
            <section
              className="pane git-pane"
              hidden={activeIsBinary || state.mode !== "git"}
              aria-label={t("Git 差异")}
            >
              <GitPane
                key={active.id}
                document={active}
                active={state.mode === "git" && !activeIsBinary}
                diff={activeDiff ?? DEFAULT_DOC_DIFF}
                refreshKey={diffRefresh}
                onDiffChange={(patch) => updateDiffOption(active.id, patch)}
                onOpenLocalFile={(path) => void manager.openPath(path)}
              />
            </section>
            )}
            {!IS_LITE && (
            <>
            <section
              className="pane pdf-pane"
              hidden={!activeIsPdf}
              aria-label={t("PDF 预览")}
            >
              {activeIsPdf && active?.path ? (
                <PdfDocumentPreview
                  path={active.path}
                  mtimeMs={active.mtimeMs}
                  onConvert={(data) => void convertPdfToMarkdown(data)}
                />
              ) : null}
            </section>
            <section
              className="pane image-pane"
              hidden={!activeIsImage}
              aria-label={t("图片预览")}
            >
              {activeIsImage ? <ImagePreviewPane key={active.id} document={active} /> : null}
            </section>
            <section
              className="pane office-pane"
              hidden={!activeIsOffice}
              aria-label={t("Office 预览")}
            >
              {activeIsOffice && active?.path && (
                <OfficeDocumentPreview
                  path={active.path}
                  mtimeMs={active.mtimeMs}
                  format={active.format as "docx" | "xlsx"}
                  onOutline={setOfficeOutline}
                />
              )}
            </section>
            </>
            )}
          </main>
          </div>
        ) : (
          <main className="empty-state">
            <PandaMark size={64} className="brand-mark-large" />
            <h1>{IS_LITE ? t("打开一个 Markdown 文件开始阅读") : t("打开一个文档开始编辑")}</h1>
            <p>
              {IS_LITE
                ? t("只读预览，不支持编辑与保存。")
                : t("源码与渲染结果实时同步，保存时保留原文件编码与换行符。")}
            </p>
            <div className="empty-actions">
              {FEATURES.editing && (
                <button type="button" className="button primary" onClick={() => manager.newDocument()}>
                  <Icon name="file-plus" size={14} />
                  {t("新建文档")}
                </button>
              )}
              <button type="button" className="button" onClick={() => void manager.openFiles()}>
                <Icon name="file" size={14} />
                {t("打开文件")}
              </button>
            </div>
            <div className="welcome-shortcuts">
              <div className="welcome-shortcut">
                <kbd>Ctrl+O</kbd>
                <span>{t("打开文件")}</span>
              </div>
              {FEATURES.editing && (
                <div className="welcome-shortcut">
                  <kbd>Ctrl+S</kbd>
                  <span>{t("保存")}</span>
                </div>
              )}
              <div className="welcome-shortcut">
                <kbd>Ctrl+F</kbd>
                <span>{t("查找")}</span>
              </div>
            </div>
            {recent.length > 0 && (
              <div className="recent">
                <div className="recent-header">
                  <h2>{t("最近文件")}</h2>
                  <button
                    type="button"
                    className="button small ghost"
                    aria-label={t("删除所有最近文件")}
                    onClick={() => {
                      void window.panda.recent.clear().then(setRecent);
                    }}
                  >
                    {t("删除所有")}
                  </button>
                </div>
                <ul>
                  {recent.map((entry) => (
                    <li key={entry.path}>
                      <button
                        type="button"
                        className="recent-item"
                        title={entry.path}
                        onClick={() => void manager.openPath(entry.path)}
                      >
                        {entry.name}
                      </button>
                      <button
                        type="button"
                        className="icon-button recent-remove"
                        aria-label={t("从最近文件移除 {0}", entry.name)}
                        title={t("从最近文件移除")}
                        onClick={() => {
                          void window.panda.recent.remove({ path: entry.path }).then(setRecent);
                        }}
                      >
                        <Icon name="trash" size={13} />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </main>
        )}

        {problemsOpen && (
          <ProblemPanel
            problems={problems}
            onSelect={jumpToProblem}
            onClose={() => setProblemsOpen(false)}
          />
        )}
        </div>
      </div>

      <footer className="statusbar">
        {FEATURES.git && gitState.snapshot?.inRepo && (
          <button
            type="button"
            className="statusbar-button git-status-button"
            title={t("打开 Git")}
            onClick={openSourceControl}
          >
            <Icon name="git" size={12} />
            <span>
              {gitState.snapshot.detached
                ? t("detached HEAD")
                : (gitState.snapshot.branch ?? t("无分支"))}
            </span>
            {gitState.snapshot.ahead > 0 && <span>↑{gitState.snapshot.ahead}</span>}
            {gitState.snapshot.behind > 0 && <span>↓{gitState.snapshot.behind}</span>}
            {gitState.snapshot.operation && <span>{t("操作中")}</span>}
          </button>
        )}
        {active && (
          <span className="statusbar-meta">
            {formatSize(active.size)}
            {" · "}
            {IS_LITE
              ? `Markdown · ${t("只读")}`
              : active.format === "pdf"
              ? `PDF · ${t("只读")}`
              : active.format === "image"
                ? `${t("图片")} · ${t("只读")}`
                : active.format === "docx"
                  ? `Word · ${t("只读")}`
                  : active.format === "xlsx"
                    ? `Excel · ${t("只读")}`
                    : [
                          t(ENCODING_LABELS[active.encoding] ?? active.encoding),
                          active.eol.toUpperCase(),
                          active.bom ? "BOM" : "",
                          active.readOnly ? t("只读") : "",
                          active.format,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
            {" · "}
            <span role="status">{IS_LITE ? t("只读") : active.dirty ? t("未保存") : t("已保存")}</span>
          </span>
        )}
        <span className="statusbar-spacer" />
        {active && !activeIsBinary && (state.mode === "source" || state.mode === "split" ? (
          <span className="statusbar-meta">
            {t("行 {0}，列 {1}", cursor.line, cursor.column)}
          </span>
        ) : state.mode === "wysiwyg" ? (
          <span className="statusbar-meta">{t("所见即所得")}</span>
        ) : null)}
        {(state.mode === "source" || state.mode === "split") && (
          <>
            <span className="statusbar-divider" aria-hidden="true" />
            <DiffControls
              enabled={diffEnabled && !activeIsBinary}
              state={diffState}
              items={diffItems}
              currentIndex={diffIndex}
              disabled={!active || activeIsBinary}
              dirty={active?.dirty ?? false}
              mode={diffMode}
              baseLabel={diffBaselineLabel}
              modeAvailable
              onToggle={() => updateDiffOption(activeId, { enabled: !diffEnabled })}
              onModeChange={(mode) => updateDiffOption(activeId, { mode })}
              onRefresh={() => setDiffRefresh((value) => value + 1)}
              onPrev={() => navigateDiff(-1)}
              onNext={() => navigateDiff(1)}
              onOpenFullDiff={enterGitView}
              onJump={(index) => {
                const line = diffAnchors[index];
                if (line === undefined) return;
                setDiffIndex(index);
                revealDiffAt(line);
              }}
            />
            <span className="statusbar-divider" aria-hidden="true" />
          </>
        )}
        {/* 预览缩放工具栏 portal 挂载点：有工具栏时显示，其后以 | 分隔紧跟通知历史按钮。 */}
        <div className="statusbar-zoom">
          <div ref={attachZoomSlot} className="statusbar-zoom-slot" />
          <span className="statusbar-divider" aria-hidden="true" />
        </div>
        <button
          type="button"
          className={
            noticesOpen ? "statusbar-button notice-button active" : "statusbar-button notice-button"
          }
          aria-expanded={noticesOpen}
          aria-label={t("通知历史")}
          title={t("通知历史")}
          onClick={() => setNoticesOpen((open) => !open)}
        >
          <Icon name="bell" size={12} />
          {state.notices.length > 0 && (
            <span className="notice-badge">
              {state.notices.length > 99 ? "99+" : state.notices.length}
            </span>
          )}
        </button>
        <span className="statusbar-divider" aria-hidden="true" />
        <button
          type="button"
          className={
            perfVisible ? "statusbar-button statusbar-icon active" : "statusbar-button statusbar-icon"
          }
          aria-label={t("性能浮层")}
          aria-pressed={perfVisible}
          title={t("性能浮层")}
          onClick={() => setPerfVisible((value) => !value)}
        >
          <Icon name="gauge" size={12} />
        </button>
        {(problems.length > 0 || problemsOpen) && (
          <>
            <span className="statusbar-divider" aria-hidden="true" />
            <button
              type="button"
              className={problemsOpen ? "statusbar-button active" : "statusbar-button"}
              aria-label={t("问题面板")}
              aria-expanded={problemsOpen}
              onClick={() => setProblemsOpen((value) => !value)}
            >
              {t("错误 {0} · 警告 {1}", errorCount, warningCount)}
            </button>
          </>
        )}
      </footer>

      <ConfirmDialogHost />

      <SettingsDialog
        open={settingsOpen}
        settings={settings}
        onClose={() => setSettingsOpen(false)}
        onSave={(patch) => {
          const next = patch as Settings;
          const gitCommandChanged = next.git.command !== settings.git.command;
          manager.setAutoSave(next.editor.autoSave);
          manager.setAutoSaveDelay(next.editor.autoSaveDelay);
          manager.setSaveEol(next.editor.eol);
          void settingsStore.update(next).then(() => {
            setSettingsOpen(false);
            if (!gitCommandChanged) return;
            // Git 命令变更后重新尝试 Git 基线，而不是停留在「上次保存」。
            const id = activeRef.current?.id;
            if (id) updateDiffOption(id, { base: "head" });
            setDiffRefresh((value) => value + 1);
          });
        }}
        onExtensionsChanged={() => {
          void refreshExtensionFormats().then(() => manager.revalidateActiveMode());
        }}
      />

      <RecoveryDialog
        entries={recoveries}
        onRestore={(entry) => {
          void manager.restoreDraft(entry);
          setRecoveries((items) => items.filter((item) => item.key !== entry.key));
        }}
        onDiscard={(entry) => {
          void manager.discardDraft(entry.key);
          setRecoveries((items) => items.filter((item) => item.key !== entry.key));
        }}
        onClose={() => setRecoveries([])}
      />

      {diagramViewer && (
        <DiagramViewerDialog
          key={diagramViewer.id}
          svg={diagramViewer.svg}
          imageSrc={diagramViewer.imageSrc}
          imageAlt={diagramViewer.imageAlt}
          title={diagramViewer.title}
          onClose={() => setDiagramViewer(null)}
        />
      )}

      {perfVisible && <PerformanceOverlay onClose={() => setPerfVisible(false)} />}
    </div>
    </StatusZoomSlotContext.Provider>
  );
}
