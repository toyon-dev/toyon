import { describe, expect, test } from "bun:test";
import { pickTab } from "./tabs.ts";

// Which tab is asked about an agent's own page, one at a time.

const a = { name: "a" };
const b = { name: "b" };
const c = { name: "c" };
const open = [
  { tab: a, showing: false },
  { tab: b, showing: true },
  { tab: c, showing: false },
];

describe("the tab an agent's page is asked of", () => {
  test("the tab that holds the page comes first, then one showing the row, then the rest", () => {
    expect(pickTab(open, { tried: new Set(), home: c })).toBe(c);
    expect(pickTab(open, { tried: new Set() })).toBe(b);
    expect(pickTab(open, { tried: new Set([b]) })).toBe(a);
    expect(pickTab(open, { tried: new Set([a, b]) })).toBe(c);
  });

  test("a tab that said it did nothing is not asked again, and with none left nobody is", () => {
    expect(pickTab(open, { tried: new Set([c]), home: c })).toBe(b);
    expect(pickTab(open, { tried: new Set([a, b, c]) })).toBeNull();
    expect(pickTab([], { tried: new Set() })).toBeNull();
  });

  test("an ask bound to one tab goes to that tab or to none", () => {
    expect(pickTab(open, { tried: new Set(), only: a, home: c })).toBe(a);
    expect(pickTab(open, { tried: new Set([a]), only: a })).toBeNull();
    expect(pickTab([{ tab: b, showing: true }], { tried: new Set(), only: a })).toBeNull();
  });
});
