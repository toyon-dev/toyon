import { describe, expect, test } from "bun:test";
import { clip, dragMoves, moved, optionFor, parseKey } from "./press.ts";

// The parts of a press that need no page: how a written key is read, which option a typed word
// lands on, when a view has moved, and how long a sentence may be. What the events do in a real
// browser is checked by driving one.

const NONE = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };

describe("parseKey", () => {
  test("a named key is spelled as the event spells it, whatever the case", () => {
    expect(parseKey("Enter")).toEqual({ key: "Enter", mods: NONE });
    expect(parseKey("escape")).toEqual({ key: "Escape", mods: NONE });
    expect(parseKey("Esc")).toEqual({ key: "Escape", mods: NONE });
    expect(parseKey("Space")).toEqual({ key: " ", mods: NONE });
    expect(parseKey("left")).toEqual({ key: "ArrowLeft", mods: NONE });
    expect(parseKey("F5")).toEqual({ key: "F5", mods: NONE });
  });

  test("modifiers join with a plus, under the names people write", () => {
    expect(parseKey("Shift+Tab")).toEqual({ key: "Tab", mods: { ...NONE, shiftKey: true } });
    expect(parseKey("Control+k")).toEqual({ key: "k", mods: { ...NONE, ctrlKey: true } });
    expect(parseKey("cmd+option+k")).toEqual({ key: "k", mods: { ...NONE, metaKey: true, altKey: true } });
  });

  test("one character is itself, and a shifted letter is its capital", () => {
    expect(parseKey("a")).toEqual({ key: "a", mods: NONE });
    expect(parseKey("Shift+a")).toEqual({ key: "A", mods: { ...NONE, shiftKey: true } });
    expect(parseKey("é")).toEqual({ key: "é", mods: NONE });
  });

  test("the plus key is a key", () => {
    expect(parseKey("+")).toEqual({ key: "+", mods: NONE });
    expect(parseKey("Shift++")).toEqual({ key: "+", mods: { ...NONE, shiftKey: true } });
  });

  test("what is no key or no modifier is refused in a sentence", () => {
    expect(parseKey("Hyper+k")).toBe('"Hyper" is not a modifier: Shift, Control, Alt or Meta.');
    expect(parseKey("hello there")).toContain("is not a key");
    expect(parseKey("")).toContain("is not a key");
  });
});

describe("optionFor", () => {
  const options = [
    { label: "pick", value: "" },
    { label: "Germany", value: "de" },
    { label: "  United   States ", value: "us" },
  ];

  test("an option is found by its label or its value, then by how its label starts", () => {
    expect(optionFor(options, "Germany")?.value).toBe("de");
    expect(optionFor(options, "germany ")?.value).toBe("de");
    expect(optionFor(options, "US")?.value).toBe("us");
    expect(optionFor(options, "united states")?.value).toBe("us");
    expect(optionFor(options, "Unit")?.value).toBe("us");
  });

  test("a word no option answers to finds none, and so does no word", () => {
    expect(optionFor(options, "France")).toBeNull();
    expect(optionFor(options, "  ")).toBeNull();
  });
});

describe("moved", () => {
  test("the same view has not moved, with a pixel of slack on what is rounded", () => {
    expect(moved([900, 700, 0, 120, 1000], [900, 700, 0, 120, 1000])).toBe(false);
    expect(moved([900, 700, 0, 120, 1000], [900, 700, 0, 121, 1000])).toBe(false);
  });

  test("a scroll, a resize, or another document under the same view is a move", () => {
    expect(moved([900, 700, 0, 120, 1000], [900, 700, 0, 200, 1000])).toBe(true);
    expect(moved([900, 700, 0, 120, 1000], [880, 700, 0, 120, 1000])).toBe(true);
    expect(moved([900, 700, 0, 120, 1000], [900, 700, 0, 120, 2000])).toBe(true);
  });
});

describe("dragMoves", () => {
  test("a drag is carried in moves 12 pixels apart, one at least and 40 at most", () => {
    expect(dragMoves(0, 0)).toBe(1);
    expect(dragMoves(5, 0)).toBe(1);
    expect(dragMoves(120, 0)).toBe(10);
    expect(dragMoves(30, 40)).toBe(5);
    expect(dragMoves(-300, 400)).toBe(40);
    expect(dragMoves(2000, 0)).toBe(40);
  });
});

describe("clip", () => {
  test("a sentence is held to what the shell lets through", () => {
    expect(clip("short")).toBe("short");
    expect(clip("x".repeat(400))).toHaveLength(300);
    expect(clip("x".repeat(400)).endsWith("…")).toBe(true);
  });
});
