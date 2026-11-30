let nextId = 0;

const CHEVRON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

export interface NativeThemedSelect {
  refresh(): void;
  destroy(): void;
}

export function upgradeNativeSelect(select: HTMLSelectElement): NativeThemedSelect {
  const id = `native-themed-select-${++nextId}`;
  const wrapper = document.createElement("span");
  wrapper.className = "native-themed-select";
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = `${select.className} native-themed-select-trigger`;
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-label", select.getAttribute("aria-label") ?? "");
  trigger.setAttribute("aria-expanded", "false");
  trigger.innerHTML = '<span class="themed-select-value"></span><span class="themed-select-chevron" aria-hidden="true">' + CHEVRON + "</span>";
  const valueLabel = trigger.querySelector<HTMLElement>(".themed-select-value")!;
  wrapper.append(trigger);
  select.insertAdjacentElement("beforebegin", wrapper);
  select.hidden = true;

  let menu: HTMLDivElement | null = null;
  let activeIndex = 0;
  let destroyed = false;

  const options = (): HTMLOptionElement[] => [...select.options];

  const refresh = (): void => {
    const selected = select.selectedOptions[0] ?? options()[0];
    valueLabel.textContent = selected?.textContent ?? select.value;
    trigger.dataset["value"] = select.value;
    trigger.disabled = select.disabled;
    trigger.title = select.title;
  };

  const close = (): void => {
    menu?.remove();
    menu = null;
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-controls");
    trigger.removeAttribute("aria-activedescendant");
  };

  const setActiveIndex = (index: number): void => {
    const items = options();
    activeIndex = Math.max(0, Math.min(items.length - 1, index));
    const active = document.getElementById(`${id}-option-${activeIndex}`);
    trigger.setAttribute("aria-activedescendant", active?.id ?? "");
    active?.scrollIntoView?.({ block: "nearest" });
  };

  const choose = (value: string): void => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    refresh();
    close();
  };

  const open = (): void => {
    if (select.disabled || destroyed) return;
    close();
    const items = options();
    activeIndex = Math.max(0, items.findIndex((option) => option.value === select.value));
    const rect = trigger.getBoundingClientRect();
    const below = Math.max(120, window.innerHeight - rect.bottom - 12);
    const above = Math.max(120, rect.top - 12);
    const placeAbove = below < 220 && above > below;
    menu = document.createElement("div");
    menu.id = id;
    menu.className = "themed-select-menu native-themed-select-menu";
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-label", select.getAttribute("aria-label") ?? "");
    menu.style.top = `${placeAbove ? rect.top - 4 : rect.bottom + 4}px`;
    const width = Math.max(rect.width, Math.min(280, rect.width + 80));
    menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
    menu.style.width = `${width}px`;
    menu.style.maxHeight = `${Math.min(280, placeAbove ? above : below)}px`;
    if (placeAbove) menu.style.transform = "translateY(-100%)";
    for (const [index, option] of items.entries()) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `themed-select-option${option.value === select.value ? " selected" : ""}`;
      button.id = `${id}-option-${index}`;
      button.dataset["value"] = option.value;
      button.dataset["index"] = String(index);
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", String(option.value === select.value));
      button.tabIndex = -1;
      button.textContent = option.textContent;
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("mouseenter", () => setActiveIndex(index));
      button.addEventListener("click", () => choose(option.value));
      menu.append(button);
    }
    document.body.append(menu);
    trigger.setAttribute("aria-expanded", "true");
    trigger.setAttribute("aria-controls", id);
    setActiveIndex(activeIndex);
  };

  const onPointerDown = (event: PointerEvent): void => {
    const target = event.target as Node | null;
    if (target && !wrapper.contains(target) && !menu?.contains(target)) close();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      if (menu) event.stopPropagation();
      close();
      return;
    }
    if (event.key === "Tab") {
      close();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!menu) open();
      else setActiveIndex(activeIndex + (event.key === "ArrowDown" ? 1 : -1));
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      if (!menu) open();
      setActiveIndex(event.key === "Home" ? 0 : options().length - 1);
    }
  };
  const onTriggerKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (menu) {
        const activeId = trigger.getAttribute("aria-activedescendant");
        const active = activeId ? document.getElementById(activeId) : null;
        (active as HTMLButtonElement | null)?.click();
      } else {
        open();
      }
      return;
    }
    onKeyDown(event);
  };

  const onTriggerClick = (): void => {
    if (menu) close();
    else open();
  };

  const onScroll = (event: Event): void => {
    if (event.target instanceof Node && menu?.contains(event.target)) return;
    close();
  };

  trigger.addEventListener("click", onTriggerClick);
  trigger.addEventListener("keydown", onTriggerKeyDown);
  trigger.addEventListener("blur", close);
  select.addEventListener("change", refresh);
  document.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", close);

  const observer = new MutationObserver(refresh);
  observer.observe(select, { childList: true, attributes: true, attributeFilter: ["disabled"] });
  const disconnectObserver = new MutationObserver(() => {
    if (!select.isConnected) destroy();
  });
  disconnectObserver.observe(document.body, { childList: true, subtree: true });
  refresh();

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    close();
    observer.disconnect();
    disconnectObserver.disconnect();
    trigger.removeEventListener("click", onTriggerClick);
    trigger.removeEventListener("keydown", onTriggerKeyDown);
    trigger.removeEventListener("blur", close);
    select.removeEventListener("change", refresh);
    document.removeEventListener("pointerdown", onPointerDown);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", close);
    wrapper.remove();
    select.hidden = false;
  }

  return { refresh, destroy };
}
