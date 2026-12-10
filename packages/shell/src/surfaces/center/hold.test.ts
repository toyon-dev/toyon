import { describe, expect, test } from "bun:test";
import { createHolds, NOT_LOADED, NOT_RUNNING } from "./hold.ts";

// A frame held for a picture: what the centre is asked to keep laid out, for how long, and what a
// tab with no page to hold says.

function centre(o: { refuse?: () => string | null; waitMs?: number } = {}) {
  const put: Array<string | null> = [];
  const holds = createHolds({ refuse: o.refuse ?? (() => null), put: (id) => put.push(id), waitMs: o.waitMs });
  return { holds, put };
}

/** let the turn a hold waits on come round */
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("a frame held for a picture", () => {
  test("the frame is held from the ask until the drawing is done, and the drawing waits for its page", async () => {
    const { holds, put } = centre();
    const steps: string[] = [];
    const held = holds.hold("w1", async () => {
      steps.push(`drawn with ${put.at(-1)} held`);
      return "picture";
    });
    await tick();
    expect(put).toEqual(["w1"]);
    expect(steps).toEqual([]);
    // another frame's page loading is not this one's
    holds.ready("w2");
    await tick();
    expect(steps).toEqual([]);
    holds.ready("w1");
    expect(await held).toBe("picture");
    expect(steps).toEqual(["drawn with w1 held"]);
    expect(put).toEqual(["w1", null]);
  });

  test("a tab with no page of it holds nothing and gives the reason", async () => {
    const { holds, put } = centre({ refuse: () => NOT_RUNNING });
    await expect(holds.hold("w1", async () => "picture")).rejects.toThrow(NOT_RUNNING);
    expect(put).toEqual([]);
  });

  test("a page that never loads is given up, and the frame let go", async () => {
    const { holds, put } = centre({ waitMs: 5 });
    await expect(holds.hold("w1", async () => "picture")).rejects.toThrow(NOT_LOADED);
    expect(put).toEqual(["w1", null]);
  });

  test("a drawing that fails lets the frame go and passes its reason on", async () => {
    const { holds, put } = centre();
    const held = holds.hold("w1", async () => {
      throw new Error("the page did not draw its picture");
    });
    await tick();
    holds.ready("w1");
    await expect(held).rejects.toThrow("the page did not draw its picture");
    expect(put).toEqual(["w1", null]);
  });

  test("one frame at a time: a second picture waits for the first to be let go", async () => {
    const { holds, put } = centre();
    const first = holds.hold("w1", async () => 1);
    const second = holds.hold("w2", async () => 2);
    await tick();
    expect(put).toEqual(["w1"]);
    holds.ready("w2");
    holds.ready("w1");
    expect(await first).toBe(1);
    await tick();
    expect(put).toEqual(["w1", null, "w2"]);
    holds.ready("w2");
    expect(await second).toBe(2);
    expect(put).toEqual(["w1", null, "w2", null]);
  });
});
