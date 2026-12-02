import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { type FileService } from "./file-service";
import { HtmlPreviewServer } from "./html-preview-server";

export interface HtmlPreviewOpenResult {
  id: string;
  url: string;
}

/**
 * HTML 预览会话集合：每个文档对应一个本地 HTTP 服务实例。
 *
 * 服务以文档所在目录为根，入口文档使用会话内存内容（含未保存编辑）。
 * 浏览器按真实 HTTP 语义解析相对资源，不再需要 HTML 改写层。
 * 见 doc/design.md §3.3、§12.6。
 */
export class HtmlPreviewService {
  private readonly sessions = new Map<string, HtmlPreviewServer>();

  constructor(private readonly files: FileService) {}

  async open(filePath: string, content: string): Promise<HtmlPreviewOpenResult> {
    const allowed = await this.files.assertAllowed(filePath);
    const root = path.dirname(allowed);
    const realRoot = await fs.realpath(root);
    const id = randomUUID().replace(/-/g, "");
    const server = new HtmlPreviewServer(id, allowed, root, content, realRoot);
    await server.start();
    this.sessions.set(id, server);
    return { id, url: server.url };
  }

  update(id: string, content: string): void {
    this.sessions.get(id)?.update(content);
  }

  close(id: string): void {
    const server = this.sessions.get(id);
    this.sessions.delete(id);
    server?.stop();
  }

  /** 应用退出前释放所有回环监听端口。 */
  stopAll(): void {
    for (const server of this.sessions.values()) server.stop();
    this.sessions.clear();
  }
}
