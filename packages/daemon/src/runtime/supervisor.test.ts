import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProcState } from "@toyon/shared";
import { reclaimGroup } from "./kill.ts";
import { reachableHost } from "./listeners.ts";
import { allocatePort, releasePort } from "./ports.ts";
import { answerTimes, execForm, WorktreeProcs } from "./supervisor.ts";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const noop = () => {};

describe("WorktreeProcs.stopAll", () => {
  test("resolves once a cooperative child has exited", async () => {
    const procs = new WorktreeProcs(process.cwd(), noop, noop);
    const st = await procs.start("a", "sleep 30");
    const pid = st.pid!;
    expect(alive(pid)).toBe(true);
    const t0 = Date.now();
    await procs.stopAll();
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(alive(pid)).toBe(false);
  });

  test("SIGKILLs a child that ignores SIGTERM and still resolves within the grace", async () => {
    const lines: string[] = [];
    const procs = new WorktreeProcs(process.cwd(), noop, (_p, l) => lines.push(l));
    // SIG_IGN survives exec, so the whole group shrugs off the SIGTERM. The shell needs a moment
    // to arm the trap before we signal it (a real dev server has long since installed its handlers).
    const ready = join(tmpdir(), `toyon-sup-${process.pid}-${Date.now()}`);
    const st = await procs.start("b", `trap '' TERM; touch "${ready}"; sleep 30`);
    const pid = st.pid!;
    for (let i = 0; i < 100 && !existsSync(ready); i++) await Bun.sleep(20);
    expect(existsSync(ready)).toBe(true);
    rmSync(ready, { force: true });
    expect(alive(pid)).toBe(true);
    const t0 = Date.now();
    await procs.stopAll();
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeGreaterThanOrEqual(2900);
    expect(elapsed).toBeLessThan(4500);
    expect(alive(pid)).toBe(false);
    // the kill is said, with the key that would have given the command longer
    expect(lines).toEqual([
      'still running 3 seconds after SIGTERM: killed. A command that needs longer to stop sets "stopTimeout" in the settings file.',
    ]);
  }, 10_000);

  test("is a no-op for procs that already exited", async () => {
    const procs = new WorktreeProcs(process.cwd(), noop, noop);
    await procs.start("c", "true");
    await Bun.sleep(300);
    const t0 = Date.now();
    await procs.stopAll();
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

/** poll until `f` holds, so a test never sleeps longer than it has to */
async function until(f: () => boolean, ms = 4000): Promise<boolean> {
  for (let i = 0; i < ms / 20 && !f(); i++) await Bun.sleep(20);
  return f();
}

/** A command that saves on its way out, the way an emulator writes its snapshot: `ms` after a
 * SIGTERM it writes `saved` and exits. It counts every SIGTERM it is sent, and says when its trap
 * is armed, since a signal before that would end the shell outright. */
function saver(ms: number) {
  const dir = mkdtempSync(join(tmpdir(), "toyon-stop-"));
  const f = (name: string) => join(dir, name);
  return {
    command: `trap 'echo T >> "${f("terms")}"; sleep ${ms / 1000}; touch "${f("saved")}"; exit 0' TERM; touch "${f("ready")}"; while :; do sleep 0.05; done`,
    ready: () => until(() => existsSync(f("ready")), 3000),
    /** the next run has to arm its own trap */
    rearm: () => rmSync(f("ready"), { force: true }),
    saved: () => existsSync(f("saved")),
    terms: () => (existsSync(f("terms")) ? readFileSync(f("terms"), "utf8").trim().split("\n").length : 0),
    clean: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("WorktreeProcs stopTimeout", () => {
  test("a command that exits inside its grace finishes its save and is never killed", async () => {
    const lines: string[] = [];
    const procs = new WorktreeProcs(process.cwd(), noop, (_p, l) => lines.push(l));
    const s = saver(600);
    try {
      const st = await procs.start("emu", s.command, {}, { stopMs: 5000 });
      expect(await s.ready()).toBe(true);
      const t0 = Date.now();
      await procs.stopAll();
      const elapsed = Date.now() - t0;
      // as long as the save took, and nowhere near the grace: the key is a ceiling, not a wait
      expect(elapsed).toBeGreaterThanOrEqual(550);
      expect(elapsed).toBeLessThan(3000);
      expect(s.saved()).toBe(true);
      expect(alive(st.pid!)).toBe(false);
      expect(lines.filter((l) => l.includes("killed"))).toEqual([]);
    } finally {
      s.clean();
    }
  }, 10_000);

  test("a command still going when its grace runs out is killed mid-save, and the log says so", async () => {
    const lines: string[] = [];
    const procs = new WorktreeProcs(process.cwd(), noop, (_p, l) => lines.push(l));
    const s = saver(3000);
    try {
      const st = await procs.start("emu", s.command, {}, { stopMs: 1000 });
      expect(await s.ready()).toBe(true);
      const t0 = Date.now();
      await procs.stopAll();
      const elapsed = Date.now() - t0;
      expect(elapsed).toBeGreaterThanOrEqual(950);
      expect(elapsed).toBeLessThan(2500);
      expect(alive(st.pid!)).toBe(false);
      // it asked for its own time and that ran out: no pointer at a key it already set
      expect(lines.filter((l) => l.includes("killed"))).toEqual(["still running 1 second after SIGTERM: killed."]);
      // nothing in the group lived on to finish the save
      await Bun.sleep(2500);
      expect(s.saved()).toBe(false);
    } finally {
      s.clean();
    }
  }, 10_000);

  test("a restart reads stopping until the last run is gone, and only then spawns the next", async () => {
    const states: ProcState[] = [];
    let oldPid = 0;
    let oldAliveAtSpawn: boolean | undefined;
    const procs = new WorktreeProcs(
      process.cwd(),
      (p) => {
        // the spawn's own state: whether the run it replaces was still there when it went out
        if (oldPid && p.status === "starting" && oldAliveAtSpawn === undefined) oldAliveAtSpawn = alive(oldPid);
        states.push({ ...p });
      },
      noop,
    );
    const s = saver(600);
    try {
      const st = await procs.start("emu", s.command, {}, { stopMs: 5000 });
      expect(await s.ready()).toBe(true);
      s.rearm();
      oldPid = st.pid!;
      states.length = 0;
      const restarted = procs.restart("emu");
      expect(states.at(-1)).toMatchObject({ status: "stopping", detail: "Toyon kills it after 5 seconds." });
      // a second press while the first one's stop is out is the same restart
      expect(procs.restart("emu")).toBe(restarted);
      await restarted;
      expect(states.map((p) => p.status)).toEqual(["stopping", "starting"]);
      expect(oldAliveAtSpawn).toBe(false);
      expect(s.saved()).toBe(true);
      expect(s.terms()).toBe(1);
      const next = procs.states()[0]!;
      expect(next.pid).not.toBe(oldPid);
      expect(next.detail).toBeUndefined();
      expect(await s.ready()).toBe(true);
    } finally {
      await procs.stopAll();
      s.clean();
    }
  }, 15_000);

  test("a wake inside a sleep's stop waits for the last run to go: one process at a time", async () => {
    const states: ProcState[] = [];
    let oldPid = 0;
    let oldAliveAtSpawn: boolean | undefined;
    const procs = new WorktreeProcs(
      process.cwd(),
      (p) => {
        if (oldPid && p.status === "starting" && oldAliveAtSpawn === undefined) oldAliveAtSpawn = alive(oldPid);
        states.push({ ...p });
      },
      noop,
    );
    const s = saver(600);
    try {
      const st = await procs.start("emu", s.command, {}, { stopMs: 5000 });
      expect(await s.ready()).toBe(true);
      s.rearm();
      oldPid = st.pid!;
      states.length = 0;
      const asleep = procs.sleep("nobody looked");
      expect(procs.dying()).toBe(true);
      procs.wake();
      // nothing spawned beside the run that is still saving
      expect(procs.states()[0]?.status).toBe("stopping");
      expect(alive(oldPid)).toBe(true);
      expect(await until(() => procs.states()[0]?.status === "starting", 4000)).toBe(true);
      await asleep;
      expect(states.map((p) => p.status)).toEqual(["asleep", "stopping", "starting"]);
      expect(oldAliveAtSpawn).toBe(false);
      expect(s.saved()).toBe(true);
      expect(s.terms()).toBe(1);
      expect(procs.dying()).toBe(false);
      expect(await s.ready()).toBe(true);
    } finally {
      await procs.stopAll();
      s.clean();
    }
  }, 15_000);

  test("a second stop over one still out sends no second SIGTERM into the save", async () => {
    const procs = new WorktreeProcs(process.cwd(), noop, noop);
    const s = saver(600);
    try {
      await procs.start("emu", s.command, {}, { stopMs: 5000 });
      expect(await s.ready()).toBe(true);
      const asleep = procs.sleep("nobody looked");
      await Bun.sleep(150);
      await procs.stopAll();
      await asleep;
      expect(s.terms()).toBe(1);
      expect(s.saved()).toBe(true);
    } finally {
      s.clean();
    }
  }, 10_000);

  test("the slowest stop is the longest grace among the runs still alive", async () => {
    const procs = new WorktreeProcs(process.cwd(), noop, noop);
    expect(procs.slowestStop()).toBeUndefined();
    await procs.start("web", "sleep 30");
    expect(procs.slowestStop()).toEqual({ name: "web", ms: 3000 });
    await procs.start("emu", "sleep 30", {}, { stopMs: 15_000 });
    expect(procs.slowestStop()).toEqual({ name: "emu", ms: 15_000 });
    await procs.stop("emu");
    expect(procs.slowestStop()).toEqual({ name: "web", ms: 3000 });
    await procs.stopAll();
    expect(procs.slowestStop()).toBeUndefined();
  });
});

describe("WorktreeProcs output", () => {
  test("derives lines from the pty and keeps them in the worktree's ring", async () => {
    const seen: string[] = [];
    const procs = new WorktreeProcs(process.cwd(), noop, (proc, line) => seen.push(`${proc}/${line}`));
    await procs.start("web", "printf 'ready in 312 ms\\nlistening\\n'");
    expect(await until(() => seen.length >= 2)).toBe(true);
    // CRLF from the pty, colour codes and blank lines are all gone by the time anyone reads a line
    expect(seen).toContain("web/ready in 312 ms");
    expect(seen).toContain("web/listening");
    expect(procs.recentLogs()).toContainEqual({ proc: "web", line: "listening" });
    await procs.stopAll();
  });

  test("a proc runs on a tty, so tools that check pick colour", async () => {
    const seen: string[] = [];
    const procs = new WorktreeProcs(process.cwd(), noop, (_p, line) => seen.push(line));
    await procs.start("web", "test -t 1 && echo interactive || echo piped");
    expect(await until(() => seen.length > 0)).toBe(true);
    expect(seen[0]).toBe("interactive");
    await procs.stopAll();
  });
});

describe("WorktreeProcs supervision", () => {
  test("a crash restarts the proc", async () => {
    const states: string[] = [];
    const procs = new WorktreeProcs(process.cwd(), (p) => states.push(p.status), noop);
    await procs.start("flaky", "exit 1");
    expect(await until(() => states.includes("crashed"))).toBe(true);
    // the backoff schedules the next attempt; a second "starting" is the restart
    expect(await until(() => states.filter((s) => s === "starting").length >= 2, 6000)).toBe(true);
    await procs.stopAll();
  }, 15_000);

  test("a proc you typed into stays stopped when it exits", async () => {
    const states: string[] = [];
    const procs = new WorktreeProcs(process.cwd(), (p) => states.push(p.status), noop);
    // reads a line, then exits non-zero: without handInput that is a crash and a restart
    await procs.start("web", "read -r _; exit 130");
    await Bun.sleep(300);
    procs.write("web", "q\r");
    expect(await until(() => states.includes("stopped"))).toBe(true);
    expect(states).not.toContain("crashed");
    // and it stays that way: no backoff restart is pending
    await Bun.sleep(1500);
    expect(states.filter((s) => s === "starting")).toHaveLength(1);
    await procs.stopAll();
  }, 10_000);

  test("stop(name) takes one proc down and keeps its place for a restart", async () => {
    const states: string[] = [];
    const procs = new WorktreeProcs(process.cwd(), (p) => states.push(p.status), noop);
    const st = await procs.start("web", "sleep 30");
    await procs.start("api", "sleep 30");
    await procs.stop("web");
    expect(alive(st.pid!)).toBe(false);
    expect(procs.states().map((p) => `${p.name}:${p.status}`)).toEqual(["web:stopped", "api:starting"]);
    // no crash was read into the exit, so nothing is scheduled; a restart is the same proc again
    await Bun.sleep(300);
    expect(states).not.toContain("crashed");
    procs.restart("web");
    expect(await until(() => procs.states()[0]?.status === "starting" && procs.states()[0]?.pid !== undefined)).toBe(
      true,
    );
    expect(procs.states()[0]?.port).toBe(st.port);
    await procs.stopAll();
  }, 10_000);

  test("restarting a hand-stopped proc puts it back under supervision", async () => {
    const states: string[] = [];
    const procs = new WorktreeProcs(process.cwd(), (p) => states.push(p.status), noop);
    await procs.start("web", "read -r _; exit 130");
    await Bun.sleep(300);
    procs.write("web", "q\r");
    expect(await until(() => states.includes("stopped"))).toBe(true);
    procs.restart("web");
    expect(await until(() => states.filter((s) => s === "starting").length >= 2)).toBe(true);
    await procs.stopAll();
  }, 10_000);
});

// A proc that never answers on $PORT used to stay "starting" forever. After the deadline the
// supervisor asks what the process actually bound and says so, one way or the other.
describe("WorktreeProcs pending", () => {
  test("a place held before the spawn: preparing with its step, no process, the setup's bytes on its tab; start() spawns into it as starting", async () => {
    const states: ProcState[] = [];
    const data: string[] = [];
    const procs = new WorktreeProcs(
      process.cwd(),
      (p) => states.push({ ...p }),
      noop,
      (_name, d) => data.push(d),
    );
    const held = await procs.pending("api", "true", "setup: uv sync");
    expect([held.status, held.detail, held.pid]).toEqual(["preparing", "setup: uv sync", undefined]);
    procs.setupOutput("api", "Resolved 12 packages\r\n");
    await procs.pending("api", "true", "setup: createdb");
    expect(procs.states().map((p) => [p.name, p.status, p.detail])).toEqual([["api", "preparing", "setup: createdb"]]);
    expect(procs.prelude("api")).toBe("Resolved 12 packages\r\n");
    expect(data).toEqual(["Resolved 12 packages\r\n"]);
    expect(procs.recentLogs().map((l) => l.line)).toEqual(["Resolved 12 packages"]);
    // nothing restarts, sleeps or stops a place with no process in it: it stays held for the spawn
    procs.restart("api");
    await procs.sleep("test");
    await procs.stop("api");
    expect(procs.states()[0]?.status).toBe("preparing");
    procs.wake();
    // the start keeps the port and the tab, moves the place to starting, and the detail goes with
    // the spawn; the status then walks preparing, starting, running
    const st = await procs.start("api", SERVER);
    expect(st.port).toBe(held.port);
    expect(st.status).toBe("starting");
    expect(procs.states().length).toBe(1);
    expect(procs.prelude("api")).toBeUndefined();
    expect(await until(() => procs.states()[0]?.status === "running", 8000)).toBe(true);
    expect(states.map((s) => s.status).filter((s, i, all) => all.indexOf(s) === i)).toEqual([
      "preparing",
      "starting",
      "running",
    ]);
    expect(procs.states()[0]?.detail).toBeUndefined();
    await procs.stopAll();
  }, 15_000);

  test("a held place dropped before its spawn gives its port back", async () => {
    const procs = new WorktreeProcs(process.cwd(), noop, noop);
    const held = await procs.pending("api", "true", "setup: x");
    await procs.drop("api");
    expect(procs.states()).toEqual([]);
    // the port is free again: the next allocation may hand it out
    const again = await allocatePort();
    releasePort(again);
    expect(typeof again).toBe("number");
    expect(held.port).toBeGreaterThan(0);
    await procs.stopAll();
  });
});

describe("WorktreeProcs port diagnosis", () => {
  test("nothing listening anywhere: unreachable, with the reason in the state and the log", async () => {
    const states: ProcState[] = [];
    const lines: string[] = [];
    const procs = new WorktreeProcs(
      process.cwd(),
      (p) => states.push({ ...p }),
      (_p, l) => lines.push(l),
      noop,
      noop,
      {
        pollAttempts: 2,
      },
    );
    await procs.start("web", "sleep 30");
    expect(await until(() => states.some((s) => s.status === "unreachable"), 8000)).toBe(true);
    const last = states.at(-1)!;
    expect(last.detail).toContain("bound no other port");
    expect(lines.some((l) => l.includes("bound no other port"))).toBe(true);
    expect(last.boundPort).toBeUndefined();
    await procs.stopAll();
  }, 15_000);

  test("listening on another port: running there, with boundPort set and the flag named", async () => {
    const states: ProcState[] = [];
    const procs = new WorktreeProcs(process.cwd(), (p) => states.push({ ...p }), noop, noop, noop, {
      pollAttempts: 2,
    });
    // a vite-shaped server: prints its own URL and binds a port that is not $PORT. The port is
    // one the OS says is free, not a random one: the test shards run many servers at once, and a
    // dev daemon's preview sits in the same range, so a pick that collides binds nothing and the
    // proc crashes instead of answering
    const other = await allocatePort();
    const script = `echo "Local: http://localhost:${other}/"; exec bun -e 'Bun.serve({port:${other},hostname:"127.0.0.1",fetch(){return new Response("x")}}); await new Promise(()=>{})'`;
    try {
      const st = await procs.start("web", script);
      expect(await until(() => states.some((s) => s.status === "running"), 10000)).toBe(true);
      const running = states.find((s) => s.status === "running")!;
      expect(running.boundPort).toBe(other);
      expect(running.port).toBe(st.port);
      expect(running.detail).toContain("--port $PORT");
      await procs.stopAll();
    } finally {
      releasePort(other);
    }
  }, 15_000);
});

/** a server on $PORT, the way a well-behaved dev command is */
const SERVER =
  `exec bun -e 'Bun.serve({port:Number(process.env.PORT),hostname:"127.0.0.1",fetch(){return new Response("x")}}); ` +
  "await new Promise(()=>{})'";

describe("WorktreeProcs sleep and wake", () => {
  test("sleep says asleep before the exit lands and keeps the port; wake comes back on it", async () => {
    const events: string[] = [];
    const states: ProcState[] = [];
    const procs = new WorktreeProcs(
      process.cwd(),
      (p) => {
        states.push({ ...p });
        events.push(p.status);
      },
      noop,
      noop,
      (name) => events.push(`exit:${name}`),
    );
    const st = await procs.start("web", SERVER);
    expect(await until(() => states.some((s) => s.status === "running"), 8000)).toBe(true);
    const pid = st.pid!;
    await procs.sleep("short of memory");
    expect(procs.asleep).toBe(true);
    expect(st.detail).toBe("short of memory");
    expect(alive(pid)).toBe(false);
    // the shell hears asleep first, so its iframe is gone before the exit could make it knock
    expect(events.indexOf("asleep")).toBeGreaterThan(-1);
    expect(events.indexOf("asleep")).toBeLessThan(events.indexOf("exit:web"));
    expect(states.at(-1)?.port).toBe(st.port);
    expect(procs.states()[0]?.status).toBe("asleep");
    // asleep is not a crash: nothing schedules a restart
    await Bun.sleep(300);
    expect(events.filter((e) => e === "starting")).toHaveLength(1);
    procs.wake();
    expect(procs.asleep).toBe(false);
    expect(await until(() => states.filter((s) => s.status === "running").length >= 2, 8000)).toBe(true);
    const woken = states.at(-1)!;
    expect(woken.port).toBe(st.port);
    expect(woken.pid).not.toBe(pid);
    // the reason it slept is not a reason it is up
    expect(woken.detail).toBeUndefined();
    expect(alive(woken.pid!)).toBe(true);
    await procs.stopAll();
  }, 20_000);

  test("restart is a no-op while asleep; wake is what brings a proc back", async () => {
    const events: string[] = [];
    const procs = new WorktreeProcs(process.cwd(), (p) => events.push(p.status), noop);
    await procs.start("web", "sleep 30");
    await procs.sleep("nobody looked for 2 h");
    procs.restart("web");
    await Bun.sleep(200);
    expect(events.filter((e) => e === "starting")).toHaveLength(1);
    procs.wake();
    expect(events.filter((e) => e === "starting")).toHaveLength(2);
    await procs.stopAll();
  }, 10_000);

  test("the port is noticed within a fraction of a second of answering", async () => {
    const states: ProcState[] = [];
    const procs = new WorktreeProcs(process.cwd(), (p) => states.push({ ...p }), noop);
    const st = await procs.start("web", SERVER);
    // the test's own view of when the port opened, polled tighter than the supervisor does
    let answered = 0;
    for (let i = 0; i < 800 && !answered; i++) {
      if (await reachableHost(st.port)) answered = Date.now();
      else await Bun.sleep(10);
    }
    expect(answered).toBeGreaterThan(0);
    expect(await until(() => states.some((s) => s.status === "running"), 8000)).toBe(true);
    // the old 500 ms cadence put this well past half a second
    expect(Date.now() - answered).toBeLessThan(350);
    await procs.stopAll();
  }, 15_000);
});

describe("WorktreeProcs terminal commands", () => {
  const ESC = String.fromCharCode(27);

  /** a supervisor that records every state and every byte it sends out */
  function watched(pollAttempts?: number) {
    const states: ProcState[] = [];
    const data: string[] = [];
    const procs = new WorktreeProcs(
      process.cwd(),
      (p) => states.push({ ...p }),
      noop,
      (_, d) => data.push(d),
      noop,
      pollAttempts === undefined ? {} : { pollAttempts },
    );
    const state = () => procs.states()[0]!;
    return { procs, states, data, state };
  }

  test("is running from its spawn and nothing waits on its port", async () => {
    const { procs, states, state } = watched(2);
    await procs.start("cli", "sleep 30", {}, { view: "terminal" });
    expect(states.map((p) => p.status)).toEqual(["running"]);
    expect(state().view).toBe("terminal");
    // past the deadline a page would be diagnosed at
    await Bun.sleep(1500);
    expect(states.map((p) => p.status)).toEqual(["running"]);
    await procs.stopAll();
  }, 10_000);

  test("an exit is a result whatever the code: stopped, the code kept, no restart, the output still there", async () => {
    const { procs, states, state } = watched();
    await procs.start("cli", "echo table; exit 3", {}, { view: "terminal" });
    expect(await until(() => state().status === "stopped")).toBe(true);
    expect(state().exitCode).toBe(3);
    await Bun.sleep(1500);
    expect(states.map((p) => p.status)).toEqual(["running", "stopped"]);
    expect(procs.attach("cli", 120, 30)).toEqual({ snapshot: "table\r\n", alive: false });
    await procs.stopAll();
  }, 10_000);

  test("a picture it printed is still there for a tab that opens later, and is no line of its output", async () => {
    const { procs, state } = watched();
    const picture = "printf '\\033]1337;File=inline=1:'; head -c 300000 /dev/zero | tr '\\0' A; printf '\\a\\n'";
    await procs.start("cli", `${picture}; echo drawn`, {}, { view: "terminal" });
    expect(await until(() => state().status === "stopped")).toBe(true);
    const { snapshot } = procs.attach("cli", 120, 30);
    expect(snapshot.startsWith("\u001b]1337;File=inline=1:AAAA")).toBe(true);
    expect(snapshot.length).toBeGreaterThan(300_000);
    expect(procs.runTail("cli", 60)).toEqual(["drawn"]);
    await procs.stopAll();
  }, 10_000);

  test("a rerun starts on a reset screen with the last run's code and mark gone", async () => {
    const { procs, data, state } = watched();
    await procs.start("cli", "echo one; exit 2", {}, { view: "terminal" });
    expect(await until(() => state().status === "stopped")).toBe(true);
    // the first run too: a tab can be open on the stream from the procs before these
    expect(data[0]).toBe(`${ESC}c`);
    const first = data.length;
    expect(procs.rerun("cli")).toBe("rerun");
    expect(await until(() => data.length > first && state().status === "stopped" && state().exitCode === 2)).toBe(true);
    // the reset stands between the two runs, ahead of the second one's first byte
    expect(data[first]).toBe(`${ESC}c`);
    expect(data.slice(first + 1).join("")).toContain("one");
    expect(data.filter((d) => d === `${ESC}c`)).toHaveLength(2);
    await procs.stopAll();
  }, 10_000);

  test("a live run nobody typed into is run again; one a person typed into is marked stale once and left", async () => {
    const { procs, states, state } = watched();
    const st = await procs.start("cli", "cat", {}, { view: "terminal" });
    const first = st.pid!;
    await Bun.sleep(200);
    // the terminal's own answer to a query is nobody's hand
    procs.write("cli", `${ESC}[?1;2c`);
    expect(procs.rerun("cli")).toBe("rerun");
    expect(await until(() => state().pid !== undefined && state().pid !== first)).toBe(true);
    expect(alive(first)).toBe(false);
    const second = state().pid!;
    await Bun.sleep(200);
    procs.write("cli", "x");
    expect(procs.rerun("cli")).toBe("stale");
    expect(state().stale).toBe(true);
    expect(procs.rerun("cli")).toBeNull();
    expect(states.filter((p) => p.stale)).toHaveLength(1);
    expect(alive(second)).toBe(true);
    // a hand restart is the rerun they were offered
    procs.restart("cli");
    expect(await until(() => state().pid !== undefined && state().pid !== second)).toBe(true);
    expect(state().stale).toBeUndefined();
    await procs.stopAll();
  }, 10_000);

  test("a run a person typed into and then ended is nobody's any more, so it is run again", async () => {
    const { procs, state } = watched();
    await procs.start("cli", "read -r _; exit 0", {}, { view: "terminal" });
    await Bun.sleep(200);
    procs.write("cli", "q\r");
    expect(await until(() => state().status === "stopped")).toBe(true);
    expect(procs.rerun("cli")).toBe("rerun");
    expect(await until(() => state().status === "running")).toBe(true);
    await procs.stopAll();
  }, 10_000);

  test("a page is never rerun, and neither is anything asleep", async () => {
    const { procs } = watched();
    await procs.start("web", "sleep 30");
    await procs.start("cli", "sleep 30", {}, { view: "terminal" });
    expect(procs.rerun("web")).toBeNull();
    expect(procs.rerun("nope")).toBeNull();
    await procs.sleep("nobody looked");
    expect(procs.rerun("cli")).toBeNull();
    await procs.stopAll();
  }, 10_000);

  test("two restarts on each other's heels spawn once", async () => {
    const pids = new Set<number>();
    const procs = new WorktreeProcs(process.cwd(), (p) => p.pid !== undefined && pids.add(p.pid), noop);
    // start() hands back the live record, so the pid is read off it before the restart moves it
    const first = (await procs.start("cli", "sleep 30", {}, { view: "terminal" })).pid;
    procs.restart("cli");
    procs.restart("cli");
    expect(procs.rerun("cli")).toBeNull();
    expect(await until(() => procs.states()[0]?.pid !== undefined && procs.states()[0]?.pid !== first)).toBe(true);
    await Bun.sleep(300);
    expect(pids.size).toBe(2);
    await procs.stopAll();
    for (const pid of pids) expect(alive(pid)).toBe(false);
  }, 10_000);

  test("a restart settles once the new run is spawned, and a second one meanwhile is the same restart", async () => {
    const procs = new WorktreeProcs(process.cwd(), noop, noop);
    const first = (await procs.start("cli", "sleep 30", {}, { view: "terminal" })).pid;
    const one = procs.restart("cli");
    expect(procs.restart("cli")).toBe(one);
    await one;
    // nobody had to wait for a state to go out: the run that stands is the new one
    expect(procs.states()[0]).toMatchObject({ status: "running" });
    expect(procs.states()[0]?.pid).not.toBe(first);
    // nothing to restart settles at once
    await procs.restart("nope");
    await procs.stopAll();
  }, 10_000);

  test("a restart of a proc still starting gives the new run its own deadline", async () => {
    // nothing ever listens, so each run is `unreachable` three seconds after its own spawn
    const { procs, state } = watched(6);
    await procs.start("web", "sleep 30");
    await Bun.sleep(2000);
    await procs.restart("web");
    // past the first run's deadline: the poll started for it must not read it against this run
    await Bun.sleep(2200);
    expect(state().status).toBe("starting");
    expect(await until(() => state().status === "unreachable", 3000)).toBe(true);
    await procs.stopAll();
  }, 15_000);

  test("a terminal run someone typed into is in hand until it ends", async () => {
    const procs = new WorktreeProcs(process.cwd(), noop, noop);
    await procs.start("web", "sleep 30");
    await procs.start("cli", "cat", {}, { view: "terminal" });
    expect(procs.inHand("cli")).toBe(false);
    procs.write("cli", "x");
    procs.write("web", "x");
    expect(procs.inHand("cli")).toBe(true);
    // a page command has no run to leave a person in, and no rerun to hold back
    expect(procs.inHand("web")).toBe(false);
    expect(procs.inHand("nope")).toBe(false);
    await procs.stop("cli");
    expect(procs.inHand("cli")).toBe(false);
    await procs.stopAll();
  }, 10_000);

  test("every proc keeps the lines of the run that stands, a page command's too", async () => {
    const procs = new WorktreeProcs(process.cwd(), noop, noop);
    await procs.start("web", "echo run-$$; sleep 30");
    expect(await until(() => procs.runTail("web", 5).length === 1)).toBe(true);
    const [first] = procs.runTail("web", 5);
    expect(first).toMatch(/^run-\d+$/);
    await procs.restart("web");
    // the last run's lines went with it: what is quoted is what this run printed
    expect(await until(() => procs.runTail("web", 5).length === 1 && procs.runTail("web", 5)[0] !== first)).toBe(true);
    expect(procs.recentLogs().filter((l) => l.proc === "web").length).toBe(2);
    await procs.stopAll();
  }, 10_000);

  test("a size asked of a finished run is the next run's size", async () => {
    const { procs, data, state } = watched();
    await procs.start("cli", "stty size", {}, { view: "terminal" });
    expect(await until(() => state().status === "stopped")).toBe(true);
    expect(data.join("")).toContain("30 120");
    procs.attach("cli", 120, 30);
    procs.resize("cli", 91, 40);
    procs.restart("cli");
    expect(await until(() => data.join("").includes("40 91"))).toBe(true);
    await procs.stopAll();
  }, 10_000);

  test("the first tab to open on a finished run at another size has it run again, and only the first", async () => {
    const { procs, data, state } = watched();
    await procs.start("cli", "stty size", {}, { view: "terminal" });
    expect(await until(() => state().status === "stopped")).toBe(true);
    expect(procs.attach("cli", 80, 24)).toEqual({ snapshot: "", alive: true });
    expect(await until(() => data.join("").includes("24 80") && state().status === "stopped")).toBe(true);
    const runs = () =>
      data
        .join("")
        .split("\n")
        .filter((l) => /^\d+ \d+/.test(l.replace(`${ESC}c`, ""))).length;
    expect(runs()).toBe(2);
    // a later tab at yet another size reads what is there
    expect(procs.attach("cli", 100, 30).alive).toBe(false);
    await Bun.sleep(300);
    expect(runs()).toBe(2);
    await procs.stopAll();
  }, 10_000);

  test("the run a first tab asks for is drawn at the size the tab settles on", async () => {
    const { procs, data, state } = watched();
    await procs.start("cli", "stty size", {}, { view: "terminal" });
    expect(await until(() => state().status === "stopped")).toBe(true);
    // the view's first measure, then the one after its layout landed
    procs.attach("cli", 80, 24);
    procs.resize("cli", 137, 52);
    expect(await until(() => data.join("").includes("52 137") && state().status === "stopped")).toBe(true);
    expect(data.join("")).not.toContain("24 80");
    await procs.stopAll();
  }, 10_000);

  test("a run that started while the first tab's size settled is not run again", async () => {
    const { procs, data, state } = watched();
    await procs.start("cli", "stty size", {}, { view: "terminal" });
    expect(await until(() => state().status === "stopped")).toBe(true);
    procs.attach("cli", 80, 24);
    // a press, or a turn ending, inside the wait: this run is already at the tab's size
    procs.restart("cli");
    expect(await until(() => data.join("").includes("24 80") && state().status === "stopped")).toBe(true);
    await Bun.sleep(500);
    expect(data.join("").match(/24 80/g)).toHaveLength(1);
    await procs.stopAll();
  }, 10_000);

  test("a size that keeps moving holds the first run back until it rests", async () => {
    const { procs, data, state } = watched();
    await procs.start("cli", "stty size", {}, { view: "terminal" });
    expect(await until(() => state().status === "stopped")).toBe(true);
    procs.attach("cli", 80, 24);
    await Bun.sleep(150);
    procs.resize("cli", 100, 30);
    await Bun.sleep(150);
    procs.resize("cli", 137, 52);
    expect(await until(() => data.join("").includes("52 137") && state().status === "stopped")).toBe(true);
    expect(data.join("")).not.toContain("24 80");
    expect(data.join("")).not.toContain("30 100");
    await procs.stopAll();
  }, 10_000);

  test("a run left going over changed files is run again the moment the person ends it", async () => {
    const { procs, states, state } = watched();
    await procs.start("cli", "read -r _; exit 0", {}, { view: "terminal" });
    await Bun.sleep(200);
    const first = state().pid;
    procs.write("cli", "x");
    expect(procs.rerun("cli")).toBe("stale");
    procs.write("cli", "\r");
    expect(await until(() => state().pid !== undefined && state().pid !== first && state().status === "running")).toBe(
      true,
    );
    expect(state().stale).toBeUndefined();
    // the ended run said its code without the mark, then the new one began
    const ended = states.find((p) => p.status === "stopped");
    expect(ended).toMatchObject({ exitCode: 0 });
    expect(ended?.stale).toBeUndefined();
    await procs.stopAll();
  }, 10_000);

  test("started at the size a tab already has, it is drawn for that tab and not run twice", async () => {
    const { procs, data, state } = watched();
    await procs.start("cli", "stty size", {}, { view: "terminal", size: { cols: 91, rows: 40 } });
    expect(await until(() => state().status === "stopped")).toBe(true);
    expect(data.join("")).toContain("40 91");
    // the tab that was open all along asks again at its size: nothing to redo
    expect(procs.attach("cli", 91, 40).alive).toBe(false);
    await Bun.sleep(300);
    expect(data.join("").match(/40 91/g)).toHaveLength(1);
    await procs.stopAll();
  }, 10_000);

  test("a tab that opens at the size the run was drawn for reads it as it is", async () => {
    const { procs, state } = watched();
    await procs.start("cli", "echo hi", {}, { view: "terminal" });
    expect(await until(() => state().status === "stopped")).toBe(true);
    expect(procs.attach("cli", 120, 30)).toEqual({ snapshot: "hi\r\n", alive: false });
    await procs.stopAll();
  }, 10_000);

  test("its own lines are this run's only, the last one kept without its newline", async () => {
    const { procs, state } = watched();
    await procs.start("cli", "printf 'one\\ntwo\\npanicked'; exit 1", {}, { view: "terminal" });
    expect(await until(() => state().status === "stopped")).toBe(true);
    expect(procs.runTail("cli", 2)).toEqual(["two", "panicked"]);
    procs.restart("cli");
    expect(await until(() => state().status === "stopped" && procs.runTail("cli", 9).length === 3)).toBe(true);
    expect(procs.runTail("cli", 9)).toEqual(["one", "two", "panicked"]);
    expect(procs.runTail("web", 9)).toEqual([]);
    await procs.stopAll();
  }, 10_000);

  test("the terminal's own answers do not hand a page over either: its crash is still a crash", async () => {
    const states: string[] = [];
    const procs = new WorktreeProcs(process.cwd(), (p) => states.push(p.status), noop);
    await procs.start("web", "read -r _; exit 130");
    await Bun.sleep(300);
    // a cursor report, then the newline `read` is waiting for cannot come from a reply: end the
    // run from outside instead
    procs.write("web", `${ESC}[1;1R`);
    process.kill(procs.states()[0]!.pid!, "SIGKILL");
    expect(await until(() => states.includes("crashed"))).toBe(true);
    await procs.stopAll();
  }, 10_000);
});

describe("answerTimes", () => {
  const proc = (over: Partial<ProcState>): ProcState =>
    ({ name: "web", command: "vite", port: 4100, ...over }) as ProcState;

  test("says once per spawn how long the port took to answer, from the spawn and not the first emit", () => {
    const said: string[] = [];
    let clock = 0;
    const listen = answerTimes(
      (line) => said.push(line),
      () => clock,
    );
    listen(proc({ status: "preparing" }));
    clock = 1_000;
    listen(proc({ status: "starting" }));
    clock = 7_240;
    listen(proc({ status: "running" }));
    // a second running frame of the same spawn (its host moved) is not another answer
    listen(proc({ status: "running" }));
    expect(said).toEqual(["web answered on :4100 after 6.2s"]);
    // a restart is a spawn of its own
    clock = 10_000;
    listen(proc({ status: "starting" }));
    clock = 10_500;
    listen(proc({ status: "running" }));
    expect(said[1]).toBe("web answered on :4100 after 0.5s");
  });

  test("a proc that never answered says nothing, and one on a port of its own names both", () => {
    const said: string[] = [];
    let clock = 0;
    const listen = answerTimes(
      (line) => said.push(line),
      () => clock,
    );
    listen(proc({ status: "starting" }));
    listen(proc({ status: "crashed" }));
    listen(proc({ status: "starting" }));
    clock = 60_000;
    listen(proc({ status: "running", boundPort: 5173 }));
    expect(said).toEqual(["web answered on :5173, not the :4100 it was given, after 60.0s"]);
  });
});

describe("answerTimes for a terminal command", () => {
  const proc = (over: Partial<ProcState>): ProcState =>
    ({ name: "cli", command: "cargo run", port: 4100, view: "terminal", ...over }) as ProcState;

  test("says how the run ended and how long it took, and nothing when it starts", () => {
    const said: string[] = [];
    let clock = 0;
    const listen = answerTimes(
      (line) => said.push(line),
      () => clock,
    );
    listen(proc({ status: "running", pid: 10 }));
    clock = 300;
    // the same run marked stale is not a new one
    listen(proc({ status: "running", pid: 10, stale: true }));
    clock = 400;
    listen(proc({ status: "stopped", pid: 10, exitCode: 1 }));
    expect(said).toEqual(["cli exited 1 after 0.4s"]);
    // a run killed for the next one sends no state between the two: the next run's time is its own
    clock = 1_000;
    listen(proc({ status: "running", pid: 11 }));
    clock = 1_200;
    listen(proc({ status: "running", pid: 12 }));
    clock = 3_200;
    listen(proc({ status: "stopped", pid: 12, exitCode: 0 }));
    expect(said[1]).toBe("cli exited 0 after 2.0s");
    listen(proc({ status: "running", pid: 13 }));
    listen(proc({ status: "asleep" }));
    expect(said).toHaveLength(2);
  });
});

describe("a proc is one process", () => {
  const nameOf = async (pid: number) => (await Bun.$`ps -o comm= -p ${pid}`.text()).trim();

  test("a simple command replaces its shell; one the shell has to stay for keeps it", async () => {
    const procs = new WorktreeProcs(process.cwd(), noop, noop);
    const plain = await procs.start("a", "sleep 30");
    const list = await procs.start("b", "sleep 30; true");
    await Bun.sleep(300);
    expect(await nameOf(plain.pid!)).toBe("sleep");
    expect(await nameOf(list.pid!)).toMatch(/(^|\/)sh$/);
    await procs.stopAll();
  });

  test("what execForm leaves alone", () => {
    expect(execForm("bun run dev")).toBe("exec bun run dev");
    expect(execForm("  vite --port $PORT ")).toBe("exec vite --port $PORT");
    for (const c of ["a && b", "a | b", "a; b", "a &", "$(x) y", "`x` y", "(a)", "FOO=1 bun dev", "a > log", "a\nb"]) {
      expect(execForm(c)).toBe(c);
    }
  });
});

describe("reclaimGroup", () => {
  test("kills a detached group this process never waited on and resolves once it is gone", async () => {
    // detached: its own group, the way a proc of a dead daemon sits under init
    const child = spawn("sh", ["-c", "sleep 30"], { detached: true, stdio: "ignore" });
    child.on("error", noop);
    child.unref();
    const pid = child.pid!;
    expect(alive(pid)).toBe(true);
    const t0 = Date.now();
    await reclaimGroup(pid);
    expect(Date.now() - t0).toBeLessThan(2000);
    for (let i = 0; i < 50 && alive(pid); i++) await Bun.sleep(20);
    expect(alive(pid)).toBe(false);
  });

  test("on a group already gone it returns at once", async () => {
    const child = spawn("sh", ["-c", "exit 0"], { detached: true, stdio: "ignore" });
    child.on("error", noop);
    const pid = child.pid!;
    await new Promise<void>((r) => child.once("exit", () => r()));
    const t0 = Date.now();
    await reclaimGroup(pid);
    expect(Date.now() - t0).toBeLessThan(200);
  });
});
