// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  attachViewerExpandButton,
  DIAGRAM_OPEN_EVENT,
  IMAGE_OPEN_EVENT,
  openViewer,
  VIEWER_OPEN_EVENT,
  type ViewerOpenDetail,
} from "../../src/shared/viewer-events";

describe("viewer-events", () => {
  it("dispatches viewer open detail when the expand button is clicked", () => {
    const host = document.createElement("div");
    document.body.append(host);
    attachViewerExpandButton(host, () => ({ kind: "image", src: "data:image/png,base64,x", alt: "logo" }));

    let received: ViewerOpenDetail | null = null;
    const listener = (event: Event): void => {
      received = (event as CustomEvent<ViewerOpenDetail>).detail;
    };
    window.addEventListener(VIEWER_OPEN_EVENT, listener);
    host.querySelector("button")?.click();
    window.removeEventListener(VIEWER_OPEN_EVENT, listener);

    expect(received).toEqual({ kind: "image", src: "data:image/png,base64,x", alt: "logo" });
    host.remove();
  });

  it("openViewer dispatches svg detail and legacy diagram event", () => {
    let received: ViewerOpenDetail | null = null;
    let legacy: { svg?: string } | null = null;
    const listener = (event: Event): void => {
      received = (event as CustomEvent<ViewerOpenDetail>).detail;
    };
    const legacyListener = (event: Event): void => {
      legacy = (event as CustomEvent<{ svg?: string }>).detail;
    };
    window.addEventListener(VIEWER_OPEN_EVENT, listener);
    window.addEventListener(DIAGRAM_OPEN_EVENT, legacyListener);
    openViewer({ kind: "svg", svg: "<svg></svg>" });
    window.removeEventListener(VIEWER_OPEN_EVENT, listener);
    window.removeEventListener(DIAGRAM_OPEN_EVENT, legacyListener);
    expect(received).toEqual({ kind: "svg", svg: "<svg></svg>" });
    expect(legacy).toEqual({ svg: "<svg></svg>" });
  });

  it("openViewer dispatches legacy image event", () => {
    let legacy: { src?: string; alt?: string } | null = null;
    const legacyListener = (event: Event): void => {
      legacy = (event as CustomEvent<{ src?: string; alt?: string }>).detail;
    };
    window.addEventListener(IMAGE_OPEN_EVENT, legacyListener);
    openViewer({ kind: "image", src: "a.png", alt: "logo" });
    window.removeEventListener(IMAGE_OPEN_EVENT, legacyListener);
    expect(legacy).toEqual({ src: "a.png", alt: "logo" });
  });
});
