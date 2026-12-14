// Which worktrees run and which sleep. A worktree someone is looking at runs. One nobody has looked
// at for the window sleeps, and so does the least recently used one when the machine is short of
// memory. Waking is every edge that needs a worktree up: a tab showing it, a request reaching its
// preview, a finished turn on one you were reading, the daemon coming back. The registry does the
// stopping and starting; this decides when.

import { cloud } from "../core/cloud.ts";
import type { Hub } from "../core/hub.ts";
import { fireAndForget, log } from "../core/log.ts";
import type { StateStore } from "../core/state.ts";
import { type MemorySignal, memoryTight, sampleCosts } from "./memory.ts";
import type { RuntimeRegistry } from "./registry.ts";

export interface IdleDeps {
  runtime: Pick<
    RuntimeRegistry,
    "get" | "busy" | "agentFor" | "lapse" | "sleep" | "awake" | "awaitPreview" | "borrows"
  >;
  state: StateStore;
  hub: Hub;
  /** bring a worktree up: cold or asleep it comes back, up already nothing happens, unknown
   * nothing happens */
  wake: (id: string) => void;
  /** see that the repo has a spare being made or brought back; once per daemon run is enough */
  warmSpare: (repoId: string) => void;
  /** a row left a screen: what it held against the rows still on one (a forwarded preview port)
   * is theirs to take. Absent in tests */
  unshown?: () => void;
  /** how long an unviewed worktree runs before it sleeps; null never sleeps on the clock */
  sleepMs?: number | null;
  memory?: () => Promise<MemorySignal | null>;
  costs?: (pgids: number[]) => Promise<Map<number, number>>;
  /** the clock, for tests */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  setInterval?: (fn: () => void, ms: number) => void;
}

/** Two hours on a machine someone sits at: idle CPU is nothing and memory is what the pressure
 * check guards, so the clock is what empties the machine when you are away for the evening. Five
 * minutes on a cloud machine, where RAM is billed while it is awake. */
const LOCAL_SLEEP_MS = 2 * 60 * 60_000;
const CLOUD_SLEEP_MS = 5 * 60_000;

/** `TOYON_PROC_SLEEP_MS`: a number of milliseconds, or `off` for never on the clock */
export function sleepMsFrom(raw: string | undefined, inCloud: boolean): number | null {
  if (raw === "off") return null;
  const n = Number(raw);
  if (raw && Number.isFinite(n) && n > 0) return n;
  return inCloud ? CLOUD_SLEEP_MS : LOCAL_SLEEP_MS;
}
export const DEFAULT_SLEEP_MS = sleepMsFrom(process.env.TOYON_PROC_SLEEP_MS, cloud.enabled);

const PRESSURE_EVERY_MS = 15_000;
/** how many worktrees one check puts to sleep when one is behind what is being taken */
const HARD_PICKS = 3;
const COSTS_EVERY_MS = 60_000;
/** how long a queued wake waits for the one before it to answer on its port, so two dev servers
 * never boot against each other on the core the person is waiting on */
export const STAGGER_MS = 3_000;

interface Entry {
  /** the sockets whose tab shows this worktree */
  viewers: Set<unknown>;
  /** when it was last used: shown, requested, worked in, held, or released */
  activeAt: number;
  timer: unknown | null;
  /** resident memory of its procs at the last sample, KB; absent while asleep or unsampled */
  costKb?: number;
}

export class IdlePolicy {
  private entries = new Map<string, Entry>();
  /** which worktree each socket is showing */
  private viewing = new Map<unknown, string>();
  private queue: Array<{ key: string; run: () => Promise<void> }> = [];
  private draining = false;
  /** who is waiting for the queue to empty */
  private drained: Array<() => void> = [];
  private checking = false;
  /** the reading a run about to start waits on: memory short at the last check, which still had
   * a worktree to put to sleep for it */
  private freeing: MemorySignal | null = null;
  /** the runs waiting on it */
  private eases: Array<() => void> = [];
  /** what was put to sleep since memory last read as fine */
  private putDown = new Set<string>();
  private readonly sleepMs: number | null;
  private readonly now: () => number;

  constructor(private d: IdleDeps) {
    this.sleepMs = d.sleepMs === undefined ? DEFAULT_SLEEP_MS : d.sleepMs;
    this.now = d.now ?? Date.now;
    d.hub.on("previewRequest", (id) => this.touch(id));
    d.hub.on("forwardConnect", (id) => this.touch(id));
    // a turn starting or ending is activity either way: the clock starts over when it ends
    d.hub.on("agentStatus", (id) => this.stamp(id));
    d.hub.on("holdsChanged", (id) => this.stamp(id));
    // a background command ending or a wakeup firing is activity under an idle status: the turn
    // it prompts is moments away, so the clock starts over rather than sleeping the row under it
    d.hub.on("agentHolding", (id) => this.stamp(id));
    // the preview is up by the time the recap is read, on a worktree someone was reading
    d.hub.on("turnSettled", (id) => {
      if (this.recentlyViewed(id)) d.wake(id);
    });
    d.hub.on("proc", (id, p) => {
      if (p.status !== "starting" && p.status !== "preparing" && p.status !== "stopping") this.reconsider(id);
    });
    d.hub.on("worktreesChanged", () => this.reconsiderAll());
    const every =
      d.setInterval ??
      ((fn, ms) => {
        // unref'd: a check pending must not keep a shutdown, or a test, waiting
        setInterval(fn, ms).unref?.();
      });
    every(() => fireAndForget("idle", this.checkPressure(), "memory check"), PRESSURE_EVERY_MS);
    every(() => fireAndForget("idle", this.sampleCosts(), "cost sample"), COSTS_EVERY_MS);
  }

  /** the socket `key` now shows `id`, or nothing (hidden, or closed) */
  view(key: unknown, id: string | null): void {
    const prev = this.viewing.get(key) ?? null;
    if (prev === id) return;
    if (prev !== null) {
      this.viewing.delete(key);
      this.entry(prev).viewers.delete(key);
      // leaving is when its clock starts, and the last moment it was looked at
      this.record(prev);
      this.stamp(prev);
    }
    if (id === null) {
      this.d.unshown?.();
      return;
    }
    this.viewing.set(key, id);
    this.entry(id).viewers.add(key);
    const wt = this.record(id);
    this.stamp(id);
    this.d.wake(id);
    // what it borrows runs on main, so main comes up with it, at once: the page's first request
    // is what waits on main's api, and a forwarder holds it only so long
    if (wt && this.d.runtime.borrows(id)) {
      const main = this.mainOf(wt.repoId);
      if (main) this.d.wake(main.id);
    }
    // the repo's spare comes up behind it, so a first message never waits on one and the boot
    // the person is watching never shares its core with one they are not
    if (wt && wt.kind !== "spare") {
      this.enqueue(`spare:${wt.repoId}`, async () => {
        await this.d.runtime.awaitPreview(id, STAGGER_MS);
        this.d.warmSpare(wt.repoId);
        const spare = this.spareOf(wt.repoId);
        if (spare) this.d.wake(spare.id);
      });
    }
    // after the wake above, so the row just opened has had its turn first
    if (prev !== null) this.d.unshown?.();
  }

  /** the socket went away: whatever it showed is no longer shown by it */
  drop(key: unknown): void {
    this.view(key, null);
  }

  /** The daemon is going down: what tabs show right now is what comes back after the restart.
   * Without this a row watched all afternoon carries the stamp from when the tab landed on it. */
  shutdown(): void {
    this.recordViewed();
  }

  /** write `viewedAt` on the record; the persisted side of being looked at */
  private record(id: string) {
    const wt = this.d.state.worktree(id);
    if (!wt) return undefined;
    wt.viewedAt = this.now();
    this.d.state.save();
    return wt;
  }

  /** every worktree a tab shows, stamped now; one save for the lot */
  private recordViewed() {
    let changed = false;
    for (const id of new Set(this.viewing.values())) {
      const wt = this.d.state.worktree(id);
      if (!wt) continue;
      wt.viewedAt = this.now();
      changed = true;
    }
    if (changed) this.d.state.save();
  }

  /** something used the worktree without looking at it (a request to its preview) */
  touch(id: string): void {
    this.stamp(id);
  }

  /** After a restart, what was being looked at comes back on its own, one at a time, so the
   * machine looks the way it did before rather than every row costing a boot when opened. */
  boot(): void {
    const recent = this.d.state.worktrees
      .filter((w) => w.kind !== "spare" && this.recentlyViewed(w.id))
      .sort((a, b) => (b.viewedAt ?? 0) - (a.viewedAt ?? 0));
    for (const wt of recent) {
      this.enqueue(`boot:${wt.id}`, async () => {
        this.d.wake(wt.id);
        await this.d.runtime.awaitPreview(wt.id, STAGGER_MS);
      });
    }
  }

  /** shown by a tab within the sleep window (or two hours, when the clock is off) */
  recentlyViewed(id: string): boolean {
    const wt = this.d.state.worktree(id);
    return !!wt && this.now() - (wt.viewedAt ?? 0) < (this.sleepMs ?? LOCAL_SLEEP_MS);
  }

  /** whether a tab shows this very row: a spare counts only when it is the one on screen */
  isShown(id: string): boolean {
    return this.shownBy(id) > 0;
  }

  /** how many tabs show this very row */
  shownBy(id: string): number {
    return this.entries.get(id)?.viewers.size ?? 0;
  }

  /** whether any tab shows it; a spare is shown whenever one of its repo's worktrees is */
  isViewed(id: string): boolean {
    if ((this.entries.get(id)?.viewers.size ?? 0) > 0) return true;
    const wt = this.d.state.worktree(id);
    // a spare is shown when any sibling is; main is shown when any sibling reaching its shared
    // tier is, since that sibling's page is main's api on screen
    if (wt?.kind === "spare") {
      return this.d.state.worktrees.some(
        (w) => w.repoId === wt.repoId && (this.entries.get(w.id)?.viewers.size ?? 0) > 0,
      );
    }
    if (wt?.kind === "main") {
      return this.borrowersOf(wt.repoId).some((w) => (this.entries.get(w.id)?.viewers.size ?? 0) > 0);
    }
    return false;
  }

  /** the repo's worktrees that reach main's shared tier rather than running their own */
  private borrowersOf(repoId: string) {
    return this.d.state.worktrees.filter(
      (w) => w.repoId === repoId && w.kind !== "main" && this.d.runtime.borrows(w.id),
    );
  }

  private mainOf(repoId: string) {
    return this.d.state.worktrees.find((w) => w.repoId === repoId && w.kind === "main");
  }

  /** each awake worktree's resident memory at the last sample, KB */
  costs(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [id, e] of this.entries) if (e.costKb !== undefined) out[id] = e.costKb;
    return out;
  }

  /** When memory is short, the idle worktrees unused for longest sleep. One per check, since the
   * next check sees the memory it freed before deciding whether another follows; three when the
   * signal is hard or a run is waiting on the memory, where a preview a check is behind what is
   * being taken or asked for. One check at a time: a read that outlasts the interval on a machine
   * that is paging would pick the same rows twice. */
  async checkPressure(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const signal = await (this.d.memory ?? memoryTight)();
      // A copy put down at the last check whose commands have not gone yet (one with a long
      // `stopTimeout` is still saving its state) has not given its memory back: that memory is
      // still to come, and picking the next copy now would put two down for the price of one.
      const going = !!signal?.tight && [...this.putDown].some((id) => this.d.runtime.get(id)?.procs?.dying());
      const picks =
        signal?.tight && !going
          ? this.d.state.worktrees
              .filter((w) => this.candidate(w.id) && this.awakeProcs(w.id))
              .sort((a, b) => this.entry(a.id).activeAt - this.entry(b.id).activeAt)
              .slice(0, signal.hard || this.eases.length > 0 ? HARD_PICKS : 1)
          : [];
      if (!signal?.tight) this.putDown.clear();
      // A run waits only while a sleep is still to come: once memory has eased, or nothing is
      // left to put down for it, the wait frees nothing. A row that came back up and is picked
      // again is not memory still to come, or a page that polls a sleeping preview would hold a
      // commit for as long as it polled.
      if (signal && (going || picks.some((p) => !this.putDown.has(p.id)))) this.freeing = signal;
      else {
        this.freeing = null;
        this.letGo();
      }
      for (const pick of picks) {
        // the numbers go to the log; the person reads the one reason that is theirs to act on
        log.info("idle", `${signal?.why}; ${pick.id} is the least recently used`);
        this.putDown.add(pick.id);
        this.sleep(pick.id, "short of memory");
      }
    } catch (e) {
      // no check, no answer: nothing waits on a reading that is not coming
      this.freeing = null;
      this.letGo();
      throw e;
    } finally {
      this.checking = false;
    }
  }

  /** The reading in words while a run about to start should wait: memory is short and the check
   * is still putting worktrees to sleep for it. Null once it has eased or nothing is left to
   * sleep, and on a machine that gives no reading. */
  short(): string | null {
    return this.freeing?.why ?? null;
  }

  /** resolves at the check that lets a waiting run go, at once when nothing is being waited on */
  eased(): Promise<void> {
    if (!this.freeing) return Promise.resolve();
    return new Promise((r) => this.eases.push(r));
  }

  private letGo(): void {
    for (const go of this.eases.splice(0)) go();
  }

  /** what each awake worktree holds, for /health; never a reason to sleep one. The same minute
   * tick refreshes the stamp on what is being looked at, so a daemon that dies without a
   * shutdown (a crash, a kill) still knows what to bring back. */
  async sampleCosts(): Promise<void> {
    this.recordViewed();
    const awake = this.d.runtime.awake();
    const pgids = awake.flatMap((a) => a.pgids);
    if (pgids.length === 0) return;
    const rss = await (this.d.costs ?? sampleCosts)(pgids);
    for (const a of awake) this.entry(a.id).costKb = a.pgids.reduce((sum, g) => sum + (rss.get(g) ?? 0), 0);
  }

  private entry(id: string): Entry {
    let e = this.entries.get(id);
    if (!e) {
      e = { viewers: new Set(), activeAt: this.now(), timer: null };
      this.entries.set(id, e);
    }
    return e;
  }

  private spareOf(repoId: string) {
    return this.d.state.worktrees.find((w) => w.repoId === repoId && w.kind === "spare");
  }

  /** activity on a worktree: its clock starts over, and so do its repo's spare's and, when it
   * reaches main's shared tier, main's */
  private stamp(id: string): void {
    this.entry(id).activeAt = this.now();
    this.reconsider(id);
    const wt = this.d.state.worktree(id);
    if (!wt || wt.kind === "spare") return;
    const spare = this.spareOf(wt.repoId);
    if (spare) {
      this.entry(spare.id).activeAt = this.now();
      this.reconsider(spare.id);
    }
    const main = wt.kind !== "main" && this.d.runtime.borrows(id) ? this.mainOf(wt.repoId) : undefined;
    if (main) {
      this.entry(main.id).activeAt = this.now();
      this.reconsider(main.id);
    }
  }

  /** everything but the clock: nobody looking, nothing running or queued, and something to take
   * down: procs up and settled, or a card open for a person. A card is a state the shell brings
   * back, not work, so a row carrying one sleeps like an idle one, and a row whose servers were
   * already evicted still has the card to close. */
  private candidate(id: string): boolean {
    const wt = this.d.state.worktree(id);
    if (!wt || this.isViewed(id) || this.busy(id)) return false;
    const card = this.d.runtime.agentFor(id)?.status === "waiting";
    const procs = this.d.runtime.get(id)?.procs;
    if (!procs || procs.asleep) return card;
    const states = procs.states();
    if (states.length === 0 && !card) return false;
    // on its way up (its last run still stopping ahead of the spawn counts), or its own setup
    // still running ahead of it: not a row to put down
    if (states.some((s) => s.status === "starting" || s.status === "preparing" || s.status === "stopping"))
      return false;
    // a spare rests with its repo: a sibling mid-turn may claim it any moment
    if (wt.kind === "spare") {
      return !this.d.state.worktrees.some((w) => w.repoId === wt.repoId && w.id !== id && this.busy(w.id));
    }
    // main's shared tier is what its awake borrowers' pages call: put to sleep under them, the
    // next request wakes it, and the pressure check would pick it again
    if (wt.kind === "main") {
      return !this.borrowersOf(wt.repoId).some((w) => {
        const p = this.d.runtime.get(w.id)?.procs;
        return p && !p.asleep;
      });
    }
    return true;
  }

  private busy(id: string): boolean {
    return this.d.runtime.busy(id);
  }

  /** whether the row has servers up to free: what the pressure check is for */
  private awakeProcs(id: string): boolean {
    const procs = this.d.runtime.get(id)?.procs;
    return !!procs && !procs.asleep;
  }

  private reconsider(id: string): void {
    if (!this.candidate(id)) {
      this.disarm(id);
      return;
    }
    if (this.sleepMs === null) return;
    this.arm(id, Math.max(0, this.entry(id).activeAt + this.sleepMs - this.now()));
  }

  private reconsiderAll(): void {
    for (const id of this.entries.keys()) {
      if (this.d.state.worktree(id)) continue;
      this.disarm(id);
      this.entries.delete(id);
    }
    for (const wt of this.d.state.worktrees) this.reconsider(wt.id);
  }

  private arm(id: string, ms: number): void {
    this.disarm(id);
    const set =
      this.d.setTimer ??
      ((fn, delay) => {
        const t = setTimeout(fn, delay);
        t.unref?.();
        return t;
      });
    this.entry(id).timer = set(() => this.fire(id), ms);
  }

  private disarm(id: string): void {
    const e = this.entries.get(id);
    if (!e?.timer) return;
    (this.d.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)))(e.timer);
    e.timer = null;
  }

  private fire(id: string): void {
    const e = this.entry(id);
    e.timer = null;
    if (this.sleepMs === null || !this.candidate(id)) return;
    const idle = this.now() - e.activeAt;
    if (idle < this.sleepMs) {
      this.arm(id, this.sleepMs - idle);
      return;
    }
    // A card nobody answered for the window lapses with the row: the person is stuck on it or done
    // with the row, and the question is back in the box when they open it again. The clock alone
    // does this, never short memory or a port taken: a question asked a minute ago is not what
    // opening another row should drop. The card first: closing it turns the agent idle, which
    // stamps the clock and arms it again, and the sleep right after takes that timer down.
    fireAndForget(id, this.d.runtime.lapse(id, `nobody answered for ${humanMs(this.sleepMs)}`), "lapse");
    this.sleep(id, `nobody looked for ${humanMs(this.sleepMs)}`);
  }

  /** `why` is for the person: it goes on the procs, where the boot line reads it */
  private sleep(id: string, why: string): void {
    this.disarm(id);
    this.entry(id).costKb = undefined;
    fireAndForget(id, this.d.runtime.sleep(id, why), "sleep");
  }

  /** wakes run one after another; a key already queued is not queued again */
  private enqueue(key: string, run: () => Promise<void>): void {
    if (this.queue.some((q) => q.key === key)) return;
    this.queue.push({ key, run });
    if (!this.draining) fireAndForget("idle", this.drain(), "wake queue");
  }

  private async drain(): Promise<void> {
    this.draining = true;
    try {
      for (let next = this.queue.shift(); next; next = this.queue.shift()) await next.run();
    } finally {
      this.draining = false;
      for (const r of this.drained.splice(0)) r();
    }
  }

  /** resolves once nothing is queued to wake: a build that would otherwise run beside the
   * previews a restart is bringing back waits for them, since those are what was asked for */
  settled(): Promise<void> {
    if (!this.draining) return Promise.resolve();
    return new Promise((r) => this.drained.push(r));
  }
}

/** a window as a person reads it: "2 h", "5 min", "15 s" */
export function humanMs(ms: number): string {
  if (ms >= 60 * 60_000 && ms % (60 * 60_000) === 0) return `${ms / (60 * 60_000)} h`;
  if (ms >= 60_000) return `${Math.round(ms / 60_000)} min`;
  return `${Math.round(ms / 1000)} s`;
}
