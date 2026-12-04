import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFileSync, cpSync, mkdirSync, readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const rootDir = dirname(fileURLToPath(import.meta.url));

export type RendererEdition = "full" | "lite";

const FULL_BASE_CSP = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline' panda-ext:",
  "img-src 'self' data: blob: panda-res: panda-ext:",
  "font-src 'self' data: panda-ext:",
  "worker-src 'self' blob:",
  "frame-src 'self' panda-pdf: panda-sandbox: http://127.0.0.1:*",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
];

const LITE_BASE_CSP = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: panda-res:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
];

/**
 * Production uses a strict CSP; development must allow Vite inline scripts and HMR WebSocket.
 * See doc/design.md section 13.3.
 */
function contentSecurityPolicy(edition: RendererEdition): Plugin {
  const base = edition === "lite" ? LITE_BASE_CSP : FULL_BASE_CSP;
  return {
    name: "panda-csp",
    transformIndexHtml(html, ctx) {
      // The diagram sandbox page uses its own stricter CSP; do not inject the main window policy.
      if (ctx.filename.includes("render-sandbox")) return [];
      const page =
        edition === "lite"
          ? html.replace("<title>Panda Live</title>", "<title>Panda Live Lite</title>")
          : html;
      const dev = ctx.server !== undefined;
      const csp = [
        ...base,
        dev
          ? "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'"
          : "script-src 'self' 'wasm-unsafe-eval'",
        edition === "lite"
          ? dev
            ? "connect-src 'self' ws:"
            : "connect-src 'self'"
          : dev
            ? "connect-src 'self' ws: panda-res: panda-pdf: panda-cmaps:"
            : "connect-src 'self' panda-res: panda-pdf: panda-cmaps:",
      ].join("; ");
      return {
        html: page,
        tags: [
          {
            tag: "meta",
            attrs: { "http-equiv": "Content-Security-Policy", content: csp },
            injectTo: "head",
          },
        ],
      };
    },
  };
}

/**
 * Extension host is a standalone CJS file running in a Utility Process and is copied to
 * the edition-specific Electron output directory. Development falls back to the source path.
 */
function copyExtensionHost(targetDir: string, enabled: boolean): Plugin {
  return {
    name: "panda-copy-extension-host",
    writeBundle() {
      if (!enabled) return;
      const source = resolve(rootDir, "electron/extensions/host-runner.cjs");
      const resolvedTarget = resolve(rootDir, targetDir);
      mkdirSync(resolvedTarget, { recursive: true });
      copyFileSync(source, resolve(resolvedTarget, "host-runner.cjs"));
    },
  };
}

/**
 * Import binary resources with `?inline-binary` as data URLs.
 * Used by HTML export to inline KaTeX fonts for offline viewing.
 */
function inlineBinaryAssets(): Plugin {
  const MIME: Record<string, string> = {
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".ttf": "font/ttf",
    ".png": "image/png",
    ".svg": "image/svg+xml",
  };
  return {
    name: "panda-inline-binary",
    enforce: "pre",
    load(id) {
      const [filePath, query] = id.split("?");
      if (!query || !query.includes("inline-binary") || !filePath) return null;
      const absolute = filePath.startsWith("/") ? resolve(rootDir, `.${filePath}`) : resolve(filePath);
      const mime = MIME[absolute.slice(absolute.lastIndexOf("."))];
      if (!mime) return null;
      const base64 = readFileSync(absolute).toString("base64");
      return `export default "data:${mime};base64,${base64}";`;
    },
  };
}

/**
 * Copy runtime assets needed by the main process and custom protocols.
 * Lite skips PDF CMap resources and uses its own icon.
 */
function copyRuntimeAssets(outDir: string, iconPath: string, copyPdfAssets: boolean): Plugin {
  return {
    name: "panda-copy-runtime-assets",
    writeBundle() {
      const targetDir = resolve(rootDir, outDir);
      mkdirSync(targetDir, { recursive: true });
      if (copyPdfAssets) {
        cpSync(resolve(rootDir, "node_modules/pdfjs-dist/cmaps"), resolve(targetDir, "pdfjs/cmaps"), {
          recursive: true,
        });
      }
      copyFileSync(resolve(rootDir, iconPath), resolve(targetDir, "icon.png"));
    },
  };
}

/** Lite replaces disabled heavy modules with no-op exports instead of shipping dead chunks. */
function liteAliases() {
  const stub = resolve(rootDir, "src/app/lite-stubs.tsx");
  const specifiers = [
    "./GitPanel",
    "./WysiwygPane",
    "./GitPane",
    "./PdfPreview",
    "./OfficePreview",
    "./DiagramViewerDialog",
    "../render/diagram",
    "../diagram",
    "../../render/diagram",
    "../render/diagram/sanitize",
    "../source/codemirror",
    "../source/language",
    "../services/export-service",
    "../services/pdf-to-markdown",
  ];
  return specifiers.map((specifier) => ({
    find: new RegExp(`^${specifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
    replacement: stub,
  }));
}

export function createRendererConfig(edition: RendererEdition = "full") {
  const isLite = edition === "lite";
  const outDir = isLite ? "dist-lite" : "dist";
  const electronOutDir = isLite ? "dist-electron-lite" : "dist-electron";
  const iconPath = isLite ? "build/icon-lite.png" : "build/icon.png";

  return defineConfig({
    base: "./",
    define: { __PANDA_EDITION__: JSON.stringify(edition) },
    resolve: isLite ? { alias: liteAliases() } : undefined,
    plugins: [
      react(),
      contentSecurityPolicy(edition),
      copyExtensionHost(electronOutDir, !isLite),
      inlineBinaryAssets(),
      copyRuntimeAssets(outDir, iconPath, !isLite),
    ],
    build: {
      target: "esnext",
      outDir,
      sourcemap: false,
      rollupOptions: {
        input: isLite
          ? { main: resolve(rootDir, "index.html") }
          : {
              main: resolve(rootDir, "index.html"),
              // Diagram sandbox is a separate entry at dist/src/render-sandbox/index.html.
              sandbox: resolve(rootDir, "src/render-sandbox/index.html"),
            },
      },
    },
  });
}

export default createRendererConfig("full");
