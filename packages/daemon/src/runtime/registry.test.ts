import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOGIN_STREAM, type Remote, type RepoInfo, SHELL_STREAM, type WorktreeInfo } from "@toyon/shared";
import { fakeAgents, fakeFactories } from "../../test/helpers/fakes.ts";
import { tmpRepo } from "../../test/helpers/tmp-repo.ts";
import { UserError } from "../core/errors.ts";
import { Hub } from "../core/hub.ts";
import { StateStore } from "../core/state.ts";
import { type PortLease, pickProxyPort } from "./ports.ts";
import { oldestViewed, procUrlEnv, RuntimeRegistry, terminalEnv, worktreeEnv } from "./registry.ts";
import type { WorktreeProcs } from "./supervisor.ts";

const repo: RepoInfo = {
  id: "r",
  path: "/nowhere",
  name: "x",
  defaultBranch: "main",
  config: { run: { api: "true", web: "true" } },
  configFile: ".toyon/settings.json",
  needsSetup: false,
};
const wt: WorktreeInfo = {
  id: "w1",
  repoId: "r",
  path: "/nowhere/w1",
  branch: "toyon/w1",
  kind: "worktree",
  proxyPort: 1,
  title: "w1",
  createdAt: 0,
};
const spare: WorktreeInfo = { ...wt, id: "s1", path: "/nowhere/s1", branch: "spare-s1", kind: "spare", proxyPort: 2 };

let cleanup = () => {};
afterEach(() => cleanup());

/** a fixed range of two preview ports, the way a front that forwards a handful pins them */
function twoPorts(): PortLease & { held: Set<number> } {
  const range = { from: 1, to: 2 };
  const held = new Set<number>();
  return {
    held,
    lease(current) {
      const port = pickProxyPort(current, range, held, () => true);
      if (port !== null) held.add(port);
      return port;
    },
    release: (port) => held.delete(port),
    ranged: () => true,
    label: () => "1-2",
    setRange: () => {},
  };
}

function make(
  opts: {
    worktrees?: WorktreeInfo[];
    ports?: PortLease;
    /** the public name as it stands, for the range the proxies must sit in */
    remote?: () => Remote | null;
    viewed?: (id: string) => boolean;
    shown?: (id: string) => boolean;
    mainLeads?: (repoId: string) => boolean;
    /** the repo on the record, for what the registry resolves on its own (a take-over reads it) */
    repo?: RepoInfo;
    /** which fake groups still answer; none, unless a test says, since fake pids are nobody's */
    groupAlive?: (pgid: number) => boolean;
    /** the shell a terminal opens; the registry's own choice when absent */
    shell?: () => [file: string, args: string[]];
  } = {},
) {
  const t = tmpRepo();
  cleanup = t.cleanup;
  // copies: the store hands out live records, and a port leased in one test must not reach the next
  const worktrees = (opts.worktrees ?? [wt, spare]).map((w) => ({ ...w }));
  const state = new StateStore(t.paths, { repos: [opts.repo ?? repo], worktrees, sessions: {} });
  // the ledger write pending lands before the temp home goes
  cleanup = () => {
    state.flushGroups();
    t.cleanup();
  };
  const hub = new Hub();
  const f = fakeFactories();
  const agents = fakeAgents(t.paths.agentsDir);
  const registry = new RuntimeRegistry({
    hub,
    state,
    paths: t.paths,
    agents,
    bridgeScript: () => "",
    ports: opts.ports,
    remote: opts.remote,
    viewed: opts.viewed,
    shown: opts.shown,
    mainLeads: opts.mainLeads,
    groupAlive: opts.groupAlive ?? (() => false),
    ...(opts.shell ? { shell: opts.shell } : {}),
    ...f.factories,
  });
  return { state, hub, registry, ...f };
}

describe("worktreeEnv", () => {
  test("a worktree gets its id; main, which never ran setup, gets an empty one", () => {
    expect(worktreeEnv(wt, repo)).toEqual({ TOYON_WORKTREE: "w1", TOYON_ROOT: "/nowhere" });
    expect(worktreeEnv({ ...wt, kind: "main" }, repo).TOYON_WORKTREE).toBe("");
    expect(worktreeEnv(spare, repo).TOYON_WORKTREE).toBe("s1");
  });
});

describe("oldestViewed", () => {
  const rows: Record<string, WorktreeInfo> = {
    old: { ...wt, id: "old", viewedAt: 100 },
    new: { ...wt, id: "new", viewedAt: 900 },
    spare: { ...spare, viewedAt: undefined },
  };
  const state = { worktree: (id: string) => rows[id] };

  test("the copy shown longest ago gives its port up first", () => {
    expect(oldestViewed(["new", "old"], state)?.id).toBe("old");
  });
  test("a spare nobody has shown goes before any of them", () => {
    expect(oldestViewed(["new", "spare", "old"], state)?.id).toBe("s1");
  });
  test("nothing to take from: undefined, and a removed record is skipped", () => {
    expect(oldestViewed([], state)).toBeUndefined();
    expect(oldestViewed(["gone", "new"], state)?.id).toBe("new");
  });
});

describe("RuntimeRegistry", () => {
  test("ensureAgent is idempotent and start() reuses it", async () => {
    const { registry, agents } = make();
    const a = registry.ensureAgent(wt).agent;
    expect(registry.ensureAgent(wt).agent).toBe(a);
    await registry.start(wt, repo);
    expect(registry.get(wt.id)?.agent).toBe(a);
    expect(agents.size).toBe(1);
  });

  test("start() runs non-preview procs first, then the preview; a second start is a no-op", async () => {
    const { registry, procs, hub } = make();
    let changed = 0;
    hub.on("worktreesChanged", () => changed++);
    await registry.start(wt, repo);
    expect(procs.get(wt.id)?.started.map((p) => p.name)).toEqual(["api", "web"]);
    expect(changed).toBe(1);
    await registry.start(wt, repo);
    expect(procs.size).toBe(1);
  });

  test("an unconfirmed repo gets an agent and a proxy but no procs", async () => {
    const { registry, procs, proxies } = make();
    await registry.start(wt, { ...repo, needsSetup: true });
    expect(procs.get(wt.id)?.started).toEqual([]);
    expect(proxies.get(wt.id)).toBeDefined();
  });

  test("stop() stops agent, procs and proxy and forgets the runtime", async () => {
    const { registry, agents, procs, proxies } = make();
    await registry.start(wt, repo);
    await registry.stop(wt.id);
    expect(agents.get(wt.id)?.closes).toBe(1);
    expect(procs.get(wt.id)?.stopped).toBe(true);
    expect(proxies.get(wt.id)?.stopped).toBe(true);
    expect(registry.get(wt.id)).toBeUndefined();
  });

  test("a wake that lands while the worktree is being stopped starts nothing and makes no second agent", async () => {
    const { registry, agents, procs } = make();
    await registry.start(wt, repo);
    const first = agents.get(wt.id)!;
    const ran = procs.get(wt.id)!;
    // the agent's close ends its turn, and a turn's end wakes a preview someone was watching
    let during: unknown;
    first.close = async () => {
      during = registry.ensureAgent(wt).agent;
      await registry.wake(wt.id);
      await registry.start(wt, repo);
    };
    await registry.stop(wt.id);
    // the one session went on answering for its transcript, and nothing was spawned beside it
    expect(during).toBe(first);
    expect(agents.get(wt.id)).toBe(first);
    expect(procs.get(wt.id)).toBe(ran);
    expect(registry.get(wt.id)).toBeUndefined();
    // the stop through, the worktree starts again as any cold one does
    await registry.wake(wt.id);
    expect(agents.get(wt.id)).not.toBe(first);
    expect(procs.get(wt.id)).not.toBe(ran);
  });

  test("shutdown() stops every runtime, and nothing starts after it", async () => {
    const { registry, agents, procs } = make();
    await registry.start(wt, repo);
    await registry.shutdown();
    expect(agents.get(wt.id)?.closes).toBe(1);
    expect(procs.get(wt.id)?.stopped).toBe(true);
    const ran = procs.get(wt.id);
    await registry.wake(wt.id);
    await registry.start(wt, repo);
    expect(registry.get(wt.id)?.procs ?? null).toBeNull();
    expect(procs.get(wt.id)).toBe(ran);
  });

  test("stopProcs() keeps the agent; the next start() rebuilds procs around it", async () => {
    const { registry, agents, procs } = make();
    await registry.start(wt, repo);
    const a = registry.get(wt.id)!.agent;
    await registry.stopProcs(wt.id);
    expect(agents.get(wt.id)?.closes).toBe(0);
    expect(registry.get(wt.id)?.procs).toBeNull();
    await registry.start(wt, repo);
    expect(registry.get(wt.id)?.agent).toBe(a);
    expect(procs.get(wt.id)?.started.length).toBe(2);
  });

  test("start() for a worktree no longer in state does nothing", async () => {
    const { registry, state, procs } = make();
    state.removeWorktree(wt.id);
    await registry.start(wt, repo);
    expect(registry.get(wt.id)).toBeUndefined();
    expect(procs.size).toBe(0);
  });

  test("a worktree with a settings file of its own starts under it, and runs a proc main does not share", async () => {
    const t = tmpRepo();
    const own = join(t.paths.worktreesDir, "own");
    mkdirSync(join(own, ".toyon"), { recursive: true });
    writeFileSync(
      join(own, ".toyon/settings.json"),
      JSON.stringify({ run: { web: "echo branch", api: { cmd: "echo api", from: "trunk" } } }),
    );
    const { registry, procs } = make({
      worktrees: [
        { ...wt, path: own },
        { ...wt, id: "m", kind: "main" },
      ],
    });
    const made = cleanup;
    cleanup = () => {
      made();
      t.cleanup();
    };
    await registry.start({ ...wt, path: own }, repo);
    // main's file shares nothing by that name, so the branch runs its api itself
    expect(procs.get(wt.id)!.started.map((p) => [p.name, p.command])).toEqual([
      ["api", "echo api"],
      ["web", "echo branch"],
    ]);
    expect(registry.runOf(wt.id)?.borrowed).toEqual([]);
    // the record is the branch's file as its procs came up, even after main's file moves on
    await registry.stopProcs(wt.id);
    expect(registry.runOf(wt.id)).toBeUndefined();
  });

  describe("the preview command's own still", () => {
    const stills: RepoInfo = {
      ...repo,
      config: { run: { api: { cmd: "true", still: "/api.png" }, web: { cmd: "true", still: "/still.png?scale=2" } } },
    };

    test("is on the port the preview command answers on", async () => {
      const { registry } = make({ repo: stills });
      await registry.start(wt, stills);
      const port = registry.previewTarget(wt.id)!.port;
      expect(registry.stillOf(wt.id)).toEqual({
        name: "web",
        path: "/still.png?scale=2",
        url: `http://127.0.0.1:${port}/still.png?scale=2`,
        port,
      });
    });

    test("is down while the command is, and is not looked for on another command", async () => {
      const { registry } = make({ repo: stills });
      expect(registry.stillOf(wt.id)).toBeNull();
      await registry.start(wt, stills);
      await registry.sleep(wt.id, "test");
      expect(registry.stillOf(wt.id)).toBe("down");
      // only `api` names one here, and `api` is not what the preview shows
      const apiOnly: RepoInfo = { ...repo, config: { run: { api: { cmd: "true", still: "/api.png" }, web: "true" } } };
      const other = make({ repo: apiOnly });
      await other.registry.start(wt, apiOnly);
      expect(other.registry.stillOf(wt.id)).toBeNull();
    });

    test("is nothing for a command that names none", async () => {
      const { registry } = make();
      await registry.start(wt, repo);
      expect(registry.stillOf(wt.id)).toBeNull();
      expect(registry.stillOf("nope")).toBeNull();
    });

    test("has the command's input path beside it, on the same port and down with it", async () => {
      const takes: RepoInfo = {
        ...repo,
        config: { run: { web: { cmd: "true", still: "/still.png", input: "/input" } } },
      };
      const { registry } = make({ repo: takes });
      expect(registry.inputOf(wt.id)).toBeNull();
      await registry.start(wt, takes);
      const port = registry.previewTarget(wt.id)!.port;
      expect(registry.inputOf(wt.id)).toEqual({
        name: "web",
        path: "/input",
        url: `http://127.0.0.1:${port}/input`,
        port,
      });
      await registry.sleep(wt.id, "test");
      expect(registry.inputOf(wt.id)).toBe("down");
      // a still alone takes no input
      const other = make({ repo: stills });
      await other.registry.start(wt, stills);
      expect(other.registry.inputOf(wt.id)).toBeNull();
    });
  });

  test("previewTarget() is the running preview proc", async () => {
    const { registry } = make();
    await registry.start(wt, repo);
    const t = registry.previewTarget(wt.id);
    expect(t?.host).toBe("127.0.0.1");
    expect(registry.previewTarget("nope")).toBeNull();
  });

  describe("forwarders", () => {
    test("one per non-preview proc, bound before any proc starts, and the preview's URLs name them", async () => {
      const { registry, procs, forwards } = make();
      await registry.start(wt, repo);
      expect(forwards.map((f) => f.port)).toEqual([registry.get(wt.id)!.forwards.get("api")!.port]);
      const started = procs.get(wt.id)!.started;
      // the api proc gets no address of its own; the preview reaches api through its forwarder
      expect(started[0]?.env.API_URL).toBeUndefined();
      expect(started[1]?.env.API_URL).toBe(`http://127.0.0.1:${forwards[0]!.port}`);
      expect(started[1]?.env.VITE_API_URL).toBe(started[1]?.env.API_URL);
      // the shell reaches it the same way
      expect(registry.shellEnv(wt).API_URL).toBe(started[1]?.env.API_URL);
    });

    test("a forwarder dials the proc where it answers, and nothing while it is starting", async () => {
      const { registry, procs, forwards } = make();
      await registry.start(wt, repo);
      const f = forwards[0]!;
      const api = procs
        .get(wt.id)!
        .states()
        .find((p) => p.name === "api")!;
      expect(f.target()).toEqual({ host: "127.0.0.1", port: api.port });
      await registry.sleep(wt.id, "test");
      expect(f.target()).toBeNull();
      expect(f.coming()).toBe(true);
      expect(f.stopped).toBe(false);
    });

    test("a connection while asleep wakes the worktree and counts as use", async () => {
      const { registry, forwards, hub } = make();
      const used: string[] = [];
      hub.on("forwardConnect", (id, proc) => used.push(`${id}/${proc}`));
      await registry.start(wt, repo);
      await registry.sleep(wt.id, "test");
      forwards[0]!.connect();
      await Bun.sleep(0);
      expect(registry.isAsleep(wt.id)).toBe(false);
      expect(used).toEqual([`${wt.id}/api`]);
    });

    test("stopProcs and stop end the forwarders; the next start binds new ones", async () => {
      const { registry, forwards } = make();
      await registry.start(wt, repo);
      await registry.stopProcs(wt.id);
      expect(forwards[0]!.stopped).toBe(true);
      expect(registry.get(wt.id)!.forwards.size).toBe(0);
      await registry.start(wt, repo);
      expect(forwards.length).toBe(2);
      await registry.stop(wt.id);
      expect(forwards[1]!.stopped).toBe(true);
    });
  });

  describe("the shared tier", () => {
    const tiered: RepoInfo = {
      ...repo,
      config: {
        run: { web: "true", api: { cmd: "true", from: "trunk" }, db: { cmd: "true", from: "trunk" } },
      },
      tier: { api: { paths: [] }, db: { paths: [] } },
    };
    const main: WorktreeInfo = { ...wt, id: "m", kind: "main", branch: "main", path: "/nowhere/m", title: "m" };
    const names = (p: { started: Array<{ name: string }> } | undefined) => p?.started.map((s) => s.name);

    test("main behind a spare runs the shared tier alone: no page, no proxy, no port", async () => {
      const { registry, procs, proxies, forwards } = make({
        worktrees: [main, wt],
        mainLeads: () => false,
        repo: tiered,
      });
      await registry.start(main, tiered);
      expect(names(procs.get(main.id))).toEqual(["api", "db"]);
      expect(proxies.get(main.id)).toBeUndefined();
      expect(registry.get(main.id)?.previewName).toBeUndefined();
      expect([...registry.get(main.id)!.forwards.keys()]).toEqual(["api", "db"]);
      expect(forwards.length).toBe(2);
      // nothing shared: as before, main behind a spare runs nothing
      const { registry: r2, procs: p2 } = make({ worktrees: [main], mainLeads: () => false });
      await r2.start(main, repo);
      expect(p2.get(main.id)).toBeUndefined();
    });

    test("a worktree spawns only its page and reaches the shared tier on main through its forwarders", async () => {
      const { registry, procs, forwards } = make({ worktrees: [main, wt], mainLeads: () => false, repo: tiered });
      await registry.start(main, tiered);
      await registry.start(wt, tiered);
      expect(names(procs.get(wt.id))).toEqual(["web"]);
      expect(registry.borrows(wt.id)).toBe(true);
      const own = registry.get(wt.id)!.forwards;
      expect(procs.get(wt.id)!.started[0]?.env.API_URL).toBe(`http://127.0.0.1:${own.get("api")!.port}`);
      const mainApi = procs
        .get(main.id)!
        .states()
        .find((p) => p.name === "api")!;
      const f = forwards.find((x) => x.port === own.get("api")!.port)!;
      expect(f.target()).toEqual({ host: "127.0.0.1", port: mainApi.port });
      // main asleep: the forwarder waits, and a connection is main's wake as well as the worktree's
      await registry.sleep(main.id, "test");
      expect(f.target()).toBeNull();
      expect(f.coming()).toBe(true);
      f.connect();
      await Bun.sleep(0);
      expect(registry.isAsleep(main.id)).toBe(false);
    });

    test("own() runs a shared proc here and turns its forwarder to it; share() hands it back", async () => {
      const { registry, procs, forwards, state } = make({
        worktrees: [main, wt],
        mainLeads: () => false,
        repo: tiered,
      });
      await registry.start(main, tiered);
      await registry.start(wt, tiered);
      const f = forwards.find((x) => x.port === registry.get(wt.id)!.forwards.get("api")!.port)!;
      state.requireWorktree(wt.id).sources = { api: { at: { by: "hand" } } };
      await registry.own(wt.id, ["api"]);
      expect(names(procs.get(wt.id))).toEqual(["web", "api"]);
      const ownApi = procs
        .get(wt.id)!
        .states()
        .find((p) => p.name === "api")!;
      expect(f.target()).toEqual({ host: "127.0.0.1", port: ownApi.port });
      expect(f.retargets).toBe(1);
      expect(registry.borrows(wt.id)).toBe(true); // db is still main's
      delete state.requireWorktree(wt.id).sources;
      await registry.share(wt.id);
      expect(procs.get(wt.id)!.dropped).toEqual(["api"]);
      expect(f.retargets).toBe(2);
      const mainApi = procs
        .get(main.id)!
        .states()
        .find((p) => p.name === "api")!;
      expect(f.target()).toEqual({ host: "127.0.0.1", port: mainApi.port });
    });

    test("a pointed proc is neither spawned nor borrowed, gets no forwarder, and its address is the remote's", async () => {
      const remote: RepoInfo = {
        ...tiered,
        config: {
          run: {
            web: "true",
            api: { cmd: "true", from: "trunk", remotes: { stage: "https://api.stage.example.com" } },
            db: { cmd: "true", paths: [] },
          },
        },
      };
      const pointed = { ...wt, sources: { api: { at: { remote: "stage" } } } };
      const { registry, procs } = make({ worktrees: [main, pointed], mainLeads: () => false, repo: remote });
      await registry.start(main, remote);
      await registry.start(pointed, remote);
      expect(names(procs.get(pointed.id))).toEqual(["web"]);
      expect([...registry.get(pointed.id)!.forwards.keys()]).toEqual(["db"]);
      expect(registry.points(pointed.id)).toBe(true);
      expect(registry.borrows(pointed.id)).toBe(true); // db
      const env = procs.get(pointed.id)!.started[0]!.env;
      expect(env.API_URL).toBe("https://api.stage.example.com");
      expect(env.VITE_API_URL).toBe("https://api.stage.example.com");
      expect(env.DB_URL).toBe(`http://127.0.0.1:${registry.get(pointed.id)!.forwards.get("db")!.port}`);
      // the shell sees the same addresses
      expect(registry.shellEnv(pointed).API_URL).toBe("https://api.stage.example.com");
      // the flip's mark on a pointed proc is a row fact, cleared with the procs
      let frames = 0;
      registry.get(pointed.id); // the hub listener below counts only from here
      const { hub } = { hub: (registry as unknown as { deps: { hub: Hub } }).deps.hub };
      hub.on("worktreesChanged", () => frames++);
      registry.markRemoteBehind(pointed.id, ["api", "db"]);
      expect(registry.remoteBehind(pointed.id)).toEqual(["api"]); // db is not pointed
      registry.markRemoteBehind(pointed.id, ["api"]);
      expect(frames).toBe(1);
      await registry.stopProcs(pointed.id);
      expect(registry.remoteBehind(pointed.id)).toEqual([]);
      expect(registry.points(pointed.id)).toBe(false);
    });

    test("preparing() holds a proc's place as preparing with its step, keeps main's for the page, and own() spawns into it", async () => {
      const { registry, procs, forwards } = make({ worktrees: [main, wt], mainLeads: () => false, repo: tiered });
      await registry.start(main, tiered);
      await registry.start(wt, tiered);
      const f = forwards.find((x) => x.port === registry.get(wt.id)!.forwards.get("api")!.port)!;
      const mainApi = procs
        .get(main.id)!
        .states()
        .find((p) => p.name === "api")!;
      registry.preparing(wt.id, "api", "true", "setup: uv sync");
      registry.setupOutput(wt.id, "api", "Resolved 12 packages\r\n");
      registry.preparing(wt.id, "api", "true", "setup: createdb");
      const held = procs
        .get(wt.id)!
        .states()
        .find((p) => p.name === "api")!;
      expect([held.status, held.detail]).toEqual(["preparing", "setup: createdb"]);
      expect(procs.get(wt.id)!.pendings.map((p) => p.detail)).toEqual(["setup: uv sync", "setup: createdb"]);
      // the tab opens on what the setup printed, alive
      expect(registry.openTerminal(wt.id, "api", 80, 24)).toEqual({
        snapshot: "Resolved 12 packages\r\n",
        alive: true,
      });
      // the page still reaches main's api while the setup runs: the forwarder reads the status
      // alone (the fake has no isPending to ask), and is not waiting, since main's answers
      expect(registry.borrows(wt.id)).toBe(true);
      expect(f.target()).toEqual({ host: "127.0.0.1", port: mainApi.port });
      expect(f.coming()).toBe(false);
      expect(registry.borrowedStates(wt.id).map((b) => [b.name, b.status])).toEqual([
        ["api", "running"],
        ["db", "running"],
      ]);
      registry.runs(wt.id, "api");
      expect(registry.runs(wt.id, "api")).toBe(true);
      // the start spawns into the place: same port, no second proc
      await registry.own(wt.id, ["api"]);
      const own = procs
        .get(wt.id)!
        .states()
        .filter((p) => p.name === "api");
      expect(own.length).toBe(1);
      expect([own[0]!.status, own[0]!.port, own[0]!.detail]).toEqual(["running", held.port, undefined]);
      expect(f.target()).toEqual({ host: "127.0.0.1", port: held.port });
      // a setup that fails lets the place go, and the proc is main's as before
      registry.preparing(wt.id, "db", "true", "setup: x");
      await registry.unprepare(wt.id, "db");
      expect(
        procs
          .get(wt.id)!
          .states()
          .some((p) => p.name === "db"),
      ).toBe(false);
      expect(registry.borrowedStates(wt.id).map((b) => b.name)).toEqual(["db"]);
    });

    test("borrowedStates() reads main's state of each borrowed proc, cold while main has not started", async () => {
      const { registry } = make({ worktrees: [main, wt], mainLeads: () => false, repo: tiered });
      await registry.start(wt, tiered);
      expect(registry.borrowedStates(wt.id)).toEqual([
        { name: "api", status: "cold" },
        { name: "db", status: "cold" },
      ]);
      await registry.start(main, tiered);
      expect(registry.borrowedStates(wt.id).map((b) => b.status)).toEqual(["running", "running"]);
      await registry.sleep(main.id, "test");
      expect(registry.borrowedStates(wt.id).map((b) => [b.status, b.detail])).toEqual([
        ["asleep", "test"],
        ["asleep", "test"],
      ]);
    });

    test("stopPage() drops main's page and proxy and keeps its shared tier; leading again brings the page back", async () => {
      let leads = true;
      const { registry, procs, proxies } = make({ worktrees: [main], mainLeads: () => leads });
      await registry.start(main, tiered);
      expect(names(procs.get(main.id))).toEqual(["api", "db", "web"]);
      const first = proxies.get(main.id)!;
      leads = false;
      await registry.stopPage(main.id);
      expect(first.stopped).toBe(true);
      expect(procs.get(main.id)!.dropped).toEqual(["web"]);
      expect(
        procs
          .get(main.id)!
          .states()
          .map((p) => p.name),
      ).toEqual(["api", "db"]);
      expect(registry.get(main.id)?.proxy).toBeNull();
      leads = true;
      await registry.start(main, tiered);
      expect(names(procs.get(main.id))).toEqual(["api", "db", "web", "web"]);
      expect(proxies.get(main.id)).not.toBe(first);
      expect(registry.get(main.id)?.previewName).toBe("web");
    });
  });

  test("previewStanding() follows the preview proc, and says setup while the tree is being made", async () => {
    const { registry } = make();
    expect(registry.previewStanding(wt.id)).toBeNull();
    registry.markSetup(wt.id, true);
    expect(registry.previewStanding(wt.id)).toEqual({ status: "setup" });
    registry.markSetup(wt.id, false);
    await registry.start(wt, repo);
    // the fake numbers ports from 40001 in start order; web, the preview, starts second
    expect(registry.previewStanding(wt.id)).toEqual({ status: "running", url: "http://127.0.0.1:40002" });
    await registry.sleep(wt.id, "nobody looked for 2 h");
    // the agent reads why, the same as the boot line
    expect(registry.previewStanding(wt.id)).toEqual({
      status: "asleep",
      url: "http://127.0.0.1:40002",
      detail: "nobody looked for 2 h",
    });
    // an unconfirmed repo has procs but nothing in them
    await registry.start(spare, { ...repo, needsSetup: true });
    expect(registry.previewStanding(spare.id)).toBeNull();
  });
});

describe("a command's stopTimeout", () => {
  const slow: RepoInfo = {
    ...repo,
    config: {
      run: {
        web: "true",
        emulator: { cmd: "true", stopTimeout: "15s" },
        api: { cmd: "true", from: "trunk", stopTimeout: "20s" },
      },
    },
    tier: { api: { paths: [] } },
  };
  const main: WorktreeInfo = { ...wt, id: "m", kind: "main", branch: "main", path: "/nowhere/m", title: "m" };
  const stops = (p: { started: Array<{ name: string; stopMs?: number }> } | undefined) =>
    p?.started.map((s) => [s.name, s.stopMs]);

  test("reaches every start of the command, a take-over's included, and the rest start without one", async () => {
    const { registry, procs, state } = make({ worktrees: [main, wt], mainLeads: () => false, repo: slow });
    await registry.start(main, slow);
    await registry.start(wt, slow);
    expect(stops(procs.get(main.id))).toEqual([["api", 20_000]]);
    expect(stops(procs.get(wt.id))).toEqual([
      ["emulator", 15_000],
      ["web", undefined],
    ]);
    state.requireWorktree(wt.id).sources = { api: { at: { by: "hand" } } };
    await registry.own(wt.id, ["api"]);
    expect(stops(procs.get(wt.id))?.at(-1)).toEqual(["api", 20_000]);
  });

  test("the slowest stop is the longest among everything running, which a shutdown waits for", async () => {
    const { registry } = make({ worktrees: [main, wt], mainLeads: () => false, repo: slow });
    expect(registry.slowestStop()).toBeUndefined();
    await registry.start(wt, slow);
    expect(registry.slowestStop()).toEqual({ id: wt.id, name: "emulator", ms: 15_000 });
    await registry.start(main, slow);
    expect(registry.slowestStop()).toEqual({ id: main.id, name: "api", ms: 20_000 });
    await registry.sleep(main.id, "test");
    expect(registry.slowestStop()).toEqual({ id: wt.id, name: "emulator", ms: 15_000 });
  });

  test("a group the last daemon left is reclaimed inside the time its command asked for", async () => {
    const t = tmpRepo();
    cleanup = t.cleanup;
    const now = Date.now();
    const state = new StateStore(t.paths, {
      repos: [slow],
      worktrees: [{ ...wt }],
      sessions: {},
      groups: {
        w1: [
          { pgid: 500, name: "emulator", startedAt: now - 60_000 },
          { pgid: 600, name: "web", startedAt: now - 60_000 },
          { pgid: 700, name: "shell", startedAt: now - 60_000 },
        ],
      },
      bootAt: "b1",
    });
    const rows = [500, 600, 700].map((pgid) => ({
      pid: pgid,
      pgid,
      ppid: 1,
      startedAt: now - 60_000,
      command: "sh",
    }));
    const reclaimed: Array<[number, number | undefined]> = [];
    const registry = new RuntimeRegistry({
      hub: new Hub(),
      state,
      paths: t.paths,
      agents: fakeAgents(t.paths.agentsDir),
      bridgeScript: () => "",
      machine: { bootId: async () => "b1", psGroups: async () => rows },
      reclaim: async (pgid, graceMs) => {
        reclaimed.push([pgid, graceMs]);
      },
      ...fakeFactories().factories,
    });
    await registry.reclaimOrphans();
    expect(reclaimed.sort((a, b) => a[0] - b[0])).toEqual([
      [500, 15_000],
      [600, undefined],
      [700, undefined],
    ]);
  });
});

describe("a terminal command", () => {
  const cliRepo: RepoInfo = {
    ...repo,
    config: {
      run: {
        api: "bun api.ts",
        watch: { cmd: "cargo watch -x test", view: "terminal", rerun: false },
        cli: { cmd: "cargo run -- demo.txt", view: "terminal" },
      },
      preview: "cli",
    },
  };

  test("starts as one, with no forwarder in front of it and no address for its siblings", async () => {
    const { registry, procs, forwards } = make({ repo: cliRepo });
    await registry.start(wt, cliRepo);
    const started = procs.get(wt.id)!.started;
    expect(started.map((p) => [p.name, p.view])).toEqual([
      ["api", undefined],
      ["watch", "terminal"],
      ["cli", "terminal"],
    ]);
    expect([...registry.get(wt.id)!.forwards.keys()]).toEqual(["api"]);
    expect(forwards).toHaveLength(1);
    const env = registry.shellEnv(wt);
    expect(env.API_URL).toBeDefined();
    expect(env.WATCH_URL).toBeUndefined();
    expect(env.CLI_URL).toBeUndefined();
  });

  test("comes back from a restart of the procs at the size its tab had", async () => {
    const { registry, procs } = make({ repo: cliRepo });
    await registry.start(wt, cliRepo);
    expect(procs.get(wt.id)!.started.at(-1)?.size).toBeUndefined();
    registry.openTerminal(wt.id, "cli", 91, 40);
    registry.terminalResize(wt.id, "cli", 106, 44);
    await registry.stopProcs(wt.id);
    await registry.start(wt, cliRepo);
    const again = procs
      .get(wt.id)!
      .started.filter((p) => p.name === "cli")
      .at(-1);
    expect(again?.size).toEqual({ cols: 106, rows: 44 });
  });

  test("as the preview it is what the row's centre shows, and the proxy has nowhere to send a request", async () => {
    const { registry } = make({ repo: cliRepo });
    expect(registry.previewOf(wt.id)).toBeUndefined();
    await registry.start(wt, cliRepo);
    expect(registry.previewOf(wt.id)).toEqual({ proc: "cli", view: "terminal" });
    expect(registry.previewTarget(wt.id)).toBeNull();
    await registry.stopProcs(wt.id);
    expect(registry.previewOf(wt.id)).toBeUndefined();
  });

  test("a page says so on its row", async () => {
    const { registry } = make();
    await registry.start(wt, repo);
    expect(registry.previewOf(wt.id)).toEqual({ proc: "web", view: "page" });
  });

  test("only the ones Toyon runs again are rerunnable, and none while asleep", async () => {
    const { registry, procs } = make({ repo: cliRepo });
    expect(registry.rerunnable(wt.id)).toEqual([]);
    await registry.start(wt, cliRepo);
    expect(registry.rerunnable(wt.id).map((p) => p.name)).toEqual(["cli"]);
    expect(registry.rerun(wt.id, "cli")).toBe("rerun");
    expect(registry.rerun(wt.id, "api")).toBeNull();
    expect(procs.get(wt.id)!.reruns).toEqual(["cli"]);
    await registry.sleep(wt.id, "nobody looked for 2 h");
    expect(registry.rerunnable(wt.id)).toEqual([]);
  });

  test("previewStanding() says what runs and how the last run ended, with the end of a failed one", async () => {
    const { registry, procs, state } = make({ repo: cliRepo });
    registry.markSetup(wt.id, true);
    expect(registry.previewStanding(wt.id)).toEqual({
      status: "setup",
      terminal: { command: "cargo run -- demo.txt", reruns: true },
    });
    registry.markSetup(wt.id, false);
    await registry.start(wt, cliRepo);
    expect(registry.previewStanding(wt.id)).toEqual({
      status: "running",
      terminal: { command: "cargo run -- demo.txt", reruns: true },
    });
    const fake = procs.get(wt.id)!;
    fake.tails.set("cli", ["error: no such file", "exit"]);
    fake.end("cli", 2);
    expect(registry.previewStanding(wt.id)).toEqual({
      status: "stopped",
      terminal: {
        command: "cargo run -- demo.txt",
        reruns: true,
        exitCode: 2,
        tail: ["error: no such file", "exit"],
      },
    });
    // a clean exit carries no output
    fake.end("cli", 0);
    expect(registry.previewStanding(wt.id)).toEqual({
      status: "stopped",
      terminal: { command: "cargo run -- demo.txt", reruns: true, exitCode: 0 },
    });
    // parked, nothing runs: the settings say what will
    state.requireWorktree(wt.id).parked = true;
    expect(registry.previewStanding(wt.id)).toEqual({
      status: "parked",
      terminal: { command: "cargo run -- demo.txt", reruns: true },
    });
  });
});

describe("terminal env", () => {
  test("procUrlEnv reaches a pointed proc at its remote, ahead of anything it runs", () => {
    const st = (name: string, port: number) => ({ name, command: "x", port, status: "running" as const });
    const env = procUrlEnv(
      [st("api", 1), st("web", 3)],
      "web",
      new Map(),
      new Map([["api", "https://api.stage.example.com"]]),
    );
    expect(env).toEqual({
      API_URL: "https://api.stage.example.com",
      VITE_API_URL: "https://api.stage.example.com",
    });
  });

  test("procUrlEnv names every non-preview proc and doubles api as API_URL", () => {
    const st = (name: string, port: number) => ({ name, command: "x", port, status: "running" as const });
    expect(procUrlEnv([st("api", 1), st("job-runner", 2), st("web", 3)], "web")).toEqual({
      API_URL: "http://127.0.0.1:1",
      VITE_API_URL: "http://127.0.0.1:1",
      JOB_RUNNER_URL: "http://127.0.0.1:2",
      VITE_JOB_RUNNER_URL: "http://127.0.0.1:2",
    });
  });

  test("terminalEnv keeps the daemon's env minus PORT/FORCE_COLOR and adds TERM + the worktree's own", () => {
    const env = terminalEnv({ PATH: "/bin", PORT: "1", FORCE_COLOR: "0", GONE: undefined }, worktreeEnv(wt, repo), {
      API_URL: "u",
    });
    expect(env).toEqual({
      PATH: "/bin",
      API_URL: "u",
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      TOYON_WORKTREE: "w1",
      TOYON_ROOT: "/nowhere",
    });
  });
});

describe("RuntimeRegistry terminals", () => {
  test("openTerminal spawns once, in the worktree, with the sibling URLs", async () => {
    const { registry, terminals, forwards } = make();
    await registry.start(wt, repo);
    const first = registry.openTerminal(wt.id, SHELL_STREAM, 80, 24);
    expect(first).toEqual({ snapshot: "", alive: true });
    const spawned = terminals.get(wt.id)!;
    expect(spawned.length).toBe(1);
    expect(spawned[0]!.opts.cwd).toBe(wt.path);
    // the api's address is its forwarder, the same one its siblings have
    expect(spawned[0]!.opts.env.API_URL).toBe(`http://127.0.0.1:${forwards[0]!.port}`);
    expect(spawned[0]!.opts.env.TERM).toBe("xterm-256color");
    expect(spawned[0]!.opts.env.TOYON_WORKTREE).toBe(wt.id);
    expect(spawned[0]!.opts.env.TOYON_ROOT).toBe(repo.path);
    spawned[0]!.emit("$ ");
    expect(registry.openTerminal(wt.id, SHELL_STREAM, 80, 24)).toEqual({ snapshot: "$ ", alive: true });
    expect(spawned.length).toBe(1);
  });

  test("a terminal is the person's login shell", () => {
    const { registry, terminals } = make();
    registry.openTerminal(wt.id, SHELL_STREAM, 80, 24);
    registry.openLooseShell("disc-abc", "/nowhere", 80, 24);
    for (const id of [wt.id, "disc-abc"]) {
      const { file, args } = terminals.get(id)![0]!.opts;
      expect([file, args]).toEqual([process.env.SHELL || "sh", ["-l"]]);
    }
  });

  test("the shell handed in decides what a terminal runs, a worktree's and a loose one's", () => {
    let opened = 0;
    const { registry, terminals } = make({
      shell: () => {
        opened++;
        return ["/bin/zsh", []];
      },
    });
    registry.openTerminal(wt.id, SHELL_STREAM, 80, 24);
    registry.openLooseShell("disc-abc", "/nowhere", 80, 24);
    for (const id of [wt.id, "disc-abc"]) {
      const { file, args } = terminals.get(id)![0]!.opts;
      expect([file, args]).toEqual(["/bin/zsh", []]);
    }
    // asked at each open, so a shell opened after the machine changes follows it
    expect(opened).toBe(2);
  });

  test("a terminal opens before the procs are up, and a different size on reopen resizes", () => {
    const { registry, terminals } = make();
    registry.openTerminal(wt.id, SHELL_STREAM, 80, 24);
    const t = terminals.get(wt.id)![0]!;
    expect(t.opts.env.API_URL).toBeUndefined();
    expect(t.resizes).toEqual([]);
    registry.openTerminal(wt.id, SHELL_STREAM, 120, 40);
    expect(t.resizes).toEqual([[120, 40]]);
  });

  test("a login is its own stream: a failed one stays and runs again, a clean exit tells the agent", async () => {
    const { registry, terminals, agents } = make();
    registry.startLogin(wt.id, { command: "/bin/login", args: ["--now"], env: { NO_BROWSER: "1" } });
    const first = terminals.get(wt.id)![0]!;
    expect(first.opts.cwd).toBe(wt.path);
    expect(first.opts.env.NO_BROWSER).toBe("1");
    expect(first.opts.env.TOYON_WORKTREE).toBe(wt.id);
    first.emit("paste code: ");
    expect(registry.openTerminal(wt.id, LOGIN_STREAM, 80, 24)).toEqual({ snapshot: "paste code: ", alive: true });
    first.exit(1);
    expect(agents.get(wt.id)?.logins).toBe(0);
    expect(registry.get(wt.id)?.login).not.toBeNull();
    await registry.restartStream(wt.id, LOGIN_STREAM);
    const second = terminals.get(wt.id)![1]!;
    expect(second.opts.args).toEqual(["--now"]);
    second.exit(0);
    expect(agents.get(wt.id)?.logins).toBe(1);
    expect(registry.get(wt.id)?.login).toBeNull();
    expect(registry.openTerminal(wt.id, LOGIN_STREAM, 80, 24)).toEqual({ snapshot: "", alive: false });
  });

  test("a login that was replaced or stopped says nothing about credentials", async () => {
    const { registry, terminals, agents } = make();
    const run = { command: "/bin/login", args: [], env: {} };
    registry.startLogin(wt.id, run);
    registry.startLogin(wt.id, run);
    terminals.get(wt.id)![0]!.exit(0);
    expect(agents.get(wt.id)?.logins).toBe(0);
    await registry.stop(wt.id);
    expect(agents.get(wt.id)?.logins).toBe(0);
  });

  test("output and exit reach the hub; input after the exit is dropped; the next open respawns", () => {
    const { registry, terminals, hub } = make();
    const data: string[] = [];
    const exits: number[] = [];
    hub.on("termData", (id, stream, d) => data.push(`${id}/${stream}:${d}`));
    hub.on("termExit", (_id, _stream, code) => exits.push(code));
    registry.openTerminal(wt.id, SHELL_STREAM, 80, 24);
    const t = terminals.get(wt.id)![0]!;
    registry.terminalInput(wt.id, SHELL_STREAM, "ls\n");
    registry.terminalResize(wt.id, SHELL_STREAM, 90, 30);
    t.emit("ls\nfile\n");
    expect(t.writes).toEqual(["ls\n"]);
    expect(t.resizes).toEqual([[90, 30]]);
    expect(data).toEqual(["w1/shell:ls\nfile\n"]);
    t.exit(1);
    expect(exits).toEqual([1]);
    registry.terminalInput(wt.id, SHELL_STREAM, "echo\n");
    expect(t.writes).toEqual(["ls\n"]);
    expect(registry.openTerminal(wt.id, SHELL_STREAM, 80, 24)).toEqual({ snapshot: "", alive: true });
    expect(terminals.get(wt.id)!.length).toBe(2);
  });

  test("killTerminal and stop() kill the shell; stopProcs() leaves it running", async () => {
    const { registry, terminals } = make();
    await registry.start(wt, repo);
    registry.openTerminal(wt.id, SHELL_STREAM, 80, 24);
    const t = terminals.get(wt.id)![0]!;
    await registry.stopProcs(wt.id);
    expect(t.kills).toBe(0);
    expect(t.alive).toBe(true);
    await registry.restartStream(wt.id, SHELL_STREAM);
    expect(t.kills).toBe(1);
    registry.openTerminal(wt.id, SHELL_STREAM, 80, 24);
    const t2 = terminals.get(wt.id)![1]!;
    await registry.stop(wt.id);
    expect(t2.kills).toBe(1);
    expect(t2.alive).toBe(false);
  });

  test("input with no terminal is a no-op; a spare has a terminal, since it is the row new work is typed in", async () => {
    const { registry } = make();
    registry.terminalInput(wt.id, SHELL_STREAM, "x");
    registry.terminalResize(wt.id, SHELL_STREAM, 1, 1);
    await registry.restartStream(wt.id, SHELL_STREAM);
    expect(registry.openTerminal(spare.id, SHELL_STREAM, 80, 24).alive).toBe(true);
    expect(() => registry.openTerminal("nope", SHELL_STREAM, 80, 24)).toThrow(UserError);
  });
});

describe("RuntimeRegistry sleep and wake", () => {
  test("sleep stops the procs and keeps the proxy, its port, the agent and the shell", async () => {
    const { registry, agents, procs, proxies, terminals, hub } = make();
    let changed = 0;
    hub.on("worktreesChanged", () => changed++);
    await registry.start(wt, repo);
    registry.openTerminal(wt.id, SHELL_STREAM, 80, 24);
    const proxy = proxies.get(wt.id)!;
    await registry.sleep(wt.id, "nobody looked for 2 h");
    expect(procs.get(wt.id)?.asleep).toBe(true);
    expect(
      procs
        .get(wt.id)
        ?.states()
        .map((p) => [p.status, p.detail]),
    ).toEqual([
      ["asleep", "nobody looked for 2 h"],
      ["asleep", "nobody looked for 2 h"],
    ]);
    expect(registry.isAsleep(wt.id)).toBe(true);
    expect(registry.previewTarget(wt.id)).toBeNull();
    expect(proxy.stopped).toBe(false);
    expect(registry.get(wt.id)?.proxy).toBe(proxy);
    expect(agents.get(wt.id)?.closes).toBe(0);
    expect(terminals.get(wt.id)![0]!.alive).toBe(true);
    expect(registry.tiers()).toEqual({ awake: 0, asleep: 1 });
    // a second sleep changes nothing and says nothing
    const before = changed;
    await registry.sleep(wt.id, "short of memory");
    expect(changed).toBe(before);
    await registry.wake(wt.id);
    expect(procs.get(wt.id)?.asleep).toBe(false);
    expect(registry.get(wt.id)?.proxy).toBe(proxy);
    expect(registry.get(wt.id)?.procs).toBe(procs.get(wt.id) as unknown as WorktreeProcs);
    expect(registry.tiers()).toEqual({ awake: 1, asleep: 0 });
    expect(registry.awake().map((a) => a.id)).toEqual([wt.id]);
  });

  describe("in a fixed range of preview ports", () => {
    const a: WorktreeInfo = { ...wt, id: "a", path: "/nowhere/a", proxyPort: 1, title: "a", viewedAt: 100 };
    const b: WorktreeInfo = { ...wt, id: "b", path: "/nowhere/b", proxyPort: 2, title: "b", viewedAt: 200 };
    const c: WorktreeInfo = { ...wt, id: "c", path: "/nowhere/c", proxyPort: 9, title: "c", viewedAt: 300 };
    const s: WorktreeInfo = { ...spare, proxyPort: 9 };

    test("sleep gives the port back and stops the proxy; wake takes one and opens a new proxy on it", async () => {
      const ports = twoPorts();
      const { registry, proxies, procs, state } = make({ worktrees: [a, { ...b, proxyPort: 1 }], ports });
      await registry.start(a, repo);
      const first = proxies.get(a.id)!;
      await registry.sleep(a.id, "nobody looked for 2 h");
      expect(first.stopped).toBe(true);
      expect(registry.get(a.id)?.proxy).toBeNull();
      expect(ports.held.size).toBe(0);
      expect(procs.get(a.id)?.asleep).toBe(true);
      // another copy takes its port meanwhile, so it comes back on the other one
      await registry.start(b, repo);
      await registry.wake(a.id);
      expect(procs.get(a.id)?.asleep).toBe(false);
      expect(registry.get(a.id)?.proxy).not.toBe(first);
      expect(state.worktree(a.id)?.proxyPort).toBe(2);
      expect(state.worktree(b.id)?.proxyPort).toBe(1);
    });

    test("a public name turned on moves every running proxy onto a range port, and one left over sleeps", async () => {
      // ephemeral until the name arrives, then the two-port range a front forwards
      let ranged = false;
      const held = new Set<number>();
      const ports: PortLease = {
        lease(current) {
          if (!ranged) return current;
          const port = pickProxyPort(current, { from: 1, to: 2 }, held, () => true);
          if (port !== null) held.add(port);
          return port;
        },
        release: (port) => held.delete(port),
        ranged: () => ranged,
        label: () => "1-2",
        setRange: (r) => {
          ranged = r !== null;
          if (r === null) held.clear();
        },
      };
      let remote: Remote | null = null;
      const x = { ...a, proxyPort: 50001 };
      const y = { ...b, proxyPort: 50002 };
      const z = { ...c, proxyPort: 50003 };
      const { registry, proxies, procs, state } = make({ worktrees: [x, y, z], ports, remote: () => remote });
      await registry.start(x, repo);
      await registry.start(y, repo);
      await registry.start(z, repo);
      const before = [x, y, z].map((w) => proxies.get(w.id)!);
      expect(before.map((p) => p.port)).toEqual([50001, 50002, 50003]);

      remote = { host: "mac.tail1234.ts.net", previews: "https://mac.tail1234.ts.net:{port}", front: "local" };
      await registry.remoteChanged();
      expect(before.every((p) => p.stopped)).toBe(true);
      expect(state.worktree(x.id)?.proxyPort).toBe(1);
      expect(state.worktree(y.id)?.proxyPort).toBe(2);
      expect(proxies.get(x.id)?.port).toBe(1);
      expect(proxies.get(y.id)?.port).toBe(2);
      expect(held).toEqual(new Set([1, 2]));
      // the dev servers behind them never stopped
      expect(procs.get(x.id)?.asleep).toBe(false);
      // the third had no port left and sleeps, as a start with none would
      expect(registry.get(z.id)?.proxy).toBeNull();
      expect(procs.get(z.id)?.asleep).toBe(true);
      // the name gone: the range and the leases go, the proxies keep their ports
      remote = null;
      await registry.remoteChanged();
      expect(ranged).toBe(false);
      expect(held.size).toBe(0);
      expect(proxies.get(x.id)?.stopped).toBe(false);
    });

    test("with every port held, the copy viewed longest ago sleeps and its port goes to the one opening", async () => {
      const ports = twoPorts();
      const { registry, procs, state } = make({ worktrees: [a, b, c], ports });
      await registry.start(a, repo);
      await registry.start(b, repo);
      await registry.start(c, repo);
      expect(procs.get(a.id)?.asleep).toBe(true);
      // the boot line names who took it
      expect(procs.get(a.id)?.states()[0]?.detail).toBe("its preview port went to c");
      expect(procs.get(b.id)?.asleep).toBe(false);
      expect(procs.get(c.id)?.asleep).toBe(false);
      expect(state.worktree(c.id)?.proxyPort).toBe(1);
    });

    test("a copy being looked at or worked on keeps its port; with none to take, the start fails", async () => {
      const ports = twoPorts();
      const { registry, procs } = make({ worktrees: [a, b, c], ports, viewed: (id) => id === a.id });
      await registry.start(a, repo);
      await registry.start(b, repo);
      registry.hold(b.id, "turn");
      await expect(registry.start(c, repo)).rejects.toThrow(UserError);
      expect(procs.get(a.id)?.asleep).toBe(false);
      expect(procs.get(b.id)?.asleep).toBe(false);
      expect(registry.get(c.id)?.procs ?? null).toBeNull();
      registry.release(b.id, "turn");
      await registry.start(c, repo);
      expect(procs.get(b.id)?.asleep).toBe(true);
    });

    test("a spare nobody shows takes no port: it stays cold and says nothing", async () => {
      const ports = twoPorts();
      const { registry, procs } = make({ worktrees: [a, b, s], ports });
      await registry.start(a, repo);
      await registry.start(b, repo);
      await registry.start(s, repo);
      expect(procs.get(s.id)).toBeUndefined();
      expect(procs.get(a.id)?.asleep).toBe(false);
      // and a spare, never shown, is the first to give its port up
      await registry.sleep(a.id, "nobody looked for 2 h");
      await registry.start(s, repo);
      expect(procs.get(s.id)?.started.length).toBe(2);
      await registry.start(a, repo);
      await registry.wake(a.id);
      expect(procs.get(s.id)?.asleep).toBe(true);
      expect(procs.get(a.id)?.asleep).toBe(false);
    });

    test("a spare a tab shows is the plus: it leases like any shown row", async () => {
      const ports = twoPorts();
      const { registry, procs } = make({ worktrees: [a, b, s], ports, shown: (id) => id === s.id });
      await registry.start(a, repo);
      await registry.start(b, repo);
      await registry.start(s, repo);
      expect(procs.get(s.id)?.started.length).toBe(2);
      expect(procs.get(a.id)?.asleep).toBe(true);
    });
  });

  test("main starts only while it is the lead: with a spare standing in, start() does nothing", async () => {
    const main: WorktreeInfo = { ...wt, id: "m", kind: "main", branch: "main", path: "/nowhere/m", title: "m" };
    let leads = false;
    const { registry, procs } = make({ worktrees: [main, wt], mainLeads: () => leads });
    await registry.start(main, repo);
    expect(procs.get(main.id)).toBeUndefined();
    // a task is untouched by the rule
    await registry.start(wt, repo);
    expect(procs.get(wt.id)?.started.length).toBe(2);
    leads = true;
    await registry.start(main, repo);
    expect(procs.get(main.id)?.started.length).toBe(2);
  });

  test("wake starts a cold worktree, and is a no-op while its setup runs", async () => {
    const { registry, procs } = make();
    registry.markSetup(wt.id, true);
    await registry.wake(wt.id);
    expect(registry.get(wt.id)?.procs ?? null).toBeNull();
    registry.markSetup(wt.id, false);
    await registry.wake(wt.id);
    expect(procs.get(wt.id)?.started.length).toBe(2);
    // up already: nothing more happens
    await registry.wake(wt.id);
    expect(procs.size).toBe(1);
    await registry.wake("nope");
  });

  test("wake leaves a spare still being made alone; one that is ready comes up like any row", async () => {
    const { registry, procs, state } = make({ worktrees: [{ ...spare, phase: "reserved" }] });
    await registry.wake(spare.id);
    expect(registry.get(spare.id)?.procs ?? null).toBeNull();
    state.requireWorktree(spare.id).phase = "warming";
    await registry.wake(spare.id);
    expect(procs.size).toBe(0);
    state.requireWorktree(spare.id).phase = "ready";
    await registry.wake(spare.id);
    expect(procs.get(spare.id)?.started.length).toBe(2);
  });

  test("a restart asked of an asleep proc's tab wakes the whole set", async () => {
    const { registry, procs } = make();
    await registry.start(wt, repo);
    await registry.sleep(wt.id, "nobody looked for 2 h");
    await registry.restartStream(wt.id, "web");
    expect(procs.get(wt.id)?.restarts).toEqual([]);
    expect(procs.get(wt.id)?.asleep).toBe(false);
    await registry.restartStream(wt.id, "web");
    expect(procs.get(wt.id)?.restarts).toEqual(["web"]);
  });

  test("holds count by tag and stop() forgets them", async () => {
    const { registry, hub } = make();
    const seen: Array<[string, number]> = [];
    hub.on("holdsChanged", (id, n) => seen.push([id, n]));
    registry.hold(wt.id, "turn");
    registry.hold(wt.id, "exec:1");
    registry.hold(wt.id, "turn");
    expect(registry.holdCount(wt.id)).toBe(2);
    registry.release(wt.id, "turn");
    registry.release(wt.id, "turn");
    expect(registry.holdCount(wt.id)).toBe(1);
    expect(seen).toEqual([
      [wt.id, 1],
      [wt.id, 2],
      [wt.id, 2],
      [wt.id, 1],
    ]);
    await registry.stop(wt.id);
    expect(registry.holdCount(wt.id)).toBe(0);
  });

  test("a command in the background or a wakeup booked keeps an idle agent busy and the machine wanted", () => {
    const { registry, agents } = make();
    registry.ensureAgent(wt);
    const agent = agents.get(wt.id)!;
    expect(registry.busy(wt.id)).toBe(false);
    expect(registry.demand()).toBeNull();
    agent.holding = 1;
    expect(registry.busy(wt.id)).toBe(true);
    expect(registry.anyBusy()).toBe(true);
    expect(registry.demand()).toBe("working");
    agent.holding = 0;
    expect(registry.busy(wt.id)).toBe(false);
    expect(registry.demand()).toBeNull();
  });

  test("awaitPreview answers once the preview runs, and at once when nothing is coming", async () => {
    const { registry, procs } = make();
    expect(await registry.awaitPreview(wt.id, 1000)).toBeNull();
    await registry.start(wt, repo);
    const fake = procs.get(wt.id)!;
    const t = await registry.awaitPreview(wt.id, 1000);
    expect(t?.port).toBe(fake.states().find((p) => p.name === "web")?.port);
    await registry.sleep(wt.id, "nobody looked for 2 h");
    const t0 = Date.now();
    expect(await registry.awaitPreview(wt.id, 1000)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(200);
  });
});

describe("process group ledger", () => {
  const running = (name: string, pid: number) => ({ name, command: "true", port: 1, status: "running" as const, pid });
  const pgids = (state: StateStore, id: string) => state.groups(id).map((g) => `${g.name}:${g.pgid}`);

  test("follows proc spawns and exits, the shell, the login and the agent process", async () => {
    const { registry, state, hub, procs, agents, terminals } = make();
    await registry.start(wt, repo);
    const web = procs.get(wt.id)!.spawnFake("web");
    hub.emit("proc", wt.id, running("web", web.pid));
    expect(pgids(state, wt.id)).toEqual([`web:${web.pid}`]);
    registry.openTerminal(wt.id, SHELL_STREAM, 80, 24);
    const shell = terminals.get(wt.id)![0]!;
    registry.startLogin(wt.id, { command: "/bin/login", args: [], env: {} });
    const login = terminals.get(wt.id)![1]!;
    agents.get(wt.id)!.setProcess(777);
    expect(pgids(state, wt.id)).toEqual([
      `web:${web.pid}`,
      "agent:claude:777",
      `shell:${shell.pid}`,
      `login:${login.pid}`,
    ]);
    web.exit(1);
    hub.emit("proc", wt.id, { ...running("web", web.pid), status: "crashed" });
    shell.exit(0);
    login.exit(1);
    agents.get(wt.id)!.setProcess(null);
    expect(pgids(state, wt.id)).toEqual([]);
  });

  test("a rebuild keeps an entry's first startedAt", async () => {
    const { registry, state, hub, procs } = make();
    await registry.start(wt, repo);
    const web = procs.get(wt.id)!.spawnFake("web");
    hub.emit("proc", wt.id, running("web", web.pid));
    const first = state.groups(wt.id)[0]!.startedAt;
    await Bun.sleep(5);
    hub.emit("proc", wt.id, running("web", web.pid));
    expect(state.groups(wt.id)[0]!.startedAt).toBe(first);
  });

  test("sleep and stop clear it; a removal hands what is still on it to the daemon's bucket", async () => {
    const { registry, state, hub, procs, terminals } = make();
    await registry.start(wt, repo);
    const web = procs.get(wt.id)!.spawnFake("web");
    hub.emit("proc", wt.id, running("web", web.pid));
    registry.openTerminal(wt.id, SHELL_STREAM, 80, 24);
    expect(state.groups(wt.id)).toHaveLength(2);
    // the fake's sleep leaves its pty alive, so the shell alone must not decide this
    web.exit(0);
    await registry.sleep(wt.id, "nobody looked");
    expect(pgids(state, wt.id)).toEqual([`shell:${terminals.get(wt.id)![0]!.pid}`]);
    await registry.stop(wt.id);
    expect(state.groups(wt.id)).toEqual([]);
    state.setGroups(wt.id, [{ pgid: 9, name: "web", startedAt: 0 }]);
    state.removeWorktree(wt.id);
    expect(state.allGroups()).toEqual([{ worktreeId: "daemon", pgid: 9, name: "web", startedAt: 0 }]);
  });

  test("a group that outlives its pty stays on the books until nothing in it answers", async () => {
    const alive = new Set<number>();
    const { registry, state, hub, procs } = make({ groupAlive: (pgid) => alive.has(pgid) });
    await registry.start(wt, repo);
    const web = procs.get(wt.id)!.spawnFake("web");
    hub.emit("proc", wt.id, running("web", web.pid));
    // the pty is gone but a member of its group still answers: a server stuck mid-close
    alive.add(web.pid);
    web.exit(0);
    hub.emit("proc", wt.id, { ...running("web", web.pid), status: "stopped" });
    expect(pgids(state, wt.id)).toEqual([`web:${web.pid}`]);
    alive.delete(web.pid);
    hub.emit("proc", wt.id, { ...running("web", web.pid), status: "stopped" });
    expect(pgids(state, wt.id)).toEqual([]);
  });

  test("a loose shell is recorded under its found id and goes with the prune", () => {
    const { registry, state, terminals } = make();
    registry.openLooseShell("disc-abc", "/nowhere", 80, 24);
    const t = terminals.get("disc-abc")![0]!;
    expect(pgids(state, "disc-abc")).toEqual([`shell:${t.pid}`]);
    registry.pruneLooseShells(new Set());
    expect(state.groups("disc-abc")).toEqual([]);
  });

  test("reclaimOrphans kills what the ledger names that is still up, stray adapters, and what a removed worktree left", async () => {
    const t = tmpRepo();
    cleanup = t.cleanup;
    const now = Date.now();
    const wtDir = (name: string) => `${t.paths.worktreesDir}/x/${name}`;
    const state = new StateStore(t.paths, {
      repos: [repo],
      worktrees: [{ ...wt }, { ...wt, id: "w2", path: wtDir("wt-live") }],
      sessions: {},
      groups: { w1: [{ pgid: 500, name: "web", startedAt: now - 60_000 }] },
      bootAt: "b1",
    });
    const killed: number[] = [];
    const vite = (name: string) => `node ${wtDir(name)}/packages/shell/node_modules/.bin/vite`;
    const rows = [
      { pid: 510, pgid: 500, ppid: 1, startedAt: now - 60_000, command: "node vite" },
      { pid: 700, pgid: 700, ppid: 1, startedAt: now - 60_000, command: `node ${t.paths.agentsDir}/claude/x.js` },
      // a server the ledger never had, from a worktree no record names, and one from a worktree still here
      { pid: 800, pgid: 790, ppid: 1, startedAt: now - 60_000, command: vite("wt-gone") },
      { pid: 810, pgid: 810, ppid: 1, startedAt: now - 60_000, command: vite("wt-live") },
    ];
    const registry = new RuntimeRegistry({
      hub: new Hub(),
      state,
      paths: t.paths,
      agents: fakeAgents(t.paths.agentsDir),
      bridgeScript: () => "",
      machine: { bootId: async () => "b1", psGroups: async () => rows },
      reclaim: async (pgid) => {
        killed.push(pgid);
      },
      ...fakeFactories().factories,
    });
    await registry.reclaimOrphans();
    expect(killed.sort()).toEqual([500, 700, 790]);
    expect(state.allGroups()).toEqual([]);
    expect(state.bootAt).toBe("b1");
  });

  test("reclaimOrphans on another boot kills nothing and stamps the new boot", async () => {
    const t = tmpRepo();
    cleanup = t.cleanup;
    const state = new StateStore(t.paths, {
      repos: [repo],
      worktrees: [{ ...wt }],
      sessions: {},
      groups: { w1: [{ pgid: 500, name: "web", startedAt: Date.now() }] },
      bootAt: "b1",
    });
    const killed: number[] = [];
    const registry = new RuntimeRegistry({
      hub: new Hub(),
      state,
      paths: t.paths,
      agents: fakeAgents(t.paths.agentsDir),
      bridgeScript: () => "",
      machine: {
        bootId: async () => "b2",
        psGroups: async () => [{ pid: 510, pgid: 500, ppid: 1, startedAt: Date.now(), command: "node vite" }],
      },
      reclaim: async (pgid) => {
        killed.push(pgid);
      },
      ...fakeFactories().factories,
    });
    await registry.reclaimOrphans();
    expect(killed).toEqual([]);
    expect(state.allGroups()).toEqual([]);
    expect(state.bootAt).toBe("b2");
  });
});

describe("a restart asked for by name", () => {
  const cliRepo: RepoInfo = {
    ...repo,
    config: { run: { web: "true", cli: { cmd: "cargo run -- demo.txt", view: "terminal" } } },
  };
  /** every line a proc's log was given, as the shell would be sent it */
  const logged = (hub: Hub) => {
    const lines: Array<[string, string, string]> = [];
    hub.on("log", (id, proc, line) => lines.push([id, proc, line]));
    return lines;
  };

  test("restarts the one proc and says why on its log", async () => {
    const { registry, procs, hub } = make();
    await registry.start(wt, repo);
    const lines = logged(hub);
    expect(await registry.restartProc(wt.id, "web", "restarting: the agent asked (new system)")).toBe("restarted");
    expect(procs.get(wt.id)!.restarts).toEqual(["web"]);
    // its sibling ran on: nothing was started a second time
    expect(procs.get(wt.id)!.started.map((p) => p.name)).toEqual(["api", "web"]);
    expect(lines).toEqual([[wt.id, "web", "restarting: the agent asked (new system)"]]);
  });

  test("with nothing running, the worktree's procs start", async () => {
    const { registry, procs } = make();
    expect(await registry.restartProc(wt.id, "web", "why")).toBe("started");
    expect(procs.get(wt.id)!.started.map((p) => p.name)).toEqual(["api", "web"]);
    expect(procs.get(wt.id)!.restarts).toEqual([]);
  });

  test("a name the run does not have is absent, cold or up", async () => {
    const { registry, procs } = make();
    expect(await registry.restartProc(wt.id, "nope", "why")).toBe("absent");
    expect(await registry.restartProc(wt.id, "nope", "why")).toBe("absent");
    expect(procs.get(wt.id)!.restarts).toEqual([]);
    expect(await registry.restartProc("gone", "web", "why")).toBe("absent");
  });

  test("asleep, the whole set wakes and no proc is restarted alone", async () => {
    const { registry, procs } = make();
    await registry.start(wt, repo);
    await registry.sleep(wt.id, "nobody looked");
    expect(await registry.restartProc(wt.id, "web", "why")).toBe("woke");
    expect(registry.isAsleep(wt.id)).toBe(false);
    expect(procs.get(wt.id)!.restarts).toEqual([]);
  });

  test("a run that changed since the procs came up brings the set back under it, asleep or awake", async () => {
    for (const asleep of [false, true]) {
      const { registry, procs, state } = make({ repo: { ...repo } });
      await registry.start(wt, repo);
      const before = procs.get(wt.id)!;
      if (asleep) await registry.sleep(wt.id, "nobody looked");
      state.requireRepo(repo.id).config = { run: { api: "true", web: "bun dev", jobs: "bun jobs.ts" } };
      // a command the file has only just named is started by asking for it
      expect(await registry.restartProc(wt.id, "jobs", "why")).toBe("resettled");
      const after = procs.get(wt.id)!;
      expect(after).not.toBe(before);
      expect(before.stopped).toBe(true);
      expect(after.started.map((p) => [p.name, p.command])).toEqual([
        ["api", "true"],
        ["jobs", "bun jobs.ts"],
        ["web", "bun dev"],
      ]);
      expect(registry.isAsleep(wt.id)).toBe(false);
      cleanup();
    }
    cleanup = () => {};
  });

  test("a settings change that moves no command restarts the one proc", async () => {
    const { registry, procs, state } = make({ repo: { ...repo } });
    await registry.start(wt, repo);
    state.requireRepo(repo.id).config = { ...repo.config, check: "bun test" };
    expect(await registry.restartProc(wt.id, "web", "why")).toBe("restarted");
    expect(procs.get(wt.id)!.stopped).toBe(false);
    expect(procs.get(wt.id)!.restarts).toEqual(["web"]);
  });

  test("a proc whose own setup is running, and a worktree whose setup is, are left to it", async () => {
    const { registry, procs } = make();
    await registry.start(wt, repo);
    registry.preparing(wt.id, "db", "postgres", "setup: createdb");
    expect(await registry.restartProc(wt.id, "db", "why")).toBe("preparing");
    registry.markSetup(wt.id, true);
    expect(registry.isSettingUp(wt.id)).toBe(true);
    expect(await registry.restartProc(wt.id, "web", "why")).toBe("setup");
    expect(procs.get(wt.id)!.restarts).toEqual([]);
  });

  test("a terminal run someone typed into is marked stale and left running", async () => {
    const { registry, procs, hub } = make({ repo: cliRepo });
    await registry.start(wt, cliRepo);
    const lines = logged(hub);
    procs.get(wt.id)!.typed.add("cli");
    expect(await registry.restartProc(wt.id, "cli", "why")).toBe("held");
    expect(await registry.restartProc(wt.id, "cli", "why")).toBe("held");
    expect(procs.get(wt.id)!.restarts).toEqual([]);
    expect(procs.get(wt.id)!.reruns).toEqual([]);
    expect(
      procs
        .get(wt.id)!
        .states()
        .find((p) => p.name === "cli")?.stale,
    ).toBe(true);
    // nothing went down, so nothing is said to have
    expect(lines).toEqual([]);
    // one nobody typed into is run again
    procs.get(wt.id)!.typed.clear();
    expect(await registry.restartProc(wt.id, "cli", "why")).toBe("restarted");
    expect(procs.get(wt.id)!.restarts).toEqual(["cli"]);
  });

  test("a stop whose kills are still out is waited for, so no second set comes up beside it", async () => {
    const { registry, procs } = make();
    await registry.start(wt, repo);
    const old = procs.get(wt.id)!;
    let release = () => {};
    const killed = new Promise<void>((r) => {
      release = r;
    });
    const stopAll = old.stopAll.bind(old);
    old.stopAll = async () => {
      await killed;
      await stopAll();
    };
    const stop = registry.stopProcs(wt.id);
    expect(registry.settling(wt.id)).toBe(true);
    const asked = registry.restartProc(wt.id, "web", "why");
    await Bun.sleep(30);
    expect(procs.get(wt.id)).toBe(old);
    release();
    await stop;
    expect(await asked).toBe("started");
    expect(procs.get(wt.id)).not.toBe(old);
    expect(registry.settling(wt.id)).toBe(false);
  });

  test("a start already under way is joined, and its fresh proc is not restarted again", async () => {
    const { registry, procs } = make();
    const starting = registry.start(wt, repo);
    expect(registry.settling(wt.id)).toBe(true);
    expect(await registry.restartProc(wt.id, "web", "why")).toBe("started");
    await starting;
    expect(procs.get(wt.id)!.restarts).toEqual([]);
    expect(procs.get(wt.id)!.started.map((p) => p.name)).toEqual(["api", "web"]);
  });
});
