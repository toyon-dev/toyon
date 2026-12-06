import { describe, expect, test } from "bun:test";
import type { ProcState } from "@toyon/shared";
import { borrowedTip, paneProcs, paneStream, paneStreams, streamTabs } from "./termTabs.ts";

const proc = (name: string): ProcState => ({ name, command: "x", port: 1, status: "running" });

describe("the pane and the centre's stream", () => {
  const procs = [proc("api"), proc("cli"), proc("worker")];

  test("the pane lists every proc but the one the centre shows as a terminal", () => {
    expect(paneProcs(procs, "cli").map((p) => p.name)).toEqual(["api", "worker"]);
    // a page in the centre takes no stream from the pane
    expect(paneProcs(procs, null)).toBe(procs);
  });

  test("the tab chord walks the shell, the login while there is one, then the pane's procs", () => {
    expect(paneStreams({ login: false, procs, centre: "cli" })).toEqual(["shell", "api", "worker"]);
    expect(paneStreams({ login: true, procs, centre: null })).toEqual(["shell", "login", "api", "cli", "worker"]);
  });

  test("a pane left on the centre's stream shows the shell", () => {
    expect(paneStream("cli", "cli")).toBe("shell");
    expect(paneStream("api", "cli")).toBe("api");
    expect(paneStream("cli", null)).toBe("cli");
  });
});

describe("streamTabs", () => {
  test("the worktree's own procs first, then what it borrows, then what it points away", () => {
    const tabs = streamTabs({
      procs: [proc("web")],
      borrowed: [{ name: "api", status: "running" }],
      pointed: { worker: "stage" },
      dirty: 0,
    });
    expect(tabs.map((t) => [t.kind, t.kind === "proc" ? t.proc.name : t.name])).toEqual([
      ["proc", "web"],
      ["borrowed", "api"],
      ["pointed", "worker"],
    ]);
    const pointed = tabs[2];
    expect(pointed?.kind === "pointed" && pointed.tip).toBe("worker points at stage for this worktree");
  });

  test("a borrowed proc up on main wears the ring dot; one down there wears main's status, and the tip says so", () => {
    const [up, cold, crashed] = streamTabs({
      procs: [],
      borrowed: [
        { name: "api", status: "running" },
        { name: "db", status: "cold" },
        { name: "worker", status: "crashed" },
      ],
      pointed: {},
      dirty: 0,
    });
    expect(up?.kind === "borrowed" && up.dot).toBe("borrowed");
    expect(cold?.kind === "borrowed" && cold.dot).toBe("borrowed");
    expect(crashed?.kind === "borrowed" && crashed.dot).toBe("crashed");
    expect(crashed?.kind === "borrowed" && crashed.tip).toBe(
      "worker runs on main for every worktree; this one reaches it at its usual address. Main's worker is crashed.",
    );
  });

  test("a borrowed tab says when main is dirty", () => {
    expect(borrowedTip({ name: "api", status: "running" }, 2)).toBe(
      "api runs on main for every worktree; this one reaches it at its usual address. Main has 2 uncommitted files; api runs on them too.",
    );
    expect(borrowedTip({ name: "api", status: "running" }, 0)).toBe(
      "api runs on main for every worktree; this one reaches it at its usual address.",
    );
  });
});
