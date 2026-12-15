import { describe, expect, test } from "bun:test";
import { Hub } from "../core/hub.ts";
import { PageErrorService, thrown } from "./errors.ts";

function setup() {
  const hub = new Hub();
  let now = 1000;
  const known = new Set(["w1"]);
  const svc = new PageErrorService({ hub, known: (id) => known.has(id), now: () => now });
  return { svc, hub, known, tick: (ms: number) => (now += ms) };
}

describe("PageErrorService", () => {
  test("what the page threw is held, and said behind the next message, until the page loads again", () => {
    const { svc } = setup();
    expect(svc.recent("w1")).toEqual([]);
    expect(svc.ambient("w1")).toBeUndefined();
    svc.report("w1", "DIG: fullWidth on a small button (src/Button.tsx:41)");
    svc.report("w1", "unhandled rejection: TypeError: x is undefined");
    expect(svc.ambient("w1")).toBe(
      "The preview has thrown since it last loaded:\n- DIG: fullWidth on a small button (src/Button.tsx:41)\n- unhandled rejection: TypeError: x is undefined",
    );
    svc.loaded("w1");
    expect(svc.recent("w1")).toEqual([]);
    expect(svc.ambient("w1")).toBeUndefined();
  });

  test("the same throw twice in a second is one; what is held stays at five", () => {
    const { svc, tick } = setup();
    svc.report("w1", "boom");
    tick(500);
    svc.report("w1", "boom");
    expect(svc.recent("w1")).toEqual(["boom"]);
    tick(5000);
    svc.report("w1", "boom");
    expect(svc.recent("w1")).toEqual(["boom", "boom"]);
    for (const n of [1, 2, 3, 4, 5, 6, 7]) {
      svc.report("w1", `error ${n}`);
      tick(2000);
    }
    expect(svc.recent("w1")).toEqual(["error 3", "error 4", "error 5", "error 6", "error 7"]);
  });

  test("an unknown worktree holds nothing, and one that goes takes what it held with it", () => {
    const { svc, hub, known } = setup();
    svc.report("w9", "boom");
    expect(svc.recent("w9")).toEqual([]);
    svc.report("w1", "boom");
    expect(svc.recent("w1")).toEqual(["boom"]);
    known.delete("w1");
    hub.emit("worktreesChanged");
    expect(svc.recent("w1")).toEqual([]);
  });

  test("what was thrown after a moment leaves out what came before, and a load leaves only the new page's", () => {
    const { svc, tick } = setup();
    svc.report("w1", "before");
    svc.report("w1", "in the same millisecond");
    const from = svc.now();
    expect(svc.since("w1", from)).toEqual([]);
    tick(100);
    svc.report("w1", "after");
    tick(10);
    svc.report("w1", "later");
    expect(svc.since("w1", from)).toEqual(["after", "later"]);
    svc.loaded("w1");
    expect(svc.since("w1", from)).toEqual([]);
    svc.report("w1", "the new page's");
    expect(svc.since("w1", from)).toEqual(["the new page's"]);
    expect(svc.since("w9", from)).toEqual([]);
  });

  test("a throw heard again within the second is still one, and counts from when it was heard again", () => {
    const { svc, tick } = setup();
    svc.report("w1", "boom");
    tick(600);
    const from = svc.now();
    tick(100);
    svc.report("w1", "boom");
    expect(svc.recent("w1")).toEqual(["boom"]);
    expect(svc.since("w1", from)).toEqual(["boom"]);
  });
});

describe("the agent's own page", () => {
  test("what it threw is held apart from the person's preview, each forgotten when its own page loads", () => {
    const { svc, tick } = setup();
    svc.report("w1", "theirs");
    const from = svc.now();
    tick(10);
    svc.report("w1", "the agent's", true);
    expect(svc.recent("w1")).toEqual(["theirs"]);
    expect(svc.recent("w1", true)).toEqual(["the agent's"]);
    expect(svc.since("w1", from)).toEqual([]);
    expect(svc.since("w1", from, true)).toEqual(["the agent's"]);
    // the paragraph behind a message is about the page the person has
    expect(svc.ambient("w1")).toBe("The preview has thrown since it last loaded:\n- theirs");
    svc.loaded("w1", true);
    expect(svc.recent("w1", true)).toEqual([]);
    expect(svc.recent("w1")).toEqual(["theirs"]);
    svc.report("w1", "again", true);
    svc.loaded("w1");
    expect(svc.recent("w1")).toEqual([]);
    expect(svc.recent("w1", true)).toEqual(["again"]);
  });

  test("a worktree that goes takes what both of its pages threw with it", () => {
    const { svc, hub, known } = setup();
    svc.report("w1", "theirs");
    svc.report("w1", "the agent's", true);
    known.delete("w1");
    hub.emit("worktreesChanged");
    known.add("w1");
    expect([...svc.recent("w1"), ...svc.recent("w1", true)]).toEqual([]);
  });
});

describe("thrown", () => {
  test("no throws add nothing, and some are lines of their own under the sentence that leads them in", () => {
    expect(thrown("The page has thrown since the press", [])).toBe("");
    expect(thrown("The page has thrown since the press", ["a (src/a.ts:1)", "b"])).toBe(
      "\nThe page has thrown since the press:\n- a (src/a.ts:1)\n- b",
    );
  });

  test("a throw is one line, and a long one is cut before where it was thrown", () => {
    expect(thrown("Thrown", ["Failed to resolve\n  import  './x'"])).toBe(
      "\nThrown:\n- Failed to resolve import './x'",
    );
    const long = thrown("Thrown", [`${"x".repeat(900)} (src/a.tsx:12)`]).slice("\nThrown:\n- ".length);
    expect(long).toHaveLength(300);
    expect(long).toStartWith("xxx");
    expect(long).toEndWith("x\u2026 (src/a.tsx:12)");
    const bare = thrown("Thrown", [`unhandled rejection: ${"y".repeat(900)}`]).slice("\nThrown:\n- ".length);
    expect(bare).toHaveLength(300);
    expect(bare).toEndWith("y\u2026");
  });
});
