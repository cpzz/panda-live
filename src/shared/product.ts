export type Edition = "full" | "lite";

function resolveEdition(): Edition {
  return typeof __PANDA_EDITION__ === "string" && __PANDA_EDITION__ === "lite" ? "lite" : "full";
}

/** Active product edition, injected at build time by Vite. Defaults to full for unit tests. */
export const EDITION: Edition = resolveEdition();

export const IS_LITE = EDITION === "lite";

/** Runtime capabilities for the active edition. */
export const FEATURES = {
  editing: !IS_LITE,
  source: !IS_LITE,
  wysiwyg: !IS_LITE,
  split: !IS_LITE,
  git: !IS_LITE,
  extensions: !IS_LITE,
  diagrams: !IS_LITE,
  exportHtml: !IS_LITE,
  exportPdf: !IS_LITE,
  shebang: !IS_LITE,
} as const;

export const PRODUCT_NAME = IS_LITE ? "Panda Live Lite" : "Panda Live";

export const RENDERER_DIR = IS_LITE ? "../dist-lite" : "../dist";

/** Lite accepts Markdown only; full keeps the existing registry behavior. */
export function isFormatAllowedFor(edition: Edition, formatId: string): boolean {
  return edition !== "lite" || formatId === "markdown";
}

export function isFormatAllowed(formatId: string): boolean {
  return isFormatAllowedFor(EDITION, formatId);
}

const LITE_WRITE_CHANNELS = new Set([
  "dialog:saveAs",
  "fs:writeText",
  "fs:saveImage",
  "fs:create",
  "fs:rename",
  "fs:delete",
  "fs:trash",
]);

/** Channels unavailable in Lite, either because they mutate files or belong to a disabled feature. */
export function isBlockedChannelFor(edition: Edition, channel: string): boolean {
  if (edition !== "lite") return false;
  return (
    LITE_WRITE_CHANNELS.has(channel) ||
    channel.startsWith("draft:") ||
    channel.startsWith("ext:") ||
    channel.startsWith("export:") ||
    channel.startsWith("git:") ||
    channel.startsWith("html:") ||
    channel.startsWith("latex:")
  );
}

export function isLiteBlockedChannel(channel: string): boolean {
  return isBlockedChannelFor(EDITION, channel);
}
