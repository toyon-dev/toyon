// Agent stream events: the daemon's ACP session maps session/update notifications onto these, and
// the transcript JSONL stores them, so the shape is the ACP one with the fields the shell renders.

import type { ShotMark } from "../attachment.ts";
import type { LandMark, PermissionMode, ReviewFlag } from "../model.ts";

/** the tool name on a command the person ran from the composer (`!ls`): the daemon records it on
 * the transcript as a tool call so it renders where the agent's own commands do, and the shell
 * keys on the name to open the row, since its output is the reason it was run */
export const SHELL_TOOL = "shell";

/** the tool name on the repo's check, run by the daemon after a finished turn: the same row as a
 * `!` command (its output belongs in the conversation, and rides into the next message the same
 * way), but toyon's to run rather than the person's, so the shell does not open it as theirs */
export const CHECK_TOOL = "check";

/** the input on a SHELL_TOOL row. `landing` marks a git step the daemon ran for a landing rather
 * than a command the person typed: the same row, with the same stop and the same fix offer, but
 * the landed row that follows is what says it went well, so the shell's mark for a clean exit
 * stays on the typed ones */
export interface ShellInput {
  command: string;
  landing?: true;
}

/** Claude loading the schemas of tools it had deferred. The adapter knows no kind for it, so the
 * daemon files it as a search and the row reads as one: the search glyph, the loader's name, and
 * the names or words it searched for. The shell keys on the name to keep it on the row, since the
 * words alone under that glyph read as a search of the code. */
export const TOOL_SEARCH = "ToolSearch";

/** Claude asking the person a question. The call has no kind of its own, and the card takes the
 * row's place once the question is in, so the row is only ever seen while the agent writes it: the
 * shell keys on the name to say so, under the glyph the ask itself wears. */
export const ASK_TOOL = "AskUserQuestion";

/** The MCP server the daemon serves each agent, carrying Toyon's own tools. Adapters prefix a
 * tool's name with it (Claude: `mcp__toyon__handoff`), so the daemon folds every spelling back to
 * the bare name and the shell keys rows on that. */
export const TOYON_MCP_SERVER = "toyon";

/** The agent hands Toyon the pieces of the work it is planning, or one piece it came across.
 * Each goes on this worktree, a new one here, in another open project or in a project Toyon makes
 * for it, or an open worktree already on that part, and the person decides on the list. */
export const HANDOFF_TOOL = "handoff";

/** The agent asks Toyon which worktrees of this project exist, open and archived, by title and
 * branch with where each chat is on disk, with a query to find the one that worked on a topic:
 * what `git worktree list` cannot say, since git knows neither titles nor chats. */
export const WORKTREES_TOOL = "worktrees";

/** The agent asks Toyon to run a shared-tier proc in its worktree now, ahead of the edit that
 * would flip it: what the deterministic flip does a moment later, so the server is up by the time
 * the edit lands. No card, since nothing a person decides is in it; the transcript gets a note. */
export const OWN_TOOL = "own";

/** The agent stops the turn a worktree made from a piece of its own work is running: the stop the
 * person presses, reached from the chat that handed the piece off. No card, since a stop loses
 * nothing and the stopped chat offers the way on; that chat's stopped row says who asked and why. */
export const STOP_TOOL = "stop";

/** The agent asks Toyon to restart one run command of its own worktree, for a change the running
 * command's own reload cannot pick up, and is told whether the command came back. No card: a
 * restart loses nothing a press does not bring back, and the call's row says what and why. */
export const RESTART_TOOL = "restart";

/** The agent asks Toyon for a picture of its worktree's preview: of a page of its own there, which
 * a tab keeps where nobody sees it, or of the person's own preview as it stands. No card: it reads
 * what the preview serves and changes nothing the person has in front of them. The call's row
 * carries the picture. */
export const SHOT_TOOL = "screenshot";

/** The agent asks Toyon to press something on its own page of the preview (a click, typed text, a
 * key, a scroll), done by the page in the tab that holds it, and is told what was under the
 * press, with a picture of the page after it. Refused in plan mode and a card in ask mode: unlike
 * a picture, it does to the page what a hand would. The call's row says what was pressed. */
export const PRESS_TOOL = "press";

/** The agent offers the person a page of the preview: the call's row carries a press that sends
 * their own preview there. Nothing moves until they press it, so there is no card and no mode
 * refuses it. */
export const SHOW_TOOL = "show";

/** where one piece of a plan goes: the agent proposes one of the first three, the person may
 * change it, and `skip` is theirs alone */
export type PieceFate = "here" | "worktree" | "send" | "skip";

/** Where a piece goes when that is not the origin's own project: an open one, by its id, or one
 * Toyon makes when the piece's worktree is made, by its folder's name and the parent it goes in
 * (`parent` as it is shown and typed, home collapsed). */
export type PieceProject = { id: string; name: string } | { name: string; parent: string };

/** Whether the piece starts a project that does not exist yet. Asked of `parent`, not of a missing
 * `id`: a list forwarded from an old transcript can hold a project with neither. */
export const makesProject = (p: PieceProject | undefined): p is { name: string; parent: string } =>
  !!p && "parent" in p;

/** one piece of work the agent handed Toyon beside its plan */
export interface Piece {
  /** unique within its proposal (`p1`, `p2`, ...) */
  id: string;
  title: string;
  /** the title is the agent's cut to the name shape, not a name anyone chose: its worktree is
   * named from the plan by the namer when it is made, as a row born from a prompt is */
  provisional?: true;
  /** markdown that stands on its own: the plan its worktree is born with, or what is sent */
  plan: string;
  /** what this chat attached that the piece needs: named by the agent as the prompt captions
   * them ("Image 2", "Paste 1"), resolved to the refs when proposed, so the shell can draw them */
  attachments: AttachmentRef[];
  /** what the agent proposed; never `skip` */
  fate: Exclude<PieceFate, "skip">;
  /** `worktree`: what it waits for before it starts, resolved when proposed; absent to start at
   * once. `here`: what the origin's own work on it waits for, which the box under the composer
   * states until it lands. A worktree already open, or another piece of the same list by its id. */
  after?: { id: string; branch: string; title: string } | { piece: string };
  /** `send`: the open worktree the text goes to */
  to?: { id: string; branch: string; title: string };
  /** another project the piece goes to: its worktree is made there, or `to` is one of its rows.
   * One that is not made yet takes a worktree alone, and no wait. Absent for the origin's own
   * project. */
  project?: PieceProject;
}

/** what became of one piece when the person pressed go */
export interface PieceOutcome {
  pieceId: string;
  fate: PieceFate;
  /** the sibling made, or the worktree sent to */
  worktreeId?: string;
  title?: string;
  /** the project the worktree is in, when it is not the origin's */
  repoName?: string;
  /** queued until this branch lands; on a `here` piece, what the origin's own work waits for */
  after?: string;
  /** a `here` piece that waits for the origin's own landing: Toyon starts the agent on it then,
   * one such piece per landing */
  own?: true;
  /** in the daemon's words, when the piece could not be acted on */
  error?: string;
}

/** ACP's tool categories; what the shell keys "did this turn edit anything" on */
export type ToolKind =
  "read" | "edit" | "delete" | "move" | "search" | "execute" | "think" | "fetch" | "switch_mode" | "other";

/** display metadata for a picked element attached to a message */
export interface PickMeta {
  component: string | null;
  /** the JSX the element itself was rendered from */
  file: string | null;
  line: number | null;
  /** where the component holding it is written: for a `<button>` from a shared `<Button>`, `file`
   * is ui/Button.tsx and this the surface that writes `<Button>`. Null when the element's own JSX
   * is already that line, and when the component is mounted by the root render (the `<App />` in
   * main.tsx). */
  callFile: string | null;
  callLine: number | null;
  tag: string;
  selector: string;
}

/** an image the user attached. The bytes live in the daemon's attachment store; the shell fetches
 * them by worktree id + file. `n` counts per kind across the worktree session (see nextNumbers). */
export interface ImageRef {
  kind: "image";
  n: number;
  name: string;
  mimeType: string;
  bytes: number;
  width: number;
  height: number;
  /** basename under the store's <worktreeId>/ directory */
  file: string;
  /** the picked elements of the same message this picture was taken with, by selector */
  shows?: string[];
  /** what Toyon drew on it */
  drawn?: ShotMark;
}

/** a picture a tool call returned: a read of a screenshot, a command that printed an image. The
 * bytes live in the attachment store beside the message images, under a name made from the bytes
 * themselves, so the transcript keeps a ref and the same picture read twice is one file. */
export interface ToolImage {
  /** basename under the store's <worktreeId>/ directory */
  file: string;
  mimeType: string;
  bytes: number;
}

/** a picture the agent's prose named by a path on the daemon's machine (`![caption](/path.png)`),
 * copied into the store the way a tool's picture is: `path` is the target as the prose wrote it,
 * which is how the chat finds the copy for the image it draws */
export interface ReplyPicture extends ToolImage {
  path: string;
}

/** where a paste was copied from, when the shell's own editor copied it: the lines as they were
 * numbered at the moment of the copy, which later edits to the file do not move */
export interface PasteSource {
  /** relative to the worktree */
  path: string;
  startLine: number;
  endLine: number;
  /** the commit whose copy of the file it was; absent for the working tree */
  ref?: string;
}

/** a long paste the shell collapsed into a chip rather than dropping into the textarea. The text
 * lives in the daemon's attachment store like an image, so a 100k paste does not ride in every
 * backfill; `n` counts per kind, same rule as ImageRef. */
export interface PasteRef {
  kind: "paste";
  n: number;
  /** set when the paste came from a file rather than a text selection */
  name?: string;
  /** set when the paste is a selection copied in the editor, from either of its views */
  source?: PasteSource;
  chars: number;
  lines: number;
  /** first non-empty line, trimmed and capped: the chip's label and the prompt's header */
  preview: string;
  /** basename under the store's <worktreeId>/ directory */
  file: string;
}

/** a file the user attached, of any type. The agent is told where the stored copy is and reads it
 * there; the prompt never carries its bytes. `n` counts per kind, same rule as ImageRef. */
export interface FileRef {
  kind: "file";
  n: number;
  name: string;
  bytes: number;
  /** the bytes read as text, so the chip can show them */
  text: boolean;
  /** basename under the store's <worktreeId>/ directory */
  file: string;
}

/** an element picked in the preview. Nothing is stored for it, so the ref is the whole of it. Its
 * paths are relative to the checkout it was picked in, which makes them read the same in any
 * worktree of the repo the message goes to. `text` and `html` are what the bridge captured, at the
 * bridge's own caps. */
export interface PickRef extends PickMeta {
  kind: "pick";
  n: number;
  text: string;
  html: string;
}

/** what a sent message carried, in the order it was attached */
export type AttachmentRef = ImageRef | PasteRef | FileRef | PickRef;

/** one slash command the worktree's agent session advertises. `name` is verbatim as the agent
 * gave it: the Claude adapter re-expands `/mcp:server:cmd` on the way back, so normalising it
 * here would break MCP prompts. */
export interface AgentCommand {
  name: string;
  description: string;
  /** what the arguments are, when the command takes any */
  hint?: string;
  /** where the person wrote it, when the daemon found it on disk under that name: a skill or
   * command file in the project, in their home folder, or in a plugin folder their agents.json
   * loads. Absent for what the agent brings of its own (built-ins, bundled and marketplace skills,
   * a command a mod registers at runtime), which the agent never says apart. The `/` menu leads
   * with these before anything else. */
  origin?: CommandOrigin;
}

export type CommandOrigin = "project" | "user" | "plugin";

/** one way to log the agent in, as it advertised over ACP */
export interface AuthMethodInfo {
  id: string;
  name: string;
  description?: string;
  /** terminal: toyon runs a command in the worktree's terminal pane; agent: the adapter does it
   * itself (opens a browser, takes a pasted key) */
  kind: "terminal" | "agent";
  /** the adapter wants an API key with the request */
  needsKey?: boolean;
}

/** one choice in a question the agent asked */
export interface AskOption {
  /** what goes back to the agent. The agent's own enum names it, so it is not always the label */
  value: string;
  label: string;
  description?: string;
  /** a longer sample the agent attached to this option (a mockup, a snippet) */
  preview?: string;
}

/** one question inside an ask card. A single AskUserQuestion call carries up to four of them and
 * they are answered together, because the wire is one request with one response. */
export interface AskQuestion {
  /** unique within the card; an answer's position refers to it */
  id: string;
  /** empty when the card's own message is already the question */
  text: string;
  /** the short label the agent gave it ("Approach"), when it gave one */
  header?: string;
  options: AskOption[];
  multi?: boolean;
  /** the agent will take typed text for this question; `label` is what it called that field */
  note?: { label: string };
  required?: boolean;
}

/** what a person answered one question with */
export interface AskAnswer {
  /** option values, never labels */
  selected: string[];
  note?: string;
}

/** one button on a permission ask. Mirrors ACP's PermissionOption, redeclared because `shared`
 * runs in the browser and must not pull in the ACP SDK. */
export interface AskChoice {
  id: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

export type AskOutcome = "answered" | "skipped" | "cancelled" | "expired";

/** a landed worktree as the message Toyon sent for its landing names it */
export interface NewsFrom {
  id: string;
  title: string;
  project?: string;
}

/** Why Toyon sent the agent a message nobody typed: the person pressed for it (to fix a row that
 * failed, to go on after a turn that was stopped or that failed), or something happened that
 * gives the agent something to do and Toyon sent the message itself */
export interface Asked {
  /** `preview` is a dev server that will not come up. `news` is the message Toyon sent on its own
   * for what the agent had not been told: what became of the work handed off (a landing
   * elsewhere, an answer on Toyon's own card, a worktree gone before it landed) or a failure
   * that is the agent's to fix (the check, a hook, a conflict). Nobody pressed for it, so the
   * chat draws it as a message, and `why` is what the agent is to do, worded to follow who it
   * is from. Every other kind is a press. */
  kind: "hook" | "conflict" | "check" | "command" | "preview" | "stopped" | "failed" | "handoff" | "news";
  why: string;
  /** `news` of a landing: the worktrees that landed, which the chat names as who the message is
   * from, since to the person it is that chat reporting back; `project` when it is not this
   * one. Absent for news with no other chat behind it: an answer on Toyon's own card, a failure. */
  from?: NewsFrom[];
  /** the row of the command that failed, when the failure was one: what it printed went to the
   * agent with this message, and its row is not offered or attached again */
  toolId?: string;
}

/** A failure Toyon met that is the agent's to fix, as the chat's record of it holds it: the
 * repo's check after a turn, a hook that refused a commit or a push, a rebase or merge that
 * stopped on conflicts. `toolId` is the row of the command that failed, which holds the command
 * and what it printed; a conflict has one when a step ran and stopped, and names the files in
 * `carried` when the clash was in the uncommitted work a sync carried across. */
export type Failed =
  | { kind: "check"; toolId: string }
  | { kind: "hook"; hook: string; toolId: string }
  | { kind: "conflict"; base: string; how: "rebase" | "merge"; toolId?: string; carried?: string[] };

/** A command's row that ended in something the agent can be asked to fix: a `!` command or the
 * repo's check that failed on its own exit, or a landing step a hook refused. Written by the
 * daemon on the rows it ran itself, never on an agent's own call. */
export interface Fixable {
  kind: "command" | "check" | "hook";
  /** the hook that refused the step, for kind `hook` */
  hook?: string;
}

/** The worktree whose agent wrote what another chat was handed, as it was then: kept whole,
 * since the row outlives it. `project` names the origin's project when it is not this one. */
export interface HandedOrigin {
  id: string;
  repoId: string;
  branch: string;
  title: string;
  project?: string;
}

/** A stop another chat's agent asked for, as the stopped chat names it: the worktree the piece
 * came from, and that agent's reason in its own words. */
export interface StoppedBy {
  origin: HandedOrigin;
  reason: string;
}

/** how loud an agent's notice is. ACP leaves the list open; a word outside it reads as `info`. */
export type NoticeSeverity = "info" | "warning" | "error";

export type AgentEvent =
  | { type: "user-message"; text: string; ts: number; attachments?: AttachmentRef[] }
  /** A message Toyon sent the agent on another agent's behalf, which the chat draws as a row of
   * Toyon's own and never as the person's words. `plan`: this worktree's first message, which
   * points the agent at the plan it was born with, at `path`; `message`: a piece of another
   * chat's work sent into this one, whose own markdown is `body`. `text` is what the agent was
   * sent, `note` what the person added when they approved it. */
  | {
      type: "handed";
      via: "plan" | "message";
      text: string;
      body?: string;
      path?: string;
      note?: string;
      origin: HandedOrigin;
      /** what the origin's chat attached for the piece, carried on this message */
      attachments?: AttachmentRef[];
      ts: number;
    }
  /** A message Toyon sent the agent itself, for the reason `why` names: a press, or news Toyon
   * sent on its own. Written as the message goes to the agent and not before, so its being on
   * the transcript says the agent was sent it. It opens a turn the way a person's message does,
   * but it is its own event so that nothing reading what the person said ever takes it for
   * their words: `text` is what the agent was told, and the chat shows `why`. */
  | ({ type: "fix-asked"; text: string; ts: number } & Asked)
  /** A failure that is the agent's to fix, which nobody pressed for. It draws nothing: the row
   * of the command that failed is above it, and the message Toyon sends for it follows. Written
   * so the agent is owed the word from here: it goes as Toyon's own message once the agent is at
   * rest, or rides a message of the person's that goes first. */
  | ({ type: "failure"; ts: number } & Failed)
  | { type: "turn-start"; ts: number }
  /** `messageId` names the agent's message the chunk belongs to, when it says. A message sent
   * mid-reply lands in the transcript between that reply's chunks, and the id is what tells the
   * rest of the reply apart from the answer to the message. */
  | { type: "text-delta"; text: string; messageId?: string }
  /** the daemon's copy of a picture a reply named by path, once the markdown naming it was whole
   * and the bytes were on disk: follows the delta that finished the link, and may trail the turn */
  | ({ type: "picture" } & ReplyPicture)
  | { type: "thinking-delta"; text: string }
  /** `parentToolId` is the call that spawned this one: a subagent's own tools arrive in the same
   * session as everything else, and only the id ties them to the row that started them. `subagent`
   * marks that spawning row itself. Both are absent for an agent that does not report either. */
  | {
      type: "tool-start";
      toolId: string;
      name: string;
      input: unknown;
      kind?: ToolKind;
      title?: string;
      parentToolId?: string;
      subagent?: boolean;
    }
  /** the agent refined a running tool call (a placeholder title became the real one, input arrived).
   * `background`: the call's own process has exited and what it started (a server put in the
   * background with `&`) is still running, so the row stays open for that, and its stop kills it.
   * `until` is the time what the row waits for is due, where one is known: a wakeup the agent
   * scheduled for itself, whose row stays open until the agent is back. */
  | {
      type: "tool-update";
      toolId: string;
      name?: string;
      title?: string;
      input?: unknown;
      kind?: ToolKind;
      background?: boolean;
      until?: number;
    }
  /** prose a subagent wrote, going to the row that spawned it rather than the transcript. It reads
   * as the main agent's own writing anywhere else, and the panel is where the rest of that call's
   * work already is. Superseded by the `tool-end` output, which is the report it finished with.
   * What a command the daemon itself watches printed (a `!` command, a landing step, one sent to
   * the background) comes the same way; a command the agent runs is `ToolOutput`, off the record. */
  | { type: "tool-delta"; toolId: string; text: string }
  /** `images` are the pictures the call returned, which the row shows in place of output it has
   * none of: a read of a png says nothing in words. `detached` is a spawn whose call returned with
   * its subagent launched and still to do its work. `fixable` is the daemon's word that the
   * failure can be handed to the agent. `cut` says the call never ran: a message steered into
   * the turn pre-empted the agent while it was writing the call, and the daemon ended it once
   * the agent moved on (acp/map.ts). It carries no output, and the shell draws no row for it. */
  | {
      type: "tool-end";
      toolId: string;
      output?: string;
      isError?: boolean;
      images?: ToolImage[];
      detached?: boolean;
      fixable?: Fixable;
      cut?: true;
    }
  /** The turn's last event, always: one per turn-start. `stopReason` is the agent's (ACP's
   * end_turn, max_tokens, refusal, ...) or the daemon's: `interrupted` for a stop, `failed` when
   * the turn ended in an error (the agent-error row before it says what), `auth` when it was
   * refused for want of a credential (the card before it says which), `lost` when the daemon
   * went away under the turn (written when the transcript is next opened). `by` is on a stop the
   * agent of another chat asked for through its `stop` tool; a stop without it is the person's. */
  | { type: "turn-end"; stopReason: string; by?: StoppedBy; ts: number }
  /** the agent's running figures after a reply: context tokens in use of the window's size, and
   * the session's spend so far when the agent prices itself (Claude does; a rate-limit notice
   * carries no cost). Cumulative on purpose: a turn's cost is the difference from the last one. */
  | { type: "usage"; used: number; size: number; cost?: number; ts: number }
  | { type: "session-info"; sessionId: string; model?: string; effort?: string }
  | { type: "agent-error"; message: string; ts: number }
  /** the turn was refused for want of credentials; the shell offers the methods as buttons.
   * `rejected` distinguishes "the credential it has was refused" from "it has none" — the second
   * comes from ACP's auth_required code, the first from reading the provider's 401 */
  | {
      type: "agent-auth-required";
      agent: string;
      agentName: string;
      methods: AuthMethodInfo[];
      rejected?: boolean;
      /** a method the agent offered is not in the list: the managed policy turned the plan sign-in
       * off, and the card says so rather than leaving a person to wonder where the button went */
      withheld?: boolean;
      /** the credential that lapsed is the agent's AWS session (Claude on Bedrock), so the methods
       * are the daemon's own, an `aws sso login` and the setting that makes the next one the
       * agent's job, not the agent's advertised logins */
      provider?: "aws";
      /** the provider's own words for the lapse, read off the failed turn; on the card rather than
       * an error row of their own, since the card's title already says what happened */
      detail?: string;
      /** the refresh command the agent's settings already carry: the agent ran it and still had
       * no session, so the card names it instead of offering to set it */
      refresh?: string;
      ts: number;
    }
  | { type: "agent-auth-ok"; ts: number }
  | { type: "agent-blocked"; tool: string; path: string; reason: string; ts: number }
  /** a graft appended another worktree's transcript here: what follows, up to the next marker or
   * the next message someone types, was said in that worktree before it was merged in and removed */
  | { type: "grafted"; title: string; branch: string; ts: number }
  /** the chat runs another model than the one the chip asked for: the agent moved on its own
   * (Claude does when the account cannot pay for the model, and on a `/model` typed in the chat),
   * or the record asked for one the agent does not list (`asked`), which is left unsent. `name`
   * is the model now running, in the agent's words. */
  | { type: "model-switched"; name: string; asked?: string; ts: number }
  /** A word for the person from the agent's adapter, which the model did not write: a hook that
   * gave no answer in time, an MCP server that did not start, a mode the model cannot run. It is
   * ACP's `notice`, which an agent sends only to a client that declares it can show one;
   * undeclared, the same words come as a quoted paragraph inside the reply. `title` is the
   * sentence, `detail` what the adapter put under it. */
  | { type: "agent-notice"; severity: NoticeSeverity; title: string; detail?: string; ts: number }
  /** a land put this worktree's work on main: the daemon's word on it, kept on the transcript so
   * the row reads back after a reload. `mark` is the landing as the record keeps it, what landed
   * included; absent on a row written before marks said so. `url` is the pull request when the
   * landing was one: the row is read back long after the composer's foot stops offering it.
   * `held` is what kept the worktree's landed mark back right after, when something did: the work
   * is on the base, and the row says why the rail does not show it */
  | { type: "landed"; message: string; mark?: LandMark; url?: string; held?: string; ts: number }
  /** a worktree made from a piece of this one's work has landed, or an open one a piece
   * of it was sent into; `url` is its pull request when the landing was one. Kept on the
   * transcript so the row reads back after a reload, and read by the next prompt so the
   * agent here hears it too. `same`: a sibling of this project, not work in
   * another one. `again`: the branch this worktree waited for before it started landed once more,
   * with follow-up commits; written on the waiting worktree's own transcript. `awaited`: a branch
   * this worktree's own work waited for, named by a here piece of its list, landed; written on
   * the origin's transcript, where its wait stood under the box. `subjects` is what the landing
   * put on that main, as its mark says it (`LandMark.subjects`); absent when there is nothing to
   * say. `sent`: this worktree sent a piece into the landed one and did not make it, so the
   * landing is that worktree's own and may not hold the piece. `branch` is the landed branch as
   * it stood at the landing, and `pieces` the here pieces that waited, with `awaited`. `wake`:
   * the landing gives this worktree's agent something to do, so Toyon starts it once it is at
   * rest rather than leave the word for its next message. `own`: the landing is this worktree's
   * own, which a here piece of its list waited for; the chat's `landed` row has said it, so this
   * one draws nothing and is there to start the agent on the piece. `brief`: the file the piece
   * this chat wrote for the landed worktree sits on, when the transcript names one, so the agent
   * asked to check the landing against the piece is told where the piece is. */
  | {
      type: "piece-landed";
      worktreeId: string;
      repoName: string;
      title: string;
      branch?: string;
      pieces?: string[];
      brief?: string;
      url?: string;
      subjects?: string[];
      same?: true;
      again?: true;
      awaited?: true;
      sent?: true;
      own?: true;
      wake?: true;
      ts: number;
    }
  /** the agent handed Toyon the pieces of its plan. `held`: proposed in plan mode, so the list
   * shows beside the next plan card of the turn (`agent-permission.handoff`) and the person answers
   * it with the plan; without it the proposal is Toyon's own card at once. Open until a
   * `handoff-go`, `handoff` or `handoff-declined` with the same id. `plan` is the file the section
   * sits on: the agent's plan when held, else the page Toyon wrote for the list. */
  | {
      type: "handoff-proposed";
      id: string;
      pieces: Piece[];
      mode: PermissionMode;
      held?: true;
      plan?: string;
      /** read off the plan by Toyon on the quick model, when the agent handed nothing over */
      by?: "toyon";
      ts: number;
    }
  /** Toyon started reading the pieces off the plan of a card that came with no list, on the quick
   * model; `card` is that plan card's id. The read takes seconds and a yes pressed during it
   * splits nothing, so the card says a list may still land. Over when a held list lands beside
   * the card, when a second one with `none` says the read found no split, or when the card closes. */
  | { type: "plan-read"; card: string; none?: true; ts: number }
  /** a held proposal whose turn ended with no plan card: Toyon's own card from here */
  | { type: "handoff-shown"; id: string; plan?: string; ts: number }
  /** the person moved a piece; the last one per piece stands when go is pressed */
  | { type: "handoff-fate"; id: string; pieceId: string; fate: PieceFate; ts: number }
  /** the plan was approved, or go pressed: the card closes here and Toyon acts. `note` is what
   * the person typed with go on Toyon's own card, read back in their bubble */
  | { type: "handoff-go"; id: string; note?: string; ts: number }
  /** what became of one piece, as go reaches it: the list is acted on in order and a worktree
   * takes seconds to make, so the row names each one as it comes up rather than all at the end */
  | { type: "handoff-piece"; id: string; outcome: PieceOutcome; ts: number }
  /** what became of each piece */
  | { type: "handoff"; id: string; outcomes: PieceOutcome[]; ts: number }
  /** the card closed with nothing done: the plan was sent back, not now was pressed, or `outcome`
   * says what failed. `note` is what the person typed with not now on Toyon's own card, read back
   * in their bubble and sent to the agent as the word on what to change. `plan` is the page Toyon wrote for a list that had no file of its own: a held list sat on
   * the plan that went back, which the agent rewrites, and the pieces stay readable here */
  | {
      type: "handoff-declined";
      id: string;
      outcome?: "failed";
      reason?: string;
      note?: string;
      plan?: string;
      ts: number;
    }
  /** A worktree this one had a stake in went away before it landed, so nothing of it is on
   * main: one a here piece of this chat's list waited for (`awaited`, with the `pieces` that
   * waited, which wait no longer), one a piece from here was sent into (`sent`), or else one made
   * from a piece of this chat's work. `title` is what it was called, when the archive or the
   * record still says; `archived` when it went to the archive, from which it can come back, and
   * absent when it was removed outright. `wake`: a piece waited, so Toyon starts the agent to
   * see whether the piece can go ahead without it. */
  | {
      type: "piece-gone";
      worktreeId: string;
      title?: string;
      archived?: true;
      awaited?: true;
      sent?: true;
      pieces?: string[];
      wake?: true;
      ts: number;
    }
  /** a queued piece's sibling landed and its worktree was made */
  | { type: "piece-made"; id: string; pieceId: string; worktreeId: string; title: string; ts: number }
  /** a queued piece will never be made: the sibling it waited for is gone */
  | { type: "piece-dropped"; id: string; pieceId: string; reason: string; ts: number }
  /** a restore brought this worktree back from the archive: the daemon's word on it, kept on the
   * transcript so the chat reads why it stops and picks up again. `archivedAt` is when it went,
   * `branch` what the commits came back on (a new name when the old one was taken meanwhile), and
   * `uncommitted` whether kept changes were put back over them */
  | { type: "restored"; archivedAt: number; branch: string; uncommitted: boolean; ts: number }
  /** toyon took over a worktree it did not make: the daemon's word on it, the first thing on the
   * transcript, so the chat says how the row came to be here and on whose `branch` */
  | { type: "adopted"; branch: string; ts: number }
  /** this worktree started running shared-tier procs itself: the daemon's word on it, on the
   * transcript, so the chat says why the page's addresses answer from here now. `by` is who
   * flipped it; `file` the changed file that did, when a change did. */
  | { type: "owned"; names: string[]; by: "edit" | "agent" | "hand"; file?: string; ts: number }
  /** a flip did not happen: the proc's own setup failed here, so the page keeps reaching main's */
  | { type: "own-failed"; name: string; cmd: string; exit: number | "timeout"; ts: number }
  /** the agent asked something and its turn is blocked until the answer goes back. `toolId` ties
   * the card to the tool row the agent emitted just before it, which the card then replaces.
   * Always followed by an agent-ask-end. */
  | { type: "agent-question"; id: string; message: string; questions: AskQuestion[]; toolId?: string; ts: number }
  /** The agent wants a decision it will not make for itself. `title` is always prose: the agent's
   * own sentence for a command where it wrote one, the call's name otherwise. `command` is the
   * command a yes would run, kept apart from the title so the card can set it in the code face
   * under the sentence, the way the call's row does once it ran. `detail` is markdown (the plan,
   * an edit's diff). `plan` is where that markdown was written in the worktree, so the card hands
   * it to the editor pane to be read as a document instead of scrolled inside itself. A plan whose
   * file could not be written carries none and is read from `detail` on the card, as every plan
   * was before. */
  | {
      type: "agent-permission";
      id: string;
      title: string;
      command?: string;
      detail?: string;
      plan?: string;
      /** the `handoff-proposed` this plan card carries beside it: the list the yes also answers */
      handoff?: string;
      /** a command leaving the sandbox that the reviewer did not pass: why, as one of its flags */
      review?: ReviewFlag;
      choices: AskChoice[];
      toolId?: string;
      ts: number;
    }
  /** A command left the sandbox on the reviewer's word and no card was drawn. The record of it:
   * `toolId` is the call's row, `model` the model that answered, `ms` how long the command waited. */
  | { type: "agent-reviewed"; toolId?: string; command: string; model?: string; ms: number; ts: number }
  /** the card closed. "cancelled": the turn was stopped, or the agent's process went away.
   * "expired": nothing is listening for an answer any more, because the daemon restarted under
   * the open card or nobody answered it for the idle window and the agent was put to sleep */
  | {
      type: "agent-ask-end";
      id: string;
      outcome: AskOutcome;
      answers?: AskAnswer[];
      choiceId?: string;
      ts: number;
    };

/** What a command the agent is running has printed, for the row of its call. Sent to the tabs
 * watching as it comes and never written to the transcript: the call's `tool-end` carries the
 * output the row keeps, and a chat pays for a command's output once. `text` adds to what the row
 * holds, unless `replace` says it takes the place of all of it: the adapter fell behind the
 * command and sent the last of what it printed, or a tab has only now started watching. */
export interface ToolOutput {
  toolId: string;
  text: string;
  replace?: true;
}

/** one line of a worktree's transcript: the daemon numbers each event as it lands, and the number
 * is what a backfill, a live frame and a chat search all name a row by */
export type TranscriptEntry = { seq: number; event: AgentEvent };

/** the entries with each run of adjacent text or thinking deltas folded into one, keeping the run's
 * first seq. A streamed reply is a delta per token, so a whole long session sent raw is a frame of
 * tens of thousands of entries and a fold in the shell that copies the chat once per token; the
 * shell joins adjacent deltas into one row anyway, so what it renders is the same. The first seq is
 * the row's name: the shell stamps it when the run's first delta lands, a chat search names the row
 * by it, and it stays put while the run is still streaming. The shell runs the same fold over the
 * tail it keeps of a chat, so a cap on that tail counts rows and not tokens. */
export function coalesce(entries: readonly TranscriptEntry[]): TranscriptEntry[] {
  const out: TranscriptEntry[] = [];
  for (const entry of entries) {
    const last = out.at(-1);
    const { event } = entry;
    if (event.type === "text-delta" && last?.event.type === "text-delta" && last.event.messageId === event.messageId) {
      // a run is one message: the shell opens a row per message id, and a fold across two ids
      // would hand it back one row on reload
      out[out.length - 1] = { seq: last.seq, event: { ...last.event, text: last.event.text + event.text } };
    } else if (event.type === "thinking-delta" && last?.event.type === "thinking-delta") {
      out[out.length - 1] = { seq: last.seq, event: { type: "thinking-delta", text: last.event.text + event.text } };
    } else if (event.type === "tool-delta" && last?.event.type === "tool-delta" && last.event.toolId === event.toolId) {
      // a watched command's output arrives a chunk at a time the same way
      out[out.length - 1] = { seq: last.seq, event: { ...event, text: last.event.text + event.text } };
    } else {
      out.push(entry);
    }
  }
  return out;
}
