import { describe, expect, test } from "bun:test";
import { measured, type Sizes } from "./measure.ts";

// The part of a measure that needs no page: one element's numbers from its sizes. What a real
// page's elements say of themselves is checked by driving one.

const sizes = (o: Partial<Sizes> = {}): Sizes => ({
  rect: { left: 400, top: 50, width: 480, height: 732 },
  scroll: { width: 480, height: 732, left: 0, top: 0 },
  client: { width: 480, height: 732 },
  overflow: ["visible", "visible"],
  ...o,
});

describe("measured", () => {
  test("a plain box is where it stands, with nothing past it and nothing that scrolls", () => {
    expect(measured("<div.stack>", sizes())).toEqual({
      el: "<div.stack>",
      box: [400, 50, 480, 732],
      over: [0, 0],
      at: [0, 0],
      scrolls: [false, false],
    });
  });

  test("a scroller says how far its content runs past it and how far it is scrolled", () => {
    const scrim = sizes({
      rect: { left: 0, top: 38, width: 1280, height: 662 },
      scroll: { width: 1280, height: 756, left: 0, top: 31.5 },
      client: { width: 1280, height: 662 },
      overflow: ["hidden", "auto"],
    });
    expect(measured("<div#scrim>", scrim)).toMatchObject({ over: [0, 94], at: [0, 31.5], scrolls: [false, true] });
  });

  test("content past a box that may not scroll, or past it by a rounded pixel, does not scroll", () => {
    const cut = sizes({ scroll: { width: 480, height: 800, left: 0, top: 0 }, overflow: ["visible", "hidden"] });
    expect(measured("<div>", cut)).toMatchObject({ over: [0, 68], scrolls: [false, false] });
    const rounded = sizes({ scroll: { width: 480, height: 733, left: 0, top: 0 }, overflow: ["auto", "auto"] });
    expect(measured("<div>", rounded)).toMatchObject({ over: [0, 1], scrolls: [false, false] });
  });

  test("an element with no size is hidden, and the page is never called that", () => {
    const none = sizes({ rect: { left: 0, top: 0, width: 0, height: 0 } });
    expect(measured("<div#menu>", none)).toMatchObject({ box: [0, 0, 0, 0], hidden: true });
    expect(measured("<html>", none, true)).toMatchObject({ page: true });
    expect(measured("<html>", none, true)).not.toHaveProperty("hidden");
    expect(measured("<div>", sizes())).not.toHaveProperty("page");
  });

  test("numbers keep two places and stay within what the shell lets through, whatever a page's own getters say", () => {
    const odd = sizes({
      rect: { left: 12.3456, top: -0.004, width: Number.NaN, height: Number.POSITIVE_INFINITY },
      scroll: { width: 1e12, height: 732, left: -1e12, top: 0 },
    });
    const one = measured("<div>", odd);
    expect(one).toMatchObject({ box: [12.35, 0, 0, 1e7], over: [1e7, 0], at: [-1e7, 0] });
    // and no negative zero, which would be said as one
    expect(Object.is((one as { box: number[] }).box[1], 0)).toBe(true);
  });

  test("a long name is cut to what the shell lets through", () => {
    expect((measured(`<${"x".repeat(200)}>`, sizes()) as { el: string }).el).toHaveLength(100);
  });
});
