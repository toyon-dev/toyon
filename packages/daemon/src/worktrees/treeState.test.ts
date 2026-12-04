import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sh, tmpRepo } from "../../test/helpers/tmp-repo.ts";
import { Hub } from "../core/hub.ts";
import { waitingFor } from "../core/limiter.ts";
import { gitSpawns } from "../core/metrics.ts";
import { GIT } from "../git/exec.ts";
import type { ReadableWorktree } from "./service.ts";
import { type CoreRead, FLOOR_MS, REST_FACTOR, SAVE_GAP_MS, TreeState, type TreeStateDeps } from "./treeState.ts";

/** a core read answered by hand, so a test can mark the tree while a read is out */
function gated() {
  const reads: string[] = [];
  const gates: Array<(c: CoreRead) => void> = [];
  return {
    reads,
    readCore: (r: ReadableWorktree) => {
      reads.push(r.id);
      return new Promise<CoreRead>((resolve) => gates.push(resolve));
    },
    answer: (c: CoreRead) => {
      const g = gates.shift();
      if (!g) throw new Error("no read waiting");
      g(c);
    },
    waiting: () => gates.length,
  };
}

const core = (signature: string, files: string[] = [], ahead?: number): CoreRead => ({
  files: files.map((path) => ({ path, xy: " M" })),
  ...(ahead === undefined ? {} : { ahead, behind: 0 }),
  head: "h1",
  folded: new Set(),
  signature,
});

function world(over: Partial<TreeStateDeps> = {}) {
  const hub = new Hub();
  const frames: string[] = [];
  let rows = 0;
  hub.on("treeChanged", (id) => frames.push(id));
  hub.on("worktreesChanged", () => rows++);
  const interested = new Set<string>();
  const shown = new Set<string>();
  const going = new Set<string>();
  const g = gated();
  const readable = (id: string): ReadableWorktree | null =>
    id.startsWith("gone")
      ? null
      : ({
          id,
          repoId: "r",
          path: `/nowhere/${id}`,
          name: id,
          defaultBranch: "main",
          base: "main",
          wt: { kind: "worktree" },
        } as never);
  let now = 1_000_000;
  const deps: TreeStateDeps = {
    hub,
    readable,
    going: (id) => going.has(id),
    interested: (id) => interested.has(id),
    shown: (id) => shown.has(id),
    live: () => false,
    opOut: () => false,
    trunkBehind: async () => ({}),
    prOpen: () => false,
    afterCore: async () => false,
    rowsOf: () => ["a", "b", "c"],
    readCore: g.readCore,
    readExtras: async (_r, c) => ({ counts: new Map(c.files.map((f) => [f.path, { add: 1, del: 0 }])) }),
    now: () => now,
    editDelayMs: 20,
    shellQuietMs: 40,
    ...over,
  };
  const tree = new TreeState(deps);
  return { tree, hub, frames, rows: () => rows, interested, shown, going, g, tick: (ms: number) => (now += ms) };
}

const flush = () => Bun.sleep(0);

describe("TreeState", () => {
  test("a read is kept, a second ask joins it after the tree is read again, and a row read once with no mark is not read again", async () => {
    const w = world();
    const one = w.tree.refresh("a");
    // the second ask marks the tree: the read out answers for the tree before the ask
    const two = w.tree.refresh("a");
    expect(w.g.reads).toEqual(["a"]);
    w.g.answer(core("s0", ["x"]));
    await flush();
    expect(w.g.reads).toEqual(["a", "a"]);
    w.g.answer(core("s1", ["x"]));
    expect((await one)?.version).toBe(1);
    expect((await two)?.version).toBe(1);
    expect(w.tree.counts("a")).toEqual({ dirty: 1 });
    expect(w.tree.refreshStale(["a"])).toBeNull();
    // a frame built later reads nothing for it
    expect(w.g.reads).toHaveLength(2);
  });

  test("a mark landing mid-read reads again, and the first answer is never stored", async () => {
    const w = world();
    const read = w.tree.refresh("a");
    w.tree.invalidate("a");
    w.g.answer(core("old", ["x"]));
    await flush();
    expect(w.tree.get("a")).toBeUndefined();
    expect(w.g.reads).toEqual(["a", "a"]);
    w.g.answer(core("new", ["x", "y"]));
    expect((await read)?.core.files).toHaveLength(2);
    expect(w.tree.get("a")?.version).toBe(1);
  });

  test("the same tree read again bumps nothing; a new one is a new version with a frame for a subscriber", async () => {
    const w = world();
    w.interested.add("a");
    const first = w.tree.refresh("a");
    w.g.answer(core("s1", ["x"]));
    await first;
    await w.tree.settled();
    // the core frame, then the extras frame once they were read
    expect(w.frames).toEqual(["a", "a"]);
    expect(w.tree.get("a")?.version).toBe(2);
    expect(w.tree.frame("a")?.files).toEqual([{ path: "x", xy: " M", add: 1, del: 0 }]);
    const again = w.tree.refresh("a");
    w.g.answer(core("s1", ["x"]));
    expect((await again)?.moved).toBe(false);
    await w.tree.settled();
    expect(w.frames).toHaveLength(2);
    expect(w.tree.get("a")?.version).toBe(2);
    const moved = w.tree.refresh("a");
    w.g.answer(core("s2", ["x", "y"]));
    expect((await moved)?.moved).toBe(true);
    await w.tree.settled();
    expect(w.frames).toHaveLength(4);
    expect(w.tree.get("a")?.version).toBe(4);
  });

  test("no extras are read for a row nobody is subscribed to, and interest arriving reads them", async () => {
    const w = world();
    const read = w.tree.refresh("a");
    w.g.answer(core("s1", ["x"]));
    await read;
    await w.tree.settled();
    expect(w.frames).toEqual([]);
    expect(w.tree.get("a")?.extras).toBeUndefined();
    w.interested.add("a");
    const frame = await w.tree.current("a", 100);
    expect(frame?.extras).toEqual({ committed: [] });
    expect(frame?.files[0]?.add).toBe(1);
  });

  test("a core that moves while the extras are out drops them and reads them for the new core", async () => {
    const extrasGates: Array<() => void> = [];
    const w = world({
      readExtras: (_r, c) =>
        new Promise((resolve) =>
          extrasGates.push(() => resolve({ counts: new Map(c.files.map((f) => [f.path, { add: 2, del: 0 }])) })),
        ),
    });
    w.interested.add("a");
    const read = w.tree.refresh("a");
    w.g.answer(core("s1", ["x"]));
    await read;
    await flush();
    expect(extrasGates).toHaveLength(1);
    const moved = w.tree.refresh("a");
    w.g.answer(core("s2", ["x", "y"]));
    await moved;
    expect(w.tree.get("a")?.version).toBe(2);
    extrasGates.shift()?.();
    await flush();
    await flush();
    // the stale extras were dropped, and the run for the new core is out
    expect(w.tree.get("a")?.extras).toBeUndefined();
    expect(extrasGates).toHaveLength(1);
    extrasGates.shift()?.();
    await w.tree.settled();
    expect(w.tree.get("a")?.extras?.counts.get("y")).toEqual({ add: 2, del: 0 });
    expect(w.tree.get("a")?.version).toBe(3);
  });

  test("a side effect that moved the tree reads once more before anything is published", async () => {
    let calls = 0;
    const w = world({ afterCore: async () => ++calls === 1 });
    w.interested.add("a");
    const read = w.tree.refresh("a");
    w.g.answer(core("before", ["x"]));
    await flush();
    expect(w.frames).toEqual([]);
    expect(w.g.reads).toEqual(["a", "a"]);
    w.g.answer(core("after", []));
    expect((await read)?.core.files).toEqual([]);
    await w.tree.settled();
    // the tree after the landing is what went out: its core frame and its extras, nothing before
    expect(w.frames).toEqual(["a", "a"]);
    expect(w.tree.frame("a")?.files).toEqual([]);
  });

  test("a row on its way out is neither read nor published", async () => {
    const w = world();
    const read = w.tree.refresh("a");
    w.going.add("a");
    w.g.answer(core("s1", ["x"]));
    expect(await read).toBeNull();
    expect(w.tree.get("a")).toBeUndefined();
    expect(await w.tree.refresh("a")).toBeNull();
    expect(w.g.reads).toEqual(["a"]);
  });

  test("a failed read keeps the last record and says so once", async () => {
    let fail = false;
    const w = world({
      readCore: (r) => (fail ? Promise.reject(new Error("no such directory")) : w.g.readCore(r)),
    });
    const first = w.tree.refresh("a");
    w.g.answer(core("s1", ["x"]));
    await first;
    fail = true;
    expect(await w.tree.refresh("a")).toBeNull();
    const rec = w.tree.get("a");
    expect(rec?.core.files).toHaveLength(1);
    expect(rec?.failedAt).toBeDefined();
    expect(rec?.failures).toBe(1);
    expect(w.tree.counts("a")).toEqual({ dirty: 1 });
  });

  test("a marked row nobody looks at waits for the floor, which reads a few of the oldest per frame", async () => {
    const w = world({ floorBatch: 2 });
    for (const id of ["a", "b", "c", "d"]) {
      const read = w.tree.refresh(id);
      w.g.answer(core(`${id}1`));
      await read;
      w.tick(1000);
    }
    expect(w.tree.refreshStale(["a", "b", "c", "d"])).toBeNull();
    w.tree.invalidateAll();
    expect(w.g.reads).toHaveLength(4);
    const batch = w.tree.refreshStale(["a", "b", "c", "d"]);
    expect(batch).not.toBeNull();
    // the two marked longest ago; the mark is the same instant for all, so the oldest read first
    expect(w.g.reads.slice(4)).toEqual(["a", "b"]);
    w.g.answer(core("a2", ["x"]));
    w.g.answer(core("b1"));
    expect(await batch).toBe(true);
    const rest = w.tree.refreshStale(["a", "b", "c", "d"]);
    expect(w.g.reads.slice(6)).toEqual(["c", "d"]);
    w.g.answer(core("c1"));
    w.g.answer(core("d1"));
    expect(await rest).toBe(false);
    expect(w.tree.refreshStale(["a", "b", "c", "d"])).toBeNull();
  });

  test("a stale-all reads the rows someone looks at now and announces a moved number", async () => {
    const w = world();
    const read = w.tree.refresh("a");
    w.g.answer(core("s1"));
    await read;
    w.shown.add("a");
    w.tree.invalidateAll();
    expect(w.g.reads).toEqual(["a", "a"]);
    w.g.answer(core("s2", ["x"]));
    await w.tree.settled();
    expect(w.rows()).toBe(1);
  });

  test("edits within the wait read once; a settled turn reads at once and takes the wait with it", async () => {
    const w = world();
    w.tree.signal("a", "edit");
    w.tree.signal("a", "edit");
    expect(w.g.reads).toEqual([]);
    await Bun.sleep(30);
    expect(w.g.reads).toEqual(["a"]);
    w.g.answer(core("s1", ["x"]));
    await w.tree.settled();
    expect(w.rows()).toBe(1);
    w.tree.signal("a", "edit");
    w.tree.signal("a", "now");
    await flush();
    expect(w.g.reads).toEqual(["a", "a"]);
    w.g.answer(core("s1", ["x"]));
    await w.tree.settled();
    expect(w.rows()).toBe(1);
    await Bun.sleep(30);
    expect(w.g.reads).toHaveLength(2);
  });

  test("shell output streaming past an agent's edit does not push the edit's read out", async () => {
    const w = world();
    w.tree.signal("a", "edit");
    w.tree.signal("a", "shell");
    await Bun.sleep(30);
    expect(w.g.reads).toEqual(["a"]);
    w.g.answer(core("s1"));
    await w.tree.settled();
    // the other way round the sooner wait stands too
    w.tree.signal("a", "shell");
    w.tree.signal("a", "edit");
    await Bun.sleep(30);
    expect(w.g.reads).toEqual(["a", "a"]);
    w.g.answer(core("s1"));
    await w.tree.settled();
  });

  test("main moving marks every row of the repo and reads only the ones someone looks at", async () => {
    const w = world();
    for (const id of ["a", "b"]) {
      const read = w.tree.refresh(id);
      w.g.answer(core(`${id}1`));
      await read;
    }
    w.shown.add("b");
    w.hub.emit("repoTick", "r");
    await flush();
    expect(w.g.reads).toEqual(["a", "b", "b"]);
    expect(w.tree.get("a")?.staleSince).toBeDefined();
    w.g.answer(core("b2", ["x"]));
    await w.tree.settled();
    expect(w.tree.get("b")?.staleSince).toBeUndefined();
  });

  test("reads take turns in the slots, the rows someone looks at in their own", async () => {
    const w = world({ slots: { fg: 1, bg: 1, extras: 1 } });
    w.interested.add("hot");
    w.tree.refresh("a");
    w.tree.refresh("b");
    w.tree.refresh("c");
    w.tree.refresh("hot");
    await flush();
    expect(waitingFor("tree:bg")).toBe(2);
    expect(waitingFor("tree:fg")).toBe(0);
    expect(w.g.reads).toEqual(["a", "hot"]);
    w.g.answer(core("a1"));
    w.g.answer(core("h1"));
    await flush();
    expect(w.g.reads).toEqual(["a", "hot", "b"]);
    w.g.answer(core("b1"));
    await flush();
    w.g.answer(core("c1"));
    await w.tree.settled();
    expect(waitingFor("tree:bg")).toBe(0);
  });

  test("main moving under a read nobody waits on keeps the numbers, still marked, and reads once", async () => {
    const w = world();
    const first = w.tree.refresh("a");
    w.g.answer(core("s1", [], 1));
    await first;
    w.tick(FLOOR_MS + 1);
    const floor = w.tree.refreshStale(["a"]);
    w.hub.emit("repoTick", "r");
    w.g.answer(core("s2", [], 2));
    expect(await floor).toBe(true);
    // the read is kept and not run again, and the mark stands for the floor's next pass
    expect(w.g.reads).toEqual(["a", "a"]);
    expect(w.tree.counts("a")).toEqual({ ahead: 2, behind: 0, dirty: 0 });
    expect(w.tree.get("a")?.staleSince).toBeDefined();
    const again = w.tree.refreshStale(["a"]);
    w.g.answer(core("s2", [], 2));
    await again;
    expect(w.tree.get("a")?.staleSince).toBeUndefined();
  });

  test("main moving under a read of a row a tab shows reads it again", async () => {
    const w = world();
    w.shown.add("a");
    const read = w.tree.refresh("a");
    w.hub.emit("repoTick", "r");
    w.g.answer(core("old", [], 1));
    await flush();
    expect(w.tree.get("a")).toBeUndefined();
    w.g.answer(core("new", [], 2));
    expect((await read)?.core.ahead).toBe(2);
    await w.tree.settled();
  });

  test("a subscription is not a look: main moving leaves a subscribed row to the floor", async () => {
    const w = world();
    const read = w.tree.refresh("a");
    w.g.answer(core("s1"));
    await read;
    w.interested.add("a");
    w.hub.emit("repoTick", "r");
    w.tree.invalidateAll();
    await flush();
    expect(w.g.reads).toEqual(["a"]);
    const floor = w.tree.refreshStale(["a"]);
    expect(w.g.reads).toEqual(["a", "a"]);
    w.g.answer(core("s2", ["x"]));
    await floor;
    await w.tree.settled();
    // the subscriber still gets the frame, at the floor's pace
    expect(w.frames).toContain("a");
  });

  test("a row no rail draws is left as last read by the clock and by main, and read for a mark of its own", async () => {
    const w = world();
    const undrawn = () => false;
    // never read: nothing shows the badge it would fill
    expect(w.tree.refreshStale(["a"], undrawn)).toBeNull();
    const first = w.tree.refresh("a");
    w.g.answer(core("s1"));
    await first;
    w.tick(FLOOR_MS + 1);
    w.hub.emit("repoTick", "r");
    w.tree.invalidateAll();
    expect(w.tree.refreshStale(["a"], undrawn)).toBeNull();
    expect(w.g.reads).toEqual(["a"]);
    // its own tree moved: that is read wherever the row is
    w.tree.invalidate("a");
    const owed = w.tree.refreshStale(["a"], undrawn);
    expect(w.g.reads).toEqual(["a", "a"]);
    w.g.answer(core("s2", ["x"]));
    expect(await owed).toBe(true);
    expect(w.tree.refreshStale(["a"], undrawn)).toBeNull();
    // and a tab opening it reads what main moving left behind
    w.hub.emit("repoTick", "r");
    w.shown.add("a");
    const opened = w.tree.refreshStale(["a"], undrawn);
    expect(w.g.reads).toHaveLength(3);
    w.g.answer(core("s2", ["x"]));
    await opened;
    await w.tree.settled();
  });

  test("the floor rests a row for ten times what its read took; a look does not wait", async () => {
    const w = world();
    const first = w.tree.refresh("a");
    w.tick(60_000);
    w.g.answer(core("s1"));
    await first;
    w.tick(FLOOR_MS + 1);
    w.hub.emit("repoTick", "r");
    // marked and past the floor, and still inside the rest its one-minute read earned
    expect(w.tree.refreshStale(["a"])).toBeNull();
    w.tick(REST_FACTOR * 60_000 - FLOOR_MS);
    const floor = w.tree.refreshStale(["a"]);
    expect(w.g.reads).toEqual(["a", "a"]);
    w.tick(60_000);
    w.g.answer(core("s1"));
    await floor;
    w.hub.emit("repoTick", "r");
    expect(w.tree.refreshStale(["a"])).toBeNull();
    w.shown.add("a");
    const looked = w.tree.refreshStale(["a"]);
    expect(w.g.reads).toHaveLength(3);
    w.g.answer(core("s1"));
    await looked;
  });

  test("a read that keeps failing is asked for later each time, and main moving does not restart it", async () => {
    const fails: Array<() => void> = [];
    const w = world({ readCore: () => new Promise((_, reject) => fails.push(() => reject(new Error("gave up")))) });
    const read = w.tree.refreshStale(["a"]);
    // main moves while the read is out: a failure stands, and is not read again at once
    w.hub.emit("repoTick", "r");
    fails.shift()?.();
    expect(await read).toBe(false);
    expect(fails).toHaveLength(0);
    w.tick(FLOOR_MS - 1);
    expect(w.tree.refreshStale(["a"])).toBeNull();
    w.tick(2);
    const second = w.tree.refreshStale(["a"]);
    fails.shift()?.();
    await second;
    // twice the floor after the second miss
    w.tick(FLOOR_MS + 1);
    expect(w.tree.refreshStale(["a"])).toBeNull();
    w.tick(FLOOR_MS);
    expect(w.tree.refreshStale(["a"])).not.toBeNull();
    fails.shift()?.();
    await w.tree.settled();
  });

  test("a failed read is retried on its own only while a tab shows the row", async () => {
    const fails: Array<() => void> = [];
    const w = world({
      retryMs: [10],
      readCore: () => new Promise((_, reject) => fails.push(() => reject(new Error("gave up")))),
    });
    w.interested.add("a");
    const read = w.tree.refresh("a");
    fails.shift()?.();
    expect(await read).toBeNull();
    await Bun.sleep(30);
    expect(fails).toHaveLength(0);
    w.shown.add("a");
    const looked = w.tree.refresh("a");
    fails.shift()?.();
    expect(await looked).toBeNull();
    await Bun.sleep(30);
    expect(fails).toHaveLength(1);
    w.shown.delete("a");
    fails.shift()?.();
    await w.tree.settled();
  });
});

describe("which read may save git's index", () => {
  /** reads that each take `cost` on the clock, with whether each was let to save */
  function timed(cost: number, over: Partial<TreeStateDeps> = {}) {
    const saves: boolean[] = [];
    const w = world({
      readCore: async (_r, opts) => {
        saves.push(opts.save);
        w.tick(cost);
        return core(`s${saves.length}`);
      },
      ...over,
    });
    return { w, saves, read: () => w.tree.refresh("a") };
  }

  test("a slow read lets the next one save, and then none until the gap has passed", async () => {
    const { w, saves, read } = timed(2_000);
    await read();
    await read();
    await read();
    expect(saves).toEqual([false, true, false]);
    w.tick(SAVE_GAP_MS);
    await read();
    expect(saves).toEqual([false, true, false, true]);
  });

  test("a row whose reads are fast never saves", async () => {
    const { w, saves, read } = timed(200);
    await read();
    w.tick(SAVE_GAP_MS);
    await read();
    await read();
    expect(saves).toEqual([false, false, false]);
  });

  test("not while the agent is mid-turn, and not while an op is out on the row", async () => {
    let live = true;
    let opOut = false;
    const { saves, read } = timed(2_000, { live: () => live, opOut: () => opOut });
    await read();
    await read();
    live = false;
    opOut = true;
    await read();
    expect(saves).toEqual([false, false, false]);
    opOut = false;
    await read();
    expect(saves).toEqual([false, false, false, true]);
  });
});

describe("the core read, against a real repo", () => {
  const { repo, cleanup } = tmpRepo();
  afterAll(cleanup);
  const reader = (path: string, wt: { kind: "worktree"; plan?: string } = { kind: "worktree" }) => {
    const tree = new TreeState({
      hub: new Hub(),
      readable: (id) => ({ id, repoId: "r", path, name: id, defaultBranch: "main", base: "main", wt }) as never,
      going: () => false,
      interested: () => false,
      shown: () => false,
      live: () => false,
      opOut: () => false,
      trunkBehind: async () => ({}),
      prOpen: () => false,
      afterCore: async () => false,
      rowsOf: () => ["a"],
    });
    return async () => {
      const before = { ...gitSpawns };
      const read = await tree.refresh("a");
      const core = read?.core;
      const spawned = Object.entries(gitSpawns).flatMap(([cmd, n]) => {
        const d = n - (before[cmd] ?? 0);
        return d ? [[cmd, d] as const] : [];
      });
      return { core, version: read?.version, spawned: Object.fromEntries(spawned) };
    };
  };

  test("the commit and the branch come with the status: three git processes, none asked for either", async () => {
    sh(repo, GIT, "checkout", "-q", "-b", "feat");
    writeFileSync(join(repo, "a.txt"), "one\n");
    sh(repo, GIT, "add", "-A");
    sh(repo, GIT, "commit", "-q", "-m", "one");
    writeFileSync(join(repo, "b.txt"), "two\n");
    const read = reader(repo);
    // the first read of a tree also asks how the repo shows untracked files, and that answer is
    // kept: every read after it is the three
    expect((await read()).spawned).toEqual({ "config --get": 1, "status --porcelain=v2": 1, "rev-list --count": 2 });
    const { core, spawned } = await read();
    expect(core).toEqual({
      files: [{ path: "b.txt", xy: "??" }],
      ahead: 1,
      behind: 0,
      head: sh(repo, GIT, "rev-parse", "HEAD"),
      branch: "feat",
    });
    expect(spawned).toEqual({ "status --porcelain=v2": 1, "rev-list --count": 2 });
  });

  test("a detached head reads its commit and no branch", async () => {
    sh(repo, GIT, "checkout", "-q", "--detach");
    const { core } = await reader(repo)();
    expect(core?.head).toBe(sh(repo, GIT, "rev-parse", "HEAD"));
    expect(core).not.toHaveProperty("branch");
    expect(core?.ahead).toBe(1);
  });

  test("a repo with no commits reads its branch and no commit", async () => {
    const empty = join(dirname(repo), "empty");
    sh(dirname(repo), GIT, "init", "-q", "-b", "main", empty);
    writeFileSync(join(empty, "a.txt"), "one\n");
    const { core } = await reader(empty)();
    expect(core).toEqual({ files: [{ path: "a.txt", xy: "??" }], ahead: 0, behind: 0, branch: "main" });
  });

  test("an edit to the plan file is a new state, though git has no entry for it", async () => {
    const dir = join(dirname(repo), "planning");
    sh(dirname(repo), GIT, "init", "-q", "-b", "main", dir);
    writeFileSync(join(dir, "a.txt"), "one\n");
    const plan = ".toyon/plans/draft-quiet-owl.md";
    mkdirSync(join(dir, ".toyon", "plans"), { recursive: true });
    mkdirSync(join(dir, ".git", "info"), { recursive: true });
    appendFileSync(join(dir, ".git", "info", "exclude"), ".toyon/plans/\n");
    writeFileSync(join(dir, plan), "# draft\n");
    const wt: { kind: "worktree"; plan?: string } = { kind: "worktree" };
    const read = reader(dir, wt);
    expect((await read()).version).toBe(1);
    // a file under the plans folder that the record does not name moves nothing
    writeFileSync(join(dir, plan), "# draft\n\nstep one\n");
    expect((await read()).version).toBe(1);
    // named as the plan, it is part of the state: the pane it is open in reads it again
    wt.plan = plan;
    expect((await read()).version).toBe(2);
    writeFileSync(join(dir, plan), "# draft\n\nstep one\n\nstep two\n");
    expect((await read()).version).toBe(3);
    expect((await read()).version).toBe(3);
  });
});

describe("ahead and behind, kept between reads", () => {
  const COUNTED = { "status --porcelain=v2": 1, "rev-list --count": 2 };
  const KEPT = { "status --porcelain=v2": 1 };

  /** a branch one commit ahead of main in a repo of its own, read as a row a tab shows */
  function row(base = "main") {
    const { repo, cleanup } = tmpRepo();
    sh(repo, GIT, "checkout", "-q", "-b", "feat");
    writeFileSync(join(repo, "a.txt"), "one\n");
    sh(repo, GIT, "add", "-A");
    sh(repo, GIT, "commit", "-q", "-m", "one");
    const hub = new Hub();
    let now = 1_000_000;
    const tree = new TreeState({
      hub,
      readable: (id) =>
        ({ id, repoId: "r", path: repo, name: id, defaultBranch: "main", base, wt: { kind: "worktree" } }) as never,
      going: () => false,
      interested: () => false,
      shown: () => true,
      live: () => false,
      opOut: () => false,
      trunkBehind: async () => ({}),
      prOpen: () => false,
      afterCore: async () => false,
      rowsOf: () => ["a"],
      now: () => now,
    });
    /** what a read ran for whatever `act` set off, and the counts the row ends with. Only the
     * read's own two commands: the tally is the process's, and a watcher another file left
     * running asks git about its refs on a timer. */
    const reading = async (act: () => unknown) => {
      const before = { ...gitSpawns };
      await act();
      await tree.settled();
      const spawned = Object.keys(COUNTED).flatMap((cmd) => {
        const d = (gitSpawns[cmd] ?? 0) - (before[cmd] ?? 0);
        return d ? [[cmd, d] as const] : [];
      });
      return { counts: tree.counts("a"), spawned: Object.fromEntries(spawned) };
    };
    return {
      repo,
      tree,
      hub,
      cleanup,
      reading,
      /** the read a signal of the row's own sets off: an edit, a settled turn */
      edit: () => reading(() => tree.signal("a", "now")),
      /** a commit on main with nobody told: the checkout stays on feat */
      mainMoves: () => {
        const tip = sh(repo, GIT, "commit-tree", "main^{tree}", "-p", "main", "-m", "on main");
        sh(repo, GIT, "update-ref", "refs/heads/main", tip);
      },
      tick: (ms: number) => {
        now += ms;
      },
    };
  }

  test("a read after an edit takes the counts the last one read, and git is asked for the status alone", async () => {
    const r = row();
    try {
      expect(await r.edit()).toEqual({ counts: { ahead: 1, behind: 0, dirty: 0 }, spawned: COUNTED });
      writeFileSync(join(r.repo, "b.txt"), "two\n");
      expect(await r.edit()).toEqual({ counts: { ahead: 1, behind: 0, dirty: 1 }, spawned: KEPT });
      writeFileSync(join(r.repo, "b.txt"), "two\nthree\n");
      expect(await r.edit()).toEqual({ counts: { ahead: 1, behind: 0, dirty: 1 }, spawned: KEPT });
    } finally {
      r.cleanup();
    }
  });

  test("a commit and a rewritten one are each counted, once", async () => {
    const r = row();
    try {
      await r.edit();
      writeFileSync(join(r.repo, "b.txt"), "two\n");
      sh(r.repo, GIT, "add", "-A");
      sh(r.repo, GIT, "commit", "-q", "-m", "two");
      expect(await r.edit()).toEqual({ counts: { ahead: 2, behind: 0, dirty: 0 }, spawned: COUNTED });
      expect((await r.edit()).spawned).toEqual(KEPT);
      // a rebase leaves the same work under another commit
      sh(r.repo, GIT, "commit", "-q", "--amend", "-m", "two, reworded");
      expect(await r.edit()).toEqual({ counts: { ahead: 2, behind: 0, dirty: 0 }, spawned: COUNTED });
      expect((await r.edit()).spawned).toEqual(KEPT);
    } finally {
      r.cleanup();
    }
  });

  test("main moving counts again once the repo says so, and the count is then kept against the new main", async () => {
    const r = row();
    try {
      await r.edit();
      r.mainMoves();
      expect(await r.reading(() => r.hub.emit("repoTick", "r"))).toEqual({
        counts: { ahead: 1, behind: 1, dirty: 0 },
        spawned: COUNTED,
      });
      expect(await r.edit()).toEqual({ counts: { ahead: 1, behind: 1, dirty: 0 }, spawned: KEPT });
    } finally {
      r.cleanup();
    }
  });

  test("a base that moved under every row, as a fetch or a land moves it, counts again", async () => {
    const r = row();
    try {
      await r.edit();
      r.mainMoves();
      expect(await r.reading(() => r.tree.invalidateAll())).toEqual({
        counts: { ahead: 1, behind: 1, dirty: 0 },
        spawned: COUNTED,
      });
      expect((await r.edit()).spawned).toEqual(KEPT);
    } finally {
      r.cleanup();
    }
  });

  test("an ask from outside counts again: an op may have moved the base before anything said so", async () => {
    const r = row();
    try {
      await r.edit();
      r.mainMoves();
      // nothing told the owner, so a signal's read still carries the count it kept
      expect(await r.edit()).toEqual({ counts: { ahead: 1, behind: 0, dirty: 0 }, spawned: KEPT });
      expect(await r.reading(() => r.tree.refresh("a"))).toEqual({
        counts: { ahead: 1, behind: 1, dirty: 0 },
        spawned: COUNTED,
      });
    } finally {
      r.cleanup();
    }
  });

  test("a kept count is no older than the floor lets a record get", async () => {
    const r = row();
    try {
      await r.edit();
      r.mainMoves();
      r.tick(FLOOR_MS - 1);
      expect((await r.edit()).spawned).toEqual(KEPT);
      r.tick(2);
      expect(await r.edit()).toEqual({ counts: { ahead: 1, behind: 1, dirty: 0 }, spawned: COUNTED });
    } finally {
      r.cleanup();
    }
  });

  test("a count git could not make is not kept", async () => {
    const r = row("no-such-branch");
    try {
      expect((await r.edit()).counts).toEqual({ ahead: 0, behind: 0, dirty: 0 });
      expect(await r.edit()).toEqual({ counts: { ahead: 0, behind: 0, dirty: 0 }, spawned: COUNTED });
    } finally {
      r.cleanup();
    }
  });
});
