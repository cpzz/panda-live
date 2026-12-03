import { describe, expect, it } from "vitest";
import {
  elementScrollRatio,
  monotonicAnchorIndices,
  nearestAnchorForLine,
  nearestAnchorForViewport,
  nearestAnchorForViewportTop,
  ratioMargin,
  ratioScrollTop,
  scrollTopForRatio,
  type LineAnchorGeometry,
} from "../../src/shared/scroll";

describe("视口比例滚动", () => {
  it("默认把元素放到容器 1/3 高度处", () => {
    // 容器高 900，元素当前距视口顶 600；滚 300 后它落在 600-300=300（即 1/3）处
    expect(ratioScrollTop(0, 600, 900)).toBe(300);
    // 已有滚动量 400、元素距顶 600 → 目标 400+600-300=700
    expect(ratioScrollTop(400, 600, 900)).toBe(700);
    // 元素正好在 1/3 处（距顶 300）时无需移动
    expect(ratioScrollTop(0, 300, 900)).toBe(0);
  });

  it("目标位置为负时钳到顶部", () => {
    expect(ratioScrollTop(0, 100, 900)).toBe(0);
    expect(ratioScrollTop(400, -50, 900)).toBe(50);
  });

  it("支持自定义比例", () => {
    // 元素距顶 600：1/2 处需滚 600-450=150；1/4 处需滚 600-225=375
    expect(ratioScrollTop(0, 600, 900, 1 / 2)).toBe(150);
    expect(ratioScrollTop(0, 600, 900, 1 / 4)).toBe(375);
  });
});

describe("CodeMirror 跳转 margin", () => {
  it("把 y:start 的 margin 设为视口高度的 1/3", () => {
    expect(ratioMargin(900)).toBe(300);
    expect(ratioMargin(900, 1 / 2)).toBe(450);
    expect(ratioMargin(900, 1 / 4)).toBe(225);
  });

  it("margin 始终小于编辑器高度（CodeMirror 约束），且不为负", () => {
    expect(ratioMargin(30)).toBe(10);
    expect(ratioMargin(1)).toBe(0); // 1 * 1/3 < 1，钳到 height-1=0
    expect(ratioMargin(0)).toBe(0); // 视口未布局时退回贴顶
  });
});

describe("分栏滚动联动比例", () => {
  const scroller = (scrollTop: number, scrollHeight: number, clientHeight: number): HTMLElement =>
    ({ scrollTop, scrollHeight, clientHeight }) as HTMLElement;

  it("按可滚动范围计算比例，内容未溢出时返回 null", () => {
    expect(elementScrollRatio(scroller(300, 900, 300))).toBe(0.5);
    expect(elementScrollRatio(scroller(0, 900, 300))).toBe(0);
    expect(elementScrollRatio(scroller(600, 900, 300))).toBe(1);
    expect(elementScrollRatio(scroller(0, 200, 300))).toBeNull();
  });

  it("比例换算为目标 scrollTop 并钳到范围", () => {
    const target = scroller(0, 1900, 300);
    expect(scrollTopForRatio(target, 0.5)).toBe(800);
    expect(scrollTopForRatio(target, -1)).toBe(0);
    expect(scrollTopForRatio(target, 2)).toBe(1600);
    expect(scrollTopForRatio(target, Number.NaN)).toBe(0);
    expect(scrollTopForRatio(scroller(0, 200, 300), 0.5)).toBe(0);
  });
});

describe("分栏行号锚点", () => {
  // top/bottom 为相对滚动内容顶部的像素；start/end 为源码 1 基行号。
  const anchors: LineAnchorGeometry[] = [
    { start: 1, end: 3, top: 0, bottom: 100 },
    { start: 10, end: 14, top: 200, bottom: 340 },
    { start: 40, end: 45, top: 600, bottom: 780 },
  ];

  it("源码行落在块范围内时直接命中该块", () => {
    expect(nearestAnchorForLine(anchors, 12)).toBe(1);
    expect(nearestAnchorForLine(anchors, 40)).toBe(2);
  });

  it("源码行在两个块之间时取更近的块", () => {
    expect(nearestAnchorForLine(anchors, 8)).toBe(1); // 距 10 为 2，距 3 为 5
    expect(nearestAnchorForLine(anchors, 25)).toBe(1); // 距 14 为 11，距 40 为 15
    expect(nearestAnchorForLine(anchors, 35)).toBe(2); // 距 40 为 5，距 14 为 21
  });

  it("没有锚点时返回 null", () => {
    expect(nearestAnchorForLine([], 12)).toBeNull();
    expect(nearestAnchorForViewport([], 300)).toBeNull();
  });

  it("预览视口中心取纵向中心最近的块", () => {
    expect(nearestAnchorForViewport(anchors, 270)).toBe(1); // 块中心 270
    expect(nearestAnchorForViewport(anchors, 690)).toBe(2); // 块中心 690
    expect(nearestAnchorForViewport(anchors, 150)).toBe(0); // 距中心 50 为 100，距中心 270 为 120
  });

  it("预览视口标记按块顶边匹配，避免高块映射回上一行", () => {
    expect(nearestAnchorForViewportTop(anchors, 300)).toBe(1); // tops 200/600: 300 is nearer 200
    expect(nearestAnchorForViewportTop(anchors, 600)).toBe(2); // top 600 matches the third block
    expect(nearestAnchorForViewportTop([], 300)).toBeNull();
  });

  it("drops nested and MyST-relative anchors with non-forward line numbers", () => {
    const mixed: LineAnchorGeometry[] = [
      { start: 1, end: 1, top: 24, bottom: 60 },
      { start: 1, end: 1, top: 24, bottom: 60 },
      { start: 7, end: 9, top: 192, bottom: 300 },
      { start: 1, end: 3, top: 900, bottom: 980 },
      { start: 6, end: 6, top: 1010, bottom: 1040 },
      { start: 121, end: 121, top: 1200, bottom: 1230 },
    ];
    expect(monotonicAnchorIndices(mixed)).toEqual([0, 2, 5]);
  });
});
