import { describe, expect, test } from "bun:test";
import type { PickedElement, ShellToBridgeMsg } from "@toyon/shared";
import { createAsks, PressMissed } from "./asks.ts";

function page(frame?: HTMLElement) {
  const posted: Array<[string, ShellToBridgeMsg]> = [];
  const asks = createAsks(
    (id, msg) => void posted.push([id, msg]),
    () => frame,
  );
  return { posted, asks };
}
const element = { selector: "#buy" } as PickedElement;
const frameAt = () => ({ style: { width: "", maxWidth: "" } }) as unknown as HTMLElement;
/** an ask is posted at its turn, a tick after it is made */
const turn = () => Bun.sleep(0);

describe("what a preview's page is asked", () => {
  test("the elements under a mark come back to the ask that named them", async () => {
    const { posted, asks } = page();
    const first = asks.marked("a", [1, 2, 3, 4]);
    const second = asks.marked("a", [5, 6, 7, 8]);
    await turn();
    expect(posted).toEqual([
      ["a", { type: "mark", id: 1, box: [1, 2, 3, 4] }],
      ["a", { type: "mark", id: 2, box: [5, 6, 7, 8] }],
    ]);
    expect(asks.hear({ type: "marked", id: 2, elements: [element] })).toBe(true);
    expect(asks.hear({ type: "marked", id: 1, elements: [] })).toBe(true);
    expect(await second).toEqual([element]);
    expect(await first).toEqual([]);
  });

  test("a page that says nothing under a mark has none, rather than no answer", async () => {
    const { asks } = page();
    expect(await asks.marked("a", [0, 0, 1, 1])).toEqual([]);
  });

  test("a picture comes back with what it left out", async () => {
    const { posted, asks } = page();
    const blob = new Blob(["png"]);
    const shot = asks.shot("a", { full: true });
    await turn();
    expect(posted).toEqual([["a", { type: "shot", id: 1, full: true, settle: false }]]);
    asks.hear({ type: "shot", id: 1, blob, wide: 980, warnings: ["iframe-cross-origin"] });
    expect(await shot).toEqual({ blob, warnings: ["iframe-cross-origin"] });
  });

  test("a picture asked with an element says where it stands, and how wide the picture it stands in is", async () => {
    const { posted, asks } = page();
    const blob = new Blob(["png"]);
    const shot = asks.shot("a", { outline: "#buy" });
    await turn();
    expect(posted).toEqual([["a", { type: "shot", id: 1, full: false, settle: false, outline: "#buy" }]]);
    asks.hear({ type: "shot", id: 1, blob, wide: 1280, across: 1265, box: [10, 20, 30, 40], warnings: [] });
    expect(await shot).toEqual({ blob, warnings: [], across: 1265, box: [10, 20, 30, 40] });
    // an element the page could not tell from another has no box, and the width is still said
    const vague = asks.shot("a", { outline: "li" });
    await turn();
    asks.hear({ type: "shot", id: 2, blob, across: 1265, warnings: [] });
    expect(await vague).toEqual({ blob, warnings: [], across: 1265 });
  });

  test("no picture is a reason, and the page's own policy is named", async () => {
    const { asks } = page();
    const refused = asks.shot("a");
    await turn();
    asks.hear({ type: "shot", id: 1, warnings: [], error: "policy" });
    expect(refused).rejects.toThrow("Content-Security-Policy");
    await refused.catch(() => {});
    const failed = asks.shot("a");
    await turn();
    asks.hear({ type: "shot", id: 2, warnings: [], error: "The source image cannot be decoded." });
    expect(failed).rejects.toThrow("the page did not draw its picture");
  });

  test("anything else a page says is not an answer", () => {
    const { asks } = page();
    expect(asks.hear({ type: "hmr" })).toBe(false);
    // an answer to nothing asked is heard and dropped
    expect(asks.hear({ type: "marked", id: 9, elements: [] })).toBe(true);
  });

  test("a picture at a width holds the frame that wide while the page draws, and puts it back", async () => {
    const frame = frameAt();
    const { posted, asks } = page(frame);
    const blob = new Blob(["png"]);
    const narrow = asks.shot("a", { width: 390 });
    const wider = asks.shot("a", { width: 1280 });
    await turn();
    // one frame is one width at a time: the second waits its turn
    expect(posted.map(([, m]) => m)).toEqual([{ type: "shot", id: 1, full: false, settle: false, width: 390 }]);
    expect(frame.style).toEqual({ width: "390px", maxWidth: "none" } as never);
    asks.hear({ type: "shot", id: 1, blob, wide: 390, warnings: [] });
    await narrow;
    await turn();
    expect(posted[1]?.[1]).toEqual({ type: "shot", id: 2, full: false, settle: false, width: 1280 });
    expect(frame.style.width).toBe("1280px");
    asks.hear({ type: "shot", id: 2, warnings: [], error: "nope" });
    expect(wider).rejects.toThrow("the page did not draw its picture");
    await wider.catch(() => {});
    expect(frame.style).toEqual({ width: "", maxWidth: "" } as never);
  });

  test("a plain picture and a mark wait behind a held width, so neither is of a layout nobody is looking at", async () => {
    const frame = frameAt();
    const { posted, asks } = page(frame);
    const blob = new Blob(["png"]);
    const sized = asks.shot("a", { width: 390 });
    const under = asks.marked("a", [0, 0, 10, 10]);
    const plain = asks.shot("a");
    await turn();
    expect(posted).toHaveLength(1);
    asks.hear({ type: "shot", id: 1, blob, wide: 390, warnings: [] });
    await sized;
    await turn();
    // the frame is its own width again before either is asked
    expect(frame.style.width).toBe("");
    expect(posted.slice(1).map(([, m]) => m)).toEqual([
      { type: "mark", id: 2, box: [0, 0, 10, 10] },
      { type: "shot", id: 3, full: false, settle: false },
    ]);
    asks.hear({ type: "marked", id: 2, elements: [element] });
    asks.hear({ type: "shot", id: 3, blob, wide: 980, warnings: [] });
    expect(await under).toEqual([element]);
    expect(await plain).toEqual({ blob, warnings: [] });
  });

  test("a page that drew at another width than it was asked is no picture of that width", async () => {
    const frame = frameAt();
    const { asks } = page(frame);
    const shot = asks.shot("a", { width: 390 });
    await turn();
    asks.hear({ type: "shot", id: 1, blob: new Blob(["png"]), wide: 980, warnings: [] });
    expect(shot).rejects.toThrow("the preview did not become 390 wide");
    await shot.catch(() => {});
    expect(frame.style.width).toBe("");
  });

  test("with no frame on screen there is no page to draw at a width, and it is said at once", async () => {
    const { posted, asks } = page();
    expect(asks.shot("a", { width: 390 })).rejects.toThrow("the preview is not on screen");
    await turn();
    expect(posted).toEqual([]);
  });

  test("a picture of the part on screen says the view it showed, unless the frame was held at a width for it", async () => {
    const { asks } = page(frameAt());
    const blob = new Blob(["png"]);
    const seen: [number, number, number, number, number] = [700, 450, 0, 120, 1765670000000];
    const plain = asks.shot("a");
    await turn();
    asks.hear({ type: "shot", id: 1, blob, across: 700, seen, warnings: [] });
    expect(await plain).toEqual({ blob, warnings: [], across: 700, seen });
    // at a width the page was laid out for the picture alone: no point read off it lands
    const wide = asks.shot("a", { width: 390 });
    await turn();
    asks.hear({ type: "shot", id: 2, blob, wide: 390, across: 390, seen: [390, 450, 0, 0, 1], warnings: [] });
    expect(await wide).toEqual({ blob, warnings: [], across: 390 });
  });

  test("a press is posted once and settles with what the page said of it", async () => {
    const { posted, asks } = page();
    const seen: [number, number, number, number, number] = [700, 450, 0, 120, 1765670000000];
    const pressed = asks.press("a", { do: "click", at: [412, 300] }, seen);
    await turn();
    expect(posted).toEqual([["a", { type: "press", id: 1, act: { do: "click", at: [412, 300] }, seen }]]);
    expect(asks.hear({ type: "pressed", id: 1, did: "clicked <canvas#game>", at: [412, 300] })).toBe(true);
    expect(await pressed).toEqual({ did: "clicked <canvas#game>", at: [412, 300] });
    // the page's no is an answer too
    const refused = asks.press("a", { do: "click", on: "#send" });
    await turn();
    asks.hear({ type: "pressed", id: 2, refused: "<button#send> is disabled." });
    expect(await refused).toEqual({ refused: "<button#send> is disabled." });
  });

  test("a press waits its turn behind a picture at a width, since the frame is another layout until then", async () => {
    const { posted, asks } = page(frameAt());
    const blob = new Blob(["png"]);
    const shot = asks.shot("a", { width: 390 });
    const pressed = asks.press("a", { do: "key", key: "Enter" });
    await turn();
    expect(posted.map(([, m]) => m.type)).toEqual(["shot"]);
    asks.hear({ type: "shot", id: 1, blob, wide: 390, warnings: [] });
    await shot;
    await turn();
    expect(posted.map(([, m]) => m.type)).toEqual(["shot", "press"]);
    asks.hear({ type: "pressed", id: 2, did: "pressed Enter on <body>" });
    await pressed;
  });

  test("each frame takes its own turns: an agent's press waits on nothing asked of the person's page", async () => {
    const { posted, asks } = page(frameAt());
    // the person's page is held at a width for a picture, which can take seconds
    const sized = asks.shot("w1", { width: 390 });
    const queued = asks.shot("w1");
    const pressed = asks.press("agent:1", { do: "key", key: "Enter" });
    await turn();
    expect(posted.map(([id, m]) => `${id} ${m.type}`)).toEqual(["w1 shot", "agent:1 press"]);
    asks.hear({ type: "pressed", id: 2, did: "pressed Enter on <body>" });
    expect(await pressed).toEqual({ did: "pressed Enter on <body>" });
    asks.hear({ type: "shot", id: 1, blob: new Blob(["png"]), wide: 390, warnings: [] });
    await sized;
    await turn();
    asks.hear({ type: "shot", id: 3, blob: new Blob(["png"]), wide: 980, warnings: [] });
    await queued;
  });

  test("a page that loads again is asked for the picture again, and never for the press", async () => {
    const { posted, asks } = page();
    const blob = new Blob(["png"]);
    // a press that sent the page elsewhere: its picture was asked of the page that left
    const shot = asks.shot("a", { settle: true });
    await turn();
    asks.loaded("b");
    expect(posted).toHaveLength(1);
    asks.loaded("a");
    expect(posted).toEqual([
      ["a", { type: "shot", id: 1, full: false, settle: true }],
      ["a", { type: "shot", id: 1, full: false, settle: true }],
    ]);
    asks.hear({ type: "shot", id: 1, blob, warnings: [] });
    expect((await shot).blob).toBe(blob);
    // a press in flight when the page loads again may have landed before it left: it is not sent
    // to the new page, and nobody is told it did nothing
    const pressed = asks.press("a", { do: "click", on: "#save" });
    await turn();
    asks.loaded("a");
    expect(posted.filter(([, m]) => m.type === "press")).toHaveLength(1);
    const missed = await pressed.catch((e) => e);
    expect(missed).toBeInstanceOf(PressMissed);
    expect(missed.why).toBe("unknown");
  });
});

describe("a tab with a real pointer", () => {
  function app(point: (id: string, at: [number, number]) => Promise<boolean>) {
    const posted: Array<[string, ShellToBridgeMsg]> = [];
    const asks = createAsks(
      (id, msg) => void posted.push([id, msg]),
      () => undefined,
      point,
    );
    return { posted, asks };
  }

  test("tells the page it has one, and puts it where the page asks, once", async () => {
    const moves: Array<[string, [number, number]]> = [];
    const { posted, asks } = app(async (id, at) => {
      moves.push([id, at]);
      return true;
    });
    const pressed = asks.press("a", { do: "hover", on: "#menu" });
    await turn();
    expect(posted).toEqual([["a", { type: "press", id: 1, act: { do: "hover", on: "#menu" }, real: true }]]);
    expect(asks.hear({ type: "point", id: 1, at: [80, 40] })).toBe(true);
    // a page that asks again has had its one move
    expect(asks.hear({ type: "point", id: 1, at: [5, 5] })).toBe(true);
    await turn();
    expect(moves).toEqual([["a", [80, 40]]]);
    expect(posted.slice(1)).toEqual([["a", { type: "press", id: 1, pointed: true }]]);
    asks.hear({ type: "pressed", id: 1, did: "moved the pointer onto <a#menu>", at: [80, 40] });
    expect(await pressed).toEqual({ did: "moved the pointer onto <a#menu>", at: [80, 40] });
  });

  test("moves it for no press it is not waiting on", async () => {
    const moves: string[] = [];
    const { posted, asks } = app(async (id) => {
      moves.push(id);
      return true;
    });
    // no press was posted under this id, and one that is answered is over
    asks.hear({ type: "point", id: 9, at: [1, 1] });
    const pressed = asks.press("a", { do: "click", on: "#save" });
    await turn();
    // another preview's page naming this press moves nothing in this one
    asks.hear({ type: "point", id: 1, at: [1, 1] }, "b");
    await turn();
    asks.hear({ type: "pressed", id: 1, did: "clicked <button#save>" });
    await pressed;
    asks.hear({ type: "point", id: 1, at: [1, 1] });
    await turn();
    expect(moves).toEqual([]);
    expect(posted).toHaveLength(1);
  });

  test("says the pointer is not there when the app could not put it", async () => {
    const { posted, asks } = app(async () => {
      throw new Error("no such frame");
    });
    void asks.press("a", { do: "click", on: "#save" }).catch(() => {});
    await turn();
    asks.hear({ type: "point", id: 1, at: [80, 40] });
    await turn();
    expect(posted[1]).toEqual(["a", { type: "press", id: 1, pointed: false }]);
  });

  test("a tab without one tells no page it has, and answers no page that asks", async () => {
    const { posted, asks } = page();
    void asks.press("a", { do: "click", on: "#save" }).catch(() => {});
    await turn();
    expect(posted).toEqual([["a", { type: "press", id: 1, act: { do: "click", on: "#save" } }]]);
    expect(asks.hear({ type: "point", id: 1, at: [80, 40] })).toBe(true);
    await turn();
    expect(posted).toHaveLength(1);
  });
});
