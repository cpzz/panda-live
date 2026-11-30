import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";

interface ThemedSelectProps {
  value: string;
  onChange(value: string): void;
  children: ReactNode;
  className?: string;
  "aria-label"?: string;
  title?: string;
  disabled?: boolean;
}

interface SelectOption {
  value: string;
  label: ReactNode;
  group?: string;
}

function collectOptions(children: ReactNode): SelectOption[] {
  const options: SelectOption[] = [];
  for (const child of Array.isArray(children) ? children : [children]) {
    if (Array.isArray(child)) {
      options.push(...collectOptions(child));
      continue;
    }
    if (!child || typeof child !== "object" || !("props" in child)) continue;
    const element = child as {
      type?: unknown;
      props?: { value?: unknown; label?: ReactNode; children?: ReactNode };
    };
    if (element.type === "optgroup") {
      const group = element.props?.label;
      for (const option of collectOptions(element.props?.children)) {
        options.push({ ...option, group: typeof group === "string" ? group : undefined });
      }
    } else if (element.type === "option" && element.props?.value != null) {
      options.push({ value: String(element.props.value), label: element.props.children });
    }
  }
  return options;
}

export function ThemedSelect({
  value,
  onChange,
  children,
  className,
  "aria-label": ariaLabel,
  title,
  disabled = false,
}: ThemedSelectProps) {
  const options = useMemo(() => collectOptions(children), [children]);
  const selected = options.find((option) => option.value === value);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [placement, setPlacement] = useState({ top: 0, left: 0, width: 0, maxHeight: 240, above: false });
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const updatePlacement = (): void => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const below = Math.max(120, window.innerHeight - rect.bottom - 12);
    const above = Math.max(120, rect.top - 12);
    const placeAbove = below < 220 && above > below;
    const width = Math.max(rect.width, Math.min(280, rect.width + 80));
    setPlacement({
      top: placeAbove ? rect.top - 4 : rect.bottom + 4,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      width,
      maxHeight: Math.min(280, placeAbove ? above : below),
      above: placeAbove,
    });
  };

  useEffect(() => {
    if (!open) return;
    updatePlacement();
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (target && !rootRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    const onViewportChange = (): void => updatePlacement();
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const active = menuRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
    active?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  const openMenu = (index = options.findIndex((option) => option.value === value)): void => {
    setActiveIndex(index >= 0 ? index : 0);
    setOpen(true);
  };

  const choose = (index: number): void => {
    const option = options[index];
    if (!option) return;
    onChange(option.value);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (disabled) return;
    if (event.key === "Escape") {
      if (open) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
      return;
    }
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      if (!open) {
        openMenu(Math.max(0, options.findIndex((option) => option.value === value)));
      } else {
        setActiveIndex((index) => Math.max(0, Math.min(options.length - 1, index + delta)));
      }
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      event.stopPropagation();
      if (!open) openMenu(event.key === "Home" ? 0 : options.length - 1);
      else setActiveIndex(event.key === "Home" ? 0 : options.length - 1);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (open) choose(activeIndex);
      else openMenu();
    }
  };

  const menu = open
    ? createPortal(
        <div
          ref={menuRef}
          id={listboxId}
          className="themed-select-menu"
          role="listbox"
          aria-label={ariaLabel}
          style={{
            top: placement.top,
            left: placement.left,
            width: placement.width,
            maxHeight: placement.maxHeight,
            transform: placement.above ? "translateY(-100%)" : undefined,
          }}
        >
          {options.map((option, index) => (
            <div key={`${option.group ?? ""}:${option.value}`}>
              {option.group && (index === 0 || options[index - 1]?.group !== option.group) ? (
                <div className="themed-select-group">{option.group}</div>
              ) : null}
              <button
                type="button"
                role="option"
                aria-selected={option.value === value}
                className={`themed-select-option${option.value === value ? " selected" : ""}${index === activeIndex ? " active" : ""}`}
                id={`${listboxId}-option-${index}`}
                data-value={option.value}
                data-index={index}
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(index)}
              >
                {option.label}
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )
    : null;

  return (
    <div ref={rootRef} className="themed-select">
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        data-value={value}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open ? `${listboxId}-option-${activeIndex}` : undefined}
        className={`themed-select-trigger${className ? ` ${className}` : ""}`}
        title={title}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={onKeyDown}
      >
        <span className="themed-select-value">{selected?.label ?? value}</span>
        <Icon name="chevron-down" size={12} className="themed-select-chevron" />
      </button>
      {menu}
    </div>
  );
}
