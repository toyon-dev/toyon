import {
  addressedByPort,
  type ChordId,
  chordLabel,
  isLead,
  isLoopbackHost,
  isOwned,
  PAGE_ERROR_MAX_CHARS,
  type ProcState,
  type ProcStatus,
  previewOrigin,
  type RemoteView,
  type RepoInfo,
  type ShipOp,
  type WorktreeStatus,
} from "@toyon/shared";
import { inMacApp } from "../app/macApp.ts";
import { hhmm } from "./chips/baseNote.ts";

/** Preview iframes hit the worktree's proxy. Locally that is always loopback (the daemon binds
 * 127.0.0.1); under a public name it is where the front puts previews, so follow the page's
 * origin.
 *
 * The host matters as much as the port. "Same site" is scheme + registrable domain and ignores
 * the port, so a preview served from `<id>.toyon.localhost` lands on the shell's own site and its
 * cookies stop counting as third-party. That is what makes cookie login work inside the iframe:
 * Safari blocks third-party cookies unconditionally, and Chrome does whenever the setting is on.
 * The per-worktree label earns its keep too, because cookies ignore the port: one shared host
 * would mean one shared jar, and two worktrees running the same app would stomp each other's
 * session.
 *
 * Only a shell already served from a *.localhost name can do this. From bare `localhost`,
 * `<id>.localhost` is its own registrable domain and would be cross-site anyway, so stay on
 * loopback there rather than pretend.
 *
 * A shell served from the public name (hello's `remote`) came through a TLS front, and the daemon
 * says where previews live under it. Routed by name, every preview rides the front's one port
 * under its own label: same site as the shell again, for the same reasons. On their own ports the
 * front holds no wildcard certificate: still same site, but one cookie jar for every worktree.
 *
 * `host` is the daemon's, not the page's: a shell that lists several machines frames another
 * machine's previews under that machine's name, and a name that is not loopback is reached over
 * https, since the daemon itself never listens off loopback.
 *
 * A row's preview answers on two ports. `own` is its proxy on the daemon's machine, which a shell
 * on that machine frames. `front` is the one a front forwards, where it addresses previews by
 * port: there are a few, a row holds one only some of the time, and a shell under the public name
 * can frame no other. Null when that shell's row holds none. */
export function previewUrl(
  worktreeId: string,
  ports: { own: number; front?: number },
  remote: RemoteView | null,
  host: string,
): string | null {
  if (remote !== null && host === remote.host) {
    const port = addressedByPort(remote.previews) ? ports.front : ports.own;
    return port === undefined ? null : `${previewOrigin(remote.previews, worktreeId, port)}/`;
  }
  if (host.endsWith(".localhost")) return `http://w${worktreeId}.${host}:${ports.own}/`;
  // a loopback proxy speaks plain http; `localhost` is read as the address so the frame and the
  // page agree on a name whatever the resolver says
  if (isLoopbackHost(host)) return `http://${host === "localhost" ? "127.0.0.1" : host}:${ports.own}/`;
  return `https://${host}:${ports.front ?? ports.own}/`;
}

/** the two ports a row's preview answers on, as `previewUrl` takes them */
export const previewPorts = (row: { worktree: { proxyPort: number }; frontPort?: number }) => ({
  own: row.worktree.proxyPort,
  front: row.frontPort,
});

/** fiber lineNumbers may be preamble-shifted (daemon derives the offset per file) */
export function shiftRanges(cr: { ranges: Array<[number, number]>; offset: number }): Array<[number, number]> {
  return cr.ranges.map(([a, b]) => [a + cr.offset, b + cr.offset]);
}

/** a source path as the user thinks of it: relative to the worktree, else from `src/` */
export function relFile(file: string, worktreePath?: string): string {
  if (worktreePath && file.startsWith(`${worktreePath}/`)) return file.slice(worktreePath.length + 1);
  const i = file.lastIndexOf("/src/");
  return i >= 0 ? file.slice(i + 1) : file;
}

/** What the page threw, as one line for the daemon: the message, and where in the source when the
 * browser said. The source is the module's address, and a dev server stamps a hot-swapped module's
 * address with the time of the swap, so the query and hash go: the same throw on the next swap has
 * to read the same, or every swap of a broken file is a fresh error. */
export function pageErrorText(d: { message: string; source?: string; line?: number }): string {
  const source = d.source?.replace(/[?#].*$/, "");
  const where = source ? ` (${relFile(source)}:${d.line ?? "?"})` : "";
  return `${d.message}${where}`.slice(0, PAGE_ERROR_MAX_CHARS);
}

/** a dock's width as dragged: never under the row's floor (--dock-min in app.css, the same 170),
 * never over half the window */
export function clampW(n: number, fallback: number): number {
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.max(n, 170), Math.floor(window.innerWidth * 0.5));
}

/** the rail dot: what the worktree is doing right now */
export type DotState =
  | "waiting"
  | "working"
  | "background"
  | "failed"
  | "landed"
  | "crashed"
  | "running"
  | "starting"
  | "preparing"
  | "asleep"
  | "idle";

/** proc states with a process behind them: up, coming up (its own setup counts, and so does a
 * last run still stopping ahead of the next), or up and broken */
const UP: ReadonlySet<ProcStatus> = new Set(["running", "starting", "stopping", "preparing", "crashed", "unreachable"]);

/** a terminal command's run that has ended: nothing runs, and the worktree is as awake as it gets */
const ended = (p: ProcState) => p.view === "terminal" && p.status === "stopped";

export function dotClass(w: WorktreeStatus): DotState {
  // a worktree that needs you outranks one that is merely busy
  if (w.agent === "waiting") return "waiting";
  if (w.agent === "working") return "working";
  // The two colours that come from a record rather than a process, failed and landed, hold only
  // while something runs under the row. The dots say what a row is doing, and a row the idle
  // clock put to sleep is doing nothing, like any quiet row, until opening it brings its servers
  // back; the tip and the row's line still say how the last turn ended. Old and not running is
  // quiet, whatever happened there, and a person comes back to it when they want to.
  // A terminal command that ran to its end leaves the row as up as one still running: its output
  // is on screen and the next change runs it again.
  const up = w.procs.some((p) => UP.has(p.status) || ended(p));
  // a turn that stopped on an error needs a person until the next one starts. The record outlives
  // the process and the daemon, which only the status does not; without it a server still running
  // underneath paints the row green, the colour of work going fine.
  if (up && (w.agent === "error" || w.worktree?.lastTurn?.end === "failed")) return "failed";
  // the turn is over and the agent idle, and something it started is still going under it: a
  // command sent to the background, a wakeup booked. Not working: a message sent now starts a
  // turn as usual, and the stop is the row's own. Not idle either: the worktree is not done.
  if (w.background) return "background";
  // edits since the land are work again: the daemon's mark reads commits only, and a landed dot
  // over uncommitted files read as finished
  if (up && w.worktree?.landed && !w.dirty) return "landed";
  // unreachable wears the crashed colour: alive, but nothing to show, and it needs a person
  if (w.procs.some((p) => p.status === "crashed" || p.status === "unreachable")) return "crashed";
  if (w.procs.some((p) => p.status === "running")) return "running";
  // a restart whose last run has not gone yet is on its way like one that has spawned
  if (w.procs.some((p) => p.status === "starting" || p.status === "stopping")) return "starting";
  // its own setup is running ahead of the spawn: on its way, a step further back than starting
  if (w.procs.some((p) => p.status === "preparing")) return "preparing";
  // stopped by toyon because nobody was looking; it comes back when someone does
  if (w.procs.some((p) => p.status === "asleep")) return "asleep";
  return "idle";
}

const DOT_LABEL: Record<DotState, string> = {
  waiting: "Waiting for you",
  working: "Agent working",
  background: "Running in the background",
  failed: "Agent failed",
  landed: "Landed",
  crashed: "Crashed",
  running: "Running",
  starting: "Starting",
  preparing: "Setting up",
  asleep: "Asleep",
  idle: "Idle",
};

/** the dot in words, for the row's tooltip. An idle dot on a repo that has no confirmed config is
 * the one state the colour cannot explain: nothing runs there because nothing was told to. */
export function stateLabel(w: WorktreeStatus, needsSetup = false): string {
  const d = dotClass(w);
  if (d === "idle" && needsSetup) return "Not set up";
  // a wakeup booked is the one background state with a time to give: when the agent is back
  if (d === "background" && w.wakes) return `Wakes ${hhmm(w.wakes)}`;
  return DOT_LABEL[d];
}

/** a proc's status in words, for its tab's tip: the same words the rail's dot uses where the two
 * share a state, and its own for the two states only a proc has */
const PROC_LABEL: Record<ProcStatus, string> = {
  preparing: "Setting up",
  starting: "Starting",
  stopping: "Stopping",
  running: "Running",
  unreachable: "Not answering",
  crashed: "Crashed",
  stopped: "Stopped",
  asleep: "Asleep",
};

export function procLabel(status: ProcStatus): string {
  return PROC_LABEL[status];
}

/** A terminal command's state in a word or two, for the bar over it, its palette row and the boot
 * pane. It has no port to name, and an exit is its result: the code is said plainly, whatever it
 * is, and only a start that failed reads as a failure. */
export function runWord(p: ProcState): string {
  switch (p.status) {
    case "preparing":
      return "setting up";
    case "crashed":
      return "could not start";
    case "asleep":
      return "asleep";
    case "stopping":
      return "stopping";
    case "stopped":
      return p.exitCode == null ? "stopped" : `exited ${p.exitCode}`;
    default:
      return "running";
  }
}

/** the dot states a git op may stand in for: the row is idle, or something runs under it that
 * neither needs a person nor is the agent's turn. The op takes the background dot, which says
 * the same of a row: not mid-turn, something going on underneath, over on its own. */
const SHIP_OVER: ReadonlySet<DotState> = new Set([
  "idle",
  "asleep",
  "running",
  "starting",
  "preparing",
  "background",
  "landed",
]);

/** the git op a row is showing in its dot's slot, when one is out: the op was started from this
 * row, and the control that started it may be off screen. A dot that needs a person (waiting,
 * crashed, a failed turn) or says a turn is in flight (working) keeps the slot and the
 * word: a person being needed outranks a git op that finishes on its own, and the op's dot over a
 * working row said the agent was idle. The composer's line still says the op is out there. Every
 * reader of the row's state asks this first, so the tip and the line under the name say what the
 * slot shows and never restate the dot the op's replaced. */
export function shipShown(w: WorktreeStatus, op: ShipOp | undefined): ShipOp | null {
  return op && SHIP_OVER.has(dotClass(w)) ? op : null;
}

/** the op in words, the verb its own button showed in the present tense */
const SHIP_LABEL: Record<ShipOp, string> = {
  land: "Landing",
  commit: "Committing",
  "sync-main": "Syncing with main",
  "pull-main": "Pulling",
};

export function shipLabel(op: ShipOp): string {
  return SHIP_LABEL[op];
}

/** The dot the row's slot shows: the background dot while a git op stands in (shipShown), else
 * what the worktree is doing. One reading for the rail's row and for every mark that restates it
 * (the `@` menu, a mention in the transcript, a chip), so a row landing is purple in all of them. */
export function shownDot(w: WorktreeStatus, op: ShipOp | null | undefined): DotState {
  return shipShown(w, op ?? undefined) ? "background" : dotClass(w);
}

/** the slot's dot in words: the op's verb while it stands in, else the state */
export function shownLabel(w: WorktreeStatus, op: ShipOp | null | undefined, needsSetup = false): string {
  const shown = shipShown(w, op ?? undefined);
  return shown ? shipLabel(shown) : stateLabel(w, needsSetup);
}

/** what the composer's terminal badge says. "crashed" and "unreachable" count as trouble:
 * "stopped" is a clean exit or one you killed in the proc's own tab, and "starting" resolves on
 * its own (or turns into unreachable, which is when it becomes trouble). */
export interface ProcTrouble {
  /** the crashed or unreachable procs, in config order */
  dead: ProcState[];
  /** tooltip: what is wrong and what a click does */
  tip: string;
  /** the tab a click should land on */
  stream: string;
}

export function procTrouble(procs: ProcState[]): ProcTrouble | null {
  const dead = procs.filter((p) => p.status === "crashed" || p.status === "unreachable");
  const first = dead[0];
  if (!first) return null;
  const what = dead
    .map((p) =>
      p.status === "unreachable" ? `${p.name} never answered on :${p.port}` : `${p.name} crashed on :${p.port}`,
    )
    .join(", ");
  return { dead, tip: `${what} · click to open its tab`, stream: first.name };
}

/** a changed file split for display: the name leads, the directory trails it dimmed. The name is
 * what you scan a list of changes for, and putting it first also means the part that overflows a
 * narrow dock is the part you can afford to lose. */
export function splitPath(path: string): { name: string; dir: string } {
  const i = path.lastIndexOf("/");
  return i < 0 ? { name: path, dir: "" } : { name: path.slice(i + 1), dir: path.slice(0, i) };
}

/** file2 before file10, and case no reason to separate two names: how a list of paths is ordered
 * wherever one is shown */
export const naturalCompare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;

/** the folders a path sits in, outermost first: "a/b/c.ts" is in "a" and "a/b" */
export function ancestors(path: string): string[] {
  const out: string[] = [];
  for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1)) out.push(path.slice(0, i));
  return out;
}

/** every folder a list of paths implies, sorted. The files tab and the composer's `@` menu read it
 * from the same file list, so they agree on which folders exist. */
export function folderList(paths: readonly string[]): string[] {
  const set = new Set<string>();
  for (const p of paths) for (const a of ancestors(p)) set.add(a);
  return [...set].sort(naturalCompare);
}

export function xyClass(xy: string): string {
  if (xy.includes("A") || xy === "??") return "added";
  if (xy.includes("D")) return "deleted";
  return "";
}

/** Porcelain XY → one letter. The tool commits with `add -A`, so staged vs unstaged is not a
 * distinction the user can act on, and untracked is just "new". */
export function xyLetter(xy: string): string {
  if (xy === "??") return "A";
  if (xy === "UU" || xy === "AA" || xy === "DD" || xy.includes("U")) return "C";
  const code = xy.trim()[0] ?? "";
  return code === "T" ? "M" : code || "·";
}

// Firefox owns ⌘⇧P (new private window) before the page sees it; both chords work everywhere
// else, so advertise the one that will actually fire in this browser. The reverse for ⌘N: only
// the Mac app hands it to the page (browser tabs, Safari and Firefox take it as new window), so
// only there is it advertised over ⌘K.
const IS_FIREFOX = /Firefox\//.test(navigator.userAgent);

/** A page a browser gave a window of its own: the shell on a phone's home screen, or one
 * installed from a desktop browser. No tabs, and no browser bar around it. The manifest asks for
 * window-controls-overlay, and when a browser grants it `display-mode: standalone` is false, so
 * both modes count. */
export function standalone(): boolean {
  // globalThis, so a menu built under a test with no window reads as a browser tab
  const mq = (q: string) => globalThis.matchMedia?.(`(display-mode: ${q})`).matches ?? false;
  return mq("standalone") || mq("window-controls-overlay");
}

/** the word printed on the key that ends a line: Apple's keyboards say return, the rest enter */
export const RETURN_KEY = /Mac|iPhone|iPad/.test(navigator.platform) ? "return" : "enter";

/** in a window with no tabs to open a page into: the Mac app's, or a browser's standalone one */
export const ownWindow = (): boolean => inMacApp() || standalone();

export const chord = (id: ChordId) => chordLabel(id, { firefox: IS_FIREFOX, app: inMacApp() });

/** the picked element as a label: <Component /> or <tag>, the way the prompt names it too */
export function pickLabel(p: { component: string | null; tag: string }): string {
  return p.component ? `<${p.component} />` : `<${p.tag}>`;
}

/** what a worktree row is called: the lead by main's branch (main, master, trunk), since it sits
 * on the base every other row branches from and the project's own name is already on the pill;
 * every other row by its title */
export function rowLabel(w: WorktreeStatus, repo: RepoInfo | null): string {
  return w.worktree && isLead(w.worktree) && repo ? repo.defaultBranch : w.name;
}

/** Coarse on purpose: the question an age in a row answers is "how long ago", and a narrow row has
 * no space for a date the reader would have to parse anyway. */
/** a span in a sentence, where the gutter's "3m" and "2d" would read as units: "3 minutes",
 * "2 days", and under a minute "a moment" */
export function spanWords(ms: number): string {
  const secs = Math.max(0, ms / 1000);
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (secs < 60) return "a moment";
  const mins = secs / 60;
  if (mins < 60) return unit(Math.floor(mins), "minute");
  const hours = mins / 60;
  if (hours < 24) return unit(Math.floor(hours), "hour");
  const days = hours / 24;
  if (days < 7) return unit(Math.floor(days), "day");
  if (days < 365) return unit(Math.floor(days / 7), "week");
  return unit(Math.floor(days / 365), "year");
}

export function ago(at: number): string {
  const secs = Math.max(0, (Date.now() - at) / 1000);
  if (secs < 60) return "now";
  const mins = secs / 60;
  if (mins < 60) return `${Math.floor(mins)}m`;
  const hours = mins / 60;
  if (hours < 24) return `${Math.floor(hours)}h`;
  const days = hours / 24;
  if (days < 7) return `${Math.floor(days)}d`;
  if (days < 365) return `${Math.floor(days / 7)}w`;
  return `${Math.floor(days / 365)}y`;
}

/** A count of seconds still ticking, for a wait the reader is sitting through. Plain seconds up to
 * 99, then minutes and seconds: past that a bare number is read by counting digits, not by feel,
 * and the seconds keep ticking so the line still visibly moves. */
export function elapsed(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  if (s < 100) return `${s}s`;
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** Whose advertised slash commands stand in for a session that does not exist yet.
 *
 * ⌘K opens before there is a worktree, so it has no session to ask, but it does not need its own:
 * commands come from the repo's settings, skills and MCP servers, so every worktree of a repo
 * running the same agent advertises the same list, and the one ⌘K is about to create will too.
 * The lead first: its own agent is the one the send goes to, and it may already be up. An agent
 * the person switched to but has never started anywhere yet has no stand-in, and the menu says so
 * rather than showing another agent's commands.
 *
 * A worktree carries no `agent` until its session first spawns, when the daemon stamps it with the
 * default: unstamped therefore reads as the default here too, or main would never match before it
 * had run, which is exactly when the menu needs to find it and start it. */
export function commandSource(
  rows: WorktreeStatus[],
  repoId: string | undefined,
  agent: string,
  defaultAgent: string,
): string | null {
  if (!repoId) return null;
  // only a worktree toyon runs has a session to ask
  const mine = rows.filter(isOwned).filter((w) => w.repoId === repoId && (w.worktree.agent ?? defaultAgent) === agent);
  const lead = mine.find((w) => isLead(w.worktree));
  return (lead ?? mine[0])?.id ?? null;
}
