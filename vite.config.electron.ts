import { resolve } from "node:path";
import { defineConfig, mergeConfig } from "vite";
import electron from "vite-plugin-electron/simple";
import { createRendererConfig, type RendererEdition } from "./vite.config.ts";

function editionForMode(mode: string): RendererEdition {
  return mode === "lite" ? "lite" : "full";
}

export default defineConfig(({ mode }) => {
  const edition = editionForMode(mode);
  const isLite = edition === "lite";
  const electronOutDir = isLite ? "dist-electron-lite" : "dist-electron";
  const define = { __PANDA_EDITION__: JSON.stringify(edition) };

  return mergeConfig(createRendererConfig(edition), {
    define,
    plugins: [
      electron({
        main: {
          entry: "electron/main.ts",
          // Keep Chromium sandbox: do not pass the default `--no-sandbox`.
          onstart({ startup }) {
            void startup(isLite ? ["dist-electron-lite/main.js"] : ["."], {
              env: {
                ...process.env,
                PANDA_USER_DATA_DIR: resolve(isLite ? ".dev-user-data-lite" : ".dev-user-data"),
              },
            });
          },
          vite: {
            define,
            build: {
              outDir: electronOutDir,
              target: "node22",
              emptyOutDir: false,
              minify: false,
              sourcemap: mode === "development",
              rollupOptions: { external: ["electron", "node-tectonic"] },
            },
          },
        },
        preload: {
          // Preload must be CJS: Electron only accepts CommonJS with sandbox enabled.
          input: "electron/preload.ts",
          vite: {
            define,
            build: {
              outDir: electronOutDir,
              target: "node22",
              emptyOutDir: false,
              minify: false,
              sourcemap: mode === "development",
              rollupOptions: {
                external: ["electron"],
                output: { entryFileNames: "preload.cjs" },
              },
            },
          },
        },
      }),
    ],
  });
});
