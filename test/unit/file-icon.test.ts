import { describe, expect, it } from "vitest";
import { fileIconForPath } from "../../src/app/icons";

describe("fileIconForPath", () => {
  it("maps builtin formats to type icons", () => {
    expect(fileIconForPath("note.md")).toBe("file-markdown");
    expect(fileIconForPath("page.html")).toBe("file-html");
    expect(fileIconForPath("data.jsonc")).toBe("file-json");
    expect(fileIconForPath("photo.png")).toBe("file-image");
    expect(fileIconForPath("diagram.svg")).toBe("file-image");
    expect(fileIconForPath("query.sql")).toBe("file-database");
    expect(fileIconForPath("build.sh")).toBe("file-terminal");
    expect(fileIconForPath("main.rs")).toBe("file-code");
    expect(fileIconForPath("report.pdf")).toBe("file-pdf");
    expect(fileIconForPath("sheet.xlsx")).toBe("file-excel");
    expect(fileIconForPath("flow.puml")).toBe("file-diagram");
    expect(fileIconForPath("flow.mmd")).toBe("file-diagram");
  });

  it("maps common extensions outside the format registry", () => {
    expect(fileIconForPath("slides.pptx")).toBe("file-pptx");
    expect(fileIconForPath("song.mp3")).toBe("file-audio");
    expect(fileIconForPath("clip.mp4")).toBe("file-video");
    expect(fileIconForPath("bundle.zip")).toBe("file-archive");
  });

  it("parses the file name instead of a dotted parent directory", () => {
    expect(fileIconForPath("project.v1/README")).toBe("file");
  });

  it("uses an already detected format for extensionless documents", () => {
    expect(fileIconForPath("runner", "python")).toBe("file-code");
    expect(fileIconForPath("runner", "shell")).toBe("file-terminal");
    expect(fileIconForPath("runner", "json")).toBe("file-json");
    expect(fileIconForPath("runner", "text")).toBe("file-text");
  });
});
