import { describe, expect, test } from "bun:test";
import {
  DEFAULT_MERGE_METHOD,
  describeLand,
  landedNow,
  landPolicy,
  landWord,
  MERGE_METHODS,
  methodToWrite,
  movedPastLand,
  notLandedWhy,
  prPending,
  prStanding,
  prTaken,
  standingOf,
} from "./land.ts";

// The one rule every landing path shares: a row is landed when the base has its work, read
// from the recorded landings and the tree, never from an ahead count alone.

const land = { base: "b0", tip: "t1", at: 1, subjects: [] };
const merged = { number: 7, url: "u", state: "merged" as const, at: 2 };

describe("landedNow", () => {
  test.each([
    ["never landed, level with the base", {}, { head: "x", ahead: 0 }, false],
    ["restarted from the base after a land", { lands: [land] }, { head: "b1", ahead: 0 }, true],
    [
      "an adopted branch sitting on its landed tip, ahead by hashes only",
      { lands: [land] },
      { head: "t1", ahead: 3 },
      true,
    ],
    [
      "an edit since does not unland the row: the work is on the base, and the edit is new work or a discard",
      { lands: [land] },
      { head: "t1", ahead: 3 },
      true,
    ],
    ["a commit past the landed tip", { lands: [land] }, { head: "t2", ahead: 1 }, false],
    [
      "the latest landing decides, not an earlier one",
      { lands: [{ ...land, tip: "old" }, land] },
      { head: "t1", ahead: 3 },
      true,
    ],
  ])("%s", (_name, wt, facts, want) => {
    expect(landedNow(wt, facts)).toBe(want);
  });
});

describe("notLandedWhy", () => {
  const level = { head: "b1", ahead: 0 };
  test("nothing to say on a landed row", () => {
    expect(notLandedWhy({ lands: [land] }, level, "origin/main")).toBeUndefined();
  });
  test("a landing that never went on the record", () => {
    expect(notLandedWhy({}, level, "origin/main")).toBe("no landing went on the record");
  });
  test("a commit that moved HEAD past the landed tip while it landed", () => {
    expect(notLandedWhy({ lands: [land] }, { head: "t9", ahead: 2 }, "origin/main")).toBe(
      "the branch holds 2 commits origin/main lacks",
    );
    expect(notLandedWhy({ lands: [land] }, { head: "t9", ahead: 1 }, "origin/main")).toBe(
      "the branch holds a commit origin/main lacks",
    );
  });
});

describe("movedPastLand", () => {
  test("new commits over the landed tip, and only those, move the row past its landing", () => {
    expect(movedPastLand({ lands: [land] }, { head: "t2", ahead: 1 })).toBe(true);
    expect(movedPastLand({ lands: [land] }, { head: "t1", ahead: 3 })).toBe(false);
    expect(movedPastLand({ lands: [land] }, { head: "b1", ahead: 0 })).toBe(false);
    expect(movedPastLand({}, { head: "t2", ahead: 1 })).toBe(false);
  });
});

describe("landWord", () => {
  test("land on every route; create pr only for the press that creates one", () => {
    const open = { ...merged, state: "open" as const };
    expect(landWord({ land: "merge" }, {})).toBe("land");
    expect(landWord({ land: "push" }, {})).toBe("land");
    expect(landWord({ land: "pr" }, {})).toBe("create pr");
    expect(landWord({ land: "pr" }, { pr: { ...merged, state: "closed" } })).toBe("create pr");
    expect(landWord({ land: "pr" }, { pr: open })).toBe("land");
    expect(landWord({ land: "pr" }, { pr: merged })).toBe("land");
  });

  test("where the repo's own command lands the PR as it opens, the press that creates one lands", () => {
    const policy = { land: "pr" as const, mergeWith: "gh pr merge --admin" };
    expect(landWord(policy, {})).toBe("land");
    expect(landWord(policy, { pr: { ...merged, state: "closed" } })).toBe("land");
    expect(landWord(policy, { pr: { ...merged, state: "open" } })).toBe("land");
  });

  test("a merged PR left behind by new work is history: the next press creates a new one", () => {
    const taken = { pr: merged, lands: [{ ...land, pr: 7 }] };
    expect(landWord({ land: "pr" }, { ...taken, landed: true })).toBe("land");
    expect(landWord({ land: "pr" }, taken)).toBe("create pr");
    expect(landWord({ land: "merge" }, taken)).toBe("land");
  });

  test("uncommitted files over a landed row: the merged PR is history and the press creates one", () => {
    // the daemon's landed mark holds through a dirty tree; the shell reads the row through
    // standingOf, so the word says what the press does on every surface
    const row = { pr: merged, lands: [{ ...land, pr: 7 }], landed: true };
    expect(landWord({ land: "pr" }, standingOf(row, 0))).toBe("land");
    expect(landWord({ land: "pr" }, standingOf(row, undefined))).toBe("land");
    expect(landWord({ land: "pr" }, standingOf(row, 2))).toBe("create pr");
  });
});

describe("standingOf", () => {
  test("files counted withhold the landed mark; nothing else on the row moves", () => {
    const row = { pr: merged, lands: [land], landed: true };
    expect(standingOf(row, 0)).toBe(row);
    expect(standingOf(row, 1)).toEqual({ ...row, landed: false });
    expect(standingOf({ landed: false }, 3)).toEqual({ landed: false });
    expect(standingOf({}, 3)).toEqual({});
  });
});

describe("prStanding", () => {
  test("the PR shows until a landing has taken it and the row has gone on", () => {
    const open = { ...merged, state: "open" as const };
    expect(prStanding({ pr: open })).toBe(open);
    // merged, and no landing has taken it yet: the next press is what lands it
    expect(prStanding({ pr: merged, lands: [land] })).toBe(merged);
    // taken and landed: the row's proof of where the work went
    expect(prStanding({ pr: merged, lands: [{ ...land, pr: 7 }], landed: true })).toBe(merged);
    // taken, and an edit or a commit since: history
    expect(prStanding({ pr: merged, lands: [{ ...land, pr: 7 }] })).toBeUndefined();
    expect(prStanding({})).toBeUndefined();
  });
});

describe("prTaken", () => {
  test("a landing that names the PR takes it, whatever the tree looks like since", () => {
    expect(prTaken({ pr: merged })).toBe(false);
    expect(prTaken({ pr: merged, lands: [land] })).toBe(false);
    expect(prTaken({ pr: merged, lands: [{ ...land, pr: 7 }] })).toBe(true);
    expect(prTaken({ pr: merged, lands: [{ ...land, pr: 6 }] })).toBe(false);
    expect(prTaken({ lands: [{ ...land, pr: 7 }] })).toBe(false);
  });
});

describe("prPending", () => {
  test("an open or merged PR on no landing is still to land; a closed one, or one taken, is not", () => {
    const open = { ...merged, state: "open" as const };
    expect(prPending({ pr: open })).toBe(true);
    expect(prPending({ pr: merged, lands: [land] })).toBe(true);
    expect(prPending({ pr: merged, lands: [{ ...land, pr: 7 }] })).toBe(false);
    expect(prPending({ pr: { ...merged, state: "closed" } })).toBe(false);
    expect(prPending({ lands: [land] })).toBe(false);
  });
});

describe("who merges the PR", () => {
  test("a merge command is read on the pr route alone, and the land word's tip names it", () => {
    const policy = landPolicy({ land: { route: "pr", mergeWith: " gh pr merge --admin " } });
    expect(policy).toEqual({ land: "pr", automerge: false, mergeWith: "gh pr merge --admin" });
    expect(describeLand(policy)).toBe("Commit, push the branch, create a PR and land it with gh pr merge --admin");
    expect(landPolicy({ land: { route: "push", mergeWith: "x" } }).mergeWith).toBeUndefined();
    expect(landPolicy({ land: { route: "pr", mergeWith: "  " } }).mergeWith).toBeUndefined();
  });
});

describe("the method a repo names, or does not", () => {
  test("a local route with no method on file is a rebase, and reads first in the list", () => {
    expect(DEFAULT_MERGE_METHOD).toBe("rebase");
    expect(MERGE_METHODS[0]?.id).toBe(DEFAULT_MERGE_METHOD);
    expect(landPolicy({}).merge).toBeUndefined();
    expect(describeLand(landPolicy({}))).toBe("Commit and rebase onto main here");
    expect(describeLand(landPolicy({ land: { route: "push" } }))).toBe(
      "Commit, rebase onto main on origin and push it",
    );
    expect(describeLand(landPolicy({ land: { method: "merge" } }))).toBe("Commit and merge into main here");
  });

  test("the pane writes a pick that is not the default, and leaves the default off the file", () => {
    expect(methodToWrite("merge", "rebase", undefined)).toBeUndefined();
    expect(methodToWrite("push", "rebase", undefined)).toBeUndefined();
    expect(methodToWrite("merge", "merge", undefined)).toBe("merge");
    expect(methodToWrite("push", "squash", undefined)).toBe("squash");
    // moving off a written method onto the default takes it off the file
    expect(methodToWrite("merge", "rebase", "merge")).toBeUndefined();
  });

  test("a rebase the file names stays written: it refuses what unset would land under a merge commit", () => {
    expect(methodToWrite("merge", "rebase", "rebase")).toBe("rebase");
    expect(methodToWrite("push", "rebase", "rebase")).toBe("rebase");
  });

  test("on the PR route unset is the repo's allowed methods, so any method picked is written", () => {
    expect(methodToWrite("pr", "default", "squash")).toBeUndefined();
    expect(methodToWrite("pr", "rebase", undefined)).toBe("rebase");
    expect(methodToWrite("pr", "merge", undefined)).toBe("merge");
  });
});
