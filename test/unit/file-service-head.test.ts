import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FileService } from "../../electron/services/file-service";
import { formatForShebang } from "../../src/formats/shebang";

describe("FileService.readHead", () => {
  it("reads a bounded prefix sufficient for shebang detection", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "panda-head-"));
    try {
      const service = new FileService();
      await service.registerRoot(dir);
      const filePath = path.join(dir, "runner");
      await fs.writeFile(filePath, "#!/usr/bin/env python3\nprint('ok')\n", "utf8");

      const source = "#!/usr/bin/env python3\nprint('ok')\n";
      const head = await service.readHead(filePath, 64);
      expect(head.content.startsWith("#!/usr/bin/env python3")).toBe(true);
      expect(head.size).toBe(Buffer.byteLength(source));
      expect(head.size).toBeLessThanOrEqual(64);
      expect(formatForShebang(head.content)).toBe("python");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
