import { describe, expect, test } from "bun:test";
import type { Health } from "./daemon.ts";
import { type EnsureDeps, ensureDaemon } from "./ensure.ts";

/** a machine with the daemon `up` answering (or none), where a start brings `after` up */
function world(over: Partial<{ up: Health | null; after: Health | null; stops: number; token: string | null }>) {
  const state = {
    up: null as Health | null,
    after: { ok: true, version: "9.9.9", pid: 2 } as Health | null,
    stops: 0,
    token: "abc123" as string | null,
    ...over,
  };
  const did: string[] = [];
  const said: string[] = [];
  const failed: string[] = [];
  const deps: EnsureDeps = {
    health: async (opts) => {
      did.push(opts?.fresh ? "health fresh" : "health");
      return state.up;
    },
    stop: async () => {
      did.push("stop");
      if (state.stops === 0) state.up = null;
      return state.stops;
    },
    start: async (opts) => {
      did.push(opts.launcher ? "start from app" : "start");
      state.up = state.after;
      return state.after !== null;
    },
    token: () => state.token,
    say: (line) => said.push(line),
    fail: (line) => failed.push(line),
  };
  return { deps, did, said, failed };
}

describe("ensureDaemon", () => {
  test("a daemon that answers is used, after it has read its login session again", async () => {
    const w = world({ up: { ok: true, version: "9.9.9", branded: true } });
    expect(await ensureDaemon({}, w.deps)).toEqual({
      token: "abc123",
      url: "http://toyon.localhost/#token=abc123",
      remote: null,
    });
    expect(w.did).toEqual(["health fresh"]);
    expect(w.said).toEqual([]);
  });

  test("with none answering, one is started", async () => {
    const w = world({});
    expect((await ensureDaemon({}, w.deps))?.token).toBe("abc123");
    expect(w.did).toEqual(["health fresh", "start", "health"]);
  });

  test("one left over from a login session that has ended is stopped and another started", async () => {
    const w = world({ up: { ok: true, version: "9.9.9", pid: 1, session: "gone" } });
    expect((await ensureDaemon({ launcher: true }, w.deps))?.token).toBe("abc123");
    expect(w.did).toEqual(["health fresh", "stop", "start from app", "health"]);
    expect(w.said[0]).toContain("login session that has ended");
  });

  test("a chat replying in it does not hold the replacement back", async () => {
    const w = world({ up: { ok: true, version: "9.9.9", session: "gone", busy: true } });
    expect(await ensureDaemon({}, w.deps)).not.toBeNull();
    expect(w.did).toContain("stop");
  });

  test("one that would not stop is not started over", async () => {
    const w = world({ up: { ok: true, version: "9.9.9", session: "gone" }, stops: 1 });
    expect(await ensureDaemon({}, w.deps)).toBeNull();
    expect(w.did).toEqual(["health fresh", "stop"]);
  });

  test("a start that never answers says where the reason is", async () => {
    const w = world({ after: null });
    expect(await ensureDaemon({}, w.deps)).toBeNull();
    expect(w.failed[0]).toContain("daemon failed to start");
  });

  test("a daemon up with no token on disk is not signed in to", async () => {
    const w = world({ up: { ok: true, version: "9.9.9" }, token: null });
    expect(await ensureDaemon({}, w.deps)).toBeNull();
    expect(w.failed[0]).toContain("token missing");
  });
});
