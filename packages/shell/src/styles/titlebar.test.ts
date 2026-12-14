import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { cssRules, shellCss } from "./cssRules.ts";

/**
 * The top bar is a window's title bar in two places: the Mac app, and a browser's installed
 * window with its controls laid over the page. The page works out which it is once, in the
 * script at the top of index.html, and marks the root element with `data-title-strip`. Every
 * rule about the strip keys on that mark, so there is one set of them, and no stylesheet asks
 * the browser for its display mode.
 */

const SHELL = new URL("../..", import.meta.url).pathname;
const OVERLAY = "window-controls-overlay";
const MARK = ":root[data-title-strip] ";

/** what the shell ships: its source, less the tests, and the files served as they are */
const shipped = () =>
  [
    ...new Glob("src/**/*.{css,ts,tsx}").scanSync({ cwd: SHELL }),
    ...new Glob("public/**/*.{html,js,json}").scanSync({ cwd: SHELL }),
    "index.html",
  ]
    .filter((f) => !/\.test\.tsx?$/.test(f))
    .sort();

describe("title bar", () => {
  test("the display mode is named where it is asked for and read, and by no stylesheet", async () => {
    const naming: string[] = [];
    for (const f of shipped()) if ((await Bun.file(`${SHELL}${f}`).text()).includes(OVERLAY)) naming.push(f);
    // the manifest asks for it, the page marks itself by it, and `standalone` counts it as a
    // window of the shell's own
    expect(naming).toEqual(["index.html", "public/manifest.json", "src/surfaces/util.ts"]);
  });

  test("a rule that makes a drag region, or reads the title bar's box, keys on the mark", async () => {
    const titleBar = cssRules(await shellCss()).filter((r) =>
      [...r.decls].some(([prop, value]) => prop.endsWith("app-region") || value.includes("env(titlebar-area-")),
    );
    const elsewhere = titleBar.flatMap((r) => r.selectors).filter((s) => !s.startsWith(MARK));
    expect(elsewhere).toEqual([]);
    // the bar itself drags the window, and a float over it does not
    const selectors = titleBar.flatMap((r) => r.selectors);
    expect(selectors).toContain(`${MARK}.top-bar`);
    expect(selectors).toContain(`${MARK}.float`);
  });
});
