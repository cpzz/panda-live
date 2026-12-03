import { describe, expect, it } from "vitest";
import { formatForShebang } from "../../src/formats/shebang";

describe("formatForShebang", () => {
  it("maps direct interpreter paths", () => {
    expect(formatForShebang("#!/bin/bash\n")).toBe("shell");
    expect(formatForShebang("#!/usr/bin/python3\n")).toBe("python");
    expect(formatForShebang("#!/usr/bin/perl\n")).toBe("perl");
    expect(formatForShebang("#!/usr/bin/ruby\n")).toBe("ruby");
    expect(formatForShebang("#!/usr/bin/node\n")).toBe("javascript");
    expect(formatForShebang("#!/usr/bin/php\n")).toBe("php");
    expect(formatForShebang("#!/usr/bin/lua\n")).toBe("lua");
    expect(formatForShebang("#!/usr/bin/Rscript\n")).toBe("r");
  });

  it("maps env wrappers including options and versioned interpreters", () => {
    expect(formatForShebang("#!/usr/bin/env python3.11\n")).toBe("python");
    expect(formatForShebang("#!/usr/bin/env node\n")).toBe("javascript");
    expect(formatForShebang("#!/usr/bin/env -S bash -l\n")).toBe("shell");
    expect(formatForShebang("#!/usr/bin/env FOO=1 ruby\n")).toBe("ruby");
  });

  it("only inspects the first line and ignores unsupported shebangs", () => {
    expect(formatForShebang("#!/usr/bin/awk\n#!/bin/bash\n")).toBeNull();
    expect(formatForShebang("// comment\n#!/bin/bash\n")).toBeNull();
    expect(formatForShebang("#!\n")).toBeNull();
    expect(formatForShebang("")).toBeNull();
  });

  it("handles BOM and CRLF line endings", () => {
    expect(formatForShebang("\uFEFF#!/usr/bin/env python3\r\nprint(1)\r\n")).toBe("python");
  });
});
