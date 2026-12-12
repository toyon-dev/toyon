import { describe, expect, test } from "bun:test";
import { AppUpdates, type DaemonView, type Pending, UNSIGNED } from "./updates.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;

function world(
  start: Partial<{
    out: string | null;
    signed: boolean;
    view: Partial<DaemonView> | null;
    pending: Pending | null;
    attended: boolean;
    checkFails: string;
  }> = {},
) {
  const state = {
    out: start.out ?? null,
    view:
      start.view === null
        ? null
        : ({ busy: false, version: "0.30.0", own: true, managed: false, latest: null, ...start.view } as DaemonView),
    pending: start.pending ?? null,
    attended: start.attended ?? false,
    clock: 0,
  };
  const calls = { checks: 0, downloads: 0, installs: 0, restarts: 0, changed: 0 };
  const updates = new AppUpdates({
    version: "0.30.0",
    updater:
      start.signed === false
        ? null
        : {
            check: async () => {
              calls.checks++;
              if (start.checkFails) throw new Error(start.checkFails);
              return state.out;
            },
            download: async () => {
              calls.downloads++;
            },
            install: () => {
              calls.installs++;
            },
          },
    daemon: async () => state.view,
    attended: () => state.attended,
    restartDaemon: async () => {
      calls.restarts++;
    },
    pending: {
      read: () => state.pending,
      write: (p) => {
        state.pending = p;
      },
    },
    now: () => state.clock,
    log: () => {},
    changed: () => {
      calls.changed++;
    },
  });
  return { updates, calls, state, advance: (ms: number) => (state.clock += ms) };
}

describe("AppUpdates: checking", () => {
  test("the first check waits out the launch, then one every six hours", async () => {
    const w = world();
    await w.updates.tick();
    expect(w.calls.checks).toBe(0);
    w.advance(2 * MIN);
    await w.updates.tick();
    expect(w.calls.checks).toBe(1);
    w.advance(5 * HOUR);
    await w.updates.tick();
    expect(w.calls.checks).toBe(1);
    w.advance(HOUR);
    await w.updates.tick();
    expect(w.calls.checks).toBe(2);
  });

  test("a newer version the daemon found is fetched at once, and only once", async () => {
    const w = world({ out: "0.31.0", view: { latest: "0.31.0" }, attended: true });
    await w.updates.tick();
    await w.updates.tick();
    expect(w.calls.checks).toBe(1);
    expect(w.calls.downloads).toBe(1);
    expect(w.updates.ready()).toBe("0.31.0");
    expect(w.calls.changed).toBe(1);
  });

  test("updates turned off for the machine: nothing is asked and nothing fetched", async () => {
    const w = world({ out: "0.31.0", view: { managed: true, latest: "0.31.0" } });
    w.advance(HOUR);
    await w.updates.tick();
    expect(w.calls.checks).toBe(0);
    expect(await w.updates.checkNow()).toBe("Updates are turned off for this Mac.");
  });

  test("a daemon that does not answer is not read as updates being allowed", async () => {
    const w = world({ out: "0.31.0", view: null });
    w.advance(HOUR);
    await w.updates.tick();
    expect(w.calls.checks).toBe(0);
  });

  test("a build with no signature never asks, and says why", async () => {
    const w = world({ signed: false, view: { latest: "0.31.0" } });
    w.advance(HOUR);
    await w.updates.tick();
    expect(w.calls.checks).toBe(0);
    expect(await w.updates.checkNow()).toBe(UNSIGNED);
  });
});

describe("AppUpdates: installing", () => {
  const staged = async (over: Parameters<typeof world>[0] = {}) => {
    const w = world({ out: "0.31.0", view: { latest: "0.31.0" }, attended: true, ...over });
    await w.updates.tick();
    return w;
  };

  test("not while somebody is at the window", async () => {
    const w = await staged();
    await w.updates.tick();
    expect(w.calls.installs).toBe(0);
  });

  test("with nobody at the window and no chat replying, the app replaces itself", async () => {
    const w = await staged();
    w.state.attended = false;
    await w.updates.tick();
    expect(w.calls.installs).toBe(1);
    expect(w.state.pending).toEqual({ from: "0.30.0", to: "0.31.0", at: 0 });
  });

  test("never while a chat is replying, whoever is or is not at the window", async () => {
    const w = await staged({ attended: false, view: { latest: "0.31.0", busy: true } });
    await w.updates.tick();
    expect(w.calls.installs).toBe(0);
  });

  test("Restart to Update goes at once when nothing is busy", async () => {
    const w = await staged();
    expect(await w.updates.installNow()).toBeNull();
    expect(w.calls.installs).toBe(1);
  });

  test("Restart to Update while a chat replies waits for it, then goes with somebody at the window", async () => {
    const w = await staged({ view: { latest: "0.31.0", busy: true } });
    expect(await w.updates.installNow()).toContain("A chat is replying");
    expect(w.calls.installs).toBe(0);
    (w.state.view as DaemonView).busy = false;
    await w.updates.tick();
    expect(w.calls.installs).toBe(1);
  });

  test("with nothing downloaded there is nothing to restart onto", async () => {
    expect(await world().updates.installNow()).toBe("No newer version is downloaded yet.");
  });
});

describe("AppUpdates: after an install", () => {
  test("one that took is forgotten, and the daemon is asked to restart onto the new files", async () => {
    const w = world({ pending: { from: "0.29.0", to: "0.30.0", at: 0 }, view: { version: "0.29.0" } });
    await w.updates.started();
    expect(w.state.pending).toBeNull();
    expect(w.calls.restarts).toBe(1);
  });

  test("a daemon already on the app's version is left alone, and so is one that is not the app's", async () => {
    const level = world();
    await level.updates.started();
    expect(level.calls.restarts).toBe(0);
    const other = world({ view: { version: "0.28.0", own: false } });
    await other.updates.started();
    expect(other.calls.restarts).toBe(0);
  });

  test("one that did not take holds that version back for a day, so the app cannot loop", async () => {
    const w = world({ out: "0.31.0", pending: { from: "0.30.0", to: "0.31.0", at: 0 }, view: { latest: "0.31.0" } });
    await w.updates.started();
    await w.updates.tick();
    expect(w.calls.downloads).toBe(0);
    w.advance(24 * HOUR);
    await w.updates.tick();
    expect(w.calls.downloads).toBe(1);
  });
});

describe("AppUpdates: a press on Check for Updates", () => {
  test("says the newest is running, or what was downloaded", async () => {
    expect(await world().updates.checkNow()).toBe("Toyon 0.30.0 is the newest version.");
    const found = world({ out: "0.31.0", attended: true });
    expect(await found.updates.checkNow()).toContain("Toyon 0.31.0 is downloaded");
  });

  test("a check that fails says why, in the tooling's first line", async () => {
    const w = world({ checkFails: "net::ERR_INTERNET_DISCONNECTED\n    at something" });
    expect(await w.updates.checkNow()).toBe(
      "Toyon could not check for a newer version: net::ERR_INTERNET_DISCONNECTED",
    );
  });
});
