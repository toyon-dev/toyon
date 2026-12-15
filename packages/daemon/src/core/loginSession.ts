// Whether the login session this daemon was started in still stands.
//
// The daemon is started detached, so it outlives a logout from macOS and still answers on its port
// after the next login. The session it was born in took its Mach services with it, though: nothing
// started from this process can look the account up, read the Keychain or reach the window server.
// An agent looks signed out and a signed commit is refused ("No user exists for uid 501"), and
// neither names the cause. A restart from inside mends nothing, since the child inherits the dead
// session; it takes a start from the live one, by the Mac app or by `toyon` in a new terminal. So
// the daemon reads for it, says so on /health to whoever is about to use it, and stops.
//
// The read is a child process, and has to be. A lookup made in this process keeps answering from
// what the process already holds, and the runtime's os.userInfo() asks nobody: it reads USER and
// SHELL from the environment. A fresh `id -un` prints the bare uid when the lookup finds no name.

import { run } from "../git/exec.ts";
import { fireAndForget, log } from "./log.ts";

/** whether the account could be looked up; null when the question could not be asked */
export type AccountProbe = () => Promise<boolean | null>;

/** between the two reads that make an ending: one odd answer from one child stops no daemon */
const CONFIRM_MS = 250;
/** how often a watching daemon reads */
export const SESSION_EVERY_MS = 60_000;
/** the longest a /health answer waits on a fresh read: the CLI gives the whole answer a second */
const ASK_MS = 600;
/** a lookup that has not answered by now is a machine too loaded to say */
const PROBE_MS = 2000;

/** What `id -un` printed, read as an answer: the account's name, or the uid itself when the
 * lookup found no name for it. A command that failed or printed nothing answered neither way. */
export function readLookup(r: { ok: boolean; out: string }, uid: number): boolean | null {
  const said = r.out.trim();
  if (!r.ok || said === "") return null;
  return said !== String(uid);
}

/** `TOYON_LOGIN_SESSION=off` makes no read at all. A nameless account is the only sign there is of
 * an ended session, and it is not proof of one: an account whose name comes from a directory
 * server that is out of reach, or a daemon started under a sandbox that denies the lookup, reads
 * the same at every boot and would never come up. */
export const SESSION_ENV = "TOYON_LOGIN_SESSION";

/** The read on this machine, or null where there is none to make. Only a Mac ends a session this
 * way, and there every account that runs a daemon has a name, so a uid with none is the lookup
 * failing, at boot as much as later. Elsewhere a uid with no entry is an ordinary container. */
export function accountProbe(
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.geteuid?.(),
  raw: string | undefined = process.env[SESSION_ENV],
): AccountProbe | null {
  if (raw === "off" || platform !== "darwin" || uid === undefined) return null;
  // by its full path: a GNU `id` ahead on PATH prints an error where the system's prints the uid
  return async () => readLookup(await run("/usr/bin/id", ["-un"], "/", undefined, { timeoutMs: PROBE_MS }), uid);
}

export interface LoginSessionDeps {
  probe: AccountProbe | null;
  /** the waits, for tests */
  confirmMs?: number;
  askMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export class LoginSession {
  private ended = false;
  private reading: Promise<void> | null = null;
  private timer: unknown | null = null;
  private onEnded: (() => void) | null = null;
  private stopped = false;

  constructor(private d: LoginSessionDeps) {}

  /** the session has ended, as last read */
  gone(): boolean {
    return this.ended;
  }

  /** Read now, and answer whether the session has ended. Two children a moment apart both have to
   * find no name. An ending is for good: a dead session does not come back, so nothing reads
   * again after one. */
  check(): Promise<boolean> {
    const probe = this.d.probe;
    if (this.ended || !probe) return Promise.resolve(this.ended);
    // one read at a time: whoever asks while it is out waits on the same answer
    this.reading ??= this.read(probe).finally(() => {
      this.reading = null;
    });
    return this.reading.then(() => this.ended);
  }

  /** The same, for an answer somebody is waiting on. A read that takes too long is left to finish
   * behind the answer, which then says what was known: a daemon slow to say is not one to take
   * for dead. */
  async fresh(): Promise<boolean> {
    if (!this.ended) await Promise.race([this.check(), sleep(this.d.askMs ?? ASK_MS)]);
    return this.ended;
  }

  /** Read every minute from here on. `onEnded` is called once, when a read finds the session
   * ended, whoever asked for that read, and at once when one already has. */
  watch(onEnded: () => void): void {
    this.onEnded = onEnded;
    if (this.ended) this.tell();
    else this.arm();
  }

  /** the daemon is going down some other way: nothing to read for any more */
  stop(): void {
    this.stopped = true;
    this.disarm();
  }

  private async read(probe: AccountProbe): Promise<void> {
    try {
      if ((await probe()) !== false) return;
      await sleep(this.d.confirmMs ?? CONFIRM_MS);
      if ((await probe()) !== false) return;
    } catch (e) {
      log.warn("daemon", "could not read the login session", e);
      return;
    }
    this.ended = true;
    this.disarm();
    this.tell();
  }

  private tell(): void {
    const say = this.onEnded;
    this.onEnded = null;
    if (say && !this.stopped) say();
  }

  private arm(): void {
    if (this.stopped || this.ended || !this.d.probe) return;
    const set =
      this.d.setTimer ??
      ((fn, ms) => {
        // unref'd: the next read pending must not keep a shutdown, or a test, waiting
        const t = setTimeout(fn, ms);
        t.unref?.();
        return t;
      });
    this.timer = set(() => {
      this.timer = null;
      fireAndForget(
        "daemon",
        this.check().then(() => this.arm()),
        "login session read",
      );
    }, SESSION_EVERY_MS);
  }

  private disarm(): void {
    if (!this.timer) return;
    (this.d.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)))(this.timer);
    this.timer = null;
  }
}
