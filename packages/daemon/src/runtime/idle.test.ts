import { afterEach, describe, expect, test } from "bun:test";
import type { AgentStatus, ProcState, RepoInfo, WorktreeInfo } from "@toyon/shared";
import { tmpRepo } from "../../test/helpers/tmp-repo.ts";
import { Hub } from "../core/hub.ts";
import { StateStore } from "../core/state.ts";
import { humanMs, type IdleDeps, IdlePolicy, sleepMsFrom } from "./idle.ts";
import type { MemorySignal } from "./memory.ts";

const S = 10_000;

const repo: RepoInfo = {
  id: "r",
  path: "/nowhere",
  name: "x",
  defaultBranch: "main",
  config: { run: { web: "true" } },
  configFile: ".toyon/settings.json",
  needsSetup: false,
};
const row = (id: string, extra: Partial<WorktreeInfo> = {}): WorktreeInfo => ({
  id,
  repoId: "r",
  path: `/nowhere/${id}`,
  branch: `toyon/${id}`,
  kind: "worktree",
  proxyPort: 1,
  title: id,
  createdAt: 0,
  ...extra,
});

/** a runtime as the policy sees it: procs with states, an agent with a status, holds, and what
 * it was told to sleep */
class FakeRuntime {
  procs = new Map<string, { asleep: boolean; states: ProcState[]; dying?: boolean }>();
  agents = new Map<string, { status: AgentStatus; queueItems: string[]; holding?: number }>();
  holds = new Map<string, number>();
  slept: string[] = [];
  /** the reason each sleep carried, by worktree */
  why = new Map<string, string>();
  awaited: Array<[string, number]> = [];
  up(id: string, status: ProcState["status"] = "running") {
    this.procs.set(id, { asleep: false, states: [{ name: "web", command: "true", port: 1, status }] });
  }
  get(id: string) {
    const p = this.procs.get(id);
    if (!p) return undefined;
    return {
      procs: { asleep: p.asleep, states: () => p.states.map((s) => ({ ...s })), dying: () => p.dying === true },
    } as never;
  }
  agentFor(id: string) {
    return this.agents.get(id) as never;
  }
  holdCount(id: string) {
    return this.holds.get(id) ?? 0;
  }
  busy(id: string) {
    const agent = this.agents.get(id);
    if (
      agent &&
      ((agent.status !== "idle" && agent.status !== "waiting") ||
        agent.queueItems.length > 0 ||
        (agent.holding ?? 0) > 0)
    )
      return true;
    return this.holdCount(id) > 0;
  }
  /** the reason each lapse carried, by worktree */
  lapsed: Array<[string, string]> = [];
  async lapse(id: string, why: string) {
    const agent = this.agents.get(id);
    if (agent?.status !== "waiting") return;
    agent.status = "idle";
    this.lapsed.push([id, why]);
  }
  async sleep(id: string, why: string) {
    const p = this.procs.get(id);
    if (!p) return;
    p.asleep = true;
    for (const s of p.states) s.status = "asleep";
    this.slept.push(id);
    this.why.set(id, why);
  }
  awake() {
    return [...this.procs].filter(([, p]) => !p.asleep).map(([id]) => ({ id, pgids: [Number(id.charCodeAt(0))] }));
  }
  async awaitPreview(id: string, ms: number) {
    this.awaited.push([id, ms]);
    return null;
  }
  isAsleep(id: string) {
    return this.procs.get(id)?.asleep ?? false;
  }
  /** worktrees reaching main's shared tier rather than running it */
  borrowing = new Set<string>();
  borrows(id: string) {
    return this.borrowing.has(id);
  }
}

let cleanup = () => {};
afterEach(() => cleanup());

function make(opts: Partial<IdleDeps> & { worktrees?: WorktreeInfo[] } = {}) {
  const t = tmpRepo();
  cleanup = t.cleanup;
  const state = new StateStore(t.paths, { repos: [repo], worktrees: opts.worktrees ?? [row("a")], sessions: {} });
  const hub = new Hub();
  const runtime = new FakeRuntime();
  for (const w of state.worktrees) runtime.up(w.id);
  let clock = 1_000_000;
  const timers: Array<{ fn: () => void; at: number; id: number }> = [];
  let nextTimer = 1;
  const woken: string[] = [];
  const warmed: string[] = [];
  const policy = new IdlePolicy({
    runtime,
    state,
    hub,
    wake: (id) => {
      woken.push(id);
      const p = runtime.procs.get(id);
      if (p) {
        p.asleep = false;
        for (const s of p.states) s.status = "running";
      }
    },
    warmSpare: (repoId) => warmed.push(repoId),
    sleepMs: S,
    now: () => clock,
    setTimer: (fn, ms) => {
      const id = nextTimer++;
      timers.push({ fn, at: clock + ms, id });
      return id;
    },
    clearTimer: (id) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    setInterval: () => {},
    ...opts,
  });
  /** move the clock, firing timers in order as they come due (a firing may arm another) */
  const advance = (ms: number) => {
    const until = clock + ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= until).sort((x, y) => x.at - y.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      clock = Math.max(clock, due.at);
      due.fn();
    }
    clock = until;
  };
  const settle = () => new Promise((r) => setTimeout(r, 5));
  // what the registry emits once procs are up, which is when a clock first arms
  hub.emit("worktreesChanged");
  return { state, hub, runtime, policy, advance, woken, warmed, settle, timers };
}

describe("IdlePolicy clock", () => {
  test("a worktree sleeps the window after its tab leaves it, and not while a tab shows it", () => {
    const { policy, runtime, advance, woken } = make();
    policy.view("tab", "a");
    expect(woken).toEqual(["a"]);
    advance(S * 3);
    expect(runtime.slept).toEqual([]);
    policy.view("tab", null);
    advance(S - 1);
    expect(runtime.slept).toEqual([]);
    advance(2);
    expect(runtime.slept).toEqual(["a"]);
    // the reason is in the person's words, so the boot line can say it as it is
    expect(runtime.why.get("a")).toBe("nobody looked for 10 s");
  });

  test("a row leaving a screen is said, after the row the tab went to has been woken", () => {
    const said: string[] = [];
    const { policy, woken } = make({ worktrees: [row("a"), row("b")], unshown: () => said.push(woken.join(",")) });
    policy.view("tab", "a");
    // nothing left a screen yet
    expect(said).toEqual([]);
    policy.view("tab", "b");
    expect(said).toEqual(["a,b"]);
    policy.view("tab", null);
    policy.drop("tab");
    expect(said).toEqual(["a,b", "a,b"]);
  });

  test("a hidden tab's worktree sleeps like an unviewed one; a second tab keeps it awake", () => {
    const { policy, runtime, advance } = make();
    policy.view("t1", "a");
    policy.view("t2", "a");
    policy.view("t1", null);
    advance(S * 2);
    expect(runtime.slept).toEqual([]);
    policy.drop("t2");
    advance(S + 1);
    expect(runtime.slept).toEqual(["a"]);
  });

  test("viewing an asleep worktree wakes it and clears the clock", () => {
    const { policy, runtime, advance, woken } = make();
    policy.view("tab", "a");
    policy.view("tab", null);
    advance(S + 1);
    expect(runtime.slept).toEqual(["a"]);
    policy.view("tab", "a");
    expect(woken).toEqual(["a", "a"]);
    expect(runtime.isAsleep("a")).toBe(false);
    advance(S * 3);
    expect(runtime.slept).toEqual(["a"]);
  });

  test("a card nobody answers lapses on the clock and the row sleeps under it; a tab or a queued message keeps it", () => {
    const { runtime, hub, policy, advance } = make();
    runtime.agents.set("a", { status: "waiting", queueItems: [] });
    hub.emit("agentStatus", "a", "waiting");
    policy.view("s", "a");
    advance(S * 2);
    expect(runtime.lapsed).toEqual([]);
    runtime.agents.set("a", { status: "waiting", queueItems: ["next"] });
    policy.view("s", null);
    advance(S * 2);
    expect(runtime.lapsed).toEqual([]);
    expect(runtime.slept).toEqual([]);
    runtime.agents.set("a", { status: "waiting", queueItems: [] });
    hub.emit("agentStatus", "a", "waiting");
    advance(S - 1);
    expect(runtime.lapsed).toEqual([]);
    advance(2);
    expect(runtime.lapsed).toEqual([["a", "nobody answered for 10 s"]]);
    expect(runtime.slept).toEqual(["a"]);
    expect(runtime.why.get("a")).toBe("nobody looked for 10 s");
    expect(runtime.agents.get("a")?.status).toBe("idle");
  });

  test("short memory sleeps a waiting row's servers and leaves its card; the card lapses on the clock all the same", async () => {
    const { runtime, hub, policy, advance } = make({
      memory: async () => ({ tight: true, hard: false, why: "memory pressure" }),
    });
    runtime.agents.set("a", { status: "waiting", queueItems: [] });
    hub.emit("agentStatus", "a", "waiting");
    await policy.checkPressure();
    expect(runtime.slept).toEqual(["a"]);
    expect(runtime.lapsed).toEqual([]);
    // nothing awake is left to free, so the next check picks nothing
    await policy.checkPressure();
    expect(runtime.slept).toEqual(["a"]);
    // the registry announces the sleep, and the clock arms for the card that is still open
    hub.emit("worktreesChanged");
    advance(S - 1);
    expect(runtime.lapsed).toEqual([]);
    advance(2);
    expect(runtime.lapsed).toEqual([["a", "nobody answered for 10 s"]]);
  });

  test("a working agent, a queued message, or a hold keeps it awake; the clock starts when they end", () => {
    const { runtime, hub, advance } = make();
    runtime.agents.set("a", { status: "working", queueItems: [] });
    hub.emit("agentStatus", "a", "working");
    advance(S * 2);
    expect(runtime.slept).toEqual([]);
    runtime.agents.set("a", { status: "idle", queueItems: ["next"] });
    hub.emit("agentStatus", "a", "idle");
    advance(S * 2);
    expect(runtime.slept).toEqual([]);
    runtime.agents.set("a", { status: "idle", queueItems: [] });
    runtime.holds.set("a", 1);
    hub.emit("holdsChanged", "a", 1);
    advance(S * 2);
    expect(runtime.slept).toEqual([]);
    runtime.holds.set("a", 0);
    hub.emit("holdsChanged", "a", 0);
    advance(S - 1);
    expect(runtime.slept).toEqual([]);
    advance(2);
    expect(runtime.slept).toEqual(["a"]);
  });

  test("a command in the background or a wakeup booked under an idle agent keeps it awake; the clock starts when it ends", () => {
    const { runtime, hub, advance } = make();
    runtime.agents.set("a", { status: "working", queueItems: [] });
    hub.emit("agentStatus", "a", "working");
    // the turn ends with the command still running: the status drops, the row stays held
    runtime.agents.set("a", { status: "idle", queueItems: [], holding: 1 });
    hub.emit("agentStatus", "a", "idle");
    hub.emit("agentHolding", "a");
    advance(S * 3);
    expect(runtime.slept).toEqual([]);
    runtime.agents.set("a", { status: "idle", queueItems: [], holding: 0 });
    hub.emit("agentHolding", "a");
    advance(S - 1);
    expect(runtime.slept).toEqual([]);
    advance(2);
    expect(runtime.slept).toEqual(["a"]);
  });

  test("a proc still starting is not put to sleep; it sleeps once it runs", () => {
    const { runtime, hub, advance } = make();
    runtime.up("a", "starting");
    hub.emit("worktreesChanged");
    advance(S * 2);
    expect(runtime.slept).toEqual([]);
    runtime.up("a", "running");
    hub.emit("proc", "a", { name: "web", command: "true", port: 1, status: "running" });
    advance(1);
    expect(runtime.slept).toEqual(["a"]);
  });

  test("a request to the preview starts the clock over", () => {
    const { runtime, hub, advance } = make();
    advance(S - 1);
    hub.emit("previewRequest", "a");
    advance(2);
    expect(runtime.slept).toEqual([]);
    advance(S);
    expect(runtime.slept).toEqual(["a"]);
  });

  test("off never sleeps on the clock", () => {
    const { runtime, advance, timers } = make({ sleepMs: null });
    advance(S * 100);
    expect(runtime.slept).toEqual([]);
    expect(timers).toEqual([]);
  });

  test("the default is two hours here and five minutes in the cloud; the variable overrides both", () => {
    expect(sleepMsFrom(undefined, false)).toBe(2 * 60 * 60_000);
    expect(sleepMsFrom(undefined, true)).toBe(5 * 60_000);
    expect(sleepMsFrom("15000", true)).toBe(15_000);
    expect(sleepMsFrom("off", false)).toBeNull();
    expect(sleepMsFrom("nonsense", false)).toBe(2 * 60 * 60_000);
    expect(humanMs(2 * 60 * 60_000)).toBe("2 h");
    expect(humanMs(5 * 60_000)).toBe("5 min");
    expect(humanMs(90 * 60_000)).toBe("90 min");
    expect(humanMs(15_000)).toBe("15 s");
  });

  test("a removed worktree drops out; its timer never fires", () => {
    const { policy, runtime, hub, state, advance } = make();
    policy.view("tab", "a");
    policy.view("tab", null);
    state.removeWorktree("a");
    hub.emit("worktreesChanged");
    advance(S * 2);
    expect(runtime.slept).toEqual([]);
  });
});

describe("IdlePolicy and the spare", () => {
  const withSpare = () => make({ worktrees: [row("a"), row("b"), row("s", { kind: "spare" })] });

  test("viewing a worktree brings its repo's spare up behind it, and keeps it awake", async () => {
    const { policy, runtime, advance, woken, warmed, settle } = withSpare();
    policy.view("tab", "a");
    await settle();
    expect(woken).toEqual(["a", "s"]);
    expect(warmed).toEqual(["r"]);
    // the spare waited on the viewed worktree's port before starting
    expect(runtime.awaited).toEqual([["a", 3000]]);
    advance(S * 3);
    // b, never shown, sleeps on its own clock; the shown one and the spare do not
    expect(runtime.slept).toEqual(["b"]);
  });

  test("the spare sleeps on its repo's clock: when the last sibling is left, and not before", async () => {
    const { policy, runtime, hub, advance, settle } = withSpare();
    policy.view("tab", "a");
    await settle();
    policy.view("tab", "b");
    await settle();
    advance(S + 1);
    // a slept, b is shown, the spare rests with the repo
    expect(runtime.slept).toEqual(["a"]);
    policy.view("tab", null);
    advance(S + 1);
    expect(runtime.slept.sort()).toEqual(["a", "b", "s"]);
    // back up: activity on a sibling, a request to its preview say, is the spare's activity too
    policy.view("tab", "b");
    await settle();
    policy.view("tab", null);
    advance(S - 1);
    hub.emit("previewRequest", "b");
    advance(S - 1);
    expect(runtime.slept.filter((id) => id === "s")).toHaveLength(1);
    advance(2);
    expect(runtime.slept.filter((id) => id === "s")).toHaveLength(2);
  });
});

describe("IdlePolicy under memory pressure", () => {
  const tight: MemorySignal = { tight: true, hard: false, why: "memory pressure warn with 9% available" };
  const fine: MemorySignal = { tight: false, hard: false, why: "memory pressure warn with 42% available" };

  test("main is shown while a worktree reaching its shared tier is, wakes with it, and sleeps after it", () => {
    const m = row("m", { kind: "main" });
    const { policy, runtime, advance, woken, hub } = make({ worktrees: [m, row("a")] });
    runtime.borrowing.add("a");
    policy.view("tab", "a");
    expect(woken).toEqual(["a", "m"]);
    advance(S * 3);
    expect(runtime.slept).toEqual([]);
    policy.view("tab", null);
    advance(S + 1);
    // the borrower goes first; main is never put to sleep under an awake borrower
    expect(runtime.slept).toEqual(["a"]);
    // what the registry emits once a copy is asleep, which is when main's clock can arm
    hub.emit("worktreesChanged");
    advance(S + 1);
    expect(runtime.slept).toEqual(["a", "m"]);
  });

  test("a worktree running the shared tier itself leaves main to its own clock", () => {
    const m = row("m", { kind: "main" });
    const { policy, runtime, advance, woken } = make({ worktrees: [m, row("a")] });
    policy.view("tab", "a");
    expect(woken).toEqual(["a"]);
    advance(S + 1);
    expect(runtime.slept).toEqual(["m"]);
  });

  test("the least recently used idle worktree sleeps, one per check; viewed and held ones never", async () => {
    const { policy, runtime, hub, advance } = make({
      worktrees: [row("a"), row("b"), row("c"), row("d")],
      memory: async () => tight,
    });
    policy.view("tab", "a");
    advance(10);
    hub.emit("previewRequest", "b");
    advance(10);
    hub.emit("previewRequest", "c");
    runtime.holds.set("d", 1);
    await policy.checkPressure();
    expect(runtime.slept).toEqual(["b"]);
    expect(runtime.why.get("b")).toBe("short of memory");
    await policy.checkPressure();
    expect(runtime.slept).toEqual(["b", "c"]);
    // nothing left that may sleep: a is shown and d is held
    await policy.checkPressure();
    expect(runtime.slept).toEqual(["b", "c"]);
  });

  test("while a copy put down for memory is still stopping, no other is picked and a run keeps waiting", async () => {
    const { policy, runtime } = make({ worktrees: [row("a"), row("b")], memory: async () => tight });
    await policy.checkPressure();
    expect(runtime.slept).toEqual(["a"]);
    // its command has a long stopTimeout and is still saving: the memory it frees is still to come
    runtime.procs.get("a")!.dying = true;
    await policy.checkPressure();
    await policy.checkPressure();
    expect(runtime.slept).toEqual(["a"]);
    expect(policy.short()).toBe(tight.why);
    // gone, and memory still short: the next one follows as it always did
    runtime.procs.get("a")!.dying = false;
    await policy.checkPressure();
    expect(runtime.slept).toEqual(["a", "b"]);
  });

  test("a hard signal sleeps three per check, least recently used first", async () => {
    const { policy, runtime } = make({
      worktrees: [row("a"), row("b"), row("c"), row("d"), row("e")],
      memory: async () => ({ ...tight, hard: true }),
    });
    policy.view("tab", "b");
    await policy.checkPressure();
    expect(runtime.slept).toEqual(["a", "c", "d"]);
    await policy.checkPressure();
    expect(runtime.slept).toEqual(["a", "c", "d", "e"]);
  });

  test("a run waits while the check still has a worktree to sleep, and goes once nothing is left", async () => {
    const { policy, runtime } = make({ worktrees: [row("a"), row("b"), row("c")], memory: async () => tight });
    // nothing read yet: nothing to wait on
    expect(policy.short()).toBeNull();
    await policy.eased();
    await policy.checkPressure();
    expect(runtime.slept).toEqual(["a"]);
    expect(policy.short()).toBe(tight.why);
    let gone = false;
    const waiting = policy.eased().then(() => {
      gone = true;
    });
    // something waits on the memory now, so the check frees at the hard rate
    await policy.checkPressure();
    expect(runtime.slept).toEqual(["a", "b", "c"]);
    await Bun.sleep(1);
    expect(gone).toBe(false);
    // still short, and nothing left to put down: waiting longer frees nothing
    await policy.checkPressure();
    await waiting;
    expect(policy.short()).toBeNull();
  });

  test("a row that came back up and is picked again holds no run", async () => {
    const { policy, runtime } = make({ memory: async () => tight });
    await policy.checkPressure();
    expect(policy.short()).toBe(tight.why);
    const waiting = policy.eased();
    // a request woke it; it is the one row there is, so the next check takes it down again
    const procs = runtime.procs.get("a");
    if (procs) procs.asleep = false;
    for (const s of procs?.states ?? []) s.status = "running";
    await policy.checkPressure();
    expect(runtime.slept).toEqual(["a", "a"]);
    await waiting;
    expect(policy.short()).toBeNull();
  });

  test("a waiting run goes at the check that reads memory as eased", async () => {
    let signal: MemorySignal | null = tight;
    const { policy } = make({ worktrees: [row("a"), row("b")], memory: async () => signal });
    await policy.checkPressure();
    const waiting = policy.eased();
    signal = fine;
    await policy.checkPressure();
    await waiting;
    expect(policy.short()).toBeNull();
    // and at one that could not read at all
    signal = tight;
    await policy.checkPressure();
    const again = policy.eased();
    signal = null;
    await policy.checkPressure();
    await again;
  });

  test("a check whose read throws lets what waits go", async () => {
    let broken = false;
    const { policy } = make({
      worktrees: [row("a"), row("b")],
      memory: async () => {
        if (broken) throw new Error("no reading");
        return tight;
      },
    });
    await policy.checkPressure();
    const waiting = policy.eased();
    broken = true;
    await expect(policy.checkPressure()).rejects.toThrow("no reading");
    await waiting;
    expect(policy.short()).toBeNull();
  });

  test("one check at a time: a second asked for while the first is reading does nothing", async () => {
    let reads = 0;
    let answer: (s: MemorySignal) => void = () => {};
    const { policy, runtime } = make({
      worktrees: [row("a"), row("b")],
      memory: () => {
        reads++;
        return new Promise<MemorySignal>((r) => {
          answer = r;
        });
      },
    });
    const first = policy.checkPressure();
    await policy.checkPressure();
    expect(reads).toBe(1);
    answer(tight);
    await first;
    expect(runtime.slept).toEqual(["a"]);
  });

  test("a machine that is fine sleeps nothing", async () => {
    const { policy, runtime } = make({
      memory: async () => fine,
    });
    await policy.checkPressure();
    expect(runtime.slept).toEqual([]);
  });

  test("a platform with no reading sleeps nothing", async () => {
    const { policy, runtime } = make({ memory: async () => null });
    await policy.checkPressure();
    expect(runtime.slept).toEqual([]);
  });

  test("costs are sampled per awake worktree and cleared when it sleeps", async () => {
    const { policy, runtime, advance } = make({
      worktrees: [row("a"), row("b")],
      costs: async (pgids) => new Map(pgids.map((g) => [g, g * 10])),
    });
    await policy.sampleCosts();
    expect(policy.costs()).toEqual({ a: "a".charCodeAt(0) * 10, b: "b".charCodeAt(0) * 10 });
    advance(S + 1);
    expect(runtime.slept.sort()).toEqual(["a", "b"]);
    expect(policy.costs()).toEqual({});
  });
});

describe("IdlePolicy wakes", () => {
  test("a turn settling wakes a worktree someone looked at recently, and not one nobody has", () => {
    const { policy, hub, woken, advance } = make({ worktrees: [row("a"), row("b")] });
    policy.view("tab", "a");
    policy.view("tab", null);
    woken.length = 0;
    hub.emit("turnSettled", "a", { at: 0, end: "done", facts: { turns: 1, edits: 0, toolErrors: 0 } });
    hub.emit("turnSettled", "b", { at: 0, end: "done", facts: { turns: 1, edits: 0, toolErrors: 0 } });
    expect(woken).toEqual(["a"]);
    // past the window, a is no longer worth a boot either
    advance(S + 1);
    woken.length = 0;
    hub.emit("turnSettled", "a", { at: 0, end: "done", facts: { turns: 1, edits: 0, toolErrors: 0 } });
    expect(woken).toEqual([]);
  });

  test("the view stamp follows a tab that stays: refreshed on the minute tick, on leaving, and at shutdown", async () => {
    const { policy, state, advance } = make({ worktrees: [row("a"), row("b")] });
    policy.view("t1", "a");
    policy.view("t2", "b");
    expect(state.worktree("a")?.viewedAt).toBe(1_000_000);
    advance(S * 3);
    // the cost sample's tick, while both tabs sit where they are
    await policy.sampleCosts();
    expect(state.worktree("a")?.viewedAt).toBe(1_000_000 + S * 3);
    expect(state.worktree("b")?.viewedAt).toBe(1_000_000 + S * 3);
    advance(S);
    policy.view("t1", null);
    expect(state.worktree("a")?.viewedAt).toBe(1_000_000 + S * 4);
    advance(S);
    policy.shutdown();
    expect(state.worktree("a")?.viewedAt).toBe(1_000_000 + S * 4);
    expect(state.worktree("b")?.viewedAt).toBe(1_000_000 + S * 5);
    expect(policy.recentlyViewed("b")).toBe(true);
  });

  test("boot brings back what was viewed inside the window, newest first, one behind the other", async () => {
    const now = 1_000_000;
    const { policy, woken, runtime, settle } = make({
      worktrees: [
        row("old", { viewedAt: now - S - 1 }),
        row("newer", { viewedAt: now - 100 }),
        row("newest", { viewedAt: now - 10 }),
        row("never"),
        row("s", { kind: "spare", viewedAt: now }),
      ],
    });
    policy.boot();
    await settle();
    expect(woken).toEqual(["newest", "newer"]);
    expect(runtime.awaited).toEqual([
      ["newest", 3000],
      ["newer", 3000],
    ]);
  });
});

describe("IdlePolicy settled", () => {
  test("resolves at once with nothing queued, and after the last queued wake once there is one", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    class Gated extends FakeRuntime {
      override async awaitPreview(id: string, ms: number) {
        await gate;
        return super.awaitPreview(id, ms);
      }
    }
    const runtime = new Gated();
    const { policy, woken } = make({ runtime, worktrees: [row("a", { viewedAt: 1_000_000 - 10 })] });
    runtime.up("a");
    await policy.settled();
    policy.boot();
    let done = false;
    const waiting = policy.settled().then(() => {
      done = true;
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(woken).toEqual(["a"]);
    expect(done).toBe(false);
    release();
    await waiting;
    expect(done).toBe(true);
  });
});
