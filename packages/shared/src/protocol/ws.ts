// Daemon ↔ shell WebSocket protocol.
//
// ServerMsg is a plain TypeScript union: the daemon is trusted and `satisfies ServerMsg` on every
// send keeps it honest. ClientMsg is a zod schema, and the type is inferred from it: client frames
// arrive from a browser (public internet in cloud mode) and are validated before any handler runs.

import { z } from "zod";
import { ATTACHMENT_LIMITS, ATTACHMENTS_PER_MESSAGE, limitMessage, overLimit, SHOT_MARKS } from "../attachment.ts";
import { cachePathReason } from "../cache.ts";
import { previewProc, runFrom, runInput, runPaths, runRemotes, runStill, runView } from "../config.ts";
import type { PairedMachine, Remote, TailscaleReadiness } from "../daemon.ts";
import { MAX_DURATION_MS, MAX_STOP_MS, MIN_DURATION_MS, MIN_STOP_MS, parseDuration } from "../duration.ts";
import { githubHost } from "../gh.ts";
import type { Knock } from "../knock.ts";
import type { ManagedView } from "../managed.ts";
import type {
  AgentConfigInfo,
  AgentInfo,
  ArchivedWorktree,
  ChatHit,
  ChosenFolder,
  CommitEntry,
  DesignIndex,
  FileBlame,
  GitFileStatus,
  GithubState,
  GitInfo,
  GlobalInstall,
  InstallMethod,
  KeepAwakeMode,
  LogLine,
  PathEntry,
  PathTarget,
  PendingRepo,
  PrComment,
  RefHit,
  RepoInfo,
  SelfState,
  Theme,
  ThemePrefs,
  ToyonConfig,
  TrunkStatus,
  UpdateCheck,
  UpdateState,
  WorktreeStatus,
} from "../model.ts";
import { KEEP_AWAKE_MODES, LOGIN_STREAM, PROC_VIEWS, SHELL_STREAM } from "../model.ts";
import { PRESS_MISSES, PRESS_POINT_MAX, PRESS_SAID_MAX, type PressAct, type Seen } from "../press.ts";
import type { PageEntry, WorktreePages } from "../routes.ts";
import { measuredSchema } from "./bridge.ts";
import type { AgentCommand, AgentEvent, AskAnswer, PasteSource, PickMeta, PickRef, ToolOutput } from "./events.ts";
import {
  FILE_MAX_CHARS,
  IMAGE_MAX_BYTES,
  IMAGE_MAX_EDGE,
  IMAGE_MIME_TYPES,
  MESSAGE_MAX_CHARS,
  PAGE_ERROR_MAX_CHARS,
  PAGE_TITLE_MAX_CHARS,
  PASTE_MAX_CHARS,
  PREVIEW_PATH,
  PREVIEW_PATH_MAX,
  UPLOAD_MAX_BYTES,
} from "./limits.ts";
import { elementTraitsSchema, pickMetaSchema } from "./pick.ts";
import type { Stamps } from "./stamps.ts";

/** one content-search match: path + 1-based line + the (trimmed) line text */
export type SearchHit = { path: string; line: number; text: string };

/** What a page learns first, with the stamps of what it may already hold. The light fields ride
 * on every hello; see HelloFull and HelloSame for the rest. */
export interface HelloBase {
  t: "hello";
  version: string;
  /** what this machine is called in a shell that lists several (`machineLabel`): the tailnet
   * device name, else the hostname's first label */
  machine: string;
  /** how this Toyon was installed: what the settings card says under the version, and whether
   * a press there can ask for a newer one */
  install: InstallMethod;
  /** whether the Mac app is installed on the daemon's machine, so a browser tab there can offer
   * it when it is not. Null where there is none to offer: the machine is not a Mac. */
  macApp: boolean | null;
  /** the registry updates come from, as npm's config names it: what the settings card says
   * updates come from, so a company mirror that lags the public registry is visible. Null
   * where nothing updates: a checkout, or a machine with updates off. */
  registry: string | null;
  protocol: number;
  themePrefs: ThemePrefs;
  /** the daemon's agent registry and which entry new worktrees get by default */
  agents: AgentInfo[];
  defaultAgent: string;
  /** someone has picked that default. Until then it is toyon's own choice, and the first-run
   * screens ask before the first message goes to an agent nobody named. */
  agentChosen: boolean;
  /** clones already in flight, so a tab that connects mid-import sees it straight away */
  pending: PendingRepo[];
  /** the daemon's home directory. RepoInfo.path is absolute while PathEntry.path is
   * tilde-collapsed daemon side, so without this the shell cannot write a `~` path of its own */
  home: string;
  /** the daemon can open the OS folder dialog where the person is: a macOS daemon running
   * locally. Anywhere else the dialog would open on a screen nobody at this shell can see. */
  folderDialog: boolean;
  /** when the daemon holds off the machine's idle sleep: the line in settings. Null where it
   * has no way to (not a Mac, or turned off where it was started), and settings has no line. */
  keepAwake: KeepAwakeMode | null;
  /** the public name when there is one, and how a shell served from it reaches each preview:
   * `w<id>.<name>` routed by the daemon's own listener, or `<name>:<proxy port>`. The front
   * too: a shell that holds sockets to several machines keeps an edge machine's open only
   * while looking at it, since an edge bills for a connection held. */
  remote: Remote | null;
  /** whether Tailscale here could hold a name for this machine: the bar offers "turn on" when
   * it could and no name is set, and the card says what is missing when it cannot. Null until
   * the daemon has asked once; the `tailscale` frame follows. */
  tailscale: TailscaleReadiness | null;
  /** other machines this daemon was handed (a deploy from this box): every shell that
   * connects here lists them */
  machines: PairedMachine[];
  /** a device opening this machine's own address has been let in, at any time; until one has,
   * the desk offers the address in the bar */
  letIn: boolean;
  /** the devices asking to be let in right now, oldest first */
  knocks: Knock[];
  /** git has a name and email to commit with. Making a project commits, and someone who has
   * never used git has neither: the daemon then writes the account's own, and the new-project
   * page greets them by name and offers the two to change while this is false. */
  gitIdentity: boolean;
  /** the full name on the account the daemon runs as, for that greeting; null when the OS has
   * none or could not be asked */
  person: string | null;
  /** where this machine stands with GitHub, for the row under the name and email fields; null
   * where the daemon does not offer the sign-in (a deploy that was given its GitHub access) */
  github: GithubState | null;
  /** toyon is running from a checkout that has moved on without it; null the rest of the time */
  self: SelfState | null;
  /** the installed Toyon is not the one running, or a restart is waiting; null the rest of the time */
  update: UpdateState | null;
  /** an npx start offering the global install; null where there is nothing to offer */
  globalInstall: GlobalInstall | null;
  /** the unsent text in every composer box that has some, by box id */
  drafts: Record<string, string>;
  /** what is attached and unsent in every composer box that has some, by box id */
  attachments: Record<string, AttachmentInput[]>;
  /** what whoever runs the machine has turned off, and from which file: the shell removes or
   * greys the controls and says why, while the daemon and the CLI do the refusing */
  managed: ManagedView;
  /** the hash of each part a page keeps between hellos, as sent now: what a socket opened with
   * `known` is measured against, and what a page echoes back on its next open */
  stamps: Stamps;
  /** every theme, left out when the page's `known` named the ones the daemon has: a theme is
   * imported once in a long while, and the list is most of a hello's bytes */
  themes?: Theme[];
}

/** the parts a page keeps between hellos, each stamped on the frame that moves it */
export interface HelloStamped {
  repos: RepoInfo[];
  /** every row: toyon's own worktrees first, in its order, then the ones git knows about that
   * toyon did not create; see the `worktrees` frame */
  rows: WorktreeStatus[];
  /** each project's default-branch checkout, by repo id: see TrunkStatus */
  trunks: Record<string, TrunkStatus>;
  /** each repo's remembered preview pages, best first, with their titles: the route bar's
   * history, there on first paint */
  visits: Record<string, PageEntry[]>;
}

/** the hello with every part: a page that holds nothing, or whose `known` no longer matches */
export interface HelloFull extends HelloBase, HelloStamped {
  same?: undefined;
}

/** the hello to a page whose `known` matched rows, repos and visits: it keeps what it holds, and
 * the light fields alone are read again */
export interface HelloSame extends HelloBase {
  same: true;
}

export type HelloMsg = HelloFull | HelloSame;

export type ServerMsg =
  | HelloMsg
  /** every theme, whole, with its stamp (see Stamps) */
  | { t: "themes"; themes: Theme[]; prefs: ThemePrefs; stamp: string }
  /** the daemon fell behind the checkout it runs from, caught up, or started catching up */
  | { t: "self"; self: SelfState | null }
  /** the machines this daemon was handed changed: a deploy from this box, or a forget */
  | { t: "machines"; machines: PairedMachine[] }
  /** the public name was turned on or off while running: what hello would say now */
  | { t: "remote"; remote: Remote | null; machine: string }
  /** whether Tailscale here could hold a name changed, or was first read */
  | { t: "tailscale"; tailscale: TailscaleReadiness }
  /** the devices asking to be let in changed: one knocked, or one was answered or gave up. With
   * it whether any device opening this machine's own address has been let in yet, since a yes
   * given on another screen or in the terminal is what moves the bar's offer to its icon. */
  | { t: "knocks"; knocks: Knock[]; letIn: boolean }
  /** an install landed under the running daemon, or a requested restart moved on */
  | { t: "update"; update: UpdateState | null }
  /** the answer to a `check-update`, to the tab that asked */
  | { t: "update-checked"; check: UpdateCheck }
  /** the offer of a global install moved: pressed, finished, failed or turned down */
  | { t: "global-install"; globalInstall: GlobalInstall | null }
  /** the answer to a `zone`: whether the sun is down where that browser is, and when that changes.
   * Only the appearance mode that follows daylight reads it, and the shell asks again at `until`. */
  | { t: "daylight"; dark: boolean; until: number }
  | { t: "agents"; agents: AgentInfo[]; defaultAgent: string; agentChosen: boolean }
  | { t: "keep-awake"; mode: KeepAwakeMode | null }
  /** the files an agent reads and the MCP servers it will load, on request from settings */
  | ({ t: "agent-config" } & AgentConfigInfo)
  | { t: "repos"; repos: RepoInfo[]; stamp: string }
  /** one repo's history, whole, sent when its order or a title changes; `stamp` is of every
   * repo's, since that is what the hello carries */
  | { t: "visits"; repoId: string; pages: PageEntry[]; stamp: string }
  /** the pages a worktree's files define and which changed since you last had them open there: sent
   * on subscribe behind git status, and again whenever either moves */
  | ({ t: "routes"; worktreeId: string } & WorktreePages)
  /** The worktree's agent asked for a picture. Of the person's preview (`theirs`): sent to each
   * tab that shows the row, and when none of those draws it to every other tab, which holds the
   * page unseen to draw it. Of the agent's own page: sent to one tab, which keeps that page where
   * nobody sees it. A tab answers with `shot-taken` or `shot-failed` under the same `ask`. */
  | ({ t: "shot-ask"; worktreeId: string } & ShotAsk)
  /** The worktree's agent asked for a press on its own page: sent to the one tab that holds the
   * page. The tab answers `press-done` once the page says what it did, and the picture of the
   * page after it follows as a `shot-taken` or `shot-failed` under the same `ask`; or it answers
   * `press-failed`, saying whether anything was sent to the page. */
  | ({ t: "press-ask"; worktreeId: string } & PressAsk)
  /** clones in flight: shown in the switcher and watched in the import pane */
  | { t: "pending-repos"; pending: PendingRepo[] }
  /** directories matching what the project picker has typed so far, plus what the typed path
   * itself is: an empty `entries` means "nothing matches here" and "there is no here" alike, and
   * only `target` separates the two */
  | { t: "path-entries"; query: string; entries: PathEntry[]; target: PathTarget }
  /** the answer to `choose-folder`: null when the dialog was cancelled or could not open */
  | { t: "folder-chosen"; folder: ChosenFolder | null }
  /** git's name and email were set from a shell (`set-git-identity`): hello's `gitIdentity`, now */
  | { t: "git-identity"; known: boolean }
  /** the answer to `read-git-identity`: the name and email git holds for every project, each
   * empty when git has none. Sent to the shell that asked, when it opens the place they are
   * changed: a shell that never opens it is never told them. */
  | { t: "git-identity-held"; name: string; email: string }
  /** hello's `github`, now: a sign-in moved a step, finished, failed or was taken back */
  | { t: "github"; github: GithubState }
  /** One array, owned and found rows alike: take-over turns a row owned, and were the two kinds
   * to travel in separate frames the rail would show it twice or not at all in between. A repo's
   * spare is among them, as the row new work is typed in; what its main checkout says rides
   * beside the rows in `trunks`, since main is not a row while a spare stands for it. */
  | {
      t: "worktrees";
      /** every row's id in the daemon's order, which the page keeps: a row absent from here is gone */
      ids: string[];
      /** the rows that are new or changed since the last frame this page was sent, which was its
       * hello or the frame before; every other row is as the page holds it */
      rows: WorktreeStatus[];
      /** the trunks, when any of them moved */
      trunks?: Record<string, TrunkStatus>;
      /** of the whole set after this frame, as the hello's `stamps.rows` */
      stamp: string;
    }
  /** `retract` is how many of the proc's last lines this one redraws over; a redraw wiped as the
   * process moved on is a retract with an empty line */
  | { t: "log"; worktreeId: string; proc: string; line: string; retract?: number }
  | { t: "agent"; worktreeId: string; seq: number; event: AgentEvent }
  /** what a running command has printed, for the row of its call: no `seq`, since it is on no
   * transcript. A tab that subscribes mid-command is sent the output so far, as a `replace`. */
  | ({ t: "tool-output"; worktreeId: string } & ToolOutput)
  /** On subscribe: the transcript and the dev servers' recent output. `last` is the highest raw
   * seq on the transcript (-1 for none), which the coalesced events do not say, since a run is
   * named by its first. With `after`, the events are only those past the subscribe's `since`,
   * which it echoes, and the page adds them to the chat it holds; without it they are the whole
   * transcript, which replaces it. */
  | {
      t: "backfill";
      worktreeId: string;
      events: Array<{ seq: number; event: AgentEvent }>;
      log?: LogLine[];
      last: number;
      after?: number;
    }
  /** one worktree's git state (GitInfo): the core within a moment of an edit, and for a subscriber
   * the extras behind it; nothing goes out for a state that reads the same as the last */
  | ({ t: "git-status"; worktreeId: string } & GitInfo)
  /** the worktree's branch history, newest first (ahead-of-main commits are flagged, not sorted) */
  | { t: "git-log"; worktreeId: string; commits: CommitEntry[] }
  /** the files one commit touched; the reply to picking a commit in the history list */
  | { t: "git-commit"; worktreeId: string; sha: string; files: GitFileStatus[] }
  /** The answer to read-file, with its `seq`. `version` names the bytes on disk (null: no file
   * there), and a write names it back as its base. A binary or too-large file carries no text, and
   * neither it, a commit's copy (`ref`), nor a worktree toyon does not run is writable. A read that
   * failed is still answered, with `error`: the shell holds one request per open file until it is. */
  | {
      t: "file-read";
      worktreeId: string;
      path: string;
      ref?: string;
      since?: string;
      seq: number;
      before: string;
      after: string;
      version: string | null;
      writable: boolean;
      binary: boolean;
      tooLarge: boolean;
      error?: string;
    }
  /** The answer to write-file, exactly one per write. `changed`: the file on disk is not the base
   * the write named, and `version` is what is there now (null: nothing is). `refused`: the write
   * was not allowed at all, and `message` says why. */
  | ({ t: "file-written"; worktreeId: string; path: string; seq: number } & (
      | { ok: true; version: string }
      | { ok: false; reason: "changed" | "refused"; version: string | null; message?: string }
    ))
  /** The answer to blame-file, with its `seq`: who last touched each line of the file as it is now,
   * or as `ref` left it. Empty when git cannot say: an untracked file, or an archived worktree. */
  | ({ t: "file-blame"; worktreeId: string; path: string; ref?: string; seq: number } & FileBlame)
  /** a path opened from outside the shell (the Dock icon, `toyon <file>`) that sits in a worktree:
   * the pane opens it there */
  | { t: "open-path"; worktreeId: string; path: string }
  /** a file opened from outside every project, granted on the daemon under `id`: the pane opens
   * it loose, text in hand, and saves it through write-loose. `path` is where it lives, for the
   * open-in menu; `version` names the bytes read; `binary` is not text, opened empty and read-only
   * and drawn from `/loose/<id>` when it is a picture; `tooLarge` is more than the pane shows,
   * opened empty and read-only */
  | {
      t: "open-loose";
      id: string;
      name: string;
      path: string;
      text: string;
      binary: boolean;
      tooLarge: boolean;
      version: string | null;
    }
  /** a git URL from outside the shell (`toyon <url>`): the new-project view opens with the
   * repository filled in, to clone into `parent` on return; `branch` when the URL was a page on one */
  | { t: "open-clone"; url: string; name: string; branch?: string; parent: string }
  /** a row a message from outside the shell (`toyon send`) made or reached: the rail selects it,
   * as the tab that typed into the box would have */
  | { t: "open-worktree"; worktreeId: string }
  /** the answer to an open-by-path the daemon could not do, read at the link that asked */
  | { t: "open-refused"; seq: number; message: string }
  /** the answer to write-loose, exactly one per write, as file-written answers a write-file */
  | ({ t: "loose-written"; id: string; seq: number } & (
      | { ok: true; version: string }
      | { ok: false; reason: "changed" | "refused"; version: string | null; message?: string }
    ))
  | {
      t: "shipped";
      worktreeId: string;
      ok: boolean;
      /** a page the shell opens, because the op could not finish without it: the compare page of
       * a branch pushed where no `gh` could open its PR. Never the PR a land opened. */
      url?: string;
      message: string;
      /** a failure the agent was sent a turn to fix: the transcript has it as Toyon's own row, so
       * there is nothing to draw for it here */
      asked?: true;
    }
  /** the paths in git's index (with any it dropped whose file is still on disk), and the
   * submodules among its entries, which are not files. What is on disk differs from it by what
   * the git-status already says, the untracked files and the deleted ones, so the shell makes the
   * list of files from the two. */
  | { t: "files"; worktreeId: string; paths: string[]; submodules: string[] }
  /** what git ignores, a folder ignored whole named once with a trailing slash. Apart from the
   * files because finding it walks the checkout, and the tree does not wait for that. */
  | { t: "ignored-files"; worktreeId: string; ignored: string[] }
  /** a part of a content search's page, sent while the scan runs. `first` starts the page for
   * `query` and every part after it adds its hits; `done` says the scan is over. `truncated` is
   * for the page so far: not every match is on it. */
  | {
      t: "search-results";
      worktreeId: string;
      query: string;
      hits: SearchHit[];
      first: boolean;
      done: boolean;
      truncated: boolean;
    }
  /** where a picked element with no recorded source may be written, best first; `sure` when the first
   * is clearly it. `seq` is the find-element's, so a file opened since is not taken over. */
  | { t: "element-sources"; worktreeId: string; seq: number; hits: SearchHit[]; sure: boolean }
  /** the ref palette's rows for a query; `query` is echoed so a stale reply is told from a fresh one */
  | { t: "refs"; repoId: string; query: string; refs: RefHit[] }
  /** the chats palette's hits for a query, grouped by worktree with the newest first; `query` is
   * echoed so a stale reply is told from a fresh one. `asks` is the first message sent in each
   * chat with a hit, by worktree id, so the head over its hits can say what the chat was about:
   * a title is a few words, and sixteen hits under "Followup sweep" say nothing of which sweep */
  | { t: "chat-hits"; repoId: string; query: string; hits: ChatHit[]; truncated: boolean; asks: Record<string, string> }
  /** a project's archived worktrees, newest first: the reply to list-archived, and pushed to every
   * tab when one is archived, restored or deleted */
  | { t: "archived"; repoId: string; items: ArchivedWorktree[] }
  /** a composer box's unsent text as a tab wrote it; `clientId` names that tab, which already has it */
  | { t: "draft"; boxId: string; text: string; clientId?: string }
  /** a composer box's unsent attachments as a tab left them; `clientId` as on `draft` */
  | { t: "attachments"; boxId: string; items: AttachmentInput[]; clientId?: string }
  | { t: "design-index"; worktreeId: string; index: DesignIndex }
  | { t: "queue"; worktreeId: string; items: QueuedMessage[] }
  /** the slash commands this worktree's agent session advertises. Ephemeral, never a transcript
   * event (it is the live session's state, not history), so it is replayed on subscribe like
   * `queue`. */
  | { t: "agent-commands"; worktreeId: string; commands: AgentCommand[] }
  | { t: "changed-ranges"; worktreeId: string; path: string; ranges: Array<[number, number]>; lineOffset: number }
  /** the reply to pr-comments: every remark on the worktree's open PR, oldest first */
  | { t: "pr-comments"; worktreeId: string; comments: PrComment[] }
  /** raw stream output; only to sockets that opened that exact tab (term-open) */
  | { t: "term-data"; worktreeId: string; stream: string; data: string }
  /** reply to term-open: the recent output to replay into a reset terminal */
  | { t: "term-snapshot"; worktreeId: string; stream: string; data: string; alive: boolean }
  | { t: "term-exit"; worktreeId: string; stream: string; exitCode: number }
  /** a client message refused, in words for the person; `worktreeId` is the one the message
   * named, so the reason lands on that worktree's chat rather than somewhere it must be looked for */
  | { t: "error"; message: string; worktreeId?: string }
  /** a message no agent took, back in the box it was sent from: the words and the chips the daemon
   * returned to it (less any whose upload is gone), and the reason, to the tab that sent it */
  | { t: "unsent"; boxId: string; text: string; items: AttachmentInput[]; message: string };

/** a message waiting its turn, as its queued row shows it and as "edit" puts it back */
export interface QueuedMessage {
  text: string;
  attachments?: AttachmentInput[];
}

/** A picture asked of a tab, on an agent's behalf: the name its answers come back under, and
 * whether the whole document is wanted rather than the part on screen. With `theirs` it is of the
 * person's own preview as it stands. Without, it is of the agent's own page: `path` is a page to
 * load on it first, as a path on the preview's own origin; `at` is where to put it up when the
 * tab holds none and no path was asked, which is where it last was; `width` and `height` are a
 * size to draw it at for this picture, in CSS pixels; `measure` is selectors, each naming one
 * element whose place and size come back with the picture. */
export interface ShotAsk {
  ask: string;
  full?: boolean;
  theirs?: true;
  path?: string;
  at?: string;
  width?: number;
  height?: number;
  measure?: string[];
}

/** A press asked of the tab that holds the agent's page: the name its answers come back under,
 * the act, with any point already in the frame's CSS pixels, and the page the agent was last
 * shown its page on (path, query and hash). The tab presses only while its page is still there:
 * what the agent names was read off that page. A point comes with the view it was read off too. */
export interface PressAsk {
  ask: string;
  act: PressAct;
  page: string;
  seen?: Seen;
}

/** the terminal stream: bytes for xterm, which the shell routes around its store */
export type TermServerMsg = Extract<ServerMsg, { t: "term-data" | "term-snapshot" | "term-exit" }>;
/** the editor's file answers, which the shell's file sync pairs with its requests */
export type FileServerMsg = Extract<ServerMsg, { t: "file-read" | "file-written" | "file-blame" }>;

// ---- client → daemon: schemas are the source of truth ----

const id = z.string().min(1).max(200);
const permissionModeSchema = z.enum(["sandbox", "auto", "ask", "plan"]);
/** a worktree-relative path; the daemon still canonicalises and bounds it (resolveInside) */
const relPath = z.string().min(1).max(4096);
/** a commit the shell is echoing back from a git-log it was sent. Hex-only, so it can never carry
 * an option or a revision expression into the `git show` that reads it. */
const sha = z.string().regex(/^[0-9a-f]{4,40}$/);
/** a request the shell pairs with its answer, which echoes it */
const seq = z.number().int().min(0);
/** A GitHub host by name, already in the form `githubHost` gives: the shell reduces what was
 * typed before it sends. It becomes gh's `--hostname`, so nothing but a host name passes. */
const ghHost = z
  .string()
  .max(253)
  .refine((h) => githubHost(h) === h, { message: "not a GitHub host's name" });
/** a chat message */
const prose = z.string().max(MESSAGE_MAX_CHARS);
/** what rides behind a message out of the transcript, paragraph by paragraph: the page under the
 * user's eyes, what they ran, a new project's brief. The daemon adds its own and wraps them into
 * one block, so nothing here carries a wrapper of its own. */
const ambient = z.array(prose).max(8);
const prompt = z.string().max(20_000);
const shellCommand = z.string().max(2_000);
const termSize = z.number().int().min(1).max(500);
/** keystrokes, or a paste the shell chunks */
const termInput = z.string().max(65_536);
/** which of a worktree's streams: SHELL_STREAM, or a proc named in toyon.json */
const streamName = z.string().min(1).max(100);
/** a preview page as the route bar keys it: a path and maybe a hash route, never a whole URL */
const routePath = z.string().min(1).max(2_000);
/** a page's title as the document has it; the daemon collapses and caps it to what it keeps */
const pageTitle = z.string().max(PAGE_TITLE_MAX_CHARS);

/** what an upload answered with: the name its bytes are held under until a message records them */
const uploadId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** an image as the shell sends it: already downscaled and uploaded, so the frame names it by id */
const imageInputSchema = z.object({
  kind: z.literal("image"),
  name: z.string().max(200),
  mimeType: z.enum(IMAGE_MIME_TYPES),
  upload: uploadId,
  bytes: z.number().int().min(1).max(IMAGE_MAX_BYTES),
  width: z.number().int().min(1).max(IMAGE_MAX_EDGE),
  height: z.number().int().min(1).max(IMAGE_MAX_EDGE),
  /** the picked elements this picture was taken with, each by its selector: what a pick or a mark
   * of the preview attached beside it. The picture names its elements and not the other way
   * round, because an image's number changes when its message is said again and a selector
   * does not. */
  shows: z.array(z.string()).max(ATTACHMENT_LIMITS.pick).optional(),
  /** what Toyon drew on the picture, so the agent does not take it for the page's own */
  drawn: z.enum(SHOT_MARKS).optional(),
});

/** the file and lines a selection copied in the editor came from */
const pasteSourceSchema = z.object({
  path: z.string().min(1).max(4096),
  startLine: z.number().int().min(1),
  endLine: z.number().int().min(1),
  ref: z.string().max(64).optional(),
});

/** a paste as the shell sends it; the daemon derives the counts rather than trusting them */
const pasteInputSchema = z.object({
  kind: z.literal("paste"),
  text: z.string().min(1).max(PASTE_MAX_CHARS),
  /** the file it came from, when it was pasted or dropped as one */
  name: z.string().max(200).optional(),
  source: pasteSourceSchema.optional(),
});

/** a file as the shell sends it: uploaded when it was attached, whatever its type */
const fileInputSchema = z.object({
  kind: z.literal("file"),
  upload: uploadId,
  name: z.string().min(1).max(200),
  bytes: z.number().int().min(1).max(UPLOAD_MAX_BYTES),
  /** the bytes read as text, as the upload found them: whether a chip can show its contents */
  text: z.boolean(),
});

/** a picked element as the shell sends it: paths already relative to the checkout it was picked in,
 * and the text and markup the bridge captured, bounded at the bridge's own caps */
const pickInputSchema = pickMetaSchema.extend({
  kind: z.literal("pick"),
  text: z.string().max(120),
  html: z.string().max(600),
});

export const attachmentInputSchema = z.discriminatedUnion("kind", [
  imageInputSchema,
  pasteInputSchema,
  fileInputSchema,
  pickInputSchema,
]);
export type AttachmentInput = z.infer<typeof attachmentInputSchema>;
export type ImageInput = Extract<AttachmentInput, { kind: "image" }>;
export type PasteInput = Extract<AttachmentInput, { kind: "paste" }>;
export type FileInput = Extract<AttachmentInput, { kind: "file" }>;
export type PickInput = Extract<AttachmentInput, { kind: "pick" }>;

/** in the order they were attached. The length is bounded before any element is parsed; the
 * per-kind bounds are checked once every element has. */
const attachmentList = z
  .array(attachmentInputSchema)
  .max(ATTACHMENTS_PER_MESSAGE)
  .superRefine((list, ctx) => {
    const over = overLimit(list);
    if (over) ctx.addIssue({ code: "custom", message: limitMessage(over) });
  });
const attachments = attachmentList.optional();
/** the composer box a message was written in. The daemon empties it as the message arrives, and
 * fills it again when no agent took the message. */
const boxId = id.optional();

/** one question's answer on an ask card: the option values chosen, and the note typed beside them */
const askAnswerSchema = z.object({
  selected: z.array(z.string().max(2_000)).max(32),
  note: z.string().max(10_000).optional(),
});

const procName = z.string().max(100);
/** a proc is a tab in the terminal pane, so it cannot take the shell's or the login's name */
const declaredProcName = procName
  .refine((n) => n !== SHELL_STREAM, `"${SHELL_STREAM}" is reserved for the shell tab`)
  .refine((n) => n !== LOGIN_STREAM, `"${LOGIN_STREAM}" is reserved for the login tab`);
/** how long a proc has to exit once it is told to, as the file writes it: one number and one unit */
const stopTimeout = z
  .string()
  .max(20)
  .superRefine((text, ctx) => {
    const ms = parseDuration(text);
    if (ms === null) return ctx.addIssue({ code: "custom", message: `"${text}" is not a duration like 15s` });
    if (ms < MIN_STOP_MS) ctx.addIssue({ code: "custom", message: `"${text}" is under 1s` });
    else if (ms > MAX_STOP_MS) ctx.addIssue({ code: "custom", message: `"${text}" is over 30s` });
  });

/** a proc in the long form: who runs it, what flips a copy to its own, its own setup and
 * teardown, the addresses a copy's page may point it at, and whether it is a terminal command.
 * Its keys are the ones a settings file may write inside a `run` entry. */
export const runProcSchema = z.object({
  cmd: shellCommand,
  from: z.enum(["trunk", "copy"]).optional(),
  paths: z.array(z.string().max(500)).max(50).optional(),
  setup: z.array(shellCommand).max(50).optional(),
  teardown: z.array(shellCommand).max(50).optional(),
  remotes: z
    .record(
      z.string().max(100),
      z
        .string()
        .max(2_000)
        .refine((u) => /^https?:\/\/\S+$/i.test(u), "a remote is an http(s) URL"),
    )
    .optional(),
  view: z.enum(PROC_VIEWS).optional(),
  rerun: z.boolean().optional(),
  still: z
    .string()
    .max(PREVIEW_PATH_MAX)
    .refine((p) => PREVIEW_PATH.test(p), "a still is a path on the command's own port, starting with one slash")
    .optional(),
  input: z
    .string()
    .max(PREVIEW_PATH_MAX)
    .refine((p) => PREVIEW_PATH.test(p), "an input is a path on the command's own port, starting with one slash")
    .optional(),
  stopTimeout: stopTimeout.optional(),
});
/** a proc: the command alone, or the long form */
const runEntrySchema = z.union([shellCommand, runProcSchema]);

export const landConfigSchema = z.object({
  route: z.enum(["merge", "push", "pr"]).optional(),
  automerge: z.boolean().optional(),
  mergeWith: shellCommand.optional(),
  method: z.enum(["merge", "squash", "rebase"]).optional(),
});

/** a ceiling as the file writes it: one number and one unit, inside the bounds a guard makes sense at */
const duration = z
  .string()
  .max(20)
  .superRefine((text, ctx) => {
    const ms = parseDuration(text);
    if (ms === null)
      return ctx.addIssue({ code: "custom", message: `"${text}" is not a duration like 30m, 90s or 1h` });
    if (ms < MIN_DURATION_MS) ctx.addIssue({ code: "custom", message: `"${text}" is under 10s` });
    else if (ms > MAX_DURATION_MS) ctx.addIssue({ code: "custom", message: `"${text}" is over 24h` });
  });
export const timeoutsSchema = z.object({
  setup: duration.optional(),
  check: duration.optional(),
  commit: duration.optional(),
});

/** a path under the root a copy keeps or is keyed by */
const cachePath = z
  .string()
  .max(500)
  .superRefine((p, ctx) => {
    const why = cachePathReason(p);
    if (why) ctx.addIssue({ code: "custom", message: why });
  });
const cachePaths = z.array(cachePath).min(1).max(50);
export const cacheConfigSchema = z.object({
  paths: cachePaths,
  key: z.array(cachePath).max(50).optional(),
  tools: z.array(shellCommand).max(20).optional(),
});

export const toyonConfigSchema = z
  .object({
    $schema: z.string().max(2_000).optional(),
    setup: z.array(shellCommand).max(50).optional(),
    teardown: z.array(shellCommand).max(50).optional(),
    run: z.record(declaredProcName, runEntrySchema),
    check: shellCommand.optional(),
    afterLand: z.array(shellCommand).max(50).optional(),
    land: landConfigSchema.optional(),
    timeouts: timeoutsSchema.optional(),
    cache: z.union([cachePaths, cacheConfigSchema]).optional(),
    preview: procName.optional(),
  })
  .superRefine((c, ctx) => {
    // auto-merge is GitHub's; on a local route it would promise something nothing does
    if (c.land?.automerge !== undefined && c.land.route !== "pr")
      ctx.addIssue({ code: "custom", path: ["land", "automerge"], message: 'automerge needs "route": "pr"' });
    // the command stands where GitHub's merge would, so it has a PR to land or nothing to do
    if (c.land?.mergeWith !== undefined && c.land.route !== "pr")
      ctx.addIssue({ code: "custom", path: ["land", "mergeWith"], message: 'mergeWith needs "route": "pr"' });
    // two answers to who merges the PR: GitHub once its rules allow, or the command now
    if (c.land?.mergeWith !== undefined && c.land.automerge)
      ctx.addIssue({
        code: "custom",
        path: ["land", "mergeWith"],
        message: "mergeWith and automerge both say who merges the pull request: keep one",
      });
    // the preview is the one proc every worktree runs itself: a page served from main would show
    // main's code in a worktree's frame, and a page pointed elsewhere would show no frame at all
    const top = previewProc(Object.keys(c.run), c.preview);
    const page = top === undefined ? "" : (c.run[top] ?? "");
    if (runFrom(page) === "trunk") {
      ctx.addIssue({ code: "custom", path: ["run", top!], message: `the preview "${top}" cannot be from the trunk` });
    }
    if (Object.keys(runRemotes(page)).length > 0) {
      ctx.addIssue({ code: "custom", path: ["run", top!], message: `the preview "${top}" cannot point at a remote` });
    }
    // paths say what flips a copy to its own; a proc every copy runs has nothing to flip, and
    // "no change flips it" is said by the trunk alone rather than by an empty list
    for (const [name, entry] of Object.entries(c.run)) {
      const paths = runPaths(entry);
      if (runFrom(entry) === "copy" && paths !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["run", name],
          message: `"${name}" is from the copy and has paths; drop one`,
        });
      } else if (paths !== undefined && paths.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["run", name],
          message: `"${name}" has an empty paths list; use "from": "trunk" for a command no change should flip`,
        });
      }
      // a terminal command is a program a person watches, with no address to share: main cannot
      // run it for a copy, no forwarder stands in front of it and nothing points it elsewhere
      const refuse = (message: string) => ctx.addIssue({ code: "custom", path: ["run", name], message });
      if (runView(entry) !== "terminal") {
        if (typeof entry !== "string" && entry.rerun !== undefined)
          refuse(`"${name}" has rerun without "view": "terminal"; only a terminal command is run again`);
        // a press with no tab reads its point off the still and is answered with the next one
        if (runInput(entry) !== undefined && runStill(entry) === undefined)
          refuse(`"${name}" has an input and no still; a press there is read off its still`);
        continue;
      }
      if (runFrom(entry) === "trunk")
        refuse(`"${name}" is a terminal command and cannot be from the trunk; every copy runs its own`);
      if (paths !== undefined) refuse(`"${name}" is a terminal command and has paths; drop them`);
      if (Object.keys(runRemotes(entry)).length > 0)
        refuse(`"${name}" is a terminal command and cannot point at a remote`);
      if (runStill(entry) !== undefined) refuse(`"${name}" is a terminal command and has a still; it serves nothing`);
      if (runInput(entry) !== undefined) refuse(`"${name}" is a terminal command and has an input; it serves nothing`);
    }
  });

export const themePrefsSchema = z.object({
  mode: z.enum(["dark", "light", "system", "daylight"]),
  light: z.string(),
  dark: z.string(),
});

export const clientMsgSchema = z.discriminatedUnion("t", [
  /** receive this worktree's stream (agent events, logs, queue, git status); replies with a
   * backfill. `since` is the highest raw seq of the chat the page holds: the backfill is what came
   * after it, when the transcript still has it, and the whole chat otherwise. */
  z.object({ t: z.literal("subscribe"), worktreeId: id, since: z.number().int().min(0).optional() }),
  z.object({ t: z.literal("unsubscribe"), worktreeId: id }),
  /** the worktree this tab is showing, or null while it shows none or is hidden; sent again on
   * reconnect. Looking is what keeps a worktree's dev servers running and what wakes them. */
  z.object({ t: z.literal("view"), worktreeId: id.nullable() }),
  z.object({
    t: z.literal("chat"),
    worktreeId: id,
    /** the sending tab: a message that brings an archived worktree back focuses it there */
    clientId: z.string().max(64).optional(),
    text: prose,
    context: ambient.optional(),
    attachments,
    boxId,
  }),
  z.object({
    t: z.literal("create-worktree"),
    /** the requesting tab's id, echoed as WorktreeInfo.createdBy so only that tab auto-focuses it */
    clientId: z.string().max(64).optional(),
    repoId: id,
    /** the provisional row the message was typed in: that very row becomes the worktree, so
     * nothing on screen swaps. Another tab may have claimed it first, in which case a fresh one is
     * made and `clientId` says which tab focuses it. */
    worktreeId: id.optional(),
    prompt,
    context: ambient.optional(),
    attachments,
    /** registry id; the daemon's default when absent */
    agent: id.optional(),
    /** what the agent may do without asking; the default mode when absent */
    mode: permissionModeSchema.optional(),
    /** move main's uncommitted changes into the new worktree */
    carry: z.boolean().optional(),
    boxId,
  }),
  /** change what the agent may do here without asking; takes effect on its next turn */
  z.object({ t: z.literal("set-worktree-mode"), worktreeId: id, mode: permissionModeSchema }),
  /** ask the agent to run another of its models here; takes effect on its next turn */
  z.object({ t: z.literal("set-worktree-model"), worktreeId: id, model: z.string().max(200) }),
  /** ask the agent to run at another of its effort levels here; takes effect on its next turn */
  z.object({ t: z.literal("set-worktree-effort"), worktreeId: id, effort: z.string().max(100) }),
  /** where this worktree's page reaches one shared proc: main's, its own (its setup first, the
   * page on main's meanwhile), or one of the proc's remotes (nothing runs here for it, and the
   * worktree's procs restart for the URL). A remote wins over the flip until moved again. */
  z.object({
    t: z.literal("set-proc-source"),
    worktreeId: id,
    name: procName,
    source: z.union([z.literal("main"), z.literal("here"), z.object({ remote: z.string().max(100) })]),
  }),
  /** archive a worktree: its directory and branch go, its chat and work are kept, and the rail's
   * archived section offers to restore it */
  z.object({ t: z.literal("archive-worktree"), worktreeId: id }),
  /** the project's archived worktrees; replies `archived` */
  z.object({ t: z.literal("list-archived"), repoId: id }),
  /** bring an archived worktree back: its directory, branch, uncommitted work and chat */
  z.object({
    t: z.literal("restore-worktree"),
    archiveId: id,
    /** as on create-worktree: only the tab that asked focuses the restored row */
    clientId: z.string().max(64).optional(),
    /** typed into the archived chat: the message goes to the agent once the worktree is back */
    message: z.object({ text: prose, attachments }).optional(),
    /** the box `message` was written in */
    boxId,
  }),
  /** delete an archived worktree for good: its chat, attachments and the commits kept for it */
  z.object({ t: z.literal("delete-archived"), archiveId: id }),
  /** take over a worktree git knows about but toyon did not create: the row's id, which the
   * daemon resolves to a path and then re-derives the list for, refusing anything not still on it */
  z.object({
    t: z.literal("adopt-worktree"),
    /** as on create-worktree: only the tab that asked focuses the promoted row */
    clientId: z.string().max(64).optional(),
    worktreeId: id,
    /** typed into the found worktree's box: the message goes to the agent once the row is toyon's */
    message: z.object({ text: prose, attachments }).optional(),
    /** the box `message` was written in */
    boxId,
  }),
  z.object({ t: z.literal("git-status"), worktreeId: id }),
  /** the file as the working tree has it, beside what it was at the merge-base with main; `ref`
   * reads it as that commit left it instead, and `since` keeps the working tree's copy and puts
   * that commit's beside it. Answered by exactly one `file-read`. */
  z.object({
    t: z.literal("read-file"),
    worktreeId: id,
    path: relPath,
    ref: sha.optional(),
    since: sha.optional(),
    seq,
  }),
  /** who last touched each line of the file, for the ghost after the caret's line; `ref` blames the
   * file as that commit left it. Answered by exactly one `file-blame`. */
  z.object({ t: z.literal("blame-file"), worktreeId: id, path: relPath, ref: sha.optional(), seq }),
  /** the branch's commits for the history tab */
  z.object({ t: z.literal("git-log"), worktreeId: id }),
  /** the files one commit touched, on expanding it in the history tab */
  z.object({ t: z.literal("git-commit"), worktreeId: id, sha }),
  /** the one press: commit if dirty (with `message`, else the suggested one), take main in, then
   * the repo's route: merge here, merge and push, or push and create a PR. On a worktree whose PR
   * is open it pushes the work the PR lacks, or merges the PR once there is none. Stops at the
   * first step that fails. */
  z.object({ t: z.literal("land"), worktreeId: id, message: z.string().max(5_000).optional() }),
  z.object({ t: z.literal("commit"), worktreeId: id, message: z.string().max(5_000) }),
  /** merge the sources' branches into the target worktree and remove them; a local merge, and the
   * target keeps its agent, procs and port */
  z.object({ t: z.literal("graft"), targetId: id, sourceIds: z.array(id).min(1).max(20) }),
  /** take main into the worktree; pressed mid-turn on a dirty tree it waits for the turn to end */
  z.object({ t: z.literal("sync-main"), worktreeId: id }),
  /** call off a sync waiting for the turn to end */
  z.object({ t: z.literal("unqueue-sync"), worktreeId: id }),
  /** run the repo's `afterLand` now: the manual half of the notice that toyon's own bundles are
   * behind the checkout it runs from */
  z.object({ t: z.literal("run-after-land"), repoId: id }),
  /** stop the daemon and start it again from the same entry. A chat mid-reply is waited out, and
   * the wait is announced in `update`. Every shell reconnects on its own, so this is the only frame
   * that answers by going away. */
  z.object({ t: z.literal("restart-daemon") }),
  /** drop a machine this daemon was handed, so it stops being listed on the next hello */
  z.object({ t: z.literal("forget-machine"), origin: z.string().max(2048) }),
  /** try a failed update again: install the newest Toyon and restart onto it once no chat is
   * mid-reply */
  z.object({ t: z.literal("update-now") }),
  /** a press on the version chip: ask the registry now. A newer version announces itself in
   * `update`, and whatever the check found comes back as `update-checked`, since a check that
   * finds nothing would otherwise say nothing. */
  z.object({ t: z.literal("check-update") }),
  /** an npx start: install Toyon globally, so `toyon` is a command and updates itself. How it
   * goes is announced in `global-install`. */
  z.object({ t: z.literal("install-global") }),
  /** turn the global install down, on this machine for good */
  z.object({ t: z.literal("dismiss-global-install") }),
  /** fast-forward the main checkout (`worktreeId` is main's row) to its upstream */
  z.object({ t: z.literal("pull-main"), worktreeId: id }),
  /** save the editor's text only over `base`, the version it was read or last saved as (null: no
   * file). Answered by exactly one `file-written`. */
  z.object({
    t: z.literal("write-file"),
    worktreeId: id,
    path: relPath,
    content: z.string().max(FILE_MAX_CHARS),
    base: z.string().max(64).nullable(),
    seq,
  }),
  /** a link in the chat to a file outside this worktree, by its absolute path: opened as the Dock
   * icon opens one, in the worktree it sits in or loose under a grant. Answered by one `open-path`
   * or `open-loose` to this socket, or by one `open-refused` carrying the seq. */
  z.object({ t: z.literal("open-by-path"), path: relPath, seq }),
  /** save a granted file's text only over `base`, the version open-loose or the last save named.
   * Answered by exactly one `loose-written`. */
  z.object({
    t: z.literal("write-loose"),
    id,
    content: z.string().max(FILE_MAX_CHARS),
    base: z.string().max(64).nullable(),
    seq,
  }),
  /** answered by a `files`, when `tracked` asks for the index to be read again, and always by
   * an `ignored-files`, in whichever order they are ready */
  z.object({ t: z.literal("list-files"), worktreeId: id, tracked: z.boolean() }),
  /** open the `/` menu on a worktree whose agent has not run yet: start it so it says what
   * commands it has. Answered by an `agent-commands` push, or by nothing if it will not start. */
  z.object({ t: z.literal("list-commands"), worktreeId: id }),
  /** answered by `search-results` parts, the last one `done`, unless a later `search` or a
   * `search-stop` from the same socket stops it first; then no more parts come */
  z.object({ t: z.literal("search"), worktreeId: id, query: z.string().max(500) }),
  /** the search palette closed: whatever search still runs for this socket is work nobody reads */
  z.object({ t: z.literal("search-stop") }),
  /** a ⌘I pick on a page that recorded no file: find the element in the source by what it shows.
   * Answered by one `element-sources`. */
  z.object({ t: z.literal("find-element"), worktreeId: id, seq, element: elementTraitsSchema }),
  z.object({ t: z.literal("design-scan"), worktreeId: id }),
  /** throw away the uncommitted changes to these files: one row's, or every row checked in the
   * changes list. One message for the set, so the status push and the check run once after all of
   * them rather than once per file. */
  z.object({ t: z.literal("discard-files"), worktreeId: id, paths: z.array(relPath).min(1).max(500) }),
  /** run the repo's check here and write the recap and the commit message, by hand: for a verdict
   * the tree moved under, a turn that stopped short of one, or none at all. Answered by the
   * worktree's landing on the rows frame; refused while its agent is mid-turn. A `note` is what
   * the person typed after the verb, for the commit message to carry. */
  z.object({ t: z.literal("judge"), worktreeId: id, note: z.string().max(500).optional() }),
  /** send the worktree's agent the turn that fixes a dev server that crashed or never answered;
   * on a lead, whose box starts work, the fix is the worktree that box would start. `clientId` as
   * on create-worktree. */
  z.object({ t: z.literal("fix-preview"), worktreeId: id, clientId: z.string().max(64).optional() }),
  /** send the worktree's agent the turn that fixes the failed command on this row, with what it
   * printed: the press on an offer the daemon made by marking the row's end fixable */
  z.object({ t: z.literal("fix"), worktreeId: id, toolId: z.string().min(1).max(200) }),
  /** send the worktree's agent on from a turn that was stopped or that failed, when that is the
   * last thing in its chat: the press on the offer the box makes after a stop or an error */
  z.object({ t: z.literal("continue"), worktreeId: id }),
  z.object({ t: z.literal("reveal"), worktreeId: id, path: relPath.optional() }),
  /** reveal in Finder a path outside this worktree, by its absolute path on the daemon's disk, as
   * `open-by-path` names one; a path that is not there is an error frame */
  z.object({ t: z.literal("reveal-path"), path: relPath }),
  /** put a file of this worktree on the clipboard of the daemon's machine as the file itself, to
   * paste where a file is taken; one that is gone is an error frame */
  z.object({ t: z.literal("copy-file"), worktreeId: id, path: relPath }),
  /** the same for a path outside this worktree, by its absolute path on the daemon's disk, as
   * `reveal-path` names one */
  z.object({ t: z.literal("copy-file-path"), path: relPath }),
  /** reveal in Finder the daemon's copy of an attachment a sent message carries, by the worktree
   * and stored name the chat fetches it by; one that is gone is an error frame */
  z.object({ t: z.literal("reveal-attachment"), worktreeId: id, file: z.string().min(1).max(120) }),
  /** reveal in Finder a chat as the file on disk another tool is pointed at, by the id of its
   * worktree, live or archived; a chat nothing has been written to yet is an error frame */
  z.object({ t: z.literal("reveal-transcript"), worktreeId: id }),
  z.object({ t: z.literal("stop-agent"), worktreeId: id }),
  /** the person is looking at this worktree right now: clears the rail's unseen ring */
  z.object({ t: z.literal("seen"), worktreeId: id }),
  /** put the ring back on a worktree to come back to; the next `seen` clears it */
  z.object({ t: z.literal("mark-unread"), worktreeId: id }),
  /** a composer box's unsent text as it stands, so another tab or device, and an archive, keep it;
   * `boxId` is a worktree's id or a repo's new-worktree draft */
  z.object({ t: z.literal("set-draft"), boxId: id, text: prose, clientId: z.string().max(64).optional() }),
  /** what is attached in a composer box and not yet sent, kept beside its text for the same reasons */
  z.object({
    t: z.literal("set-attachments"),
    boxId: id,
    items: attachmentList,
    clientId: z.string().max(64).optional(),
  }),
  /** the window came back from another app, where files may have changed: recount the project's
   * rows and re-read its open changes lists */
  z.object({ t: z.literal("refresh-git"), repoId: id }),
  /** the preview settled on a page (the shell waits out redirects): count it toward the repo's
   * list. `path` is the page's key (routeKey), which the daemon recomputes rather than trusts, and
   * `title` the document's when the dwell ended. */
  z.object({ t: z.literal("visit"), worktreeId: id, path: routePath, title: pageTitle.optional() }),
  /** a counted page's title settled later: renames it without counting another visit */
  z.object({ t: z.literal("page-title"), worktreeId: id, path: routePath, title: pageTitle }),
  /** take a page off the repo's list */
  z.object({ t: z.literal("forget-visit"), repoId: id, path: routePath }),
  /** the preview's page threw: an uncaught error or an unhandled rejection the bridge reported,
   * with where it was thrown when the page said. The daemon keeps what the page has thrown since
   * it last loaded, for the agent to read; the shell keeps none of it. */
  z.object({
    t: z.literal("page-error"),
    worktreeId: id,
    message: z.string().min(1).max(PAGE_ERROR_MAX_CHARS),
    /** it was the agent's own page that threw, and not the person's preview */
    agent: z.literal(true).optional(),
  }),
  /** the preview's page started over, or hot-swapped what it runs: what it threw before is gone.
   * With `agent`, the agent's own page did. */
  z.object({ t: z.literal("page-loaded"), worktreeId: id, agent: z.literal(true).optional() }),
  /** the answer to a `shot-ask`: the picture, uploaded as an image already within the image
   * bounds, the page it is of (path, query and hash), whether that is the agent's own page
   * rather than the person's preview, whether the tab put that page up for this ask, its size in
   * pixels, how wide the page was laid out in CSS pixels, and what the renderer could not draw
   * as it stands on screen, each in a few words */
  z.object({
    t: z.literal("shot-taken"),
    ask: id,
    upload: uploadId,
    page: routePath,
    agent: z.boolean(),
    opened: z.literal(true).optional(),
    width: z.number().int().min(1).max(IMAGE_MAX_EDGE),
    height: z.number().int().min(1).max(IMAGE_MAX_EDGE),
    across: z.number().int().min(1).max(PRESS_POINT_MAX).optional(),
    leftOut: z.array(z.string().min(1).max(80)).max(12),
    /** the view the picture shows (`Seen`), when it is of the part on screen of the agent's own
     * page: what a point the agent reads off the picture is good for */
    seen: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number()]).optional(),
    /** what the page read of the elements a `measure` named, in the order asked */
    measured: measuredSchema.optional(),
  }),
  /** The other answer: this tab drew no picture, and why, in words the agent reads. `why` is
   * which way (`PressMiss`): a tab that did nothing to a page leaves another free to be asked,
   * and one that loaded or moved the agent's page and then drew nothing does not, since the next
   * would put up a second page. */
  z.object({
    t: z.literal("shot-failed"),
    ask: id,
    why: z.enum(PRESS_MISSES),
    reason: z.string().min(1).max(200),
  }),
  /** the answer to a `press-ask`, sent the moment the page says what it did: the page's sentence,
   * where the press landed in the frame's viewport, and the page the agent's page was on. The picture comes
   * after it, as a `shot-taken` or a `shot-failed` under the same `ask`. */
  z.object({
    t: z.literal("press-done"),
    ask: id,
    did: z.string().min(1).max(PRESS_SAID_MAX),
    at: z.tuple([z.number(), z.number()]).optional(),
    page: routePath,
  }),
  /** the other answer: this tab did not press, or cannot say that it did. `why` is which
   * (`PressMiss`), since only a tab that sent the page nothing leaves another free to be asked. */
  z.object({
    t: z.literal("press-failed"),
    ask: id,
    why: z.enum(PRESS_MISSES),
    reason: z.string().min(1).max(PRESS_SAID_MAX),
  }),
  /** take a waiting message out of the queue; with `edit`, back into the worktree's box, words and chips */
  z.object({
    t: z.literal("unqueue"),
    worktreeId: id,
    index: z.number().int().min(0),
    edit: z.boolean().optional(),
  }),
  /** a message already sent, back into the worktree's box to be said again with a change: its
   * words, and what it carried. `seq` is its place in the transcript. */
  z.object({ t: z.literal("redraft"), worktreeId: id, seq: z.number().int().min(0) }),
  z.object({ t: z.literal("changed-ranges"), worktreeId: id, path: relPath }),
  /** the remarks on the worktree's PR, for their page */
  z.object({ t: z.literal("pr-comments"), worktreeId: id }),
  z.object({ t: z.literal("rename-worktree"), worktreeId: id, title: z.string().min(1).max(200) }),
  /** `kind` is the setup pane's answer to committed or kept local: which of the pair the save
   * writes, in the place the settings already are; the sibling it displaces is taken away */
  z.object({
    t: z.literal("confirm-config"),
    repoId: id,
    config: toyonConfigSchema,
    kind: z.enum(["shared", "local"]),
  }),
  /** open another repo in this daemon (the project switcher's "open folder"); `~` is expanded */
  z.object({ t: z.literal("register-repo"), path: z.string().min(1).max(4_000) }),
  /** make a project where there was not one and open it: a new folder, a clone of a remote, or a
   * folder already there that is not a project yet, empty or with files in it (`init`, where `name`
   * is that folder's own name and its files go into the first commit). `parent`
   * and `name` stay apart because the rule is structural (exactly one leaf under a parent that
   * already exists), and rebuilding it by splitting a joined string daemon side would let the row
   * promise something the daemon then refuses. `~` is expanded daemon side. */
  z
    .object({
      t: z.literal("create-repo"),
      mode: z.enum(["create", "clone", "init"]),
      parent: z.string().min(1).max(4_000),
      name: z.string().min(1).max(100),
      /** clone only: what to clone from. Any git remote, not just GitHub */
      url: z.string().min(1).max(2_000).optional(),
      /** clone only: the branch to check out, when the URL pasted was a page on one */
      branch: z.string().min(1).max(250).optional(),
      /** git's name and email, written to the global config before the first commit, for someone
       * whose git has none (hello's `gitIdentity`). Either may be left out: the daemon fills what
       * is missing from the account it runs as. */
      identity: z
        .object({
          name: z.string().trim().min(1).max(200).optional(),
          email: z.string().trim().min(1).max(254).optional(),
        })
        .optional(),
    })
    .superRefine((m, ctx) => {
      if (m.mode === "clone" && !m.url) ctx.addIssue({ code: "custom", path: ["url"], message: "a clone needs a url" });
      if (m.mode !== "clone" && m.url)
        ctx.addIssue({ code: "custom", path: ["url"], message: "only a clone takes a url" });
      if (m.mode !== "clone" && m.branch)
        ctx.addIssue({ code: "custom", path: ["branch"], message: "only a clone takes a branch" });
    }),
  /** git's name and email into the global config, with no project being made: the palette's way
   * to change them later. Answered to every shell with `git-identity`. */
  z.object({
    t: z.literal("set-git-identity"),
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().min(1).max(254),
  }),
  /** the panel that changes git's name and email was opened: what does git hold now. Answered
   * with `git-identity-held`. */
  z.object({ t: z.literal("read-git-identity") }),
  /** Sign this machine in to GitHub through the GitHub CLI, which the daemon downloads when the
   * machine has none. Answered at once; every step after it is a `github` frame to every shell. */
  z.object({ t: z.literal("github-connect"), host: ghHost.optional() }),
  /** stop a sign-in that is waiting on its code */
  z.object({ t: z.literal("github-cancel") }),
  /** sign the GitHub CLI out of the account it holds on this machine */
  z.object({ t: z.literal("github-signout"), host: ghHost }),
  /** the panel that shows the account was opened: ask who is signed in, if that was not asked lately */
  z.object({ t: z.literal("github-read") }),
  /** take back a project toyon made (`RepoInfo.made`) that is still exactly as it was made: forget it
   * and remove what was made, so the new-project page can make it again under another name or place */
  z.object({ t: z.literal("unmake-repo"), repoId: id }),
  /** stop a clone that is still running and forget it; the half-made folder goes with it */
  z.object({ t: z.literal("cancel-import"), id }),
  /** what folders and files could complete this partial path (project picker autocomplete) */
  z.object({ t: z.literal("browse-path"), path: z.string().max(4_000) }),
  /** open the OS folder dialog at `start`, for where a new project goes or for a project folder to
   * open (the new-project page's two folder controls, which the dialog's prompt names); answered with
   * `folder-chosen` */
  z.object({
    t: z.literal("choose-folder"),
    start: z.string().max(4_000),
    purpose: z.enum(["location", "open"]),
  }),
  /** open the OS file dialog at `start`, from the project picker's disk form. The file picked is
   * opened as `open-by-path` opens one: answered by one `open-path` or `open-loose` to this socket,
   * nothing on cancel, and an error frame when the file is refused */
  z.object({ t: z.literal("choose-file"), start: z.string().max(4_000) }),
  /** close the dialog `choose-folder` or `choose-file` opened: Escape in the shell while it is up,
   * or the form closing */
  z.object({ t: z.literal("cancel-folder") }),
  /** drop a repo from the daemon; refused while it still has task worktrees */
  z.object({ t: z.literal("forget-repo"), repoId: id }),
  z.object({ t: z.literal("set-theme"), prefs: themePrefsSchema }),
  /** the browser's own IANA timezone, which is the only place the person's longitude is known: a
   * cloud daemon sits in whatever zone its VM does. Answered with `daylight`. */
  z.object({ t: z.literal("zone"), tz: z.string().max(100) }),
  z.object({ t: z.literal("set-default-agent"), agent: id }),
  /** what new worktrees of this agent ask for, picked in the composer: one of its advertised model
   * ids or effort levels, the empty value its own default. Stamped on the record at birth where
   * the create names none. */
  z.object({
    t: z.literal("set-agent-pick"),
    agent: id,
    field: z.enum(["model", "effort"]),
    value: z.string().max(200),
  }),
  /** what new worktrees of this repo start with, picked in the composer: one of the three modes;
   * the empty value the default again */
  z.object({
    t: z.literal("set-repo-pick"),
    repoId: id,
    field: z.literal("mode"),
    value: z.string().max(100),
  }),
  z.object({ t: z.literal("set-keep-awake"), mode: z.enum(KEEP_AWAKE_MODES) }),
  /** (re)download an agent's adapter; progress arrives as `agents` broadcasts. `anyway` is the
   * press that runs it past the machine's minimum release age rule, on a `held` failure */
  z.object({ t: z.literal("install-agent"), agent: id, anyway: z.boolean().optional() }),
  /** log the worktree's agent in with one of the methods it offered; a key rides along when asked for */
  z.object({
    t: z.literal("agent-auth"),
    worktreeId: id,
    methodId: z.string().max(100),
    apiKey: z.string().max(1000).optional(),
  }),
  /** send the message that was refused for want of credentials again */
  z.object({ t: z.literal("agent-retry"), worktreeId: id }),
  /** answer an open question card. `answers` is positional, one per question the card asked;
   * leaving it out is the skip button, which the agent hears as "the person passed". What was
   * attached to the card follows the answer into the turn as a message of the person's own, since
   * the answer itself can carry only words; `boxId` is the card's box, emptied as the frame arrives
   * the way a message's is */
  z.object({
    t: z.literal("agent-answer"),
    worktreeId: id,
    askId: z.string().max(64),
    answers: z.array(askAnswerSchema).max(8).optional(),
    clientId: z.string().max(64).optional(),
    attachments,
    boxId,
  }),
  /** click one of the options on a permission card. The agent's request takes the option alone,
   * so `note`, the words typed beside the pick, follows it into the turn as a message of the
   * person's own */
  z.object({
    t: z.literal("agent-decide"),
    worktreeId: id,
    askId: z.string().max(64),
    choiceId: z.string().max(200),
    note: z.string().max(10_000).optional(),
  }),
  /** the verb: a new worktree for part of this work, in project `repoId` (this one, or another
   * open one). `text` is the person's own words for what it should do; the agent is asked to
   * propose one piece when it has the tool, and the card is raised from the text alone when not */
  z.object({ t: z.literal("handoff-ask"), worktreeId: id, repoId: id, text: prompt.optional() }),
  /** move one piece on a pieces list; recorded on the transcript, so every tab sees it */
  z.object({
    t: z.literal("handoff-fate"),
    worktreeId: id,
    id: z.string().max(64),
    pieceId: z.string().max(16),
    fate: z.enum(["here", "worktree", "send", "skip"]),
  }),
  /** answer Toyon's own handoff card: go acts on the list as the fates stand, with `note` added to
   * every piece; not go closes it */
  z.object({
    t: z.literal("handoff-answer"),
    worktreeId: id,
    id: z.string().max(64),
    go: z.boolean(),
    note: z.string().max(5_000).optional(),
  }),
  /** drop this agent's stored credential (ACP logout), whatever worktree it was logged in from */
  z.object({ t: z.literal("agent-logout"), agent: id }),
  /** a surface showing this agent is not ready came on screen: look again, if the daemon agrees it is worth it */
  z.object({ t: z.literal("agent-check"), agent: id }),
  /** settings: the files this agent reads and the MCP servers it will load, for the repo when given */
  z.object({ t: z.literal("agent-config"), agent: id, repoId: id.optional() }),
  /** reveal one of those files in Finder; `file` is the id the agent-config reply named */
  z.object({ t: z.literal("reveal-agent-file"), agent: id, file: z.string().max(64), repoId: id.optional() }),
  /** raw VS Code theme JSON/JSONC text picked in the browser */
  z.object({ t: z.literal("import-theme"), name: z.string().max(300), source: z.string().max(2_000_000) }),
  z.object({ t: z.literal("rescan-themes") }),
  /** open (or reopen) one of the worktree's streams at this size and receive it; replies
   * term-snapshot. `stream` is SHELL_STREAM or a proc's name. */
  z.object({ t: z.literal("term-open"), worktreeId: id, stream: streamName, cols: termSize, rows: termSize }),
  z.object({ t: z.literal("term-input"), worktreeId: id, stream: streamName, data: termInput }),
  z.object({ t: z.literal("term-resize"), worktreeId: id, stream: streamName, cols: termSize, rows: termSize }),
  /** restart the stream: a proc goes back under supervision, the shell comes back empty */
  z.object({ t: z.literal("term-restart"), worktreeId: id, stream: streamName }),
  /** the tab went away: stop streaming to this socket (the stream keeps running) */
  z.object({ t: z.literal("term-close"), worktreeId: id, stream: streamName }),
  /** run one command in the worktree (a `!` message from the composer): no reply frame, the result
   * arrives on the agent stream as a tool-start / tool-end pair under SHELL_TOOL */
  z.object({ t: z.literal("exec"), worktreeId: id, command: shellCommand.min(1) }),
  /** kill the command running under this row: its whole process group, so what it started goes
   * with it. Two commands at once each have a stop of their own. */
  z.object({ t: z.literal("exec-stop"), worktreeId: id, toolId: id }),
  /** kill the run of that kind out on the worktree (its setup command, its check, its commit with
   * the hooks in it); the run's own end reports it as terminated */
  z.object({ t: z.literal("run-stop"), worktreeId: id, kind: z.enum(["setup", "check", "commit"]) }),
  /** bring the worktree's preview up from wherever it stands: a parked one (back from the archive,
   * or taken over) starts, a crashed or stopped proc restarts, an asleep or cold row wakes. The
   * boot pane's buttons and ⌘R on a row whose app is down. */
  z.object({ t: z.literal("preview-start"), worktreeId: id }),
  /** the ref palette: local branches, remote branches and open PRs matching the query; replies
   * `refs`. An empty query lists the work that is open. */
  z.object({ t: z.literal("search-refs"), repoId: id, query: z.string().max(200) }),
  /** what the project's chats say, live worktrees and archived ones: the person's messages and the
   * model's prose, never tool output; replies `chat-hits` */
  z.object({ t: z.literal("search-chats"), repoId: id, query: z.string().max(200) }),
  /** open a ref as a worktree toyon owns. `ref` is what the `refs` reply carried; a PR's title and
   * url ride along for the record, since only the hit knew them. */
  z.object({
    t: z.literal("open-ref"),
    /** as on create-worktree: only the tab that asked focuses the new row */
    clientId: z.string().max(64).optional(),
    repoId: id,
    kind: z.enum(["branch", "remote", "pr"]),
    ref: z.string().min(1).max(300),
    pr: z.object({ title: z.string().max(300), url: z.string().max(500) }).optional(),
  }),
]);

export type ClientMsg = z.infer<typeof clientMsgSchema>;

/** a failed parse as one line: where, then why. Zod wraps the issue a record key or an array element
 * raised in a generic one ("Invalid key in record"), which is all the person would read about a proc
 * named "shell", so the reason is read from the innermost issue and the paths are joined on the way. */
export function issueReason(error: z.ZodError, fallback: string): string {
  let issue = error.issues[0];
  let path: PropertyKey[] = issue?.path ?? [];
  while (issue && (issue.code === "invalid_key" || issue.code === "invalid_element") && issue.issues[0]) {
    issue = issue.issues[0];
    path = [...path, ...issue.path];
  }
  // a union names every branch's complaint; the one whose shape the input had (a list given a
  // list) is the branch that got past the type check, and its first issue is the reason
  if (issue?.code === "invalid_union") {
    const branch = issue.errors.find((errs) => errs[0]?.code !== "invalid_type") ?? issue.errors[0];
    const inner = branch?.[0];
    if (inner) {
      path = [...path, ...inner.path];
      return `${path.length ? `${path.map(String).join(".")}: ` : ""}${inner.message}`;
    }
  }
  const where = path.length ? `${path.map(String).join(".")}: ` : "";
  return `${where}${issue?.message ?? fallback}`;
}

/** parse one inbound frame; returns the message or a one-line reason */
export function parseClientMsg(raw: unknown): { ok: true; msg: ClientMsg } | { ok: false; reason: string } {
  const r = clientMsgSchema.safeParse(raw);
  if (r.success) return { ok: true, msg: r.data };
  return { ok: false, reason: issueReason(r.error, "invalid message") };
}

// The hand-written interfaces in model.ts / events.ts and the schemas above must describe the same
// shapes. These compile-time checks fail the build if either side drifts.
type Same<A, B> = A extends B ? (B extends A ? true : never) : never;
const _pickMeta: Same<z.infer<typeof pickMetaSchema>, PickMeta> = true;
const _config: Same<z.infer<typeof toyonConfigSchema>, ToyonConfig> = true;
const _prefs: Same<z.infer<typeof themePrefsSchema>, ThemePrefs> = true;
const _askAnswer: Same<z.infer<typeof askAnswerSchema>, AskAnswer> = true;
const _pasteSource: Same<z.infer<typeof pasteSourceSchema>, PasteSource> = true;
const _pickRef: Same<z.infer<typeof pickInputSchema>, Omit<PickRef, "n">> = true;
void _pickMeta;
void _pasteSource;
void _pickRef;
void _config;
void _prefs;
