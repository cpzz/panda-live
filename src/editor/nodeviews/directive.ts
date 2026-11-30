import { Fragment, type Node as PMNode } from "prosemirror-model";
import { TextSelection, type Transaction } from "prosemirror-state";
import type { EditorView, NodeView, ViewMutationRecord } from "prosemirror-view";
import { t } from "../../i18n";
import { confirmDialog } from "../../services/confirm-dialog";

function actionButton(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "myst-nodeview-button";
  button.textContent = label;
  button.title = title;
  button.setAttribute("aria-label", title);
  button.addEventListener("mousedown", (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  button.addEventListener("click", onClick);
  return button;
}

function numberInput(
  label: string,
  min: number,
  max: number,
  onChange: (value: number) => void,
): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "number";
  input.min = String(min);
  input.max = String(max);
  input.step = "1";
  input.inputMode = "numeric";
  input.setAttribute("aria-label", label);
  input.addEventListener("change", () => onChange(input.valueAsNumber));
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    input.blur();
  });
  return input;
}

function emptyParagraph(view: EditorView): PMNode {
  const paragraph = view.state.schema.nodes.paragraph!;
  return paragraph.createAndFill() ?? paragraph.create();
}

function isNestedControlMutation(mutation: ViewMutationRecord, ownDom: HTMLElement): boolean {
  const target = mutation.target;
  const element = target instanceof Element ? target : target.parentElement;
  const nested = element?.closest(".myst-tab-set, .myst-grid-nodeview");
  if (!nested || nested === ownDom) return false;
  const content = nested.querySelector(":scope > .myst-tab-body, :scope > .myst-grid");
  return !content?.contains(target);
}

function replaceContainerWithParagraph(view: EditorView, getPos: () => number | undefined, node: PMNode): void {
  const pos = getPos();
  if (pos == null) return;
  const paragraph = emptyParagraph(view);
  const tr = view.state.tr.replaceWith(pos, pos + node.nodeSize, paragraph);
  tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1)));
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

export class TabSetNodeView implements NodeView {
  readonly dom: HTMLDivElement;
  readonly contentDOM: HTMLDivElement;
  private readonly bar: HTMLDivElement;
  private readonly tabs: HTMLDivElement;
  private readonly addButton: HTMLButtonElement;
  private readonly deleteButton: HTMLButtonElement;
  private buttons: HTMLButtonElement[] = [];
  private labels: string[] = [];
  private active = 0;

  constructor(
    private node: PMNode,
    private readonly view: EditorView,
    private readonly getPos: () => number | undefined,
    private readonly isReadOnly: () => boolean,
  ) {
    this.dom = document.createElement("div");
    this.dom.className = "myst-tab-set";

    this.bar = document.createElement("div");
    this.bar.className = "myst-tab-bar";
    this.bar.contentEditable = "false";
    this.bar.setAttribute("role", "tablist");

    this.tabs = document.createElement("div");
    this.tabs.className = "myst-tab-tabs";
    this.addButton = actionButton("+", t("新增页签"), () => this.addTab());
    this.deleteButton = actionButton("−", t("删除当前页签"), () => void this.deleteTab());
    const deleteSetButton = actionButton("×", t("删除页签集"), () => void this.deleteSet());
    const actions = document.createElement("div");
    actions.className = "myst-nodeview-actions";
    actions.append(this.addButton, this.deleteButton, deleteSetButton);
    this.bar.append(this.tabs, actions);

    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "myst-tab-body";
    this.contentDOM.setAttribute("role", "tabpanel");

    this.dom.append(this.bar, this.contentDOM);
    this.sync();
  }

  update(node: PMNode): boolean {
    if (node.type.name !== "tab_set") return false;
    this.node = node;
    this.sync();
    return true;
  }

  stopEvent(event: Event): boolean {
    if (event.type === "click" || event.type === "dblclick" || event.type === "pointerdown") return false;
    return this.bar.contains(event.target as globalThis.Node);
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    return !this.contentDOM.contains(mutation.target)
      || isNestedControlMutation(mutation, this.dom);
  }

  private sync(): void {
    const labels: string[] = [];
    this.node.forEach((child, _offset, index) => {
      labels.push(String(child.attrs.label ?? "") || t("页签 {0}", index + 1));
    });
    const changed = labels.length !== this.labels.length
      || labels.some((label, index) => label !== this.labels[index]);
    if (changed) {
      this.labels = labels;
      this.rebuildButtons();
    }
    if (this.active >= labels.length) this.active = Math.max(0, labels.length - 1);
    this.addButton.disabled = this.isReadOnly();
    this.deleteButton.disabled = this.isReadOnly() || labels.length <= 1;
    this.applyActive();
  }

  private rebuildButtons(): void {
    this.buttons = [];
    this.tabs.replaceChildren();
    this.labels.forEach((label, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "myst-tab-button";
      button.textContent = label;
      button.title = `${label}（${t("双击重命名")}）`;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", "false");
      const activate = (): void => {
        this.active = index;
        this.applyActive();
      };
      button.addEventListener("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      button.addEventListener("click", activate);
      button.addEventListener("dblclick", () => this.startRename(index, button));
      this.buttons.push(button);
      this.tabs.append(button);
    });
  }

  private startRename(index: number, button: HTMLButtonElement): void {
    if (this.isReadOnly()) return;
    const input = document.createElement("input");
    input.className = "myst-tab-label-input";
    input.value = this.labels[index] ?? "";
    input.setAttribute("aria-label", t("页签名称"));
    button.hidden = true;
    button.after(input);
    input.focus();
    input.select();

    let finished = false;
    const cancel = (): void => {
      if (finished) return;
      finished = true;
      input.remove();
      button.hidden = false;
      button.focus();
    };
    const commit = (): void => {
      if (finished) return;
      finished = true;
      const label = input.value.trim();
      if (!label || label === this.labels[index]) {
        input.remove();
        button.hidden = false;
        return;
      }
      this.renameTab(index, label);
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commit();
      } else if (event.key === "Escape") {
        event.preventDefault();
        cancel();
      }
    });
    input.addEventListener("blur", commit);
  }

  private renameTab(index: number, label: string): void {
    const pos = this.getPos();
    if (pos == null) return;
    let target = -1;
    this.node.forEach((_child, offset, childIndex) => {
      if (childIndex === index) target = pos + 1 + offset;
    });
    if (target < 0) return;
    const child = this.node.child(index);
    this.view.dispatch(
      this.view.state.tr.setNodeMarkup(target, undefined, { ...child.attrs, label }),
    );
    this.view.focus();
  }

  private addTab(): void {
    if (this.isReadOnly()) return;
    const pos = this.getPos();
    const itemType = this.view.state.schema.nodes.tab_item;
    if (pos == null || !itemType) return;
    const label = t("页签 {0}", this.node.content.childCount + 1);
    const item = itemType.create({ label }, emptyParagraph(this.view));
    const insertPos = pos + this.node.nodeSize - 1;
    const tr = this.view.state.tr.insert(insertPos, item);
    tr.setSelection(TextSelection.near(tr.doc.resolve(insertPos + 2)));
    this.active = this.node.content.childCount;
    this.view.dispatch(tr.scrollIntoView());
    this.view.focus();
  }

  private async deleteTab(): Promise<void> {
    if (this.isReadOnly() || this.node.content.childCount <= 1) return;
    const label = this.labels[this.active] ?? t("页签 {0}", this.active + 1);
    if (!(await confirmDialog(t("确定删除页签“{0}”吗？", label), { danger: true }))) return;
    const pos = this.getPos();
    if (pos == null) return;
    let start = -1;
    let size = 0;
    this.node.forEach((child, offset, index) => {
      if (index === this.active) {
        start = pos + 1 + offset;
        size = child.nodeSize;
      }
    });
    if (start < 0) return;
    this.view.dispatch(this.view.state.tr.delete(start, start + size));
    this.view.focus();
  }

  private async deleteSet(): Promise<void> {
    if (this.isReadOnly()) return;
    if (!(await confirmDialog(t("确定删除整个页签集及其全部内容吗？"), { danger: true }))) return;
    replaceContainerWithParagraph(this.view, this.getPos, this.node);
  }

  private applyActive(): void {
    this.dom.setAttribute("data-active", String(this.active));
    this.buttons.forEach((button, index) => {
      const isActive = index === this.active;
      button.classList.toggle("active", isActive);
      button.setAttribute("aria-selected", String(isActive));
    });
  }
}

export class GridNodeView implements NodeView {
  readonly dom: HTMLDivElement;
  readonly contentDOM: HTMLDivElement;
  private readonly toolbar: HTMLDivElement;
  private readonly columnsInput: HTMLInputElement;
  private readonly rowsInput: HTMLInputElement;
  private readonly outlineCheckbox: HTMLInputElement;
  private readonly addButton: HTMLButtonElement;
  private readonly deleteButton: HTMLButtonElement;
  private active = 0;

  constructor(
    private node: PMNode,
    private readonly view: EditorView,
    private readonly getPos: () => number | undefined,
    private readonly isReadOnly: () => boolean,
  ) {
    this.dom = document.createElement("div");
    this.dom.className = "myst-grid-nodeview";

    this.toolbar = document.createElement("div");
    this.toolbar.className = "myst-grid-toolbar";
    this.toolbar.contentEditable = "false";

    const rowsLabel = document.createElement("span");
    rowsLabel.className = "myst-grid-option";
    rowsLabel.append(document.createTextNode(t("行数")));
    this.rowsInput = numberInput(t("栅格行数"), 1, 100, (value) => void this.resizeRows(value));
    this.rowsInput.className = "myst-grid-row-count";
    rowsLabel.append(this.rowsInput);
    const rowControls = document.createElement("div");
    rowControls.className = "myst-grid-dimension";
    rowControls.append(rowsLabel);

    const columnsLabel = document.createElement("label");
    columnsLabel.className = "myst-grid-option";
    columnsLabel.append(document.createTextNode(t("列数")));
    this.columnsInput = numberInput(t("栅格列数"), 1, 12, (value) => void this.resizeColumns(value));
    this.columnsInput.className = "myst-grid-column-count";
    columnsLabel.append(this.columnsInput);
    const columnControls = document.createElement("div");
    columnControls.className = "myst-grid-dimension";
    columnControls.append(columnsLabel);

    const outlineLabel = document.createElement("label");
    outlineLabel.className = "myst-grid-option myst-grid-outline-option";
    this.outlineCheckbox = document.createElement("input");
    this.outlineCheckbox.type = "checkbox";
    this.outlineCheckbox.setAttribute("aria-label", t("显示轮廓"));
    this.outlineCheckbox.addEventListener("change", () => {
      this.updateAttrs({ outline: this.outlineCheckbox.checked });
    });
    outlineLabel.append(this.outlineCheckbox, document.createTextNode(t("显示轮廓")));

    this.addButton = actionButton("+", t("新增栅格项"), () => this.addItem());
    this.deleteButton = actionButton("−", t("删除当前栅格项"), () => void this.deleteItem());
    const deleteGridButton = actionButton("×", t("删除栅格"), () => void this.deleteGrid());
    const actions = document.createElement("div");
    actions.className = "myst-nodeview-actions";
    actions.append(this.addButton, this.deleteButton, deleteGridButton);
    const shapeControls = document.createElement("div");
    shapeControls.className = "myst-grid-shape";
    shapeControls.append(rowControls, columnControls);
    this.toolbar.append(shapeControls, outlineLabel, actions);

    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "myst-grid";
    this.contentDOM.addEventListener("mousedown", (event) => this.updateActive(event.target), true);
    this.contentDOM.addEventListener("focusin", (event) => this.updateActive(event.target));

    this.dom.append(this.toolbar, this.contentDOM);
    this.apply();
  }

  update(node: PMNode): boolean {
    if (node.type.name !== "grid") return false;
    this.node = node;
    this.apply();
    return true;
  }

  stopEvent(event: Event): boolean {
    if (event.type === "click" || event.type === "dblclick" || event.type === "pointerdown") return false;
    return this.toolbar.contains(event.target as globalThis.Node);
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    return !this.contentDOM.contains(mutation.target)
      || isNestedControlMutation(mutation, this.dom);
  }

  private gridColumns(): number {
    return Math.min(12, Math.max(1, Number(this.node.attrs.columns) || 2));
  }

  private gridRows(): number {
    return Math.max(1, Math.ceil(this.node.content.childCount / this.gridColumns()));
  }

  private apply(): void {
    const columns = this.gridColumns();
    const rows = this.gridRows();
    this.contentDOM.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
    this.contentDOM.classList.toggle("myst-grid-outline", Boolean(this.node.attrs.outline));
    this.columnsInput.value = String(columns);
    this.rowsInput.value = String(rows);
    this.outlineCheckbox.checked = Boolean(this.node.attrs.outline);
    if (this.active >= this.node.content.childCount) {
      this.active = Math.max(0, this.node.content.childCount - 1);
    }
    const disabled = this.isReadOnly();
    this.columnsInput.disabled = disabled;
    this.rowsInput.disabled = disabled;
    this.outlineCheckbox.disabled = disabled;
    this.addButton.disabled = disabled;
    this.deleteButton.disabled = disabled || this.node.content.childCount <= 1;
  }

  private updateAttrs(attrs: { outline?: boolean }): void {
    if (this.isReadOnly()) return;
    const pos = this.getPos();
    if (pos == null) return;
    this.view.dispatch(
      this.view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, ...attrs }),
    );
    this.view.focus();
  }

  private updateActive(target: EventTarget | null): void {
    const element = target instanceof Element ? target.closest(".myst-grid-item") : null;
    if (!element || element.parentElement !== this.contentDOM) return;
    const index = Array.prototype.indexOf.call(this.contentDOM.children, element);
    if (index < 0) return;
    this.active = index;
  }

  private selectGridItem(tr: Transaction, gridPos: number, grid: PMNode, index: number): void {
    const item = grid.child(index);
    if (!item) return;
    let itemPos = gridPos + 1;
    for (let childIndex = 0; childIndex < index; childIndex += 1) {
      itemPos += grid.child(childIndex).nodeSize;
    }
    tr.setSelection(TextSelection.near(tr.doc.resolve(itemPos + 2)));
  }

  private async resizeRows(value: number): Promise<void> {
    if (this.isReadOnly()) return;
    const current = this.gridRows();
    const rows = Number.isFinite(value) ? Math.min(100, Math.max(1, Math.trunc(value))) : current;
    this.rowsInput.value = String(current);
    if (rows === current) return;
    if (rows < current && !(await confirmDialog(t("确定将行数从 {0} 调整为 {1} 吗？末尾行及其内容将被删除。", current, rows), { danger: true }))) {
      return;
    }
    const pos = this.getPos();
    const itemType = this.view.state.schema.nodes.grid_item;
    if (pos == null || !itemType) return;
    const columns = this.gridColumns();
    if (rows > current) {
      const count = (rows - current) * columns;
      const items = Array.from({ length: count }, () =>
        itemType.create(null, emptyParagraph(this.view)),
      );
      const insertPos = pos + this.node.nodeSize - 1;
      const tr = this.view.state.tr.insert(insertPos, Fragment.fromArray(items));
      this.active = this.node.content.childCount;
      tr.setSelection(TextSelection.near(tr.doc.resolve(insertPos + 2)));
      this.view.dispatch(tr.scrollIntoView());
    } else {
      const keep = rows * columns;
      let start = -1;
      this.node.forEach((_child, offset, index) => {
        if (index === keep) start = pos + 1 + offset;
      });
      if (start < 0) return;
      this.active = Math.min(this.active, keep - 1);
      this.view.dispatch(this.view.state.tr.delete(start, pos + this.node.nodeSize - 1));
    }
    this.view.focus();
  }

  private async resizeColumns(value: number): Promise<void> {
    if (this.isReadOnly()) return;
    const current = this.gridColumns();
    const columns = Number.isFinite(value) ? Math.min(12, Math.max(1, Math.trunc(value))) : current;
    this.columnsInput.value = String(current);
    if (columns === current) return;
    if (columns < current && !(await confirmDialog(t("确定将列数从 {0} 调整为 {1} 吗？右侧列及其内容将被删除。", current, columns), { danger: true }))) {
      return;
    }
    const pos = this.getPos();
    const itemType = this.view.state.schema.nodes.grid_item;
    if (pos == null || !itemType) return;
    const rows = this.gridRows();
    const items: PMNode[] = [];
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const index = row * current + column;
        items.push(index < this.node.content.childCount
          ? this.node.child(index)
          : itemType.create(null, emptyParagraph(this.view)));
      }
    }
    const activeRow = Math.floor(this.active / current);
    const activeColumn = this.active % current;
    this.active = Math.min(
      items.length - 1,
      activeRow * columns + Math.min(activeColumn, columns - 1),
    );
    const grid = this.node.type.create({ ...this.node.attrs, columns }, items);
    const tr = this.view.state.tr.replaceWith(pos, pos + this.node.nodeSize, grid);
    this.selectGridItem(tr, pos, grid, this.active);
    this.view.dispatch(tr.scrollIntoView());
    this.view.focus();
  }

  private addItem(): void {
    if (this.isReadOnly()) return;
    const pos = this.getPos();
    const itemType = this.view.state.schema.nodes.grid_item;
    if (pos == null || !itemType) return;
    const item = itemType.create(null, emptyParagraph(this.view));
    const insertPos = pos + this.node.nodeSize - 1;
    const tr = this.view.state.tr.insert(insertPos, item);
    tr.setSelection(TextSelection.near(tr.doc.resolve(insertPos + 2)));
    this.active = this.node.content.childCount;
    this.view.dispatch(tr.scrollIntoView());
    this.view.focus();
  }

  private async deleteItem(): Promise<void> {
    if (this.isReadOnly() || this.node.content.childCount <= 1) return;
    if (!(await confirmDialog(t("确定删除当前栅格项吗？"), { danger: true }))) return;
    const pos = this.getPos();
    if (pos == null) return;
    let start = -1;
    let size = 0;
    this.node.forEach((child, offset, index) => {
      if (index === this.active) {
        start = pos + 1 + offset;
        size = child.nodeSize;
      }
    });
    if (start < 0) return;
    this.view.dispatch(this.view.state.tr.delete(start, start + size));
    this.view.focus();
  }

  private async deleteGrid(): Promise<void> {
    if (this.isReadOnly()) return;
    if (!(await confirmDialog(t("确定删除整个栅格及其全部内容吗？"), { danger: true }))) return;
    replaceContainerWithParagraph(this.view, this.getPos, this.node);
  }
}
