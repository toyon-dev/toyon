import { describe, expect, test } from "bun:test";
import type { ProcState, RepoInfo, WorktreeStatus } from "@toyon/shared";
import {
  ancestors,
  commandSource,
  elapsed,
  folderList,
  pageErrorText,
  previewPorts,
  previewUrl,
  procLabel,
  procTrouble,
  rowLabel,
  runWord,
  shipLabel,
  shipShown,
  shownDot,
  shownLabel,
  splitPath,
  stateLabel,
} from "./util.ts";

describe("folders", () => {
  test("ancestors run outermost first, and a top-level file has none", () => {
    expect(ancestors("a/b/c.ts")).toEqual(["a", "a/b"]);
    expect(ancestors("c.ts")).toEqual([]);
  });

  test("folderList is every folder the paths imply, once", () => {
    expect(folderList(["src/app/keys.ts", "src/main.ts", "README.md"])).toEqual(["src", "src/app"]);
  });
});

describe("pageErrorText", () => {
  test("the message and where it was thrown, with the dev server's swap stamp off the source", () => {
    expect(
      pageErrorText({
        message: "Uncaught ReferenceError: vanished is not defined",
        source: "http://[::1]:5173/src/state/machine.ts?t=1791709179947",
        line: 122,
      }),
    ).toBe("Uncaught ReferenceError: vanished is not defined (src/state/machine.ts:122)");
    expect(pageErrorText({ message: "boom", source: "http://x/src/a.ts#frag" })).toBe("boom (src/a.ts:?)");
    expect(pageErrorText({ message: "unhandled rejection: TypeError: x" })).toBe("unhandled rejection: TypeError: x");
  });
});

const proc = (name: string, status: ProcState["status"], port = 3000): ProcState => ({
  name,
  command: `run ${name}`,
  port,
  status,
});

describe("elapsed", () => {
  test("plain seconds up to 99", () => {
    expect(elapsed(0)).toBe("0s");
    expect(elapsed(6)).toBe("6s");
    expect(elapsed(99)).toBe("99s");
  });

  test("minutes and seconds from 100, seconds kept so the count still moves", () => {
    expect(elapsed(100)).toBe("1m 40s");
    expect(elapsed(171)).toBe("2m 51s");
    expect(elapsed(600)).toBe("10m 0s");
    expect(elapsed(3661)).toBe("61m 1s");
  });

  test("floors and never goes negative", () => {
    expect(elapsed(5.9)).toBe("5s");
    expect(elapsed(-3)).toBe("0s");
  });
});

describe("rowLabel", () => {
  const row = (kind: "main" | "worktree", name: string) =>
    ({ id: name, repoId: "r", path: "/p", name, worktree: { kind } }) as unknown as WorktreeStatus;
  const repo = { name: "toyon", defaultBranch: "trunk" } as unknown as RepoInfo;

  test("main goes by the branch the others come from, not the folder", () => {
    expect(rowLabel(row("main", "toyon"), repo)).toBe("trunk");
  });
  test("a task keeps its title, and a found row its name", () => {
    expect(rowLabel(row("worktree", "fix-header"), repo)).toBe("fix-header");
    expect(rowLabel({ id: "d", name: "stray" } as unknown as WorktreeStatus, repo)).toBe("stray");
  });
  test("with no project to read a branch from, main keeps its title", () => {
    expect(rowLabel(row("main", "toyon"), null)).toBe("toyon");
  });
});

describe("splitPath", () => {
  test("a file at the root is all name", () => {
    expect(splitPath("README.md")).toEqual({ name: "README.md", dir: "" });
  });
  test("the name leads and the rest is the directory", () => {
    expect(splitPath("packages/shell/vite.config.ts")).toEqual({ name: "vite.config.ts", dir: "packages/shell" });
  });
  test("a dotted directory keeps its dot on the front", () => {
    expect(splitPath(".claude/settings.json")).toEqual({ name: "settings.json", dir: ".claude" });
  });
});

describe("stateLabel", () => {
  const status = (agent: WorktreeStatus["agent"], ...procs: ProcState[]): WorktreeStatus =>
    ({ id: "a", repoId: "r", path: "/p", name: "a", agent, procs }) as unknown as WorktreeStatus;

  test("the agent outranks the procs, and a crash outranks a running sibling", () => {
    expect(stateLabel(status("waiting", proc("web", "running")))).toBe("Waiting for you");
    expect(stateLabel(status("working"))).toBe("Agent working");
    expect(stateLabel(status("idle", proc("web", "running"), proc("api", "crashed")))).toBe("Crashed");
    expect(stateLabel(status("idle", proc("web", "running")))).toBe("Running");
  });

  test("a failed turn outranks a running server, after the process is gone too", () => {
    expect(stateLabel(status("error", proc("web", "running")))).toBe("Agent failed");
    const failed = {
      ...status("idle", proc("web", "running")),
      worktree: { kind: "worktree", lastTurn: { at: 1, end: "failed", facts: { turns: 1, edits: 0, toolErrors: 0 } } },
    } as unknown as WorktreeStatus;
    expect(stateLabel(failed)).toBe("Agent failed");
    expect(stateLabel({ ...failed, agent: "working" })).toBe("Agent working");
  });

  test("a failed turn goes quiet with its servers: asleep or nothing up, the row reads like any other", () => {
    const failed = (...procs: ProcState[]): WorktreeStatus =>
      ({
        ...status("idle", ...procs),
        worktree: { kind: "worktree", lastTurn: { at: 1, end: "failed" } },
      }) as unknown as WorktreeStatus;
    expect(stateLabel(failed(proc("web", "asleep")))).toBe("Asleep");
    expect(stateLabel(failed())).toBe("Idle");
    expect(stateLabel({ ...failed(), agent: "error" })).toBe("Idle");
    expect(stateLabel(failed(proc("web", "crashed")))).toBe("Agent failed");
  });

  test("idle on a repo with no confirmed config says why nothing runs", () => {
    expect(stateLabel(status("idle"))).toBe("Idle");
    expect(stateLabel(status("idle"), true)).toBe("Not set up");
    expect(stateLabel(status("idle", proc("web", "running")), true)).toBe("Running");
  });

  test("a proc whose own setup runs ahead of its spawn is setting up: below starting, above asleep", () => {
    expect(shownDot(status("idle", proc("api", "preparing")), undefined)).toBe("preparing");
    expect(stateLabel(status("idle", proc("api", "preparing")))).toBe("Setting up");
    expect(stateLabel(status("idle", proc("web", "starting"), proc("api", "preparing")))).toBe("Starting");
    expect(stateLabel(status("idle", proc("web", "asleep"), proc("api", "preparing")))).toBe("Setting up");
    // the setup is something running under the row, so a failed turn holds its colour over it
    expect(stateLabel({ ...status("error", proc("api", "preparing")) })).toBe("Agent failed");
    expect(shipShown(status("idle", proc("api", "preparing")), "commit")).toBe("commit");
    expect(procLabel("preparing")).toBe("Setting up");
    expect(procLabel("starting")).toBe("Starting");
  });

  test("a restart whose last run has not gone yet is on its way: the starting dot, and its own word on the tab", () => {
    expect(shownDot(status("idle", proc("emulator", "stopping")), undefined)).toBe("starting");
    expect(stateLabel(status("idle", proc("emulator", "stopping")))).toBe("Starting");
    expect(stateLabel(status("idle", proc("web", "running"), proc("emulator", "stopping")))).toBe("Running");
    // something runs under the row, so a landed or failed row keeps its colour over it
    expect(stateLabel({ ...status("error", proc("emulator", "stopping")) })).toBe("Agent failed");
    expect(procLabel("stopping")).toBe("Stopping");
  });

  test("asleep sits below starting and above idle, and a repo not set up still says so", () => {
    expect(stateLabel(status("idle", proc("web", "asleep")))).toBe("Asleep");
    expect(stateLabel(status("idle", proc("web", "asleep"), proc("api", "starting")))).toBe("Starting");
    expect(stateLabel(status("working", proc("web", "asleep")))).toBe("Agent working");
    expect(stateLabel(status("idle"), true)).toBe("Not set up");
  });

  test("landed shows while a server is up under it, and sleeps gray with the row", () => {
    const landed = (...procs: ProcState[]): WorktreeStatus =>
      ({ ...status("idle", ...procs), worktree: { kind: "worktree", landed: true } }) as unknown as WorktreeStatus;
    expect(stateLabel(landed(proc("web", "running")))).toBe("Landed");
    expect(stateLabel(landed(proc("web", "starting")))).toBe("Landed");
    expect(stateLabel(landed(proc("web", "crashed")))).toBe("Landed");
    expect(stateLabel(landed(proc("web", "asleep")))).toBe("Asleep");
    expect(stateLabel(landed())).toBe("Idle");
    expect(stateLabel({ ...landed(proc("web", "running")), dirty: 2 } as WorktreeStatus)).toBe("Running");
  });

  test("a git op out from the row is its word, unless a person is needed or a turn is in flight", () => {
    // the row swapped its dot for the op's, so a tip saying "Running" named a dot nobody could see
    expect(shipShown(status("idle", proc("web", "running")), "land")).toBe("land");
    expect(shipShown(status("idle", proc("web", "starting")), "sync-main")).toBe("sync-main");
    expect(shipShown(status("idle", proc("web", "asleep")), "commit")).toBe("commit");
    expect(shipShown({ ...status("idle"), background: 1 } as WorktreeStatus, "commit")).toBe("commit");
    // the op's dot says the agent is idle, so a turn in flight keeps its own pulse
    expect(shipShown(status("working"), "commit")).toBeNull();
    // a person being needed outranks an op that finishes on its own
    expect(shipShown(status("waiting"), "land")).toBeNull();
    expect(shipShown(status("error", proc("web", "running")), "land")).toBeNull();
    expect(shipShown(status("idle", proc("web", "crashed")), "land")).toBeNull();
    // an error with nothing running under it is quiet, so the op's dot takes the slot
    expect(shipShown(status("error"), "land")).toBe("land");
    expect(shipShown(status("idle"), undefined)).toBeNull();
    expect(shipLabel("land")).toBe("Landing");
    expect(shipLabel("sync-main")).toBe("Syncing with main");
  });

  test("the slot's dot and word are the op's while it stands in, the row's own otherwise", () => {
    const running = status("idle", proc("web", "running"));
    expect(shownDot(running, "commit")).toBe("background");
    expect(shownLabel(running, "commit")).toBe("Committing");
    expect(shownDot(running, undefined)).toBe("running");
    expect(shownLabel(running, undefined)).toBe("Running");
    expect(shownDot(status("waiting"), "land")).toBe("waiting");
    expect(shownLabel(status("waiting"), "land")).toBe("Waiting for you");
  });
});

describe("a terminal command", () => {
  const cli = (status: ProcState["status"], over: Partial<ProcState> = {}): ProcState => ({
    ...proc("cli", status),
    view: "terminal",
    ...over,
  });
  const status = (...procs: ProcState[]): WorktreeStatus =>
    ({ id: "a", repoId: "r", path: "/p", name: "a", agent: "idle", procs }) as unknown as WorktreeStatus;

  test("its state is a word or two with no port, and an exit says its code plainly", () => {
    expect(runWord(cli("preparing"))).toBe("setting up");
    expect(runWord(cli("running"))).toBe("running");
    expect(runWord(cli("stopping"))).toBe("stopping");
    expect(runWord(cli("stopped", { exitCode: 0 }))).toBe("exited 0");
    expect(runWord(cli("stopped", { exitCode: 1 }))).toBe("exited 1");
    expect(runWord(cli("stopped"))).toBe("stopped");
    expect(runWord(cli("crashed"))).toBe("could not start");
    expect(runWord(cli("asleep"))).toBe("asleep");
  });

  test("a run that ended on any code is no trouble, and its row is quiet", () => {
    const ended = cli("stopped", { exitCode: 1 });
    expect(procTrouble([ended])).toBeNull();
    expect(shownDot(status(ended), undefined)).toBe("idle");
  });

  test("a run that ended leaves the row up for the colours a record gives: landed, and a failed turn", () => {
    const ended = cli("stopped", { exitCode: 0 });
    const landed = { ...status(ended), worktree: { kind: "worktree", landed: true } } as unknown as WorktreeStatus;
    expect(stateLabel(landed)).toBe("Landed");
    const failed = {
      ...status(ended),
      worktree: { kind: "worktree", lastTurn: { at: 1, end: "failed" } },
    } as unknown as WorktreeStatus;
    expect(stateLabel(failed)).toBe("Agent failed");
    // a server that stopped is still nothing running under the row
    const server = { ...status(proc("web", "stopped")), worktree: { kind: "worktree", landed: true } };
    expect(stateLabel(server as unknown as WorktreeStatus)).toBe("Idle");
  });
});

describe("procTrouble", () => {
  test("nothing to say while the procs are alive or on their way", () => {
    expect(procTrouble([])).toBeNull();
    // asleep is toyon's doing, not the proc's: nothing for a person to fix
    expect(procTrouble([proc("web", "asleep")])).toBeNull();
    expect(procTrouble([proc("web", "running"), proc("api", "starting", 4000)])).toBeNull();
  });

  test("a stopped proc is not trouble: you or a clean exit did that", () => {
    expect(procTrouble([proc("web", "stopped")])).toBeNull();
  });

  test("a crash names the proc and its port, and points at its tab", () => {
    const t = procTrouble([proc("web", "running"), proc("api", "crashed", 4000)]);
    expect(t?.stream).toBe("api");
    expect(t?.tip).toBe("api crashed on :4000 · click to open its tab");
  });

  test("several crashes all get named; the first one owns the click", () => {
    const t = procTrouble([proc("web", "crashed", 3000), proc("api", "crashed", 4000)]);
    expect(t?.dead.map((p) => p.name)).toEqual(["web", "api"]);
    expect(t?.stream).toBe("web");
    expect(t?.tip).toStartWith("web crashed on :3000, api crashed on :4000");
  });
});

describe("commandSource", () => {
  const wt = (id: string, kind: "main" | "task", repoId = "r1", agent?: string) =>
    ({ id, repoId, worktree: { id, kind, repoId, ...(agent ? { agent } : {}) } }) as unknown as WorktreeStatus;

  test("main stands in for the session ⌘K has not created yet", () => {
    const ws = [wt("t1", "task", "r1", "claude"), wt("m1", "main")];
    expect(commandSource(ws, "r1", "claude", "claude")).toBe("m1");
  });

  test("an unstamped worktree counts as the default agent, so main matches before it has run", () => {
    expect(commandSource([wt("m1", "main")], "r1", "claude", "claude")).toBe("m1");
    expect(commandSource([wt("m1", "main")], "r1", "codex", "claude")).toBe(null);
  });

  test("another agent's worktree is not a stand-in; a matching task worktree is", () => {
    const ws = [wt("m1", "main"), wt("t1", "task", "r1", "codex")];
    expect(commandSource(ws, "r1", "codex", "claude")).toBe("t1");
  });

  test("another repo's worktrees never stand in, and no repo means no source", () => {
    expect(commandSource([wt("m2", "main", "r2")], "r1", "claude", "claude")).toBe(null);
    expect(commandSource([wt("m1", "main")], undefined, "claude", "claude")).toBe(null);
  });
});

describe("previewUrl", () => {
  const own = { own: 5173 };
  test("the host is the daemon's, not the page's: loopback names, a branded name, a public name", () => {
    expect(previewUrl("w1", own, null, "127.0.0.1")).toBe("http://127.0.0.1:5173/");
    expect(previewUrl("w1", own, null, "localhost")).toBe("http://127.0.0.1:5173/");
    expect(previewUrl("w1", own, null, "[::1]")).toBe("http://[::1]:5173/");
    expect(previewUrl("w1", own, null, "toyon.localhost")).toBe("http://ww1.toyon.localhost:5173/");
    expect(
      previewUrl("w1", own, { host: "work.example", previews: "https://w{id}.work.example" }, "work.example"),
    ).toBe("https://ww1.work.example/");
  });
  test("under a name that addresses previews by port, the port is the one the front forwards", () => {
    const remote = { host: "work.tail1234.ts.net", previews: "https://work.tail1234.ts.net:{port}" };
    const forwarded = { own: 50123, front: 10001 };
    expect(previewUrl("w1", forwarded, remote, "work.tail1234.ts.net")).toBe("https://work.tail1234.ts.net:10001/");
    // the shell on the daemon's own machine frames the row's own port, forwarded or not
    expect(previewUrl("w1", forwarded, remote, "127.0.0.1")).toBe("http://127.0.0.1:50123/");
    expect(previewUrl("w1", { own: 50123 }, remote, "localhost")).toBe("http://127.0.0.1:50123/");
  });
  test("a row with no forwarded port has no address under such a name", () => {
    const remote = { host: "work.tail1234.ts.net", previews: "https://work.tail1234.ts.net:{port}" };
    expect(previewUrl("w1", { own: 50123 }, remote, "work.tail1234.ts.net")).toBeNull();
    expect(previewPorts({ worktree: { proxyPort: 50123 } })).toEqual({ own: 50123, front: undefined });
    expect(previewPorts({ worktree: { proxyPort: 50123 }, frontPort: 10002 })).toEqual({ own: 50123, front: 10002 });
  });
  test("another machine's host is never loopback, so it is reached over https, on the forwarded port when it has one", () => {
    expect(previewUrl("w1", { own: 50123, front: 10001 }, null, "work.tail1234.ts.net")).toBe(
      "https://work.tail1234.ts.net:10001/",
    );
    expect(previewUrl("w1", { own: 10001 }, null, "work.tail1234.ts.net")).toBe("https://work.tail1234.ts.net:10001/");
  });
});
