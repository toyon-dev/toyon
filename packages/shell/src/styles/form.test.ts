import { describe, expect, test } from "bun:test";
import { cssRules, shellCss } from "./cssRules.ts";

/**
 * Form parts: one line that must not move, and parts that neither re-inset nor ground the view.
 *
 * The line first. On the first run a person is greeted on a title line, and a moment later reads
 * the project they made on that same line. Those are two views, and the first-run screens are
 * built so the line does not move or resize between them. What holds it is that the title takes
 * `--type-ui-xl` and nothing else in the shell does: a second selector taking the same size, or
 * the title quietly taking a different one, breaks it invisibly, because the two are never on
 * screen together for anyone to compare.
 *
 * Then the parts themselves. The column is View's and view.test.ts holds it, so a part may say how
 * it sits but not where the column's edges are, and no part may draw the ground the column refuses:
 * a box around the first thing anyone writes reads as a form to fill in rather than a page to write
 * on. Taking a ground away is allowed, so `none` and friends pass; painting one is the drift.
 */

/** the line: a view's title, the one holder of the size */
const ARRIVAL = new Set([".form-title"]);

/**
 * The parts, which may say how they sit but not where the column's edges are.
 * FormRow's parts (`form-row`, `form-label`, `form-control`) are not on this list: a row inside a
 * form is its own thing, and its label column is a width it owns.
 */
const PARTS = new Set([".form-title", ".form-knobs"]);
const BOX = ["padding", "padding-top", "padding-bottom", "padding-inline", "width", "margin", "margin-top"];

const GROUND = [
  "background",
  "background-color",
  "border",
  "border-top",
  "border-bottom",
  "border-left",
  "border-right",
  "border-color",
  "border-radius",
  "box-shadow",
];
/** taking a ground away is what this dress is for, so a removal is not a violation */
const REMOVED = new Set(["none", "transparent", "0", "unset", "initial", "0px"]);

describe("the form parts", () => {
  test("a view's title is the one line at its size", async () => {
    const offenders: string[] = [];
    const seen = new Set<string>();
    for (const rule of cssRules(await shellCss())) {
      if (rule.decls.get("font") !== "var(--type-ui-xl)") continue;
      for (const sel of rule.selectors) {
        seen.add(sel);
        if (!ARRIVAL.has(sel))
          offenders.push(`${sel} also sets --type-ui-xl, so the title's size is no longer its own`);
      }
    }
    for (const sel of ARRIVAL) if (!seen.has(sel)) offenders.push(`${sel} no longer sets font: var(--type-ui-xl)`);
    expect(offenders.sort()).toEqual([]);
  });

  test("no part re-insets the view", async () => {
    const offenders: string[] = [];
    for (const rule of cssRules(await shellCss())) {
      for (const sel of rule.selectors) {
        if (!PARTS.has(sel)) continue;
        for (const p of BOX) {
          if (rule.decls.has(p)) offenders.push(`${sel} sets ${p}, but the column is .view's`);
        }
      }
    }
    expect(offenders.sort()).toEqual([]);
  });

  test("no form part draws a ground", async () => {
    const offenders: string[] = [];
    for (const rule of cssRules(await shellCss())) {
      for (const sel of rule.selectors) {
        if (!/(^|\s|>)\.form(-[\w-]+)?\b/.test(sel)) continue;
        for (const p of GROUND) {
          const v = rule.decls.get(p);
          if (v && !REMOVED.has(v)) offenders.push(`${sel} draws ${p}: ${v}`);
        }
      }
    }
    expect(offenders.sort()).toEqual([]);
  });
});
