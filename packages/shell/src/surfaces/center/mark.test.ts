import { describe, expect, test } from "bun:test";
import { boundsOf, extend, markOf, type Point, pathOf } from "./mark.ts";

describe("a mark over the preview", () => {
  test("a stroke keeps a move and drops a tremble", () => {
    const start: Point[] = [[10, 10]];
    expect(extend(start, [10.5, 11])).toBe(start);
    expect(extend(start, [14, 10])).toEqual([
      [10, 10],
      [14, 10],
    ]);
  });

  test("the box is what the stroke spans", () => {
    expect(
      boundsOf([
        [40, 30],
        [10, 80],
        [90, 50],
      ]),
    ).toEqual([10, 30, 80, 50]);
  });

  test("a drag is the stroke as drawn", () => {
    const drag: Point[] = [
      [10, 10],
      [30, 10],
      [30, 40],
    ];
    expect(markOf(drag)).toBe(drag);
  });

  test("a press that went nowhere is a ring around it", () => {
    const ring = markOf([
      [100, 60],
      [101, 61],
    ]);
    const [left, top, w, h] = boundsOf(ring);
    expect([Math.round(left), Math.round(top), Math.round(w), Math.round(h)]).toEqual([86, 46, 28, 28]);
    // closed: it ends where it began
    expect(ring[ring.length - 1]![0]).toBeCloseTo(ring[0]![0]);
    expect(ring[ring.length - 1]![1]).toBeCloseTo(ring[0]![1]);
  });

  test("nothing pressed is no mark", () => {
    expect(markOf([])).toEqual([]);
    expect(pathOf([])).toBe("");
  });

  test("the path is the points in order", () => {
    expect(
      pathOf([
        [1, 2],
        [3.25, 4],
        [5, 6.789],
      ]),
    ).toBe("M1 2 L3.3 4 L5 6.8");
  });
});
