/* Runtime stubs used only by the Lite build. Full build never resolves these exports. */

export function GitPanel(): null {
  return null;
}

export function WysiwygPane(): null {
  return null;
}

export function GitPane(): null {
  return null;
}

export function PdfPreview(): null {
  return null;
}

export function PdfDocumentPreview(): null {
  return null;
}

export function OfficeDocumentPreview(): null {
  return null;
}

export function DiagramZoomToolbar(): null {
  return null;
}

export function DiagramViewerDialog(): null {
  return null;
}

export function diagramViewerWidth(): number {
  return 0;
}

export const DIAGRAM_ZOOM_MIN = 30;
export const DIAGRAM_ZOOM_MAX = 1000;
export const DIAGRAM_ZOOM_DEFAULT = 100;

export type PreviewZoomMode = "default" | "fit-width" | "manual";

export function measuredBaseWidth(): number | null {
  return null;
}

export function useFitWidthResize(): void {}

export function zoomToFitWidth(): number | null {
  return null;
}

export function useDiagramZoomShortcuts(): void {}

export const currentDiagramTheme = "light";

export function applyDiagramMemoryLimit(): void {}

export function onDiagramThemeChange(): () => void {
  return () => {};
}

export function diagramCacheStats(): null {
  return null;
}

export function getDiagramService() {
  return {
    render: async () => ({
      ok: false,
      code: "E_DISABLED",
      error: "Diagram rendering is disabled in this edition",
    }),
    cancel: () => {},
    dispose: () => {},
  };
}

export function svgNaturalWidth(): number {
  return 0;
}

export class SourceEditor {
  constructor() {}
}

export function sourceLanguageForFormat(): string {
  return "text";
}

export async function buildDocumentHtml(): Promise<string> {
  return "";
}

export async function chooseHtmlSavePath(): Promise<null> {
  return null;
}

export async function writeHtmlFile(): Promise<void> {}

export async function exportDiagramSvg(): Promise<null> {
  return null;
}

export async function chooseMarkdownSavePath(): Promise<null> {
  return null;
}

export async function writeMarkdownFile(): Promise<void> {}

export async function extractPdfMarkdown(): Promise<string> {
  return "";
}
