import { describe, expect, test } from "bun:test";
import { pressWords } from "./press.ts";

// A press's one line: what the person reads on the call's row, and on the card ask mode puts in
// front of it, so it has to say what would be pressed from an input of any shape.

describe("pressWords", () => {
  test("a click names its target, by selector or by point, and how it differs from a plain one", () => {
    expect(pressWords({ do: "click", on: "button[type=submit]" })).toBe("press button[type=submit]");
    expect(pressWords({ do: "click", at: [412, 300] })).toBe("press at 412, 300");
    expect(pressWords({ do: "click", on: "#row", count: 2 })).toBe("press #row twice");
    expect(pressWords({ do: "click", on: "#row", button: "right" })).toBe("press #row with the right button");
  });

  test("typed text is quoted and cut, with the field it goes into", () => {
    expect(pressWords({ do: "type", text: "Ada", on: "#name" })).toBe('type "Ada" into #name');
    expect(pressWords({ do: "type", text: "Ada", at: [10, 20] })).toBe('type "Ada" at 10, 20');
    expect(pressWords({ do: "type", text: "Ada" })).toBe('type "Ada"');
    expect(pressWords({ do: "type", text: "x".repeat(80) })).toBe(`type "${"x".repeat(39)}…"`);
  });

  test("a key is pressed, or held for a time", () => {
    expect(pressWords({ do: "key", key: "Enter" })).toBe("press Enter");
    expect(pressWords({ do: "key", key: "ArrowRight", hold: 400 })).toBe("hold ArrowRight for 400 ms");
  });

  test("a scroll says how far, and of what when it names a box", () => {
    expect(pressWords({ do: "scroll", by: [0, 300] })).toBe("scroll by 0, 300");
    expect(pressWords({ do: "scroll", on: "#list", by: [0, 300] })).toBe("scroll #list by 0, 300");
  });

  test("an input that is not a press still reads as one", () => {
    expect(pressWords(null)).toBe("press something in the preview");
    expect(pressWords({ do: "fly" })).toBe("press something in the preview");
    expect(pressWords({ do: "click" })).toBe("press the preview");
    expect(pressWords({ do: "type", text: 4 })).toBe("type text");
  });
});
