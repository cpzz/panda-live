import type { BuiltinDocumentFormat } from "./registry";

/** Shebang detection only needs the first line; keep the read bounded. */
export const SHEBANG_HEAD_BYTES = 512;

const SHEBANG_MATCHERS: ReadonlyArray<[RegExp, BuiltinDocumentFormat]> = [
  [/^(?:sh|bash|dash|zsh|ksh|ash|fish)$/, "shell"],
  [/^python/, "python"],
  [/^(?:node|nodejs|deno|bun|electron)$/, "javascript"],
  [/^(?:perl|cperl)$/, "perl"],
  [/^(?:ruby|irb|jruby)$/, "ruby"],
  [/^(?:lua|luajit)$/, "lua"],
  [/^php/, "php"],
  [/^(?:r|rscript)$/, "r"],
  [/^(?:scala|scala-cli|fsc)$/, "scala"],
  [/^(?:kotlin|kotlinscript)$/, "kotlin"],
  [/^(?:swift|swiftc)$/, "swift"],
  [/^go$/, "go"],
  [/^(?:mono|dotnet|csc)$/, "csharp"],
  [/^(?:rustc|rustup)$/, "rust"],
];

function basename(token: string): string {
  const parts = token.split(/[\\/]/);
  return parts[parts.length - 1] ?? "";
}

/** Resolve the interpreter from `#!`, including `/usr/bin/env` wrappers. */
function interpreterFor(firstLine: string): string {
  const tokens = firstLine.slice(2).trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return "";
  const command = basename(tokens[0] ?? "");
  if (command !== "env") return command;
  const next = tokens
    .slice(1)
    .find((token) => !token.startsWith("-") && !token.includes("="));
  return basename(next ?? "");
}

/** Map a file head to a builtin format when its first line is a supported shebang. */
export function formatForShebang(head: string): BuiltinDocumentFormat | null {
  const firstLine = head.replace(/^\uFEFF/u, "").split(/\r?\n/u, 1)[0]?.trim() ?? "";
  if (!firstLine.startsWith("#!")) return null;
  const interpreter = interpreterFor(firstLine).toLowerCase();
  if (!interpreter) return null;
  const match = SHEBANG_MATCHERS.find(([pattern]) => pattern.test(interpreter));
  return match ? match[1] : null;
}
