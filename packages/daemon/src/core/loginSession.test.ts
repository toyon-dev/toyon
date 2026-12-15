import { describe, expect, test } from "bun:test";
import { type AccountProbe, accountProbe, LoginSession, readLookup, SESSION_EVERY_MS } from "./loginSession.ts";

/** a session whose lookups answer from a script, the last answer standing once it runs out, and
 * whose one pending timer is fired by hand */
function make(answers: (boolean | null)[], over: { askMs?: number; probe?: AccountProbe | null } = {}) {
  let asked = 0;
  let pending: { fn: () => void; ms: number } | null = null;
  let ended = 0;
  const probe: AccountProbe = async () => answers[Math.min(asked++, answers.length - 1)] ?? null;
  const session = new LoginSession({
    probe: over.probe === undefined ? probe : over.probe,
    confirmMs: 0,
    askMs: over.askMs,
    setTimer: (fn, ms) => {
      pending = { fn, ms };
      return pending;
    },
    clearTimer: () => {
      pending = null;
    },
  });
  /** fire the read that is due, and wait for it to settle */
  const tick = async () => {
    const p: { fn: () => void; ms: number } | null = pending;
    if (!p) throw new Error("no read is pending");
    pending = null;
    p.fn();
    await session.check();
    await Bun.sleep(0);
  };
  return {
    session,
    tick,
    watch: () =>
      session.watch(() => {
        ended++;
      }),
    asked: () => asked,
    ended: () => ended,
    armed: () => pending !== null,
    every: () => pending?.ms,
  };
}

describe("readLookup", () => {
  test("a name is the account found", () => {
    expect(readLookup({ ok: true, out: "kyle\n" }, 501)).toBe(true);
  });

  test("the bare uid is what `id -un` prints when the lookup finds no name", () => {
    expect(readLookup({ ok: true, out: "501\n" }, 501)).toBe(false);
  });

  test("a command that failed or said nothing answered neither way", () => {
    expect(readLookup({ ok: false, out: "" }, 501)).toBeNull();
    expect(readLookup({ ok: false, out: "501" }, 501)).toBeNull();
    expect(readLookup({ ok: true, out: "\n" }, 501)).toBeNull();
  });

  test("an account named with another number is a name", () => {
    expect(readLookup({ ok: true, out: "502" }, 501)).toBe(true);
  });
});

describe("accountProbe", () => {
  test("only a Mac has a session to read for", () => {
    expect(accountProbe("linux", 1000)).toBeNull();
    expect(accountProbe("darwin", 501, undefined)).not.toBeNull();
  });

  test("TOYON_LOGIN_SESSION=off makes no read, for a Mac whose account never has a name", () => {
    expect(accountProbe("darwin", 501, "off")).toBeNull();
    expect(accountProbe("darwin", 501, "on")).not.toBeNull();
  });
});

describe("LoginSession", () => {
  test("an account that is found is a session that stands", async () => {
    const s = make([true]);
    expect(await s.session.check()).toBe(false);
    expect(s.session.gone()).toBe(false);
    expect(s.asked()).toBe(1);
  });

  test("two reads in a row finding no name are the session ended", async () => {
    const s = make([false, false]);
    expect(await s.session.check()).toBe(true);
    expect(s.session.gone()).toBe(true);
    expect(s.asked()).toBe(2);
  });

  test("one odd answer is not an ending", async () => {
    const s = make([false, true]);
    expect(await s.session.check()).toBe(false);
    expect(s.session.gone()).toBe(false);
  });

  test("a read that could not be made says nothing either way", async () => {
    expect(await make([null]).session.check()).toBe(false);
    expect(await make([false, null]).session.check()).toBe(false);
  });

  test("a probe that throws is not an ending", async () => {
    const s = make([], {
      probe: async () => {
        throw new Error("spawn failed");
      },
    });
    expect(await s.session.check()).toBe(false);
  });

  test("where there is nothing to read, nothing is read and nothing ends", async () => {
    const s = make([], { probe: null });
    expect(await s.session.check()).toBe(false);
    expect(await s.session.fresh()).toBe(false);
    s.watch();
    expect(s.armed()).toBe(false);
  });

  test("an ending is for good: nothing reads again after one", async () => {
    const s = make([false, false, true]);
    await s.session.check();
    expect(await s.session.check()).toBe(true);
    expect(await s.session.fresh()).toBe(true);
    expect(s.asked()).toBe(2);
  });

  test("callers that ask while a read is out share it", async () => {
    const s = make([false, false]);
    const [a, b] = await Promise.all([s.session.check(), s.session.check()]);
    expect([a, b]).toEqual([true, true]);
    expect(s.asked()).toBe(2);
  });

  test("a watching daemon reads every minute and is told once when the session ends", async () => {
    const s = make([true, true, false, false]);
    s.watch();
    expect(s.every()).toBe(SESSION_EVERY_MS);
    await s.tick();
    await s.tick();
    expect(s.ended()).toBe(0);
    expect(s.armed()).toBe(true);
    await s.tick();
    expect(s.ended()).toBe(1);
    expect(s.session.gone()).toBe(true);
    // nothing left to read for
    expect(s.armed()).toBe(false);
  });

  test("a read somebody else asked for tells the watcher too", async () => {
    const s = make([true, false, false]);
    s.watch();
    expect(await s.session.fresh()).toBe(false);
    expect(await s.session.fresh()).toBe(true);
    expect(s.ended()).toBe(1);
    expect(s.armed()).toBe(false);
  });

  test("an ending found before anyone watched is told when the watch starts", async () => {
    const s = make([false, false]);
    await s.session.check();
    expect(s.ended()).toBe(0);
    s.watch();
    expect(s.ended()).toBe(1);
    expect(s.armed()).toBe(false);
  });

  test("a daemon going down some other way is not told, and reads no more", async () => {
    const s = make([false, false]);
    s.watch();
    s.session.stop();
    expect(s.armed()).toBe(false);
    await s.session.check();
    expect(s.session.gone()).toBe(true);
    expect(s.ended()).toBe(0);
  });

  test("a fresh answer does not wait on a read that is slow: it says what was known", async () => {
    let answer: (found: boolean) => void = () => {};
    const slow: AccountProbe = () =>
      new Promise((done) => {
        answer = done;
      });
    const s = make([], { askMs: 5, probe: slow });
    expect(await s.session.fresh()).toBe(false);
    answer(true);
    expect(await s.session.check()).toBe(false);
  });
});
