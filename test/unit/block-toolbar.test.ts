import { describe, expect, it } from "vitest";
import { EditorState, TextSelection } from "prosemirror-state";
import { toggleList, toggleTaskList } from "../../src/editor/block-toolbar";
import { markdownSchema } from "../../src/editor/schema";
import { parseMarkdown } from "../../src/formats/markdown/parse";

function stateWithCursor(source: string): EditorState {
  const doc = markdownSchema.nodeFromJSON(parseMarkdown(source).doc);
  return EditorState.create({ doc, selection: TextSelection.create(doc, 4) });
}

function applyCommand(state: EditorState, command: ReturnType<typeof toggleTaskList>): EditorState {
  let next = state;
  expect(command(state, (transaction) => {
    next = state.apply(transaction);
  })).toBe(true);
  return next;
}

describe("任务列表与无序列表互斥", () => {
  it("混合列表点击任务按钮后整份列表转为任务列表", () => {
    const state = stateWithCursor("- plain\n- [ ] task\n");
    const next = applyCommand(state, toggleTaskList());
    const list = next.doc.firstChild!;
    expect(list.type.name).toBe("bullet_list");
    list.forEach((item) => expect(item.attrs["checked"]).toBe(false));
  });

  it("混合列表转任务列表时保留原有勾选状态", () => {
    const state = stateWithCursor("- plain\n- [x] done\n");
    const next = applyCommand(state, toggleTaskList());
    const list = next.doc.firstChild!;
    const checked: unknown[] = [];
    list.forEach((item) => checked.push(item.attrs["checked"]));
    expect(checked).toEqual([false, true]);
  });

  it("任务列表点击无序列表后整份列表移除任务状态", () => {
    const state = stateWithCursor("- [ ] one\n- [x] two\n");
    const next = applyCommand(state, toggleList("bullet_list"));
    const list = next.doc.firstChild!;
    list.forEach((item) => expect(item.attrs["checked"]).toBeNull());
  });

  it("纯任务列表点击任务按钮后整份列表恢复普通无序列表", () => {
    const state = stateWithCursor("- [ ] one\n- [x] two\n");
    const next = applyCommand(state, toggleTaskList());
    const list = next.doc.firstChild!;
    list.forEach((item) => expect(item.attrs["checked"]).toBeNull());
  });
});
