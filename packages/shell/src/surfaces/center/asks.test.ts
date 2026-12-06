import { describe, expect, test } from "bun:test";
import type { PickedElement, ShellToBridgeMsg } from "@toyon/shared";
import { createAsks } from "./asks.ts";

function page() {
  const posted: Array<[string, ShellToBridgeMsg]> = [];
  const asks = createAsks((id, msg) => void posted.push([id, msg]));
  return { posted, asks };
}
const element = { selector: "#buy" } as PickedElement;

describe("what a preview's page is asked", () => {
  test("the elements under a mark come back to the ask that named them", async () => {
    const { posted, asks } = page();
    const first = asks.marked("a", [1, 2, 3, 4]);
    const second = asks.marked("a", [5, 6, 7, 8]);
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
    expect(posted).toEqual([["a", { type: "shot", id: 1, full: true, settle: false }]]);
    asks.hear({ type: "shot", id: 1, blob, warnings: ["iframe-cross-origin"] });
    expect(await shot).toEqual({ blob, warnings: ["iframe-cross-origin"] });
  });

  test("no picture is a reason, and the page's own policy is named", async () => {
    const { asks } = page();
    const refused = asks.shot("a");
    asks.hear({ type: "shot", id: 1, warnings: [], error: "policy" });
    expect(refused).rejects.toThrow("Content-Security-Policy");
    const failed = asks.shot("a");
    asks.hear({ type: "shot", id: 2, warnings: [], error: "The source image cannot be decoded." });
    expect(failed).rejects.toThrow("the page did not draw its picture");
  });

  test("anything else a page says is not an answer", () => {
    const { asks } = page();
    expect(asks.hear({ type: "hmr" })).toBe(false);
    // an answer to nothing asked is heard and dropped
    expect(asks.hear({ type: "marked", id: 9, elements: [] })).toBe(true);
  });
});
