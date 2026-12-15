import { describe, expect, test } from "bun:test";
import type { MeasuredOne } from "@toyon/shared";
import { measuredLines } from "./measured.ts";

// The words for what a page read of the elements a picture was asked to measure. The numbers
// are the page's and the selectors are the agent's: a line never quotes a page for which element
// was asked about.

const box = (over: [number, number], scrolls: [boolean, boolean], at: [number, number] = [0, 0]): MeasuredOne => ({
  el: "<div.scrim>",
  box: [0, 0, 1280, 700],
  over,
  at,
  scrolls,
});
/** the one line said of one element */
const said = (selector: string, one: MeasuredOne) =>
  measuredLines([selector], { view: [1280, 700], of: [one] })
    .split("\n")
    .at(-1);

describe("what a measure found, in words", () => {
  test("nothing is said where nothing was asked", () => {
    expect(measuredLines(undefined, undefined)).toBe("");
    expect(measuredLines([], { view: [1, 1], of: [] })).toBe("");
  });

  test("the lead says whose pixels these are, and that a measured element is pressed by name", () => {
    expect(measuredLines(["#a"], { view: [1280.5, 700], of: [{ found: 0 }] })).toBe(
      "\nMeasured in CSS pixels of the page, from the top left of the part on screen, which is 1280.5 by 700. These are not the picture's pixels: press a measured element with `on`.\n`#a` names nothing on the page.",
    );
  });

  test("an element is where it stands and how big it is, to the half pixel a dense screen lays out on", () => {
    expect(
      said(".row", {
        el: "<li.row>",
        box: [12.5, -40, 300.25, 0.5],
        over: [0, 0],
        at: [0, 0],
        scrolls: [false, false],
      }),
    ).toBe("`.row` is <li.row>: at 12.5, -40, 300.25 by 0.5.");
    // a pixel of content past the box is a rounded fraction, and is not said
    expect(said(".scrim", box([1, 0.5], [false, false]))).toBe("`.scrim` is <div.scrim>: at 0, 0, 1280 by 700.");
  });

  test("content past the box is said with whether it scrolls and how far it has", () => {
    expect(said(".scrim", box([0, 94], [false, true], [0, 12]))).toBe(
      "`.scrim` is <div.scrim>: at 0, 0, 1280 by 700. Its content is 94 taller than it, and it scrolls: it is 12 down.",
    );
    expect(said(".scrim", box([0, 32], [false, false]))).toBe(
      "`.scrim` is <div.scrim>: at 0, 0, 1280 by 700. Its content is 32 taller than it and it does not scroll.",
    );
    expect(said(".scrim", box([20, 94], [true, true], [5, 0]))).toBe(
      "`.scrim` is <div.scrim>: at 0, 0, 1280 by 700. Its content is 20 wider and 94 taller than it, and it scrolls: it is 5 across and 0 down.",
    );
    // one axis scrolls and the other is cut off
    expect(said(".scrim", box([20, 94], [false, true]))).toBe(
      "`.scrim` is <div.scrim>: at 0, 0, 1280 by 700. Its content is 20 wider and 94 taller than it, and it scrolls down only: it is 0 down.",
    );
    expect(said(".scrim", box([20, 0], [true, false], [-8, 0]))).toBe(
      "`.scrim` is <div.scrim>: at 0, 0, 1280 by 700. Its content is 20 wider than it, and it scrolls: it is -8 across.",
    );
  });

  test("the page is measured against the part on screen, and a hidden element has no place", () => {
    expect(said("html", { ...box([0, 1400], [false, true]), el: "<html>", page: true })).toBe(
      "`html` is the page. Its content is 1400 taller than the part on screen, and it scrolls: it is 0 down.",
    );
    expect(said("html", { ...box([0, 0], [false, false]), el: "<html>", page: true })).toBe("`html` is the page.");
    expect(said("#menu", { ...box([0, 0], [false, false]), el: "<div#menu>", box: [0, 0, 0, 0], hidden: true })).toBe(
      "`#menu` is <div#menu>: it has no size on the page, so it is hidden.",
    );
  });

  test("a selector that names no one element says which way", () => {
    expect(said(".gone", { found: 0 })).toBe("`.gone` names nothing on the page.");
    expect(said(".row", { found: 12 })).toBe("`.row` names 12 elements; name one.");
    expect(said("a[", { unread: true })).toBe("`a[` is not a selector the page can read.");
    expect(said("#a", { found: 1 })).toBe("`#a` was not measured.");
  });

  test("a selector is quoted on one line with no backtick of its own, and a long one is cut", () => {
    expect(said("a\n  > `b`", { found: 0 })).toBe("`a > 'b'` names nothing on the page.");
    expect(said(`#${"x".repeat(200)}`, { found: 0 })).toBe(`\`#${"x".repeat(78)}…\` names nothing on the page.`);
  });

  test("the page's word for an element stays on its line", () => {
    expect(said("#a", { ...box([0, 0], [false, false]), el: "<div#a\n`b>" })).toBe(
      "`#a` is <div#a b>: at 0, 0, 1280 by 700.",
    );
  });

  test("an answer with no measure, or not one for each selector, says nothing was measured", () => {
    const none =
      "\nNothing was measured: the page in that tab did not answer it. Load the page again with `path` and ask once more.";
    expect(measuredLines(["#a"], undefined)).toBe(none);
    expect(measuredLines(["#a", "#b"], { view: [1, 1], of: [{ found: 0 }] })).toBe(none);
  });
});
