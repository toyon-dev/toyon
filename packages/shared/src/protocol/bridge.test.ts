import { describe, expect, test } from "bun:test";
import { parseBridgeMsg } from "./bridge.ts";

describe("bridge messages", () => {
  test("a page's links are bounded: the page is untrusted", () => {
    const links = (list: unknown) => parseBridgeMsg({ __toyon: true, type: "links", links: list });
    expect(links([{ path: "/pricing", text: "Pricing" }])).toEqual({
      type: "links",
      links: [{ path: "/pricing", text: "Pricing" }],
    });
    expect(links(Array.from({ length: 201 }, () => ({ path: "/a", text: "" })))).toBeNull();
    expect(links([{ path: "/a", text: "x".repeat(121) }])).toBeNull();
    expect(links([{ path: `/${"x".repeat(2048)}`, text: "" }])).toBeNull();
  });

  test("a page may ask whether it is on screen, and cannot answer for the shell", () => {
    expect(parseBridgeMsg({ __toyon: true, type: "visible" })).toEqual({ type: "visible" });
    expect(parseBridgeMsg({ __toyon: true, type: "visible", on: true })).toEqual({ type: "visible" });
  });

  test("a drop carries its files, and one without them is refused", () => {
    const f = new File(["hi"], "notes.md", { type: "text/markdown" });
    expect(parseBridgeMsg({ __toyon: true, type: "drop-files", files: [f] })).toEqual({
      type: "drop-files",
      files: [f],
    });
    expect(parseBridgeMsg({ __toyon: true, type: "drop-files" })).toBeNull();
    expect(parseBridgeMsg({ __toyon: true, type: "drop-files", files: ["notes.md"] })).toBeNull();
  });

  test("a navigation may come without a title from an older bridge, and a title can arrive on its own", () => {
    expect(parseBridgeMsg({ __toyon: true, type: "navigated", url: "http://x/a" })).toEqual({
      type: "navigated",
      url: "http://x/a",
    });
    expect(parseBridgeMsg({ __toyon: true, type: "title", title: "Pricing" })).toEqual({
      type: "title",
      title: "Pricing",
    });
  });

  test("a mark's answer carries its elements as picks, bounded: the page is untrusted", () => {
    const element = {
      component: null,
      file: null,
      line: null,
      tag: "section",
      selector: "#card-a",
      classes: "card",
      text: "Card A",
      html: '<section class="card" id="card-a">Card A</section>',
      route: "/",
      element: { tag: "section", id: "card-a", classes: ["card"], text: "Card A", attrs: [] },
    };
    const marked = (elements: unknown) => parseBridgeMsg({ __toyon: true, type: "marked", id: 3, elements });
    expect(marked([element])).toMatchObject({
      type: "marked",
      id: 3,
      elements: [{ selector: "#card-a", callFile: null }],
    });
    expect(marked([])).toEqual({ type: "marked", id: 3, elements: [] });
    expect(marked(Array.from({ length: 9 }, () => element))).toBeNull();
    expect(marked([{ ...element, selector: 7 }])).toBeNull();
    expect(parseBridgeMsg({ __toyon: true, type: "marked", elements: [element] })).toBeNull();
  });

  test("a picture's answer may say how tall the page was and what it measured, and a measure shaped wrongly costs only itself", () => {
    const blob = new Blob(["png"], { type: "image/png" });
    const one = { el: "<div#a>", box: [0, 38, 1280, 662], over: [0, 94], at: [0, 0], scrolls: [false, true] };
    const shot = (measured: unknown) =>
      parseBridgeMsg({ __toyon: true, type: "shot", id: 4, blob, tall: 700, measured, warnings: [] });
    const good = { view: [1280, 700], of: [one, { found: 3 }, { unread: true }] };
    expect(shot(good)).toMatchObject({ type: "shot", id: 4, blob, tall: 700, measured: good, warnings: [] });
    // the picture is kept: the numbers are an extra, and the page is untrusted
    for (const bad of [
      { view: [1280, 700], of: [{ ...one, box: [0, 0, Number.NaN, 1] }] },
      { view: [1280, 700], of: [{ ...one, over: [0, 1e9] }] },
      { view: [1280, 700], of: Array(5).fill({ found: 0 }) },
      { view: [1280, 700], of: [{ ...one, el: "x".repeat(101) }] },
      "nonsense",
    ]) {
      const heard = shot(bad);
      expect(heard).toMatchObject({ type: "shot", id: 4, blob, tall: 700 });
      expect((heard as { measured?: unknown }).measured).toBeUndefined();
    }
  });

  test("a picture's answer is a blob with what it left out, or the reason there is none", () => {
    const blob = new Blob(["png"], { type: "image/png" });
    expect(parseBridgeMsg({ __toyon: true, type: "shot", id: 4, blob, warnings: ["iframe-cross-origin"] })).toEqual({
      type: "shot",
      id: 4,
      blob,
      warnings: ["iframe-cross-origin"],
    });
    expect(parseBridgeMsg({ __toyon: true, type: "shot", id: 4, warnings: [], error: "policy" })).toEqual({
      type: "shot",
      id: 4,
      warnings: [],
      error: "policy",
    });
    // an ask that named an element: where it stands, and the width the box is measured against
    expect(
      parseBridgeMsg({ __toyon: true, type: "shot", id: 4, blob, warnings: [], across: 1265, box: [10, 20, 30, 40] }),
    ).toEqual({ type: "shot", id: 4, blob, warnings: [], across: 1265, box: [10, 20, 30, 40] });
    expect(parseBridgeMsg({ __toyon: true, type: "shot", id: 4, blob, warnings: [], box: [10, 20, 30] })).toBeNull();
    // bounded: the page is untrusted
    expect(parseBridgeMsg({ __toyon: true, type: "shot", id: 4, blob: "png", warnings: [] })).toBeNull();
    expect(parseBridgeMsg({ __toyon: true, type: "shot", id: 4, warnings: Array(25).fill("x") })).toBeNull();
    expect(parseBridgeMsg({ __toyon: true, type: "shot", id: 4, warnings: [], error: "x".repeat(201) })).toBeNull();
  });

  test("a picture of the part on screen may say the view it shows", () => {
    const blob = new Blob(["png"], { type: "image/png" });
    const seen: [number, number, number, number, number] = [700, 450, 0, 120, 1765670000000];
    expect(parseBridgeMsg({ __toyon: true, type: "shot", id: 4, blob, warnings: [], seen })).toEqual({
      type: "shot",
      id: 4,
      blob,
      warnings: [],
      seen,
    });
    expect(parseBridgeMsg({ __toyon: true, type: "shot", id: 4, blob, warnings: [], seen: [700, 450] })).toBeNull();
  });

  test("a press's answer is one bounded sentence: what it did, or why it did nothing", () => {
    expect(
      parseBridgeMsg({ __toyon: true, type: "pressed", id: 7, did: "clicked <button#save>", at: [51, 25] }),
    ).toEqual({ type: "pressed", id: 7, did: "clicked <button#save>", at: [51, 25] });
    expect(parseBridgeMsg({ __toyon: true, type: "pressed", id: 7, refused: "it moved", moved: true })).toEqual({
      type: "pressed",
      id: 7,
      refused: "it moved",
      moved: true,
    });
    // a sentence over the bound is no answer at all, which is why the page cuts its own
    expect(parseBridgeMsg({ __toyon: true, type: "pressed", id: 7, did: "x".repeat(301) })).toBeNull();
    expect(parseBridgeMsg({ __toyon: true, type: "pressed", id: 7, did: "ok", at: [1] })).toBeNull();
  });

  test("a page asks for the real pointer at a point of its own viewport, and nowhere past it", () => {
    expect(parseBridgeMsg({ __toyon: true, type: "point", id: 7, at: [412.5, 300] })).toEqual({
      type: "point",
      id: 7,
      at: [412.5, 300],
    });
    expect(parseBridgeMsg({ __toyon: true, type: "point", id: 7, at: [-1, 300] })).toBeNull();
    expect(parseBridgeMsg({ __toyon: true, type: "point", id: 7, at: [412, 100_001] })).toBeNull();
    expect(parseBridgeMsg({ __toyon: true, type: "point", id: 7, at: [Number.NaN, 0] })).toBeNull();
    expect(parseBridgeMsg({ __toyon: true, type: "point", id: 7, at: [412] })).toBeNull();
  });
});
