// When a terminal command is run again: the moment the files it stands on have changed and
// nothing is still writing them. A page reloads itself; a CLI or a TUI does not, so the daemon
// does it at the two edges where the tree is whole: an agent's turn ending, and a person's save
// from the editor. Mid-turn the tree is half written, and a run of it would show errors nobody
// needs to read.
//
// "Changed" is the working tree compared with the one the run was started on. Not a flag set by
// the writes Toyon sees: a formatter or a generator run from the agent's shell writes too, and a
// save of the same bytes changes nothing. And not the landing's fingerprint, which holds HEAD, so
// a turn that only commits would run everything again.

import { type ProcState, streamKey } from "@toyon/shared";
import type { Hub } from "../core/hub.ts";
import { fireAndForget, log } from "../core/log.ts";
import type { StateStore } from "../core/state.ts";
import { workingTree } from "../git/turn.ts";
import type { RuntimeRegistry } from "../runtime/registry.ts";

/** How long after a save the check waits, restarting on each one. The editor saves on its own
 * once typing rests, and a discard of several files is several saves: one run for the lot. */
export const RERUN_SAVE_MS = 400;

export interface RerunDeps {
  state: StateStore;
  hub: Hub;
  runtime: Pick<RuntimeRegistry, "rerunnable" | "rerun" | "agentFor">;
  /** the worktree's files as a tree object, null when unreadable; git when absent */
  tree?: (wtPath: string) => Promise<string | null>;
}

export class TerminalRerun {
  /** The tree each run stands on, by stream, with the pid that says which run. `asked` marks
   * one this service started: its tree is the one the check compared, held for the spawn that
   * follows. */
  private ranOn = new Map<string, { pid: number | undefined; tree: Promise<string | null>; asked?: true }>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private running = new Set<string>();
  private again = new Set<string>();

  constructor(private d: RerunDeps) {
    d.hub.on("proc", (id, p) => this.spawned(id, p));
    // every end but a question: the agent is still in the middle of something there, and the
    // answer brings the turn's real end
    d.hub.on("turnSettled", (id, turn) => {
      if (turn.end !== "asking") this.schedule(id, 0);
    });
    // a save under a working agent is one more write of a tree its turn's end will read whole
    d.hub.on("filesChanged", (id) => {
      if (d.runtime.agentFor(id)?.status !== "working") this.schedule(id, RERUN_SAVE_MS);
    });
    d.hub.on("gone", (wt) => this.forget(wt.id));
  }

  /** A terminal command's run began. One this service asked for stands on the tree its check
   * compared: the program reads its files after that, so a write that lands as it starts is
   * newer than the record and runs it again. Reading the tree here instead would fold such a
   * write into the record, and the run on screen would be older than Toyon believed. Any other
   * run (the first, a person's press) has only the files as they are now to go by. */
  private spawned(id: string, p: ProcState): void {
    if (p.view !== "terminal" || p.status !== "running" || p.pid === undefined) return;
    const key = streamKey(id, p.name);
    const was = this.ranOn.get(key);
    if (was?.pid === p.pid) return;
    if (was?.asked) this.ranOn.set(key, { pid: p.pid, tree: was.tree });
    else this.ranOn.set(key, { pid: p.pid, tree: this.read(id) });
  }

  private async read(id: string): Promise<string | null> {
    const wt = this.d.state.worktree(id);
    if (!wt) return null;
    try {
      return await (this.d.tree ?? workingTree)(wt.path);
    } catch (e) {
      log.warn(id, "could not read the tree a terminal command runs on", e);
      return null;
    }
  }

  schedule(id: string, delay: number): void {
    clearTimeout(this.timers.get(id));
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        fireAndForget(id, this.run(id), "terminal rerun");
      }, delay),
    );
  }

  /** one check at a time per worktree; a signal during one means one more after it */
  private async run(id: string): Promise<void> {
    if (this.running.has(id)) {
      this.again.add(id);
      return;
    }
    this.running.add(id);
    try {
      do {
        this.again.delete(id);
        await this.check(id);
      } while (this.again.has(id));
    } finally {
      this.running.delete(id);
    }
  }

  /** Run again every terminal command whose files moved since its run began. A worktree with
   * none to run again costs no git read. */
  async check(id: string): Promise<void> {
    const procs = this.d.runtime.rerunnable(id);
    if (procs.length === 0) return;
    const now = await this.read(id);
    if (now === null) return;
    for (const p of procs) {
      const key = streamKey(id, p.name);
      const was = await this.ranOn.get(key)?.tree;
      if (was === undefined || was === null) {
        // nothing to compare with (the read at its spawn failed): this tree is taken as the
        // one it stands on, and it is left alone
        this.ranOn.set(key, { pid: p.pid, tree: Promise.resolve(now) });
        continue;
      }
      if (was === now) continue;
      const did = this.d.runtime.rerun(id, p.name);
      if (did === "rerun") {
        this.ranOn.set(key, { pid: p.pid, tree: Promise.resolve(now), asked: true });
        log.info(id, `${p.name}: files changed, running it again`);
      } else if (did === "stale")
        log.info(id, `${p.name}: files changed under a command someone typed into; left running`);
    }
  }

  private forget(id: string): void {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    for (const key of this.ranOn.keys()) if (key.startsWith(`${id}/`)) this.ranOn.delete(key);
  }
}
