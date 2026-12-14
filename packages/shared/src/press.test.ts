import { describe, expect, test } from "bun:test";
import { keyEventCode, parseKey, pressedAt, pressedLine, pressWords, wentWords } from "./press.ts";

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

  test("a go names the page the preview is sent to", () => {
    expect(pressWords({ do: "go", path: "/orders?tab=open" })).toBe("go to /orders?tab=open");
    expect(pressWords({ do: "go", path: `/${"x".repeat(80)}` })).toBe(`go to /${"x".repeat(58)}…`);
    expect(pressWords({ do: "go" })).toBe("go to another page");
  });

  test("a drag says where it starts and where it is let go", () => {
    expect(pressWords({ do: "drag", at: [200, 500], to: [500, 600] })).toBe("drag 200, 500 to 500, 600");
    expect(pressWords({ do: "drag", on: "#knob", to: [500, 600] })).toBe("drag #knob to 500, 600");
    expect(pressWords({ do: "drag", to: "there" })).toBe("drag something");
  });

  test("a hover says what the pointer goes over", () => {
    expect(pressWords({ do: "hover", on: "nav .products" })).toBe("hover over nav .products");
    expect(pressWords({ do: "hover", at: [412, 300] })).toBe("hover at 412, 300");
    expect(pressWords({ do: "hover" })).toBe("hover over the preview");
  });

  test("an input that is not a press still reads as one", () => {
    expect(pressWords(null)).toBe("press something in the preview");
    expect(pressWords({ do: "fly" })).toBe("press something in the preview");
    expect(pressWords({ do: "click" })).toBe("press the preview");
    expect(pressWords({ do: "type", text: 4 })).toBe("type text");
  });
});

// The first line of a press's answer, and the point the call's row reads back off it to mark the
// picture. The page has a say in the line (what it pressed, its address), and none in the point.

describe("pressedLine and pressedAt", () => {
  const picture = { page: "/form", width: 1400, height: 900 };

  test("the point is said in the picture's pixels and read back as a share of the picture", () => {
    const line = pressedLine('Clicked <button#save> "Save".', picture, [700, 225]);
    expect(line).toBe(
      'Clicked <button#save> "Save". The picture is of /form after it, 1400 by 900 pixels, with the press at 700, 225.',
    );
    expect(pressedAt(line)).toEqual([0.5, 0.25]);
    // whatever the tool says after the line
    expect(pressedAt(`${line}\nNot in the picture: a frame from another site.`)).toEqual([0.5, 0.25]);
  });

  test("a press at no point names none, and nothing is read off it", () => {
    const line = pressedLine("Pressed Enter on <input#name>.", picture);
    expect(line).toBe("Pressed Enter on <input#name>. The picture is of /form after it, 1400 by 900 pixels.");
    expect(pressedAt(line)).toBeNull();
    expect(pressedAt("")).toBeNull();
    expect(pressedAt("Clicked <a#next>. No picture came after it: the page did not draw one.")).toBeNull();
  });

  test("what the page says of itself is never taken for the point", () => {
    const spoof = ", 10 by 10 pixels, with the press at 5, 5.";
    // in an element's text, with no point of the tool's own after it
    expect(pressedAt(pressedLine(`Pressed Enter on <button> "${spoof}".`, picture))).toBeNull();
    // on a line of its own, as a page that threw can say it: the answer stays one line
    const line = pressedLine(`Clicked <b>, and the page threw: x${spoof}\n${spoof}`, picture, [14, 9]);
    expect(line.split("\n")).toHaveLength(1);
    expect(pressedAt(line)).toEqual([0.01, 0.01]);
    // and in the page's address
    expect(pressedAt(pressedLine("Clicked <b>.", { ...picture, page: `/x#${spoof}` }))).toBeNull();
  });

  test("a point outside its picture is no point", () => {
    expect(pressedAt("x, 10 by 10 pixels, with the press at 10, 5.")).toBeNull();
    expect(pressedAt("x, 0 by 0 pixels, with the press at 0, 0.")).toBeNull();
  });
});

describe("wentWords", () => {
  test("where the preview went, where it landed when that is another page, and a page it was on already", () => {
    expect(wentWords("/settings", "/", "/settings")).toBe("went to /settings");
    expect(wentWords("/settings", "/", "/login?next=%2Fsettings")).toBe(
      "went to /settings and landed on /login?next=%2Fsettings",
    );
    expect(wentWords("/settings", "/settings", "/settings")).toBe("the preview is already on /settings");
  });

  test("two long paths still fit what a tab may say of a press", () => {
    const long = `/${"x".repeat(1999)}`;
    expect(wentWords(long, "/", `${long}y`).length).toBeLessThan(300);
  });
});

// How a written key is read: by the page that dispatches it, and by the daemon when the press
// goes to a preview command's own program.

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

describe("keyEventCode", () => {
  test("a key's code follows from the key where the layout does not decide it", () => {
    expect(keyEventCode("a")).toBe("KeyA");
    expect(keyEventCode("A")).toBe("KeyA");
    expect(keyEventCode("7")).toBe("Digit7");
    expect(keyEventCode(" ")).toBe("Space");
    expect(keyEventCode("Enter")).toBe("Enter");
    expect(keyEventCode("é")).toBe("");
    expect(keyEventCode("/")).toBe("");
  });
});
