import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { titleStrip } from "./titleStrip.ts";

const page = readFileSync(join(import.meta.dir, "../../index.html"), "utf8");
const g = globalThis as { document?: unknown };
const had = g.document;

afterEach(() => {
  g.document = had;
});

describe("titleStrip", () => {
  test("a page with no document is a browser tab", () => {
    g.document = undefined;
    expect(titleStrip()).toBe(false);
  });

  test("the mark on the root element is the whole answer", () => {
    g.document = { documentElement: { dataset: {} } };
    expect(titleStrip()).toBe(false);
    g.document = { documentElement: { dataset: { titleStrip: "" } } };
    expect(titleStrip()).toBe(true);
  });
});

describe("the page's title-strip mark", () => {
  test("is set for the Mac app and for a browser's overlaid controls, and never in a framed shell", () => {
    expect(page).toContain('toggleAttribute("data-title-strip", macApp || (own && overlay.matches))');
    expect(page).toContain("const macApp = own && ");
  });

  test("follows the display mode, which a person can change while the window is open", () => {
    expect(page).toContain('overlay.addEventListener("change", mark)');
  });

  test("is set before the stylesheets and the bundle, so the first paint has the title bar", () => {
    expect(page.indexOf("data-title-strip")).toBeLessThan(page.indexOf("<style>"));
  });
});
