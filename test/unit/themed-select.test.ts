// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { upgradeNativeSelect, type NativeThemedSelect } from "../../src/editor/themed-select";

let select: HTMLSelectElement;
let trigger: HTMLButtonElement;
let themed: NativeThemedSelect;
const scrollIntoView = vi.fn();

function press(key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  trigger.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  scrollIntoView.mockClear();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scrollIntoView,
  });
  document.body.innerHTML = `
    <select aria-label="Language">
      <option value="plain">Plain</option>
      <option value="markdown">Markdown</option>
      <option value="code">Code</option>
    </select>
  `;
  select = document.querySelector("select")!;
  themed = upgradeNativeSelect(select);
  trigger = document.querySelector<HTMLButtonElement>(".native-themed-select-trigger")!;
});

afterEach(() => {
  themed.destroy();
  document.body.innerHTML = "";
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

describe("native themed select", () => {
  it("moves the active option repeatedly and confirms it with Enter", () => {
    let changes = 0;
    select.addEventListener("change", () => changes++);
    trigger.click();

    press("ArrowDown");
    expect(trigger.getAttribute("aria-activedescendant")).toMatch(/-option-1$/);
    press("ArrowDown");
    expect(trigger.getAttribute("aria-activedescendant")).toMatch(/-option-2$/);
    press("Enter");

    expect(select.value).toBe("code");
    expect(changes).toBe(1);
    expect(document.querySelector(".themed-select-menu")).toBeNull();
  });

  it("scrolls the selected option into view when opened", () => {
    select.value = "markdown";
    themed.refresh();
    trigger.click();

    expect(trigger.getAttribute("aria-activedescendant")).toMatch(/-option-1$/);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("closes on Tab and blur without leaving the portaled menu open", () => {
    trigger.click();
    expect(press("Tab").defaultPrevented).toBe(false);
    expect(document.querySelector(".themed-select-menu")).toBeNull();

    trigger.click();
    trigger.dispatchEvent(new FocusEvent("blur"));
    expect(document.querySelector(".themed-select-menu")).toBeNull();
  });

  it("keeps the menu open while scrolling inside it", () => {
    trigger.click();
    const menu = document.querySelector(".themed-select-menu")!;
    menu.dispatchEvent(new Event("scroll", { bubbles: true }));
    expect(document.querySelector(".themed-select-menu")).toBe(menu);
  });
});
