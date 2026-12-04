import { describe, expect, it } from "vitest";
import {
  EDITION,
  FEATURES,
  IS_LITE,
  PRODUCT_NAME,
  isBlockedChannelFor,
  isFormatAllowedFor,
} from "../../src/shared/product";

describe("product editions", () => {
  it("keeps full edition as the test default", () => {
    expect(EDITION).toBe("full");
    expect(IS_LITE).toBe(false);
    expect(PRODUCT_NAME).toBe("Panda Live");
    expect(Object.values(FEATURES).every(Boolean)).toBe(true);
  });

  it("allows every format and channel in full edition", () => {
    expect(isFormatAllowedFor("full", "markdown")).toBe(true);
    expect(isFormatAllowedFor("full", "pdf")).toBe(true);
    expect(isBlockedChannelFor("full", "fs:writeText")).toBe(false);
    expect(isBlockedChannelFor("full", "git:status")).toBe(false);
  });

  it("accepts Markdown only in lite edition", () => {
    expect(isFormatAllowedFor("lite", "markdown")).toBe(true);
    expect(isFormatAllowedFor("lite", "text")).toBe(false);
    expect(isFormatAllowedFor("lite", "pdf")).toBe(false);
  });

  it("blocks writes and disabled features in lite edition", () => {
    for (const channel of ["fs:writeText", "dialog:saveAs", "draft:put", "git:status", "export:html", "ext:list", "html:open", "latex:compile"]) {
      expect(isBlockedChannelFor("lite", channel)).toBe(true);
    }
  });

  it("keeps read-only channels available in lite edition", () => {
    for (const channel of ["fs:readText", "fs:readHead", "dialog:open", "settings:get"]) {
      expect(isBlockedChannelFor("lite", channel)).toBe(false);
    }
  });
});
