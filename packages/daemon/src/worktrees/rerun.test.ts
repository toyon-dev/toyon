import { afterEach, describe, expect, test } from "bun:test";
import type { AgentStatus, LastTurn, ProcState, WorktreeInfo } from "@toyon/shared";
import { tmpRepo } from "../../test/helpers/tmp-repo.ts";
import { Hub } from "../core/hub.ts";
import { StateStore } from "../core/state.ts";
import { RERUN_SAVE_MS, TerminalRerun } from "./rerun.ts";

let cleanup = () => {};
afterEach(() => cleanup());

const turn = (end: LastTurn["end"]): LastTurn => ({ at: 1, end, facts: {} as LastTurn["facts"] });
const tick = (ms = 20) => Bun.sleep(ms);

describe("TerminalRerun", () => {
  const row = (id: string): WorktreeInfo => ({
    id,
    repoId: "r",
    path: `/nowhere/${id}`,
    branch: `toyon/${id}`,
    kind: "worktree",
    proxyPort: 1,
    title: id,
    createdAt: 0,
  });

  /** a worktree running one terminal command, `cli`, over a tree the test moves by hand */
  function make() {
    const t = tmpRepo();
    cleanup = t.cleanup;
    const state = new StateStore(t.paths, { repos: [], worktrees: [row("a")], sessions: {} });
    const hub = new Hub();
    const at = {
      tree: "t1" as string | null,
      reads: 0,
      pid: 100,
      typed: false,
      agent: "idle" as AgentStatus,
      /** what happens to the files as a rerun's process starts */
      asItStarts: null as (() => void) | null,
    };
    const proc: ProcState = {
      name: "cli",
      command: "cargo run",
      port: 1,
      status: "running",
      view: "terminal",
      pid: 100,
    };
    const procs = [proc];
    const reruns: string[] = [];
    const spawn = () => {
      at.pid += 1;
      proc.pid = at.pid;
      proc.status = "running";
      proc.stale = undefined;
      hub.emit("proc", "a", { ...proc });
    };
    const service = new TerminalRerun({
      state,
      hub,
      runtime: {
        rerunnable: (id) => (id === "a" ? procs.map((p) => ({ ...p })) : []),
        rerun: (_id, name) => {
          if (at.typed && proc.status === "running") {
            if (proc.stale) return null;
            proc.stale = true;
            return "stale";
          }
          reruns.push(name);
          // the supervisor's respawn, a moment later
          queueMicrotask(() => {
            at.asItStarts?.();
            at.asItStarts = null;
            spawn();
          });
          return "rerun";
        },
        agentFor: () => ({ status: at.agent }) as never,
      },
      tree: async () => {
        at.reads += 1;
        return at.tree;
      },
    });
    return { service, hub, at, proc, procs, reruns, spawn };
  }

  test("a turn that ends on changed files runs the command again, once", async () => {
    const { hub, at, reruns, spawn } = make();
    spawn();
    await tick();
    at.tree = "t2";
    hub.emit("turnSettled", "a", turn("done"));
    await tick();
    expect(reruns).toEqual(["cli"]);
    // the run that followed stands on the new files
    hub.emit("turnSettled", "a", turn("done"));
    await tick();
    expect(reruns).toEqual(["cli"]);
  });

  test("a turn that changed no file, a commit included, runs nothing", async () => {
    const { hub, reruns, spawn } = make();
    spawn();
    await tick();
    hub.emit("turnSettled", "a", turn("done"));
    hub.emit("turnSettled", "a", turn("stopped"));
    await tick();
    expect(reruns).toEqual([]);
  });

  test("a turn that stops to ask leaves the command alone; one that failed after writing runs it", async () => {
    const { hub, at, reruns, spawn } = make();
    spawn();
    await tick();
    at.tree = "t2";
    hub.emit("turnSettled", "a", turn("asking"));
    await tick();
    expect(reruns).toEqual([]);
    hub.emit("turnSettled", "a", turn("failed"));
    await tick();
    expect(reruns).toEqual(["cli"]);
  });

  test("a write that lands as the rerun starts is not taken for part of it", async () => {
    const { hub, at, reruns, spawn } = make();
    spawn();
    await tick();
    at.tree = "t2";
    // the second save of a burst, between the check's read and the new process reading its files
    at.asItStarts = () => {
      at.tree = "t3";
    };
    hub.emit("filesChanged", "a");
    await tick(RERUN_SAVE_MS + 50);
    expect(reruns).toEqual(["cli"]);
    hub.emit("filesChanged", "a");
    await tick(RERUN_SAVE_MS + 50);
    expect(reruns).toEqual(["cli", "cli"]);
    // and that run stands on the files as they are
    hub.emit("filesChanged", "a");
    await tick(RERUN_SAVE_MS + 50);
    expect(reruns).toEqual(["cli", "cli"]);
  });

  test("a burst of saves is one run, after the last of them", async () => {
    const { hub, at, reruns, spawn } = make();
    spawn();
    await tick();
    at.tree = "t2";
    hub.emit("filesChanged", "a");
    await tick(RERUN_SAVE_MS / 2);
    at.tree = "t3";
    hub.emit("filesChanged", "a");
    await tick(RERUN_SAVE_MS / 2);
    expect(reruns).toEqual([]);
    await tick(RERUN_SAVE_MS);
    expect(reruns).toEqual(["cli"]);
  });

  test("a save under a working agent waits for the turn's end", async () => {
    const { hub, at, reruns, spawn } = make();
    spawn();
    await tick();
    at.tree = "t2";
    at.agent = "working";
    hub.emit("filesChanged", "a");
    await tick(RERUN_SAVE_MS + 50);
    expect(reruns).toEqual([]);
    at.agent = "idle";
    hub.emit("turnSettled", "a", turn("done"));
    await tick();
    expect(reruns).toEqual(["cli"]);
  });

  test("a run a person typed into is marked and left; once it has ended the next change runs it", async () => {
    const { hub, at, proc, reruns, spawn } = make();
    spawn();
    await tick();
    at.typed = true;
    at.tree = "t2";
    hub.emit("turnSettled", "a", turn("done"));
    await tick();
    expect(reruns).toEqual([]);
    expect(proc.stale).toBe(true);
    proc.status = "stopped";
    at.tree = "t3";
    hub.emit("turnSettled", "a", turn("done"));
    await tick();
    expect(reruns).toEqual(["cli"]);
  });

  test("a rerun by hand is a run like any other: the files it started on are its own", async () => {
    const { hub, at, reruns, spawn } = make();
    spawn();
    await tick();
    at.tree = "t2";
    spawn();
    await tick();
    hub.emit("turnSettled", "a", turn("done"));
    await tick();
    expect(reruns).toEqual([]);
  });

  test("a worktree with nothing to run again costs no read", async () => {
    const { hub, at, procs } = make();
    procs.length = 0;
    hub.emit("turnSettled", "a", turn("done"));
    hub.emit("filesChanged", "a");
    await tick(RERUN_SAVE_MS + 50);
    expect(at.reads).toBe(0);
  });

  test("a run whose starting tree could not be read is taken to stand on the first one that can", async () => {
    const { hub, at, reruns, spawn } = make();
    at.tree = null;
    spawn();
    await tick();
    at.tree = "t2";
    hub.emit("turnSettled", "a", turn("done"));
    await tick();
    expect(reruns).toEqual([]);
    at.tree = "t3";
    hub.emit("turnSettled", "a", turn("done"));
    await tick();
    expect(reruns).toEqual(["cli"]);
  });

  test("a second turn ending while the first check reads is checked too", async () => {
    const { hub, at, reruns, spawn } = make();
    spawn();
    await tick();
    at.tree = "t2";
    hub.emit("turnSettled", "a", turn("done"));
    await tick();
    at.tree = "t3";
    hub.emit("turnSettled", "a", turn("done"));
    await tick();
    expect(reruns).toEqual(["cli", "cli"]);
  });
});
