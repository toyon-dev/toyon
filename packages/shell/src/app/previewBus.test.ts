import { afterEach, describe, expect, test } from "bun:test";
import type { ShellToBridgeMsg } from "@toyon/shared";
import type { Action } from "../state/store.ts";
import { previewBus, toggleMark, togglePick } from "./previewBus.ts";

const idle = previewBus.post;
afterEach(() => {
  previewBus.post = idle;
});

function recorder() {
  const posted: ShellToBridgeMsg[] = [];
  const acts: Action[] = [];
  previewBus.post = (_id, msg) => {
    posted.push(msg);
  };
  return { posted, acts, dispatch: (a: Action) => void acts.push(a) };
}

describe("togglePick", () => {
  test("from rest a chord arms its own verb", () => {
    const r = recorder();
    togglePick("a", false, r.dispatch, "code");
    expect(r.posted).toEqual([{ type: "pick-start", verb: "code" }]);
    expect(r.acts).toEqual([{ a: "set-picking", v: "code" }]);
  });
  test("the verb already armed disarms", () => {
    const r = recorder();
    togglePick("a", "chat", r.dispatch, "chat");
    expect(r.posted).toEqual([{ type: "pick-cancel" }]);
    expect(r.acts).toEqual([{ a: "set-picking", v: false }]);
  });
  // ⌘I pressed while ⌘E's picker is up: the bridge trades the verb in place rather than the shell
  // cancelling and re-arming, which would drop the box under a pointer that has not moved
  test("the other verb swaps in place", () => {
    const r = recorder();
    togglePick("a", "chat", r.dispatch, "code");
    expect(r.posted).toEqual([{ type: "pick-start", verb: "code" }]);
    expect(r.acts).toEqual([{ a: "set-picking", v: "code" }]);
  });
});

describe("toggleMark", () => {
  test("from rest the button arms it, and the page is told nothing: the mark is made over the frame", () => {
    const r = recorder();
    toggleMark("a", false, false, r.dispatch);
    expect(r.posted).toEqual([]);
    expect(r.acts).toEqual([{ a: "set-marking", v: "armed" }]);
  });
  test("up, it comes down, however it came up", () => {
    for (const mode of ["armed", "held", "taking"] as const) {
      const r = recorder();
      toggleMark("a", false, mode, r.dispatch);
      expect(r.acts).toEqual([{ a: "set-marking", v: false }]);
    }
  });
  test("an armed picker is called off in the page first", () => {
    const r = recorder();
    toggleMark("a", "chat", false, r.dispatch);
    expect(r.posted).toEqual([{ type: "pick-cancel" }]);
    expect(r.acts).toEqual([{ a: "set-marking", v: "armed" }]);
  });
});
