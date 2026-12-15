// Shell state: one reducer over slices. Pure — no window/localStorage reads in here; main.tsx
// builds the initial state from the browser and passes it in (initialState), which is also why the
// reducer is testable.

import type {
  AgentCommand,
  AgentConfigInfo,
  AgentEvent,
  AgentInfo,
  ArchivedWorktree,
  AskAnswer,
  AskChoice,
  Asked,
  AskOutcome,
  AskQuestion,
  AttachmentInput,
  AttachmentRef,
  AuthMethodInfo,
  ChatHit,
  ChosenFolder,
  CommitEntry,
  ConnectFailure,
  DarkNow,
  DesignIndex,
  FileBlame,
  FileServerMsg,
  Fixable,
  GitFileStatus,
  GithubState,
  GitInfo,
  GlobalInstall,
  HandedOrigin,
  InstallMethod,
  KeepAwakeMode,
  Knock,
  LandMark,
  LogLine,
  ManagedView,
  NewsFrom,
  NoticeSeverity,
  OwnedWorktree,
  PageEntry,
  PageLink,
  PairedMachine,
  PathEntry,
  PathTarget,
  PendingRepo,
  PermissionMode,
  PickVerb,
  Piece,
  PieceFate,
  PieceOutcome,
  PrComment,
  QueuedMessage,
  RefHit,
  Remote,
  ReplyPicture,
  RepoInfo,
  ReviewFlag,
  SearchHit,
  SelfState,
  ServerMsg,
  ShipOp,
  Shipping,
  Stamps,
  StopAt,
  StoppedBy,
  TailscaleReadiness,
  TermServerMsg,
  Theme,
  ThemePrefs,
  ToolImage,
  ToolKind,
  ToolOutput,
  TrunkStatus,
  UpdateCheck,
  UpdateState,
  WorktreePages,
  WorktreeStatus,
} from "@toyon/shared";
import {
  applyLog,
  builtinThemes,
  canArchive,
  cardBox,
  DEFAULT_PERMISSION_MODE,
  defaultThemePrefs,
  diskKey,
  encodeKnown,
  indexKey,
  isBusy,
  isEditTool,
  isLead,
  isMain,
  isOwned,
  isProvisional,
  listedFiles,
  listingDelta,
  MANAGED_NONE,
  newer,
  PROJECTS_FOLDER,
  previewProc,
  railOrder,
  renderedAs,
  resolveTheme,
  runView,
  SHELL_STREAM,
  stopAfter,
  toyonDark,
} from "@toyon/shared";
import { stoppedAsk, stoppedBy } from "../surfaces/chat/ask.ts";
import { type PathKinds, pathKindsWith } from "../surfaces/chat/pathComplete.ts";
import { clipLine } from "../surfaces/recap.ts";
import { dotClass } from "../surfaces/util.ts";
import { mergeLinks } from "./links.ts";
import { type HeldFrame, type OutboxEntry, type Outgoing, outBoxId, outBoxOf } from "./outbox.ts";
import { attachedOver, fromInputs, isUploading, type PendingAttachment, settledInputs } from "./pending.ts";
import { rowsFrom } from "./rows.ts";
import { type ChatSnapshot, type HelloSnapshot, newestTs, recalledHello } from "./snapshot.ts";
import { EMPTY_VIEWED, pruneViewed, pushViewed, type Viewed } from "./viewed.ts";

/** `heard` is the shell's own clock when a live figure landed: the agent reports usage as soon as
 * the model accepts a request, before any of the reply, so a figure newer than the last thing in
 * the log says the wait has moved from the queue to the model. A backfilled figure carries none:
 * its arrival says nothing about now. The shell's clock rather than the daemon's, since the two
 * can sit on different machines. */
export type UsageFigures = { used: number; size: number; cost?: number; heard?: number };

export type ChatItem =
  /** `seq` on the rows a chat search can land on: the transcript entry the row starts at */
  | { kind: "user"; text: string; attachments?: AttachmentRef[]; seq?: number }
  /** a message Toyon sent the agent on another agent's behalf: this worktree's first message,
   * pointing at the plan it was born with (`plan`, at `path`), or a piece of another chat's work
   * sent into this one (`message`, its own markdown in `body`). Drawn as Toyon's row and never as
   * the person's bubble; `note` is what the person added when they approved it. */
  | {
      kind: "handed";
      via: "plan" | "message";
      body?: string;
      path?: string;
      note?: string;
      origin: HandedOrigin;
      /** what the origin's chat attached, sent again with this message */
      attachments?: AttachmentRef[];
      seq?: number;
      ts: number;
    }
  /** `messageId` is the agent's message the row's latest chunk came from, when the agent says;
   * `pictures` the daemon's copies of the pictures the text names by path, as they land */
  | { kind: "assistant"; text: string; seq?: number; messageId?: string; pictures?: ReplyPicture[] }
  | { kind: "thinking"; text: string }
  | {
      kind: "tool";
      id: string;
      name: string;
      input: unknown;
      output?: string;
      isError?: boolean;
      /** the pictures the call returned, drawn under the row where output would go */
      images?: ToolImage[];
      done: boolean;
      toolKind?: ToolKind;
      title?: string;
      /** the call that spawned this one, when the agent said so: the row indents under it */
      parentToolId?: string;
      /** this call is the spawn itself (a Task), so its children have somewhere to sit */
      subagent?: boolean;
      /** the spawn's call returned with its subagent launched, not finished */
      detached?: boolean;
      /** the call's own process has exited and what it started is still running: the row is not
       * done, and says why not */
      background?: boolean;
      /** when what the row waits for is due, where known: a wakeup the agent booked */
      until?: number;
      /** the daemon ran this command and it failed in a way the agent can be asked to fix */
      fixable?: Fixable;
      /** the daemon wrote the failure on the chat as the agent's to fix: it tells the agent what
       * the row printed itself, with its own message or behind the person's next one, so the
       * box does not attach the row again */
      owed?: true;
      /** the call never ran: a steered message cut the agent off writing it (no row; group.ts) */
      cut?: true;
      /** the command left the sandbox on a reviewer model's word, with no card */
      reviewed?: true;
    }
  /** `seq` on the agent's own failure, the one the box offers to go on from; absent on a line the
   * daemon answered with, which is about a press and not the turn */
  | { kind: "error"; text: string; seq?: number }
  /** the turn was stopped here: what the agent had got to is the rows above. By a press, or, with
   * `by`, by the agent of the chat this worktree's piece came from */
  | { kind: "stopped"; by?: StoppedBy; seq?: number }
  /** a message Toyon sent the agent because a person pressed for it, as the reason it was sent:
   * what failed, or the stop it goes on from. `about` is the kind of thing it was sent for, which
   * is how the box knows a press went on after an error */
  | { kind: "asked"; about: Asked["kind"]; why: string; toolId?: string }
  /** a message Toyon sent the agent on its own, for what it had not been told: what became of the
   * work handed off, or a failure that is the agent's to fix. Nobody asked, so it is drawn as a
   * message. `from` is the worktrees whose landing it is for, named as who it is from; without
   * them the row names no sender. `why` is what the agent is to do, as the daemon worded it to
   * follow that, and `text` what the agent was sent. `toolId` is the row of a failed command the
   * message was sent to fix. */
  | { kind: "news"; why: string; text: string; from?: NewsFrom[]; toolId?: string; ts: number }
  | { kind: "blocked"; tool: string; path: string; reason: string }
  /** a divider: what follows was said in another worktree, grafted in here */
  | { kind: "grafted"; title: string; branch: string }
  /** the chat runs another model than the chip asked for, from here on; `asked` is a model the
   * agent does not list */
  | { kind: "switched"; name: string; asked?: string }
  /** the agent's adapter speaking for itself, which the model did not write: a hook that timed
   * out, a server that did not start. `detail` is what it put under the sentence. */
  | { kind: "notice"; severity: NoticeSeverity; title: string; detail?: string }
  /** the daemon's word on a land that merged, kept for the record */
  | { kind: "landed"; text: string; mark?: LandMark; url?: string; held?: string; ts: number }
  /** the daemon's word on a restore from the archive: when it went, what branch it came back on,
   * and whether its uncommitted changes came with it */
  | { kind: "restored"; archivedAt: number; branch: string; uncommitted: boolean; ts: number }
  /** the daemon's word on a take-over: the branch the worktree was found on, which stays its own */
  | { kind: "adopted"; branch: string; ts: number }
  /** the daemon's word on a shared proc this worktree runs itself from here, and why */
  | { kind: "owned"; names: string[]; by: "edit" | "agent" | "hand"; file?: string; ts: number }
  /** a proc's own setup failed here, so the page keeps reaching main's */
  | { kind: "own-failed"; name: string; cmd: string; exit: number | "timeout"; ts: number }
  /** the agent wants credentials; `done` once a login went through. `rejected`: it had a
   * credential and the provider refused it, so the error above this card says what went wrong */
  | {
      kind: "auth";
      agent: string;
      agentName: string;
      methods: AuthMethodInfo[];
      rejected?: boolean;
      /** a method was left out by the managed policy, so the card says where the button went */
      withheld?: boolean;
      /** the lapsed credential is an AWS session: the card's words are about AWS, not the agent */
      provider?: "aws";
      /** the provider's own words, shown under the title in place of an error row */
      detail?: string;
      /** the agent's settings already name a refresh command, which did not get a session */
      refresh?: string;
      done: boolean;
    }
  /** the agent asked something and is blocked until this is answered; `outcome` is what closed it,
   * and its absence is what "still open" means, including after a reload */
  | {
      kind: "ask";
      id: string;
      ask:
        | { kind: "question"; message: string; questions: AskQuestion[] }
        | {
            kind: "permission";
            title: string;
            command?: string;
            detail?: string;
            plan?: string;
            /** the pieces list this plan card carries beside it, whose yes is the plan's */
            handoff?: string;
            /** Toyon is reading the pieces off this plan: a list may still land beside the card,
             * and a yes pressed before it does splits nothing */
            reading?: true;
            /** why the reviewer did not pass the command this card asks about */
            review?: ReviewFlag;
            choices: AskChoice[];
          };
      /** the row of the call a permission gates, which stays in the log to show what the call did */
      toolId?: string;
      outcome?: AskOutcome;
      answers?: AskAnswer[];
      choiceId?: string;
    }
  /** the daemon's word that a worktree made from a piece of this one's work landed in its
   * project; `again` is the branch this worktree waited for landing once more */
  | {
      kind: "piece-landed";
      worktreeId: string;
      repoName: string;
      title: string;
      url?: string;
      /** what the landing put on that main, one subject each; absent with nothing to say */
      subjects?: string[];
      same?: true;
      again?: true;
      /** a branch the work here waited for, named by a here piece of its list */
      awaited?: true;
      /** an open worktree a piece from here was sent into, which made the landing its own */
      sent?: true;
      ts: number;
    }
  /** the pieces of the agent's plan, handed to Toyon. `held` while it waits for the plan card it
   * rides beside (the list is drawn on the plan, and the plan's yes is its yes; no card of its
   * own), `proposed` as Toyon's own card in the box, `going` once yes is pressed, then `done` with
   * what became of each piece, or `declined`. `fates` is the person's last press per piece, read
   * over the agent's; `later` is what the pieces queued behind a sibling became when it landed. */
  | {
      kind: "handoff";
      id: string;
      pieces: Piece[];
      fates: Record<string, PieceFate>;
      mode: PermissionMode;
      held?: true;
      /** the file the list sits on: the agent's plan when held, else the page Toyon wrote for it */
      plan?: string;
      /** the plan card a held list rides beside, once it arrived */
      companion?: string;
      /** read off the plan by Toyon, when the agent handed nothing over */
      by?: "toyon";
      state: "held" | "proposed" | "going" | "done" | "declined";
      outcomes: PieceOutcome[];
      later: Array<{ pieceId: string; worktreeId?: string; title?: string; reason?: string }>;
      reason?: string;
      /** Toyon's own card was answered: go or not now, and the note typed with it. The list moves
       * to where it was answered, below the turn that proposed it, with the answer as the person's
       * bubble */
      answered?: { go: boolean; note?: string };
      ts: number;
    }
  /** a worktree this one had a stake in went away before it landed: one a here piece waited for
   * (`awaited`, with the `pieces` that wait no longer), one a piece from here was sent into, or
   * one made from a piece of this chat's work */
  | {
      kind: "piece-gone";
      worktreeId: string;
      title?: string;
      archived?: true;
      awaited?: true;
      sent?: true;
      pieces?: string[];
      ts: number;
    }
  /** a queued piece's turn came, long after its list: its worktree is made, or it never will be */
  | {
      kind: "piece-later";
      id: string;
      pieceId: string;
      title?: string;
      worktreeId?: string;
      reason?: string;
      ts: number;
    };

/** what the box holds against one ask (surfaces/chat/ask.ts): one answer per question, and the
 * question on screen */
export interface CardDraft {
  id: string;
  draft: AskAnswer[];
  current: number;
  /** by question, the option a multi-select's note was opened on (ask.ts `notedOption`) */
  noteOn?: Readonly<Record<number, string>>;
}

/** where up-arrow has walked the composer back to (surfaces/chat/recall.ts) */
export interface ComposerWalk {
  /** the sent entry's index in the chat, which is also the transcript row that is marked */
  at: number;
  /** what the box held when the walk began: nothing, or the `!` that asked for commands only */
  from: string;
}

/** The one transcript row the log marks and brings to the top: where the composer's walk back
 * through what was sent is, or a hit picked in the chats palette, found by its seq once the chat has
 * it. `n` counts the picks, so the same hit picked again is scrolled to again. Writing one replaces
 * the other. */
export type ChatMark = ({ by: "walk" } & ComposerWalk) | { by: "reveal"; seq: number; n: number };

/** a row that opened a turn: a message of the person's, or one Toyon sent on another agent's
 * behalf, which the agent read the same way. What counts "since the last message" counts from
 * either, and so does what a message attached. */
export function startsTurn(item: ChatItem): boolean {
  return item.kind === "user" || item.kind === "handed";
}

/** what each message so far attached, in order, for numbering the next: a message of the
 * person's and one handed in from another chat both took their numbers */
export function sentAttachments(chat: readonly ChatItem[]): (AttachmentRef[] | undefined)[] {
  return chat.map((c) => (startsTurn(c) ? (c as { attachments?: AttachmentRef[] }).attachments : undefined));
}

/** the changes panel's lists: the working tree, the branch's commits, every file */
export const CHANGES_TABS = ["files", "changes", "history"] as const;
export type ChangesTab = (typeof CHANGES_TABS)[number];
const isChangesTab = (v: unknown): v is ChangesTab => CHANGES_TABS.includes(v as ChangesTab);

/** everything the shell tracks for one worktree; dropped when the worktree disappears */
export interface WorktreeLocal {
  chat: ChatItem[];
  /** when `chat` last changed, by this tab's clock: the log counts its silence from here, so the
   * count survives switching worktrees and back. Kept here and not in the log, which is one
   * component showing whichever worktree is active; the daemon's events carry no time of their own */
  chatAt?: number;
  /** the main agent's call that is executing (the oldest of its own still open: a batch runs in
   * order, and nothing on the wire says when a call starts) and when it reached the head, by this
   * tab's clock. The row counts its wait from here, for the same reason as `chatAt` */
  running?: { id: string; at: number };
  log: LogLine[];
  git?: GitInfo;
  /** the files on disk, which quick open, the @ menu and the files tab read. Made here from the
   * index's paths and the status (`withFiles`), so a file that is new or gone is in it as soon as
   * the status says so, with nothing asked of the daemon. */
  files?: string[];
  /** the paths in git's index as the daemon last read them */
  tracked?: string[];
  /** the `indexKey` those paths were read under: a status under another says the index has moved */
  trackedAt?: string;
  /** how the status last moved `files` away from `tracked` (a `ListingDelta` key); the same
   * difference again keeps the list, and everything built on it */
  filesDelta?: string;
  /** the submodules, listed with the files: entries the tree shows but cannot open */
  submodules?: string[];
  /** what git ignores, for the tree alone: a file to read, or a folder ignored whole (trailing
   * slash) that stands as one row and opens nothing */
  ignored?: string[];
  /** the keys the listing was last asked under (`indexKey`, `diskKey`); the same pair asks nothing */
  filesFor?: { index: string; disk: string };
  queue: QueuedMessage[];
  /** a message sent to an agent that is not mid-turn, until the daemon's word catches up: the log
   * shows the bubble and the working mark from the press, so the wait reads as the turn it becomes
   * (and on the lead row, whose worktree is still being made, the draft's choices step aside).
   * The message goes when the agent's own copy reaches the chat and the mark holds until the row
   * says busy itself, in whichever order those land; a message handed back unsent takes both.
   * `at` is the press, for the count the mark shows once the daemon's word is slow in coming. */
  sending?: { message?: QueuedMessage; at: number };
  /** set on an outgoing box alone (outbox.ts): the message this box holds between the press and
   * the wire, waiting for an upload it names to land */
  outgoing?: Outgoing;
  /** how many messages this tab has sent from here: the log goes to its end on each, wherever
   * the reader had scrolled to, since the reply is what they are waiting for now */
  sent?: number;
  /** the page under the person's eyes (route, title): ambient chat context. What it threw is the
   * daemon's to hold, forwarded as it happens; the daemon says it behind the next message. */
  page: { url?: string; title?: string };
  /** did the current agent turn edit anything / did the page HMR */
  turn: { edits: boolean; hmr: boolean };
  /** changed line ranges cache by path (post-offset numbering from the daemon) */
  changedRanges: Record<string, { ranges: Array<[number, number]>; offset: number }>;
  /** the history tab's commit list; undefined until that tab has been opened once */
  commits?: CommitEntry[];
  /** files by commit sha, filled in as commits are expanded */
  commitFiles: Record<string, GitFileStatus[]>;
  /** the remarks on the worktree's PR, as the daemon last answered for their page; undefined until
   * the page has been opened once */
  prComments?: PrComment[];
  /** ⌘⇧F: the page a content search has given so far; `done` once its scan is over */
  search: { query: string; hits: SearchHit[]; truncated: boolean; done: boolean } | null;
  /** the design pane's last scan; null until it has been opened once for this worktree */
  design: DesignIndex | null;
  /** the pages this worktree's files define and which changed since you last had them open, pushed
   * with its git status; undefined until the first push */
  pages?: WorktreePages;
  /** links this worktree's preview pages showed, for an app with no route table; this session only */
  links?: PageLink[];
  /** the composer's unsent text; survives switching worktrees */
  draft: string;
  /** The row the log marks. A walk is set while up and down are walking the composer back through
   * what was sent, with `draft` holding the entry walked to, and any other write to the draft ends
   * it. A reveal lasts until a message is sent or the worktree is left. */
  mark?: ChatMark;
  /** what is attached to the message being written, in the order it was attached; `key` is local,
   * and the daemon numbers each kind on send */
  attachments: PendingAttachment[];
  /** the composer's answer to the last thing done to this box that could not be done: a command
   * with nothing to do, an attachment over the limit, a refusal from the daemon with no worktree to
   * answer on. Read under the field until the next keystroke or attachment answers it. */
  notice?: string;
  /** the last link in this chat the daemon could not open, and why: read at the link, in the
   * message that holds it, until the next link is pressed */
  refusedLink?: { href: string; message: string };
  /** the answers being put together to the agent's open question, and which question the box is
   * on: kept here so switching worktrees and parking the ask keep them; gone when the ask closes */
  card?: CardDraft;
  /** the open ask the person set aside with escape to write a message instead: the plain box is
   * back, with a line offering the ask, until it is answered or a newer one arrives */
  cardParked?: string;
  /** the question a stop closed, brought back into the box to be answered as a message; without
   * it that question is a line at the top of the plain box */
  askRevived?: string;
  /** how the chat ends, when it ends on a turn that was stopped or that failed and nothing has
   * been done since: kept an event at a time by the rule the daemon answers the press with
   * (`stopAfter`, shared), so the box offers to go on only where the daemon will */
  stop?: StopAt;
  /** the slash commands this worktree's agent advertises; empty until it has run once */
  commands: AgentCommand[];
  /** which stream the terminal pane is showing for this worktree: its shell or one of its procs.
   * Per worktree so switching back lands on the tab you left, and in the store so the rail can
   * open a crashed proc's tab. */
  termStream: string;
  /** the model and effort the agent reported running here, from the last session-info; absent
   * until one */
  model?: string;
  /** the agent's last figures here: context in use of the window, and the session's spend when
   * the agent prices itself. Drawn as the ring by the composer; never a row in the chat. */
  usage?: UsageFigures;
  effort?: string;
}

/** The worktree the lead row's box is about to start: open for as long as the lead is the row on
 * screen. The lead is the repo's provisional row (its warm spare, sitting on main), or main itself
 * while there is none, and the send turns that very row into the task, so what is chosen here is
 * only what has to be fixed before the message goes. Its text and attachments live in `local`
 * under the row's own id, like any box's. */
export interface Draft {
  /** the agent that works on it: the daemon's default when main is selected */
  agent: string;
  /** main's uncommitted changes move into the worktree */
  carry?: boolean;
}

/** the composer box the words are written in: the active row's own, the lead's included, since the
 * send makes that row the worktree and the words typed on it go with it */
export const composerBoxOf = (active: OwnedWorktree | null): string | null => active?.worktree.id ?? null;

/** the box on the new-project view: a project that does not exist yet has no worktree to key it by,
 * and what is typed there moves into the lead's box the moment the project is listed (settleView) */
export const NEW_PROJECT_BOX = "new-project";

export type { PendingAttachment } from "./pending.ts";

export const EMPTY_LOCAL: WorktreeLocal = Object.freeze({
  chat: [],
  log: [],
  queue: [],
  page: {},
  turn: { edits: false, hmr: false },
  changedRanges: {},
  commitFiles: {},
  search: null,
  design: null,
  draft: "",
  attachments: [],
  commands: [],
  termStream: SHELL_STREAM,
}) as WorktreeLocal;

/** the modal overlays are mutually exclusive: exactly one (or none) is open */
export type Overlay =
  | { kind: "quick-open" }
  | { kind: "commands" }
  | { kind: "search" }
  /** the ref palette: a branch or PR to open as a worktree */
  | { kind: "refs" }
  /** the chats palette: the project's chats, live worktrees and archived ones, and what they say.
   * `names` opens it looking through their names alone: where a removed worktree is found again. */
  | { kind: "chats"; names?: true }
  | { kind: "keys" }
  /** the devices card: this machine's address for a phone (or turning the name on), the tailnet
   * with a request on each Toyon, an address to type, and the devices asking to be let in */
  | { kind: "devices" }
  /** theme picker: which pref slot Enter writes */
  | { kind: "theme"; slot: "theme" | "light" | "dark" }
  | { kind: "appearance" }
  | { kind: "keep-awake" }
  /** default-agent picker */
  | { kind: "agent" }
  /** one agent's page in settings: who it is, the files it reads, the MCP servers it loads */
  | { kind: "agent-page"; agent: string }
  /** the setup pane for a repo that is already configured (install + start commands) */
  | { kind: "setup"; repoId: string }
  | ProjectsOverlay
  /** the new-project view's location, walked to rather than typed, over the view it fills in */
  | { kind: "choose-folder" }
  /** git's name and email, to set with no project being made */
  | { kind: "git-identity" }
  /** the route bar's list of pages, opened over the address field */
  | { kind: "routes" }
  /** the lines a picked element with no recorded source may be written on, when none is clearly it */
  | { kind: "element-sources"; worktreeId: string; hits: SearchHit[] }
  /** the other open projects, one of which this worktree's work continues in */
  | { kind: "handoff"; worktreeId: string };

/** the project switcher: pick a registered repo, or type a path to open another. `pill` hangs off
 * the pill in the bar, for a click on it; `center` is the same switcher over the preview, for a key
 * or the palette, since the pill is at the far edge of the screen; `disk` is the roomier centered
 * path browser its folder button opens. */
/** `url` is the centred form that asks for a git URL to clone, for someone who did not know one
 * could be pasted into the switcher */
export type ProjectsOverlay = { kind: "projects"; form: "pill" | "center" | "disk" | "url" };

/** The new-project view: a project that does not exist yet, named and placed in the
 * centre rather than in a form over it. Its second step is the first-run composer of the
 * project it makes. `creating` runs from Enter until that project's main row is listed, so nothing
 * flashes in between (a clone's import pane takes over as soon as the clone starts); `unmaking` is a
 * made project being taken back here, still listed until the daemon forgets it. */
export interface NewProjectState {
  /** `init` makes the empty folder at parent/name the project where it stands */
  mode: "create" | "clone" | "init";
  /** the name typed by hand, or the folder's own for an `init`. Empty while the page works the
   * name out for itself: from the message for a create, from the address for a clone. */
  name: string;
  parent: string;
  /** clone only: what it is cloned from */
  url?: string;
  /** clone only: the branch to check out, when the URL was a page on one */
  branch?: string;
  /** `yielding` is the view under a project another window made, the daemon's first: it gives way
   * as `creating` does once that project is listed, and sends nothing */
  phase: "editing" | "creating" | "yielding" | "unmaking";
  /** the project the view is waiting on: the one it made, once listed, or the one it is taking back */
  repoId: string | null;
  /** why the daemon refused the last create, read on the view until the next edit */
  error?: string;
}

/** A message typed for a clone, held while the clone runs: the page it was typed on is gone by
 * then, and its box is the next new project's. It goes into the cloned project's own box when
 * that project arrives at `path`, and back to the page's box when the clone fails or is stopped. */
export interface CloneCarry {
  importId: string;
  /** where the clone lands, which is how the project it becomes is known: nothing else ties a
   * pending import to the project that follows it */
  path: string;
  draft: string;
  attachments: WorktreeLocal["attachments"];
  /** the project, once listed, while its first row is still to come */
  repoId: string | null;
}

/** the view with what a picker row or a way back already knew filled in */
export const newProjectState = (
  v: Pick<NewProjectState, "mode" | "name" | "parent" | "url" | "branch">,
): NewProjectState => ({
  ...v,
  phase: "editing",
  repoId: null,
});

/** with no project anywhere, the view is what there is, and a first project goes in ~/Projects */
const firstProject = () => newProjectState({ mode: "create", name: "", parent: `~/${PROJECTS_FOLDER}` });

/** which side of the window the chat dock stands on; the rail stands outside it and the changes
 * dock takes the other edge. Per browser like the rail's pin (it is about this screen, not the
 * project), so it is not part of a project's Layout. */
export type ChatSide = "left" | "right";

/** which docks and panes a project is left with. One value, because it is remembered and restored
 * as a unit: per project, so a reload comes back to it and switching projects carries each one's
 * own back (zen is deliberately not in here: it is a mode you leave, not a layout). */
export interface Layout {
  changes: boolean;
  /** the changes dock's open tab, so a reload with the files tree up comes back to it */
  changesTab: ChangesTab;
  chat: boolean;
  term: boolean;
  design: boolean;
}

/** what a project that has never been laid out gets: the docks open, the panes shut */
export const defaultLayout: Layout = Object.freeze({
  changes: false,
  changesTab: "files",
  chat: true,
  term: false,
  design: false,
});

/** a stored layout is taken whole or not at all: one that does not fit costs the default */
export function isLayout(v: unknown): v is Layout {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.changes === "boolean" &&
    isChangesTab(o.changesTab) &&
    typeof o.chat === "boolean" &&
    typeof o.term === "boolean" &&
    typeof o.design === "boolean"
  );
}

/** Which screen the phone frame is on. One at a time, because the window is one column wide:
 * the list, or one of the three tabs a worktree shows under the bar.
 *
 * Deliberately not the layout, and never written by anything that touches it: the docks are the
 * desk's layout, remembered per project and carried to the next window that opens the project,
 * so a phone navigating through them would redraw a desk it cannot see.
 */
export type Screen = "home" | "chat" | "preview" | "changes";

/** Which frame this window draws: the desk's row of docks, or the phone's one screen at a time.
 * Decided in app/phone.ts from the room and the input, and kept here so the reducer can hold what
 * depends on it and no surface has to ask a question of its own. */
export type Frame = "desk" | "phone";

/** the live layout with a change, or the same state when the change is none: the layout object
 * is what the project remembers, so a new one exists only when something in it moved */
function withLayout(s: State, patch: Partial<Layout>): State {
  const l = s.layout;
  let moved = false;
  for (const k of Object.keys(patch) as (keyof Layout)[]) if (patch[k] !== l[k]) moved = true;
  return moved ? { ...s, layout: { ...l, ...patch } } : s;
}

function applyLayout(s: State, layout: Layout): State {
  // a remembered layout is a decision, so the first-diff auto-open must not second-guess it
  return { ...s, layout, changesAuto: false };
}

/** what the editor pane draws for its file: the diff against main, the file with none over it, or a
 * markdown file rendered, read-only */
export type EditorView = "diff" | "file" | "preview";

/** the view a file opens in to be read rather than compared: markdown and html rendered, anything else as text */
export const readingView = (path: string): EditorView => (renderedAs(path) ? "preview" : "file");

/** the file as the editor last read or saved it */
export interface EditorDisk {
  before: string;
  after: string;
  /** names the bytes on disk; a save names it back as the version it replaces */
  version: string | null;
  writable: boolean;
  binary: boolean;
  tooLarge: boolean;
}

/** A jump to a line once the file shows. `fiber` is a line the running page reported, counted
 * against the served module rather than the file, which the changed-ranges offset maps back. */
export interface EditorLine {
  n: number;
  fiber?: boolean;
}

/** what a caller opens */
export interface OpenFile {
  worktreeId: string;
  path: string;
  /** a commit's copy: history, so the editor opens it read-only */
  ref?: string;
  /** the working tree's copy, read against this commit's instead of the branch's base: what a
   * turn changed, beside the tree it started from */
  since?: string;
  view?: EditorView;
  /** `view` was picked by hand for this open (a row's eye, its menu) rather than being how the
   * caller opens every file, so it counts as the pane's own switch does */
  picked?: boolean;
  line?: EditorLine;
  /** the tab the pane opens on when the file heads a list of pieces: that piece's, by its id */
  piece?: string;
  /** the keyboard follows the file into the editor */
  focus: boolean;
  /** names this open: a line to reveal and the keyboard are handed over once per open */
  seq: number;
}

/** a file the editor can have open: a working-tree path, or a commit's copy of one */
export type FileRef = Pick<OpenFile, "worktreeId" | "path" | "ref" | "since">;

/** Where a loose file's save goes. A handle is what a drop carries in Chromium: the browser writes
 * the file where it lives, after its one permission prompt. A grant is the daemon's, for a file
 * opened from the Dock or the terminal: the save goes over the wire, over the `version` last
 * seen. Bytes alone are read-only. */
export type LooseSource =
  | { kind: "handle"; handle: FileSystemFileHandle }
  | { kind: "grant"; id: string; path: string; version: string | null }
  | { kind: "bytes" }
  /** text with nothing behind it (a message's text out of the transcript): read, never saved */
  | { kind: "text" }
  /** the remarks on the worktree's PR, drawn as their own page from what the daemon last read */
  | { kind: "pr-comments" };

/** what a caller opens from outside every worktree: a dropped file, by name, with its text read */
export interface OpenLoose {
  /** the pane's plumbing keys on a worktree, so the one on screen lends its id */
  worktreeId: string;
  name: string;
  /** empty when `binary` or `tooLarge` */
  text: string;
  /** not text: read-only, drawn from the grant when it is a picture, said to be no text otherwise */
  binary: boolean;
  /** more than the pane shows: opened read-only with nothing in it, as a worktree file that size is */
  tooLarge: boolean;
  source: LooseSource;
  seq: number;
}

/** where a file drag is, while it is over a place that takes a drop: the chat panel attaches, the
 * centre opens, a folder in the files tab (`dir`; the tree's own space is the root) takes the file,
 * a worktree row on the rail attaches to that worktree's chat */
export type DropZone =
  | { at: "chat" }
  | { at: "centre" }
  | { at: "tree"; worktreeId: string; dir: string }
  | { at: "rail"; worktreeId: string };

const sameZone = (a: DropZone | null, b: DropZone | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.at === b.at &&
    (a.at !== "tree" || b.at !== "tree" || (a.worktreeId === b.worktreeId && a.dir === b.dir)) &&
    (a.at !== "rail" || b.at !== "rail" || a.worktreeId === b.worktreeId));

export const sameFile = (a: FileRef, b: FileRef) =>
  a.worktreeId === b.worktreeId && a.path === b.path && a.ref === b.ref && a.since === b.since;

/** The file the editor pane has open. The pane shows it before the daemon has read it; fileSync
 * reads it and keeps what the pane shows in step with the disk. */
export interface EditorFile extends Omit<OpenFile, "view" | "picked"> {
  /** null until the first read decides: a changed file opens on its diff, an unchanged one as the file */
  view: EditorView | null;
  /** the person picked the rendered view by hand and has not picked another since. It outlives
   * the file: the next one opened with no view asked for (a walk down the changes list) is read
   * rendered too, where it can be */
  reads?: boolean;
  /** read rendered, the page marks what came and went since its other side: a markdown file's
   * diff as the page it draws. On for a changed file opened with no view asked for, since the
   * page marked is that file's diff; off for a page asked for by name, which is read as it is */
  marks: boolean;
  /** null while the first read is out */
  disk: EditorDisk | null;
  /** the file changed on disk under unsaved edits: what is there now, until reload or keep mine settles it */
  conflict: { after: string; version: string | null } | null;
  /** a save refused outright, in the daemon's words: nothing typed here is saved until the file
   * is opened again, which reads it fresh */
  refused?: string;
  /** who last touched each line, for the version of the file it was asked for; null until the
   * first answer. The editor shows it only while `disk` is still that version. */
  blame: EditorBlame | null;
  /** a file from outside every worktree, dropped on the centre: `path` is its name, `disk` holds
   * its text from the start, and none of the working-tree wiring applies. It lives while the pane
   * is open on the worktree it was dropped on; a handle cannot be kept across a reload */
  loose?: { source: LooseSource };
}

/** a file's blame, named for the read it followed */
export interface EditorBlame extends FileBlame {
  version: string | null;
}

/** a line the page reported, mapped back to the file once the offset for its path is known */
function placeLine(s: State, worktreeId: string, path: string, line: EditorLine): EditorLine {
  if (!line.fiber) return line;
  const offset = localOf(s, worktreeId).changedRanges[path]?.offset;
  return offset === undefined ? line : { n: line.n - offset };
}

/** How the mark over the preview came up, which is what takes it down again. `armed` by its
 * button: the browser is asked first, and it stays until one mark is made. `held` under Option:
 * up for as long as the key is down, and nothing is asked. `taking` is a press begun under the
 * key: the mark is being made, and letting go of the key no longer ends it. */
export type MarkMode = "armed" | "held" | "taking";

export interface State {
  connected: boolean;
  /** why the socket is down, once the shell has worked it out; null while connected or still probing */
  connectFailure: ConnectFailure | null;
  repos: RepoInfo[];
  /** every row the daemon lists, in its order: toyon's own worktrees, then the ones git knows
   * about that toyon did not create. One array, as it arrives; the two views below split it. */
  rows: WorktreeStatus[];
  /** the project the shell is scoped to: the rail, ⌘1–9, ⌘K and settings show only its worktrees.
   * The daemon keeps every repo's procs and agents running regardless; this is a view choice. */
  activeRepoId: string | null;
  /** the rows toyon owns in the active repo, minus `archiving` (kept in step by the reducer so
   * selectors stay stable). Owned only, and in rail order (railOrder.ts): ⌘1-9 indexes this
   * positionally, the palette numbers its "switch to" rows from it, and the project pill counts
   * tasks as `length - 1`. A found row entering it would move all three silently. */
  visible: OwnedWorktree[];
  /** the row of another project lent to this rail while it is read: listed because it was owed
   * (waiting on you, or finished and unseen), and chosen, which is what clears the debt. The loan
   * holds until the next choice, so the row does not leave the rail under the person reading it. */
  lent: string | null;
  /** removes this tab has sent and the daemon has not yet confirmed. The row leaves the screen
   * on the click rather than when the daemon's next worktrees frame lands, which sits behind
   * killing the procs and the agent. `worktrees` stays the daemon's list: the snapshot that no
   * longer carries an id retires it here, an error frame brings every pending row back, and a
   * hello starts clean because a daemon that restarted mid-remove may still list it. */
  archiving: string[];
  /** the landing op (sync, land, pull, commit) out on each row or trunk, as the daemon lists it
   * on its frames: any tab shows the spinner and the step, whichever pressed. This tab's own
   * press joins the moment it is sent (`sent`), so the button shows busy before the frame that
   * lists it, and stays until a frame does or the shipped word says the op was over before one
   * could. Not optimistic, unlike `archiving`: these end in ordinary results (a conflict, a hook
   * rejecting the message, nothing to commit) that are not errors to roll back from, and the
   * shipped frame says what happened. An op the daemon listed rests on the frame that stops
   * listing it, an error frame (which carries no id) rests all of them, and a hello starts from
   * its own frame. */
  shipping: Record<string, ShipEntry>;
  /** the active repo's rows toyon did not create, materialised here for the same reason as
   * `visible` */
  visibleDiscovered: WorktreeStatus[];
  /** per repo: has the discovered section been opened. Collapsed is the default, so the common
   * case (a repo with nothing stray) costs nothing and never surprises anyone. */
  discoveredOpen: Record<string, boolean>;
  /** per repo: has the rail's archived section been opened; collapsed by default, like discovered */
  archivedOpen: Record<string, boolean>;
  /** per repo: has the rail's drafts section been opened; collapsed by default, like archived */
  draftsOpen: Record<string, boolean>;
  /** per repo: has the changes list's committed section been folded. Open is the default: what a
   * branch already holds is part of what is being read until someone says it is in the way. */
  committedShut: Record<string, boolean>;
  /** per repo: has the changes list's last turn section been opened. Shut is the default: the
   * list above it already holds these files, and the section is for when only the turn is wanted. */
  turnOpen: Record<string, boolean>;
  /** per worktree: the folders opened by hand in the files tab. Remembered, unlike the folders the
   * open file reveals, which the tree keeps to itself: a few jumps with ⌘P must not leave the
   * whole tree open. Dropped with the worktree. */
  treeOpen: Record<string, string[]>;
  /** the folder a chat link last opened in the files tab, for the tree to put its cursor on. A
   * request like `focusChanges`: a new object each time, so the same folder twice still moves. */
  treeReveal: { worktreeId: string; path: string } | null;
  /** per repo: the ref palette's last reply, with the query it answered so a stale one is told
   * from the one the person is waiting on. Repo-scoped, since a ref is not a worktree's. */
  refs: Record<string, { query: string; refs: RefHit[] }>;
  /** the chats palette's last answer for each project; `query` tells a stale one from a fresh one */
  chats: Record<string, { query: string; hits: ChatHit[]; truncated: boolean; asks: Record<string, string> }>;
  /** per repo: its archived worktrees, newest first; absent until the rail or the chats palette asks */
  archived: Record<string, ArchivedWorktree[]>;
  /** the archived worktree whose page the centre shows, by archive id. Like the draft it is a tab
   * over the active row rather than a selection: an archived worktree has no row to select, and
   * the row underneath keeps its place. Its page holds the restore button, so a click on the rail
   * shows what was kept before anything is brought back. Selecting a row closes it, and so does
   * the item leaving the list, which is what a restore or a delete does. */
  archivedPage: string | null;
  /** whether the archived page's box held a draft as the page opened. The rail lists an archived
   * row under drafts or under archived by its box, and the row whose page is up keeps the section
   * it was opened from: a box emptied to retype a note would otherwise move the row from under the
   * pointer. Read only while `archivedPage` is set. */
  archivedPageDrafted: boolean;
  /** the worktree last selected in each repo: switching back to a project lands where you left it.
   * Persisted (App.tsx), so it survives a reload the same way the panel layout does. */
  lastActive: Record<string, string>;
  /** an "open project" was sent: the next repo the daemon adds becomes the active one */
  pendingOpen: boolean;
  activeId: string | null;
  /** the rows and archived pages chosen by hand, in order, for ⌘←/→ to walk back and forward
   * through (viewed.ts). Only a hand's choice is written: the selection a worktrees frame keeps
   * valid is not a place anyone went. A row archived stays, and a step onto it opens its page.
   * Not stored; the walk starts over with the page. */
  viewed: Viewed;
  /** the row a send moved the selection onto without a hand choosing it: the lead the plus opened,
   * or the worktree this tab's send made. The centre keeps the app that was on screen over that
   * row's frame while it is still blank. A row chosen by hand is wanted at once, blank or not, so
   * choosing one clears this. */
  carryTo: string | null;
  /** this tab's id; a worktree created from here steals focus, one created elsewhere does not */
  clientId: string;
  /** worktree selected before the last reload, restored on hello */
  storedActive: string | null;
  storedRepo: string | null;
  /** the daemon has said hello, over the socket or the bootstrap fetch: what the shell shows
   * before that is nothing, not a placeholder for an empty daemon */
  heard: boolean;
  /** when the last hello was heard this page, for the age the bar says once the socket dies under
   * an open tab; null before the first */
  heardAt: number | null;
  /** The screen stands on the last-known machine (snapshot.ts): when that was heard, by a page
   * before this one. Null once a hello is heard, and while nothing was recalled. What is on screen
   * is then as it was, never live, and every surface that says so reads this. */
  recalledAt: number | null;
  /** The stamps of the hello's parts as the daemon last sent them (shared `Stamps`), kept up by the
   * frames that move them, and echoed on the next socket open as `known` so the hello leaves out
   * what this page holds. Null before a live hello, and on a recalled page, whose rows are stilled
   * and not what the daemon sent. A frame that moves a part without a stamp blanks it: the daemon
   * never matches an empty one, so this page can never claim a state it does not hold. */
  stamps: Stamps | null;
  local: Record<string, WorktreeLocal>;
  /** the file the editor pane has open; null when the pane is closed */
  editor: EditorFile | null;
  /** a page the daemon's last answer left to finish on, the compare page of a branch no `gh`
   * could open a PR for: the tab opens it once (App.tsx) */
  openUrl: string | null;
  /** bumped to request a preview reload for a worktree (the edit/HMR decision lives in this reducer) */
  reloadReq: { id: string; n: number } | null;
  /** bumped when a turn ends on a worktree this tab is following: its page is what gets opened
   * next, so the centre puts its frame up ahead of the press when it is down */
  warmReq: { id: string; n: number } | null;
  /** a file is being dragged over a place that takes a drop, and which; null over anywhere else */
  dragFiles: DropZone | null;
  /** files shared into the installed app wait for a chat to be picked from the phone's list: the
   * line the bar says over the list meanwhile (app/share.ts holds the files) */
  sharing: string | null;
  /** the armed element picker's verb: ⌘E's chat, ⌘I's code */
  picking: PickVerb | false;
  /** the mark over the preview: the next press there goes to the chat as a picture. Never up
   * beside the picker, since both take the same press. */
  marking: MarkMode | false;
  overlay: Overlay | null;
  /** a sub-picker (theme, appearance) was opened from a palette: esc goes back there with the query restored */
  paletteReturn: { mode: "commands" | "quick-open" | "keys"; q: string } | null;
  /** the daemon speaks another protocol version than this build: stop, ask for a reload */
  incompatible: boolean;
  /** with `incompatible`: the daemon's protocol is the newer of the two, so the update that brings
   * them level is this app's. Only another machine's card reads it; the serving daemon restarts. */
  daemonAhead: boolean;
  /** the docks and panes on screen: the active project's, and what it will be left with */
  layout: Layout;
  /** bumped to put the keyboard in the changes list; focus is the DOM's, so this only asks */
  focusChanges: number;
  /** bumped to put the suggested commit message in the changes panel's box and the caret after it */
  editCommit: number;
  /** bumped to put the keyboard in the composer, the same way */
  focusChat: number;
  /** bumped when a keyboard walk lands on a row: the composer takes the caret only if nothing
   * better (an editor, a terminal, an open ask) holds it */
  walked: number;
  /** the worktree panel is kept open, instead of peeking on hover and collapsing to the strip */
  railOpen: boolean;
  chatSide: ChatSide;
  /** the phone frame stands its dark theme on black (App.tsx paints it through `blackGroundOf`).
   * Per browser, like the chat side: an OLED panel is a fact about the device in hand, and the
   * theme itself is shared with every window the daemon serves */
  blackGround: boolean;
  /** bumped to put the keyboard on the rail's current row */
  focusRail: number;
  /** bumped when a hand lands on a row or an archived page, so the rail brings the marked row
   * into view: ⌘K from the lead with the list scrolled away moves no mark, and still wants it */
  showRow: number;
  /** the collapsed rail is peeked open by the worktree walk (⌥↑/↓, ⌃Tab), the way an alt-tab
   * switcher shows while the modifier is held past a tap; app/keys.ts drops it on the release */
  railPeek: boolean;
  /** a worktree marked unread while it was the one on screen: its ring stays until another row is
   * selected, where the moment of looking would otherwise clear it again (App.tsx) */
  unreadHold: string | null;
  /** the layout each project was last left in; the active one's is `layout` itself */
  layouts: Record<string, Layout>;
  /** Where the phone frame is. The desk never reads it. Only whether it was on a row is kept, and
   * only across a reload of this tab (App.tsx): the tab is where you are, not a setting, and the
   * row you were last on is remembered already. */
  screen: Screen;
  /** The worktree face the list was reached from, and when. For a moment after a swipe back lands
   * on the list a thumb's return stroke is often not meant for a row; within BACK_MS a leftward
   * swipe on the list slides that face back in (PhoneFrame) and no row slides (Rail). Only the
   * way back writes it: a row going out from under its screen leaves nothing to return to. */
  left: { face: Screen; at: number } | null;
  /** Which frame this window draws (app/phone.ts). The panels a project remembers are the desk's
   * layout, so `reducer` writes them only while this is the desk, whatever action moved a flag: a
   * row menu or the palette reached from the phone can flip one, and the desk must not inherit it. */
  frame: Frame;
  /** the window has no hover, so a tap is the only pointer: what the desk shows on hover has to be
   * reachable another way, on either frame */
  touch: boolean;
  /** The transcript on the phone frame is scrolled past the box's ride: the bar folds its name
   * strip away and the box's ghost takes one line, until the end is back within reach. The log
   * on screen sets it (ChatLog); the desk never reads it. */
  reading: boolean;
  /** A field in the box or a card on the phone frame holds the caret, so the keyboard is up and
   * the screen is half: the bar folds its name strip away for the room. The box sets it
   * (Composer); the desk never reads it. */
  typing: boolean;
  /** one-shot: the changes panel starts closed and opens itself the first time the active
   * worktree has something to show, unless a remembered layout or a hand has already decided it */
  changesAuto: boolean;
  /** full-bleed: all chrome hidden, and the window given to the page */
  zen: boolean;
  /** zen gave the window to the open file instead: the editor had the column to itself or the
   * keyboard in it when zen was asked for. Never set without a file open (reducer); read through
   * `zenShowsFile`, which knows when zen is in force. */
  zenFile: boolean;
  /** bumped to put the keyboard in the terminal (the pane is `layout.term`; one shell per worktree,
   * kept running while hidden) */
  focusTerm: number;
  /** a `!` command typed on a draft, waiting for that worktree's shell to be up to type it into */
  termRun: { id: string; command: string } | null;
  /** bumped when a stream opens that needs room to be read (a login's link and its prompt) */
  termTall: number;
  /** the preview's size, read in the bar's route field (sizeReadout.ts); null while no frame is on screen */
  previewSize: string | null;
  /** themes the daemon knows (built-ins, ~/.toyon/themes, installed editors) + the selection */
  themes: Theme[];
  themePrefs: ThemePrefs;
  /** picker highlight, applied live while browsing */
  previewTheme: Theme | null;
  /** OS appearance (prefers-color-scheme), for themePrefs.mode === "system" */
  systemDark: boolean;
  /** the daemon's last word on the sun here, for themePrefs.mode === "daylight"; `until` 0 means a
   * carried-forward answer whose next boundary is not known yet */
  daylight: { dark: boolean; until: number } | null;
  /** the project picker's path completion: what the daemon found for `query`, and what `query`
   * itself is. `target` is what separates "no such folder" from "nothing matches yet": both arrive
   * as an empty `entries`, and only one of them is somewhere a project can be made. */
  paths: { query: string; entries: PathEntry[]; target: PathTarget | null };
  /** what every answer so far has said the disk holds, by absolute path: a message that names a
   * path outside the checkout is marked from this */
  pathKinds: PathKinds;
  /** the daemon's home directory, for writing `~` paths the way a person would type them */
  home: string;
  /** hello's `folderDialog`: whether the view's folder buttons open Finder where the person is */
  folderDialog: boolean;
  /** hello's `keepAwake`: when the daemon keeps its machine awake, null where it cannot */
  keepAwake: KeepAwakeMode | null;
  /** hello's `remote`: the public name, and how previews are addressed when the shell was opened
   * through it */
  remote: Remote | null;
  /** what the daemon calls its machine (hello's `machine`); null until the first hello */
  machine: string | null;
  /** hello's `managed`: what whoever runs the machine turned off, and from which file. The
   * controls it governs go or grey here and say why; the refusing is the daemon's and the CLI's. */
  managed: ManagedView;
  /** hello's `letIn`: a device opening this machine's address has been let in, so the bar stops
   * offering the address in words */
  letIn: boolean;
  /** the devices asking to be let in right now, oldest first */
  knocks: Knock[];
  /** hello's `tailscale`: whether Tailscale here could hold a name, and what is missing if not;
   * null until the daemon has asked once */
  tailscale: TailscaleReadiness | null;
  /** hello's `machines`: the ones this daemon was handed; main.tsx lists them beside this one */
  handed: PairedMachine[];
  /** hello's `gitIdentity`: git can commit without asking, so the new-project view need not */
  gitIdentity: boolean;
  /** the name and email git holds for every project, as the daemon last answered
   * `read-git-identity`: what the panel that changes them starts from, and what the settings
   * card names. Null until asked, and again once they change, since the frame that says so
   * carries no values: whatever shows them asks when it opens. */
  gitHeld: { name: string; email: string } | null;
  /** hello's `person`: the name on the account the daemon runs as, which the first project's page
   * greets; null when the machine gave none */
  person: string | null;
  /** hello's `github`, kept level by `github` frames: where this machine stands with GitHub, for
   * the row under the name and email fields; null where the daemon does not offer the sign-in */
  github: GithubState | null;
  /** toyon is running out of a checkout that has moved on without it: work landed there that the
   * running daemon, or the bundle it is serving this page from, does not have. Null the rest of
   * the time, which is every install that is not someone working on toyon itself. */
  self: SelfState | null;
  /** this page watched the checkout's build finish cleanly, so the bundles on disk are newer than
   * the code it runs. The daemon cannot say so: it does not know which build each page came from.
   * Only a reload clears it, since that is what brings the page level. */
  rebuilt: boolean;
  /** the Toyon installed on this machine is not the one running, or a restart someone asked for is
   * waiting on a chat to finish. Null the rest of the time. */
  update: UpdateState | null;
  /** an npx start offering the global install, and how a press on it is going; null where there
   * is nothing to offer */
  globalInstall: GlobalInstall | null;
  /** a check asked from the version chip: on its way, or what the registry said. The chip reads
   * it, since the answer belongs where the press was. */
  updateCheck: UpdateCheck | "asking" | null;
  /** the Toyon running, and how it was installed: the settings card's version row. Empty until
   * hello, which is before the page shows. */
  version: string;
  install: InstallMethod;
  /** whether the Mac app is installed on the machine that served the page; null where it is not a Mac */
  macApp: boolean | null;
  /** hello's `registry`: where updates come from, named on the version row; null where nothing updates */
  registry: string | null;
  /** the version this browser last ran on this machine, read once at page load (machine.ts) and
   * never moved by a hello: the page that follows an update compares the two. Null on a first run. */
  ranBefore: string | null;
  /** the release notes stand in the centre, over the row underneath, like an archived page */
  notesPage: boolean;
  /** the what's-new chip was pressed on this page, so it is not offered again until the next load */
  notesSeen: boolean;
  /** the Finder dialog is up, and which of the new-project view's controls asked for it: where the
   * project goes, or a folder to open. Escape is the dialog's while it is up. */
  choosingFolder: false | "location" | "open";
  /** the new-project view, while it is up */
  newProject: NewProjectState | null;
  /** this worktree's composer should send what is already in its box, once: the description typed on
   * the new-project view, going as the first message from the box that now holds it. It waits
   * there while the agent cannot take a message yet (state/firstWait.ts). */
  autoSend: string | null;
  /** what was typed for a clone that is still running */
  cloneCarry: CloneCarry | null;
  /** messages this tab has sent that are not with the daemon yet, oldest first: each waits in an
   * outgoing box for an upload it names to land (outbox.ts) */
  outbox: OutboxEntry[];
  /** the last answer to `choose-folder`, numbered so the form that asked can tell a new answer from
   * the one it already applied */
  chosenFolder: { seq: number; folder: ChosenFolder | null } | null;
  /** clones in flight, held by the daemon so every tab sees them and a reload does not lose them */
  pending: PendingRepo[];
  /** the import being watched in the centre, if any. Separate from `activeRepoId` because a
   * pending project has no repo record yet, and mixing the two id spaces would be a bug waiting. */
  activeImportId: string | null;
  /** the daemon's agent registry and the default for new worktrees */
  agents: AgentInfo[];
  defaultAgent: string;
  /** a person picked that default; until then the first-run screens ask which agent before the
   * first message is written to one */
  agentChosen: boolean;
  /** what settings asked the daemon about an agent's setup, by agent id */
  agentConfigs: Record<string, AgentConfigInfo>;
  /** the new worktree being drafted, while the lead row is on screen */
  draft: Draft | null;
  /** each project's main checkout as the daemon last described it, by repo id: what the lead row
   * wears and the composer's line under the knobs reads, since main is not a row while its spare
   * stands in for it */
  trunks: Record<string, TrunkStatus>;
  /** each repo's remembered preview pages, best first, with their titles: the route bar's history */
  visits: Record<string, PageEntry[]>;
}

export interface InitialOpts {
  /** this tab's id; two tabs must never share one or both would steal focus */
  clientId: string;
  /** the theme painted last time, so there is no flash back to the default before hello */
  cached?: Theme;
  systemDark?: boolean;
  /** the sun as the last page load left it, so following daylight paints right away */
  daylight?: { dark: boolean; until: number } | null;
  storedActive?: string | null;
  /** this tab's phone frame was on the stored row when it reloaded */
  storedPhoneRow?: boolean;
  /** project selected before the last reload, restored on hello */
  storedRepo?: string | null;
  /** the daemon's version the last page on this machine ran, for the what's-new chip */
  storedVersion?: string | null;
  /** how the worktree panel was left: open, or shut to the strip that peeks. Unset on a window
   * that never chose, which starts open because the strip alone is dots with no titles. */
  storedRailOpen?: boolean;
  /** the side the chat dock was left on */
  storedChatSide?: ChatSide;
  /** the phone frame was left standing on black */
  storedBlackGround?: boolean;
  /** every project's remembered panel layout; the stored project's is painted before hello */
  storedLayouts?: Record<string, Layout>;
  /** the worktree each project was left on, so switching projects after a reload lands where you
   * left off rather than on main */
  storedLastActive?: Record<string, string>;
  /** which projects had the discovered section open, so it does not re-collapse on every reload */
  storedDiscoveredOpen?: Record<string, boolean>;
  /** which projects had the archived section open, for the same reason */
  storedArchivedOpen?: Record<string, boolean>;
  /** which projects had the drafts section open, for the same reason */
  storedDraftsOpen?: Record<string, boolean>;
  /** which projects had the committed section folded, so it does not reopen on every reload */
  storedCommittedShut?: Record<string, boolean>;
  /** which projects had the last turn section open */
  storedTurnOpen?: Record<string, boolean>;
  /** the folders each worktree's files tab had open by hand */
  storedTreeOpen?: Record<string, string[]>;
  /** the frame this window opens in, so the first paint is the right one (app/phone.ts) */
  frame?: Frame;
  /** whether this window has no hover to begin with */
  touch?: boolean;
}

export function initialState(opts: InitialOpts): State {
  const cached = opts.cached ?? toyonDark;
  const state: State = {
    connected: false,
    connectFailure: null,
    repos: [],
    rows: [],
    activeRepoId: null,
    visible: [],
    lent: null,
    archiving: [],
    shipping: {},
    visibleDiscovered: [],
    discoveredOpen: opts.storedDiscoveredOpen ?? {},
    archivedOpen: opts.storedArchivedOpen ?? {},
    draftsOpen: opts.storedDraftsOpen ?? {},
    committedShut: opts.storedCommittedShut ?? {},
    turnOpen: opts.storedTurnOpen ?? {},
    treeOpen: opts.storedTreeOpen ?? {},
    treeReveal: null,
    refs: {},
    chats: {},
    archived: {},
    archivedPage: null,
    archivedPageDrafted: false,
    lastActive: opts.storedLastActive ?? {},
    pendingOpen: false,
    activeId: null,
    viewed: EMPTY_VIEWED,
    carryTo: null,
    clientId: opts.clientId,
    storedActive: opts.storedActive ?? null,
    storedRepo: opts.storedRepo ?? null,
    heard: false,
    heardAt: null,
    recalledAt: null,
    stamps: null,
    local: {},
    editor: null,
    openUrl: null,
    reloadReq: null,
    warmReq: null,
    dragFiles: null,
    sharing: null,
    picking: false,
    marking: false,
    overlay: null,
    paletteReturn: null,
    incompatible: false,
    daemonAhead: false,
    layout: defaultLayout,
    focusChanges: 0,
    editCommit: 0,
    focusChat: 0,
    walked: 0,
    railOpen: opts.storedRailOpen ?? true,
    chatSide: opts.storedChatSide ?? "left",
    blackGround: opts.storedBlackGround ?? false,
    focusRail: 0,
    showRow: 0,
    railPeek: false,
    unreadHold: null,
    layouts: opts.storedLayouts ?? {},
    // a phone opens on the list, which says who needs it. A reload of the tab it was reading in
    // (the system drops a page left in the background) comes back to the row instead. The stored
    // row alone does not say it was read: one is stored the whole time, the row hello lands on
    // before anything is chosen included
    screen: opts.storedActive && opts.storedPhoneRow ? "chat" : "home",
    left: null,
    frame: opts.frame ?? "desk",
    touch: opts.touch ?? false,
    reading: false,
    typing: false,
    changesAuto: true,
    zen: false,
    zenFile: false,
    focusTerm: 0,
    termRun: null,
    termTall: 0,
    previewSize: null,
    themes: builtinThemes.some((t) => t.id === cached.id) ? builtinThemes : [...builtinThemes, cached],
    themePrefs: { ...defaultThemePrefs, mode: cached.kind, [cached.kind]: cached.id },
    previewTheme: null,
    systemDark: opts.systemDark ?? true,
    daylight: opts.daylight ?? null,
    paths: { query: "", entries: [], target: null },
    pathKinds: {},
    home: "",
    folderDialog: false,
    keepAwake: null,
    remote: null,
    machine: null,
    managed: MANAGED_NONE,
    letIn: false,
    knocks: [],
    tailscale: null,
    handed: [],
    // the page never shows before hello, which is what says otherwise
    gitIdentity: true,
    gitHeld: null,
    person: null,
    github: null,
    self: null,
    rebuilt: false,
    update: null,
    globalInstall: null,
    updateCheck: null,
    version: "",
    install: "none",
    macApp: null,
    registry: null,
    ranBefore: opts.storedVersion ?? null,
    notesPage: false,
    notesSeen: false,
    choosingFolder: false,
    newProject: null,
    autoSend: null,
    cloneCarry: null,
    outbox: [],
    chosenFolder: null,
    pending: [],
    activeImportId: null,
    agents: [],
    defaultAgent: "claude",
    agentChosen: false,
    agentConfigs: {},
    draft: null,
    trunks: {},
    visits: {},
  };
  // paint the last project's layout before the daemon's hello names it, so a reload does not
  // flash the docks open and then shut them
  const stored = opts.storedRepo ? state.layouts[opts.storedRepo] : undefined;
  return stored ? applyLayout(state, stored) : state;
}

/** what the following modes follow. Daylight stands in with the OS until the daemon has answered,
 * which is a better guess than a coin toss and only lasts a round trip. */
export function darkNow(s: Pick<State, "systemDark" | "daylight">): DarkNow {
  return { system: s.systemDark, daylight: s.daylight?.dark ?? s.systemDark };
}

/** the theme to paint right now: picker preview beats prefs */
export function currentTheme(s: State): Theme {
  return s.previewTheme ?? resolveTheme(s.themePrefs, s.themes, darkNow(s));
}

export function localOf(s: State, id: string | null | undefined): WorktreeLocal {
  return (id && s.local[id]) || EMPTY_LOCAL;
}

/** written in: words, or something attached. The same reading the daemon takes of its box. */
const holdsDraft = (l: WorktreeLocal): boolean => l.draft.trim() !== "" || l.attachments.length > 0;

export function isDrafted(s: Pick<State, "local">, id: string): boolean {
  const l = s.local[id];
  return !!l && holdsDraft(l);
}

/** any row by id, owned or not. Reads only the rows, so the app menu and the palette can ask with
 * the state they already hold. */
export function rowById(s: Pick<State, "rows">, id: string | null | undefined): WorktreeStatus | null {
  return (id && s.rows.find((w) => w.id === id)) || null;
}

/** A message sent into this row now goes behind something, so the log draws it where the daemon
 * puts it rather than from a placeholder at the press: the agent has the turn, or messages wait
 * in the queue already. The placeholder is one slot drawn above the queued rows, so behind a
 * queue each send would take it from the one before and put the newest message first. A landing
 * op out on the row is not a wait: the chat goes on under a commit or a land, and the moment its
 * git rewrites the tree is shorter than the placeholder. */
export function sendWaits(s: Pick<State, "rows">, id: string | null | undefined): boolean {
  const row = rowById(s, id);
  if (!row) return false;
  return isBusy(row.agent) || (row.queued ?? 0) > 0;
}

/** a row toyon owns, by id: what the chat, the composer and landing read */
export function worktreeById(s: Pick<State, "rows">, id: string | null | undefined): OwnedWorktree | null {
  const row = rowById(s, id);
  return row && isOwned(row) ? row : null;
}

/** A project with nothing in it and nothing said yet: main's tree is empty, the repo has no
 * confirmed config, and no worktree has been started from it. The composer moves to the centre for
 * exactly as long as this holds; the first message starts a worktree, and that row ends it. */
export function isGreenfield(s: State): boolean {
  const wt = worktreeById(s, s.activeId);
  // the empty-tree fact rides on the trunk, so the first frame already answers this; an empty
  // project is unconfirmed, so it has no spare and main itself is the lead
  if (!wt || !isMain(wt.worktree) || wt.agent !== "idle" || !trunkOf(s, wt.repoId)?.empty) return false;
  const repo = repoById(s, wt.repoId);
  const started = s.rows.some((w) => w.repoId === wt.repoId && w.worktree?.kind === "worktree");
  return !!repo?.needsSetup && !started && localOf(s, wt.id).chat.length === 0;
}

/** Either first-run screen: the new-project view, or a project nobody has spoken to yet. The docks,
 * the rail and the panes hide for both, since neither has anything for them to show. */
export function isFirstRun(s: State): boolean {
  return s.newProject !== null || isGreenfield(s);
}

/** The views a phone draws as a page of its own, where the desk gives them the centre: the
 * new-project view, a clone being watched, and an empty project's first box. */
export type FirstRunView = "new-project" | "import" | "greenfield";

/** Which of them stands on the phone's page, in the order the centre gives them its slot: the
 * new-project view stands for everything, a clone being watched covers the project behind it, and
 * an empty project is its one box. An archived worktree's page is about something else. */
export function firstRunView(s: State): FirstRunView | null {
  if (s.newProject) return "new-project";
  if (s.activeImportId && s.pending.some((p) => p.id === s.activeImportId)) return "import";
  return isGreenfield(s) && !archivedPageOf(s) ? "greenfield" : null;
}

/** The way back from the view on the phone's page, or null when nothing is under it: the
 * new-project view closes onto the project behind it unless it is waiting on an answer, and a
 * clone stops being watched and runs on. With no project yet the view is all there is, and an
 * empty project has only its box. */
export function firstRunBack(s: State): Action | null {
  if (s.repos.length === 0) return null;
  const view = firstRunView(s);
  if (view === "new-project") return s.newProject?.phase === "editing" ? { a: "close-new-project" } : null;
  return view === "import" ? { a: "watch-import", id: null } : null;
}

/** The window shows one thing and nothing beside it: either first-run screen, or a page served by a
 * daemon it cannot talk to. Nothing was read off that daemon's socket, so the rail, the docks and
 * the panes would all stand empty around the card that offers the restart, and an empty rail beside
 * "your chats are still replying" reads as the chats being gone. */
export function isBare(s: State): boolean {
  return s.incompatible || isFirstRun(s);
}

/** A repo with nothing to run: its settings were confirmed with no processes, or detection assumed
 * so from its build file (a Rust CLI, a Go library) and nobody has opened setup to say otherwise.
 * Nothing will ever answer on its preview, so there is no preview to show. */
export function runsNothing(repo: RepoInfo): boolean {
  return (!repo.needsSetup || !!repo.assumed) && Object.keys(repo.config.run).length === 0;
}

/** the repo's setup is still to be asked: unconfirmed, and not a guess toyon opens on without asking */
export function asksSetup(repo: RepoInfo | null | undefined): boolean {
  return !!repo?.needsSetup && !repo.assumed;
}

/** The project of what is on screen: the active row's, which is another project's when the row is
 * a guest of this rail, else the rail's. Under an archived page the page is the rail's project's,
 * so the row underneath does not answer. What is about the worktree (its chat's centring, its
 * settings, the name in the header) reads this; what is about the rail reads `activeRepoId`. */
export function activeWorktreeRepoId(
  s: Pick<State, "rows" | "activeId" | "activeRepoId" | "archivedPage">,
): string | null {
  const row = s.archivedPage ? null : rowById(s, s.activeId);
  return row?.repoId ?? s.activeRepoId;
}

/** what answering for the centre takes: the rows and repos, so the app menu and the palette can
 * ask with the state they already hold */
type CentrePick = Pick<State, "repos" | "rows" | "activeId" | "activeRepoId" | "archivedPage">;

/** What the centre shows for the worktree on screen: its page, its command in a terminal, or,
 * with nothing to run, the chat. */
export type CentreKind = "page" | "terminal" | "chat";

/** The centre's kind, and the proc behind a terminal. The row answers first: it runs under its
 * own settings file when it has one, so a branch that adds a command to a project that ran
 * nothing has a centre the repo's settings know nothing of. Until the row's run is resolved (its
 * setup still going, parked, a row Toyon does not run) the repo's settings answer. */
function centreOf(s: CentrePick): [CentreKind, string | null] {
  return centreOfRow(s, s.archivedPage ? null : rowById(s, s.activeId), activeWorktreeRepoId(s));
}

function centreOfRow(
  s: Pick<State, "repos">,
  row: WorktreeStatus | null,
  repoId: string | null,
): [CentreKind, string | null] {
  const own = row && isOwned(row) ? row.preview : undefined;
  if (own) return [own.view, own.view === "terminal" ? own.proc : null];
  const repo = repoById(s, repoId);
  if (!repo) return ["page", null];
  if (runsNothing(repo)) return ["chat", null];
  const proc = previewProc(Object.keys(repo.config.run), repo.config.preview);
  const entry = proc === undefined ? undefined : repo.config.run[proc];
  return proc !== undefined && entry !== undefined && runView(entry) === "terminal"
    ? ["terminal", proc]
    : ["page", null];
}

/** Whether a row's centre is a page, whichever row is on screen: what a picture of a row nobody
 * is looking at asks. */
export function rowHasPage(s: Pick<State, "repos" | "rows">, id: string): boolean {
  const row = rowById(s, id);
  return !!row && centreOfRow(s, row, row.repoId)[0] === "page";
}

export function centreKind(s: CentrePick): CentreKind {
  return centreOf(s)[0];
}

/** The worktree on screen runs nothing, so the chat is what the centre shows and the chat dock
 * goes: one chat panel, in one place. */
export function isChatCentred(s: CentrePick): boolean {
  return centreKind(s) === "chat";
}

/** The centre shows a page: what the picker, the mark, the address bar, the design pane and zen
 * work on. A command in a terminal has none, and neither has a chat. */
export function hasPage(s: CentrePick): boolean {
  return centreKind(s) === "page";
}

/** the proc whose terminal the centre shows, by its stream name; null for a page or a chat */
export function centreStream(s: CentrePick): string | null {
  return centreOf(s)[1];
}

/** The centre as the bar answers it, for the cluster in the middle of its strip: a page's route
 * cluster, a command's run bar, nothing over a chat. Null on a bare screen: what stands there has
 * the whole window, and the project behind a new-project view, when there is one, is off screen
 * with its app still up, so a cluster would steer a page nobody can see. */
export function barCentre(s: State): CentreKind | null {
  return isBare(s) ? null : centreKind(s);
}

/** Zen is showing the open file rather than the page: the file at the window's size, with the
 * keyboard the shell's as it is outside zen. Escape closes the file down to the page, which zen
 * then shows and hands the keyboard. */
export function zenShowsFile(
  s: Pick<State, "zen" | "zenFile" | "repos" | "rows" | "activeId" | "activeRepoId" | "archivedPage">,
): boolean {
  return s.zen && s.zenFile && hasPage(s);
}

/** what ⌘L does: an open chat dock shuts, a shut one opens with the caret in the box. A chat in the
 * centre, a project's or that of a worktree toyon is not running, is not a panel: there is nothing
 * to close, only the box to reach. */
export function chatChordAction(s: State): Action {
  return s.layout.chat && !isChatCentred(s) && !s.archivedPage && !foundPageOf(s)
    ? { a: "toggle-chat" }
    : { a: "focus-chat" };
}

/** an archived worktree's page, over the row underneath: the file open there belongs to what was
 * on screen, and is not what the page is about (the draft follows the lead and goes by itself, see
 * withLauncher). Nothing for an id the active project's archive does not list. The rail section
 * the row sits in is read here and held while the page is up; a page already up on this row keeps
 * the reading it opened with. */
function openArchivedPage(s: State, id: string): State {
  if (!s.activeRepoId || !s.archived[s.activeRepoId]?.some((a) => a.id === id)) return s;
  const archivedPageDrafted = s.archivedPage === id ? s.archivedPageDrafted : isDrafted(s, id);
  return { ...s, archivedPage: id, archivedPageDrafted, notesPage: false, editor: null, screen: "chat" };
}

/** An archived worktree's page over its own project's landing row. One in another project
 * switches to it, as choosing one of its rows does: a step of the viewed walk lands there, and so
 * does a press on the mark of a worktree Toyon names across projects. */
function openArchivedIn(s: State, arch: ArchivedWorktree): State {
  const under =
    arch.repoId === s.activeRepoId
      ? s
      : { ...activate(s, landingIn(s, arch.repoId)), activeRepoId: arch.repoId, lent: null, carryTo: null };
  return openArchivedPage(under, arch.id);
}

/** the chat is about to be written in, so its dock opens; a chat in the centre has no dock to open,
 * and writing one into the layout would leave the project's remembered panels holding it */
function revealChat(s: State): State {
  return isChatCentred(s) ? s : withLayout(s, { chat: true });
}

export function repoById(s: Pick<State, "repos">, id: string | null | undefined): RepoInfo | null {
  return (id && s.repos.find((r) => r.id === id)) || null;
}

/** a repo's lead row, where new work is typed: its provisional row, else its main */
export function leadOf(s: State, repoId: string | null): OwnedWorktree | null {
  if (!repoId) return null;
  const mine = s.rows.filter(isOwned).filter((w) => w.repoId === repoId);
  return mine.find((w) => isProvisional(w.worktree)) ?? mine.find((w) => isMain(w.worktree)) ?? null;
}

/** what a repo's main checkout says, as the daemon last described it */
export function trunkOf(s: Pick<State, "trunks">, repoId: string | null | undefined): TrunkStatus | null {
  return (repoId && s.trunks[repoId]) || null;
}

/** what reading the preview on screen takes: the fields that say whether the chat has the centre
 * and whether a page of toyon's own covers it */
type PreviewPick = Pick<State, "repos" | "rows" | "activeId" | "activeRepoId" | "archivedPage" | "notesPage">;

/** the preview on screen, if there is one: the active row's (the lead's own app while it drafts),
 * and none while the chat or a terminal has the centre. The element picker and the bridge's page
 * context follow this one. */
export function previewIdOf(s: PreviewPick): string | null {
  if (!hasPage(s)) return null;
  // an archived worktree's page, or the release notes, covers the preview: what is on screen has
  // no page to pick from
  if (s.archivedPage || s.notesPage) return null;
  return s.activeId;
}

/** the worktree's app is running or on its way up (a restart whose last run is still stopping
 * counts), so its preview can be told where to go */
export function previewUp(wt: OwnedWorktree): boolean {
  return wt.procs.some(
    (p) => p.status === "running" || p.status === "starting" || p.status === "stopping" || p.status === "preparing",
  );
}

/** where the address bar, ⌘U and ⌘P's `/` send a path: the active worktree's preview, while it is up.
 * A fresh object each call, so a selector reads one field of it and never the whole. */
export function routeTarget(s: State): { worktreeId: string; repoId: string } | null {
  // a command running in a terminal is up and has no page to send anywhere
  if (s.archivedPage || s.notesPage || !hasPage(s)) return null;
  const wt = worktreeById(s, s.activeId);
  return wt && previewUp(wt) ? { worktreeId: wt.worktree.id, repoId: wt.repoId } : null;
}

/** What ⌘R and the palette's reload mean on the worktree on screen: the frame reloads while its
 * app is up, and with the app down (crashed, stopped, parked, asleep under a port ceiling) the
 * daemon is asked for it again, which is what the boot pane's buttons do. A command in a terminal
 * is run again, whether it is still running or has exited; parked or asleep, it is asked for like
 * a page. Null where nothing on screen could be a preview (a chat in the centre, an archived
 * page, a found worktree): there the key is the browser's and reloads the shell. */
export type PreviewReload = { id: string; act: "frame" | "start" } | { id: string; act: "rerun"; stream: string };
export function previewReload(s: PreviewPick): PreviewReload | null {
  if (s.archivedPage || s.notesPage) return null;
  const stream = centreStream(s);
  if (stream !== null) {
    const wt = worktreeById(s, s.activeId);
    if (!wt) return null;
    const proc = wt.procs.find((p) => p.name === stream);
    return proc && proc.status !== "asleep"
      ? { id: wt.worktree.id, act: "rerun", stream }
      : { id: wt.worktree.id, act: "start" };
  }
  const id = previewIdOf(s);
  const wt = worktreeById(s, id);
  return wt ? { id: wt.worktree.id, act: previewUp(wt) ? "frame" : "start" } : null;
}

/** The row a guest of `repoId`'s rail started from, or null when `w` is no guest there: a guest is
 * another project's worktree made from a piece of one of this rail's rows, listed here for as
 * long as that row is. Own rows are never guests, and a piece whose origin is gone, not toyon's
 * or of some third project leaves the row to its own rail alone. */
export function guestOf(w: OwnedWorktree, repoId: string, rows: readonly WorktreeStatus[]): OwnedWorktree | null {
  const from = w.worktree.from;
  if (w.repoId === repoId || from?.kind !== "worktree" || from.origin.repoId !== repoId) return null;
  const origin = rows.find((r) => r.id === from.origin.id);
  return origin && isOwned(origin) && origin.repoId === repoId ? origin : null;
}

/** The title of the row a worktree was made from a piece of, while that row is still somewhere to
 * be found: on the rail, or in the archive the shell holds for its project. Null for a worktree
 * started from a prompt or opened onto a branch, and for one whose origin is gone from both,
 * since a name with nothing behind it is a word the row cannot act on. */
export function bornFrom(
  w: OwnedWorktree,
  rows: readonly WorktreeStatus[],
  archived: readonly ArchivedWorktree[],
): string | null {
  const from = w.worktree.from;
  if (from?.kind !== "worktree") return null;
  const live = rows.find((r) => r.id === from.origin.id);
  if (live && isOwned(live)) return live.worktree.title;
  return archived.find((a) => a.id === from.origin.id)?.title ?? null;
}

/** another project's row that needs you: its agent has stopped on a question, or a turn finished
 * there and nobody has looked. Listed on every rail while it is, the way a guest is, because an
 * agent blocked in a project that is not on screen is otherwise invisible until the switcher is
 * opened. A row still working owes nothing and stays on its own rail. */
export function owedElsewhere(w: OwnedWorktree, repoId: string): boolean {
  return w.repoId !== repoId && (w.agent === "waiting" || !!w.unseen);
}

/** a row this rail lists: one of its own project's, a guest whose origin is still among `rows`,
 * one owed from elsewhere, or the one lent to this rail while it is read (`State.lent`) */
function onRail(w: OwnedWorktree, repoId: string, rows: readonly WorktreeStatus[], lent: string | null): boolean {
  return w.repoId === repoId || guestOf(w, repoId, rows) !== null || owedElsewhere(w, repoId) || w.id === lent;
}

/** the row `id` would be lent to `repoId`'s rail: on it only because it is owed, so that looking at
 * it (which clears the debt) does not take it off the rail under the person reading it */
function lentTo(row: WorktreeStatus | null, repoId: string | null, rows: readonly WorktreeStatus[]): string | null {
  if (!row || !repoId || !isOwned(row) || row.repoId === repoId || guestOf(row, repoId, rows)) return null;
  return owedElsewhere(row, repoId) ? row.id : null;
}

/** the rows minus the ones whose remove is in flight: gone from the person's point of view */
function liveRows(rows: WorktreeStatus[], archiving: string[]): WorktreeStatus[] {
  return archiving.length ? rows.filter((w) => !archiving.includes(w.id)) : rows;
}

/** the active repo's owned rows in rail order, its guests among them; every repo's when nothing is
 * selected (a daemon with no repos). A row whose remove is in flight is already gone from the
 * person's point of view, and so is a guest whose origin's is: the guest rule reads the rows that
 * are left. Sorted here and never in `rows`: the preview frames are keyed children in `rows`
 * order, and a frame moved in the DOM reloads. */
function visibleOf(
  rows: WorktreeStatus[],
  repoId: string | null,
  archiving: string[],
  lent: string | null,
): OwnedWorktree[] {
  const shown = liveRows(rows, archiving).filter(isOwned);
  return railOrder(repoId ? shown.filter((w) => onRail(w, repoId, shown, lent)) : shown);
}

/** the same narrowing for the rows toyon did not create */
function visibleDiscoveredOf(rows: WorktreeStatus[], repoId: string | null): WorktreeStatus[] {
  const found = rows.filter((r) => !isOwned(r));
  return repoId ? found.filter((d) => d.repoId === repoId) : found;
}

/** the worktree to land on in a repo: the one last selected there, else its lead. Never a found
 * row, which may be gone next push, and never a row whose remove is pending: it is off screen, and
 * landing on it would select nothing. */
function landingIn(s: State, repoId: string | null, rows = s.rows): string | null {
  const owned = rows.filter(isOwned);
  const live = s.archiving.length ? owned.filter((w) => !s.archiving.includes(w.id)) : owned;
  const last = repoId ? s.lastActive[repoId] : undefined;
  if (last && live.some((w) => w.id === last)) return last;
  const mine = repoId ? live.filter((w) => w.repoId === repoId) : live;
  // looked up, not taken from the top: the daemon lists rows in the order they were made
  return (mine.find((w) => isProvisional(w.worktree)) ?? mine.find((w) => isMain(w.worktree)) ?? mine[0])?.id ?? null;
}

/** a landing op as this tab shows it: the daemon's, once a frame has listed it on the row, or
 * this tab's own press until one does (`sent`), so the button shows busy from the press and not
 * from the frame that follows it */
export type ShipEntry = Shipping & { sent?: true };

/** `shipping` minus the entries `done` says are over, the same object when none are, so a
 * selector on it stays stable across the proc events that push most snapshots */
function retireShipping(shipping: Record<string, ShipEntry>, done: (id: string) => boolean): Record<string, ShipEntry> {
  const entries = Object.entries(shipping);
  const keep = entries.filter(([id]) => !done(id));
  if (keep.length === entries.length) return shipping;
  return Object.fromEntries(keep);
}

/** `shipping` as a frame has it: every op the daemon lists on a row or a trunk, and this tab's
 * own presses the daemon has not listed yet, which are still on their way (a frame built before
 * the press reached it can arrive after). A press whose row is gone goes with it. The same object
 * when nothing changed, for the selectors on it. */
function shippingFrom(
  prev: Record<string, ShipEntry>,
  rows: WorktreeStatus[],
  trunks: Record<string, TrunkStatus>,
): Record<string, ShipEntry> {
  const next: Record<string, ShipEntry> = {};
  for (const w of rows) if (w.shipping) next[w.id] = w.shipping;
  for (const t of Object.values(trunks)) if (t.shipping) next[t.id] = t.shipping;
  for (const [id, e] of Object.entries(prev)) {
    if (!e.sent || next[id]) continue;
    if (rows.some((w) => w.id === id) || isTrunk({ trunks }, id)) next[id] = e;
  }
  const ids = Object.keys(next);
  const same = ids.length === Object.keys(prev).length && ids.every((id) => sameShipping(prev[id], next[id]));
  return same ? prev : next;
}

const sameShipping = (a: ShipEntry | undefined, b: ShipEntry | undefined) =>
  !!a && !!b && a.op === b.op && a.step === b.step && a.sent === b.sent;

/** select a worktree, and with it its repo (a chord or a rail click never leaves you scoped to
 * a project that is not the one on screen). A row this rail lists keeps the rail: choosing a
 * guest shows its project's work in the centre without moving anyone off the rail it was chosen
 * from, and a click on the row it came from is the way back. */
function activate(s: State, id: string | null): State {
  const row = rowById(s, id);
  const stays = !!row && isOwned(row) && !!s.activeRepoId && onRail(row, s.activeRepoId, s.rows, s.lent);
  // a row owed from elsewhere is lent to this rail from the moment it is chosen: the look clears
  // what listed it, and the loan keeps it listed until the next choice. A row chosen for any other
  // reason ends the loan, and a loan is never written when the rail itself changes (stays false)
  const lent = stays && s.lent !== id ? lentTo(row, s.activeRepoId, s.rows) : stays ? s.lent : null;
  // a found worktree can be selected too: it has a shell and a pane of its own, just nothing
  // toyon runs. It is deliberately not written to lastActive, which is the landing spot for a
  // project and should be somewhere that still exists next time. A guest is remembered as its own
  // project's landing, never this rail's: switching to that project lands on it, and this rail
  // comes back to its own last row.
  const activeRepoId = stays ? s.activeRepoId : (row?.repoId ?? s.activeRepoId);
  const lastActive = row && isOwned(row) ? { ...s.lastActive, [row.repoId]: row.id } : s.lastActive;
  // leaving a worktree ends the hit a search landed on there
  const leaving = s.activeId !== id ? s.activeId : null;
  const was = leaving ? s.local[leaving] : undefined;
  const settled = was && was.mark?.by === "reveal" ? withoutMark(was, "reveal") : null;
  const local = leaving && settled ? { ...s.local, [leaving]: settled } : s.local;
  // choosing a row is leaving an archived worktree's page, or the release notes: a snapshot that
  // only re-asserts the selection puts them back itself (see the worktrees frame). The draft
  // follows main (withLauncher).
  return {
    ...s,
    activeId: id,
    activeRepoId,
    lent,
    lastActive,
    // a send waiting in a box goes from that box while it is the one on screen: walked away
    // from, it stays written there, and coming back to the row does not send it unasked
    autoSend: s.autoSend === id ? s.autoSend : null,
    editor: null,
    archivedPage: null,
    notesPage: false,
    local,
  };
}

/** the archived worktree whose page is up, if its project is the one on screen and it is still listed */
/** the tab the changes panel shows: the kept one, except on an archived page, which has no strip:
 * its one list is the history, with what the worktree left uncommitted above it, and the kept tab
 * is back when the page closes */
export function changesTabShown(s: Pick<State, "layout" | "archivedPage" | "activeRepoId" | "archived">): ChangesTab {
  return archivedPageOf(s) ? "history" : s.layout.changesTab;
}

/** the tab `delta` steps from the one shown, wrapping; an archived page has one list and no step */
export function changesTabStep(
  s: Pick<State, "layout" | "archivedPage" | "activeRepoId" | "archived">,
  delta: 1 | -1,
): ChangesTab {
  const shown = changesTabShown(s);
  if (archivedPageOf(s)) return shown;
  const n = CHANGES_TABS.length;
  return CHANGES_TABS[(CHANGES_TABS.indexOf(shown) + delta + n) % n] ?? "changes";
}

/** The found worktree whose page the centre shows: the active row, when toyon does not run it. Its
 * chat is the page, as an archived worktree's is, so the chat dock goes while it is up. */
export function foundPageOf(s: Pick<State, "rows" | "activeId" | "archivedPage">): WorktreeStatus | null {
  if (s.archivedPage) return null;
  const row = rowById(s, s.activeId);
  return row && !isOwned(row) ? row : null;
}

/** The version to offer the release notes for: the one running, when this browser last ran an
 * older one on this machine and the chip has not been pressed on this page. Null on a first run,
 * which has nothing to be newer than, and before hello, when `version` is not one. */
export function whatsNew(s: Pick<State, "version" | "ranBefore" | "notesSeen">): string | null {
  if (s.notesSeen || s.ranBefore === null || !newer(s.version, s.ranBefore)) return null;
  return s.version;
}

/** how long after the list arrives from a worktree a leftward swipe on it is the way back there
 * rather than a row's slide: long enough for a hand to see it went back by mistake, short enough
 * that a row swiped on purpose is never kept waiting for long */
export const BACK_MS = 800;

/** the worktree face a leftward swipe on the list returns to at `now`, or null once the moment
 * for it has passed and the rows own the gesture again */
export function backFace(s: Pick<State, "left">, now: number): Screen | null {
  return s.left && now - s.left.at < BACK_MS ? s.left.face : null;
}

/** The row as the archive will list it, from what the shell already knows of it. The press moves
 * the row into the archive at once; the daemon kills the agent and the procs and deletes the
 * directory before it writes the record, and its list replaces this one when it does. Nothing the
 * shell cannot know is guessed: the first prompt and a session id come with the daemon's row. */
function asArchived(w: OwnedWorktree, at: number): ArchivedWorktree {
  return {
    id: w.id,
    repoId: w.repoId,
    title: w.worktree.title,
    branch: w.worktree.branch,
    path: w.path,
    createdAt: w.worktree.createdAt,
    archivedAt: at,
    restorable: true,
    transcript: w.transcript ?? "",
    ...(w.sessionId ? { sessionId: w.sessionId } : {}),
    ...(w.dirty ? { uncommitted: true, dirty: w.dirty } : {}),
    ...(w.worktree.landed ? { landed: true } : {}),
    ...(w.worktree.lands?.length ? { lands: w.worktree.lands } : {}),
    ...(w.usage?.cost !== undefined ? { cost: w.usage.cost } : {}),
  };
}

/** the archive without these rows, in whichever project listed them */
function withoutArchived(archived: State["archived"], ids: string[]): State["archived"] {
  let out = archived;
  for (const [repoId, list] of Object.entries(archived)) {
    if (!list.some((a) => ids.includes(a.id))) continue;
    out = { ...out, [repoId]: list.filter((a) => !ids.includes(a.id)) };
  }
  return out;
}

export function archivedPageOf(s: Pick<State, "archivedPage" | "activeRepoId" | "archived">): ArchivedWorktree | null {
  if (!s.archivedPage || !s.activeRepoId) return null;
  return s.archived[s.activeRepoId]?.find((a) => a.id === s.archivedPage) ?? null;
}

/** The active project's archived worktrees whose box holds a draft, each with its note cut to a
 * line, as JSON of `[id, note]` pairs in the archive's order; empty when there are none. One
 * string, so whoever subscribes re-renders when the set or a note changes and not on a keystroke
 * anywhere else. The row whose page is up answers with the reading its page opened on, and its
 * note is null while its box is empty: listed still, with no note to show. An empty string is a
 * box that holds only an attachment. */
export function archivedDrafts(
  s: Pick<State, "activeRepoId" | "archived" | "archivedPage" | "archivedPageDrafted" | "local">,
): string {
  const list = s.activeRepoId ? s.archived[s.activeRepoId] : undefined;
  if (!list) return "";
  const notes: Array<[string, string | null]> = [];
  for (const a of list) {
    const now = isDrafted(s, a.id);
    if (a.id === s.archivedPage ? !s.archivedPageDrafted : !now) continue;
    notes.push([a.id, now ? clipLine(s.local[a.id]?.draft ?? "") : null]);
  }
  return notes.length ? JSON.stringify(notes) : "";
}

/** an archived worktree by id, whichever project's archive lists it */
export function archivedById(s: Pick<State, "archived">, id: string): ArchivedWorktree | null {
  for (const items of Object.values(s.archived)) {
    const hit = items.find((a) => a.id === id);
    if (hit) return hit;
  }
  return null;
}

/** where the viewed walk can land: every row, and every archived worktree, since a row archived
 * keeps its id into the archive and its page is the place to come back to */
export function viewedReach(s: Pick<State, "rows" | "archived">): Set<string> {
  const reach = new Set(s.rows.map((w) => w.id));
  for (const items of Object.values(s.archived)) for (const a of items) reach.add(a.id);
  return reach;
}

/** what the walk stands on now: the archived page over the row, else the row */
export function viewedCurrent(s: Pick<State, "activeId" | "archivedPage">): string | null {
  return s.archivedPage ?? s.activeId;
}

/** The project a chat belongs to, by the id its log is kept under: a row's, or an archived
 * worktree's, whose chat is read and written to with no row on the rail. What the chat's `@` can
 * name is that project's other worktrees either way. */
export function chatRepoOf(s: Pick<State, "rows" | "archived">, id: string | null | undefined): string | undefined {
  if (!id) return undefined;
  return (rowById(s, id) ?? archivedById(s, id))?.repoId;
}

/** the local without its mark, when the mark is of that kind */
function withoutMark(l: WorktreeLocal, by: ChatMark["by"]): WorktreeLocal {
  if (l.mark?.by !== by) return l;
  const { mark: _mark, ...rest } = l;
  return rest;
}

export const isSubPicker = (o: Overlay) =>
  o.kind === "theme" ||
  o.kind === "appearance" ||
  o.kind === "keep-awake" ||
  o.kind === "git-identity" ||
  o.kind === "agent" ||
  o.kind === "agent-page" ||
  o.kind === "choose-folder" ||
  o.kind === "handoff";

/** what reaches the reducer: terminal frames are routed to the pane, file answers to fileSync, and
 * a file opened from outside the shell, or refused to a link that asked, to its opener, before
 * dispatch (main.tsx) */
export type StoreServerMsg = Exclude<
  ServerMsg,
  | TermServerMsg
  | FileServerMsg
  | { t: "open-path" | "open-loose" | "open-clone" | "open-worktree" | "open-refused" | "loose-written" }
  | { t: "shot-ask" | "press-ask" }
>;

export type Action =
  | { a: "server"; msg: StoreServerMsg }
  /** the last-known machine, read back before any hello: the hello this page would have heard,
   * less what must not read as live, and the chats a person had opened there */
  | { a: "recall"; hello: HelloSnapshot; chats: Record<string, ChatSnapshot> }
  | { a: "connected"; v: boolean; failure?: ConnectFailure | null }
  | { a: "activate"; id: string }
  /** a step of the viewed walk (⌘←/→): the row at `at` in `viewed`, which moves the stand there
   * rather than writing a new entry, as a browser's back does */
  | { a: "viewed-land"; at: number }
  /** keep the ring on a row just marked unread for as long as it stays the one on screen */
  | { a: "hold-unread"; id: string }
  /** start a new worktree: select the project's lead row, whose box drafts one, and put the caret there */
  | { a: "open-draft" }
  /** main's uncommitted changes go into the worktree the box starts */
  | { a: "draft-carry"; v: boolean }
  | { a: "draft-agent"; id: string }
  /** show an archived worktree's page in the centre: what was kept, and the restore button */
  | { a: "open-archived"; id: string }
  | { a: "close-archived" }
  /** show the release notes in the centre: the what's-new chip, or the version row's menu */
  | { a: "open-release-notes" }
  | { a: "close-release-notes" }
  /** switch the shell to another registered repo */
  | { a: "activate-repo"; id: string }
  /** archive-worktree frames went out for these: hide the rows now, move the selection off them */
  | { a: "archive-worktrees"; ids: string[] }
  /** a message went from an archived page with the restore it asks for: show it as sent meanwhile */
  | { a: "sending"; id: string; message: QueuedMessage }
  /** this tab sent a message from the box, which the daemon has taken: the box is empty here too,
   * and the log jumps to its end */
  | { a: "sent-box"; id: string }
  /** this tab sent a message from box `id` while an upload in it was still on its way: the words
   * and the chips move to an outgoing box, which the daemon is told about once the uploads land
   * (outbox.ts). `log` is the row whose log shows it meanwhile. */
  | { a: "hold-send"; id: string; log: string; text: string; frame: HeldFrame }
  /** outgoing box `id` went to the daemon as a message: the box is spent, and the log it was shown
   * on takes the sent placeholder the way a plain send does */
  | { a: "sent-out"; id: string }
  /** outgoing box `id` is taken back into the box the message left, words and chips, to be changed
   * or dropped: an edit from its row, or a chip whose upload failed, said under that box */
  | { a: "unsend"; id: string; notice?: string }
  /** outgoing box `id` is dropped, message and all */
  | { a: "drop-out"; id: string }
  /** this tab answered the agent's ask: the log jumps to its end the way a send does, and the
   * plain box's draft stays, since the ask took the box over without taking what was written in it */
  | { a: "answered"; id: string }
  /** a landing op went out for this worktree: show it working until the shipped frame */
  | { a: "shipping"; id: string; op: ShipOp }
  /** an "open project" request went to the daemon: adopt the repo it adds */
  | { a: "open-repo" }
  /** open the new-project view with what is known; closes any overlay */
  | { a: "new-project"; v: NewProjectState }
  /** change what the view holds: a name typed, a folder chosen, a phase moved */
  | { a: "new-project-set"; v: Partial<NewProjectState> }
  /** a clone was stopped from this page, by its id */
  | { a: "import-stopped"; id: string }
  /** leave the view for the project behind it; with no project there is nowhere to go */
  | { a: "close-new-project" }
  /** the composer took the send the view asked of it, so it is not asked twice */
  | { a: "auto-sent" }
  /** the person took the waiting send back: what was written stays in its box, unsent */
  | { a: "auto-send-clear" }
  /** a message written in an empty project's box before its agent could take it: sent from that
   * box once the agent can, as the one the new-project view left there is */
  | { a: "auto-send-hold"; id: string }
  /** show a clone's progress in the centre (null stops watching) */
  | { a: "watch-import"; id: string | null }
  | { a: "close-editor" }
  /** the editor pane opens this file now; fileSync reads it */
  | { a: "open-file"; v: OpenFile }
  /** the editor pane opens a file from outside every worktree, text in hand; fileSync leaves it alone */
  | { a: "open-loose"; v: OpenLoose }
  /** fileSync: what a read of the open file found, or why it could not read it */
  | { a: "editor-read"; file: FileRef; disk: EditorDisk | null; error?: string }
  /** fileSync: the file changed on disk under unsaved edits (what is there now), or that was settled */
  | { a: "editor-conflict"; file: FileRef; theirs: EditorFile["conflict"] }
  /** switch the open file between its diff and the file */
  /** `marks` goes with the rendered view: whether the page shows what came and went */
  | { a: "editor-view"; v: EditorView; marks?: boolean }
  | { a: "editor-marks"; v: boolean }
  /** fileSync: a save was refused for good, and why; the pane says so above the text */
  | { a: "editor-refused"; file: FileRef; message: string }
  /** fileSync: who last touched each line of the open file, for the version its read found */
  | { a: "editor-blame"; file: FileRef; blame: EditorBlame }
  /** the composer's answer to something that could not be done to this box, read until the next keystroke */
  | { a: "notice"; id: string; text: string }
  /** the daemon could not open a link pressed in this chat, or (null) a link was just pressed and
   * the last refusal is done with */
  | { a: "link-refused"; id: string; v: { href: string; message: string } | null }
  /** the answers so far to the ask on this worktree's box, and the question it is on */
  | { a: "card-draft"; id: string; card: CardDraft }
  /** set the open ask aside: the plain box comes back, the ask stays open for the agent */
  | { a: "card-park"; id: string; cardId: string }
  /** bring the parked ask back into the box */
  | { a: "card-unpark"; id: string }
  /** the question a stop closed takes the box again, or with no `askId` gives it back */
  | { a: "ask-revive"; id: string; askId?: string }
  /** the tab opened `openUrl` */
  | { a: "opened-url" }
  | { a: "set-draft"; id: string; text: string }
  /** what one box holds, text and chips, carried whole into another: the new-project view's box
   * into the project it made, and back again when the project is taken back */
  | { a: "move-box"; from: string; to: string }
  /** someone is looking at this worktree: latch the recap of a stop they have not seen */
  /** the composer's up and down: the draft and where the walk is, in one write */
  | { a: "walk"; id: string; walk: ComposerWalk | null; text: string }
  /** a hit picked in the chats palette: mark its row, and bring it up once the chat has it */
  | { a: "reveal"; id: string; seq: number }
  /** attachments joining a composer box, after whatever is already waiting there, or in place of
   * the chip keyed `over`, or directly behind the chip keyed `after` */
  | { a: "attach"; id: string; items: PendingAttachment[]; over?: string; after?: string }
  /** an upload landed: the placeholder with this key becomes the attachment the daemon now holds */
  | { a: "attached"; id: string; key: string; item: PendingAttachment }
  /** this much of an upload's bytes has gone, in whole percent */
  | { a: "upload-progress"; id: string; key: string; progress: number }
  | { a: "detach"; id: string; key: string }
  | { a: "clear-attachments"; id: string }
  | { a: "hmr"; id: string }
  | { a: "page"; id: string; url?: string; title?: string }
  /** links a preview's page showed, for an app with no route table */
  | { a: "links"; id: string; links: PageLink[] }
  | { a: "drag-files"; v: DropZone | null }
  | { a: "sharing"; v: string | null }
  | { a: "set-picking"; v: PickVerb | false }
  | { a: "set-marking"; v: MarkMode | false }
  | { a: "preview-size"; text: string | null }
  /** open an overlay (closes any other); palettes forget a pending return, sub-pickers keep it */
  | { a: "open"; overlay: Overlay }
  /** close the open overlay; with `back`, reopen the palette a sub-picker came from */
  | { a: "close"; back?: boolean }
  | { a: "choosing-folder"; v: State["choosingFolder"] }
  | { a: "toggle"; overlay: Overlay }
  | { a: "palette-return"; v: State["paletteReturn"] }
  | { a: "toggle-changes" }
  /** open the changes panel if it is shut, and ask it for the keyboard either way; on `tab` if given */
  | { a: "focus-changes"; tab?: ChangesTab }
  | { a: "changes-tab"; v: ChangesTab }
  /** open the changes panel on its message box, the suggested commit message in it, to edit */
  | { a: "edit-commit" }
  | { a: "toggle-chat" }
  /** open the chat panel if it is shut, and ask the composer for the keyboard either way */
  | { a: "focus-chat" }
  /** a worktree walk landed on a row: offer the composer the keyboard, without opening anything */
  | { a: "walked" }
  /** the first greenfield message was sent: the chat goes back to its dock */
  | { a: "show-chat" }
  | { a: "toggle-rail" }
  /** the chat dock, and the rail with it, to the other side of the window */
  | { a: "toggle-chat-side" }
  /** the phone frame's dark theme on black, or back on its own ground */
  | { a: "toggle-black-ground" }
  /** the version chip asked the registry, and waits on its answer */
  | { a: "update-check" }
  | { a: "update-check-settle"; check: UpdateCheck }
  /** pin the worktree panel if it is not, and ask its current row for the keyboard either way */
  | { a: "focus-rail" }
  /** the phone frame goes to a screen it is not on. The only action that moves `screen` on its
   * own: everywhere else it goes with something the person did to the selection, and nothing that
   * moves it may touch a panel flag. */
  | { a: "screen"; to: Screen }
  /** the window's frame changed (a desktop window dragged across the breakpoint). Back on the desk
   * the project's remembered layout is applied: the flags may have drifted while nothing drew them */
  | { a: "frame"; v: Frame }
  /** the window's input changed: hover appeared or went (a tablet's trackpad attached) */
  | { a: "touch"; v: boolean }
  /** the transcript on the phone frame left its end, or came back to it */
  | { a: "reading"; on: boolean }
  /** a field in the box on the phone frame took the caret, or let it go */
  | { a: "typing"; on: boolean }
  /** hold the collapsed rail's peek open while the worktree walk runs, or let it fall closed */
  | { a: "rail-peek"; on: boolean }
  /** open or close the active project's discovered section */
  | { a: "toggle-discovered" }
  | { a: "toggle-committed" }
  | { a: "toggle-turn" }
  /** a folder in the files tab opened or closed by hand */
  | { a: "tree-folder"; worktreeId: string; path: string; open: boolean }
  /** a folder named in the chat: shown in the files tab, opened along with what holds it */
  | { a: "tree-reveal"; worktreeId: string; path: string }
  /** the files were asked for under these keys; the same pair again asks nothing */
  | { a: "files-asked"; worktreeId: string; index: string; disk: string }
  /** open or close the active project's archived section */
  | { a: "toggle-archived" }
  /** open or close the active project's drafts section */
  | { a: "toggle-drafts" }
  /** `file`: the editor pane fills the column or holds the keyboard (ui/Pane.tsx, paneInHand), so
   * the file is what zen gives the window to */
  | { a: "toggle-zen"; file?: boolean }
  /** zen hands the window from the file to the page; the file stays open, off screen with the
   * other panes, and is back in its pane on the way out */
  | { a: "zen-page" }
  | { a: "toggle-terminal" }
  /** open the terminal pane if it is shut, and ask the terminal for the keyboard either way */
  | { a: "focus-terminal" }
  | { a: "toggle-design" }
  /** show this worktree's stream in the terminal pane, opening the pane if it was hidden; `tall`
   * asks for room to read it */
  | { a: "term-stream"; id: string; stream: string; tall?: boolean }
  /** type a command into this worktree's shell, opening the terminal on it */
  | { a: "term-run"; id: string; command: string }
  /** the shell took the command */
  | { a: "term-ran" }
  | { a: "preview-theme"; theme: Theme | null }
  | { a: "system-dark"; v: boolean }
  /** the daemon speaks another protocol than this page (`v` left out, or true); false withdraws
   * it, for another machine's daemon heard again after an update there */
  | { a: "incompatible"; v?: boolean; ahead?: boolean };

/** outgoing boxes are numbered per page load; the id carries the tab as well, so two tabs never
 * name the same box */
let outSeq = 0;

/** the send's placeholder is spent: the row speaks for itself, or the message came back */
function settled(l: WorktreeLocal): WorktreeLocal {
  if (!l.sending) return l;
  const { sending: _spent, ...rest } = l;
  return rest;
}

/** A refusal ends the wait it answers: the row it names, or every row when it names none. */
function notSending(s: State, id?: string): State {
  const ids = Object.keys(s.local).filter((k) => s.local[k]?.sending && (!id || k === id));
  if (ids.length === 0) return s;
  const local = { ...s.local };
  for (const k of ids) local[k] = settled(local[k]!);
  return { ...s, local };
}

/** A send's placeholder follows its message: onto the row made for it when that is a new one
 * (main as the lead has no row to become the task), and gone from any row whose agent has the
 * turn, since the log says busy on its own from there. Words the chat does not have yet stay
 * until it does: the status can outrun the message, and the bubble must not blink out between. */
function withSending(local: State["local"], rows: WorktreeStatus[], from: string | null, made: string | undefined) {
  let out = local;
  const held = from ? out[from]?.sending : undefined;
  if (held && from && made && made !== from) {
    const there = out[made] ?? EMPTY_LOCAL;
    // the agent's copy may already be in the new row's chat, and then only the mark is owed
    const sending = there.chat.some((i) => i.kind === "user") ? { at: held.at } : held;
    out = { ...out, [from]: settled(out[from]!), [made]: { ...there, sending } };
  }
  for (const w of rows) {
    const l = out[w.id];
    if (l?.sending && !l.sending.message && isBusy(w.agent)) out = { ...out, [w.id]: settled(l) };
  }
  return out;
}

function withLocal(s: State, id: string, fn: (l: WorktreeLocal) => WorktreeLocal): State {
  return { ...s, local: { ...s.local, [id]: fn(s.local[id] ?? EMPTY_LOCAL) } };
}

/** `running` for the chat as it stands: the head call keeps its stamp, a new head takes one now,
 * and no open call clears it. The head moves only when a call opens or closes, so this is read on
 * those events and on a transcript arriving whole, never on a streamed token. */
function runningOf(chat: ChatItem[], was: WorktreeLocal["running"]): WorktreeLocal["running"] {
  // a call held open for a command running in the background is not one the agent waits on
  const head = chat.find(
    (i): i is Extract<ChatItem, { kind: "tool" }> => i.kind === "tool" && !i.done && !i.parentToolId && !i.background,
  );
  if (!head) return undefined;
  return was?.id === head.id ? was : { id: head.id, at: Date.now() };
}

/** The box's answers and the parked ask belong to one card. A new card starts over and takes the box
 * back from a parked or a revived one; the close of the card they belong to ends them; anything
 * else leaves them be. A stop closes the ask and keeps its answers, since the question can still
 * be answered as a message. A card that expired was closed by a restart or by the idle clock, not
 * by a press, so it comes back revived, open in the box, the way the person left it; a cancelled one was stopped
 * on purpose and waits folded. Toyon's own handoff card is one of these: its note is the box's
 * draft, and it closes with the go or the decline that answers it. */
function askSettled(l: WorktreeLocal, ev: AgentEvent): WorktreeLocal {
  const asked =
    ev.type === "agent-question" ||
    ev.type === "agent-permission" ||
    (ev.type === "handoff-proposed" && !ev.held) ||
    ev.type === "handoff-shown";
  const closed =
    ev.type === "agent-ask-end" || ev.type === "handoff-go" || ev.type === "handoff-declined" ? ev.id : null;
  if (!asked && !closed) return l;
  const stopped = ev.type === "agent-ask-end" && stoppedBy(ev.outcome);
  const expired = ev.type === "agent-ask-end" && ev.outcome === "expired" ? ev.id : null;
  const { card, cardParked, askRevived, ...rest } = l;
  return {
    ...rest,
    ...(card && !asked && (card.id !== closed || stopped) ? { card } : {}),
    ...(cardParked && !asked && cardParked !== closed ? { cardParked } : {}),
    ...(expired ? { askRevived: expired } : askRevived && !asked ? { askRevived } : {}),
  };
}

/** a line of toyon's own on a worktree's chat: what the daemon answered about it, kept where the
 * work is read rather than shown for a moment somewhere else */
function noteChat(s: State, id: string, item: ChatItem): State {
  return withLocal(s, id, (l) => ({ ...l, chat: [...l.chat, item], chatAt: Date.now() }));
}

/** a failure answers on the worktree's chat, and opens the chat if it was shut: the answer is the
 * whole point of the press that got it */
function noteError(s: State, id: string, text: string): State {
  return noteChat(revealChat(s), id, { kind: "error", text });
}

/** a failure with no worktree to answer on (a project, a found row's sync) goes under the
 * composer on screen, the box the person is at */
function noticeOnScreen(s: State, text: string): State {
  const box = composerBoxOf(worktreeById(s, s.activeId));
  return box ? withLocal(revealChat(s), box, (l) => ({ ...l, notice: text })) : s;
}

/** where a worktree's failure is read: its chat, the lead's included, since its log is on screen
 * under the draft's intro; one with no row (main's while a spare stands for it) goes under the
 * box on screen */
function answerFor(s: State, id: string, text: string): State {
  const row = worktreeById(s, id);
  if (!row) return noticeOnScreen(s, text);
  return noteError(s, id, text);
}

/** a sub-picker closed with `back`: reopen the palette it came from (its query rides along in paletteReturn) */
function paletteBack(s: State, back: boolean | undefined): Pick<State, "overlay" | "paletteReturn"> {
  const r = s.paletteReturn;
  if (!back || !r) return { overlay: null, paletteReturn: null };
  return { overlay: { kind: r.mode }, paletteReturn: r };
}

/** landing on a project paints the layout it was left in; one that has never been laid out adopts
 * whatever is on screen, so the switch itself moves nothing. The adoption is the desk's alone: on
 * the phone the flags describe no layout, and a first layout written from them would be the desk's
 * to inherit. */
function enterRepo(s: State): State {
  const id = s.activeRepoId;
  if (!id) return s;
  const remembered = s.layouts[id];
  if (remembered) return applyLayout(s, remembered);
  return s.frame === "desk" ? { ...s, layouts: { ...s.layouts, [id]: s.layout } } : s;
}

/** the first-diff auto-open is the one thing that opens a panel without anyone asking, so it is
 * the one thing the layout must not learn from: it would outlive the diff that prompted it */
function guessed(action: Action): boolean {
  return action.a === "server" && action.msg.t === "git-status";
}

/** a draft with nothing chosen yet: one worktree, the daemon's default agent */
function freshDraft(s: State): Draft {
  return { agent: s.defaultAgent };
}

/** The lead row's box always starts a worktree: the provisional row is not a task until something
 * is sent to it, and main has no agent of its own. So while the lead is the row on screen a draft
 * is open. Not on a first-run screen, which sends its first message from the centre, and not under
 * an archived worktree's page, which is about something else. Checked after every action, so a
 * snapshot, a reload or a click that lands on the lead opens it the same way, and leaving it for
 * anything else drops it, the send included: the row becomes the task under the same id, and what
 * was chosen (moving main's changes) is spent. */
function withLauncher(s: State): State {
  const active = worktreeById(s, s.activeId);
  const launching = !!active && isLead(active.worktree) && !s.archivedPage && !isFirstRun(s);
  if (launching) return s.draft ? s : { ...s, draft: freshDraft(s) };
  return s.draft ? { ...s, draft: null } : s;
}

/** The archived page goes, and a file of its worktree open in the editor goes with it: that file is
 * only in git, read through the page. A restore lists the id as a row again, and the file stays. */
function closeArchivedPage(s: State): State {
  const id = s.archivedPage;
  const orphaned = id !== null && s.editor?.worktreeId === id && worktreeById(s, id) === null;
  return { ...s, archivedPage: null, ...(orphaned ? { editor: null } : {}) };
}

/** An active row that is not of the rail's project and that the rail no longer lists: a guest
 * whose origin was removed or archived, or whose own project was forgotten. The selection stayed
 * on it through the frame (its row is still listed, so the frame kept it), and the rail would show
 * nothing marked, so it lands where the rail's project lands. */
function strayed(s: State): State {
  const rail = s.activeRepoId;
  if (!rail) return s;
  const active = worktreeById(s, s.activeId);
  if (!active || active.repoId === rail || onRail(active, rail, liveRows(s.rows, s.archiving), s.lent)) return s;
  return activate(s, landingIn(s, rail));
}

/** The devices asking to be let in, as the daemon last said. A knock not seen before is a person
 * who just did something on another device and is now looking here for the answer, so it opens
 * the devices card where nothing else is open; one already open keeps its place, and the card lists
 * what waits whenever it is opened. On a first connect nothing was seen before, so a device that
 * waited through the connect opens it too. */
function withKnocks(s: State, knocks: Knock[], letIn: boolean): State {
  const fresh = knocks.some((k) => !s.knocks.some((o) => o.id === k.id));
  const next = { ...s, knocks, letIn };
  return fresh && next.overlay === null ? reducer(next, { a: "open", overlay: { kind: "devices" } }) : next;
}

/** a desk offers the phone card once this machine has a public name, or Tailscale could give it
 * one; a phone showing the address would be asking itself to scan */
export const canOfferPhone = (s: Pick<State, "frame" | "remote" | "tailscale">): boolean =>
  s.frame === "desk" && (s.remote !== null || s.tailscale?.state === "ready");

/** what a hand does to a panel's place in the layout: zen on a file has every panel off screen,
 * so one of these from there ends zen (reducer) */
const PANEL_MOVES: ReadonlySet<Action["a"]> = new Set<Action["a"]>([
  "toggle-chat",
  "toggle-changes",
  "toggle-rail",
  "toggle-terminal",
  "toggle-design",
]);

/** how a hand lands on a row or an archived page: a chord, a palette's pick, a press */
const LANDINGS: ReadonlySet<Action["a"]> = new Set<Action["a"]>([
  "activate",
  "viewed-land",
  "open-draft",
  "open-archived",
]);

export function reducer(s: State, action: Action): State {
  let next = withLauncher(strayed(reduce(s, action)));
  // one that landed nowhere (a step onto a row since gone) is the state as it was
  if (LANDINGS.has(action.a) && next !== s) next = { ...next, showRow: s.showRow + 1 };
  // a hold is only for the row it was made on: selecting anything else, however it happened, ends it
  if (next.unreadHold !== null && next.activeId !== next.unreadHold) next = { ...next, unreadHold: null };
  // zen on a file is the file at the window's size, and the rest of the shell still answers:
  // asking for a panel or the keyboard in one, moving to another row, or the file going any way
  // but closed by hand ends zen, so what was asked for is in sight. Checked here, so a chord, a
  // palette's command and the editor's own keys all count.
  if (zenShowsFile(s) && next.zen) {
    const asked =
      PANEL_MOVES.has(action.a) ||
      next.activeId !== s.activeId ||
      next.focusChat !== s.focusChat ||
      next.focusChanges !== s.focusChanges ||
      next.focusRail !== s.focusRail ||
      next.focusTerm !== s.focusTerm ||
      (!next.editor && action.a !== "close-editor");
    if (asked) next = { ...next, zen: false };
  }
  // the file zen gave the window to is closed, or zen is over: the window is the page's, and a
  // file opened after that is a pane again, off screen with the rest
  if (next.zenFile && !(next.zen && next.editor)) next = { ...next, zenFile: false };
  // the page is for an item in the project on screen: the item restored or deleted, or the project
  // switched under it, and it is gone. Checked here, so every list refresh and repo move counts.
  // A restore lists the row before the archive list catches up, and the page ends on the row: its
  // chat carries on as the row's, under the same id. A row this tab is archiving is the other way
  // round: it is in the archive from the press and listed by the daemon until its directory is
  // gone, and its page is up meanwhile.
  const paged = next.archivedPage;
  if (
    paged !== null &&
    (archivedPageOf(next) === null || (worktreeById(next, paged) !== null && !next.archiving.includes(paged)))
  ) {
    next = closeArchivedPage(next);
  }
  // every open/close routes through here, so the layout is remembered in one place rather than in
  // the dozen actions (a chord, a rail click, a dropped file) that move it. Only on the desk: the
  // panels are its layout, and on the phone nothing draws them, so a flag flipped there (from the
  // row menu, or the palette) is not a layout anyone chose
  if (next.activeRepoId !== s.activeRepoId) next = enterRepo(next);
  else if (next.frame === "desk" && next.activeRepoId && !guessed(action) && next.layout !== s.layout) {
    next = { ...next, layouts: { ...next.layouts, [next.activeRepoId]: next.layout } };
  }
  if (
    next.rows === s.rows &&
    next.activeRepoId === s.activeRepoId &&
    next.archiving === s.archiving &&
    next.lent === s.lent
  ) {
    return next;
  }
  return {
    ...next,
    visible: visibleOf(next.rows, next.activeRepoId, next.archiving, next.lent),
    visibleDiscovered: visibleDiscoveredOf(next.rows, next.activeRepoId),
  };
}

function reduce(s: State, action: Action): State {
  switch (action.a) {
    case "connected":
      // a retry's bare close keeps the last diagnosis: the probe that follows replaces it, and
      // showing "connecting" in between would flicker the pane on every backoff. A null withdraws
      // it: one made while the page was hidden says nothing about now.
      return {
        ...s,
        connected: action.v,
        connectFailure: action.v ? null : action.failure === undefined ? s.connectFailure : action.failure,
        local: action.v ? s.local : forgetListings(s.local),
      };
    case "activate": {
      // the phone goes with the selection: choosing a row is choosing to read it, and the chat is
      // where a row is read and answered; its app is one tab away. Set here and not inside
      // activate(), which every worktrees frame runs to keep the selection valid, and which would
      // pull the phone off the list at the moment it is being read.
      return {
        ...activate(s, action.id),
        viewed: pushViewed(s.viewed, viewedCurrent(s), action.id),
        carryTo: null,
        screen: action.id ? "chat" : "home",
      };
    }
    case "viewed-land": {
      const id = s.viewed.ids[action.at];
      if (id === undefined) return s;
      const viewed = { ...s.viewed, at: action.at };
      if (s.rows.some((w) => w.id === id)) return { ...activate(s, id), viewed, carryTo: null, screen: "chat" };
      // an entry that went while the walk stood still is stepped over by the key (viewedStep); one
      // that went between the step and this frame is nowhere to land
      const arch = archivedById(s, id);
      if (!arch) return s;
      return { ...openArchivedIn(s, arch), viewed };
    }
    case "open-draft": {
      // not on an empty project: a worktree off the root commit would take the scaffold to a
      // branch while main stayed blank. Nor from the new-project view, over a project not on screen.
      if (isFirstRun(s)) return s;
      const lead = leadOf(s, s.activeRepoId)?.id ?? null;
      if (!lead) return s;
      // the chat is where the draft is written, so it has to be on screen; a palette the chord was
      // pressed over would sit in front of it. The launcher rule in `reducer` makes the draft itself.
      return revealChat({
        ...activate(s, lead),
        viewed: pushViewed(s.viewed, viewedCurrent(s), lead),
        carryTo: lead,
        overlay: null,
        paletteReturn: null,
        focusChat: s.focusChat + 1,
        screen: "chat",
      });
    }
    case "draft-carry":
      return s.draft ? { ...s, draft: { ...s.draft, carry: action.v } } : s;
    case "draft-agent":
      return s.draft ? { ...s, draft: { ...s.draft, agent: action.id } } : s;
    case "open-archived": {
      // a page opened by hand is a place in the viewed walk, like a row chosen: one step back is
      // the row it opened over
      const arch = archivedById(s, action.id);
      if (!arch) return s;
      return { ...openArchivedIn(s, arch), viewed: pushViewed(s.viewed, viewedCurrent(s), action.id) };
    }
    case "close-archived": {
      if (!s.archivedPage) return s;
      // escape's close goes back to the row underneath, which is a step of its own: a step back
      // from there reopens the page
      const closed = closeArchivedPage(s);
      return s.activeId ? { ...closed, viewed: pushViewed(s.viewed, s.archivedPage, s.activeId) } : closed;
    }
    case "open-release-notes": {
      // the new-project view stands for every pane, and its draft is not dropped for a chip
      if (s.newProject) return s;
      // the press is the one offer: seen is for the page, not for the version. The card that
      // offered it closes with it, and a file open under it belongs to what was on screen.
      return { ...s, notesPage: true, notesSeen: true, overlay: null, paletteReturn: null, editor: null };
    }
    case "close-release-notes":
      return s.notesPage ? { ...s, notesPage: false } : s;
    case "sending":
      return withLocal(s, action.id, (l) => ({ ...l, sending: { message: action.message, at: Date.now() } }));
    case "sent-box":
      // a walk that ended in a send is over, and the message answers whatever was said under the box
      return withLocal(s, action.id, ({ notice: _notice, ...l }) => ({
        ...withoutMark(l, "walk"),
        draft: "",
        attachments: [],
        sent: (l.sent ?? 0) + 1,
      }));
    case "answered":
      return withLocal(s, action.id, (l) => ({ ...l, sent: (l.sent ?? 0) + 1 }));
    case "hold-send": {
      const from = s.local[action.id];
      if (!from) return s;
      const id = outBoxId(s.clientId, ++outSeq, action.id);
      const held: WorktreeLocal = {
        ...EMPTY_LOCAL,
        draft: action.text,
        attachments: from.attachments,
        outgoing: { frame: action.frame, log: action.log },
      };
      // the box is taken the way a send takes it, short of the count: the daemon has not had
      // this message, so the syncs still owe it the box emptying
      const taken = withLocal(s, action.id, ({ notice: _notice, ...l }) => ({
        ...withoutMark(l, "walk"),
        draft: "",
        attachments: [],
      }));
      return {
        ...taken,
        local: { ...taken.local, [id]: held },
        outbox: [...s.outbox, { id, log: action.log, kinds: from.attachments.map((a) => a.kind) }],
      };
    }
    case "sent-out": {
      const box = s.local[action.id];
      const out = box?.outgoing;
      if (!box || !out) return s;
      // the daemon empties the box as the frame arrives, so nothing here is owed for it
      const { [action.id]: _spent, ...local } = s.local;
      const next: State = { ...s, local, outbox: s.outbox.filter((e) => e.id !== action.id) };
      const text = box.draft;
      const attachments = box.attachments.length ? settledInputs(box.attachments) : undefined;
      const counted = (l: WorktreeLocal) => ({ ...l, sent: (l.sent ?? 0) + 1 });
      // a restore or a take-over lists its row at once, so the message is a plain send into a row
      // with no turn; a take-over's goes with the selection to the row the daemon lists for it
      if (out.frame.t === "restore-worktree" || out.frame.t === "adopt-worktree")
        return withLocal(next, out.log, (l) => ({
          ...counted(l),
          sending: { message: { text, attachments }, at: Date.now() },
        }));
      // an ask's answer has no bubble of its own: the card closes when the agent has it
      if (out.frame.t === "agent-answer") return withLocal(next, out.log, counted);
      // as at a plain send: the message joins the turn or the queue, and the log draws it from
      // there; a worktree still being made has no turn to be in
      const waits = out.frame.t === "chat" && sendWaits(s, out.log);
      return withLocal(next, out.log, (l) =>
        waits ? counted(l) : { ...counted(l), sending: { message: { text, attachments }, at: Date.now() } },
      );
    }
    case "unsend": {
      const box = s.local[action.id];
      const source = outBoxOf(action.id)?.source;
      if (!box?.outgoing || !source) return s;
      // the record goes; the syncs tell the daemon a box gone from here is empty
      const { [action.id]: _back, ...local } = s.local;
      const next: State = { ...s, local, outbox: s.outbox.filter((e) => e.id !== action.id) };
      // back the way the daemon puts a message back: the words only into an empty box, since
      // anything typed there since is newer; the chips ahead of anything attached since
      return withLocal(revealChat(next), source, (l) => ({
        ...l,
        draft: l.draft || box.draft,
        attachments: [...box.attachments, ...l.attachments],
        ...(action.notice ? { notice: action.notice } : {}),
      }));
    }
    case "drop-out": {
      if (!s.local[action.id]?.outgoing) return s;
      const { [action.id]: _dropped, ...local } = s.local;
      return { ...s, local, outbox: s.outbox.filter((e) => e.id !== action.id) };
    }
    case "archive-worktrees": {
      const ids = action.ids.filter((id) => !s.archiving.includes(id) && worktreeById(s, id));
      if (ids.length === 0) return s;
      // the row leaves the list and lands in the archive in the same press: the daemon's own row
      // takes its place once the record is written, a second or three later
      const now = Date.now();
      let archived = s.archived;
      for (const id of ids) {
        const w = worktreeById(s, id);
        if (w) archived = { ...archived, [w.repoId]: [asArchived(w, now), ...(archived[w.repoId] ?? [])] };
      }
      const hidden = { ...s, archiving: [...s.archiving, ...ids], archived };
      if (!s.activeId || !ids.includes(s.activeId)) return hidden;
      // the selection leaves with the row. The rows above it are looked at first, nearest first,
      // and the rows below only when nothing above qualifies: the rail is ordered by last send,
      // so above is the work touched more recently, and below is what has been left to sit, which
      // nothing short of an empty top half pulls into focus. On each side the same ladder: a row
      // waiting on an answer, since its agent is stuck until someone replies; then, archiving
      // being tidying up, a row that is done too, wearing the landed dot; then the rest of what
      // the rail owes the person, a row unseen or working; then a row whose app is up, a task
      // that is open and can be carried on. Every rung is a row with something live under it: a
      // landed row gone to sleep is quiet, and it archives itself once nothing holds it, so one
      // still on the rail is held by a draft or by edits and is not the next thing to tidy. With
      // nothing on either side, the lead, whose box starts the next worktree.
      const from = s.visible.filter((w) => w.id === s.activeId || !hidden.archiving.includes(w.id));
      const at = from.findIndex((w) => w.id === s.activeId);
      const ladder: ((w: OwnedWorktree) => boolean)[] = [
        (w) => w.agent === "waiting",
        (w) => canArchive(w.worktree) && dotClass(w) === "landed",
        (w) => !!w.unseen,
        (w) => w.agent === "working",
        (w) => !isLead(w.worktree) && dotClass(w) === "running",
      ];
      const side = (pick: (hit: (w: OwnedWorktree) => boolean) => OwnedWorktree | undefined) => {
        for (const hit of ladder) {
          const w = pick(hit);
          if (w) return w.id;
        }
        return undefined;
      };
      const above = side((hit) => from.findLast((w, i) => i < at && hit(w)));
      const below = () => side((hit) => from.find((w, i) => i > at && hit(w)));
      const next = activate(hidden, above ?? below() ?? landingIn(hidden, s.activeRepoId));
      // the phone shows one worktree at a time, so a jump there is a screen the person never asked
      // for: the row goes and the list is what is left, where they pick the next one themselves
      return s.frame === "phone" ? { ...next, screen: "home" } : next;
    }
    case "shipping": {
      // one op per worktree at a time: the daemon serializes them under the repo lock anyway,
      // and a second press before the answer is the double-click this state exists to absorb
      // any row: a found worktree can be synced, and its dot shows the op the same way; and a
      // trunk, whose pull is pressed under the lead's box
      if (s.shipping[action.id] || !(rowById(s, action.id) || isTrunk(s, action.id))) return s;
      return { ...s, shipping: { ...s.shipping, [action.id]: { op: action.op, sent: true } } };
    }
    case "activate-repo": {
      if (!repoById(s, action.id)) return s;
      // choosing a project is leaving the new-project view for it, the project behind it included
      const left = s.newProject ? { ...s, newProject: null } : s;
      if (action.id === s.activeRepoId) return left;
      const id = landingIn(left, action.id);
      // an explicit switch beats a pending one: a clone can take minutes, and its repo arriving
      // afterwards must not yank the person out of whatever they moved to in the meantime
      // a loan is a rail's: the next rail starts with none
      return { ...activate(left, id), carryTo: null, activeRepoId: action.id, lent: null, pendingOpen: false };
    }
    case "open-repo":
      return { ...s, pendingOpen: true };
    case "new-project":
      return handBack({
        ...s,
        newProject: action.v,
        overlay: null,
        paletteReturn: null,
        previewTheme: null,
        editor: null,
        notesPage: false,
      });
    case "new-project-set": {
      if (!s.newProject) return s;
      // an edit answers the last refusal; the view moving phase on its own does not
      const edited = "name" in action.v || "parent" in action.v || "url" in action.v || "mode" in action.v;
      const { error: _error, ...page } = s.newProject;
      return { ...s, newProject: { ...(edited ? page : s.newProject), ...action.v } };
    }
    case "import-stopped":
      // the clone this page's message was waiting on was stopped here: the words go back to the box
      return s.cloneCarry?.importId === action.id ? returnCarry(s) : s;
    case "close-new-project":
      // with no project behind it, the view is the only thing there is to show
      return s.newProject && s.repos.length > 0 ? { ...s, newProject: null, choosingFolder: false } : s;
    case "auto-sent":
    case "auto-send-clear":
      return s.autoSend ? { ...s, autoSend: null } : s;
    case "auto-send-hold":
      return { ...s, autoSend: action.id };
    case "watch-import":
      return handBack({
        ...s,
        activeImportId: action.id,
        // letting go of a first project's clone, stopped or left running, leaves no project to
        // stand on: the view is what there is again
        newProject: s.newProject ?? (action.id === null && s.repos.length === 0 ? firstProject() : null),
      });
    case "close-editor":
      return { ...s, editor: null };
    case "open-file": {
      const v = action.v;
      const e = s.editor;
      // the file already open keeps its text and view on screen while its fresh read is out
      const same = e && sameFile(e, v) ? e : null;
      const line = v.line && placeLine(s, v.worktreeId, v.path, v.line);
      return {
        ...s,
        editor: {
          worktreeId: v.worktreeId,
          path: v.path,
          ...(v.ref ? { ref: v.ref } : {}),
          ...(v.since ? { since: v.since } : {}),
          view: v.view ?? same?.view ?? null,
          marks: v.view ? false : (same?.marks ?? true),
          ...((v.picked ? v.view === "preview" : e?.reads) ? { reads: true } : {}),
          seq: v.seq,
          disk: same?.disk ?? null,
          ...(line ? { line } : {}),
          ...(v.piece ? { piece: v.piece } : {}),
          focus: v.focus,
          conflict: same?.conflict ?? null,
          blame: same?.blame ?? null,
        },
      };
    }
    case "open-loose": {
      const v = action.v;
      // the text is the disk: both sides the same, so there is no diff to show, and no version,
      // since nothing here compares a save against what it read
      const disk: EditorDisk = {
        before: v.text,
        after: v.text,
        version: null,
        writable: (v.source.kind === "handle" || v.source.kind === "grant") && !v.tooLarge && !v.binary,
        binary: v.binary,
        tooLarge: v.tooLarge,
      };
      return {
        ...s,
        editor: {
          worktreeId: v.worktreeId,
          path: v.name,
          view: readingView(v.name),
          marks: false,
          seq: v.seq,
          disk,
          focus: true,
          conflict: null,
          // no read follows, so no blame follows either
          blame: null,
          loose: { source: v.source },
        },
      };
    }
    case "editor-read": {
      const e = s.editor;
      // a loose file named like a worktree file is another file, and no read is ever out for it
      if (!e || e.loose || !sameFile(e, action.file)) return s;
      const disk = action.disk;
      if (!disk) {
        // a pane with nothing in it yet has nothing to show, so it closes; one with text keeps it.
        // Why goes on the worktree's chat either way, since the pane may be the thing that is gone.
        const said = noteError(s, e.worktreeId, action.error ?? `could not read ${e.path}`);
        return e.disk ? said : { ...said, editor: null };
      }
      // With no view asked for, a changed file opens on its diff and an unchanged one has none to
      // show, so it opens to be read. A markdown file's diff is its page with what came and went
      // marked on it (`marks`), so a changed one opens rendered and its text is a press away in
      // the pane's head. A file with nothing on the other side (new to the branch) is
      // never shown as its diff: that would be every line added, which the changes row already says,
      // over a phantom removed line that Monaco draws for the empty side.
      // Someone who picked the rendered view is reading the changes, not comparing them, and is
      // not sent back to the diff by every row: a file that renders opens rendered until they
      // pick another view.
      const reading = readingView(e.path);
      const held = e.reads && reading === "preview" ? reading : null;
      const compared = renderedAs(e.path) === "markdown" ? "preview" : "diff";
      const view =
        disk.before === ""
          ? e.view && e.view !== "diff"
            ? e.view
            : reading
          : (e.view ?? held ?? (disk.before === disk.after ? reading : compared));
      return { ...s, editor: { ...e, view, disk } };
    }
    case "editor-conflict": {
      const e = s.editor;
      return e && !e.loose && sameFile(e, action.file) ? { ...s, editor: { ...e, conflict: action.theirs } } : s;
    }
    case "editor-view":
      // the line was a one-time jump; past a switch the editor carries its own place, and a line
      // kept for the diff view would land inside a collapsed region the next time the file is read.
      // A page asked for with nothing said about its marks is the page as it is.
      return s.editor
        ? {
            ...s,
            editor: {
              ...s.editor,
              view: action.v,
              marks: action.marks ?? false,
              reads: action.v === "preview",
              line: undefined,
            },
          }
        : s;
    case "editor-marks":
      return s.editor ? { ...s, editor: { ...s.editor, marks: action.v } } : s;
    case "editor-refused": {
      const e = s.editor;
      if (!e || !sameFile(e, action.file)) return s;
      // a loose file has no fresh read to come back writable from, so the text locks with the note
      const disk = e.loose && e.disk ? { ...e.disk, writable: false } : e.disk;
      return { ...s, editor: { ...e, refused: action.message, disk } };
    }
    case "editor-blame": {
      const e = s.editor;
      return e && !e.loose && sameFile(e, action.file) ? { ...s, editor: { ...e, blame: action.blame } } : s;
    }
    case "notice":
      // the answer is under the box, so the box has to be on screen; said of an outgoing box (an
      // upload that failed, the daemon not answering), it is read under the box the message left
      return withLocal(revealChat(s), outBoxOf(action.id)?.source ?? action.id, (l) => ({ ...l, notice: action.text }));
    case "link-refused":
      return withLocal(s, action.id, ({ refusedLink: _was, ...l }) => (action.v ? { ...l, refusedLink: action.v } : l));
    case "card-draft":
      return withLocal(s, action.id, (l) => ({ ...l, card: action.card }));
    case "card-park":
      return withLocal(s, action.id, (l) => ({ ...l, cardParked: action.cardId }));
    case "card-unpark":
      return withLocal(s, action.id, ({ cardParked: _parked, ...l }) => l);
    case "ask-revive":
      return withLocal(s, action.id, ({ askRevived: _revived, ...l }) =>
        action.askId ? { ...l, askRevived: action.askId } : l,
      );
    case "opened-url":
      return s.openUrl ? { ...s, openUrl: null } : s;
    case "set-draft":
      // a keystroke answers the notice; the box emptying does not, since a refused command
      // empties it on its way to saying why
      return withLocal(s, action.id, (was) => {
        const { notice, ...l } = withoutMark(was, "walk");
        return {
          ...l,
          draft: action.text,
          ...(notice !== undefined && action.text === "" ? { notice } : {}),
        };
      });
    case "move-box":
      return moveBox(s, action.from, action.to);
    case "walk":
      // a walk takes the mark from a reveal, and a walk ending leaves a reveal where it is
      return withLocal(s, action.id, (l) => ({
        ...withoutMark(l, "walk"),
        draft: action.text,
        ...(action.walk ? { mark: { by: "walk" as const, at: action.walk.at, from: action.walk.from } } : {}),
      }));
    case "reveal":
      return withLocal(revealChat(s), action.id, (l) => ({
        ...l,
        mark: { by: "reveal", seq: action.seq, n: l.mark?.by === "reveal" ? l.mark.n + 1 : 1 },
      }));
    case "attach":
      // the chips are the only sign an attachment landed, so one arriving on a collapsed chat opens it
      return withLocal(revealChat(s), action.id, ({ notice: _notice, ...l }) => ({
        // attaching is writing the message, which answers the notice the way typing does
        ...l,
        attachments: attachedOver(l.attachments, action.items, { over: action.over, after: action.after }),
      }));
    case "upload-progress":
      if (!s.local[action.id]?.attachments.some((a) => a.key === action.key && isUploading(a))) return s;
      return withLocal(s, action.id, (l) => ({
        ...l,
        attachments: l.attachments.map((a) => (a.key === action.key ? { ...a, progress: action.progress } : a)),
      }));
    case "attached":
      // a chip taken off while its bytes were on their way stays off
      if (!s.local[action.id]?.attachments.some((a) => a.key === action.key)) return s;
      return withLocal(s, action.id, (l) => ({
        ...l,
        attachments: l.attachments.map((a) => (a.key === action.key ? action.item : a)),
      }));
    case "detach": {
      const less = withLocal(s, action.id, ({ notice: _notice, ...l }) => ({
        ...l,
        attachments: l.attachments.filter((a) => a.key !== action.key),
      }));
      // a chip lost from a message on its way (its upload failed) takes the message back whole,
      // rather than sending it without: the reason follows, under the box it goes back into
      return s.local[action.id]?.outgoing ? reducer(less, { a: "unsend", id: action.id }) : less;
    }
    case "clear-attachments":
      return withLocal(s, action.id, ({ notice: _notice, ...l }) =>
        l.attachments.length ? { ...l, attachments: [] } : l,
      );
    case "hmr":
      return withLocal(s, action.id, (l) => ({ ...l, turn: { ...l.turn, hmr: true } }));
    case "page":
      return withLocal(s, action.id, (l) => ({
        ...l,
        page: { url: action.url ?? l.page.url, title: action.title ?? l.page.title },
      }));
    case "links":
      return withLocal(s, action.id, (l) => {
        const links = mergeLinks(l.links ?? [], action.links);
        return links === l.links ? l : { ...l, links };
      });
    case "drag-files":
      return sameZone(s.dragFiles, action.v) ? s : { ...s, dragFiles: action.v };
    case "sharing":
      return s.sharing === action.v ? s : { ...s, sharing: action.v };
    case "set-picking":
      return { ...s, picking: action.v, marking: action.v ? false : s.marking };
    case "set-marking": {
      if (s.marking === action.v) return s;
      const next = { ...s, marking: action.v, picking: action.v ? false : s.picking };
      // the mark is made over the app, and a phone shows one face at a time: arming it is going
      // to the app's
      return action.v && s.frame === "phone" ? { ...next, screen: "preview", editor: null } : next;
    }
    case "preview-size":
      return s.previewSize === action.text ? s : { ...s, previewSize: action.text };
    case "open":
      // any overlay change drops the theme picker's live preview so the kept theme paints again
      return {
        ...s,
        overlay: action.overlay,
        previewTheme: null,
        paletteReturn: isSubPicker(action.overlay) ? s.paletteReturn : null,
      };
    case "choosing-folder":
      return { ...s, choosingFolder: action.v };
    case "close":
      return { ...s, previewTheme: null, ...paletteBack(s, action.back) };
    case "toggle":
      return s.overlay?.kind === action.overlay.kind
        ? reducer(s, { a: "close" })
        : reducer(s, { a: "open", overlay: action.overlay });
    case "palette-return":
      return { ...s, paletteReturn: action.v };
    case "toggle-changes":
      return { ...withLayout(s, { changes: !s.layout.changes }), changesAuto: false };
    case "focus-changes":
      // an archived page has no strip, so a key naming a tab only opens the panel there: the kept
      // tab is the one the next live worktree shows
      return {
        ...withLayout(s, {
          changes: true,
          changesTab: action.tab && !archivedPageOf(s) ? action.tab : s.layout.changesTab,
        }),
        changesAuto: false,
        focusChanges: s.focusChanges + 1,
      };
    case "changes-tab":
      return withLayout(s, { changesTab: action.v });
    case "edit-commit":
      return { ...withLayout(s, { changes: true }), changesAuto: false, editCommit: s.editCommit + 1 };
    case "toggle-chat":
      // a chat in the centre has no dock to hide or show
      return isChatCentred(s) ? s : withLayout(s, { chat: !s.layout.chat });
    case "focus-chat":
      return { ...revealChat(s), focusChat: s.focusChat + 1 };
    case "walked":
      return { ...s, walked: s.walked + 1 };
    case "show-chat":
      // the phone has no dock to bring back: the reply is read on the chat's screen, which is
      // where the worktree the message starts comes up
      return s.frame === "phone" ? { ...s, screen: "chat" } : revealChat(s);
    case "hold-unread":
      return { ...s, unreadHold: action.id };
    case "toggle-rail":
      return { ...s, railOpen: !s.railOpen };
    case "toggle-chat-side":
      return { ...s, chatSide: s.chatSide === "left" ? "right" : "left" };
    case "toggle-black-ground":
      return { ...s, blackGround: !s.blackGround };
    case "update-check":
      return { ...s, updateCheck: "asking" };
    case "update-check-settle":
      // only the answer that was on the chip: a check asked since then is not this one's to clear
      return s.updateCheck === action.check ? { ...s, updateCheck: null } : s;
    case "focus-rail":
      // asking for the list is asking for it on either frame. railOpen is the rail's pin, which is
      // per browser and not one of the panels a project remembers, so the phone may write it.
      return { ...s, railOpen: true, focusRail: s.focusRail + 1, screen: "home" };
    case "screen":
      // the diff a file opens as lies over whichever tab it came from, so any tab, the one under
      // it included, and the way back are all a way out of it
      if (s.screen === action.to && !s.editor) return s;
      // the code tab is reached to read the work, so arriving at it lands on the changes; the tree
      // and the history are a tap away, and a diff closed over the tab leaves it where it was
      return {
        ...(action.to === "changes" && s.screen !== "changes" ? withLayout(s, { changesTab: "changes" }) : s),
        screen: action.to,
        // a mark is over the app's face, and leaving that face is the phone's way to call it off
        marking: action.to === "preview" ? s.marking : false,
        editor: null,
        left: action.to === "home" && s.screen !== "home" ? { face: s.screen, at: Date.now() } : s.left,
      };
    case "frame": {
      if (s.frame === action.v) return s;
      const next = { ...s, frame: action.v };
      if (action.v !== "desk" || !next.activeRepoId) return next;
      // back on the desk, the layout is the project's remembered one: while the phone drew none of
      // the docks, the row menu and the palette could still have flipped their flags
      const remembered = next.layouts[next.activeRepoId];
      return remembered ? applyLayout(next, remembered) : next;
    }
    case "touch":
      return s.touch === action.v ? s : { ...s, touch: action.v };
    case "reading":
      return s.reading === action.on ? s : { ...s, reading: action.on };
    case "typing":
      return s.typing === action.on ? s : { ...s, typing: action.on };
    case "rail-peek":
      return s.railPeek === action.on ? s : { ...s, railPeek: action.on };
    case "toggle-discovered": {
      const repoId = s.activeRepoId;
      if (!repoId) return s;
      return { ...s, discoveredOpen: { ...s.discoveredOpen, [repoId]: !s.discoveredOpen[repoId] } };
    }
    case "toggle-archived": {
      const repoId = s.activeRepoId;
      if (!repoId) return s;
      return { ...s, archivedOpen: { ...s.archivedOpen, [repoId]: !s.archivedOpen[repoId] } };
    }
    case "toggle-drafts": {
      const repoId = s.activeRepoId;
      if (!repoId) return s;
      return { ...s, draftsOpen: { ...s.draftsOpen, [repoId]: !s.draftsOpen[repoId] } };
    }
    case "toggle-committed": {
      const repoId = s.activeRepoId;
      if (!repoId) return s;
      return { ...s, committedShut: { ...s.committedShut, [repoId]: !s.committedShut[repoId] } };
    }
    case "toggle-turn": {
      const repoId = s.activeRepoId;
      if (!repoId) return s;
      return { ...s, turnOpen: { ...s.turnOpen, [repoId]: !s.turnOpen[repoId] } };
    }
    case "tree-folder": {
      const was = s.treeOpen[action.worktreeId] ?? [];
      if (was.includes(action.path) === action.open) return s;
      const now = action.open ? [...was, action.path] : was.filter((p) => p !== action.path);
      const treeOpen = { ...s.treeOpen };
      if (now.length > 0) treeOpen[action.worktreeId] = now;
      else delete treeOpen[action.worktreeId];
      return { ...s, treeOpen };
    }
    case "tree-reveal": {
      const was = s.treeOpen[action.worktreeId] ?? [];
      // the folder and every folder over it, outermost first, so the row is on screen
      const chain: string[] = [];
      for (let i = action.path.indexOf("/"); i !== -1; i = action.path.indexOf("/", i + 1)) {
        chain.push(action.path.slice(0, i));
      }
      chain.push(action.path);
      const opened = chain.filter((p) => !was.includes(p));
      const treeOpen = opened.length ? { ...s.treeOpen, [action.worktreeId]: [...was, ...opened] } : s.treeOpen;
      return {
        ...withLayout(s, { changes: true, changesTab: "files" }),
        changesAuto: false,
        focusChanges: s.focusChanges + 1,
        treeOpen,
        treeReveal: { worktreeId: action.worktreeId, path: action.path },
      };
    }
    case "files-asked":
      return withLocal(s, action.worktreeId, (l) => ({ ...l, filesFor: { index: action.index, disk: action.disk } }));
    case "toggle-zen":
      // zen gives the window to the page, and a centre that is a chat or a terminal has no page
      // to give it to
      if (!hasPage(s)) return s;
      return { ...s, zen: !s.zen, zenFile: !s.zen && !!action.file && !!s.editor };
    case "zen-page":
      return s.zenFile ? { ...s, zenFile: false } : s;
    case "toggle-terminal":
      return withLayout(s, { term: !s.layout.term });
    case "focus-terminal":
      return { ...withLayout(s, { term: true }), focusTerm: s.focusTerm + 1 };
    case "toggle-design":
      // the pane outlines what it lists in the page; a centre with no page keeps it shut
      return hasPage(s) ? withLayout(s, { design: !s.layout.design }) : s;
    case "term-stream":
      return withLocal(
        { ...withLayout(s, { term: true }), termTall: action.tall ? s.termTall + 1 : s.termTall },
        action.id,
        (l) => ({ ...l, termStream: action.stream }),
      );
    case "term-run":
      // the shell's tab, with the keyboard, since what the command prints may ask for an answer
      return withLocal(
        {
          ...withLayout(s, { term: true }),
          focusTerm: s.focusTerm + 1,
          termRun: { id: action.id, command: action.command },
        },
        action.id,
        (l) => ({ ...l, termStream: SHELL_STREAM }),
      );
    case "term-ran":
      return s.termRun ? { ...s, termRun: null } : s;
    case "preview-theme":
      return { ...s, previewTheme: action.theme };
    case "system-dark":
      return { ...s, systemDark: action.v };
    case "incompatible":
      return action.v === false
        ? { ...s, incompatible: false, daemonAhead: false }
        : { ...s, incompatible: true, daemonAhead: action.ahead === true, connected: false };
    case "server":
      return onServer(s, action.msg);
    case "recall":
      return onRecall(s, action.hello, action.chats);
  }
}

/** a record keyed by worktree id, less the ids no row has any more; the same object when none */
function pruneByRow<T>(byId: Record<string, T>, rows: WorktreeStatus[]): Record<string, T> {
  const entries = Object.entries(byId);
  const kept = entries.filter(([id]) => rows.some((w) => w.id === id));
  return kept.length === entries.length ? byId : Object.fromEntries(kept);
}

/** drop per-worktree records for rows the daemon no longer lists, found rows included: theirs
 * hold git status and history too, and a push arrives on every proc event. Any box with words or
 * an attachment in it stays, since an archived worktree keeps its draft under the same id and the
 * daemon says when one is gone for good. */
function pruneLocal(local: State["local"], rows: WorktreeStatus[], archivedPage: string | null): State["local"] {
  const keep = new Set(rows.map((w) => w.id));
  // the archived page's chat is under an id no row has, for as long as the page is up
  if (archivedPage) keep.add(archivedPage);
  const kept = ([id, l]: [string, WorktreeLocal]) => keep.has(id) || !!l.draft || l.attachments.length > 0;
  const entries = Object.entries(local);
  if (entries.every(kept)) return local;
  return Object.fromEntries(entries.filter(kept));
}

/** A row the daemon has just marked landed, whose frame counts no uncommitted file, was read
 * clean for the mark, so a changes list held from before the frame is older than the mark: the
 * land committed those files. Kept, the box reads it as work left over and offers a check of what
 * is on main until the next status push. A row marked landed with files still counted (or not
 * counted yet) keeps its list: those files rode over the landing and are its own. An edit after
 * the mark arrives as a later push and dirties the list again. */
function landedClean(local: State["local"], before: WorktreeStatus[], rows: WorktreeStatus[]): State["local"] {
  let out = local;
  for (const w of rows) {
    if (!w.worktree?.landed || w.dirty !== 0 || before.some((b) => b.id === w.id && b.worktree?.landed)) continue;
    const l = out[w.id];
    if (!l?.git || l.git.files.length === 0) continue;
    if (out === local) out = { ...local };
    // the land moved HEAD, so the committed list and the turn went with the files; the version
    // stands, so the daemon's next frame lands and one from before the land is dropped
    const { extras: _landed, ...git } = l.git;
    out[w.id] = { ...l, git: { ...git, files: [] } };
  }
  return out;
}

/** The frame over what was held. A core frame carries no counts, so each file keeps the counts
 * the last extras gave it while its status letter stands (an edit that changed the count comes
 * as its own frame); a file new to the list, or with a new letter, waits for the next extras. The
 * committed list and the turn are HEAD's: they stand while it does and go when it moves, and a
 * turn means nothing over a clean tree. */
function mergeGit(held: GitInfo | undefined, msg: GitInfo): GitInfo {
  const { version, files, ahead, behind, unpushed, head } = msg;
  const core: GitInfo = {
    version,
    files,
    ...(ahead === undefined ? {} : { ahead }),
    ...(behind === undefined ? {} : { behind }),
    ...(unpushed === undefined ? {} : { unpushed }),
    ...(head === undefined ? {} : { head }),
  };
  if (msg.extras) return { ...core, extras: msg.extras };
  const before = new Map(held?.files.map((f) => [f.path, f]));
  const carried = files.map((f) => {
    const was = before.get(f.path);
    return was && was.xy === f.xy && was.add !== undefined ? { ...f, add: was.add, del: was.del } : f;
  });
  const kept = held?.extras && held.head === head ? held.extras : undefined;
  const extras = kept && files.length === 0 && kept.turn ? { committed: kept.committed } : kept;
  return { ...core, files: carried, ...(extras ? { extras } : {}) };
}

/** The ranges still good after a frame: none once HEAD moves (every range is against it); on a
 * new tree state, those of the files it lists or the last one listed go, since any of them may
 * have been edited (a status letter and even a count can read the same after an edit); the
 * panel's tier landing over the same state changes no file and keeps them all. */
function rangesKept(
  held: GitInfo | undefined,
  git: GitInfo,
  ranges: WorktreeLocal["changedRanges"],
): WorktreeLocal["changedRanges"] {
  if (!held || held.head !== git.head) return {};
  if (held.version === git.version) return ranges;
  const listed = new Set([...held.files, ...git.files].map((f) => f.path));
  let out = ranges;
  for (const path of Object.keys(ranges)) {
    if (!listed.has(path)) continue;
    if (out === ranges) out = { ...ranges };
    delete out[path];
  }
  return out;
}

/** A new socket may be a new daemon, whose state numbers start over: what is held stays on
 * screen, and its number steps aside so the first frame lands whatever it says. */
function forgetVersions(local: State["local"]): State["local"] {
  let out = local;
  for (const [id, l] of Object.entries(local)) {
    if (!l.git || l.git.version === 0) continue;
    if (out === local) out = { ...local };
    out[id] = { ...l, git: { ...l.git, version: 0 } };
  }
  return out;
}

/** whether a list in hand holds what the one just sent does, in the same order; git lists paths
 * in one order, so the same paths are the same list */
function sameList(held: string[] | undefined, sent: string[]): held is string[] {
  return held !== undefined && held.length === sent.length && held.every((p, i) => p === sent[i]);
}

/** The files after a status: the index's paths in hand, read against it. A status under another
 * index key says the index has moved since the read, so the list stands until the next read
 * lands; one that moves no file in or out keeps the list as it is. */
function withFiles(l: WorktreeLocal): WorktreeLocal {
  if (!l.tracked || !l.git || indexKey(l.git.head, l.git.files) !== l.trackedAt) return l;
  const delta = listingDelta(l.tracked, l.git.files);
  if (delta.key === l.filesDelta) return l;
  return { ...l, files: listedFiles(l.tracked, delta), filesDelta: delta.key };
}

/** A listing asked for before the worktree's first status was asked under no key worth the name,
 * since nothing was known of the commit or the index. That status is the state the listing reads,
 * a moment apart, so the ask is taken as made under it: a tab that opens on the files otherwise
 * reads the whole index twice, the second time for a key that only says what the first lacked. */
function askedUnder(l: WorktreeLocal, git: GitInfo): WorktreeLocal {
  if (!l.filesFor) return l;
  const index = indexKey(git.head, git.files);
  return { ...l, filesFor: { index, disk: diskKey(git.files) }, ...(l.tracked ? { trackedAt: index } : {}) };
}

/** The socket went: a listing asked for and never answered is asked again on the next one. The
 * key is set when the ask goes out, so a reply lost with the socket would otherwise never be. */
function forgetListings(local: State["local"]): State["local"] {
  let out = local;
  for (const [id, l] of Object.entries(local)) {
    if (l.filesFor === undefined) continue;
    if (out === local) out = { ...local };
    const { filesFor: _asked, ...rest } = l;
    out[id] = rest;
  }
  return out;
}

/** the daemon's drafts laid into the boxes, where this tab has not written something of its own:
 * that is what it typed while the socket was down, and it goes to the daemon next */
function withDrafts(local: State["local"], drafts: Record<string, string>): State["local"] {
  let out = local;
  for (const [id, draft] of Object.entries(drafts)) {
    const l = out[id];
    // an outgoing box is the holding tab's alone: this tab's own are folded back into their boxes
    // before the hello reaches here (machine.ts), another tab's are its to send
    if (l?.draft || outBoxOf(id)) continue;
    if (out === local) out = { ...local };
    out[id] = { ...(l ?? EMPTY_LOCAL), draft };
  }
  return out;
}

/** the same for what the daemon holds attached in each box: a box with chips of this tab's own
 * keeps them, and they go to the daemon next */
function withAttachments(local: State["local"], lists: Record<string, AttachmentInput[]>): State["local"] {
  let out = local;
  for (const [id, items] of Object.entries(lists)) {
    const l = out[id];
    if (l?.attachments.length || outBoxOf(id)) continue;
    if (out === local) out = { ...local };
    out[id] = { ...(l ?? EMPTY_LOCAL), attachments: fromInputs(items, []) };
  }
  return out;
}

/** drop the per-project landing spots whose worktree is gone; the fallback is that project's main
 * either way, this just keeps dead ids out of storage */
function pruneLastActive(lastActive: Record<string, string>, rows: WorktreeStatus[]): Record<string, string> {
  const keep = new Set(rows.map((w) => w.id));
  if (Object.values(lastActive).every((id) => keep.has(id))) return lastActive;
  return Object.fromEntries(Object.entries(lastActive).filter(([, id]) => keep.has(id)));
}

/** drop remembered flags for projects the daemon no longer has, so forgetting a project does not
 * leave its key in storage forever */
function pruneByRepo<T>(flags: Record<string, T>, repos: RepoInfo[]): Record<string, T> {
  const keep = new Set(repos.map((r) => r.id));
  if (Object.keys(flags).every((id) => keep.has(id))) return flags;
  return Object.fromEntries(Object.entries(flags).filter(([id]) => keep.has(id)));
}

/** The new-project view, once the project it made has its main row: it gives way to that row's
 * first-run screen, and what was typed and attached on the view moves into that row's box.
 *
 * It goes from there rather than from the view, so the first message of a project made here is the
 * same message as any other first message: the composer's, with its context blocks, the worktree it
 * starts with the chosen model and effort, and the chat dock coming back with the reply. With
 * nothing described, the box is left empty and waiting, which is where a project opened from the
 * terminal starts. */
function settleView(s: State): State {
  return settleCarry(settlePage(s));
}

function settlePage(s: State): State {
  const page = s.newProject;
  if (!page?.repoId || (page.phase !== "creating" && page.phase !== "yielding")) return s;
  const lead = leadOf(s, page.repoId);
  if (!lead) return s;
  const box = localOf(s, NEW_PROJECT_BOX);
  // The box is one draft shared by every window, so a window that only watched the project
  // arrive holds the same words as the one that made it. That one sends them; a second send
  // from here would start a second worktree on the same message.
  if (page.phase === "yielding") return { ...s, newProject: null };
  if (!box.draft.trim() && box.attachments.length === 0) return { ...s, newProject: null };
  return { ...moveBox(s, NEW_PROJECT_BOX, lead.id), newProject: null, autoSend: lead.id };
}

/** words and chips set down in a box that may already hold some: what is there stays, above */
function intoBox(s: State, id: string, draft: string, attachments: WorktreeLocal["attachments"]): State {
  return withLocal(s, id, (t) => ({
    ...t,
    draft: t.draft.trim() ? `${t.draft}\n\n${draft}` : draft,
    attachments: [...t.attachments, ...attachments],
  }));
}

/** The clone the new-project view just started takes what was typed for it out of the view's box,
 * which is the next new project's from here. One at a time: with a message already waiting on
 * another clone, this one's words stay in the box. */
function carryFor(s: State, started: PendingRepo): State {
  const box = localOf(s, NEW_PROJECT_BOX);
  if (s.cloneCarry || (!box.draft.trim() && box.attachments.length === 0)) return s;
  const carry: CloneCarry = {
    importId: started.id,
    path: `${started.parent.replace(/\/+$/, "")}/${started.name}`,
    draft: box.draft,
    attachments: box.attachments,
    repoId: null,
  };
  return { ...withLocal(s, NEW_PROJECT_BOX, (t) => ({ ...t, draft: "", attachments: [] })), cloneCarry: carry };
}

/** the clone became no project: what was typed for it is in the new-project view's box again */
function returnCarry(s: State): State {
  const c = s.cloneCarry;
  if (!c) return s;
  return { ...intoBox(s, NEW_PROJECT_BOX, c.draft, c.attachments), cloneCarry: null };
}

/** The new-project view coming up with a message still held for a clone that is no longer
 * running and became no project: one stopped from another window, which says nothing here. */
function handBack(s: State): State {
  const c = s.cloneCarry;
  if (!s.newProject || !c || c.repoId || s.pending.some((p) => p.id === c.importId)) return s;
  return s.repos.some((r) => r.path === c.path) ? s : returnCarry(s);
}

/** The cloned project is listed: its message goes into its lead row's box once that row is, and
 * is sent from there when that row is the one on screen. Someone who went elsewhere while it
 * cloned finds the words waiting in that project's box, unsent. */
function settleCarry(s: State): State {
  const c = s.cloneCarry;
  if (!c) return s;
  const repo = s.repos.find((r) => (c.repoId ? r.id === c.repoId : r.path === c.path));
  if (!repo) return c.repoId ? returnCarry(s) : s;
  const lead = leadOf(s, repo.id);
  if (!lead) return c.repoId ? s : { ...s, cloneCarry: { ...c, repoId: repo.id } };
  const placed = { ...intoBox(s, lead.id, c.draft, c.attachments), cloneCarry: null };
  return s.activeId === lead.id ? { ...placed, autoSend: lead.id } : placed;
}

/** one box's text and chips into another, leaving the first empty: the chips keep their uploads,
 * which the daemon holds by id and not by box */
function moveBox(s: State, from: string, to: string): State {
  const l = s.local[from];
  if (!l) return s;
  const moved = withLocal(s, to, (t) => ({ ...t, draft: l.draft, attachments: l.attachments }));
  return withLocal(moved, from, (f) => ({ ...f, draft: "", attachments: [] }));
}

/** the stamps with one part as a frame just said it; none before a hello, since the rest of the
 * parts would be empty and the page holds nothing the daemon sent anyway */
function stamped(s: Pick<State, "stamps">, part: keyof Stamps, stamp: string): Stamps | null {
  return s.stamps ? { ...s.stamps, [part]: stamp } : null;
}

/** what the socket says it holds when it opens (`known`): null while nothing the daemon sent is held */
export function knownOf(s: Pick<State, "stamps">): string | null {
  return s.stamps ? encodeKnown(s.stamps) : null;
}

/** an id that names a project's main checkout rather than a row: the pull's target */
function isTrunk(s: Pick<State, "trunks">, id: string): boolean {
  return Object.values(s.trunks).some((t) => t.id === id);
}

/**
 * The hello laid into the state: the rows, the projects and what this page remembers of them,
 * with the selection restored across reloads. `recall` is the same hello built from the last-known
 * machine (snapshot.ts) before any daemon has answered: the page's own facts stay its own (the
 * version it runs, how it was installed, what it is asking about an update, who is knocking, and
 * the new-project view, which a recalled page must never open), nothing is marked heard, and the
 * knocks are not read, since the snapshot carries none.
 */
function onHello(s: State, msg: Extract<StoreServerMsg, { t: "hello" }>, recall: boolean): State {
  // a hello marked same left out what this page already holds, as its `known` said
  const { rows, repos, trunks, visits } = msg.same ? s : msg;
  // restore the previously selected worktree across reloads, a found one included: it is
  // still listed, and its shell and dock are what the person was looking at
  const has = (id: string | null) => !!id && rows.some((w) => w.id === id);
  const hasRepo = (id: string | null) => !!id && repos.some((r) => r.id === id);
  // the project narrows the fallback: a stored repo whose stored worktree is gone still opens
  // on that repo, not on whichever worktree the daemon lists first
  const repoId = hasRepo(s.activeRepoId) ? s.activeRepoId : hasRepo(s.storedRepo) ? s.storedRepo : null;
  const activeId = has(s.activeId) ? s.activeId : has(s.storedActive) ? s.storedActive : landingIn(s, repoId, rows);
  const wt = rows.find((w) => w.id === activeId);
  // the rail the row was read from, when the row is on it: a reload on a guest comes back to
  // the rail it was chosen from, not to the guest's own project
  const onStored = !!repoId && !!wt && isOwned(wt) && onRail(wt, repoId, rows, s.lent);
  const next: State = {
    ...s,
    heard: !recall,
    heardAt: recall ? s.heardAt : Date.now(),
    recalledAt: recall ? s.recalledAt : null,
    stamps: recall ? null : msg.stamps,
    repos,
    rows,
    activeId,
    // a reconnect keeps the loan; a reload on a row owed to this rail takes one out, since the
    // look about to happen clears what lists it
    lent: onStored ? (s.lent === activeId ? s.lent : lentTo(wt ?? null, repoId, rows)) : null,
    activeRepoId: onStored ? repoId : (wt?.repoId ?? repoId ?? repos[0]?.id ?? null),
    trunks,
    archiving: s.archiving.length ? [] : s.archiving,
    shipping: shippingFrom({}, rows, trunks),
    local: forgetVersions(
      pruneLocal(withAttachments(withDrafts(s.local, msg.drafts), msg.attachments), rows, s.archivedPage),
    ),
    lastActive: pruneLastActive(s.lastActive, rows),
    viewed: pruneViewed(s.viewed, viewedReach({ rows, archived: pruneByRepo(s.archived, repos) })),
    treeOpen: pruneByRow(s.treeOpen, rows),
    discoveredOpen: pruneByRepo(s.discoveredOpen, repos),
    archivedOpen: pruneByRepo(s.archivedOpen, repos),
    draftsOpen: pruneByRepo(s.draftsOpen, repos),
    committedShut: pruneByRepo(s.committedShut, repos),
    turnOpen: pruneByRepo(s.turnOpen, repos),
    refs: pruneByRepo(s.refs, repos),
    chats: pruneByRepo(s.chats, repos),
    archived: pruneByRepo(s.archived, repos),
    themes: !recall && msg.themes ? msg.themes : s.themes,
    themePrefs: !recall && msg.themePrefs ? msg.themePrefs : s.themePrefs,
    agents: msg.agents,
    defaultAgent: msg.defaultAgent,
    agentChosen: msg.agentChosen,
    home: msg.home,
    folderDialog: msg.folderDialog,
    keepAwake: msg.keepAwake,
    remote: msg.remote,
    machine: msg.machine,
    managed: msg.managed,
    tailscale: msg.tailscale,
    handed: msg.machines,
    gitIdentity: msg.gitIdentity,
    person: msg.person,
    github: msg.github,
    newProject:
      s.newProject ??
      (!recall && repos.length === 0 && rows.length === 0 && msg.pending.length === 0 ? firstProject() : null),
    pending: recall ? s.pending : msg.pending,
    visits,
    self: recall ? s.self : msg.self,
    update: recall ? s.update : msg.update,
    globalInstall: recall ? s.globalInstall : msg.globalInstall,
    // a check asked of the daemon that went away is never answered
    updateCheck: !recall && s.updateCheck === "asking" ? null : s.updateCheck,
    version: recall ? s.version : msg.version,
    install: recall ? s.install : msg.install,
    macApp: recall ? s.macApp : msg.macApp,
    registry: recall ? s.registry : msg.registry,
    // an import this tab was watching may have finished while it was away
    activeImportId: msg.pending.some((x) => x.id === s.activeImportId) ? s.activeImportId : null,
  };
  return recall ? next : withKnocks(next, msg.knocks, msg.letIn);
}

/** the chat a transcript makes, folded from nothing, or from the chat the events follow: what a
 * backfill and a recall both do */
function chatFrom(
  events: readonly { seq: number; event: AgentEvent }[],
  onto: { chat: ChatItem[]; stop?: StopAt } = { chat: [] },
): { chat: ChatItem[]; usage?: UsageFigures; stop?: StopAt } {
  let chat: ChatItem[] = onto.chat;
  let usage: UsageFigures | undefined;
  let stop = onto.stop ?? null;
  for (const entry of events) {
    chat = applyEvent(chat, entry.event, entry.seq);
    if (entry.event.type === "usage") usage = figuresOf(entry.event);
    stop = stopAfter(stop, entry);
  }
  return { chat, ...(usage ? { usage } : {}), ...(stop ? { stop } : {}) };
}

/**
 * The last-known machine laid in as the hello it was, then each chat a person had opened there.
 * A chat's open calls are closed the way a turn's end closes them, and nothing is running: what is
 * on screen is as it was, and must never count seconds or shimmer. The row the page was left on
 * comes back only when its chat was kept; an empty transcript that never fills is not a screen to
 * come back to, so the list is. A chat whose events this build no longer reads is dropped alone.
 */
function onRecall(s: State, hello: HelloSnapshot, chats: Record<string, ChatSnapshot>): State {
  let next = onHello(s, recalledHello(hello), true);
  next = { ...next, recalledAt: hello.at };
  for (const [id, c] of Object.entries(chats)) {
    if (!next.rows.some((w) => w.id === id)) continue;
    try {
      const { chat, usage, stop } = chatFrom(c.events);
      next = withLocal(next, id, ({ stop: _was, ...l }) => ({
        ...l,
        ...(stop ? { stop } : {}),
        chat: closeOpenCalls(chat),
        chatAt: newestTs(c.events) ?? hello.at,
        running: undefined,
        ...(usage ? { usage } : {}),
        ...(c.draft && !l.draft ? { draft: c.draft } : {}),
      }));
    } catch {
      // a stored event this build does not read: that chat alone is not recalled
    }
  }
  const active = next.activeId;
  if (active && next.screen !== "home" && !(next.local[active]?.chat.length ?? 0)) next = { ...next, screen: "home" };
  return next;
}

function onServer(s: State, msg: StoreServerMsg): State {
  switch (msg.t) {
    case "hello":
      return onHello(s, msg, false);
    case "self": {
      // a build this page saw start and now sees end without a failure is one it is now behind,
      // when there were bundles to build: a land that touched only the daemon runs the same
      // commands and builds nothing. Read off the daemon's frames alone: a hello after a reconnect
      // says nothing about whether the build the page last saw ran to the end or died with the
      // daemon.
      const ended = s.self?.building === true && s.self.rebuild && !msg.self?.building;
      return { ...s, self: msg.self, rebuilt: s.rebuilt || (ended && msg.self?.buildFailed === undefined) };
    }
    case "remote":
      return { ...s, remote: msg.remote, machine: msg.machine };
    case "machines":
      return { ...s, handed: msg.machines };
    case "tailscale":
      return { ...s, tailscale: msg.tailscale };
    case "knocks":
      return withKnocks(s, msg.knocks, msg.letIn);
    case "update":
      return { ...s, update: msg.update };
    case "global-install":
      return { ...s, globalInstall: msg.globalInstall };
    case "update-checked":
      return { ...s, updateCheck: msg.check };
    case "visits":
      return { ...s, visits: { ...s.visits, [msg.repoId]: msg.pages }, stamps: stamped(s, "visits", msg.stamp) };
    case "themes":
      return { ...s, themes: msg.themes, themePrefs: msg.prefs, stamps: stamped(s, "themes", msg.stamp) };
    case "daylight":
      return { ...s, daylight: { dark: msg.dark, until: msg.until } };
    case "keep-awake":
      return { ...s, keepAwake: msg.mode };
    case "agents":
      return { ...s, agents: msg.agents, defaultAgent: msg.defaultAgent, agentChosen: msg.agentChosen };
    case "agent-config": {
      const { t: _t, ...info } = msg;
      return { ...s, agentConfigs: { ...s.agentConfigs, [info.agent]: info } };
    }
    case "pending-repos": {
      const known = new Set(s.pending.map((x) => x.id));
      const started = msg.pending.find((x) => !known.has(x.id));
      // pendingOpen already means "this tab asked for a project to arrive", which is exactly who
      // should be shown the clone: the tabs that did not ask carry on with what they were doing
      const watch = started && s.pendingOpen ? started.id : s.activeImportId;
      // when the watched one finishes, stop watching: the repo it became arrives in the same
      // breath and pendingOpen is what lands on it
      const stillThere = msg.pending.some((x) => x.id === watch);
      // a failed import never becomes a repo, so the flag would otherwise sit armed and make some
      // unrelated project that arrives later steal this tab
      const failed = msg.pending.some((x) => x.id === watch && x.error);
      // a clone the view started is watched in the import pane from here, which takes the slot
      const ours = started && s.pendingOpen && s.newProject?.phase === "creating" ? started : null;
      const next = {
        ...(ours ? carryFor(s, ours) : s),
        pending: msg.pending,
        activeImportId: stillThere ? watch : null,
        pendingOpen: failed ? false : s.pendingOpen,
        newProject: ours ? null : s.newProject,
      };
      // a clone that failed becomes no project, so what was typed for it is the page's again
      const lost = msg.pending.some((x) => x.id === next.cloneCarry?.importId && x.error);
      return lost ? returnCarry(next) : next;
    }
    case "path-entries":
      return {
        ...s,
        paths: { query: msg.query, entries: msg.entries, target: msg.target },
        pathKinds: pathKindsWith(s.pathKinds, msg, s.home),
      };
    case "folder-chosen":
      return { ...s, chosenFolder: { seq: (s.chosenFolder?.seq ?? 0) + 1, folder: msg.folder } };
    case "refs":
      return { ...s, refs: { ...s.refs, [msg.repoId]: { query: msg.query, refs: msg.refs } } };
    case "chat-hits":
      return {
        ...s,
        chats: {
          ...s.chats,
          [msg.repoId]: { query: msg.query, hits: msg.hits, truncated: msg.truncated, asks: msg.asks },
        },
      };
    case "archived": {
      // the daemon lists the archive on any change to it, another row's delete included: a row
      // this tab moved there itself, whose record is still being written, stays ahead of a list
      // that is not yet about it
      const mine = (s.archived[msg.repoId] ?? []).filter(
        (a) => s.archiving.includes(a.id) && !msg.items.some((i) => i.id === a.id),
      );
      const archived = { ...s.archived, [msg.repoId]: mine.length ? [...mine, ...msg.items] : msg.items };
      // A list that names a row this tab is archiving says its record is written: the remove is
      // done, and the rows in hand are behind it. The row leaves them here and not at the next
      // rows frame, since that frame may never show it gone: a message sent while the archive
      // ran brings the worktree back under the same id before the daemon publishes its rows
      // again, and a row still hidden as archiving would stay hidden for good. Listed after
      // this, it is a restored worktree like any other. The stamp no longer vouches for the rows.
      const written = s.archiving.filter((id) => msg.items.some((i) => i.id === id));
      const rows = written.length ? s.rows.filter((w) => !written.includes(w.id)) : s.rows;
      // a worktree deleted from the archive leaves the walk here, where its going is first known
      return {
        ...s,
        archived,
        rows,
        archiving: written.length ? s.archiving.filter((id) => !written.includes(id)) : s.archiving,
        stamps: written.length ? stamped(s, "rows", "") : s.stamps,
        viewed: pruneViewed(s.viewed, viewedReach({ rows, archived })),
      };
    }
    case "draft":
      // this tab wrote it and already has it, maybe with keystrokes since; a walk is showing a sent
      // message in the box, which a draft written elsewhere must not replace; another tab's
      // outgoing box is its own to send
      if (msg.clientId === s.clientId || outBoxOf(msg.boxId)) return s;
      return withLocal(s, msg.boxId, (l) =>
        l.draft === msg.text || l.mark?.by === "walk" ? l : { ...l, draft: msg.text },
      );
    case "attachments":
      // as on a draft: this tab wrote it and already has it
      if (msg.clientId === s.clientId || outBoxOf(msg.boxId)) return s;
      return withLocal(s, msg.boxId, (l) => ({ ...l, attachments: fromInputs(msg.items, l.attachments) }));
    case "repos": {
      const known = new Set(s.repos.map((r) => r.id));
      // one made for a piece was asked for by no tab: it joins the list and takes nobody's view
      const added = msg.repos.find((r) => !known.has(r.id) && !r.forPiece);
      let activeRepoId = s.activeRepoId;
      let pendingOpen = s.pendingOpen;
      let newProject = s.newProject;
      if (added && (pendingOpen || !activeRepoId)) {
        // the project this tab asked to open (or the daemon's first repo ever): switch to it; its
        // worktrees frame follows and the landing rule below picks its main row
        activeRepoId = added.id;
        pendingOpen = false;
        // the view stays up until that main row is listed (see settleView), or the moment between
        // the two frames would show the project with nothing in it
        // Only a window that asked made it: the daemon's first project takes every window's
        // view, and the ones that did not ask give way without sending what is in the box.
        if (newProject && newProject.phase !== "unmaking") {
          newProject = { ...newProject, phase: s.pendingOpen ? "creating" : "yielding", repoId: added.id };
        }
      } else if (!msg.repos.some((r) => r.id === activeRepoId)) {
        activeRepoId = msg.repos[0]?.id ?? null;
      }
      // a project taken back is gone: the view is the person's again, with its name still in it
      if (newProject?.phase === "unmaking" && !msg.repos.some((r) => r.id === newProject?.repoId)) {
        newProject = { ...newProject, phase: "editing", repoId: null };
      }
      if (msg.repos.length === 0 && !newProject) newProject = firstProject();
      // a project made from nothing was committed to, so git has a name and email now, whoever typed them
      const gitIdentity = s.gitIdentity || msg.repos.some((r) => r.made && !known.has(r.id));
      const stamps = stamped(s, "repos", msg.stamp);
      // the daemon drops a forgotten repo's history with the repo and sends no visits frame for
      // it; pruned here, so what this page holds stays what the daemon has
      const visits = pruneByRepo(s.visits, msg.repos);
      if (activeRepoId === s.activeRepoId)
        return settleCarry({ ...s, repos: msg.repos, stamps, visits, pendingOpen, newProject, gitIdentity });
      return settleView({
        ...s,
        repos: msg.repos,
        stamps,
        visits,
        pendingOpen,
        newProject,
        gitIdentity,
        activeRepoId,
        activeId: landingIn(s, activeRepoId),
        editor: null,
      });
    }
    case "worktrees": {
      // the frame names every row and carries the ones that moved; the list is rebuilt from it
      // and what is held, and the stamp is vouched for only when every id was found
      const { rows, complete } = rowsFrom(s.rows, msg);
      const trunks = msg.trunks ?? s.trunks;
      let activeId = s.activeId;
      // the selection holds as long as its row is still listed, found rows included: a push
      // arrives on every proc event and must not bounce the selection back to an owned row
      if (!activeId || !rows.some((w) => w.id === activeId)) {
        activeId = landingIn(s, s.activeRepoId, rows);
      }
      // auto-focus a worktree THIS tab just created (the "prompt spawns a tab" moment); one made
      // from another tab or the CLI stays where it is. A send from the lead row makes the task of
      // that very row, which is already the one on screen: nothing moves.
      const known = new Set(s.rows.map((w) => w.id));
      const mine = (w: WorktreeStatus) => w.worktree?.kind === "worktree" && w.worktree.createdBy === s.clientId;
      const fresh = rows.find((w) => !known.has(w.id) && mine(w));
      if (fresh && s.rows.length > 0) activeId = fresh.id;
      // a pending remove is done once the daemon stops listing the row; one it still lists is
      // still in flight (this frame is as likely another worktree's proc event as the reply)
      const archiving = s.archiving.filter((id) => rows.some((w) => w.id === id));
      return settleView({
        ...activate(
          {
            ...s,
            rows,
            trunks,
            stamps: stamped(s, "rows", complete ? msg.stamp : ""),
            archiving: archiving.length === s.archiving.length ? s.archiving : archiving,
            shipping: shippingFrom(s.shipping, rows, trunks),
            // the bubble moves before the prune: a found row taken over leaves the list as the
            // record takes its place, and the send it carried goes with the selection
            local: pruneLocal(
              withSending(
                landedClean(s.local, s.rows, rows),
                rows,
                s.activeId,
                activeId === fresh?.id ? fresh.id : undefined,
              ),
              rows,
              s.archivedPage,
            ),
            treeOpen: pruneByRow(s.treeOpen, rows),
            // the archive is listed before the frame drops a row archived, so the row stays in reach
            viewed: pruneViewed(s.viewed, viewedReach({ rows, archived: s.archived })),
          },
          activeId,
        ),
        // activate closes the file because choosing a row is leaving it, but a frame that keeps the
        // selection chose nothing: status reads push one whenever a count moves, and one landing
        // between a file opening and its read closed the pane under the person who opened it
        editor: activeId === s.activeId ? s.editor : null,
        // the row this tab's send made comes up behind the app that was on screen
        ...(fresh && activeId === fresh.id ? { carryTo: fresh.id } : {}),
        // nor does it move the rail: a guest whose origin this frame dropped is still listed, so
        // the selection holds, and following its own project would switch the rail under the
        // person; the stray rule lands it inside the rail's project instead
        ...(activeId === s.activeId ? { activeRepoId: s.activeRepoId } : {}),
        // the archived page stays up through a frame for the same reason; a worktree this tab just
        // made is the one it restored, and that row is what to look at now. The release notes
        // stay up for the same reason, and a row this tab made is what to look at over them too.
        archivedPage: fresh ? null : s.archivedPage,
        notesPage: fresh ? false : s.notesPage,
      });
    }
    case "log":
      return withLocal(s, msg.worktreeId, (l) => ({
        ...l,
        log: applyLog(l.log.slice(-400), msg.proc, msg.line, msg.retract),
      }));
    case "tool-output":
      return withLocal(s, msg.worktreeId, (l) => {
        const chat = applyOutput(l.chat, msg);
        return chat === l.chat ? l : { ...l, chat, chatAt: Date.now() };
      });
    case "agent": {
      const ev = msg.event;
      const id = msg.worktreeId;
      let next = withLocal(s, id, (l) => {
        const chat = applyEvent(l.chat, ev, msg.seq);
        // a call marked as running on in the background has returned to the agent, and a turn's
        // end closes what it left open: the head moves on those too
        const ended = ev.type === "turn-end";
        // the message is spent when its turn ends, and when it fails before its turn ever starts
        // (an attachment that could not be copied): no turn-end follows that, only the error row
        // or the card, and the bubble shown ahead of the daemon would otherwise stand for good
        const spent = ended || ev.type === "agent-error" || ev.type === "agent-auth-required";
        const moved =
          ev.type === "tool-start" || ev.type === "tool-end" || ended || (ev.type === "tool-update" && ev.background);
        const running = moved ? runningOf(chat, l.running) : l.running;
        let turn = l.turn;
        if (ev.type === "turn-start") turn = { edits: false, hmr: false };
        else if (ev.type === "tool-start" && isEditTool(ev)) turn = { ...turn, edits: true };
        // what actually ran, for the model and effort chips: the agent's word, not the record's
        const model = ev.type === "session-info" && ev.model ? ev.model : l.model;
        const effort = ev.type === "session-info" && ev.effort ? ev.effort : l.effort;
        const usage = ev.type === "usage" ? { ...figuresOf(ev), heard: Date.now() } : l.usage;
        // the words of a message shown ahead of the daemon are in the chat now, as the agent has
        // it; its mark holds until the row is busy, or until the turn is over before a status
        // frame ever said so
        const row = s.rows.find((w) => w.id === id);
        const busy = isBusy(row?.agent);
        const said = !l.sending ? l : busy ? settled(l) : { ...l, sending: { at: l.sending.at } };
        const { stop: _was, ...base } = askSettled(ev.type === "user-message" ? said : spent ? settled(l) : l, ev);
        const stop = stopAfter(l.stop ?? null, msg);
        return {
          // a message sent moves the conversation on from the hit a search landed on
          ...(ev.type === "user-message" ? withoutMark(base, "reveal") : base),
          chat,
          ...(stop ? { stop } : {}),
          // a delta that changed nothing (a chunk for a row that never opened) is not a sign of life
          ...(chat !== l.chat ? { chatAt: Date.now() } : {}),
          ...(running !== l.running ? { running } : {}),
          turn,
          ...(model !== l.model ? { model } : {}),
          ...(effort !== l.effort ? { effort } : {}),
          ...(usage !== l.usage ? { usage } : {}),
        };
      });
      // the card's box goes with the card: what was attached to it went behind the answer, or with
      // a pass went nowhere. A stop keeps it with the answers, for the question revived. This tab's
      // own, since the daemon's word that the box is empty carries this tab's name when it answered.
      if (ev.type === "agent-ask-end" && !stoppedBy(ev.outcome) && next.local[cardBox(ev.id)]?.attachments.length)
        next = withLocal(next, cardBox(ev.id), (l) => ({ ...l, attachments: [] }));
      // a message after a stopped question is the person moving on from it: what was dropped on its
      // card goes into the plain box, in sight and with whatever is sent next, instead of waiting in
      // a box nothing shows any more. The answer revived from the card emptied its box before this.
      if (ev.type === "user-message") {
        const was = stoppedAsk(s.local[id]?.chat ?? []);
        const box = was ? cardBox(was.id) : null;
        const held = box ? (next.local[box]?.attachments ?? []) : [];
        if (box && held.length) {
          next = withLocal(next, box, (l) => ({ ...l, attachments: [] }));
          next = withLocal(next, id, (l) => ({ ...l, attachments: [...l.attachments, ...held] }));
        }
      }
      if (ev.type === "turn-end") {
        // edits happened but nothing hot-updated: the change is outside HMR's reach
        // (backend/data) — ask the preview to reload itself
        const turn = next.local[id]!.turn;
        if (turn.edits && !turn.hmr) next = { ...next, reloadReq: { id, n: (next.reloadReq?.n ?? 0) + 1 } };
        next = { ...next, warmReq: { id, n: (next.warmReq?.n ?? 0) + 1 } };
      }
      // the question goes in the box, so the box has to be on screen, the way a notice's does; so
      // does a handoff card, which is the same box
      if (
        (ev.type === "agent-question" ||
          ev.type === "agent-permission" ||
          (ev.type === "handoff-proposed" && !ev.held) ||
          ev.type === "handoff-shown") &&
        id === s.activeId
      )
        next = revealChat(next);
      return next;
    }
    case "backfill": {
      // a message shown as sent stays shown until the transcript has it: a socket back mid-send
      // (a restore's checkout, say) hears it here rather than live
      const heard = (text: string) =>
        msg.events.some(({ event }) => event.type === "user-message" && event.text === text);
      return withLocal(s, msg.worktreeId, ({ sending, stop: was, ...l }) => {
        // the frame follows the `since` this page sent, which named the chat it holds: the events
        // are what came after, folded onto it the way live ones are. Without one it is the whole
        // transcript, and replaces whatever is held. The keeper (recall.ts) strips the `after`
        // from a tail this page cannot add to, so it is the one place that decides.
        const { chat, usage, stop } =
          msg.after !== undefined ? chatFrom(msg.events, { chat: l.chat, stop: was }) : chatFrom(msg.events);
        return {
          ...l,
          ...(stop ? { stop } : {}),
          ...(sending && !(sending.message && heard(sending.message.text)) ? { sending } : {}),
          chat,
          chatAt: Date.now(),
          running: runningOf(chat, l.running),
          log: msg.log ?? l.log,
          ...(usage ? { usage } : {}),
        };
      });
    }
    case "git-status": {
      const held = s.local[msg.worktreeId]?.git;
      // the two tiers go out on their own clocks: a frame from a state this tab has moved past is
      // dropped, and the same state again with nothing new (a re-subscribe) changes nothing. An
      // archived worktree's one state is unversioned (0) and always lands.
      if (msg.version > 0 && held && msg.version < held.version) return s;
      if (msg.version > 0 && held && msg.version === held.version && !msg.extras) return s;
      // the panel is a place you go, not a fixture: it starts closed and opens itself once, the
      // first time the worktree on screen has something to show. An empty status does not spend
      // the one shot; the moment is the first diff, not the first answer.
      let changes = s.layout.changes;
      let changesAuto = s.changesAuto;
      const committed = msg.extras?.committed.length ?? 0;
      if (s.changesAuto && msg.worktreeId === s.activeId && !changes) {
        if (msg.files.length > 0 || committed > 0) {
          changes = true;
          changesAuto = false;
        }
      }
      // an archived worktree's page opens it when that worktree left work, or landed some: that
      // work is what the page is about
      const page = msg.worktreeId === s.archivedPage ? archivedPageOf(s) : null;
      if (page && (msg.files.length > 0 || committed > 0 || page.landed)) changes = true;
      const next = withLocal(s, msg.worktreeId, (l) => {
        const git = mergeGit(l.git, msg);
        const landed = { ...l, git, changedRanges: rangesKept(l.git, git, l.changedRanges) };
        return withFiles(l.git ? landed : askedUnder(landed, git));
      });
      return { ...withLayout(next, { changes }), changesAuto };
    }
    case "pr-comments":
      return withLocal(s, msg.worktreeId, (l) => ({ ...l, prComments: msg.comments }));
    case "changed-ranges": {
      const next = withLocal(s, msg.worktreeId, (l) => ({
        ...l,
        changedRanges: { ...l.changedRanges, [msg.path]: { ranges: msg.ranges, offset: msg.lineOffset } },
      }));
      // the offset this reply carries is what a jump to a line the page reported was waiting for
      const e = next.editor;
      if (!e?.line?.fiber || e.worktreeId !== msg.worktreeId || e.path !== msg.path) return next;
      return { ...next, editor: { ...e, line: placeLine(next, e.worktreeId, e.path, e.line) } };
    }
    case "shipped": {
      const id = msg.worktreeId;
      // An op the daemon listed comes to rest on the frame that stops listing it, which follows
      // this word by a moment; retiring it here would let a frame built before it ended put the
      // spinner back. A press it never listed (an op over before its frame) rests here.
      const next = {
        ...s,
        shipping: retireShipping(s.shipping, (w) => w === id && s.shipping[w]?.sent === true),
        openUrl: msg.ok && msg.url ? msg.url : s.openUrl,
      };
      // What happened is read where the work is: a failure as a line on the worktree's chat, or
      // under the composer for an op with no worktree (a project's). A land that merged is on the
      // transcript as the daemon's own event, so it reads back after a reload; a success with
      // nothing to offer says nothing here, since the panel and the row show it. So does a failure
      // the agent was sent to fix: the transcript has that as Toyon's own row.
      if (!msg.ok && !msg.asked) return id ? answerFor(next, id, msg.message) : noticeOnScreen(next, msg.message);
      return next;
    }
    case "files":
      return withLocal(s, msg.worktreeId, (l) => {
        // Most commits add and remove no file, and the index read after one comes back as it was:
        // the lists in hand stay, and with them the tree, the composer's folders and the mention
        // index built on them, which at a hundred thousand files is a fifth of a second of work.
        const tracked = sameList(l.tracked, msg.paths) ? l.tracked : msg.paths;
        const submodules = sameList(l.submodules, msg.submodules) ? l.submodules : msg.submodules;
        // read against the status in hand whatever key that is under: the index just read is
        // nearer to it than the one it replaces
        const delta = listingDelta(tracked, l.git?.files ?? []);
        const kept = tracked === l.tracked && delta.key === l.filesDelta ? l.files : undefined;
        const { trackedAt: _was, ...rest } = l;
        return {
          ...rest,
          tracked,
          ...(l.filesFor ? { trackedAt: l.filesFor.index } : {}),
          submodules,
          files: kept ?? listedFiles(tracked, delta),
          filesDelta: delta.key,
        };
      });
    case "ignored-files": {
      // the walk is run again whenever a file comes or goes, and mostly finds what it found: the
      // list in hand stays, and with it the tree built on it
      if (sameList(s.local[msg.worktreeId]?.ignored, msg.ignored)) return s;
      return withLocal(s, msg.worktreeId, (l) => ({ ...l, ignored: msg.ignored }));
    }
    case "search-results":
      return withLocal(s, msg.worktreeId, (l) => ({
        ...l,
        search: {
          query: msg.query,
          // a later part adds to the page it belongs to; the rows already shown stay where they are
          hits: msg.first || l.search?.query !== msg.query ? msg.hits : [...l.search.hits, ...msg.hits],
          truncated: msg.truncated,
          done: msg.done,
        },
      }));
    case "element-sources": {
      // a file opened since the pick was made is an answer the person already chose
      if (s.editor && s.editor.seq > msg.seq) return s;
      const [first] = msg.hits;
      if (!first) {
        // the pick came from the frame under the composer, and the answer goes under that frame's box
        return withLocal(s, msg.worktreeId, (l) => ({
          ...l,
          notice: "nothing in the source matches this element",
        }));
      }
      if (!msg.sure) {
        return reducer(s, {
          a: "open",
          overlay: { kind: "element-sources", worktreeId: msg.worktreeId, hits: msg.hits },
        });
      }
      // opened the way a pick with a recorded file is (openSource): the file, and the panel beside it
      const opened = reducer(s, {
        a: "open-file",
        v: {
          worktreeId: msg.worktreeId,
          path: first.path,
          view: "file",
          line: { n: first.line },
          focus: true,
          seq: msg.seq,
        },
      });
      return opened.layout.changes ? opened : reducer(opened, { a: "toggle-changes" });
    }
    case "design-index":
      return withLocal(s, msg.worktreeId, (l) => ({ ...l, design: msg.index }));
    case "routes":
      return withLocal(s, msg.worktreeId, (l) => ({ ...l, pages: { routes: msg.routes, unseen: msg.unseen } }));
    case "queue":
      return withLocal(s, msg.worktreeId, (l) => ({ ...l, queue: msg.items }));
    case "agent-commands":
      return withLocal(s, msg.worktreeId, (l) => ({ ...l, commands: msg.commands }));
    case "git-log":
      // the expanded commit's files outlive the list they came with: the same shas are usually
      // still there after a refresh, and re-fetching them would collapse the row under the cursor
      return withLocal(s, msg.worktreeId, (l) => ({ ...l, commits: msg.commits }));
    case "git-commit":
      return withLocal(s, msg.worktreeId, (l) => ({
        ...l,
        commitFiles: { ...l.commitFiles, [msg.sha]: msg.files },
      }));
    case "error": {
      // The worktree the frame names is the one whose pending remove comes back and whose landing
      // op comes to rest; a frame that names none brings every remove back (the daemon's next
      // snapshot re-hides any that did in fact go through) and rests every op. So does the
      // new-project view: a create not yet answered by its repo is the one refused, and a project
      // it was taking back stays, so the view gives way to its first-run screen again.
      const id = msg.worktreeId;
      const page = s.newProject;
      const refused = page?.phase === "creating" && !page.repoId;
      // a remove that comes back takes its row out of the archive with it
      const back = id ? (s.archiving.includes(id) ? [id] : []) : s.archiving;
      const next = {
        ...notSending(s, id),
        archiving: back.length ? s.archiving.filter((w) => !back.includes(w)) : s.archiving,
        archived: back.length ? withoutArchived(s.archived, back) : s.archived,
        shipping: retireShipping(s.shipping, (w) => !id || w === id),
        newProject: refused
          ? { ...page, phase: "editing" as const, error: msg.message }
          : page?.phase === "unmaking"
            ? null
            : page,
        pendingOpen: refused ? false : s.pendingOpen,
        // a check that was refused has its answer in this frame, and the chip stops waiting
        updateCheck: !id && s.updateCheck === "asking" ? null : s.updateCheck,
      };
      // the reason is read where the press was: a refused create on its view, a worktree's on its
      // chat, and anything else under the composer on screen
      if (refused) return next;
      return id ? answerFor(next, id, msg.message) : noticeOnScreen(next, msg.message);
    }
    case "unsent": {
      // A message no agent took, back in the box it was sent from with the reason under it. The
      // words only into an empty box, since anything typed there since is newer; the chips ahead
      // of anything attached since. A page that was showing it as sent stops.
      // One sent from an outgoing box goes back into the box the message left. A restore git
      // refused after its row was listed is back in the archive by now, and its box is that page's:
      // the page comes up again, so the words and the reason are where the press was.
      const box = outBoxOf(msg.boxId)?.source ?? msg.boxId;
      const archived = !rowById(s, box) && !!s.activeRepoId && s.archived[s.activeRepoId]?.some((a) => a.id === box);
      return withLocal(revealChat(archived ? openArchivedPage(s, box) : s), box, ({ sending: _waited, ...l }) => ({
        ...l,
        draft: l.draft || msg.text,
        attachments: [...fromInputs(msg.items, []), ...l.attachments],
        notice: msg.message,
      }));
    }
    case "git-identity":
      return { ...s, gitIdentity: msg.known, gitHeld: null };
    case "git-identity-held":
      return { ...s, gitHeld: { name: msg.name, email: msg.email } };
    case "github":
      return { ...s, github: msg.github };
    default: {
      // exhaustive at compile time, but a daemon one version ahead can still send a `t` this
      // build has never heard of, and returning undefined here blanks the tab on the next read
      const unknown: never = msg;
      void unknown;
      return s;
    }
  }
}

export /** the agent's figures as the store keeps them: cost only when it reported one */
function figuresOf(ev: Extract<AgentEvent, { type: "usage" }>): UsageFigures {
  return { used: ev.used, size: ev.size, ...(ev.cost !== undefined ? { cost: ev.cost } : {}) };
}

/** the error is that prose again, whole or behind a label of its own ("Internal error: ...") */
function repeats(message: string, prose: string): boolean {
  const said = prose.trim();
  return said !== "" && (message.trim() === said || message.trim().endsWith(`: ${said}`));
}

/** An event folded into the chat. `seq` is its transcript entry's, stamped on the rows a chat search
 * can land on as they start: a message, and prose, which keeps its first delta's seq while the rest
 * stream in. A coalesced backfill names a run by its first seq too, so a row has one name whether it
 * arrived live or on a subscribe. */
/** What a running command printed, onto the row of its call. A call that has ended holds its
 * result, which is the whole output and the row's for good; a chunk that trails it changes nothing. */
function applyOutput(items: ChatItem[], output: ToolOutput): ChatItem[] {
  const idx = items.findLastIndex((i) => i.kind === "tool" && i.id === output.toolId);
  const tool = items[idx] as Extract<ChatItem, { kind: "tool" }> | undefined;
  if (!tool || tool.done) return items;
  return items.with(idx, { ...tool, output: output.replace ? output.text : (tool.output ?? "") + output.text });
}

function applyEvent(items: ChatItem[], event: AgentEvent, seq?: number): ChatItem[] {
  const last = items[items.length - 1];
  const stamp = seq === undefined ? {} : { seq };
  switch (event.type) {
    case "fix-asked":
      // Toyon's own message is the reason it was sent, not a bubble: nobody typed it
      if (event.kind === "news") {
        const from = event.from?.length ? { from: event.from } : {};
        // the row of a failed command the message was sent to fix, which is then offered no more
        const fixes = event.toolId ? { toolId: event.toolId } : {};
        return [...items, { kind: "news", why: event.why, text: event.text, ...from, ...fixes, ts: event.ts }];
      }
      return [
        ...items,
        { kind: "asked", about: event.kind, why: event.why, ...(event.toolId ? { toolId: event.toolId } : {}) },
      ];
    case "user-message":
      return [
        ...items,
        {
          kind: "user",
          text: event.text,
          ...(event.attachments?.length ? { attachments: event.attachments } : {}),
          ...stamp,
        },
      ];
    case "handed":
      // what the agent was sent is the pointer, not the row: the row names where it came from
      return [
        ...items,
        {
          kind: "handed",
          via: event.via,
          ...(event.body ? { body: event.body } : {}),
          ...(event.path ? { path: event.path } : {}),
          ...(event.note ? { note: event.note } : {}),
          origin: event.origin,
          ...(event.attachments?.length ? { attachments: event.attachments } : {}),
          ...stamp,
          ts: event.ts,
        },
      ];
    case "text-delta": {
      const named = event.messageId ? { messageId: event.messageId } : {};
      // a chunk under another message's id is another message: a notice the harness writes
      // without one, and the reply that follows under a fresh id, neither end in a newline, and
      // glued onto one row they read as one sentence
      if (last?.kind === "assistant" && last.messageId === event.messageId)
        return [...items.slice(0, -1), { ...last, text: last.text + event.text }];
      // a message sent while the reply streamed sits between that reply's chunks, and rendering
      // the rest as a row of its own cuts a table or a fence in two. The rest goes back to its
      // row, above the bubble; the answer to the message arrives under a new id and opens a row
      // below it.
      const at = event.messageId === undefined ? -1 : cutRow(items, event.messageId);
      if (at !== -1) {
        const next = items.slice();
        const row = next[at] as Extract<ChatItem, { kind: "assistant" }>;
        next[at] = { ...row, text: row.text + event.text };
        return next;
      }
      return [...items, { kind: "assistant", text: event.text, ...stamp, ...named }];
    }
    case "picture": {
      // onto the row whose prose names the path, which is the last reply but for one a message
      // cut (the rest of the reply went back to its row above the bubble); the last reply when
      // none does, since the copy is better drawn there than dropped
      const { type: _type, ...picture } = event;
      let at = items.findLastIndex((i) => i.kind === "assistant" && i.text.includes(picture.path));
      if (at === -1) at = items.findLastIndex((i) => i.kind === "assistant");
      if (at === -1) return items;
      const next = items.slice();
      const row = next[at] as Extract<ChatItem, { kind: "assistant" }>;
      next[at] = { ...row, pictures: [...(row.pictures ?? []).filter((p) => p.path !== picture.path), picture] };
      return next;
    }
    case "thinking-delta":
      if (last?.kind === "thinking") return [...items.slice(0, -1), { ...last, text: last.text + event.text }];
      return [...items, { kind: "thinking", text: event.text }];
    case "tool-start":
      return [
        ...items,
        {
          kind: "tool",
          id: event.toolId,
          name: event.name,
          input: event.input,
          done: false,
          ...(event.kind ? { toolKind: event.kind } : {}),
          ...(event.title ? { title: event.title } : {}),
          ...(event.parentToolId ? { parentToolId: event.parentToolId } : {}),
          ...(event.subagent ? { subagent: true } : {}),
        },
      ];
    case "tool-update": {
      const idx = items.findLastIndex((i) => i.kind === "tool" && i.id === event.toolId);
      if (idx === -1) return items;
      const next = items.slice();
      const tool = next[idx] as Extract<ChatItem, { kind: "tool" }>;
      next[idx] = {
        ...tool,
        ...(event.name ? { name: event.name } : {}),
        ...(event.title ? { title: event.title } : {}),
        ...(event.input !== undefined ? { input: event.input } : {}),
        ...(event.kind ? { toolKind: event.kind } : {}),
        ...(event.background ? { background: true } : {}),
        ...(event.until ? { until: event.until } : {}),
      };
      return next;
    }
    case "tool-delta": {
      const idx = items.findLastIndex((i) => i.kind === "tool" && i.id === event.toolId);
      // the spawning row is the only place this text belongs, so a chunk that arrives before it (or
      // after a replay dropped it) is let go rather than opening a row of its own
      if (idx === -1) return items;
      const next = items.slice();
      const tool = next[idx] as Extract<ChatItem, { kind: "tool" }>;
      next[idx] = { ...tool, output: (tool.output ?? "") + event.text };
      return next;
    }
    case "tool-end": {
      const idx = items.findLastIndex((i) => i.kind === "tool" && i.id === event.toolId);
      if (idx === -1) return items;
      const next = items.slice();
      const tool = next[idx] as Extract<ChatItem, { kind: "tool" }>;
      next[idx] = {
        ...tool,
        output: event.output,
        isError: event.isError,
        ...(event.images?.length ? { images: event.images } : {}),
        ...(event.detached ? { detached: true } : {}),
        ...(event.fixable ? { fixable: event.fixable } : {}),
        ...(event.cut ? { cut: true } : {}),
        done: true,
      };
      return next;
    }
    case "failure": {
      // nothing of its own on the chat: the row that failed is above, and learns here that the
      // daemon is the one telling the agent about it
      const idx = event.toolId ? items.findLastIndex((i) => i.kind === "tool" && i.id === event.toolId) : -1;
      if (idx === -1) return items;
      return items.with(idx, { ...(items[idx] as Extract<ChatItem, { kind: "tool" }>), owed: true });
    }
    case "agent-error":
      // a failure's turn-end follows the row and closes what the failure cut; a row mid-turn (an
      // agent that took the text and not the image) closes nothing.
      // Claude reports a usage limit as prose and then fails the turn with the same sentence; the
      // error row takes the prose's place rather than saying it twice
      if (last?.kind === "assistant" && repeats(event.message, last.text))
        return [...items.slice(0, -1), { kind: "error", text: event.message, ...stamp }];
      return [...items, { kind: "error", text: event.message, ...stamp }];
    case "agent-blocked":
      return [...items, { kind: "blocked", tool: event.tool, path: event.path, reason: event.reason }];
    case "agent-reviewed": {
      // the mark is the row's: the agent names its call before it asks to run it, so the row is there
      const idx = items.findLastIndex((i) => i.kind === "tool" && i.id === event.toolId);
      if (idx === -1) return items;
      return items.with(idx, { ...(items[idx] as Extract<ChatItem, { kind: "tool" }>), reviewed: true });
    }
    case "grafted":
      return [...items, { kind: "grafted", title: event.title, branch: event.branch }];
    case "model-switched":
      return [...items, { kind: "switched", name: event.name, ...(event.asked ? { asked: event.asked } : {}) }];
    case "agent-notice":
      return [
        ...items,
        {
          kind: "notice",
          severity: event.severity,
          title: event.title,
          ...(event.detail ? { detail: event.detail } : {}),
        },
      ];
    case "landed":
      return [
        ...items,
        {
          kind: "landed",
          text: event.message,
          ...(event.mark ? { mark: event.mark } : {}),
          ...(event.url ? { url: event.url } : {}),
          ...(event.held ? { held: event.held } : {}),
          ts: event.ts,
        },
      ];
    case "piece-landed":
      // this worktree's own landing, noted to start its next part: the `landed` row above has
      // said it, and Toyon's message under it says what it started
      if (event.own) return items;
      return [
        ...items,
        {
          kind: "piece-landed",
          worktreeId: event.worktreeId,
          repoName: event.repoName,
          title: event.title,
          ...(event.url ? { url: event.url } : {}),
          ...(event.subjects?.length ? { subjects: event.subjects } : {}),
          ...(event.same ? { same: true } : {}),
          ...(event.again ? { again: true } : {}),
          ...(event.awaited ? { awaited: true } : {}),
          ...(event.sent ? { sent: true } : {}),
          ts: event.ts,
        },
      ];
    case "piece-gone":
      return [
        ...items,
        {
          kind: "piece-gone",
          worktreeId: event.worktreeId,
          ...(event.title ? { title: event.title } : {}),
          ...(event.archived ? { archived: true } : {}),
          ...(event.awaited ? { awaited: true } : {}),
          ...(event.sent ? { sent: true } : {}),
          ...(event.pieces?.length ? { pieces: event.pieces } : {}),
          ts: event.ts,
        },
      ];
    case "handoff-proposed": {
      // a list held while a plan card is already up (read off the plan by Toyon, or handed over
      // late) is that card's, and sits on the card's file
      const at = event.held
        ? items.findLastIndex((i) => i.kind === "ask" && !i.outcome && i.ask.kind === "permission" && !!i.ask.plan)
        : -1;
      const found = items[at];
      const card = found?.kind === "ask" ? found : null;
      const asked = card?.ask.kind === "permission" ? card.ask : null;
      const late = card && asked ? { companion: card.id, plan: asked.plan } : {};
      // the card learns its list in turn, so it says what its yes starts; the read that found
      // the list is over
      const carried = card && asked ? items.with(at, { ...card, ask: { ...unread(asked), handoff: event.id } }) : items;
      return [
        ...carried,
        {
          kind: "handoff",
          id: event.id,
          pieces: event.pieces,
          fates: Object.fromEntries(event.pieces.map((p) => [p.id, p.fate])),
          mode: event.mode,
          ...(event.held ? { held: true } : {}),
          ...(event.plan ? { plan: event.plan } : {}),
          ...(event.by ? { by: event.by } : {}),
          ...late,
          state: event.held ? "held" : "proposed",
          outcomes: [],
          later: [],
          ts: event.ts,
        },
      ];
    }
    case "plan-read": {
      const idx = items.findLastIndex((i) => i.kind === "ask" && i.id === event.card && !i.outcome);
      const card = items[idx];
      if (card?.kind !== "ask" || card.ask.kind !== "permission") return items;
      const ask = unread(card.ask);
      return items.with(idx, { ...card, ask: event.none ? ask : { ...ask, reading: true } });
    }
    case "handoff-shown": {
      const idx = handoffIndex(items, event.id, ["held", "proposed"]);
      if (idx === -1) return items;
      const card = items[idx] as HandoffCard;
      return items.with(idx, { ...card, state: "proposed", ...(event.plan ? { plan: event.plan } : {}) });
    }
    case "handoff-fate": {
      const idx = handoffIndex(items, event.id, ["held", "proposed"]);
      if (idx === -1) return items;
      const card = items[idx] as HandoffCard;
      return items.with(idx, { ...card, fates: { ...card.fates, [event.pieceId]: event.fate } });
    }
    case "handoff-go": {
      const idx = handoffIndex(items, event.id, ["held", "proposed"]);
      if (idx === -1) return items;
      const card = items[idx] as HandoffCard;
      // a held list was answered with its plan card, whose bubble says so; Toyon's own card was
      // answered in the box, after the turn that proposed it
      if (card.state !== "proposed") return items.with(idx, { ...card, state: "going" });
      const answered = { go: true, ...(event.note ? { note: event.note } : {}) };
      return answeredAtEnd(items, idx, { ...card, state: "going", answered, ts: event.ts });
    }
    case "handoff-piece": {
      // one piece's outcome as go reaches it, read by the going row alone: the list's own word
      // on every piece comes whole with `handoff`, which stands over these
      const idx = handoffIndex(items, event.id, ["going"]);
      if (idx === -1) return items;
      const card = items[idx] as HandoffCard;
      return items.with(idx, { ...card, outcomes: [...card.outcomes, event.outcome] });
    }
    case "handoff": {
      const idx = handoffIndex(items, event.id, ["held", "proposed", "going"]);
      // what became of the pieces belongs on the chat whether or not the list was seen (a torn
      // transcript line); with no list to close it stands on its own
      if (idx === -1) {
        return [
          ...items,
          {
            kind: "handoff",
            id: event.id,
            pieces: [],
            fates: {},
            mode: DEFAULT_PERMISSION_MODE,
            state: "done",
            outcomes: event.outcomes,
            later: [],
            ts: event.ts,
          },
        ];
      }
      return items.with(idx, { ...(items[idx] as HandoffCard), state: "done", outcomes: event.outcomes });
    }
    case "handoff-declined": {
      const idx = handoffIndex(items, event.id, ["held", "proposed", "going"]);
      if (idx === -1) return items;
      const was = items[idx] as HandoffCard;
      // a held list sent back gets a page of its own: the plan it sat on is the agent's to
      // rewrite, so the row no longer names it
      const { companion: _rode, ...bare } = was;
      const card: HandoffCard = event.plan ? { ...bare, plan: event.plan } : was;
      // not now on Toyon's own card is the person's answer, read where they gave it; a reason is
      // Toyon closing the list, which stays where it stood
      if (card.state === "proposed" && !event.reason) {
        return answeredAtEnd(items, idx, {
          ...card,
          state: "declined",
          answered: { go: false, ...(event.note ? { note: event.note } : {}) },
          ts: event.ts,
        });
      }
      return items.with(idx, { ...card, state: "declined", ...(event.reason ? { reason: event.reason } : {}) });
    }
    case "piece-made":
    case "piece-dropped": {
      const idx = items.findLastIndex((i) => i.kind === "handoff" && i.id === event.id);
      const card = idx === -1 ? undefined : (items[idx] as HandoffCard);
      const entry =
        event.type === "piece-made"
          ? { pieceId: event.pieceId, worktreeId: event.worktreeId, title: event.title }
          : { pieceId: event.pieceId, reason: event.reason };
      const title = event.type === "piece-made" ? event.title : card?.pieces.find((p) => p.id === event.pieceId)?.title;
      // the list's row on the plan learns what became of the piece; the chat gets a row of its
      // own, since this comes long after the list was answered
      const row: ChatItem = { kind: "piece-later", id: event.id, ...(title ? { title } : {}), ...entry, ts: event.ts };
      const listed = card ? items.with(idx, { ...card, later: [...card.later, entry] }) : items;
      return [...listed, row];
    }
    case "restored":
      return [
        ...items,
        {
          kind: "restored",
          archivedAt: event.archivedAt,
          branch: event.branch,
          uncommitted: event.uncommitted,
          ts: event.ts,
        },
      ];
    case "adopted":
      return [...items, { kind: "adopted", branch: event.branch, ts: event.ts }];
    case "owned":
      return [
        ...items,
        { kind: "owned", names: event.names, by: event.by, ...(event.file ? { file: event.file } : {}), ts: event.ts },
      ];
    case "own-failed":
      return [...items, { kind: "own-failed", name: event.name, cmd: event.cmd, exit: event.exit, ts: event.ts }];
    case "agent-auth-required":
      return [
        ...items,
        {
          kind: "auth",
          agent: event.agent,
          agentName: event.agentName,
          methods: event.methods,
          ...(event.rejected ? { rejected: true } : {}),
          ...(event.withheld ? { withheld: true } : {}),
          ...(event.provider ? { provider: event.provider } : {}),
          ...(event.detail ? { detail: event.detail } : {}),
          ...(event.refresh ? { refresh: event.refresh } : {}),
          done: false,
        },
      ];
    case "agent-auth-ok":
      // every message sent before the login left a card of its own, and one login answers them all
      return items.some((i) => i.kind === "auth" && !i.done)
        ? items.map((i) => (i.kind === "auth" && !i.done ? { ...i, done: true } : i))
        : items;
    case "agent-question":
      return addAsk(items, event.toolId, {
        kind: "ask",
        id: event.id,
        ask: { kind: "question", message: event.message, questions: event.questions },
      });
    case "agent-permission": {
      const card: AskCard = {
        kind: "ask",
        id: event.id,
        ask: {
          kind: "permission",
          title: event.title,
          ...(event.command ? { command: event.command } : {}),
          ...(event.detail ? { detail: event.detail } : {}),
          ...(event.plan ? { plan: event.plan } : {}),
          ...(event.handoff ? { handoff: event.handoff } : {}),
          ...(event.review ? { review: event.review } : {}),
          choices: event.choices,
        },
      };
      // the held list the card carries learns which card that is, so the document can say so, and
      // which file the card named, so the list sits on that plan and on no later one
      const list = event.handoff ? items.findLastIndex((i) => i.kind === "handoff" && i.id === event.handoff) : -1;
      const held =
        list === -1
          ? items
          : items.with(list, {
              ...(items[list] as HandoffCard),
              companion: event.id,
              ...(event.plan && !(items[list] as HandoffCard).plan ? { plan: event.plan } : {}),
            });
      // a plan's call does nothing but ask, so its card takes the row like a question's. A command
      // or an edit runs once it is let through, and its row is where the output lands.
      const gated = held.findLast((i) => i.kind === "tool" && i.id === event.toolId);
      if (gated?.kind !== "tool" || event.plan || gated.toolKind === "switch_mode")
        return addAsk(held, event.toolId, card);
      return [...held, { ...card, toolId: gated.id }];
    }
    case "agent-ask-end": {
      const idx = items.findLastIndex((i) => i.kind === "ask" && i.id === event.id && !i.outcome);
      if (idx === -1) return items;
      const open = items[idx] as AskCard;
      // a call let through reads as any other call: its row says what ran, and a verdict line
      // beside it would say the command twice
      if (open.toolId && allowed(open, event.choiceId)) return [...items.slice(0, idx), ...items.slice(idx + 1)];
      const next = items.slice();
      next[idx] = {
        ...open,
        // a read still running has no card to land a list on
        ask: open.ask.kind === "permission" ? unread(open.ask) : open.ask,
        outcome: event.outcome,
        ...(event.answers ? { answers: event.answers } : {}),
        ...(event.choiceId ? { choiceId: event.choiceId } : {}),
      };
      return next;
    }
    case "turn-end": {
      const closed = closeOpenCalls(items);
      // a stop is a press, the person's or another chat's agent's, so the log marks where it
      // landed: the placeholder under the box says it stopped, and the cut above would otherwise
      // read as a reply that trailed off
      return event.stopReason === "interrupted"
        ? [...closed, { kind: "stopped", ...(event.by ? { by: event.by } : {}), ...stamp }]
        : closed;
    }
    default:
      return items;
  }
}

/** A row reads as running by whether its call ended, and a turn cut off (a stop, a failure, a
 * daemon that died under it) ends in a turn-end all the same, leaving calls with no end: what the
 * turn left open closes with it. A row held open for a command running in the background outlives
 * the turn by design, and its own end closes it (the daemon writes one, at the latest when it
 * restarts). */
function closeOpenCalls(items: ChatItem[]): ChatItem[] {
  const cut = (i: ChatItem) => i.kind === "tool" && !i.done && !i.background;
  return items.some(cut) ? items.map((i) => (cut(i) ? { ...i, done: true } : i)) : items;
}

/** the prose row a chunk of `messageId` continues, when only the person's bubbles separate them
 * (a message, or the answer to Toyon's own handoff card, which moves to the end as one); anything
 * else between (a call, an error) means the message moved on */
function cutRow(items: ChatItem[], messageId: string): number {
  const said = (i: ChatItem) => startsTurn(i) || (i.kind === "handoff" && !!i.answered);
  let at = items.length - 1;
  while (at >= 0 && said(items[at]!)) at--;
  const row = items[at];
  return row?.kind === "assistant" && row.messageId === messageId ? at : -1;
}

type AskCard = Extract<ChatItem, { kind: "ask" }>;
type HandoffCard = Extract<ChatItem, { kind: "handoff" }>;

/** the pieces list `id` names while it is in one of `states` */
function handoffIndex(items: ChatItem[], id: string, states: HandoffCard["state"][]): number {
  return items.findLastIndex((i) => i.kind === "handoff" && i.id === id && states.includes(i.state));
}

/** Toyon's own card, answered: the list leaves the place the handoff call stood, turns up the log,
 * and stands at the end, where the box asked and the person answered */
function answeredAtEnd(items: ChatItem[], idx: number, card: HandoffCard): ChatItem[] {
  return [...items.slice(0, idx), ...items.slice(idx + 1), card];
}

function allowed(card: AskCard, choiceId: string | undefined): boolean {
  if (card.ask.kind !== "permission" || !choiceId) return false;
  return !!card.ask.choices.find((c) => c.id === choiceId)?.kind.startsWith("allow");
}

/** A card and the tool row it came from are one call, so the card takes the row's place: a
 * one-line "AskUserQuestion" above a card that already asks the question is noise. A later
 * tool-end for that id then finds nothing, which is already a no-op. */
/** a plan card's ask with no read of its plan under way */
function unread<A extends { reading?: true }>(ask: A): Omit<A, "reading"> {
  const { reading: _read, ...rest } = ask;
  return rest;
}

function addAsk(items: ChatItem[], toolId: string | undefined, card: ChatItem): ChatItem[] {
  const at = toolId ? items.findLastIndex((i) => i.kind === "tool" && i.id === toolId) : -1;
  return at === -1 ? [...items, card] : [...items.slice(0, at), ...items.slice(at + 1), card];
}
