// Typed, synchronous event hub. Services emit what happened; the WebSocket layer decides what to
// push to which client. Synchronous on purpose: an AcpSession emit runs the hub and then git
// status inline today, and changing that backpressure is a later job, not this file's.

import type {
  AgentCommand,
  AgentEvent,
  AgentStatus,
  AttachmentInput,
  LandMark,
  LastTurn,
  ModelChoice,
  PressAsk,
  ProcState,
  QueuedMessage,
  ShotAsk,
  ToolOutput,
  WorktreeInfo,
} from "@toyon/shared";
import type { OptionCategory } from "../agent/acp/options.ts";
import type { OpenedOutside } from "../files/open.ts";
import type { TabPick } from "../preview/tabs.ts";
import { log } from "./log.ts";

/** Which tabs an ask for a picture of the person's preview goes to: the ones `showing` the row,
 * whose page is the one the person has in front of them, or the `others`, which draw it unseen. */
export type ShotAudience = "showing" | "others";

export interface HubEvents {
  proc: (worktreeId: string, proc: ProcState) => void;
  /** one line of a proc's output; `retract` is how many of its last lines this one redraws over */
  log: (worktreeId: string, proc: string, line: string, retract?: number) => void;
  agent: (worktreeId: string, seq: number, event: AgentEvent) => void;
  /** what a command the agent is running printed, for the tabs watching: on no transcript */
  toolOutput: (worktreeId: string, output: ToolOutput) => void;
  agentStatus: (worktreeId: string, status: AgentStatus) => void;
  /** a row held open past the turn (a command in the background, a wakeup booked) opened or
   * closed: the rows carry the count, and nothing else moves, so only the rows frame listens */
  agentHolding: (worktreeId: string) => void;
  /** the agent stopped (finished, was stopped, failed, or is blocked asking) and the record says how */
  turnSettled: (worktreeId: string, turn: LastTurn) => void;
  /** the repo's check exited 0 in the worktree: what the tree built to pass it is worth keeping */
  checkPassed: (worktreeId: string) => void;
  /** the repo's check failed on its own exit, after a turn or a press: the agent's work is what
   * it judged, so the failure is the agent's to fix. `run` is the check as its row holds it: the
   * row, the command and what it printed. */
  checkFailed: (worktreeId: string, run: { toolId: string; command: string; text: string }) => void;
  /** a file moved in the worktree under a turn while the repo's check was still running there:
   * the check is reading a tree that is no longer the one it was started for */
  treeLeftCheck: (worktreeId: string) => void;
  /** Toyon sent the worktree's agent a turn to fix a failure (a conflict, a hook, the check): the
   * turn is there to change the tree, so what was decided about the tree as it stands is over */
  fixAsked: (worktreeId: string) => void;
  /** a commit-msg hook refused a landing's message, with the end of what it said: the message is
   * owed again, written to answer it */
  messageRefused: (worktreeId: string, said: string) => void;
  queue: (worktreeId: string, items: QueuedMessage[]) => void;
  /** the worktree's agent advertised a new slash-command list */
  agentCommands: (worktreeId: string, commands: AgentCommand[]) => void;
  /** raw output from one of the worktree's streams (its shell or a proc), escapes included */
  termData: (worktreeId: string, stream: string, data: string) => void;
  termExit: (worktreeId: string, stream: string, exitCode: number) => void;
  /** an http request reached the worktree's preview: someone, or something, is using it */
  previewRequest: (worktreeId: string) => void;
  /** a connection reached the forwarder in front of one of the worktree's procs: its page, or a
   * shell, is using that proc, which is the same sign of use a preview request is */
  forwardConnect: (worktreeId: string, proc: string) => void;
  /** outstanding work on the worktree (a turn, a command) started or finished; `count` is what is left */
  holdsChanged: (worktreeId: string, count: number) => void;
  /** the worktree list or any per-worktree status changed */
  worktreesChanged: () => void;
  /** the repo's default branch moved, or a recount was asked for: badges + git-status need refreshing */
  repoTick: (repoId: string) => void;
  /** a repo's config or setup state changed (confirmed, or a settings file edited) */
  reposChanged: () => void;
  /** toyon's own checkout moved under the running daemon, or its `afterLand` started or stopped */
  selfChanged: () => void;
  /** the installed version moved against the running one, or a requested restart's wait changed */
  updateChanged: () => void;
  /** an npx start's offer of a global install was pressed, finished, failed or turned down */
  globalInstallChanged: () => void;
  /** a clone started, moved, finished or failed */
  pendingChanged: () => void;
  themesChanged: () => void;
  /** git's name and email were set from a shell, outside the making of a project */
  gitIdentityChanged: () => void;
  /** a GitHub sign-in moved a step, finished, failed or was taken back, or gh answered who is
   * signed in differently */
  githubChanged: () => void;
  /** the default agent (or the registry) changed */
  agentsChanged: () => void;
  /** an agent listed its choices in a category (a worktree's session opening, or a check's
   * throwaway one); `runs` is the value a fresh session that asked for nothing reported, when it
   * was one. The worktree service caches the list and keeps the records level with it. */
  optionsLearned: (agentId: string, category: OptionCategory, choices: ModelChoice[], runs?: string) => void;
  /** the keep-awake switch in settings was flipped */
  keepAwakeChanged: () => void;
  /** the public name was set or cleared while running: `toyon remote`, or the card's "turn on" */
  remoteChanged: () => void;
  /** the machines this daemon was handed changed: a deploy from this box, or a forget */
  machinesChanged: () => void;
  /** the devices asking to be let in changed: one knocked, or one was answered or gave up */
  knocksChanged: () => void;
  /** whether Tailscale here could hold a name changed: signed in, HTTPS turned on, and so on */
  tailscaleChanged: () => void;
  /** the order of a repo's most used preview pages changed */
  visitsChanged: (repoId: string) => void;
  /** a worktree's page badges moved: a page was opened, or left */
  pagesChanged: (worktreeId: string) => void;
  /** a worktree was archived or removed, with its record as it stood and whether it went to the
   * archive: whoever waited on its landing hears from the handoff service that it is not coming */
  gone: (wt: WorktreeInfo, archived: boolean) => void;
  /** a worktree of this repo was archived, restored, or deleted from the archive */
  archiveChanged: (repoId: string) => void;
  /** a composer box's unsent text changed; `clientId` is the tab that wrote it, when one did */
  draftChanged: (boxId: string, text: string, clientId?: string) => void;
  /** what is attached and unsent in a composer box changed; `clientId` as on draftChanged */
  attachmentsChanged: (boxId: string, items: AttachmentInput[], clientId?: string) => void;
  /** the editor saved or discarded a file: every tab's changes list, and any editor open on it, re-reads */
  filesChanged: (worktreeId: string) => void;
  /** the worktree's tree-state record moved to a new version (worktrees/treeState.ts): whoever is
   * subscribed gets the frame, read off the record */
  treeChanged: (worktreeId: string) => void;
  /** a file, or a git URL to clone, was opened from outside the shell (the Dock icon, `toyon
   * <file>`, `toyon <url>`): a shell should show it */
  opened: (opened: OpenedOutside) => void;
  /** an agent asked for a picture of the person's own preview: the tabs showing that row are
   * asked to draw it, or the other tabs that are open (preview/shot.ts). Whoever sends the ask
   * says how many tabs it went to through `sent`, before returning. */
  shotAsk: (worktreeId: string, ask: ShotAsk, to: ShotAudience, sent: (tabs: number) => void) => void;
  /** an agent asked for a picture of its own page of the preview: one tab is asked, picked as
   * `pick` says (preview/tabs.ts), since each tab asked would put a page up. Whoever sends the
   * ask says which tab it went to through `sent`, before returning, by that tab's socket; null
   * when no tab is left to ask. */
  pageShotAsk: (worktreeId: string, ask: ShotAsk, pick: TabPick, sent: (tab: object | null) => void) => void;
  /** an agent asked for a press on its own page: the one tab that holds the page is asked
   * (preview/press.ts), with `sent` as above. */
  pressAsk: (worktreeId: string, ask: PressAsk, pick: TabPick, sent: (tab: object | null) => void) => void;
  /** a path from outside was refused, in the words the person should read: the Dock icon has no
   * screen of its own, so a shell says it */
  openRefused: (message: string) => void;
  /** something the daemon ran on a worktree's behalf, unasked, stopped: `message` is read as a
   * daemon error on that worktree, where a failure nobody requested would otherwise sit in a log */
  failed: (worktreeId: string, message: string) => void;
  /** the worktree's work is on its project's main: a land here, or its pull request merged. A
   * worktree another one handed work to tells that one here, so the two services need not know
   * each other. `mark` is the landing as the op wrote it, for the word on what landed; absent
   * when the op kept none. */
  landed: (worktreeId: string, mark?: LandMark) => void;
  /** a read found the worktree's work on the base while its PR is on no landing yet, and could
   * not tell from git that the PR merged: GitHub is asked now, not when the poll comes round */
  prDue: (worktreeId: string) => void;
  /** the person answered a pieces list through the plan card it sat beside: approved with the
   * plan, or sent back with it. The session raises it; the handoff service acts, so the two need
   * not know each other. */
  handoffDecided: (worktreeId: string, id: string, approved: boolean) => void;
  /** a plan card went up with no pieces list handed over beside it: the handoff service may read
   * one off the plan on the quick model, for an agent that does not know the tool */
  planUnsplit: (worktreeId: string, markdown: string, planPath: string) => void;
}

type Listener<K extends keyof HubEvents> = HubEvents[K];

export class Hub {
  private listeners = new Map<keyof HubEvents, Set<(...args: never[]) => void>>();

  on<K extends keyof HubEvents>(event: K, fn: Listener<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(fn as (...args: never[]) => void);
    return () => set?.delete(fn as (...args: never[]) => void);
  }

  emit<K extends keyof HubEvents>(event: K, ...args: Parameters<Listener<K>>): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of set) {
      try {
        const r = (fn as (...a: Parameters<Listener<K>>) => unknown)(...args);
        if (r instanceof Promise) r.catch((e) => log.error("hub", `async listener for ${String(event)} rejected`, e));
      } catch (e) {
        // one broken subscriber must not stop the others (or the emitter)
        log.error("hub", `listener for ${String(event)} threw`, e);
      }
    }
  }
}
