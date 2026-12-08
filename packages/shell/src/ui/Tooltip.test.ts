import { describe, expect, test } from "bun:test";
import { place, pointRect, type Rect } from "./place.ts";
import { pathPieces, type TipPlacement, tipPlacement } from "./Tooltip.tsx";

// tipPlacement says how a tip sits against what it is about; place() does the geometry. Both are
// numbers, so the flip and clamp rules hold without a browser. The anchor a following tip takes is
// the pointer, which is tipRect's one DOM read.
const VP = { w: 1000, h: 600 };
const BOX = { w: 200, h: 30 };

function at(r: { left: number; top: number; width: number; height: number }, placement: TipPlacement) {
  const el: Rect = { left: r.left, top: r.top, right: r.left + r.width, bottom: r.top + r.height };
  const anchor = placement === "follow" ? pointRect({ x: 0, y: 0 }) : el;
  const { x, y, side } = place(anchor, BOX, VP, tipPlacement(placement));
  return { side, top: Math.round(y), left: Math.round(x) };
}

describe("tooltip placement", () => {
  test("a side placement tops out level with the anchor and sits clear of its edge", () => {
    const r = at({ left: 700, top: 100, width: 300, height: 40 }, "left");
    expect(r.side).toBe("left");
    expect(r.left + BOX.w).toBeLessThan(700);
    expect(r.top).toBe(100);
  });

  test("a placement below hung from the control's edge shares that edge", () => {
    const el: Rect = { left: 10, top: 9, right: 30, bottom: 29 };
    const start = place(el, BOX, VP, tipPlacement("bottom", "start"));
    expect(start.side).toBe("bottom");
    expect(start.x).toBe(10);
    const end = place({ ...el, left: 970, right: 990 }, BOX, VP, tipPlacement("bottom", "end"));
    expect(end.x + BOX.w).toBe(990);
  });

  test("a placement below hung from an edge swaps edges when that side runs out", () => {
    const el: Rect = { left: 970, top: 9, right: 990, bottom: 29 };
    const { x, align } = place(el, BOX, VP, tipPlacement("bottom", "start"));
    expect(align).toBe("end");
    expect(x + BOX.w).toBe(990);
  });

  test("a side placement drops to the anchor's foot when the window leaves no room below", () => {
    const r = at({ left: 700, top: VP.h - 30, width: 300, height: 20 }, "left");
    expect(r.side).toBe("left");
    expect(r.top + BOX.h).toBe(VP.h - 10);
  });

  test("a placement above or below stays centred on its control", () => {
    const r = at({ left: 400, top: 300, width: 40, height: 20 }, "top");
    expect(r.side).toBe("top");
    expect(r.left).toBe(420 - BOX.w / 2);
  });

  test("right flips to left when the right edge has no room", () => {
    const r = at({ left: 700, top: 100, width: 300, height: 40 }, "right");
    expect(r.side).toBe("left");
    expect(r.left + BOX.w).toBeLessThanOrEqual(700);
  });

  test("left flips to right when the left edge has no room", () => {
    const r = at({ left: 0, top: 100, width: 100, height: 40 }, "left");
    expect(r.side).toBe("right");
    expect(r.left).toBeGreaterThanOrEqual(100);
  });

  test("bottom flips to top at the foot of the viewport", () => {
    const r = at({ left: 400, top: VP.h - 30, width: 40, height: 20 }, "bottom");
    expect(r.side).toBe("top");
    expect(r.top + BOX.h).toBeLessThan(VP.h - 30);
  });

  test("top flips to bottom at the head of the viewport", () => {
    const r = at({ left: 400, top: 4, width: 40, height: 20 }, "top");
    expect(r.side).toBe("bottom");
  });

  test("the box never leaves the viewport, whichever side wins", () => {
    for (const placement of ["top", "bottom", "left", "right", "follow"] as const) {
      for (const r of [
        { left: 0, top: 0, width: 20, height: 20 },
        { left: VP.w - 20, top: VP.h - 20, width: 20, height: 20 },
        { left: 0, top: 0, width: VP.w, height: VP.h },
      ]) {
        const p = at(r, placement);
        expect(p.left).toBeGreaterThanOrEqual(0);
        expect(p.top).toBeGreaterThanOrEqual(0);
        expect(p.left + BOX.w).toBeLessThanOrEqual(VP.w);
        expect(p.top + BOX.h).toBeLessThanOrEqual(VP.h);
      }
    }
  });
});

describe("a path tip", () => {
  test("may wrap after each slash and nowhere else", () => {
    expect(pathPieces("tests/integration/helpers/test_ai_query.py")).toEqual([
      "tests/",
      "integration/",
      "helpers/",
      "test_ai_query.py",
    ]);
  });

  test("keeps a folder's closing slash and a bare name whole", () => {
    expect(pathPieces("packages/shell/")).toEqual(["packages/", "shell/"]);
    expect(pathPieces("README.md")).toEqual(["README.md"]);
  });
});
