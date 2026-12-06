import { describe, expect, test } from "bun:test";
import type { PickedElement } from "@toyon/shared";
import { askedOf, boxOf, cropOf, markOf, outlineOf, sameElements } from "./mark.ts";

const element = (selector: string) => ({ selector }) as PickedElement;

describe("a mark over the preview", () => {
  test("a box is what two corners span, whichever way the drag ran", () => {
    expect(boxOf([40, 30], [10, 80])).toEqual([10, 30, 30, 50]);
    expect(boxOf([10, 80], [40, 30])).toEqual([10, 30, 30, 50]);
  });

  test("a drag is a box and a press that went nowhere is a point", () => {
    expect(markOf([10, 10], [60, 40])).toEqual({ kind: "box", box: [10, 10, 50, 30] });
    expect(markOf([100, 60], [103, 62])).toEqual({ kind: "point", at: [100, 60] });
    // one long side is enough: a thin box is still a box
    expect(markOf([10, 10], [10, 90]).kind).toBe("box");
  });

  test("the page is asked about the box, or about the ring a point is drawn as", () => {
    expect(askedOf({ kind: "box", box: [10, 20, 300, 200] })).toEqual([10, 20, 300, 200]);
    expect(askedOf({ kind: "point", at: [100, 60] })).toEqual([86, 46, 28, 28]);
  });

  test("a box is cut from the picture at the picture's scale", () => {
    expect(cropOf([10, 20, 300, 200], 2, 1960, 1378)).toEqual([20, 40, 600, 400]);
    expect(cropOf([10.4, 20.6, 100, 50], 1, 980, 689)).toEqual([10, 21, 100, 50]);
  });

  test("a box that runs off the picture keeps what is on it, and one wholly off keeps nothing", () => {
    expect(cropOf([-20, 600, 200, 200], 2, 1960, 1378)).toEqual([0, 1200, 360, 178]);
    expect(cropOf([100, 700, 200, 100], 2, 1960, 1378)).toBeNull();
  });

  test("an element's outline is stroked inside its box, at the picture's scale", () => {
    // the stroke is 3 CSS pixels: its middle sits half of that in from each side
    expect(outlineOf([10, 20, 100, 50], 2, 1960, 1378)).toEqual([23, 43, 194, 94]);
  });

  test("an outline keeps to the picture: an element wider than the screen is framed on the sides it has", () => {
    expect(outlineOf([0, 0, 1265, 60], 2, 2530, 1378)).toEqual([3, 3, 2524, 114]);
    expect(outlineOf([-50, 600, 2000, 400], 1, 980, 689)).toEqual([1.5, 601.5, 977, 86]);
    // and one that is not in the picture has none
    expect(outlineOf([100, 700, 200, 100], 2, 1960, 1378)).toBeNull();
  });

  test("the page moved when it names other elements under the mark, or the same in another order", () => {
    expect(sameElements([element("#a"), element("#b")], [element("#a"), element("#b")])).toBe(true);
    expect(sameElements([], [])).toBe(true);
    expect(sameElements([element("#a"), element("#b")], [element("#b"), element("#a")])).toBe(false);
    expect(sameElements([element("#a")], [element("#a"), element("#b")])).toBe(false);
    expect(sameElements([element("#a")], [])).toBe(false);
  });
});
