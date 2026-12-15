import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOGIN_STREAM, type Remote, type RepoInfo, SHELL_STREAM, type WorktreeInfo } from "@toyon/shared";
import { fakeAgents, fakeFactories } from "../../test/helpers/fakes.ts";
import { tmpRepo } from "../../test/helpers/tmp-repo.ts";
import { UploadStore } from "../agent/uploads.ts";
import { UserError } from "../core/errors.ts";
import { Hub } from "../core/hub.ts";
import { StateStore } from "../core/state.ts";
import { DECLARED_PATH, type Declared, type DeclaredSource, readDeclared } from "../preview/declared.ts";
import { PageErrorService } from "../preview/errors.ts";
import { PressTool } from "../preview/press.ts";
import { ShotTool } from "../preview/shot.ts";
import { Views } from "../preview/views.ts";
import { type PortLease, pickFrontPort } from "./ports.ts";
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

/** a fixed range of forwarded preview ports, two unless said, the way a front that forwards a
 * handful pins them */
function fewPorts(to = 2): PortLease & { held: Set<number> } {
  const range = { from: 1, to };
  const held = new Set<number>();
  return {
    held,
    lease(last) {
      const port = pickFrontPort(last, range, held, () => true);
      if (port !== null) held.add(port);
      return port;
    },
    release: (port) => held.delete(port),
    ranged: () => true,
    label: () => `1-${to}`,
    // a record that still names a range port gets one of its own, as the daemon's ports give it
    own: (current) => (current >= 1 && current <= to ? 50000 + current : current),
    setRange: () => {},
  };
}

function make(
  opts: {
    worktrees?: WorktreeInfo[];
    ports?: PortLease;
    /** the public name as it stands, for the range the proxies must sit in */
    remote?: () => Remote | null;
    shown?: (id: string) => boolean;
    mainLeads?: (repoId: string) => boolean;
    /** the repo on the record, for what the registry resolves on its own (a take-over reads it) */
    repo?: RepoInfo;
    /** which fake groups still answer; none, unless a test says, since fake pids are nobody's */
    groupAlive?: (pgid: number) => boolean;
    /** the shell a terminal opens; the registry's own choice when absent */
    shell?: () => [file: string, args: string[]];
    /** the listener on a forwarded port, for one that will not bind; the fake when absent */
    makeFront?: () => never;
    /** real listeners on real ports for the proxy and its forwarded port, in place of the fakes */
    listen?: true;
    /** what a preview command answers when asked what it serves; nothing, unless a test says */
    declares?: (src: DeclaredSource) => Promise<Declared | null>;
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
  /** every ask of a preview command for what it serves, in order */
  const declareAsks: DeclaredSource[] = [];
  const registry = new RuntimeRegistry({
    hub,
    state,
    paths: t.paths,
    agents,
    bridgeScript: () => "",
    ports: opts.ports,
    remote: opts.remote,
    shown: opts.shown,
    mainLeads: opts.mainLeads,
    groupAlive: opts.groupAlive ?? (() => false),
    readDeclared: (src) => {
      declareAsks.push(src);
      return opts.declares?.(src) ?? Promise.resolve({});
    },
    ...(opts.shell ? { shell: opts.shell } : {}),
    ...f.factories,
    ...(opts.makeFront ? { makeFront: opts.makeFront } : {}),
    ...(opts.listen ? { makeProxy: undefined, makeFront: undefined } : {}),
  });
  return { state, hub, registry, declareAsks, uploadsDir: t.paths.uploadsDir, ...f };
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

  describe("the still and the input path the preview command declares", () => {
    const both = async () => ({ still: "/screen.png", input: "/touch" });
    /** the preview command comes up again as another process, as a restart leaves it */
    const again = async (m: ReturnType<typeof make>, pid: number) => {
      m.procs.get(wt.id)!.fate.set("web", { pid });
      await m.registry.restartProc(wt.id, "web", "restarting: a test asked");
    };

    test("are on the port the preview command answers on, and asked for once for a run of it", async () => {
      const { registry, declareAsks } = make({ declares: both });
      expect(await registry.stillOf(wt.id)).toBeNull();
      expect(await registry.stillOf("nope")).toBeNull();
      await registry.start(wt, repo);
      // nothing is asked until a tool needs the answer
      expect(declareAsks).toEqual([]);
      const port = registry.previewTarget(wt.id)!.port;
      expect(await registry.stillOf(wt.id)).toEqual({
        name: "web",
        path: "/screen.png",
        url: `http://127.0.0.1:${port}/screen.png`,
        port,
      });
      expect(await registry.inputOf(wt.id)).toEqual({
        name: "web",
        path: "/touch",
        url: `http://127.0.0.1:${port}/touch`,
        port,
      });
      // the preview command alone, on its own port, and once
      expect(declareAsks).toEqual([{ name: "web", url: `http://127.0.0.1:${port}${DECLARED_PATH}`, port }]);
    });

    test("are asked for again when the command restarts", async () => {
      let serves: Declared = {};
      const m = make({ declares: async () => serves });
      await m.registry.start(wt, repo);
      expect(await m.registry.stillOf(wt.id)).toBeNull();
      expect(await m.registry.stillOf(wt.id)).toBeNull();
      expect(m.declareAsks).toHaveLength(1);
      // the next build of the adapter says more
      serves = await both();
      expect(await m.registry.stillOf(wt.id)).toBeNull();
      await again(m, 4001);
      expect(await m.registry.stillOf(wt.id)).toMatchObject({ path: "/screen.png" });
      expect(m.declareAsks).toHaveLength(2);
    });

    test("an input with no still is no program behind a page, and a still alone takes no input", async () => {
      const m = make({ declares: async () => ({ input: "/touch" }) });
      await m.registry.start(wt, repo);
      expect(await m.registry.stillOf(wt.id)).toBeNull();
      expect(await m.registry.inputOf(wt.id)).toBeNull();
      const alone = make({ declares: async () => ({ still: "/still.png?scale=2" }) });
      await alone.registry.start(wt, repo);
      expect(await alone.registry.stillOf(wt.id)).toMatchObject({ path: "/still.png?scale=2" });
      expect(await alone.registry.inputOf(wt.id)).toBeNull();
    });

    test("stand while the command is down, and through a run that does not answer", async () => {
      let answers = true;
      const m = make({ declares: async () => (answers ? both() : null) });
      await m.registry.start(wt, repo);
      // never asked, a command that is down is a web page as far as anyone knows
      await m.registry.sleep(wt.id, "test");
      expect(await m.registry.stillOf(wt.id)).toBeNull();
      await m.registry.wake(wt.id);
      expect(await m.registry.stillOf(wt.id)).toMatchObject({ path: "/screen.png" });
      // asked while it ran: down, it is still a program behind a page
      await m.registry.sleep(wt.id, "test");
      expect(await m.registry.stillOf(wt.id)).toBe("down");
      expect(await m.registry.inputOf(wt.id)).toBe("down");
      expect(m.declareAsks).toHaveLength(1);
      // up again and listening before it can say anything: its last word stands, and it is asked
      // again by each call until it answers
      await m.registry.wake(wt.id);
      answers = false;
      await again(m, 4002);
      expect(await m.registry.stillOf(wt.id)).toMatchObject({ path: "/screen.png" });
      expect(await m.registry.stillOf(wt.id)).toMatchObject({ path: "/screen.png" });
      expect(m.declareAsks).toHaveLength(3);
      answers = true;
      expect(await m.registry.inputOf(wt.id)).toMatchObject({ path: "/touch" });
      expect(await m.registry.inputOf(wt.id)).toMatchObject({ path: "/touch" });
      expect(m.declareAsks).toHaveLength(4);
      // gone with the procs
      await m.registry.stopProcs(wt.id);
      expect(await m.registry.stillOf(wt.id)).toBeNull();
    });

    describe("against a stand-in server", () => {
      /** a PNG as far as its header, which carries the size */
      const png = (width: number, height: number) => {
        const head = Buffer.alloc(33);
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
        head.writeUInt32BE(13, 8);
        head.write("IHDR", 12, "latin1");
        head.writeUInt32BE(width, 16);
        head.writeUInt32BE(height, 20);
        return head;
      };
      const servers: Array<{ stop: (force: boolean) => unknown }> = [];
      afterEach(() => {
        for (const s of servers.splice(0)) s.stop(true);
      });

      /** The registry with the real ask, its preview command answering on a server here, and the
       * two tools reading the registry as the daemon wires them. No tab is open. */
      async function wired(fetch: (req: Request) => Response | Promise<Response>) {
        const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch });
        servers.push(server);
        const m = make({ declares: (src) => readDeclared(src) });
        await m.registry.start(wt, repo);
        m.procs.get(wt.id)!.fate.set("web", { pid: 4003, boundPort: server.port });
        await m.registry.restartProc(wt.id, "web", "restarting: a test asked");
        const views = new Views();
        const errors = new PageErrorService({ hub: m.hub, known: () => true });
        const shots = new ShotTool({
          hub: m.hub,
          known: () => true,
          uploads: new UploadStore(m.uploadsDir),
          still: (id) => m.registry.stillOf(id),
          views,
          errors,
        });
        const press = new PressTool({
          hub: m.hub,
          standing: () => ({ mode: "sandbox", remotes: [] }),
          turning: () => true,
          shots,
          views,
          errors,
          input: (id) => m.registry.inputOf(id),
          still: (id) => m.registry.stillOf(id),
          screen: { sleep: async () => {} },
        });
        return { ...m, shots, press, port: server.port };
      }

      /** an adapter: it says what it serves, gives its still, takes input, and serves a page */
      function adapter(posted: unknown[]) {
        return async (req: Request): Promise<Response> => {
          const { pathname } = new URL(req.url);
          if (pathname === DECLARED_PATH) {
            return Response.json({ toyon: "adapter", still: "/screen.png", input: "/touch" });
          }
          if (pathname === "/screen.png") {
            return new Response(new Uint8Array(png(160, 144)), {
              headers: { "content-type": "image/png", "x-toyon-note": `served at ${pathname}` },
            });
          }
          if (req.method === "POST") {
            posted.push([pathname, await req.json()]);
            return new Response(null, { status: 204 });
          }
          return new Response("<!doctype html><canvas></canvas>", { headers: { "content-type": "text/html" } });
        };
      }

      test("a command that declares both paths gives its still and takes a press", async () => {
        const posted: unknown[] = [];
        const { shots, press } = await wired(adapter(posted));
        const shot = await shots.call(wt.id, {});
        expect(shot.isError).toBeUndefined();
        expect(shot.text).toBe(
          "This preview is a program behind a page, which has no page of yours, so this is `web`'s own still (/screen.png), 160 by 144 pixels: the program's screen, without the page around it. `web` says of it: \"served at /screen.png\".",
        );
        expect(shot.images).toHaveLength(1);
        const pressed = await press.call(wt.id, { do: "click", at: [80, 72] });
        expect(pressed.isError).toBeUndefined();
        expect(pressed.text).toContain("so this went to `web`'s own screen (/touch): tapped at 80, 72.");
        expect(posted).toEqual([
          ["/touch", { t: "touch", phase: "start", id: 0, x: 0.5, y: 0.5 }],
          ["/touch", { t: "touch", phase: "end", id: 0, x: 0.5, y: 0.5 }],
        ]);
      });

      test("a dev server that answers every path with its page, or with JSON of its own, is a web page as before", async () => {
        const index = () => new Response("<!doctype html><div id=root>", { headers: { "content-type": "text/html" } });
        // what an API might say at any path: JSON, and a still of its own that nobody declared
        const api = () => Response.json({ still: "/screen.png", input: "/touch", status: "ok" });
        for (const fetch of [index, api]) {
          const { shots, press, registry } = await wired(fetch);
          expect(await registry.stillOf(wt.id)).toBeNull();
          const shot = await shots.call(wt.id, {});
          expect(shot.isError).toBe(true);
          expect(shot.text).toStartWith("Toyon is not open in any browser tab");
          expect((await press.call(wt.id, { do: "key", key: "Enter" })).text).toStartWith("You have no page up");
        }
      });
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

  describe("where a front forwards a fixed few preview ports", () => {
    const a: WorktreeInfo = { ...wt, id: "a", path: "/nowhere/a", proxyPort: 50001, title: "a", viewedAt: 100 };
    const b: WorktreeInfo = { ...wt, id: "b", path: "/nowhere/b", proxyPort: 50002, title: "b", viewedAt: 200 };
    const c: WorktreeInfo = { ...wt, id: "c", path: "/nowhere/c", proxyPort: 50003, title: "c", viewedAt: 300 };
    const s: WorktreeInfo = { ...spare, proxyPort: 50009 };
    const awake = (procs: Map<string, { asleep: boolean }>, id: string) => procs.get(id)?.asleep === false;

    test("a copy listens on its own port and on a forwarded one beside it", async () => {
      const ports = fewPorts();
      const { registry, proxies, fronts, state } = make({ worktrees: [a], ports });
      await registry.start(a, repo);
      expect(proxies.get(a.id)?.port).toBe(50001);
      expect(state.worktree(a.id)?.proxyPort).toBe(50001);
      expect(fronts.map((f) => f.port)).toEqual([1]);
      expect(registry.frontOf(a.id)).toBe(1);
      expect([...registry.appPorts()]).toContain(1);
      // forwarded, so there is nothing to tell its agent
      expect(registry.previewStanding(a.id)).toEqual({ status: "running", url: "http://127.0.0.1:40002" });
    });

    test("a record that names a range port gets a port of its own", async () => {
      const ports = fewPorts();
      const { registry, proxies, state } = make({ worktrees: [{ ...a, proxyPort: 2 }], ports });
      await registry.start(a, repo);
      expect(state.worktree(a.id)?.proxyPort).toBe(50002);
      expect(proxies.get(a.id)?.port).toBe(50002);
      expect(registry.frontOf(a.id)).toBe(1);
    });

    test("it names that port before its commands start, so no shell frames the range port meanwhile", async () => {
      const ports = fewPorts();
      const { registry, procs, state, hub } = make({ worktrees: [{ ...a, proxyPort: 2 }], ports });
      const told: Array<{ port: number | undefined; started: number }> = [];
      hub.on("worktreesChanged", () =>
        told.push({ port: state.worktree(a.id)?.proxyPort, started: procs.get(a.id)?.started.length ?? 0 }),
      );
      await registry.start(a, repo);
      expect(told[0]).toEqual({ port: 50002, started: 0 });
    });

    test("sleep gives the forwarded port back and keeps the proxy; wake takes one again", async () => {
      const ports = fewPorts();
      const { registry, proxies, fronts, procs } = make({ worktrees: [a, b], ports });
      await registry.start(a, repo);
      const proxy = proxies.get(a.id)!;
      await registry.sleep(a.id, "nobody looked for 2 h");
      expect(fronts[0]?.stopped).toBe(true);
      expect(registry.frontOf(a.id)).toBeUndefined();
      expect(ports.held.size).toBe(0);
      expect(procs.get(a.id)?.asleep).toBe(true);
      // the page on this machine is where it was, and a request there is what wakes it
      expect(proxy.stopped).toBe(false);
      expect(registry.get(a.id)?.proxy).toBe(proxy);
      // another copy takes its port meanwhile, so it comes back on the other one
      await registry.start(b, repo);
      expect(registry.frontOf(b.id)).toBe(1);
      await registry.wake(a.id);
      expect(awake(procs, a.id)).toBe(true);
      expect(registry.get(a.id)?.proxy).toBe(proxy);
      expect(registry.frontOf(a.id)).toBe(2);
    });

    test("a copy keeps the forwarded port it held last while that is free", async () => {
      const ports = fewPorts();
      const { registry } = make({ worktrees: [a, b], ports });
      await registry.start(b, repo);
      await registry.start(a, repo);
      expect(registry.frontOf(a.id)).toBe(2);
      await registry.sleep(a.id, "nobody looked for 2 h");
      await registry.sleep(b.id, "nobody looked for 2 h");
      await registry.wake(a.id);
      expect(registry.frontOf(a.id)).toBe(2);
    });

    test("a public name turned on moves no proxy: each copy gets a forwarded port as far as they go", async () => {
      // none until the name arrives, then the two ports a front forwards
      let ranged = false;
      const held = new Set<number>();
      const ports: PortLease = {
        lease(last) {
          const port = pickFrontPort(last, ranged ? { from: 1, to: 2 } : null, held, () => true);
          if (port !== null) held.add(port);
          return port;
        },
        release: (port) => held.delete(port),
        ranged: () => ranged,
        label: () => "1-2",
        own: (current) => current,
        setRange: (r) => {
          ranged = r !== null;
          if (r === null) held.clear();
        },
      };
      let remote: Remote | null = null;
      const { registry, proxies, fronts, procs } = make({ worktrees: [a, b, c], ports, remote: () => remote });
      await registry.start(a, repo);
      await registry.start(b, repo);
      await registry.start(c, repo);
      const before = [a, b, c].map((w) => proxies.get(w.id)!);
      expect(before.map((p) => p.port)).toEqual([50001, 50002, 50003]);
      expect(fronts).toEqual([]);

      remote = { host: "mac.tail1234.ts.net", previews: "https://mac.tail1234.ts.net:{port}", front: "local" };
      registry.remoteChanged();
      expect(before.some((p) => p.stopped)).toBe(false);
      expect([a, b, c].map((w) => registry.get(w.id)?.proxy)).toEqual(before);
      // the two looked at last get the two ports, and the third runs on without one
      expect(registry.frontOf(c.id)).toBe(1);
      expect(registry.frontOf(b.id)).toBe(2);
      expect(registry.frontOf(a.id)).toBeUndefined();
      expect(awake(procs, a.id)).toBe(true);
      expect(held).toEqual(new Set([1, 2]));
      // the name gone: the forwarded listeners and the leases go, the proxies stay
      remote = null;
      registry.remoteChanged();
      expect(ranged).toBe(false);
      expect(held.size).toBe(0);
      expect(fronts.every((f) => f.stopped)).toBe(true);
      expect(registry.frontOf(c.id)).toBeUndefined();
      expect(before.some((p) => p.stopped)).toBe(false);
    });

    test("with every forwarded port held, a copy coming up runs without one and its agent is told", async () => {
      const ports = fewPorts();
      const { registry, procs, proxies } = make({ worktrees: [a, b, c], ports });
      await registry.start(a, repo);
      await registry.start(b, repo);
      await registry.start(c, repo);
      expect(procs.get(c.id)?.started.map((p) => p.name)).toEqual(["api", "web"]);
      expect(proxies.get(c.id)?.port).toBe(50003);
      expect(registry.frontOf(c.id)).toBeUndefined();
      expect(registry.previewStanding(c.id)).toEqual({
        status: "running",
        url: "http://127.0.0.1:40002",
        unforwarded: "1-2",
      });
      // nobody gave anything up for it
      expect([a, b].map((w) => awake(procs, w.id))).toEqual([true, true]);
      expect([a, b].map((w) => registry.frontOf(w.id))).toEqual([1, 2]);
    });

    test("nine copies over eight ports: the ninth's commands run, restart answers and its still is there", async () => {
      const nine = Array.from({ length: 9 }, (_, i) => ({
        ...wt,
        id: `n${i + 1}`,
        path: `/nowhere/n${i + 1}`,
        proxyPort: 50001 + i,
        title: `n${i + 1}`,
      }));
      const ports = fewPorts(8);
      const { registry, procs } = make({
        worktrees: nine,
        ports,
        declares: async () => ({ still: "/still.png", input: "/input" }),
      });
      for (const w of nine) {
        await registry.start(w, repo);
        // each is mid-turn, as nine agents at work are
        registry.hold(w.id, "turn");
      }
      const ninth = nine[8]!;
      expect(nine.map((w) => awake(procs, w.id))).toEqual(Array(9).fill(true));
      expect(nine.map((w) => registry.frontOf(w.id))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, undefined]);
      expect(await registry.restartProc(ninth.id, "web", "restarting: the agent asked (new build)")).toBe("restarted");
      expect(procs.get(ninth.id)!.restarts).toEqual(["web"]);
      const port = registry.previewTarget(ninth.id)!.port;
      expect(await registry.stillOf(ninth.id)).toEqual({
        name: "web",
        path: "/still.png",
        url: `http://127.0.0.1:${port}/still.png`,
        port,
      });
      expect(await registry.inputOf(ninth.id)).toMatchObject({ name: "web", path: "/input", port });
      // asleep, a restart wakes it whatever the ports
      await registry.sleep(ninth.id, "short of memory");
      expect(await registry.restartProc(ninth.id, "web", "why")).toBe("woke");
      expect(awake(procs, ninth.id)).toBe(true);
    });

    test("a copy a tab shows takes the port of the one looked at longest ago, which keeps running", async () => {
      const ports = fewPorts();
      let shown: string | null = null;
      const { registry, procs, fronts, hub } = make({ worktrees: [a, b, c], ports, shown: (id) => id === shown });
      await registry.start(a, repo);
      await registry.start(b, repo);
      await registry.start(c, repo);
      expect(registry.frontOf(c.id)).toBeUndefined();
      // opening it is a wake of a copy that is already up
      let changed = 0;
      hub.on("worktreesChanged", () => changed++);
      shown = c.id;
      await registry.wake(c.id);
      expect(registry.frontOf(c.id)).toBe(1);
      expect(changed).toBe(1);
      expect(fronts[0]?.stopped).toBe(true);
      expect(registry.frontOf(a.id)).toBeUndefined();
      expect(awake(procs, a.id)).toBe(true);
      expect(procs.get(a.id)?.states()[0]?.detail).toBeUndefined();
      expect(registry.frontOf(b.id)).toBe(2);
      // a wake that changes nothing says nothing
      await registry.wake(c.id);
      expect(changed).toBe(1);
    });

    test("a copy on screen keeps its port, and one at rest gives its up before one mid-turn", async () => {
      const ports = fewPorts(3);
      const shown = new Set<string>([a.id]);
      const d: WorktreeInfo = { ...wt, id: "d", path: "/nowhere/d", proxyPort: 50004, title: "d", viewedAt: 400 };
      const e: WorktreeInfo = { ...wt, id: "e", path: "/nowhere/e", proxyPort: 50005, title: "e", viewedAt: 500 };
      const { registry, procs } = make({ worktrees: [a, b, c, d, e], ports, shown: (id) => shown.has(id) });
      await registry.start(a, repo);
      await registry.start(b, repo);
      await registry.start(c, repo);
      registry.hold(b.id, "turn");
      shown.add(d.id);
      await registry.start(d, repo);
      // a is on screen and b is mid-turn, so c gives its up, though b was looked at longer ago
      expect([a, b, c, d].map((w) => registry.frontOf(w.id))).toEqual([1, 2, undefined, 3]);
      // with a and d on screen, the one mid-turn is all that is left to take from: it runs on
      shown.add(e.id);
      await registry.start(e, repo);
      expect([a, b, d, e].map((w) => registry.frontOf(w.id))).toEqual([1, undefined, 3, 2]);
      expect([a, b, c, d, e].map((w) => awake(procs, w.id))).toEqual(Array(5).fill(true));
    });

    test("with every holder on screen, the one opening goes without and nothing is refused", async () => {
      const ports = fewPorts();
      const { registry, procs } = make({ worktrees: [a, b, c], ports, shown: () => true });
      await registry.start(a, repo);
      await registry.start(b, repo);
      await registry.start(c, repo);
      expect([a, b, c].map((w) => registry.frontOf(w.id))).toEqual([1, 2, undefined]);
      expect(awake(procs, c.id)).toBe(true);
    });

    test("a forwarded port that comes free goes to a copy up without one: on screen first, then looked at last", async () => {
      const ports = fewPorts();
      const d: WorktreeInfo = { ...wt, id: "d", path: "/nowhere/d", proxyPort: 50004, title: "d", viewedAt: 50 };
      let shown: string | null = null;
      const { registry } = make({ worktrees: [a, b, c, d], ports, shown: (id) => id === shown });
      await registry.start(a, repo);
      await registry.start(b, repo);
      await registry.start(c, repo);
      await registry.start(d, repo);
      await registry.sleep(a.id, "nobody looked for 2 h");
      expect(registry.frontOf(c.id)).toBe(1);
      expect(registry.frontOf(d.id)).toBeUndefined();
      // a comes back with none to be had; b going leaves one, and the one on screen has it
      await registry.wake(a.id);
      expect(registry.frontOf(a.id)).toBeUndefined();
      shown = d.id;
      await registry.stopProcs(b.id);
      expect(registry.frontOf(d.id)).toBe(2);
      expect(registry.frontOf(a.id)).toBeUndefined();
      await registry.stop(c.id);
      expect(registry.frontOf(a.id)).toBe(1);
    });

    test("a copy on screen with none takes one when a row that held it against it leaves its screen", async () => {
      const ports = fewPorts();
      const shown = new Set<string>([a.id, b.id, c.id]);
      const { registry, hub } = make({ worktrees: [a, b, c], ports, shown: (id) => shown.has(id) });
      await registry.start(a, repo);
      await registry.start(b, repo);
      await registry.start(c, repo);
      expect(registry.frontOf(c.id)).toBeUndefined();
      let changed = 0;
      hub.on("worktreesChanged", () => changed++);
      // nothing left a screen that matters: nothing moves and nothing is said
      registry.unshown();
      expect(changed).toBe(0);
      shown.delete(b.id);
      registry.unshown();
      expect(registry.frontOf(c.id)).toBe(2);
      expect(registry.frontOf(b.id)).toBeUndefined();
      expect(changed).toBe(1);
    });

    test("a spare nobody shows comes up warm and takes no one's port", async () => {
      const ports = fewPorts();
      const { registry, procs } = make({ worktrees: [a, b, s], ports });
      await registry.start(a, repo);
      await registry.start(b, repo);
      await registry.start(s, repo);
      expect(procs.get(s.id)?.started.length).toBe(2);
      expect(registry.frontOf(s.id)).toBeUndefined();
      expect([a, b].map((w) => registry.frontOf(w.id))).toEqual([1, 2]);
    });

    test("a spare a tab shows is the plus: it takes a port like any shown row, and gives its up first", async () => {
      const ports = fewPorts();
      let shown: string | null = s.id;
      const { registry, procs } = make({ worktrees: [a, b, s], ports, shown: (id) => id === shown });
      await registry.start(a, repo);
      await registry.start(b, repo);
      await registry.start(s, repo);
      expect(registry.frontOf(s.id)).toBe(1);
      expect(registry.frontOf(a.id)).toBeUndefined();
      expect(awake(procs, a.id)).toBe(true);
      // a spare was never looked at, so it is ahead of b when a is opened again
      shown = a.id;
      await registry.wake(a.id);
      expect(registry.frontOf(a.id)).toBe(1);
      expect(registry.frontOf(s.id)).toBeUndefined();
      expect(registry.frontOf(b.id)).toBe(2);
    });

    test("on real sockets: every copy answers on its own port, and a forwarded one answers the public name", async () => {
      const free = () => {
        const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
        const port = srv.port ?? 0;
        srv.stop(true);
        return port;
      };
      const [own1, own2, forwarded] = [free(), free(), free()] as [number, number, number];
      // one port forwarded, for two copies
      const held = new Set<number>();
      const ports: PortLease = {
        lease() {
          if (held.has(forwarded)) return null;
          held.add(forwarded);
          return forwarded;
        },
        release: (port) => held.delete(port),
        ranged: () => true,
        label: () => String(forwarded),
        own: (current) => current,
        setRange: () => {},
      };
      const remote: Remote = {
        host: "mac.tail1234.ts.net",
        previews: "https://mac.tail1234.ts.net:{port}",
        front: "local",
      };
      const x = { ...a, proxyPort: own1 };
      const y = { ...b, proxyPort: own2 };
      const { registry } = make({ worktrees: [x, y], ports, remote: () => remote, listen: true });
      const status = (port: number, headers: Record<string, string> = {}) =>
        fetch(`http://127.0.0.1:${port}/`, { headers }).then(
          (r) => r.status,
          () => "refused",
        );
      const named = { host: `mac.tail1234.ts.net:${forwarded}`, "x-forwarded-proto": "https" };
      try {
        await registry.start(x, repo);
        await registry.start(y, repo);
        expect(registry.frontOf(x.id)).toBe(forwarded);
        expect(registry.frontOf(y.id)).toBeUndefined();
        // both answer the shell on this machine, whatever became of the one forwarded port
        expect(await status(own1)).not.toBe("refused");
        expect(await status(own2)).not.toBe("refused");
        // the forwarded port is behind the door: the public name comes in, and with no grant goes no further
        expect(await status(forwarded, named)).toBe(403);
        // asleep, the forwarded port goes to the copy that is up, and the own port still answers
        await registry.sleep(x.id, "nobody looked for 2 h");
        expect(registry.frontOf(y.id)).toBe(forwarded);
        expect(await status(forwarded, named)).toBe(403);
        // a request on its own port is what wakes an asleep copy, with the forwarded port taken
        expect(await status(own1)).not.toBe("refused");
        expect(registry.isAsleep(x.id)).toBe(false);
        expect(registry.frontOf(x.id)).toBeUndefined();
        // the other going leaves the forwarded port to it
        await registry.stop(y.id);
        expect(await status(own2)).toBe("refused");
        expect(registry.frontOf(x.id)).toBe(forwarded);
        expect(await status(forwarded, named)).toBe(403);
        await registry.stop(x.id);
        expect(await status(forwarded, named)).toBe("refused");
        expect(await status(own1)).toBe("refused");
      } finally {
        await registry.stop(x.id);
        await registry.stop(y.id);
      }
    });

    test("a forwarded port something else has bound is given back, and the copy runs on", async () => {
      const ports = fewPorts();
      const { registry, procs } = make({
        worktrees: [a],
        ports,
        makeFront: () => {
          throw new Error("EADDRINUSE");
        },
      });
      await registry.start(a, repo);
      expect(registry.frontOf(a.id)).toBeUndefined();
      expect(ports.held.size).toBe(0);
      expect(awake(procs, a.id)).toBe(true);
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
