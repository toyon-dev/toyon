import { applyLog, describeDuration, type LogLine, type ProcState } from "@toyon/shared";
import { fireAndForget, log, took } from "../core/log.ts";
import { KILL_GRACE_MS } from "./kill.ts";
import { LineSplitter, type LogEvent } from "./lines.ts";
import { listeningPorts, portFromLogs, reachableHost } from "./listeners.ts";
import { allocatePort, releasePort } from "./ports.ts";
import { PtyStream } from "./pty.ts";
import { isTerminalReply } from "./replies.ts";

/** the merged line ring, per worktree rather than per proc, so the tail is chronological */
const LOG_RING_SIZE = 500;
/** how long a proc gets to answer on $PORT before toyon asks the OS what it did instead */
const POLL_INTERVAL_MS = 500;
const POLL_ATTEMPTS = 120;
/** A dev server that answers at all answers within a few seconds, and the poll interval was the
 * largest single delay between its port opening and the preview showing it. So the first seconds
 * poll quickly; after that the slower cadence is enough for a server that is still compiling. */
const FAST_POLL_MS = 100;
const FAST_POLL_WINDOW_MS = 3_000;

export interface ProcsOpts {
  /** polls of $PORT before the diagnosis; tests shorten the 60s deadline */
  pollAttempts?: number;
}
/** a proc keeps a smaller replay ring than the shell: a worktree has several of them */
const PROC_RING = 128 * 1024;
/** A terminal command's ring is the centre's whole picture after a reload, and a run that prints
 * pictures writes megabytes: one screenshot is a megabyte or more once it is base64. */
const TERMINAL_RING = 8 * 1024 * 1024;
/** what a proc's pty is sized to before any pane has opened its tab */
const PROC_COLS = 120;
const PROC_ROWS = 30;
/** how many of a terminal command's own lines are kept from its current run */
const RUN_LINES = 60;
/** How long a tab's size is given to settle before a run is drawn for it. A view measures itself
 * as it mounts and again as the layout around it lands (a dock opening, a font arriving), and a
 * run started on the first measure would be drawn for a size already gone. */
const FIT_SETTLE_MS = 250;
/** a full reset of the terminal: screen, scrollback and every mode a program switched on */
const RESET = "\u001bc";

export interface ManagedProc {
  state: ProcState;
  pty?: PtyStream;
  lines: LineSplitter;
  env: Record<string, string>;
  restarts: number;
  lastStart: number;
  /** set by the first keystroke since this spawn: a proc you drove is yours, so its exit means
   * you stopped it rather than that it crashed, and a rerun does not pull it away */
  handInput: boolean;
  /** what the setup printed while the proc was `preparing`, for a tab that opens mid-way; capped
   * like the ring */
  prelude: string;
  /** the last run's kill is in flight and a spawn follows it (a restart, or a wake on the heels
   * of a sleep); a second one would spawn a second process beside it, so it is handed this one
   * instead. Settles once the new run is spawned or the spawn was called off. */
  respawn?: Promise<void>;
  /** how long a run of this proc has to exit between the two signals of a stop, when its
   * settings say; absent, the default */
  stopMs?: number;
  /** the size a tab last asked for. A dead pty takes no resize, and a proc not yet spawned has
   * none, so the next spawn reads it here. */
  cols?: number;
  rows?: number;
  /** a tab has opened this proc's stream at least once, so the size above is a real one */
  seen: boolean;
  /** the proc's own lines from the run that stands, for what the agent is told: the worktree's
   * ring is every proc's and every run's, and cannot say which lines the run on screen printed */
  ran: LogLine[];
  /** a first tab found a finished run drawn for another size and is waiting for its own to
   * settle: the run it found, and the timer that has it run again */
  fit?: { pty: PtyStream; timer: ReturnType<typeof setTimeout> };
}

function place(state: ProcState, env: Record<string, string>): ManagedProc {
  return {
    state,
    lines: new LineSplitter(),
    env,
    restarts: 0,
    lastStart: 0,
    handInput: false,
    prelude: "",
    seen: false,
    ran: [],
  };
}

/** how long a stop gives this proc before the SIGKILL */
const graceOf = (mp: ManagedProc): number => mp.stopMs ?? KILL_GRACE_MS;

/** a place held before the spawn, while the proc's own setup runs: no pty, no process yet */
const preparing = (mp: ManagedProc): boolean => mp.state.status === "preparing";

export type ProcListener = (proc: ProcState) => void;

/** A listener that says, once per spawn, how long a proc took to answer on its port: the wait
 * between a command starting and its page being there to load, which nothing else writes down.
 * A proc that came up on a port of its own choosing says so, since the time it names is then the
 * diagnosis deadline and not the server's boot. */
export function answerTimes(say: (line: string) => void, now: () => number = Date.now): ProcListener {
  const spawned = new Map<string, number>();
  const pids = new Map<string, number | undefined>();
  return (p) => {
    // a terminal command answers on no port: what there is to say is how its run ended. A run
    // killed to make way for the next says nothing, since no state goes out between the two.
    if (p.view === "terminal") {
      if (p.status === "running") {
        if (pids.get(p.name) === p.pid && spawned.has(p.name)) return;
        pids.set(p.name, p.pid);
        spawned.set(p.name, now());
        return;
      }
      const since = spawned.get(p.name);
      spawned.delete(p.name);
      pids.delete(p.name);
      if (p.status === "stopped" && since !== undefined && p.exitCode != null)
        say(`${p.name} exited ${p.exitCode} after ${took(now() - since)}`);
      return;
    }
    if (p.status === "starting") {
      spawned.set(p.name, now());
      return;
    }
    const since = spawned.get(p.name);
    spawned.delete(p.name);
    if (p.status !== "running" || since === undefined) return;
    const where = p.boundPort ? `:${p.boundPort}, not the :${p.port} it was given,` : `:${p.port}`;
    say(`${p.name} answered on ${where} after ${took(now() - since)}`);
  };
}
export type LogListener = (proc: string, line: string, retract: number) => void;
export type DataListener = (proc: string, data: string) => void;
export type ExitListener = (proc: string, exitCode: number) => void;

/** One pty per proc in a worktree: spawns them, injects $PORT, kills the group on stop. Procs run
 * on a pty rather than a pipe so they behave the way they do in a terminal (color, a URL banner,
 * `r` to reload); the lines everything else reads are derived back out of those bytes. */
export class WorktreeProcs {
  procs = new Map<string, ManagedProc>();
  private stopped = false;
  /** every proc killed by `sleep()`, each keeping its port for the `wake()` that respawns it */
  asleep = false;
  private lines: LogLine[] = [];

  constructor(
    readonly worktreePath: string,
    private onProc: ProcListener,
    private onLog: LogListener,
    private onData: DataListener = () => {},
    private onStreamExit: ExitListener = () => {},
    private opts: ProcsOpts = {},
  ) {}

  /** `view` is "terminal" for a command with no page to serve: it is `running` from its spawn,
   * nothing waits on its port, and its exit is a result whatever the code. `size` is what a tab
   * open on this stream last asked for, when the procs before these ran under one: the stream
   * outlives a restart of the whole set, and the tab on it does not ask again. `stopMs` is the
   * proc's `stopTimeout`, for one that set it. */
  async start(
    name: string,
    command: string,
    extraEnv: Record<string, string> = {},
    { view, size, stopMs }: { view?: "terminal"; size?: { cols: number; rows: number }; stopMs?: number } = {},
  ) {
    const held = this.procs.get(name);
    if (held && preparing(held)) {
      // the place `pending()` made: same port, same tab, the setup's output already on it; the
      // spawn moves it to `starting`
      held.state.command = command;
      held.env = extraEnv;
      held.stopMs = stopMs;
      this.spawnProc(held);
      return held.state;
    }
    const port = await allocatePort();
    const mp = place({ name, command, port, status: "starting", ...(view ? { view } : {}) }, extraEnv);
    mp.stopMs = stopMs;
    if (size) {
      mp.cols = size.cols;
      mp.rows = size.rows;
      mp.seen = true;
    }
    this.procs.set(name, mp);
    this.spawnProc(mp);
    return mp.state;
  }

  /** A proc's place before its spawn, while its own setup runs: `preparing` with `detail` naming
   * the step, a port of its own already, no pty. `start()` of the same name spawns into it; a
   * second `pending()` only moves the detail. The tab, the row and the chip read it as a proc that
   * is on its way, which is what it is. */
  async pending(name: string, command: string, detail: string): Promise<ProcState> {
    const had = this.procs.get(name);
    if (had && preparing(had)) {
      had.state.detail = detail;
      this.onProc({ ...had.state });
      return had.state;
    }
    const port = await allocatePort();
    const mp = place({ name, command, port, status: "preparing", detail }, {});
    this.procs.set(name, mp);
    this.onProc({ ...mp.state });
    return mp.state;
  }

  /** a setup step's output for a preparing proc: its tab, the log ring, and the prelude a tab
   * opening later starts from */
  setupOutput(name: string, data: string): void {
    const mp = this.procs.get(name);
    if (!mp || !preparing(mp)) return;
    mp.prelude = (mp.prelude + data).slice(-PROC_RING);
    this.onData(name, data);
    this.take(mp, mp.lines.feed(data));
  }

  /** what a preparing proc has printed so far; undefined for a proc that is spawned or absent */
  prelude(name: string): string | undefined {
    const mp = this.procs.get(name);
    return mp && preparing(mp) ? mp.prelude : undefined;
  }

  private spawnProc(mp: ManagedProc) {
    if (this.stopped) return;
    const { name, command, port } = mp.state;
    const terminal = mp.state.view === "terminal";
    mp.lastStart = Date.now();
    mp.handInput = false;
    mp.state.status = terminal ? "running" : "starting";
    // a restart starts the diagnosis over: the last run's wrong port is not this run's
    mp.state.host = undefined;
    mp.state.boundPort = undefined;
    mp.state.detail = undefined;
    // and the last run's ending is not this run's either
    mp.state.exitCode = undefined;
    mp.state.stale = undefined;
    mp.ran = [];
    // A terminal command's run starts on an empty screen. The reset goes down the stream itself,
    // the one channel ordered against the new run's first byte, and it also undoes what a run
    // killed mid-draw left switched on (the alternate screen, mouse reports, a hidden cursor).
    // Every spawn sends it, the first included: a tab stays open on the stream through a restart
    // of the whole set, and what it shows then is the last set's run.
    if (terminal) this.onData(name, RESET);
    try {
      // FORCE_COLOR is deliberately absent: isatty is true on a pty, so tools decide for
      // themselves, and TERM has to be set for them to decide yes (bun-pty ignores its `name`
      // option and the daemon may have been started with no TERM at all)
      const pty: PtyStream = new PtyStream(
        {
          cwd: this.worktreePath,
          env: {
            ...envStrings(process.env),
            TERM: "xterm-256color",
            COLORTERM: "truecolor",
            PORT: String(port),
            ...mp.env,
          },
          // the size a tab last asked for, so a restart does not reflow and a first run is laid
          // out for the view that is open on it
          cols: mp.cols ?? PROC_COLS,
          rows: mp.rows ?? PROC_ROWS,
          file: "sh",
          args: ["-c", execForm(command)],
          ring: mp.state.view === "terminal" ? TERMINAL_RING : PROC_RING,
        },
        (data) => {
          this.onData(name, data);
          this.take(mp, mp.lines.feed(data));
        },
        (code) => this.handleExit(mp, pty, code),
      );
      mp.pty = pty;
    } catch (e) {
      // a spawn failure (cwd removed, the ffi lib missing) has no exit to wait for
      mp.state.status = "crashed";
      this.onProc({ ...mp.state });
      this.take(mp, [{ line: `failed to start: ${e instanceof Error ? e.message : String(e)}`, retract: 0 }]);
      return;
    }
    mp.state.pid = mp.pty?.pid;
    this.onProc({ ...mp.state });
    // "running" once the port accepts connections, or a diagnosis when it never does
    if (!terminal && mp.pty) fireAndForget(name, this.pollPort(mp, mp.pty), "port poll");
  }

  private handleExit(mp: ManagedProc, pty: PtyStream, code: number) {
    // a pty the proc has since replaced (a wake on the heels of a sleep's kill): its exit says
    // nothing about the run that stands
    if (mp.pty !== pty) return;
    const { name } = mp.state;
    const terminal = mp.state.view === "terminal";
    mp.state.exitCode = code;
    // a program that dies mid-sentence leaves its last words without a newline
    if (terminal) this.take(mp, mp.lines.end());
    // a tab watching this proc gets the exit even when the supervisor is about to restart it
    this.onStreamExit(name, code);
    // told to go, by a stop, a sleep or a restart: whoever told it decides what runs next
    const { status } = mp.state;
    if (this.stopped || status === "stopped" || status === "asleep" || status === "stopping") return;
    if (mp.handInput || terminal) {
      // you typed in its tab, so this exit is yours: no crash, no backoff, no auto-restart. A
      // terminal command's exit is its result whatever the code, and it waits for the next rerun.
      const held = mp.state.stale;
      mp.state.status = "stopped";
      mp.state.stale = undefined;
      this.onProc({ ...mp.state });
      // The files changed under this run and it was left going for the person in it. They have
      // ended it, so nothing is held back any longer: the run they were owed starts now.
      if (held) fireAndForget(name, this.restart(name), "rerun after a held run ended");
      return;
    }
    mp.state.status = code === 0 ? "stopped" : "crashed";
    this.onProc({ ...mp.state });
    // crash auto-restart with backoff; a healthy minute resets the counter
    if (mp.state.status !== "crashed") return;
    if (Date.now() - mp.lastStart > 60_000) mp.restarts = 0;
    if (mp.restarts < 5) {
      mp.restarts += 1;
      const delay = Math.min(30_000, 1000 * 2 ** (mp.restarts - 1));
      this.pushLine(name, `crashed (exit ${code}): restarting in ${delay / 1000}s (attempt ${mp.restarts}/5)`);
      setTimeout(() => {
        if (!this.stopped && mp.state.status === "crashed") this.spawnProc(mp);
      }, delay);
    } else {
      this.pushLine(name, `crashed (exit ${code}): giving up after 5 attempts; restart manually`);
    }
  }

  /** `pty` is the run this poll was started for. A restart spawns another on the same port with
   * a poll of its own, and this one stops there: carried on, its deadline would be read against a
   * run that began later, and a port the dying run still held would mark the proc `running`
   * between the kill and the spawn, which the respawn reads as someone else having started it. */
  private async pollPort(mp: ManagedProc, pty: PtyStream) {
    // the deadline is in polls of the slow cadence, so a test's `pollAttempts` and the "after 60s"
    // in the diagnosis keep their meaning while the first seconds poll faster
    const deadline = Date.now() + (this.opts.pollAttempts ?? POLL_ATTEMPTS) * POLL_INTERVAL_MS;
    const started = Date.now();
    const current = () => !this.stopped && mp.pty === pty && mp.state.status === "starting";
    while (Date.now() < deadline) {
      if (!current()) return;
      const host = await reachableHost(mp.state.port);
      // the probe takes time; the run may have been replaced or stopped underneath it
      if (!current()) return;
      if (host) {
        mp.state.host = host;
        mp.state.status = "running";
        this.onProc({ ...mp.state });
        return;
      }
      await Bun.sleep(Date.now() - started < FAST_POLL_WINDOW_MS ? FAST_POLL_MS : POLL_INTERVAL_MS);
    }
    await this.diagnose(mp, pty);
  }

  /** The deadline passed with nothing on $PORT. Left alone that is "starting" forever, which is
   * how a dev server that takes its port from a flag (vite) looked exactly like a slow boot. Ask
   * the OS what this process group bound: if it is up on another port, follow it and say so; if it
   * bound nothing, say that instead of spinning. */
  private async diagnose(mp: ManagedProc, pty: PtyStream) {
    const current = () => !this.stopped && mp.pty === pty && mp.state.status === "starting";
    if (!current()) return;
    const { name, port, pid } = mp.state;
    let found = pid ? ((await listeningPorts(pid)).find((l) => l.port !== port) ?? null) : null;
    if (!found) {
      // no lsof: the server's own banner names a port, but a banner is a claim, so only believe
      // one that answers
      const logged = portFromLogs(this.lines.filter((l) => l.proc === name).map((l) => l.line));
      if (logged && logged !== port) {
        const host = await reachableHost(logged);
        if (host) found = { host, port: logged };
      }
    }
    // the probes take time; the proc may have crashed, been stopped or been restarted underneath them
    if (!current()) return;
    if (found) {
      const host = (await reachableHost(found.port)) ?? found.host;
      if (!current()) return;
      mp.state.boundPort = found.port;
      mp.state.host = host;
      mp.state.status = "running";
      mp.state.detail =
        `ignoring $PORT: listening on :${found.port}, not the :${port} Toyon assigned. The preview follows ` +
        `:${found.port} for now; add the tool's port flag (vite: --port $PORT --strictPort) to the command ` +
        "so two worktrees do not fight over one port.";
    } else {
      const waited = ((this.opts.pollAttempts ?? POLL_ATTEMPTS) * POLL_INTERVAL_MS) / 1000;
      mp.state.status = "unreachable";
      mp.state.detail =
        `nothing listening on :${port} after ${waited}s, and the process bound no other port. ` +
        "The command has to run in the foreground and listen on $PORT.";
    }
    this.onProc({ ...mp.state });
    this.pushLine(name, mp.state.detail);
  }

  /** Input from a tab. A person's also hands the proc over (see `handInput`); the terminal's own
   * answers to what the program asked it do not. */
  write(name: string, data: string) {
    const mp = this.procs.get(name);
    if (!mp?.pty?.alive) return;
    if (!isTerminalReply(data)) mp.handInput = true;
    mp.pty.write(data);
  }

  resize(name: string, cols: number, rows: number) {
    const mp = this.procs.get(name);
    if (!mp) return;
    mp.cols = cols;
    mp.rows = rows;
    mp.pty?.resize(cols, rows);
    // a tab still finding its size: the wait starts over from this measure
    if (mp.fit) this.settle(mp, mp.fit.pty);
  }

  /** Run a finished command again once the tab that found it has held one size for a moment.
   * Only the run the tab found: one that started since (a rerun, a press) was spawned at the
   * tab's size already, and running it once more would repeat whatever it does. */
  private settle(mp: ManagedProc, found: PtyStream) {
    clearTimeout(mp.fit?.timer);
    const { name } = mp.state;
    const timer = setTimeout(() => {
      mp.fit = undefined;
      if (this.stopped || this.procs.get(name) !== mp) return;
      if (mp.pty === found && mp.state.status === "stopped") fireAndForget(name, this.restart(name), "rerun to fit");
    }, FIT_SETTLE_MS);
    mp.fit = { pty: found, timer };
  }

  /** A tab opens the proc's stream at its own size: what it starts from, and whether anything is
   * running behind it. The supervisor owns the proc, so a tab only attaches to what is there: the
   * setup's output while the proc is `preparing`, nothing before its spawn (mid-restart, when the
   * tab fills in as the proc starts streaming). A terminal command that finished before any tab
   * had opened was laid out for a size nobody chose, so the first tab to open at another size
   * has it run again. */
  attach(name: string, cols: number, rows: number): { snapshot: string; alive: boolean } {
    const mp = this.procs.get(name);
    if (!mp) return { snapshot: "", alive: false };
    const first = !mp.seen;
    mp.seen = true;
    const pty = mp.pty;
    const fits = pty?.cols === cols && pty.rows === rows;
    if (!fits) this.resize(name, cols, rows);
    if (preparing(mp)) return { snapshot: mp.prelude, alive: true };
    if (!pty) return { snapshot: "", alive: false };
    const finished = mp.state.view === "terminal" && mp.state.status === "stopped" && !pty.alive;
    if (first && finished && !fits && !this.asleep && !mp.respawn) {
      this.settle(mp, pty);
      return { snapshot: "", alive: true };
    }
    return { snapshot: pty.snapshot(), alive: pty.alive };
  }

  /** The files changed under a terminal command: run it again, unless a person is in it. A live
   * run someone typed into is theirs, so it is marked `stale` and left for them to rerun. Says
   * which happened; null when there was nothing to do (not a terminal command, asleep, not yet
   * spawned, already restarting, already marked, or a spawn that failed). */
  rerun(name: string): "rerun" | "stale" | null {
    const mp = this.procs.get(name);
    if (mp?.state.view !== "terminal" || this.stopped || this.asleep) return null;
    if (preparing(mp) || mp.respawn || mp.state.status === "crashed") return null;
    if (this.inHand(name)) {
      if (mp.state.stale) return null;
      mp.state.stale = true;
      this.onProc({ ...mp.state });
      return "stale";
    }
    fireAndForget(name, this.restart(name), "rerun");
    return "rerun";
  }

  /** whether a person is in a terminal command's live run: they typed into it and it has not
   * ended, so it is theirs to end or to run again */
  inHand(name: string): boolean {
    const mp = this.procs.get(name);
    return mp?.state.view === "terminal" && !!mp.pty?.alive && mp.handInput;
  }

  /** the last lines of a proc's current run, oldest first */
  runTail(name: string, limit: number): string[] {
    return (this.procs.get(name)?.ran ?? []).slice(-limit).map((l) => l.line);
  }

  /** Stop one proc and keep its place: its port, its env and its tab stay for a later restart, and
   * the exit handler reads `stopped` and schedules nothing. */
  async stop(name: string): Promise<void> {
    const mp = this.procs.get(name);
    // a held place has no process to stop, and marking it stopped would lose it: start() would
    // no longer spawn into it and its port would never go back. The setup's end spawns or drops it.
    if (!mp || preparing(mp)) return;
    mp.restarts = 0;
    mp.state.status = "stopped";
    mp.state.pid = undefined;
    this.onProc({ ...mp.state });
    await this.killProc(mp);
  }

  /** Stop one proc and forget it: its port goes back and its tab closes, as if the run never
   * named it. What a worktree hands back to main, or main hands to the spare. */
  async drop(name: string): Promise<void> {
    const mp = this.procs.get(name);
    if (!mp) return;
    await this.stop(name);
    this.procs.delete(name);
    releasePort(mp.state.port);
  }

  /** Kill the proc and spawn it again in its place: same port, same env, same tab. Settles once
   * the new run is spawned, or the restart was called off (nothing to restart, or the proc was put
   * to sleep, dropped or stopped while the kill ran). Never rejects: a caller that does not wait
   * loses nothing by ignoring it. */
  restart(name: string): Promise<void> {
    const mp = this.procs.get(name);
    // asleep, every proc comes back together through wake(): one up on its own would be a copy
    // half awake, which no tier the policy reads has a word for. A preparing proc has nothing to
    // restart yet; its setup's end spawns it.
    if (!mp || this.asleep || preparing(mp)) return Promise.resolve();
    // One restart at a time: a second while the first one's kill is in flight would spawn a
    // second process beside the first, and nothing would hold the one that lost the place.
    if (mp.respawn) return mp.respawn;
    mp.restarts = 0;
    if (mp.state.status === "crashed") {
      this.spawnProc(mp);
      return Promise.resolve();
    }
    // an unreachable proc is still alive: it goes through the kill like a running one
    return this.respawnAfterStop(mp);
  }

  /** The proc's next run, spawned once its last one is gone. `stopping` from here to the spawn:
   * the exit handler reads it and schedules no crash-restart, and a person reads why nothing has
   * started yet, which for a proc that saves its state on the way out is most of its
   * `stopTimeout`. One at a time: a proc with a spawn already owed is handed that one. Never
   * rejects. */
  private respawnAfterStop(mp: ManagedProc): Promise<void> {
    const { name } = mp.state;
    mp.state.status = "stopping";
    // a run that has already ended has nothing to wait for, and goes straight to its spawn
    if (mp.pty?.alive) {
      mp.state.detail = `Toyon kills it after ${describeDuration(graceOf(mp))}.`;
      this.onProc({ ...mp.state });
    }
    if (mp.respawn) return mp.respawn;
    const respawn = async () => {
      try {
        await this.killProc(mp);
      } finally {
        mp.respawn = undefined;
      }
      // put to sleep, dropped or stopped while the kill ran: whoever did that decides what runs next
      if (this.stopped || this.asleep || this.procs.get(name) !== mp || mp.state.status !== "stopping") return;
      this.spawnProc(mp);
    };
    // said here, so the promise handed out never rejects and a caller that does not wait owes it nothing
    mp.respawn = respawn().catch((e) => log.warn(name, "proc restart failed", e));
    return mp.respawn;
  }

  /** Stop the proc's run and wait for it to be gone, inside the grace its settings give it. A
   * run that had to be killed says so in the proc's log: a program cut off while it was saving
   * leaves state that will not load, and nothing else records that Toyon was what cut it off. */
  private async killProc(mp: ManagedProc): Promise<void> {
    const pty = mp.pty;
    if (!pty) return;
    // a kill already out is someone else's to report
    const joined = pty.dying;
    const signal = await pty.kill(mp.stopMs);
    if (signal !== "SIGKILL" || joined) return;
    const hint =
      mp.stopMs === undefined ? ' A command that needs longer to stop sets "stopTimeout" in the settings file.' : "";
    this.pushLine(mp.state.name, `still running ${describeDuration(graceOf(mp))} after SIGTERM: killed.${hint}`);
  }

  /** Stop every proc but keep its port and its place: the worktree is not being looked at. The
   * `asleep` state goes out before the kill so a tab drops the iframe before the exit reaches it;
   * an iframe left up would keep knocking on the proxy, and a knock is what wakes a worktree.
   * `why` rides on each proc as its detail, so the person reads why it is down rather than only
   * that it is; the wake's respawn clears it. */
  async sleep(why: string): Promise<void> {
    if (this.asleep || this.stopped) return;
    this.asleep = true;
    const exits: Promise<void>[] = [];
    for (const mp of this.procs.values()) {
      // a preparing proc stays on its way: its setup is still running and spawns it when done
      if (preparing(mp)) continue;
      mp.state.status = "asleep";
      mp.state.pid = undefined;
      mp.state.detail = why;
      mp.state.stale = undefined;
      this.onProc({ ...mp.state });
      exits.push(this.killProc(mp));
    }
    await Promise.all(exits);
  }

  /** Respawn every proc on the port it had, in the order they were started (non-preview first,
   * as `start()` inserted them), so the sibling URLs baked into each proc's env still hold. A
   * proc whose last run is still on its way out (the sleep's kill has not finished, which for one
   * with a long `stopTimeout` is a window of many seconds) is spawned when it has gone: two runs
   * at once would fight over the port, and over whatever the old one is still writing. */
  wake(): void {
    if (!this.asleep || this.stopped) return;
    this.asleep = false;
    for (const mp of this.procs.values()) {
      if (preparing(mp)) continue;
      mp.restarts = 0;
      if (mp.respawn || mp.pty?.dying) {
        fireAndForget(mp.state.name, this.respawnAfterStop(mp), "wake after its stop");
      } else this.spawnProc(mp);
    }
  }

  /** whether a run here has been told to stop and has not gone yet */
  dying(): boolean {
    for (const mp of this.procs.values()) if (mp.pty?.dying) return true;
    return false;
  }

  /** the live proc a stop of everything here would wait longest for, with how long that is */
  slowestStop(): { name: string; ms: number } | undefined {
    let slowest: { name: string; ms: number } | undefined;
    for (const [name, mp] of this.procs) {
      if (mp.pty?.alive && graceOf(mp) > (slowest?.ms ?? 0)) slowest = { name, ms: graceOf(mp) };
    }
    return slowest;
  }

  /** the process group of each live proc (its pid: a pty child leads its own group), by name */
  groups(): Array<{ name: string; pgid: number }> {
    const out: Array<{ name: string; pgid: number }> = [];
    for (const [name, mp] of this.procs) if (mp.pty?.alive) out.push({ name, pgid: mp.pty.pid });
    return out;
  }

  /** the same groups, for a cost sample */
  pgids(): number[] {
    return this.groups().map((g) => g.pgid);
  }

  /** Stop every proc; resolves when they have all exited (bounded by the longest grace among them). */
  async stopAll(): Promise<void> {
    this.stopped = true;
    const exits: Promise<void>[] = [];
    for (const mp of this.procs.values()) {
      mp.state.status = "stopped";
      exits.push(this.killProc(mp));
      releasePort(mp.state.port);
    }
    await Promise.all(exits);
  }

  /** the tail of the worktree's output, oldest first; the shell formats it for display */
  recentLogs(limit = 200): LogLine[] {
    return this.lines.slice(-limit);
  }

  states(): ProcState[] {
    return [...this.procs.values()].map((p) => ({ ...p.state }));
  }

  /** a proc's completed lines into the worktree's ring, and into its own run's */
  private take(mp: ManagedProc, events: LogEvent[]) {
    const { name } = mp.state;
    for (const ev of events) {
      this.pushLine(name, ev.line, ev.retract);
      mp.ran = applyLog(mp.ran, name, ev.line, ev.retract);
      if (mp.ran.length > RUN_LINES) mp.ran.shift();
    }
  }

  private pushLine(proc: string, line: string, retract = 0) {
    this.lines = applyLog(this.lines, proc, line, retract);
    if (this.lines.length > LOG_RING_SIZE) this.lines.shift();
    this.onLog(proc, line, retract);
  }
}

/** A simple command replaces the shell that runs it, so a worktree's proc is one process rather
 * than a `sh` holding a child. Anything the shell has to stay for (a list, a pipe, a background
 * job, a substitution, a leading assignment, which `exec` would read as the command) runs as
 * written. Exported for the test. */
export function execForm(command: string): string {
  const trimmed = command.trim();
  if (/[;&|<>()`\n]|\$\(/.test(trimmed) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(trimmed)) return command;
  return `exec ${trimmed}`;
}

/** bun-pty replaces the environment rather than merging, so a proc's env starts as the daemon's */
function envStrings(base: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (typeof v === "string") env[k] = v;
  return env;
}
