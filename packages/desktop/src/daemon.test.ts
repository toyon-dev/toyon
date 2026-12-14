import { describe, expect, test } from "bun:test";
import { cliEnv, type DaemonInfra, DaemonLink, daemonPlace, type Health } from "./daemon.ts";
import { locateRuntime, readBuild } from "./runtime.ts";

const release = readBuild({});
const runtime = locateRuntime("/Applications/Toyon.app/Contents/Resources", release);
const place = daemonPlace(release, {}, "/Users/me");

function world(
  over: Partial<{ up: Health | null; starts: boolean; says: string; files: Record<string, string>; live: number[] }>,
) {
  const state = {
    up: null as Health | null,
    starts: true,
    /** what the CLI prints last when the start went well */
    says: "http://toyon.localhost:4141/#token=abc123\n",
    files: {} as Record<string, string>,
    live: [] as number[],
    ...over,
  };
  const ran: string[][] = [];
  /** each ask of the daemon, by whether it was to read its login session again */
  const asked: boolean[] = [];
  const infra: DaemonInfra = {
    health: async (_base, fresh) => {
      asked.push(fresh === true);
      return state.up;
    },
    run: async (file, args) => {
      ran.push([file, ...args]);
      return {
        ok: state.starts,
        stdout: `starting Toyon daemon…\n${state.starts ? state.says : ""}`,
        stderr: state.starts ? "" : "daemon failed to start; `toyon logs` shows why\n",
      };
    },
    read: (file) => state.files[file] ?? null,
    alive: (pid) => state.live.includes(pid),
  };
  return { link: new DaemonLink(runtime, place, {}, infra), ran, asked, state };
}

describe("daemonPlace", () => {
  test("a release means the daemon every toyon on the machine means", () => {
    expect(place).toEqual({ home: "/Users/me/.toyon", port: 4141 });
  });

  test("a build from a checkout may have a daemon of its own", () => {
    const dev = readBuild({ toyon: { dev: { bun: "/b", cli: "/c", home: "/tmp/h", port: 4190 } } });
    expect(daemonPlace(dev, {}, "/Users/me")).toEqual({ home: "/tmp/h", port: 4190 });
  });

  test("the environment names another daemon the way it does for the CLI", () => {
    expect(daemonPlace(release, { TOYON_HOME: "/tmp/h", TOYON_PORT: "7791" }, "/Users/me")).toEqual({
      home: "/tmp/h",
      port: 7791,
    });
    expect(daemonPlace(release, { TOYON_PORT: "not a port" }, "/Users/me").port).toBe(4141);
  });
});

describe("cliEnv", () => {
  test("Electron's own variables stay behind, and the bundle's tools are named", () => {
    const env = cliEnv(
      { PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "--inspect", HOME: "/Users/me" },
      runtime,
      place,
      release,
    );
    expect(env).toEqual({
      PATH: "/usr/bin",
      HOME: "/Users/me",
      TOYON_BUNDLE_BIN: "/Applications/Toyon.app/Contents/Resources/bin",
      TOYON_APP_UNSIGNED: "1",
    });
  });

  test("a daemon of its own is named to the CLI", () => {
    const dev = readBuild({
      toyon: { dev: { bun: "/b", cli: "/c", home: "/tmp/h", port: 4190, agentsFrom: "/Users/me/.toyon/agents" } },
    });
    const env = cliEnv({}, locateRuntime("/r", dev), daemonPlace(dev, {}, "/Users/me"), dev);
    expect(env).toEqual({
      TOYON_HOME: "/tmp/h",
      TOYON_PORT: "4190",
      TOYON_AGENTS_FROM: "/Users/me/.toyon/agents",
      TOYON_APP_UNSIGNED: "1",
    });
  });

  test("a build signed with a Developer ID is not marked as one that stays as it is", () => {
    const signed = readBuild({ toyon: { signed: true } });
    expect(cliEnv({}, runtime, place, signed).TOYON_APP_UNSIGNED).toBeUndefined();
  });
});

describe("DaemonLink.ensure", () => {
  const token = { "/Users/me/.toyon/token": "abc123\n" };

  test("a daemon that answers is used as it is", async () => {
    const w = world({ up: { ok: true, version: "0.30.0", branded: true }, files: token });
    expect(await w.link.ensure()).toEqual({ ok: true, url: "http://toyon.localhost/#token=abc123", other: "0.30.0" });
    expect(w.ran).toEqual([]);
  });

  test("the daemon is asked to read its login session again before it is used", async () => {
    const w = world({ up: { ok: true, version: "0.30.0" }, files: token });
    await w.link.ensure();
    await w.link.health();
    expect(w.asked).toEqual([true, false]);
  });

  test("one left over from a login session that has ended is not used: the CLI replaces it", async () => {
    for (const install of ["app", "npm"]) {
      const w = world({ up: { ok: true, version: "0.30.0", install, session: "gone", busy: true }, files: token });
      // the address is the CLI's, and the daemon it started is the app's own whoever ran the last
      expect(await w.link.ensure()).toEqual({
        ok: true,
        url: "http://toyon.localhost:4141/#token=abc123",
        other: null,
      });
      expect(w.ran.map((r) => r.slice(2))).toEqual([["start", "--from-app"]]);
    }
  });

  test("the app's own daemon, found running, is nobody else's", async () => {
    const w = world({ up: { ok: true, version: "0.31.0", install: "app" }, files: token });
    expect(await w.link.ensure()).toMatchObject({ ok: true, other: null });
    expect(w.ran).toEqual([]);
  });

  test("with none answering, the bundled CLI starts one and says where the shell is", async () => {
    const w = world({});
    expect(await w.link.ensure()).toEqual({
      ok: true,
      url: "http://toyon.localhost:4141/#token=abc123",
      other: null,
    });
    expect(w.ran).toEqual([
      [
        "/Applications/Toyon.app/Contents/Resources/bin/bun",
        "/Applications/Toyon.app/Contents/Resources/toyon/dist/cli.js",
        "start",
        "--from-app",
      ],
    ]);
  });

  test("the CLI's word is taken: the daemon is not asked again, and may not answer the app at all", async () => {
    // nothing ever answers the app's own request, as when macOS is holding its connections
    const w = world({ up: null });
    expect((await w.link.ensure()).ok).toBe(true);
    expect(w.ran).toHaveLength(1);
  });

  test("an address that is not this daemon's shell, signed in, is not loaded", async () => {
    for (const says of [
      "http://evil.example.com/#token=abc123\n",
      "http://toyon.localhost:9999/#token=abc123\n",
      "http://toyon.localhost:4141/\n",
      "toyon: http://toyon.localhost:4141/; token read from /Users/me/.toyon/token\n",
    ]) {
      expect(await world({ says }).link.ensure()).toEqual({
        ok: false,
        why: "the toyon command did not say where Toyon is",
      });
    }
  });

  test("a start that fails says what the CLI said last", async () => {
    const w = world({ starts: false });
    expect(await w.link.ensure()).toEqual({ ok: false, why: "daemon failed to start; `toyon logs` shows why" });
  });

  test("a daemon up with no token on disk is not signed in to", async () => {
    const w = world({ up: { ok: true } });
    expect(await w.link.ensure()).toEqual({ ok: false, why: "no token in /Users/me/.toyon" });
  });
});

describe("DaemonLink.crashed", () => {
  const pid = "/Users/me/.toyon/daemon.pid";

  test("a pid file naming a dead process is a crash", () => {
    expect(world({ files: { [pid]: "4242" } }).link.crashed()).toBe(true);
  });

  test("a live process, or no file at all, is not", () => {
    expect(world({ files: { [pid]: "4242" }, live: [4242] }).link.crashed()).toBe(false);
    expect(world({}).link.crashed()).toBe(false);
    expect(world({ files: { [pid]: "not a pid" } }).link.crashed()).toBe(false);
  });
});
