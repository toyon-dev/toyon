import { describe, expect, test } from "bun:test";
import { previewBus } from "../../app/previewBus.ts";
import { isItem } from "../../ui/menu.ts";
import type { ToolItem } from "./group.ts";
import { toolRowOpens } from "./toolRowItems.ts";

// the readings a tool row's file has, in the order the row's menu lists them: the first is the
// one the row's button opens, so the two never disagree

const deps = { sock: null, dispatch: () => {} };
const wt = { id: "w1" };
const roots = ["/w"];
const call = (toolKind: ToolItem["toolKind"], file_path: string): ToolItem => ({
  kind: "tool",
  id: "t",
  name: "x",
  input: { file_path },
  done: true,
  toolKind,
});
const labels = (item: ToolItem, worktree: { id: string } | null = wt) =>
  toolRowOpens([item], roots, worktree, deps).map((o) => o.label);

describe("tool row opens", () => {
  test("an edit leads with its diff, then the file; a file that renders leads with that", () => {
    expect(labels(call("edit", "/w/src/a.ts"))).toEqual(["open diff", "open file"]);
    expect(labels(call("edit", "/w/docs/a.md"))).toEqual(["open preview", "open diff", "open file"]);
  });

  test("a read has nothing to diff: the file's own reading first", () => {
    expect(labels(call("read", "/w/src/a.ts"))).toEqual(["open file"]);
    expect(labels(call("read", "/w/docs/a.md"))).toEqual(["open preview", "open file"]);
  });

  test("a file outside the worktree opens by its path, the daemon deciding the reading", () => {
    expect(labels(call("edit", "/tmp/mock.md"))).toEqual(["open"]);
  });

  test("nothing for a call that named no file, or a worktree that is gone", () => {
    expect(labels({ ...call("execute", ""), input: { command: "ls" } })).toEqual([]);
    expect(labels(call("edit", "/w/src/a.ts"), null)).toEqual([]);
  });

  test("a handoff's row stands for the list page the call put on the plan, read rendered first", () => {
    const handoff: ToolItem = { kind: "tool", id: "t", name: "handoff", input: { pieces: [] }, done: true };
    const opens = toolRowOpens([handoff], roots, wt, deps, ".toyon/plans/1.md").map((o) => o.label);
    expect(opens).toEqual(["open preview", "open file"]);
    expect(toolRowOpens([handoff], roots, wt, deps)).toEqual([]);
  });

  test("a screenshot's path is a page of the preview, so its row has no file to open", () => {
    const shot: ToolItem = { kind: "tool", id: "t", name: "screenshot", input: { path: "/packed" }, done: true };
    expect(toolRowOpens([shot], roots, wt, deps)).toEqual([]);
  });

  test("a row that names no file opens the picture it came back with; a read of a picture opens its file", () => {
    const shot: ToolItem = { kind: "tool", id: "t", name: "screenshot", input: { path: "/packed" }, done: true };
    let opened = 0;
    const picture = () => void opened++;
    const opens = toolRowOpens([shot], roots, wt, deps, undefined, picture);
    expect(opens.map((o) => o.label)).toEqual(["open full size"]);
    opens[0]?.open();
    expect(opened).toBe(1);
    const read = toolRowOpens([call("read", "/w/shots/a.png")], roots, wt, deps, undefined, picture);
    expect(read.map((o) => o.label)).toEqual(["open file"]);
  });

  test("a page the agent offered opens in the person's preview from the row, and nowhere before that", () => {
    const posted: unknown[] = [];
    const post = previewBus.post;
    previewBus.post = (id, msg) => void posted.push([id, msg]);
    try {
      const show: ToolItem = { kind: "tool", id: "t", name: "show", input: { path: "/orders?tab=open" }, done: true };
      const opens = toolRowOpens([show], roots, wt, deps);
      expect(opens.map((o) => o.label)).toEqual(["open in the preview"]);
      expect(posted).toEqual([]);
      opens[0]?.open();
      expect(posted).toEqual([[wt.id, { type: "navigate", path: "/orders?tab=open" }]]);
      // an offer that names no page has nothing to open
      expect(toolRowOpens([{ ...show, input: {} }], roots, wt, deps)).toEqual([]);
    } finally {
      previewBus.post = post;
    }
  });
});

describe("tool row items", () => {
  test("an address under the pointer leads the menu with its own items", async () => {
    const { toolRowItems } = await import("./toolRowItems.ts");
    const fold = { open: true, leaf: false, toggle: () => {} };
    const item = { ...call("execute", ""), input: { command: "echo hi" }, output: "https://x.dev/issues/1" };
    const ids = (href?: string) =>
      toolRowItems([item], roots, wt, deps, fold, href)
        .filter(isItem)
        .map((e) => e.id);
    expect(ids("https://x.dev/issues/1").slice(0, 2)).toEqual(["open-out", "copy-link"]);
    expect(ids()).toEqual(["copy-output", "fold"]);
  });

  test("a screenshot's row offers nothing of a file's: no open, no reveal, no path to copy", async () => {
    const { toolRowItems } = await import("./toolRowItems.ts");
    const fold = { open: true, leaf: false, toggle: () => {} };
    const shot: ToolItem = {
      kind: "tool",
      id: "t",
      name: "screenshot",
      input: { path: "/packed" },
      done: true,
      output: "The part on screen of the preview at /packed, 1388 by 1740 pixels.",
    };
    const ids = toolRowItems([shot], roots, wt, deps, fold)
      .filter(isItem)
      .map((e) => e.id);
    expect(ids).toEqual(["copy-output", "fold"]);
    // with a picture back, the menu leads with what the row's button opens
    const withPicture = toolRowItems([shot], roots, wt, deps, fold, null, undefined, () => {})
      .filter(isItem)
      .map((e) => e.id);
    expect(withPicture).toEqual(["open-full-size", "copy-output", "fold"]);
  });
});
