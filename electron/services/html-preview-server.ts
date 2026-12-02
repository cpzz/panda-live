import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { promises as fs } from "node:fs";
import path from "node:path";
import { buildHtmlPreviewDoc } from "../../src/render/html-preview";
import { isPathInside } from "./file-service";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".xhtml": "application/xhtml+xml; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".css": "text/css; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

function send(res: ServerResponse, status: number, body: string | Buffer, contentType: string): void {
  res.writeHead(status, {
    "content-type": contentType,
    "content-length": String(Buffer.byteLength(body)),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

/**
 * 单个 HTML 预览会话的本地静态服务。
 *
 * 每个会话占用一个随机回环端口，文档所在目录即服务根：
 *  - 入口文档返回会话内存内容（含未保存编辑）；
 *  - 所有 text/html 响应在末尾注入预览脚本，页面内跳转后的文档同样可接收缩放/查找消息；
 *  - 其余请求按真实 HTTP 语义由浏览器解析相对路径，服务只做安全校验后直出磁盘字节。
 * 这样 CSS `url()`、`@import`、图片、脚本、XHR 与 cookie 都由浏览器原生处理，
 * 不再需要解析 HTML 或改写资源地址。见 doc/design.md §3.3、§12.6。
 */
export class HtmlPreviewServer {
  private http: Server | null = null;
  private port = 0;
  private readonly entryName: string;
  private readonly realRoot: string;

  constructor(
    readonly id: string,
    readonly filePath: string,
    readonly root: string,
    private content: string,
    realRoot: string,
  ) {
    this.entryName = path.basename(filePath);
    this.realRoot = realRoot;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}/${encodeURIComponent(this.entryName)}`;
  }

  async start(): Promise<void> {
    if (this.http) return;
    const server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("Failed to bind HTML preview server");
    }
    this.port = address.port;
    this.http = server;
  }

  stop(): void {
    const server = this.http;
    this.http = null;
    server?.close();
  }

  update(content: string): void {
    this.content = content;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const rawPath = (req.url ?? "/").split("?")[0] ?? "/";
      let relative: string;
      try {
        relative = decodeURIComponent(rawPath.replace(/^\/+/, ""));
      } catch {
        send(res, 400, "Invalid path", "text/plain; charset=utf-8");
        return;
      }
      if (!relative) relative = this.entryName;

      // 入口文档使用内存文本，保证未保存编辑即时可见；脚本注入只发生在文档末尾。
      if (relative === this.entryName) {
        send(res, 200, buildHtmlPreviewDoc(this.content), "text/html; charset=utf-8");
        return;
      }

      const target = path.resolve(this.root, ...relative.split("/"));
      if (!isPathInside(path.resolve(this.root), target)) {
        send(res, 403, "Path outside preview root", "text/plain; charset=utf-8");
        return;
      }
      const real = await fs.realpath(target).catch(() => null);
      if (!real || !isPathInside(this.realRoot, real)) {
        send(res, 404, "Not found", "text/plain; charset=utf-8");
        return;
      }
      const stats = await fs.stat(real).catch(() => null);
      if (!stats?.isFile()) {
        send(res, 404, "Not found", "text/plain; charset=utf-8");
        return;
      }
      const contentType = MIME_TYPES[path.extname(real).toLowerCase()] ?? "application/octet-stream";
      const body = await fs.readFile(real);
      // HTML 页面（含页面内跳转后的目标页）必须带预览脚本，否则父窗口的缩放/查找消息无接收方。
      // XHTML 为 XML 文档，inline 脚本中的 `<` 会破坏解析，不在本范围注入。
      send(
        res,
        200,
        contentType.startsWith("text/html") ? buildHtmlPreviewDoc(body.toString("utf8")) : body,
        contentType,
      );
    } catch {
      send(res, 404, "Not found", "text/plain; charset=utf-8");
    }
  }
}
