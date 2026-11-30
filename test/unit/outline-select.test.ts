// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OutlinePanel } from "../../src/app/OutlinePanel";
import { buildOutline } from "../../src/formats/outline";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const items = buildOutline(["class Engine {}", "void start() {}", "void stop() {}"].join("\n"), "cpp");
  act(() => root.render(createElement(OutlinePanel, { items, onSelect: () => {} })));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

describe("outline category select", () => {
  it("maps each outline group to its own option value", () => {
    const trigger = container.querySelector<HTMLButtonElement>(".outline-group-select")!;
    act(() => trigger.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    const values = [...document.querySelectorAll<HTMLButtonElement>(".themed-select-option")].map(
      (option) => option.dataset.value,
    );
    expect(values).toEqual(["", "类", "函数"]);
  });

  it("keeps arrow-key focus on the combobox instead of navigating outline items", () => {
    const trigger = container.querySelector<HTMLButtonElement>(".outline-group-select")!;
    trigger.focus();
    const event = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true });
    act(() => trigger.dispatchEvent(event));

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(trigger);
    expect(document.querySelector(".outline-item")?.matches(":focus")).toBe(false);
    expect(document.querySelectorAll(".themed-select-option")).toHaveLength(3);
  });
});
