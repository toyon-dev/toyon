import { describe, expect, test } from "bun:test";
import { type DebuggerPort, Pointer, readPoint } from "./pointer.ts";

// The app's real pointer. What matters is what it can never do: send anything but a move, send
// it to the window's own page, or send it for a message that is not exactly a point.

describe("readPoint", () => {
  test("takes a worktree and a point of its viewport", () => {
    expect(readPoint({ frame: "759040cbf1", at: [412.5, 300] })).toEqual({ frame: "759040cbf1", at: [412.5, 300] });
    // nothing else that came with it is kept
    expect(readPoint({ frame: "759040cbf1", at: [1, 2], type: "mousePressed" })).toEqual({
      frame: "759040cbf1",
      at: [1, 2],
    });
  });

  test("takes the name of an agent's own page, which is a frame of its own", () => {
    expect(readPoint({ frame: "agent:3", at: [10, 20] })).toEqual({ frame: "agent:3", at: [10, 20] });
  });

  test("refuses a frame name that could be more than a name, and a point that is not one", () => {
    const more = ["agent:", "agent:x", "agent:1 2", 'agent:1"]', "agent:1234567890", "fresh:1", "x:1"];
    for (const frame of ['a"] , body, [x="', "abc", "A1B2C3", "w1 w2", "", 7, null, "x".repeat(41), ...more]) {
      expect(readPoint({ frame, at: [1, 2] })).toBeNull();
    }
    for (const at of [[1], [1, 2, 3], [-1, 2], [1, 100_001], [Number.NaN, 2], [Infinity, 2], ["1", 2], "1,2", null]) {
      expect(readPoint({ frame: "759040cbf1", at })).toBeNull();
    }
    for (const raw of [null, undefined, "point", 4, []]) expect(readPoint(raw)).toBeNull();
  });
});

/** a window with one preview frame that is a page of its own, and one that is not */
function window(o: { attach?: () => void; fail?: string } = {}) {
  const sent: Array<[method: string, params: Record<string, unknown> | undefined, session: string | undefined]> = [];
  const log: string[] = [];
  let message: (method: string, params: Record<string, unknown>) => void = () => {};
  let detached: () => void = () => {};
  const port: DebuggerPort = {
    attach: () => {
      o.attach?.();
      log.push("attach");
    },
    detach: () => void log.push("detach"),
    send: async (method, params, session) => {
      sent.push([method, params, session]);
      if (method === o.fail) throw new Error("gone");
      if (method === "Target.setAutoAttach") {
        message("Target.attachedToTarget", { sessionId: "S-own", targetInfo: { targetId: "F-own", type: "iframe" } });
        return {};
      }
      if (method === "Runtime.evaluate") {
        const frame = /data-frame="([^"]+)"/.exec(String(params?.expression))?.[1];
        return frame === "own1" || frame === "same1" ? { result: { objectId: `node-${frame}` } } : { result: {} };
      }
      if (method === "DOM.describeNode") {
        return { node: { frameId: params?.objectId === "node-own1" ? "F-own" : "F-same" } };
      }
      return {};
    },
    onMessage: (hear) => {
      message = hear;
    },
    onDetach: (hear) => {
      detached = hear;
    },
  };
  return {
    port,
    sent,
    log,
    message: (m: string, p: Record<string, unknown>) => message(m, p),
    detached: () => detached(),
  };
}

const moves = (sent: ReturnType<typeof window>["sent"]) => sent.filter(([method]) => method.startsWith("Input."));

describe("Pointer", () => {
  test("a move goes to the preview's own page, at the point, and is a move and nothing else", async () => {
    const w = window();
    const pointer = new Pointer(w.port, 1000, 0);
    expect(await pointer.move({ frame: "own1", at: [80, 40] })).toBe(true);
    expect(moves(w.sent)).toEqual([
      [
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", x: 80, y: 40, button: "none", buttons: 0, pointerType: "mouse" },
        "S-own",
      ],
    ]);
    expect(w.sent.map(([method]) => method)).toEqual([
      "Target.setAutoAttach",
      "Runtime.evaluate",
      "DOM.describeNode",
      "Input.dispatchMouseEvent",
    ]);
  });

  test("nothing is sent for a frame that is no page of its own, or that is not there: never to the window", async () => {
    const w = window();
    const pointer = new Pointer(w.port, 1000, 0);
    expect(await pointer.move({ frame: "same1", at: [80, 40] })).toBe(false);
    expect(await pointer.move({ frame: "gone1", at: [80, 40] })).toBe(false);
    expect(moves(w.sent)).toEqual([]);
  });

  test("a window that cannot be attached to, or goes away under the move, is a no", async () => {
    const taken = window({
      attach: () => {
        throw new Error("Another debugger is already attached");
      },
    });
    expect(await new Pointer(taken.port, 1000, 0).move({ frame: "own1", at: [1, 1] })).toBe(false);
    expect(taken.sent).toEqual([]);
    const gone = window({ fail: "Input.dispatchMouseEvent" });
    expect(await new Pointer(gone.port, 1000, 0).move({ frame: "own1", at: [1, 1] })).toBe(false);
  });

  test("a run of moves attaches once, and the debugger is let go once they stop", async () => {
    const w = window();
    const pointer = new Pointer(w.port, 30, 0);
    await pointer.move({ frame: "own1", at: [1, 1] });
    await pointer.move({ frame: "own1", at: [2, 2] });
    expect(w.log).toEqual(["attach"]);
    await Bun.sleep(80);
    expect(w.log).toEqual(["attach", "detach"]);
    // and the next move attaches again
    expect(await pointer.move({ frame: "own1", at: [3, 3] })).toBe(true);
    expect(w.log).toEqual(["attach", "detach", "attach"]);
  });

  test("a debugger taken away is attached again by the next move, and a frame that left has no session", async () => {
    const w = window();
    const pointer = new Pointer(w.port, 1000, 0);
    await pointer.move({ frame: "own1", at: [1, 1] });
    w.detached();
    expect(await pointer.move({ frame: "own1", at: [2, 2] })).toBe(true);
    expect(w.log).toEqual(["attach", "attach"]);
    w.message("Target.detachedFromTarget", { sessionId: "S-own" });
    expect(await pointer.move({ frame: "own1", at: [3, 3] })).toBe(false);
    expect(moves(w.sent)).toHaveLength(2);
  });
});
