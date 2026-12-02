import type { HtmlPreviewService } from "../services/html-preview-service";
import { handle } from "./router";

/** HTML 预览会话的 IPC 入口。见 doc/design.md §3.3、§12.6。 */
export function registerHtmlHandlers(service: HtmlPreviewService): void {
  handle("html:openSession", (request) => service.open(request.path, request.content));
  handle("html:updateSession", (request) => {
    service.update(request.id, request.content);
  });
  handle("html:closeSession", (request) => {
    service.close(request.id);
  });
}
