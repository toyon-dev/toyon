import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_UA_TOKEN } from "@toyon/shared";
import { inMacApp } from "./macApp.ts";

const page = readFileSync(join(import.meta.dir, "../../index.html"), "utf8");
const g = globalThis as { document?: unknown };
const had = g.document;

afterEach(() => {
  g.document = had;
});

describe("inMacApp", () => {
  test("a page with no document is a browser tab", () => {
    g.document = undefined;
    expect(inMacApp()).toBe(false);
  });

  test("the mark on the root element is the whole answer", () => {
    g.document = { documentElement: { dataset: {} } };
    expect(inMacApp()).toBe(false);
    g.document = { documentElement: { dataset: { macApp: "" } } };
    expect(inMacApp()).toBe(true);
  });
});

describe("the page's own mark", () => {
  // the inline script cannot import the constant, so the two are held together here
  test("is set from the token the Mac app puts in its user agent", () => {
    expect(page).toContain(`/ ${APP_UA_TOKEN}\\//.test(navigator.userAgent)`);
  });

  test("is not set on a shell framed inside a preview", () => {
    expect(page).toContain("window.top === window");
  });

  test("is set before the stylesheets and the bundle, so the first paint has the title bar", () => {
    expect(page.indexOf("dataset.macApp")).toBeLessThan(page.indexOf("<style>"));
  });
});
