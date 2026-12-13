import type {
  AgentCommand,
  ArchivedWorktree,
  AskAnswer,
  GitFileStatus,
  ModelChoice,
  OwnedWorktree,
  PermissionMode,
  QueuedMessage,
  QueuedPiece,
  WorktreeStatus,
} from "@toyon/shared";
import {
  baseOf,
  canLand,
  cardBox,
  DEFAULT_PERMISSION_MODE,
  describeLand,
  isBusy,
  isMain,
  isProvisional,
  landPolicy,
  landWord,
  nextNumbers,
  numbersAfter,
  ownedBy,
  prStanding,
  pullStep,
  standingOf,
} from "@toyon/shared";
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { clipboardOfferDone, useCopied } from "../../app/clipboardOffer.ts";
import { globalOfferDue } from "../../app/globalInstall.ts";
import { installOfferDone, installOfferDue, useInstallOffered, useInstallPrompt } from "../../app/installOffer.ts";
import { toggleMark } from "../../app/previewBus.ts";
import { installMsg, modelsKnown } from "../../state/actions/agent.ts";
import { copyText } from "../../state/actions/deps.ts";
import { daemonHost, openedOnDaemonMachine } from "../../state/actions/editor.ts";
import { listFiles, openFile, openPrComments } from "../../state/actions/file.ts";
import { draftLinkItems, pathItems } from "../../state/actions/message.ts";
import { terminalItems } from "../../state/actions/proc.ts";
import { takeAutoSend } from "../../state/actions/project.ts";
import { archiveWorktrees, shipOp } from "../../state/actions/worktree.ts";
import { spliceWords, takeBackQueued, toInput } from "../../state/attach.ts";
import { useDispatch, useSock, useStore, useStoreInstance } from "../../state/context.tsx";
import { fillFrame, type HeldFrame } from "../../state/outbox.ts";
import { isUploading } from "../../state/pending.ts";
import {
  useGreenfield,
  useHasPage,
  useLocalField,
  usePreviewId,
  useSendsRefused,
  useTouch,
} from "../../state/selectors.ts";
import { composerBoxOf, type Draft, NEW_PROJECT_BOX, sendWaits, sentAttachments, trunkOf } from "../../state/store.ts";
import { Button, IconButton } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { TextArea } from "../../ui/Field.tsx";
import { STEP_HOLD_MS, useHeld, useOnChange, useSecondsSince } from "../../ui/hooks.ts";
import { Icon } from "../../ui/Icon.tsx";
import { InlinePicker } from "../../ui/InlinePicker.tsx";
import { Kbd } from "../../ui/Kbd.tsx";
import { openOut } from "../../ui/links.ts";
import { ghostOf, useListNav } from "../../ui/listNav.ts";
import { useContextMenu, useMenu } from "../../ui/menu.ts";
import { Ring } from "../../ui/Ring.tsx";
import { tip } from "../../ui/Tooltip.tsx";
import { greenfieldContext } from "../center/greenfield.ts";
import { canPull, originNote } from "../chips/baseNote.ts";
import { EffortChip } from "../chips/EffortChip.tsx";
import { ModeChip } from "../chips/ModeChip.tsx";
import { AgentModelChip, ModelChip } from "../chips/ModelChip.tsx";
import { SourceChip } from "../chips/SourceChip.tsx";
import { commentsLine } from "../editor/prComments.ts";
import { CommandRow } from "../overlays/CommandRow.tsx";
import { PaletteRow } from "../overlays/PaletteRow.tsx";
import { fileRow } from "../overlays/QuickOpen.tsx";
import { rankMentions } from "../overlays/quickOpen.ts";
import {
  behindFact,
  capital,
  checkTip,
  ended,
  filesLine,
  type LineLink,
  landedWhat,
  landFacts,
  landingLine,
  lineParts,
  MESSAGE_AT_PRESS,
  mergeTip,
  messageGap,
  prCanMerge,
  prLine,
  prLinks,
  recapLine,
  verbLine,
  verdictLine,
} from "../recap.ts";
import { runLine, runOf, runTicking, useLastingRun } from "../runs.ts";
import { ago, chord, commandSource, folderList, procTrouble, RETURN_KEY } from "../util.ts";
import { AgentChips } from "./AgentChips.tsx";
import { agentReadiness, saidByTheWait } from "./agentReady.ts";
import { answerLines, answered as hasAnswer, stoppedAsk } from "./ask.ts";
import { useAskable } from "./askable.ts";
import { BoxChips } from "./BoxChips.tsx";
import { ComposerOffer } from "./ComposerOffer.tsx";
import { cardLine, openCard } from "./cards.ts";
import { caretAtPoint, takeCarried } from "./carried.ts";
import { chatLink, openChatLink } from "./chatLink.ts";
import { GlobalInstallOffer } from "./GlobalInstallOffer.tsx";
import { HandoffCard } from "./HandoffCard.tsx";
import { hereWaits, openHandoff, ownParts } from "./handoff.ts";
import { MentionText } from "./Mentions.tsx";
import {
  asBranches,
  filterCommands,
  insertAt,
  mentionableWorktrees,
  mentionIndex,
  settled,
  triggerAt,
} from "./mentions.ts";
import { dismissOffer, offerOf, useDismissedOffers } from "./offer.ts";
import {
  argHintOf,
  browseCommands,
  isMode,
  mergeCommands,
  ownCommandOf,
  ownCommands,
  parseHandoffArgs,
} from "./ownCommands.ts";
import { ownsNotice } from "./ownsNotice.ts";
import { PermissionCard } from "./PermissionCard.tsx";
import { commandAsPath, type PathRow, pathRows, pathWritten, unescapePath } from "./pathComplete.ts";
import { QuestionCard } from "./QuestionCard.tsx";
import { type Step, stepWalk, type WalkKey } from "./recall.ts";
import { landsInCommand, shellCommandOf, shellContext, shellHintOf } from "./shellMode.ts";
import { insertedWorktree, matchesSibling, pastedWorktree, type Sibling, siblingWorktrees } from "./siblings.ts";
import { UsageMeters, UsagePanel } from "./UsagePanel.tsx";
import { compactAdvice, compactNudge, limitLevel, limitSummary } from "./usage.ts";
import { useAgentCheck } from "./useAgentCheck.ts";
import { attachCopied, pickAttachments, useComposerPaste, useWholeInsert } from "./useIntake.ts";
import { usePlanTitle } from "./usePlanTitle.ts";
import { WorktreeChip } from "./WorktreeChip.tsx";

/** a frozen empty list, so a selector returning it does not read as a change every render */
/** under the box when a send is pressed with the daemon found down: the words stay for the send
 * that goes once it is back */
const NOT_ANSWERING_LINE = "not answering; send once Toyon is back";

const NO_CHOICES: ModelChoice[] = [];
/** one empty list for a worktree not yet listed, so the folder memo holds until the files arrive */
const NO_PATHS: string[] = [];

/** the keys that move the caret along the text: pressing one in a recalled message is starting to edit it */
const CARET_KEYS = new Set(["ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);
/** a sweep across the chips should not flash the ring's panel up; the wait a tooltip takes */
const USAGE_HOVER_MS = 150;

/** the next step on the work, as the word leading the empty box's line */
type Verb = {
  word: string;
  /** what the press is, apart from its word: the land press by the route (`ship`), the landing
   * of an open PR, the check, the archive, or a view of the PR. Read where a verb's kind decides
   * what sits under it, since two kinds share the word land. */
  kind: "ship" | "merge" | "check" | "archive" | "view";
  /** what the line says after the word */
  line: string;
  tip: string;
  /** clauses of the line that are a way somewhere: the PR line's checks while they run or failed,
   * and "preview up" while the branch runs on the team's host. The word stays the one next step;
   * these are facts in the sentence that can be followed. */
  links?: LineLink[];
  run: () => void;
  /** a press that goes out as a land op, so it wears the op's busy and disabled states */
  ships?: boolean;
};

/** what the inline `@` / `/` menu can offer */
type Row =
  | { kind: "file"; path: string; status?: GitFileStatus }
  | { kind: "folder"; path: string }
  | { kind: "changes"; n: number }
  | ({ kind: "worktree" } & Sibling)
  | { kind: "cmd"; c: AgentCommand }
  | ({ kind: "path" } & PathRow);

/** how many ways on a typed path lists; the rest are a letter away */
const PATHS_LISTED = 8;
/** how long a typed path sits still before the daemon is asked what could finish it */
const BROWSE_AFTER_MS = 60;

/** how many of the project's other worktrees a bare `@` offers above the files, newest first;
 * a letter searches them all (siblings.ts `matchesSibling`) */
const WORKTREES_UNASKED = 3;

const cmdRow = (c: AgentCommand): Row => ({ kind: "cmd", c });

/** the piece of the same list a queued piece waits for, by its title: not a worktree yet, so no
 * chip to draw; the list's other queued entries are where the title is kept */
function queuedTitle(q: QueuedPiece, piece: string, all: readonly QueuedPiece[]): string {
  return all.find((o) => o.proposalId === q.proposalId && o.pieceId === piece)?.title ?? "another piece";
}

/** The new-project view's box: a project that does not exist yet, so no worktree stands behind the
 * box and return makes the project instead of sending. What is typed and attached waits in
 * NEW_PROJECT_BOX and moves into the project's own box the moment it is listed. */
export type ProjectBox = {
  /** the project is a clone of an address already given: the box is what to do in it */
  clone: boolean;
  /** nothing in the box to make a project from yet: return does nothing, as in an empty chat box */
  empty: boolean;
  /** why return cannot make it yet, said under the box on the press; null when it can */
  why: string | null;
  /** the create is out, and the box waits on its answer */
  busy: boolean;
  create: () => void;
  /** the other way in, pressed from the empty box's own line: a folder that is already there */
  open: () => void;
  /** text arriving whole in the empty box, before it is typed in: true when the view took it (a
   * git address, which is the project to clone) */
  pasted: (text: string) => boolean;
  /** backspace in the empty box: true when the view had something of its own to take back */
  back: () => boolean;
  /** the project's name as the view draws it, standing at the head of the row's tools */
  chip: ReactNode;
};

/** the empty states worth telling apart: nothing matched, nothing to match yet, nowhere to ask */
function emptyMenu(
  kind: Row["kind"] | "command" | "file",
  files: string[] | undefined,
  commandCount: number,
  source: boolean,
  outside: boolean,
) {
  // an empty list means the agent has not run here yet; opening the menu starts it, so this is a
  // wait rather than a dead end. A draft whose agent has run in no worktree of the repo has nowhere
  // to ask, and the menu says so rather than showing another agent's commands.
  if (kind === "command") {
    if (!source) return "no session has run this agent yet, so it has offered no commands";
    return commandCount === 0 ? (
      <span className="live-text">starting the agent to see what it offers</span>
    ) : (
      "no matching command"
    );
  }
  // a chat toyon is not running has no checkout to list: the worktrees are all there is to name
  if (outside) return "no worktree by that name; files can be named once this one runs here";
  return files ? "no matches" : <span className="live-text">listing files</span>;
}

/** what picking a row puts in the draft. A file is a reference, never its contents: the agent
 * reads it with its own tools, at the range it wants and with line numbers attached. */
function insertionFor(r: Row): string {
  if (r.kind === "cmd") return `/${r.c.name} `; // verbatim: the adapter re-expands mcp: names
  // a folder is a step on the way, so the caret stays on its slash; a file is where the path ends
  if (r.kind === "path") return r.folder ? r.completion : `${r.completion} `;
  if (r.kind === "folder") return `@${r.path}/ `;
  // a worktree goes in by its title, the name the rail and the sent message read it by; the mark
  // over the field underlines the whole of it, spaces and all, and the send writes the branch in
  // its place for the agent (asBranches)
  if (r.kind === "worktree") return `@${r.title} `;
  return r.kind === "changes" ? "@changes " : `@${r.path} `;
}

/** The message box: the text (kept per row), picked-element, image and paste attachments, the row
 * saying what runs where the message goes, and the per-worktree tools (terminal, the mark).
 *
 * Three ways to send from here. A message to the worktree's own agent. The lead row's message,
 * where `draft` is set, which starts a worktree: the row itself becomes it when it is the spare,
 * or one is made from main when main is the lead. Main's uncommitted files move with it when the
 * intro's note says so, and the draft gives way as the row
 * becomes the task. And a message into an `archived` worktree's chat, which restores it and then
 * goes to its agent: the box is that worktree's under the id it comes back with, and nothing here
 * that needs a running worktree is offered. A `found` worktree's chat is the same send with
 * take-over for the restore. */
export function Composer({
  active,
  draft,
  archived,
  found,
  project,
  greenfield,
  placement = "dock",
}: {
  /** the worktree, or the lead row while drafting */
  active: OwnedWorktree | null;
  draft?: Draft | null;
  /** a removed worktree whose chat is on screen; `active` is null with it */
  archived?: ArchivedWorktree | null;
  /** a worktree toyon does not run, whose page is on screen; `active` is null with it */
  found?: WorktreeStatus | null;
  /** the new-project view's box, for a project not made yet; `active` is null with it */
  project?: ProjectBox | null;
  /** rendered in the centre of an empty project: the scaffolding brief rides with the first
   * message, and the knobs that assume a preview or a second worktree stay out of the way */
  greenfield?: boolean;
  /** where the panel holding this box stands (ChatPanel): on a phone's screen there is no pane
   * or preview for a knob to open, and no hardware keyboard for a placeholder to teach */
  placement?: "dock" | "centre" | "screen";
}) {
  const onScreen = placement === "screen";
  const dispatch = useDispatch();
  const sock = useSock();
  const store = useStoreInstance();
  const drafting = !!draft;
  const id = active?.worktree.id ?? null;
  const repoId = active?.worktree.repoId;
  const boxId = project ? NEW_PROJECT_BOX : archived ? archived.id : found ? found.id : composerBoxOf(active);
  // a worktree toyon is not running: nothing that needs a session or a proc is offered
  const outside = !!archived || !!found;
  // the send has somewhere to go: an archive that kept its commits, a found worktree nobody holds
  const takes = archived ? archived.restorable : !!found && !found.locked;
  const text = useLocalField(boxId, "draft");
  const attachments = useLocalField(boxId, "attachments");
  const notice = useLocalField(boxId, "notice");
  // a proc the worktree took over from main, said once under the box when it happens: the page's
  // api is this branch's from here, which whoever is reading the preview would not otherwise learn.
  // Nothing for a press: the person did it.
  const ownsKey = Object.entries(active?.worktree.sources ?? {})
    .filter(([, src]) => ownedBy(src.at))
    .map(([n]) => n)
    .join(",");
  const ownsSeen = useRef({ id, owns: ownsKey });
  useOnChange([id, ownsKey], () => {
    const seen = ownsSeen.current;
    ownsSeen.current = { id, owns: ownsKey };
    if (seen.id !== id || seen.owns === ownsKey || !ownsKey || !boxId || archived) return;
    const had = new Set(seen.owns.split(",").filter(Boolean));
    const text = ownsNotice(
      ownsKey.split(",").filter((n) => !had.has(n)),
      active?.worktree.sources,
    );
    if (text) dispatch({ a: "notice", id: boxId, text });
  });
  // up and down in a blank box walk back through what was sent from it (recall.ts): this is where
  // they have got to, and the draft holds that entry until it is touched
  const mark = useLocalField(boxId, "mark");
  const walk = mark?.by === "walk" ? mark : undefined;
  const chat = useLocalField(id, "chat");
  const queue = useLocalField(id, "queue");
  // the agent's open question, or a list of pieces proposed to the person, takes the box until it is
  // answered, unless it was set aside with escape to write a message instead: then the plain box
  // is back with a line offering it
  const card = useMemo(() => (id && !drafting ? openCard(chat) : null), [id, drafting, chat]);
  const cardParked = useLocalField(id, "cardParked");
  // A question the turn was stopped under is still worth its answer, so it keeps the line a parked
  // one has, and from there the box, until a message is sent: the stop was meant, so the plain box
  // is what comes back, and the answer goes as a message of the person's own.
  const sending = useLocalField(id, "sending");
  const stopped = useMemo(() => (id && !drafting && !sending ? stoppedAsk(chat) : null), [id, drafting, sending, chat]);
  const askRevived = useLocalField(id, "askRevived");
  const revived = !card && stopped && askRevived === stopped.id ? stopped : null;
  const cardUp = card && cardParked !== card.id ? card : revived;
  // the revived card's own chips, dropped on it before or after the stop: they go in the answer
  const revivedBox = revived ? cardBox(revived.id) : null;
  const revivedItems = useLocalField(revivedBox, "attachments");
  const parked = card ? (cardParked === card.id ? card : null) : stopped && !revived ? stopped : null;
  const cardRef = useRef<HTMLDivElement>(null);
  const touch = useTouch();
  // the frame on screen: while drafting the lead's own preview, which is what the mark is made
  // over and the page context describes
  const frameId = usePreviewId();
  const page = useLocalField(frameId, "page");
  // with no page in the centre (nothing to run, or a command in a terminal) there is nothing to
  // mark, so the mark's button goes
  const hasPage = useHasPage();
  const copied = useCopied();
  const installPrompt = useInstallPrompt();
  const installOffered = useInstallOffered();
  const globalInstall = useStore((s) => s.globalInstall);
  const appOffer =
    !!installPrompt &&
    !!id &&
    !drafting &&
    !cardUp &&
    installOfferDue({ prompt: installPrompt, offered: installOffered, agent: active?.agent, chat });
  // a stop or an error waiting for a press, read off how the transcript ends; a failed command,
  // off the chat's last row
  const dismissedOffers = useDismissedOffers();
  const stop = useLocalField(id, "stop");
  const offer = useMemo(
    () =>
      id && !drafting
        ? offerOf(chat, {
            stop: stop ?? null,
            queued: queue.length,
            sending: !!sending,
            card: !!(cardUp || parked),
            dismissed: dismissedOffers,
          })
        : null,
    [id, drafting, chat, stop, queue.length, sending, cardUp, parked, dismissedOffers],
  );
  const setText = (t: string) => boxId && dispatch({ a: "set-draft", id: boxId, text: t });
  const clientId = useStore((s) => s.clientId);
  const repos = useStore((s) => s.repos);
  const repo = useStore((s) => s.repos.find((r) => r.id === active?.worktree.repoId) ?? null);
  const defaultAgent = useStore((s) => s.defaultAgent);
  const agentChosen = useStore((s) => s.agentChosen);

  // A draft starts a worktree, and so does a new project's first message: the scaffold is work to
  // land like any other, so main is never where an agent starts writing.
  // A provisional row's own agent may already be up (it warms on the first keystroke), and the
  // send makes that row the task: still a draft, since the choices fixed at birth are its.
  const spawning = drafting || !!greenfield || !!project;
  // A main that has never run has no agent on its record, so its first message starts a fresh chat:
  // the agent and model are chosen the way a new worktree's are, and the send stamps them.
  const fresh = !spawning && !!active && !active.worktree.agent;
  const choosing = spawning || fresh;
  // the agent a new worktree runs: the draft's choice, else the daemon's default
  const spawnAgent = draft?.agent ?? defaultAgent;
  // the chips list what the agent in question advertised: the one being chosen, or this one's
  const agentInfo = useStore((s) => s.agents.find((a) => a.id === (choosing ? spawnAgent : active?.worktree.agent)));
  // and asked about again while this composer rests on it, if its last answer was not positive
  useAgentCheck(sock, id ?? (spawning ? "new" : null), agentInfo);
  // whether the side questions can be put to it: with no quick model the commit message is the
  // person's to write, and the line says which agent that is
  const quick = !!agentInfo?.quick;
  const agentModels = agentInfo?.models ?? NO_CHOICES;
  const agentEfforts = agentInfo?.efforts ?? NO_CHOICES;
  // what its default rows stand for: the chips read these before a session has reported anything
  const agentDefaultModel = agentInfo?.defaultModel;
  const agentDefaultEffort = agentInfo?.defaultEffort;
  // what a new worktree of the agent asks for: the daemon's memory per agent, stamped on the record
  // at birth wherever a worktree is made, so a pick here reaches every shell and every create
  const newModel = agentInfo?.picks?.model ?? "";
  const newEffort = agentInfo?.picks?.effort ?? "";
  const pick = (agent: string, field: "model" | "effort", value: string) =>
    sock?.send({ t: "set-agent-pick", agent, field, value });
  const setNewModel = (model: string) => pick(spawnAgent, "model", model);
  const setNewEffort = (effort: string) => pick(spawnAgent, "effort", effort);
  // A new worktree lists every agent's models, and picking another agent's model switches the
  // agent with it: on the draft, or as the daemon's default for a project's first message, which
  // is what the send would have remembered anyway. The pick goes first, so the chip reads it on
  // the switch.
  const agents = useStore((s) => s.agents);
  const pickAgentModel = (agent: string, model: string) => {
    pick(agent, "model", model);
    if (agent !== spawnAgent) pickAgent(agent);
  };
  // the agent alone: the model the chip then shows is the one picked for that agent. The pick
  // is also what downloads an agent that is not here: the daemon fetches a new default itself,
  // and a draft's choice is this page's own, so the fetch is asked for beside it.
  const pickAgent = (agent: string) => {
    if (!drafting) return void sock?.send({ t: "set-default-agent", agent });
    dispatch({ a: "draft-agent", id: agent });
    const info = agents.find((a) => a.id === agent);
    if (info?.install === "missing") sock?.send(installMsg(info));
  };
  // the agents stand in the row until the one picked has models of its own to offer
  const agentChips = choosing && agents.length > 1 && !modelsKnown(agentInfo);
  // the agent cannot take the message: its download, or why the last one failed, said above the
  // knobs before the send rather than as the daemon's refusal after it
  const readiness = agentReadiness(agentInfo, agents, choosing);
  const otherAgent = readiness?.other;
  // the line it puts under the box, which a first project's box leaves to the page it waits on
  const agentNote = readiness && !((project || greenfield) && saidByTheWait(readiness)) ? readiness : null;
  const currentModel = useLocalField(id, "model");
  const currentEffort = useLocalField(id, "effort");
  // how full this agent's context is: the stream's last word, else the row's (a cold worktree)
  const usage = useLocalField(id, "usage") ?? active?.usage;

  // the mode a new worktree starts in is the repo's pick, the daemon's memory per repo (as the
  // model and effort per agent are), so every create of
  // the repo and every shell start from one answer
  const newMode = repo?.picks?.mode ?? DEFAULT_PERMISSION_MODE;
  const setNewMode = (mode: PermissionMode) => {
    if (repo) sock?.send({ t: "set-repo-pick", repoId: repo.id, field: "mode", value: mode });
  };
  const activeMode = active?.worktree.mode ?? DEFAULT_PERMISSION_MODE;
  const picking = useStore((s) => s.picking);
  const marking = useStore((s) => s.marking);
  const termOpen = useStore((s) => s.layout.term);
  const trouble = procTrouble(active?.procs ?? []);
  const cm = useContextMenu("composer");

  // the @ / slash menu: local state, not an overlay. s.overlay is modal and exclusive, and the
  // global esc handler would close this from anywhere in the app.
  const files = useLocalField(id, "files");
  // the folders the files tab shows, so `@src/app/` names one the tree has
  const folders = useMemo(() => folderList(files ?? NO_PATHS), [files]);
  // the project's other rows with a chat, in the rail's order, so `@` can point the agent at what
  // another worktree did and offers the ones last sent to first
  const railRows = useStore((s) => s.visible);
  const shipping = useStore((s) => s.shipping);
  // A chat toyon is not running names them too: its message goes to an agent of the same project
  // once the worktree is back, and the rows it can point that agent at are the ones on the rail now.
  const namesRepo = repoId ?? archived?.repoId ?? found?.repoId;
  const siblings = useMemo(
    () => siblingWorktrees(railRows, namesRepo, id, shipping),
    [railRows, namesRepo, id, shipping],
  );
  // the archive, which a reference written while the row was open still names, as does a paste
  // of its branch or its `wt-xxxx` directory copied from a terminal
  const archivedRows = useStore((s) => (namesRepo ? s.archived[namesRepo] : undefined));
  // what a `@` in the draft can name, read as the marks over the field read it (Mentions.tsx):
  // what the menu settles on, and what the send rewrites to a branch
  const siblingMentions = useMemo(() => mentionableWorktrees(siblings, archivedRows), [siblings, archivedRows]);
  const mentions = useMemo(() => mentionIndex(files, siblingMentions), [files, siblingMentions]);
  // the names a paste can spell a worktree by: the rows above, then the archive
  const worktreeNames = useMemo(
    () => [
      ...siblings,
      ...(archivedRows ?? []).map((a) => ({
        title: a.title,
        branch: a.branch,
        dir: a.path.slice(a.path.lastIndexOf("/") + 1),
      })),
    ],
    [siblings, archivedRows],
  );
  const git = useLocalField(id, "git");
  // this worktree's uncommitted files: the status when the row is subscribed, else the row's
  // count, from the same record
  const dirty = git?.files.length ?? active?.dirty ?? 0;
  // commits the PR on origin does not have yet; counted only while one is open
  const unpushed = git?.unpushed ?? active?.unpushed ?? 0;
  const op = useStore((s) => (id ? s.shipping[id]?.op : undefined));
  // what the op out for this row is doing now, said behind the busy word instead of a bare spinner
  const step = useStore((s) => (id ? s.shipping[id]?.step : undefined));
  // main against origin, said while a worktree is about to start from it: what the daemon says of
  // the checkout itself, since main is not a row while its spare stands in for it
  const trunk = useStore((s) => trunkOf(s, repoId));
  const trunkOp = useStore((s) => (trunk ? s.shipping[trunk.id]?.op : undefined));
  const origin = trunk && repo && spawning ? originNote(repo.defaultBranch, trunk) : null;
  // a draft's own session may not have run yet: a worktree of this repo that runs the same agent
  // stands in, the lead first (commandSource says why that is sound)
  const source = useStore((s) => (drafting ? commandSource(s.rows, repoId, spawnAgent, defaultAgent) : id));
  const commands = useLocalField(source, "commands");
  // the one thing to do about a full context, offered by the ring: the agent's own command,
  // when it has one and is not mid-turn
  const canCompact = commands.some((c) => c.name === "compact");
  const midTurn = isBusy(active?.agent);
  // a send goes behind the turn or the messages queued already: the log draws it in its place
  // from the daemon's frame, not from a placeholder at the press
  const waits = useStore((s) => sendWaits(s, id));
  // the turn this box can stop, the same one its esc stops
  const stoppable = midTurn && !!id && !drafting;
  // where the work stands: the last stop, read while the box is empty and the agent is not on it.
  // It is about the box you are looking at, and it goes when you type as a placeholder does.
  const lastTurn = active?.worktree.lastTurn;
  const blank = !text.trim() && attachments.length === 0;
  const standing = !drafting && !greenfield && blank && !midTurn ? lastTurn : undefined;
  // the landing verdict, read while the box is empty: once the work is done the empty box is where
  // the next step is offered, and it goes with the first letter typed the way the recap does. A PR
  // under review has no landing here, so it never shows one.
  const verdict = !drafting && !greenfield && active && canLand(active.worktree) ? active.worktree.landing : undefined;
  // A turn under way does not take the word with it. A verdict that says the work can land is
  // about the tree, and a message that only asks, or sends the agent to work somewhere else,
  // leaves the tree as it was checked. The daemon marks the verdict stale the moment a file moves
  // here, and then the word waits for the turn to end and the check to run on what it left.
  const holds = !!verdict?.ready && !verdict.stale && !landingLine(verdict, dirty, quick, agentInfo?.name);
  const landing = blank && (!midTurn || holds) ? verdict : undefined;
  // a message the commit box can take: the panel draws its field only over uncommitted work, and
  // a verdict keeps its subject past a commit made outside toyon, so the subject alone is not it
  const messageEditable = dirty > 0 && !!landing?.subject;
  // what would land: the uncommitted files, or the committed ones when the tree is clean
  const landCount = dirty || (git?.extras?.committed.length ?? 0);
  // the verb's states, in order: landed and nothing since (the box offers the one thing left,
  // closing the worktree; the conversation stays until then, so a follow-up is a message like any
  // other), then a PR standing between the work and main, then a verdict on work to land
  const atRest = !drafting && !greenfield && blank && !midTurn && !!active;
  // the daemon's rule decides landed, and uncommitted files do not unland a row; the box withholds
  // the archive word while any are counted, since they are work to land or discard first
  const hasLanded = !!active?.worktree.landed && dirty === 0;
  const landed = atRest && hasLanded;
  // the row as the shell reads it, the landed mark withheld while files are counted: the PR still
  // standing between the work and main and the ship word both come off it, so a merged one left
  // behind by new work is history and the box reads as a fresh row
  const row = active ? standingOf(active.worktree, dirty) : undefined;
  const shown = row ? prStanding(row) : undefined;
  const pr = atRest && !landed ? shown : undefined;
  // work since the PR opened, uncommitted or committed here only: what the PR is missing, and
  // what a merge now would leave behind. It goes through the check and then up to the PR, so the
  // PR's own rungs (merge, view) wait until the branch on origin has all of it.
  // Read off the row and not the rung above, which is only there at rest: the word for it is
  // offered mid-turn too, while the verdict holds.
  const prOpen = !hasLanded && shown?.state === "open" ? shown : undefined;
  const prMissing = !!prOpen && (dirty > 0 || unpushed > 0);
  // a PR closed without merging is the end of the branch too: its work is not on main, and the
  // one thing left is to close the row
  const prClosed = shown?.state === "closed";
  const policy = landPolicy(repo?.config ?? {});
  // toyon's own `/` rows, ahead of the agent's: the modes and the seat's verbs, typed by name
  // (ownCommands.ts has the rules)
  const ownRows = useMemo(() => ownCommands(describeLand(landPolicy(repo?.config ?? {}), repo?.defaultBranch)), [repo]);
  const compact = () => id && sock?.send({ t: "chat", worktreeId: id, text: "/compact" });
  const compactOff = spawning
    ? "nothing to compact until the first reply"
    : !canCompact
      ? "this agent offers no compact command"
      : midTurn
        ? "wait for the turn to end"
        : undefined;
  // the tooltip passes the advice on only where the agent can act on it
  const nudge = canCompact && usage ? compactNudge(usage.used / usage.size) : undefined;
  // The ring: this worktree's context as the arc, and inside it the account's plan as a level.
  // The plan is the agent's, so a new worktree already has it to show, with no arc yet; a draft
  // stacked on a worktree shows the plan alone too, since that worktree's context is not its own.
  const limits = agentInfo?.limits;
  const ringUsage = spawning ? undefined : usage;
  const ringShown = (!!id || spawning) && !!(ringUsage || limits);
  const now = Date.now();
  // The panel behind the ring is its hover: up after the pause a tooltip takes, while the pointer
  // rests on the ring or on the panel, and it goes with the worktree it was about. The press is
  // another thing: a click opens the compact menu, the one a right-click opens, and never the
  // figures again.
  const [usageHover, setUsageHover] = useState(false);
  const usageTimer = useRef(0);
  // no hover to rest on: the tap's menu carries the figures above its verb, so a thumb reads what
  // the pointer would have hovered for
  const usageHead = touch
    ? () => <UsageMeters usage={ringUsage} limits={limits} auth={agentInfo?.auth} now={Date.now()} />
    : undefined;
  const closeUsage = () => {
    window.clearTimeout(usageTimer.current);
    setUsageHover(false);
  };
  useOnChange([id], closeUsage);
  const menu = useMenu();
  const usageMenuOpen = menu?.owner === "composer" && menu.key === "usage";
  // the menu opens on the ring's own click and leaves focus there, so Enter on a focused ring would
  // stand the menu over the figures; a pointer's press closed them through the float stack already
  useOnChange([usageMenuOpen], () => {
    if (usageMenuOpen) closeUsage();
  });
  const compactItems = () => [
    {
      id: "compact",
      label: "compact the context",
      // a row that is off says why on its one detail line; one that can run says whether it should
      detail: compactOff || !usage ? undefined : compactAdvice(usage.used / usage.size),
      disabled: compactOff,
      onClick: compact,
    },
  ];
  const [caret, setCaret] = useState(0);
  /** the mention the user dismissed with esc, so it does not reopen on the next keystroke */
  const [dismissed, setDismissed] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // a chat toyon is not running has no session to take a command and no listing to name a file
  // from, so its menu is the `@` alone, over the project's other worktrees. None on a project
  // with no files yet.
  const opened = boxId && !project ? triggerAt(text, caret, (q) => siblings.some((w) => matchesSibling(q, w))) : null;
  const typed = outside && opened?.kind === "command" ? null : opened;
  // keyed on the query and the kind, not the trigger: triggerAt rebuilds that object on every keystroke
  const triggerKind = typed?.kind;
  const triggerQuery = typed?.query;
  const named = useMemo((): Row[] => {
    if (triggerQuery === undefined || triggerKind === "path") return [];
    if (triggerKind === "command") {
      // a bare `/` browses what was made for this project; a letter searches everything the agent has
      if (!triggerQuery.trim()) return browseCommands(ownRows, commands).rows.map(cmdRow);
      return filterCommands(mergeCommands(ownRows, commands), triggerQuery).slice(0, 8).map(cmdRow);
    }
    const out: Row[] = [];
    // "review @changes" is the common ask and should not need one chip per file
    const changed = git?.files.length ?? 0;
    if (changed > 0 && "changes".startsWith(triggerQuery.toLowerCase())) out.push({ kind: "changes", n: changed });
    // The other worktrees above the files, under a head of their own: a bare `@` shows the newest
    // few, where the files it would show are the alphabet's first; a letter finds any. Letters
    // that name a file and no worktree leave the list the files', as before.
    const q = triggerQuery.trim();
    const named = q ? siblings.filter((w) => matchesSibling(q, w)) : siblings.slice(0, WORKTREES_UNASKED);
    out.push(...named.map((w): Row => ({ kind: "worktree", ...w })));
    out.push(...rankMentions(files ?? [], folders, git?.files ?? [], triggerQuery, 8));
    return out;
  }, [triggerKind, triggerQuery, files, folders, git, commands, ownRows, siblings]);
  // A path on the machine's disk, completed from the listing the project picker reads. A draft
  // that opens with one slash is a command first, and the path it also spells (`/Us`) only where
  // no command answers to it.
  const pathTrigger = typed?.kind === "path" ? typed : named.length === 0 ? commandAsPath(typed) : null;
  const pathQuery = pathTrigger?.query;
  const pathAnswer = useStore((s) => s.paths);
  // a command is the shell's to read, so a name in one is escaped as a shell wants it
  const shellDraft = text.startsWith("!");
  // a command's word that names no root is a path from the worktree the command runs in; with no
  // worktree in hand there is nowhere to read it from
  const worktreePath = active?.worktree.path;
  const pathBase = !pathTrigger?.relative ? "" : worktreePath ? `${worktreePath}/` : null;
  const pathsFound = useMemo(
    () => (pathQuery === undefined || pathBase === null ? [] : pathRows(pathQuery, pathAnswer, shellDraft, pathBase)),
    [pathQuery, pathAnswer, shellDraft, pathBase],
  );
  const pathing = pathTrigger !== null && pathsFound.length > 0;
  const trigger = pathing ? pathTrigger : typed;
  const pathNamed = pathing && pathWritten(pathTrigger?.query ?? "", pathAnswer, pathBase ?? "");
  const rows = useMemo(
    (): Row[] => (pathing ? pathsFound.slice(0, PATHS_LISTED).map((r): Row => ({ kind: "path", ...r })) : named),
    [pathing, pathsFound, named],
  );
  // Opens even with nothing to show: an empty menu that says why beats a `/` that does nothing. Not
  // over a walked-back message: a recalled `/compact` was sent, not typed, and the menu would take
  // the arrows the walk is using. Not over a `@` that already opens a mark (settled), with the
  // caret anywhere in it: the mark says it resolved, and the menu's live first row would take
  // return for a pick of the same words where the hand meant the send.
  // A path's list is the one that stays shut with nothing in it: most words that open with a
  // slash name nothing on the disk, and a note saying so would answer a question nobody asked.
  // It is shut as well over a path written out in full, for the reason a settled `@` is: an open
  // list takes return for its cursor row, and the rows left there are longer names (`notes.md.bak`
  // under `notes.md`) or the folder's own slash, where the hand meant the send.
  const menuOpen =
    trigger !== null &&
    trigger.from !== dismissed &&
    !walk &&
    !(trigger.kind === "file" && settled(text, trigger.from, mentions)) &&
    !(trigger.kind === "path" && (!pathing || pathNamed));
  // the agent's rows a bare `/` leaves out, said under the menu's rows so they are not lost
  const more =
    !pathing && triggerKind === "command" && triggerQuery !== undefined && !triggerQuery.trim()
      ? browseCommands(ownRows, commands).more
      : 0;
  // asked once the path stops changing, and not for one the menu was closed on or a message
  // walked back to, which was sent and not typed
  const lookup =
    pathQuery !== undefined && pathBase !== null && pathTrigger?.from !== dismissed && !walk
      ? pathBase + unescapePath(pathQuery)
      : null;
  useEffect(() => {
    if (lookup === null) return;
    const timer = setTimeout(() => sock?.send({ t: "browse-path", path: lookup }), BROWSE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [lookup, sock]);

  const composerRef = useRef<HTMLTextAreaElement>(null);
  // the composer's own box, which stays while the field gives way to a card
  const rootRef = useRef<HTMLDivElement>(null);
  // the marks over the field scroll with it, or a long draft's underlines sit under the wrong words
  const marksRef = useRef<HTMLDivElement>(null);
  /** words that arrive whole, by a drop or a paste, put into the draft over `from`..`to` with the
   * caret after them. Not typed, so the menu stays shut on whatever trigger they make. */
  const placeWords = (el: HTMLTextAreaElement, from: number, to: number, words: string) => {
    const { text: next, caret: after } = spliceWords(text.slice(0, from) + text.slice(to), from, words);
    setText(next);
    setDismissed(triggerAt(next, after)?.from ?? null);
    // the draft round-trips through the store, so the caret has to be placed after that render
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(after, after);
      setCaret(after);
    });
  };
  /** a worktree's name arriving on its own is a reference to it, and goes in as one: `words` is
   * the reference the name was read as, or null for any other text, which goes in as it is */
  const takeWorktreeName = (words: string | null) => {
    const el = composerRef.current;
    if (!words || !el) return false;
    placeWords(el, el.selectionStart, el.selectionEnd, words);
    return true;
  };
  // a command's text is the shell's, typed in as it was copied: no chip, and no name read as a reference
  const intoCommand = () => (!!id || outside) && landsInCommand(text, composerRef.current?.selectionStart ?? 0);
  const { onPaste, onPasteKey, onPasteKeyUp } = useComposerPaste(
    boxId,
    id,
    (pasted) =>
      (!!project && text === "" && project.pasted(pasted)) || takeWorktreeName(pastedWorktree(pasted, worktreeNames)),
    intoCommand,
  );
  // a phone keyboard's clipboard key puts the name in without a paste
  useWholeInsert(
    rootRef,
    composerRef,
    (inserted) => !intoCommand() && takeWorktreeName(insertedWorktree(inserted, worktreeNames)),
  );
  // the keyboard's place in the box: the ask while one is up, else the textarea
  const focusBox = () => (cardRef.current ?? composerRef.current)?.focus();
  const refocus = focusBox;
  // An empty project's page is this one box, so it takes the caret when a project lands on it: made
  // from the form, whose close left focus on the body, or switched to. Only when nothing else has
  // the keyboard, so a palette opened in the meantime keeps it.
  useOnChange([greenfield ? active?.worktree.id : null], () => {
    if (!greenfield) return;
    const f = requestAnimationFrame(() => {
      const held = document.activeElement;
      if (!held || held === document.body) composerRef.current?.focus();
    });
    return () => cancelAnimationFrame(f);
  });
  // ⌘K and ⌘L ask for the box by bumping a counter; focus is the DOM's. Only a bump seen after
  // mount counts, or a box mounting later (an empty project's) would take a request long answered.
  // On an empty project the dock's copy is hidden, so the centre's answers.
  const focusReq = useStore((s) => s.focusChat);
  const answered = useRef(focusReq);
  const centred = !!useGreenfield();
  useOnChange([focusReq], () => {
    if (focusReq === answered.current) return;
    answered.current = focusReq;
    if (centred !== !!greenfield) return;
    // next frame: the dock may be re-appearing
    const f = requestAnimationFrame(focusBox);
    return () => cancelAnimationFrame(f);
  });
  // The ask left the box and the textarea is back in its place, so the caret goes where the next
  // message is written: escape parked the ask to write a reply instead, or it was answered and its
  // root, which held the keyboard, went with it. Only when the keyboard is nowhere: a hand elsewhere
  // stays. Not for a switch to another worktree, whose box never held the ask, and an answer on a
  // touch window leaves the caret out, since it would raise the keyboard over the reply being read.
  const cardUpId = cardUp?.id;
  const cardWas = useRef({ id, cardUpId });
  useOnChange([id, cardUpId], () => {
    const was = cardWas.current;
    cardWas.current = { id, cardUpId };
    if (cardUpId || !was.cardUpId || was.id !== id) return;
    if (centred !== !!greenfield || (touch && !parked)) return;
    const f = requestAnimationFrame(() => {
      const held = document.activeElement;
      if (!held || held === document.body) composerRef.current?.focus();
    });
    return () => cancelAnimationFrame(f);
  });
  // A worktree walk (⌥↑/↓, ⌃Tab) landed here to read and reply, so the box takes the caret when
  // only the body or the rail's row holds it. A hand in the editor or a terminal keeps its place,
  // and an ask that took the keyboard as it arrived keeps it: the row was jumped to for the ask.
  const walked = useStore((s) => s.walked);
  const walkedSeen = useRef(walked);
  useOnChange([walked], () => {
    if (walked === walkedSeen.current) return;
    walkedSeen.current = walked;
    if (centred !== !!greenfield) return;
    const f = requestAnimationFrame(() => {
      const held = document.activeElement;
      if (!held || held === document.body || held.closest(".rail")) focusBox();
    });
    return () => cancelAnimationFrame(f);
  });

  const nav = useListNav<Row>({
    results: rows,
    keyOf: (r) =>
      r.kind === "cmd"
        ? `c:${r.c.name}`
        : r.kind === "changes"
          ? "changes"
          : r.kind === "worktree"
            ? `w:${r.id}`
            : r.kind === "path"
              ? `p:${r.completion}`
              : `f:${r.path}`,
    q: trigger?.query ?? "",
    listRef,
    tabPicks: true,
    onPick: (r) => {
      if (!trigger) return;
      const { text: next, caret: at } = insertAt(text, trigger, insertionFor(r));
      setText(next);
      // a folder taken is a path still being walked: its list is the next thing wanted
      if (r.kind === "path" && r.folder) nav.setIndex(0);
      else setDismissed(trigger.from);
      // the draft round-trips through the store, so the caret has to be placed after that render
      requestAnimationFrame(() => {
        const el = composerRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(at, at);
        setCaret(at);
      });
    },
  });

  // `!` mode: the draft is a command for the worktree's shell, not a message. The box wears the
  // mono face while it is one, so the change of contract shows before anything runs.
  const shellCmd = id || outside ? shellCommandOf(text) : null;

  // what the command still expects, drawn after the caret, whether it was picked or typed out
  const allCommands = useMemo(() => mergeCommands(ownRows, commands), [ownRows, commands]);
  const argGhost = argHintOf(text, allCommands);
  // the same idea for a bare `!`: what the mode is, told once, at the moment someone finds it. Both
  // halves, because the run wakes nobody: the output lands on the transcript, and the agent reads
  // it with the next message, so a person waiting for a reply knows to send one.
  // A draft has no transcript to put the output on, so its command goes to the terminal instead
  const shellGhost =
    shellCmd === "" && active
      ? shellHintOf(
          text,
          drafting
            ? "a command to run in the new worktree's terminal"
            : `a command to run in ${active.worktree.title}; the agent sees its output with your next message`,
        )
      : null;
  // the rest of the path the list's cursor is on, where the draft ends at the caret: the ghost is
  // drawn after the whole draft, so a path being mended mid-sentence has the list alone
  const pathGhost =
    menuOpen && trigger && nav.active?.kind === "path" && caret === text.length
      ? ghostOf(nav.active.completion, trigger.query)
      : null;
  const ghost = pathGhost ?? argGhost ?? shellGhost;
  // the placeholder, and the quieter line under it while the box is empty.
  // The standing line takes the placeholder outright. As a line of its own above the box it was a
  // second block of grey text saying something the box already said.
  const title = active?.worktree.title ?? "untitled";
  // the agent's own sentence about the work, which is what the verb's line says after the word
  const said = lastTurn?.recap?.text;
  const land = () => {
    if (id) shipOp(sock, dispatch, { t: "land", worktreeId: id });
  };
  // a note typed after `/check` rides with the question, so the message can carry what the diff
  // does not show; the seat's word asks with none
  const judge = (note?: string) => {
    if (id) sock?.send({ t: "judge", worktreeId: id, ...(note ? { note } : {}) });
  };
  const hasCheck = !!repo?.config.check?.trim();
  // what the land would be missing for the commit it makes first, if anything
  const gap = messageGap(verdict, dirty, quick);
  // work with no verdict, or one the tree moved under: the check is the next step, and the word
  // for it sits where `land` will once it passes. A verdict whose question went unanswered keeps
  // `land`: the check it passed is about this tree, and the press asks for the message itself. A
  // check running or failed keeps its own line. Not while a press is out on the row: the land
  // clears the verdict as its work reaches main, and a check of what just landed is not the next
  // step.
  const checkable =
    atRest &&
    !op &&
    !spawning &&
    canLand(active.worktree) &&
    !hasLanded &&
    !prClosed &&
    landCount > 0 &&
    (!verdict || !!verdict.stale);
  const archiveTip =
    "Archive this worktree when you are done here; the rail's archived section brings it back with its chat.";
  // the ship word and where it sends the work: onto main by the repo's route, or up to the open
  // PR when the branch on origin is behind what is here. Creating the PR is the one press that
  // lands nothing yet, so it says so instead of land.
  const shipWord = prMissing ? "update" : landWord(policy, row ?? {});
  // what the branch is measured against and takes in: main here, or origin's main where the
  // route lands there
  const base = repo ? baseOf(repo) : "main";
  const shipHow =
    prMissing && prOpen
      ? `Commit, take ${base} in and push the branch; PR #${prOpen.number} takes the new commits.`
      : `${describeLand(policy, repo?.defaultBranch)}.`;
  // The next step, when the work has one, is the first word of the empty box's line: a word in the
  // sentence, bright and never the accent, which reads as an error. What it rests on (the facts,
  // the route, what the PR waits on) is its tooltip, opening above it so the line under it stays
  // readable. A check still running or failed offers no word; its line says why.
  // After the word, what the work is: the commit subject when the verdict wrote one, since it is
  // the one line that names the change and it settles once the change stops moving, where the
  // recap is a new sentence every turn. The recap stands in until a subject exists.
  // the PR line's clauses that open somewhere, where the line is the PR's: the recap standing in
  // for it says none of them, and they are then in the word's tip alone
  const prLinked = pr && !said ? { links: prLinks(pr) } : {};
  const offered: Verb | null = !id
    ? null
    : landed
      ? {
          word: "archive",
          kind: "archive",
          // a PR GitHub merged is named as the landing: it happened there, not by a press here,
          // and main here following it is the trunk's own business
          line: shown?.state === "merged" ? prLine(shown) : `landed on ${repo?.defaultBranch ?? "main"}.`,
          tip: archiveTip,
          run: () => archiveWorktrees(sock, dispatch, [id]),
        }
      : pr?.state === "open" && !prMissing
        ? prCanMerge(pr, policy.mergeWith)
          ? {
              // landing the PR is landing: the same word as on the local routes, and the tip
              // says it is the PR being merged
              word: "land",
              kind: "merge",
              line: verbLine(said ?? prLine(pr)),
              tip: `${prLine(pr)} ${mergeTip(pr, policy.mergeWith)}.`,
              ...prLinked,
              run: land,
              ships: true,
            }
          : {
              word: "view",
              kind: "view",
              line: verbLine(said ?? prLine(pr)),
              tip: `${prLine(pr)} Open the PR on GitHub.`,
              ...prLinked,
              run: () => openOut(pr.url),
            }
        : pr?.state === "closed"
          ? {
              word: "archive",
              kind: "archive",
              line: prLine(pr),
              tip: `${prLine(pr)} ${archiveTip}`,
              run: () => archiveWorktrees(sock, dispatch, [id]),
            }
          : checkable
            ? {
                word: "check",
                kind: "check",
                line: verdict?.subject ?? verbLine(said ?? filesLine(landCount)),
                tip: checkTip(verdict, hasCheck),
                run: judge,
              }
            : landing?.ready && !landingLine(landing, dirty, quick, agentInfo?.name)
              ? {
                  word: shipWord,
                  kind: "ship",
                  line: landing.subject ?? verbLine(said ?? (landFacts(landing, landCount) || "ready")),
                  tip: [
                    landFacts(landing, landCount),
                    behindFact(base, active?.behind),
                    shipHow,
                    landing.subject && dirty > 0 ? "Tab from the word edits the message first." : "",
                    gap === "unanswered" ? MESSAGE_AT_PRESS : "",
                  ]
                    .filter(Boolean)
                    .join(" "),
                  run: land,
                  ships: true,
                }
              : null;
  // the word's own press is out: its line shines for it, and names the step only once the step
  // has proved slow. A land on a small repo is a few git calls in well under a second, and naming
  // each as it starts flashes three sentences through the line before one can be read; the
  // sentence already there lighting up is the press taken, and a step that holds (a hook, a
  // rebase with work in it, the network) is the one worth naming
  // what is in the way, under the word: nothing when the work is ready, since the word says that
  // under "archive", what the landing carried: the line above says where it went, so the PR is
  // not named again here
  const lastLand = active?.worktree.lands?.at(-1);
  const landedUnder = lastLand && landedWhat(lastLand);
  // What this worktree's own work waits for, by the list it answered: the siblings its here piece
  // named that have not landed yet, as the line under the word. A fact where the model's clause
  // is its reading of the work each turn; the chips are the rows, so the line follows them and
  // goes when the last of them lands.
  const waitedOn = useMemo(() => {
    const list = chat ? openHandoff(chat) : null;
    return (list ? hereWaits(list, id ?? undefined) : []).filter((w) => {
      const row = railRows.find((r) => r.worktree.id === w.id);
      return !!row && !row.worktree.landed;
    });
  }, [chat, railRows, id]);
  // The next part of this worktree's own work, which this landing starts. Nothing is in the way
  // of the press, so the line stands only where no other does: it says what the word sets going.
  const nextPart = active ? ownParts(active.worktree)[0] : undefined;
  const startsLine = nextPart ? `After this lands, the agent starts ${nextPart}.` : null;
  const waitLine: ReactNode =
    waitedOn.length > 0 ? (
      <>
        After{" "}
        {waitedOn.map((w, i) => (
          <Fragment key={w.id}>
            {i > 0 && (i === waitedOn.length - 1 ? " and " : ", ")}
            <WorktreeChip id={w.id} title={w.title} />
          </Fragment>
        ))}{" "}
        {waitedOn.length === 1 ? "lands" : "land"}.
      </>
    ) : null;
  const offeredUnder: ReactNode =
    (offered?.kind === "ship" || offered?.kind === "check") && landing
      ? (waitLine ?? verdictLine(landing) ?? startsLine)
      : offered?.word === "archive" && landedUnder
        ? ended(landedUnder)
        : null;
  // The line as it stood at the press, held for as long as the press is out. The land moves
  // everything the line is derived from (the commit empties the tree, the verdict goes, the count
  // becomes the committed files), and a line that followed each of those re-wrote itself two or
  // three times inside a second, under a cursor that had just pressed it. So the box keeps the
  // words it had and only lights them, until the op is over and the next word takes the place.
  // A press from another tab has no line to hold here and reads the live one.
  const pressed = useRef<{ id: string; verb: Verb; under: ReactNode } | null>(null);
  if (op !== "land") pressed.current = id && offered?.ships ? { id, verb: offered, under: offeredUnder } : null;
  const kept = op === "land" && blank && pressed.current?.id === id ? pressed.current : null;
  const verb = kept ? kept.verb : offered;
  // the line cut at its pressable clauses, when it has any
  const parts = verb?.links?.length ? lineParts(verb.line, verb.links) : null;
  const landingNow = !!verb?.ships && op === "land";
  const heldStep = useHeld(step, STEP_HOLD_MS);
  // the run behind the line, when one is going: the land's commit while the press is out, else
  // the check. Its stage, its time against its ceiling and its status ride after the words, the
  // way the commit box says them; the count ticks here from the daemon's stamp
  const commitRun = runOf(active, "commit");
  const checkRun = runOf(active, "check");
  // only once it has lasted, the way a step is named: a commit with no hooks is over before its
  // count could be read, and the count came and went on the line inside a second
  const shownRun = useLastingRun(landingNow ? commitRun : checkRun);
  const runSecs = useSecondsSince(runTicking(shownRun) ? shownRun?.since : undefined);
  const blocked = !landing
    ? null
    : landing.check === "pending" && checkRun && shownRun === checkRun
      ? runLine("Checking the work", checkRun, runSecs)
      : landingLine(landing, dirty, quick, agentInfo?.name);
  // A merged PR is landed here with no word pressed in the box: by the daemon when the poll hears
  // of the merge, or by the pull in the changes foot. The merge is a fact and stays still; what
  // is still running is main here following origin and the branch restarting from it, so the
  // line names that after the fact and the step is what shines. "Merged" lit alone reads as a
  // finished thing still going. The poll's op names no steps, and the pull is the one that takes
  // the time. Only on the PR route, where every landing of such a row is that pull, and not over
  // a verdict's line, which is about the work the PR is missing.
  const prLanding = !verb && !blocked && op === "land" && policy.land === "pr" && pr?.state === "merged";
  const prStep = prLanding ? (heldStep ?? pullStep(repo?.defaultBranch ?? "main")) : null;
  // the same words in the same places as before the press, so nothing shifts under the shine; the
  // colon comes only with a step's name, which replaces the line anyway
  const landLine = verb && landingNow ? (heldStep ? `${verb.word}: ${heldStep}` : `${verb.word} ${verb.line}`) : null;
  const landingText =
    landLine && commitRun && shownRun === commitRun ? runLine(landLine, commitRun, runSecs) : landLine;
  // the empty box's line, first match wins: what the box is for when it is not a worktree's, then
  // the next step on the work, then what the work is waiting on, then where the last turn left it,
  // then how to start
  const placeholderFor = (): string => {
    if (archived) {
      return archived.restorable
        ? `message agent on ${archived.title}; sending restores it first`
        : "its commits were not kept, so it cannot come back";
    }
    if (found) {
      return found.locked
        ? `held by ${found.lockReason ?? "another tool"}; Toyon takes it over once the lock goes`
        : `message agent on ${found.name}; sending takes it over first`;
    }
    // the box's own line is drawn for it (the standing ghost), since a word in it is pressed
    if (project) return "";
    if (!active) return "no worktree selected";
    if (verb) return "";
    // a verdict only exists for work the PR is missing, so the check's word comes before the PR's
    if (blocked) return blocked;
    if (pr) return prLine(pr);
    if (standing) return recapLine(standing);
    if (greenfield) return `describe ${title}…`;
    if (spawning) return "describe a change";
    // the two idioms are a hardware keyboard's, and two lines of hint in a three-line box on a
    // phone is the box explaining itself instead of waiting to be written in
    if (onScreen) return `message agent on ${title}`;
    return `message agent on ${title}; / for a command, ! for a shell command`;
  };
  const placeholderText = placeholderFor();
  // under the verb, what is in the way of it. Under a line with no word (a check running or
  // failed, a PR merged or closed): the recap's sentence when one has been written, else the
  // message the work would land with, the next most useful thing to read. While the land is out
  // the verdict stays where it was until a step is named: "Not ready" under "land: committing" is
  // a verdict on a press already taken, and the line above says where it stands now.
  const subline =
    text !== "" || ghost || !active
      ? null
      : landingNow
        ? heldStep
          ? null
          : kept
            ? kept.under
            : offeredUnder
        : verb
          ? offeredUnder
          : pr || blocked
            ? (said ?? landing?.subject ?? null)
            : null;

  // On open: the file listing is asked for again if the index can have moved since the last ask
  // (a commit, a pull); the rows in hand render meanwhile so the menu never looks empty, and a
  // file the agent wrote this turn is already among them. An empty command list means that worktree's agent has not run, so ask the daemon
  // to start it rather than making the person send a message to find out what they could have typed.
  const wasOpen = useRef(false);
  useEffect(() => {
    const opening = menuOpen && !wasOpen.current;
    wasOpen.current = menuOpen;
    if (!opening) return;
    if (trigger?.kind === "file" && id) listFiles(id, store.getState(), { sock, dispatch });
    else if (trigger?.kind === "command" && source && commands.length === 0)
      sock?.send({ t: "list-commands", worktreeId: source });
  }, [menuOpen, trigger?.kind, commands.length, id, source, sock, store, dispatch]);

  // ambient context: what the user is looking at, attached invisibly to every send as paragraphs
  // of the one block the daemon wraps, which is where the opening lives. What the page threw is
  // the daemon's own paragraph in that block: it holds the errors, this tab forwards them.
  const buildContext = (): string[] | undefined => {
    if (!active) return undefined;
    const parts: string[] = [];
    const pc = page;
    if (pc.url) {
      try {
        const u = new URL(pc.url);
        parts.push(`current route: ${u.pathname}${u.search}`);
      } catch {}
    }
    if (pc.title) parts.push(`page title: ${pc.title}`);
    const blocks: string[] = [];
    if (greenfield) blocks.push(greenfieldContext(active.worktree.title, repo?.configFile));
    if (parts.length > 0) blocks.push(`What the user is looking at right now:\n${parts.join("\n")}`);
    // what they ran with `!` since their last message: the output is on screen for them, and this
    // is how it gets in front of the agent too
    const shell = shellContext(chat);
    if (shell) blocks.push(shell);
    return blocks.length > 0 ? blocks : undefined;
  };

  // the mode, set the way its chip sets it: the new worktree's while spawning, else this one's
  const setMode = (mode: PermissionMode) => {
    if (spawning) setNewMode(mode);
    else if (id && mode !== activeMode) sock?.send({ t: "set-worktree-mode", worktreeId: id, mode });
  };
  // what could not be done, said under the box it was done to: the hands are there, and the next
  // keystroke answers it
  const refuse = (text: string) => boxId && dispatch({ a: "notice", id: boxId, text });
  // the daemon found down or unreachable: nothing goes from here until it answers (selectors.ts).
  // The field stays open, since what is typed is kept and goes with the next send.
  const refused = useSendsRefused();
  // the seat's verb by name. The seat only offers it from an empty box, so this reads the facts
  // under it rather than the seat, and says why when there is nothing for the word to do.
  const runSeat = (name: "check" | "land" | "archive" | "handoff", args = "") => {
    if (!active || !id) return;
    if (name === "handoff") {
      // the new worktree's plan is written from this chat, and a worktree not yet made has none
      if (spawning) return refuse("a new worktree has nothing to continue yet");
      const parsed = parseHandoffArgs(args, repos, active.worktree.repoId);
      if ("pick" in parsed) dispatch({ a: "open", overlay: { kind: "handoff", worktreeId: id } });
      else
        sock?.send({
          t: "handoff-ask",
          worktreeId: id,
          repoId: parsed.repo.id,
          ...(parsed.text ? { text: parsed.text } : {}),
        });
      return;
    }
    if (name === "archive") {
      if (hasLanded || prClosed) archiveWorktrees(sock, dispatch, [id]);
      else refuse("archive is for a landed worktree; this one has not landed");
      return;
    }
    if (name === "check") {
      if (spawning || !canLand(active.worktree)) refuse("nothing to check from here");
      else if (landCount === 0) refuse("nothing to check: no changes here");
      else judge(args || undefined);
      return;
    }
    const stuck = verdict ? landingLine(verdict, dirty, quick, agentInfo?.name) : null;
    if (spawning || !canLand(active.worktree)) refuse("nothing to land from here");
    else if (hasLanded) refuse(`already landed on ${repo?.defaultBranch ?? "main"}`);
    else if (stuck) refuse(stuck);
    // mid-turn the word needs a check that saw this tree: one can be asked for beside the turn
    else if (midTurn && !verdict) refuse("check first, or wait for the turn to end");
    else if (verdict?.stale) refuse("the work changed since this was checked; check again first");
    else land();
  };

  const uploading = attachments.some(isUploading);
  // A send takes the box: the daemon empties it as the frame arrives, and fills it again if no
  // agent took the message. So the daemon is told the box's exact words first (a keystroke may
  // still be waiting out its pause, and a recalled message was never a draft there), and the
  // frame goes before this tab empties its own.
  // What follows a send on a touch window is the agent's turn, read rather than typed, and the
  // on-screen keyboard would cover half of it; so the caret leaves the box with the message. The
  // next message is a tap on the box away. Not on the desk, where the keyboard costs nothing and
  // the caret stays for the follow-up. iOS spends an edge swipe on dropping the keyboard before it
  // is a back, so with the keyboard down the swipe after a send is the back it was meant as.
  const restHand = () => {
    if (touch) composerRef.current?.blur();
  };
  const leaveBox = () => {
    if (boxId) sock?.send({ t: "set-draft", boxId, text, clientId });
    restHand();
  };
  // A send while a chip's bytes are still on their way takes the box all the same: the message
  // waits in an outgoing box, which the daemon hears about once the uploads land (outbox.ts), and
  // the log of `log` shows it waiting. Nothing is said to the daemon here.
  const hold = (from: string, log: string, words: string, frame: HeldFrame) => {
    dispatch({ a: "hold-send", id: from, log, text: words, frame });
    restHand();
  };
  // attachments alone are a message: a pasted error or a picked element often says it all
  const send = () => {
    if (!boxId) return;
    // one of toyon's own commands: the chip's or the seat's action, run from here rather than sent.
    // A description after a mode goes on as the message, in that mode; a bare one only sets it,
    // and what is attached stays for the next message the way it does for `!`. What follows
    // `check` is a note for the commit message; the other verbs take nothing.
    const typed = ownCommandOf(text, ownRows);
    const mode = typed && isMode(typed.name) ? typed.name : undefined;
    // the new-project view: return makes the project, described or not, and what is in the box
    // goes as its first message once it exists (settleView). The agent the chips show becomes the
    // daemon's default, since this is where it was chosen.
    if (project) {
      if (project.busy || project.empty) return;
      if (refused) return refuse(NOT_ANSWERING_LINE);
      if (project.why) return refuse(project.why);
      // an upload still on its way follows its chip to the row's box, and the send from there holds
      if (spawnAgent !== defaultAgent || !agentChosen) sock?.send({ t: "set-default-agent", agent: spawnAgent });
      leaveBox();
      project.create();
      return;
    }
    if (blank) return;
    // the daemon found down: nothing goes from here until it answers, except a bare mode word,
    // which only sets this page's own state
    if (refused && !(mode && !typed?.args)) return refuse(NOT_ANSWERING_LINE);
    // Only a message for the agent waits on the agent: a `!` command runs in the terminal and a
    // seat verb is git's, whatever the adapter's state. The daemon would refuse the message the
    // same way; the line above the knobs already says why, so the answer under the field is
    // short, except where no install would help, and the words stay put.
    const forAgent = shellCmd === null && (!typed || (!!mode && !!typed.args));
    // an empty project's first message, written while its agent is still downloading: it waits in
    // this box as the one the new-project view left would, and goes when the agent can take it
    if (greenfield && id && forAgent && readiness?.kind === "installing") {
      dispatch({ a: "auto-send-hold", id });
      return;
    }
    if (readiness && readiness.kind !== "unready" && agentInfo && forAgent) {
      refuse(
        readiness.kind === "installing"
          ? `${agentInfo.name} is still installing`
          : readiness.retry
            ? `nothing runs here until ${agentInfo.name} is installed`
            : readiness.text,
      );
      return;
    }
    // the message as the agent reads it: a worktree the draft names by its title is named by its
    // branch, the name the agent is told of; the bubble draws the branch as the title again
    const message = asBranches(text.trim(), mentions);
    // the message as the row shows it on its way: the words and the chips the frame carries
    const taken = (): QueuedMessage => ({
      text: message,
      attachments: attachments.length ? attachments.map(toInput) : undefined,
    });
    // into an archived chat: one frame restores the worktree and hands the message to its agent,
    // so the two cannot come apart. Nothing runs there yet, so a `!` command has nowhere to go.
    // The daemon lists the row at once and checks its tree out behind it, so the message reads
    // as a plain send: the bubble is up from the press, under the same id the row comes back with.
    if (archived) {
      if (!archived.restorable) return;
      if (shellCmd !== null) {
        refuse("nothing runs here until it is restored");
        return;
      }
      const frame: HeldFrame = { t: "restore-worktree", archiveId: archived.id, clientId };
      if (uploading) return hold(boxId, boxId, message, frame);
      leaveBox();
      sock?.send(fillFrame(frame, boxId, message, attachments));
      dispatch({ a: "sending", id: boxId, message: taken() });
      dispatch({ a: "sent-box", id: boxId });
      return;
    }
    // into a found worktree's chat: the same one frame, taking it over and handing on the message.
    // The daemon lists the record at once under an id of its own, and the bubble goes with the
    // selection to that row when the frame lists it (withSending).
    if (found) {
      if (found.locked) return;
      if (shellCmd !== null) {
        refuse("nothing runs here until Toyon takes it over; its menu on the rail opens a shell");
        return;
      }
      const frame: HeldFrame = { t: "adopt-worktree", worktreeId: found.id, clientId };
      if (uploading) return hold(boxId, boxId, message, frame);
      leaveBox();
      sock?.send(fillFrame(frame, boxId, message, attachments));
      dispatch({ a: "sending", id: boxId, message: taken() });
      dispatch({ a: "sent-box", id: boxId });
      return;
    }
    if (!active || !id) return;
    if (shellCmd !== null) {
      // a command runs where it was typed: in the worktree's own transcript, or for a draft, which
      // has none, in the lead's terminal. Attachments are for the agent and stay for the next message.
      if (shellCmd && drafting) dispatch({ a: "term-run", id, command: shellCmd });
      else if (shellCmd) sock?.send({ t: "exec", worktreeId: id, command: shellCmd });
      setText("");
      return;
    }
    if (typed && !mode) {
      runSeat(typed.name as "check" | "land" | "archive" | "handoff", typed.args);
      setText("");
      return;
    }
    if (mode && !typed?.args) {
      setMode(mode);
      setText("");
      return;
    }
    const prompt = typed ? asBranches(typed.args, mentions) : message;
    const context = buildContext();
    const sent = attachments.length ? attachments.map(toInput) : undefined;
    // a typed mode is the chip's next value too, so the box remembers it the way the chip does
    if (mode) setMode(mode);
    if (spawning) {
      // the row the message was typed in becomes the worktree, when it is the spare: the daemon
      // claims that very row, so nothing on screen swaps. Main as the lead has no such row.
      const here = isProvisional(active.worktree) ? { worktreeId: id } : {};
      const from = {
        clientId,
        repoId: active.worktree.repoId,
        context,
        agent: spawnAgent,
        // what was chosen for this one send rides along; the repo's picks fill the rest daemon side
        ...(mode ? { mode } : {}),
        ...(draft?.carry ? { carry: true } : {}),
      };
      // the box remembers what it last started with, the way its mode and model chips do; the
      // agent is the daemon's default rather than this browser's so a spare or an adopted worktree
      // gets the same one. Settings has no row for it because this is where it is chosen, and the
      // first send ever is the choice, even of the agent the chip already showed.
      if (spawnAgent !== defaultAgent || !agentChosen) sock?.send({ t: "set-default-agent", agent: spawnAgent });
      const frame: HeldFrame = { t: "create-worktree", ...from, ...here };
      if (uploading) hold(boxId, boxId, prompt, frame);
      else {
        leaveBox();
        sock?.send(fillFrame(frame, boxId, prompt, attachments));
        // the worktree takes a moment to make and its agent a moment more to take the turn: the
        // log shows the message and the working mark from here, so nothing waits on the daemon
        dispatch({ a: "sending", id: boxId, message: { text: prompt, attachments: sent } });
        dispatch({ a: "sent-box", id: boxId });
      }
    } else {
      // a first chat into a row with no agent yet: the daemon stamps the default agent and its
      // picks on the record as the session spawns, so nothing is sent ahead of the message
      const frame: HeldFrame = { t: "chat", worktreeId: id, clientId, context };
      if (uploading) hold(boxId, id, prompt, frame);
      else {
        leaveBox();
        sock?.send(fillFrame(frame, boxId, prompt, attachments));
        // the message and the status come back in two frames a beat apart, the status behind a read
        // of every row: shown from here, the bubble and the mark arrive together and at the press.
        // Behind a turn or a queue the log is already busy, and the message joins it there.
        if (!waits) dispatch({ a: "sending", id, message: { text: prompt, attachments: sent } });
        dispatch({ a: "sent-box", id: boxId });
      }
    }
    // the reply lands in the dock, so the dock comes back with the message that started it
    if (greenfield) dispatch({ a: "show-chat" });
  };

  // The answer to a question the turn was stopped under: a message like any other, in the words the
  // transcript reads an answer back in. It carries the card's box, not the plain one: what is
  // written in the plain box is a draft of its own and stays there, and what was dropped on the
  // card goes in this one message, since nothing waits for an answer to follow.
  const answerStopped = (answers: AskAnswer[]) => {
    if (!id || revived?.ask.kind !== "question") return;
    // nothing picked and nothing typed is nothing to say: the question goes back to its line
    if (!answers.some(hasAnswer)) return dispatch({ a: "ask-revive", id });
    const prompt = answerLines(revived.ask.questions, answers).join("\n");
    const frame: HeldFrame = { t: "chat", worktreeId: id, clientId, context: buildContext() };
    if (revivedBox && revivedItems.some(isUploading)) hold(revivedBox, id, prompt, frame);
    else {
      const sent = revivedItems.length ? revivedItems.map(toInput) : undefined;
      const from = sent && revivedBox ? { attachments: sent, boxId: revivedBox } : {};
      sock?.send({ ...frame, text: prompt, ...from });
      if (sent && revivedBox) dispatch({ a: "clear-attachments", id: revivedBox });
      dispatch({ a: "sending", id, message: { text: prompt, attachments: sent } });
    }
    dispatch({ a: "answered", id });
    dispatch({ a: "ask-revive", id });
  };

  // The description typed on the new-project view, in the box of the project it just made. It is
  // sent from here rather than from the page so that the first message of a project made there is
  // the same message as any other: the same context blocks, the same stamping on a main that has
  // never run, and the same dock coming back with the reply.
  // Only the centred one answers: the dock renders a composer for the same worktree at the same
  // time. And it answers once: the selected flag only says when to look, and the send is taken
  // from the store, where the first run of this effect has already spent it by the time
  // StrictMode runs the mount a second time over the same render.
  // It waits in that box while its agent cannot take it: still downloading on a machine new to
  // Toyon, or just landed and not yet looked at. The page over the box says which (FirstWait).
  const autoSend = useStore((s) => s.autoSend);
  const holding = !!id && autoSend === id;
  const askable = useAskable(agentInfo, holding);
  // while it waits it is a draft like any other, in this box: the daemon is told, so a reload
  // during a long download comes back to the words in the project they were written for
  useOnChange([holding && !askable], () => {
    if (holding && !askable && boxId && centred === !!greenfield) sock?.send({ t: "set-draft", boxId, text, clientId });
  });
  useOnChange([autoSend, id, askable], () => {
    if (!id || blank || centred !== !!greenfield || !askable) return;
    if (takeAutoSend(store, id)) send();
  });

  // backspace in an empty box removes the attachment added last
  const removeLast = (): boolean => {
    const last = attachments[attachments.length - 1];
    if (!boxId || !last) return false;
    dispatch({ a: "detach", id: boxId, key: last.key });
    return true;
  };

  // the draft and the walk's place go in one write, and the caret goes to the end the way a shell
  // leaves it: after that render, since the draft round-trips through the store
  const walkTo = (step: Step) => {
    if (!boxId) return;
    dispatch({ a: "walk", id: boxId, walk: step.walk, text: step.text });
    requestAnimationFrame(() => {
      composerRef.current?.setSelectionRange(step.text.length, step.text.length);
      setCaret(step.text.length);
    });
  };
  // the recalled text becomes the person's own, and the arrows go back to moving the caret
  const keepRecalled = () => {
    if (boxId && walk) dispatch({ a: "walk", id: boxId, walk: null, text });
  };

  // the number each chip will carry on send, counting each kind on from this session's: a message
  // that starts a worktree starts that worktree's session, so its count starts over
  const sentBefore = spawning ? [] : sentAttachments(chat);
  // a queued message takes its numbers ahead of what is written here
  const queued = spawning ? [] : queue.flatMap((q) => q.attachments ?? []);
  const plan = active?.worktree.plan;
  const planLabel = usePlanTitle(active?.worktree.id, plan);
  // the row this worktree was made from a piece of; its title as the first message kept it, for
  // the mark on a row gone from the rail and the archive both, with its branch as the last word
  const born = active?.worktree.from?.kind === "worktree" ? active.worktree.from : null;
  const handed = born ? chat.find((i) => i.kind === "handed" && i.via === "plan") : undefined;
  const bornTitle = handed?.kind === "handed" ? handed.origin.title : born?.ref;
  // what reviewers wrote on the open PR: its line stands with the plan's, since the PR is the work
  // here as much as the plan is, and the chat has none of it until a thread is handed over
  const remarks = prOpen && active?.worktree.prComments?.pr === prOpen.number ? active.worktree.prComments : undefined;
  const remarksLine = remarks && remarks.count > 0 ? commentsLine(remarks.count, remarks.authors) : null;
  // pieces of this worktree's plan waiting for a sibling to land, read off the record so a
  // restart keeps the line
  const queuedPieces = active?.worktree.queued ?? [];
  // the stop stands in for the field's esc, so it goes with the field when an ask card takes its
  // place: there esc parks the question, and a stop beside the ask's send read as the send's
  // opposite on one line
  const stopShown = stoppable && !cardUp;
  // Away from the end of the log on a phone the box rides down with the end and stops with its
  // top rows on screen (useFold, chat.css), for as long as it holds nothing: the field's first
  // line stays, caret and keyboard with it. A card rides the same way, to its question. Not while
  // the card's own field holds the caret: its line is down the card, and the ride would take it
  // under the edge. `lean` is the box past the ride, for the ghost's one-line form.
  const reading = useStore((s) => s.reading);
  const [typing, setTyping] = useState(false);
  const foldable = onScreen && !parked && (cardUp ? !typing : blank && !copied);
  const lean = foldable && reading;
  // on the phone the caret in a field is the keyboard up, which the bar folds its strip for
  useEffect(() => {
    if (!onScreen) return;
    dispatch({ a: "typing", on: typing });
    return () => dispatch({ a: "typing", on: false });
  }, [onScreen, typing, dispatch]);
  // a tap on the folded box is the log going to its end, where the box stands whole: the way
  // back without the scroll. A control in it (the plan's path, an offer's word, the stop) keeps
  // its own press; the field takes the caret and goes to the end with it.
  const toEnd = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!lean || (e.target instanceof Element && e.target.closest("button, a, [role=button]"))) return;
    const log = e.currentTarget.closest(".chat-log");
    if (log) log.scrollTop = log.scrollHeight;
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the tap on the folded box stands in for the scroll to the end, which the keyboard does with its own keys; the controls in the box keep theirs
    <div
      ref={rootRef}
      className={cx("composer chat-input", stopShown && "stopping", foldable && "foldable", lean && "lean")}
      onClick={toEnd}
      onFocus={(e) => setTyping(e.target instanceof HTMLTextAreaElement)}
      onBlur={() => setTyping(false)}
    >
      {/* the plan this worktree runs on, from the agent's first write of its file (the card's
          arrival, for an agent that keeps none) until a newer one replaces it: the card and the
          row that reads it back scroll away while the work goes on, and this row does not. A
          worktree made from a piece of another's work carries that row here too, as the mark a
          message draws, since the row Toyon sent the agent with scrolls away the same; the one
          it was born from is one row, so the line can hold it, where the senders of later
          pieces are as many as their rows in the log. */}
      {(plan || born) && active && (
        <div
          className="composer-plan"
          {...(plan
            ? cm.contextMenu(() =>
                pathItems(
                  plan,
                  () => sock?.send({ t: "reveal", worktreeId: active.worktree.id, path: plan }),
                  daemonHost(sock),
                ),
              )
            : {})}
        >
          <Icon name={plan ? "text" : "handoff"} className="icon-inline" />
          {plan && (
            <Button
              variant="word"
              className="composer-plan-path"
              data-tip={plan}
              onClick={() =>
                openFile({ sock, dispatch }, { worktreeId: active.worktree.id, path: plan, view: "preview" })
              }
            >
              {planLabel}
            </Button>
          )}
          {born && (
            <span className="composer-plan-from">
              {plan ? " from " : "from "}
              <WorktreeChip id={born.origin.id} title={bornTitle} />
            </span>
          )}
        </div>
      )}
      {prOpen && remarksLine && active && (
        <div className="composer-plan composer-plan-remarks">
          <Icon name="pr" className="icon-inline" />
          <span className="composer-plan-line">
            <Button
              variant="word"
              tone="strong"
              data-tip="Read them beside the chat"
              onClick={() => openPrComments({ dispatch }, active.worktree.id, prOpen.number)}
            >
              {remarksLine.count}
            </Button>
            <span className="row-dim">
              {" on PR #"}
              {prOpen.number}
              {remarksLine.rest}
              {prOpen.review === "changes_requested"
                ? ", changes requested"
                : prOpen.review === "approved"
                  ? ", approved"
                  : ""}
            </span>
          </span>
        </div>
      )}
      {/* the question set aside with escape, and the way back to it: at the top of the box, where
          the question itself stood, and in the shape of the box's other verb, the word to press
          and then what it is about. One line for it, since the log's own line already says the
          turn is waiting. */}
      {parked && id && (
        <ComposerOffer
          icon="chat"
          verb="answer"
          tip="Bring the question back into the box"
          onPress={() => {
            dispatch(
              parked.kind === "ask" && parked.outcome
                ? { a: "ask-revive", id, askId: parked.id }
                : { a: "card-unpark", id },
            );
            dispatch({ a: "focus-chat" });
          }}
        >
          {cardLine(parked)}
        </ComposerOffer>
      )}
      {/* a command that failed and that Toyon did not hand to the agent on its own: the same shape,
          the word that sends it and then what failed. What it printed goes with the press. */}
      {offer?.verb === "fix" && "toolId" in offer && id && (
        <ComposerOffer
          icon="run"
          verb={offer.verb}
          tip="Send the agent what it printed and ask for a fix"
          onPress={() => sock?.send({ t: "fix", worktreeId: id, toolId: offer.toolId })}
          onDismiss={() => dismissOffer(offer.key)}
        >
          what failed in <code>{offer.command}</code>
        </ComposerOffer>
      )}
      {/* the turn was stopped, or died on an error, and nothing has been said since: the way on
          is a press, where the alternative is typing "continue" into the box. The word sends a
          message of Toyon's own, so the log shows why it went and not a bubble nobody typed. */}
      {offer?.verb === "continue" && id && (
        <ComposerOffer
          icon="send"
          verb={offer.verb}
          tip={
            offer.after === "stop"
              ? "Send the agent on from where its turn stopped"
              : offer.again
                ? "The last press ended in this same error. Send the agent on once more, or wait it out."
                : "Send the agent on from where its turn failed"
          }
          onPress={() => sock?.send({ t: "continue", worktreeId: id })}
          onDismiss={() => dismissOffer(offer.key)}
        >
          {offer.after === "stop" ? "where it stopped" : offer.again ? "after the same error again" : "after the error"}
        </ComposerOffer>
      )}
      {/* what is on the clipboard, before it is pasted: the same shape as the question's way back,
          the word to press and then what it takes. Only in a box that takes a message, and not
          over an ask, which has the box. */}
      {copied && boxId && !cardUp && (active || takes || project) && (
        <ComposerOffer
          icon="copy"
          verb="attach"
          tip="Attach it, as a paste would"
          onPress={() => {
            attachCopied(store, boxId, copied);
            focusBox();
          }}
          onDismiss={clipboardOfferDone}
        >
          {copied.kind === "image"
            ? "the image you copied"
            : `the text you copied, ${copied.text.split("\n").length} lines`}
        </ComposerOffer>
      )}
      {/* Toyon as an app, offered once, after the first reply: the same shape, the word that opens
          the browser's own install dialog and then what it gives. The chip in the bar keeps
          offering it after this line is answered. */}
      {appOffer && (
        <ComposerOffer
          icon="download"
          verb="install"
          tip="Install Toyon as an app: a window of its own, with a Dock icon and no browser bar"
          onPress={() => {
            installOfferDone();
            void installPrompt?.prompt();
          }}
          onDismiss={installOfferDone}
        >
          Toyon as a window of its own, with a Dock icon and no browser bar
        </ComposerOffer>
      )}
      {/* Toyon started with npx, offered the global install once, after the first reply, and not
          over the app install: one offer about Toyon itself at a time. A press stays here and
          says how it went, since npm can take a while and can refuse. Only on the daemon's own
          machine: the install, and the `toyon .` the line promises, are that machine's. */}
      {globalInstall &&
        id &&
        !drafting &&
        !cardUp &&
        !appOffer &&
        openedOnDaemonMachine(daemonHost(sock)) &&
        globalOfferDue({ offer: globalInstall, agent: active?.agent, chat }) && (
          <GlobalInstallOffer
            offer={globalInstall}
            onInstall={() => sock?.send({ t: "install-global" })}
            onDismiss={() => sock?.send({ t: "dismiss-global-install" })}
          />
        )}
      {/* the chips are the draft's, like the text: an ask card takes the box whole, its answer
          carries no attachment, and chips left in view over it read as part of the answer. Nor in
          `!` mode: a command takes no attachment either (send leaves them for the next message),
          and chips over a command read as going with it. They are back once the `!` goes. */}
      {boxId && !cardUp && shellCmd === null && (
        <BoxChips
          items={attachments}
          next={numbersAfter(nextNumbers(sentBefore), queued)}
          boxId={boxId}
          frameId={frameId}
          worktreeId={id}
        />
      )}
      {menuOpen && trigger && (
        <InlinePicker
          results={rows}
          keyOf={(r) =>
            r.kind === "cmd"
              ? `c:${r.c.name}`
              : r.kind === "changes"
                ? "changes"
                : r.kind === "worktree"
                  ? `w:${r.id}`
                  : r.kind === "folder"
                    ? `d:${r.path}`
                    : r.kind === "path"
                      ? `p:${r.completion}`
                      : `f:${r.path}`
          }
          rowClass={(r) =>
            r.kind === "file" || r.kind === "folder" || r.kind === "path"
              ? "qo-file"
              : r.kind === "changes" || r.kind === "worktree"
                ? "picker-row"
                : "picker-row picker-cmd"
          }
          nav={nav}
          listRef={listRef}
          empty={emptyMenu(trigger.kind, files, commands.length, source !== null, outside)}
          note={more > 0 ? `type to find ${more} more` : undefined}
          groupOf={(r) => (r.kind === "worktree" ? "worktrees" : r.kind === "cmd" ? "commands" : "files")}
          row={(r) => {
            // the letter column only while the live status has a letter to put in it
            const gutter = (git?.files.length ?? 0) > 0;
            if (r.kind === "file") return fileRow(r.path, r.status, trigger.query, { gutter });
            if (r.kind === "folder") return fileRow(r.path, undefined, trigger.query, { folder: true, gutter });
            // the name alone, lit where it was typed: the folder it is in is the word in the draft
            if (r.kind === "path") {
              const leaf = unescapePath(trigger.query).split("/").at(-1) ?? "";
              return fileRow(r.name, undefined, leaf, { folder: r.folder, gutter: false });
            }
            if (r.kind === "changes")
              return <PaletteRow label="@changes" hint={`${r.n} uncommitted ${r.n === 1 ? "file" : "files"}`} />;
            // the rail's row in short: its dot, its title, and when it was last sent to. The
            // branch is what the pick writes, and reads under the mark once it is in the box.
            if (r.kind === "worktree")
              return (
                <>
                  <span className={`dot ${r.dot}`} />
                  <PaletteRow label={r.title} hint={ago(r.at)} />
                </>
              );
            return <CommandRow c={r.c} query={trigger.query} />;
          }}
        />
      )}
      {cardUp && id ? (
        cardUp.kind === "handoff" ? (
          <HandoffCard key={cardUp.id} item={cardUp} worktreeId={id} rootRef={cardRef} />
        ) : cardUp.ask.kind === "question" ? (
          <QuestionCard
            key={cardUp.id}
            item={cardUp}
            ask={cardUp.ask}
            worktreeId={id}
            rootRef={cardRef}
            numbers={numbersAfter(nextNumbers(sentBefore), queued)}
            onAnswer={revived ? answerStopped : undefined}
          />
        ) : (
          <PermissionCard key={cardUp.id} item={cardUp} ask={cardUp.ask} worktreeId={id} rootRef={cardRef} />
        )
      ) : (
        <div className={cx("composer-field", shellCmd !== null && "shell", walk && "recalled")}>
          <TextArea
            size="lg"
            bare
            font={shellCmd !== null ? "mono" : "ui"}
            ref={composerRef}
            value={text}
            onChange={(e) => {
              const value = e.target.value;
              const at = e.target.selectionStart ?? value.length;
              setText(value);
              setCaret(at);
              nav.setIndex(0);
              // the menu is for what is being typed: text that arrives whole, pasted or dropped,
              // was not asking for it, so the trigger it lands on stays dismissed until a keystroke
              const { inputType } = e.nativeEvent as InputEvent;
              const whole = inputType === "insertFromPaste" || inputType === "insertFromDrop";
              setDismissed(whole ? (triggerAt(value, at)?.from ?? null) : null);
            }}
            // arrow keys and clicks move the caret without changing the text, and the menu follows it;
            // a click in a recalled message is starting to edit it
            onKeyUp={(e) => {
              onPasteKeyUp();
              setCaret(e.currentTarget.selectionStart ?? 0);
            }}
            onClick={(e) => {
              setCaret(e.currentTarget.selectionStart ?? 0);
              keepRecalled();
            }}
            onPaste={onPaste}
            // a row dragged from inside toyon lands where the pointer let go, as dropped text does;
            // a file drop is the window's (useFileDrop) and passes through untouched
            onDrop={(e) => {
              const taken = takeCarried(store, e);
              if (!taken) return;
              // taken here, so the panel behind does not append it a second time
              e.stopPropagation();
              const el = e.currentTarget;
              const at = caretAtPoint(el, e.clientX, e.clientY) ?? text.length;
              placeWords(el, at, at, taken.words);
            }}
            onScroll={(e) => {
              if (marksRef.current) marksRef.current.scrollTop = e.currentTarget.scrollTop;
            }}
            onKeyDown={(e) => {
              onPasteKey(e);
              // an IME builds a word out of several keystrokes; a menu opening mid-composition would
              // fight the candidate list
              if (e.nativeEvent.isComposing) return;
              if (menuOpen) {
                if (e.key === "Escape") {
                  // no overlay is open, so the app-wide esc would toggle the terminal instead
                  e.preventDefault();
                  e.stopPropagation();
                  setDismissed(trigger?.from ?? null);
                  return;
                }
                if (nav.onKeyDown(e)) return;
              }
              // ⌥↑/↓ and ⌥⇧↑/↓ walk the rail (app/keys.ts hears them after this handler), and an ⌥
              // or ⌃ arrow is never a recall: with the box otherwise empty the walk would load the
              // last message into the chat being left, to be found again on the way back. ⌘↑/↓ is
              // the walk's whole length at once: the first thing sent, or straight back to the box.
              if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.altKey && !e.ctrlKey) {
                const up = e.key === "ArrowUp";
                // a message still waiting in the queue is the nearest thing sent and the likeliest to
                // want changing: up in an empty box takes the newest one back, as its edit button does
                const queued = queue.at(-1);
                if (up && !e.metaKey && !walk && text === "" && id && !drafting && queued !== undefined) {
                  e.preventDefault();
                  takeBackQueued(store, sock, id, queue.length - 1);
                  return;
                }
                // while walking the arrows are the walk's however many lines the entry has; in a box
                // with something typed in it they move the caret
                const key: WalkKey = e.metaKey ? (up ? "first" : "box") : up ? "up" : "down";
                const step = id ? stepWalk(chat, walk ?? null, text, key) : null;
                if (step) {
                  e.preventDefault();
                  if (step.walk !== walk || step.text !== text) walkTo(step);
                  return;
                }
              }
              if (walk && e.key === "Escape") {
                // back to the box as it was; the app-wide esc would toggle the terminal instead
                e.preventDefault();
                e.stopPropagation();
                walkTo({ walk: null, text: walk.from });
                return;
              }
              if (e.key === "Escape" && midTurn && id && !drafting) {
                // esc stops the turn, as it does in a terminal agent: what is typed stays, and what was
                // queued or is sent next goes as the following turn. The app-wide esc would close a pane.
                e.preventDefault();
                e.stopPropagation();
                sock?.send({ t: "stop-agent", worktreeId: id });
                return;
              }
              if (walk && CARET_KEYS.has(e.key)) keepRecalled();
              // tab in the empty box has one order whatever the word is: the word first, then the
              // commit message, when there is one to edit. Focused by name rather than left to the
              // browser, so a control between the field and the ghost never takes the press. With
              // no word offered the message is next, as it is from the word.
              if (e.key === "Tab" && !e.shiftKey && text === "") {
                const word = e.currentTarget.closest(".composer")?.querySelector<HTMLButtonElement>(".composer-verb");
                if (word && !word.disabled) {
                  e.preventDefault();
                  word.focus();
                  return;
                }
                if (messageEditable) {
                  e.preventDefault();
                  dispatch({ a: "edit-commit" });
                  return;
                }
              }
              // an on-screen keyboard has no shift to hold with return, so there return breaks the
              // line and the button in the row below sends; a hardware keyboard on the same screen
              // sends with ⌘ or ctrl
              if (e.key === "Enter" && (touch ? e.metaKey || e.ctrlKey : !e.shiftKey)) {
                e.preventDefault();
                send();
              } else if (e.key === "Backspace" && text === "" && (project?.back() || removeLast())) {
                e.preventDefault();
              }
            }}
            // the ghost draws the placeholder itself when it has a line to put under it
            placeholder={subline || verb || prLanding || project ? "" : placeholderText}
            disabled={project ? project.busy : !active && !takes}
          />
          {ghost && (
            <div className="composer-ghost" aria-hidden="true">
              <span className="picker-typed">{text}</span>
              {ghost}
            </div>
          )}
          {/* the draft's `@` references, marked where they stand and opening what they name: the
              file list decides which words are references, so a sigil that names nothing shows
              nothing. Not in `!` mode, where a `@` is the shell's. Hidden from readers: the field
              already reads the text, and the links are the pointer's. A mark's menu is the one
              its words lead with once sent; the field around it keeps the browser's, for paste
              and spelling. */}
          {(id || outside) && shellCmd === null && (text.includes("@") || text.includes("/")) && (
            <div
              {...cm.contextMenu((_from, target) => {
                const link = chatLink(target, active?.worktree.path);
                return link ? draftLinkItems(link, id, { sock, dispatch }) : [];
              })}
              ref={marksRef}
              className="composer-ghost composer-marks"
              aria-hidden="true"
              onClick={(e) => openChatLink(e, active?.worktree.path, id, { sock, dispatch })}
            >
              <MentionText text={text} worktreeId={id ?? boxId} root={active?.worktree.path} inField />
            </div>
          )}
          {/* present only while the box is empty, so typing and landing are never offered at once;
              close takes the row at once and brings it back, the reason on its chat, if the daemon
              refuses, the way any remove does. Not aria-hidden while it holds the word, which is a
              control. */}
          {(subline || verb || prLanding || (project && text === "" && !ghost)) && (
            <div
              className="composer-ghost composer-standing"
              aria-hidden={verb || (project && !project.clone) ? undefined : "true"}
            >
              <span className={cx("composer-placeholder", landingNow && "live-text")}>
                {landingText ? (
                  // the word's own press is out, so the line is prose and not a control: "land:
                  // committing", shining as one sentence. One span, because the band is a gradient
                  // clipped to the element's own text and a button inside it paints as a box of
                  // its own, so the word would go dark under a band on its parent, and a band per
                  // span is two lit spots on one line. The step names the wait; no dots after it.
                  landingText
                ) : verb ? (
                  <>
                    <Button
                      variant="inline"
                      tone="strong"
                      className="composer-verb"
                      disabled={(!!verb.ships && !!op) || refused}
                      {...tip(verb.tip, undefined, { placement: "top" })}
                      // The word leaves with its press: the land's line replaces it as prose, and
                      // archive takes the row. Focus left on it would fall to the body, so the
                      // caret goes back to the box the word was reached from, where the next
                      // message is written. Not on touch, where the caret raises the keyboard
                      // over the line being read. Called with nothing: a run that takes a note
                      // must not read the click as one.
                      onClick={() => {
                        verb.run();
                        if (!touch) composerRef.current?.focus();
                      }}
                      // the step after the word: the changes panel is where a commit message is
                      // edited (Enter breaks its lines there), so tab goes there with the message
                      onKeyDown={(e) => {
                        if (e.key === "Tab" && !e.shiftKey && messageEditable) {
                          e.preventDefault();
                          dispatch({ a: "edit-commit" });
                        }
                      }}
                    >
                      {verb.word}
                    </Button>
                    {/* a space, not a colon: the line is a commit subject more often than not, and a
                        subject leads with its own `scope:`, so a colon after the word made two in a
                        row and the eye could not tell which was the verb's */}{" "}
                    <span className="composer-verb-line">
                      {parts
                        ? parts.map((part) =>
                            typeof part === "string" ? (
                              part
                            ) : (
                              // a clause stays in the sentence's own face and tier: the word before
                              // the line is the one bright thing on it, and a second lit word would
                              // read as a second step
                              <Button
                                key={part.text}
                                variant="inline"
                                className="composer-verb-tail"
                                {...tip(part.tip, undefined, { placement: "top" })}
                                onClick={() => {
                                  openOut(part.url);
                                  if (!touch) composerRef.current?.focus();
                                }}
                                {...cm.contextMenu(() => [
                                  { id: "open-link", label: part.open, onClick: () => openOut(part.url) },
                                  { id: "copy-link", label: "copy link", onClick: () => copyText(part.url) },
                                ])}
                              >
                                {part.text} <Icon name="external" className="icon-inline" />
                              </Button>
                            ),
                          )
                        : verb.line}
                    </span>
                  </>
                ) : prStep ? (
                  <>
                    {placeholderText} <span className="live-text">{capital(prStep)}</span>
                  </>
                ) : project ? (
                  // the new project's box says what it takes, and the one thing in that line
                  // which is not typed is pressed where it is read
                  project.clone ? (
                    "say what to do in it"
                  ) : (
                    <>
                      describe what to build, paste a git URL, or{" "}
                      <Button
                        variant="inline"
                        tone="strong"
                        className="composer-verb"
                        disabled={project.busy}
                        onClick={project.open}
                      >
                        open a folder
                      </Button>
                    </>
                  )
                ) : (
                  placeholderText
                )}
              </span>
              {subline && (
                <>
                  {"\n"}
                  <span className="composer-subline">{subline}</span>
                </>
              )}
            </div>
          )}
          {/* the agent's stop, in the field's top-right corner for as long as it has the turn: it
              is the field's esc as a button, so it stands with the caret, under whatever chips and
              plan line are stacked above, and each of those keeps its whole row. The field stays
              put where a row under the log scrolls off as soon as the log is read back. The glyph
              alone: the corner says what it is, and a word made it the loudest thing in the box
              while a steer was being typed. On the field's top rung, over the textarea's box and
              the ghosts. Not under an ask: the card takes the field's place, and there
              esc parks the question rather than stopping the turn. */}
          {stopShown && (
            <IconButton
              icon="stop"
              tone="danger"
              className="composer-stop"
              label={`Stop the agent (context up to here is kept${queue.length ? "; queued messages go next" : ""})`}
              hint="esc"
              onClick={() => id && sock?.send({ t: "stop-agent", worktreeId: id })}
            />
          )}
        </div>
      )}
      {/* the answer to the last thing done to this box that could not be done, under the field
          where the hands are, until the next keystroke or attachment answers it */}
      {notice && (
        <div className="hint composer-notice" role="status">
          {notice}
        </div>
      )}
      {/* the row reads left to right as where this goes, then what runs there: each chip after the
          target is about the target. A chip's panel takes focus while it is up, so the caret goes
          back when it closes. Not while the ask holds the box: its foot is the row. */}
      {!cardUp && (
        <div className="hint composer-knobs">
          <span className="spawn-left">
            {agentChips ? (
              <AgentChips agents={agents} agent={spawnAgent} onPick={pickAgent} />
            ) : choosing ? (
              agents.length > 1 ? (
                <AgentModelChip
                  agents={agents}
                  agent={spawnAgent}
                  model={newModel}
                  onChange={pickAgentModel}
                  onClose={refocus}
                />
              ) : (
                <ModelChip
                  models={agentModels}
                  value={newModel}
                  runs={agentDefaultModel}
                  onChange={setNewModel}
                  onClose={refocus}
                />
              )
            ) : (
              active && (
                <ModelChip
                  models={agentModels}
                  value={active.worktree.model ?? ""}
                  current={currentModel}
                  runs={agentDefaultModel}
                  onChange={(model) => sock?.send({ t: "set-worktree-model", worktreeId: active.worktree.id, model })}
                  onClose={refocus}
                />
              )
            )}
            {agentChips ? null : choosing ? (
              <EffortChip
                efforts={agentEfforts}
                value={newEffort}
                runs={agentDefaultEffort}
                onChange={setNewEffort}
                onClose={refocus}
              />
            ) : (
              active && (
                <EffortChip
                  efforts={agentEfforts}
                  value={active.worktree.effort ?? ""}
                  current={currentEffort}
                  runs={agentDefaultEffort}
                  onChange={(effort) =>
                    sock?.send({ t: "set-worktree-effort", worktreeId: active.worktree.id, effort })
                  }
                  onClose={refocus}
                />
              )
            )}
            {/* not before the project exists: the mode is remembered per project, and there is none yet */}
            {spawning
              ? !project && <ModeChip value={newMode} onChange={setNewMode} onClose={refocus} />
              : active && (
                  <ModeChip
                    value={activeMode}
                    onChange={(mode) => sock?.send({ t: "set-worktree-mode", worktreeId: active.worktree.id, mode })}
                    onClose={refocus}
                  />
                )}
            {/* where each shared command runs for this worktree's page: main's, its own, or a remote.
                One chip per command the repo shares; none on main, which runs them for everyone, and
                none while drafting, since a new worktree starts on main's */}
            {active &&
              !spawning &&
              !outside &&
              repo &&
              !isMain(active.worktree) &&
              Object.keys(repo.tier ?? {}).map((name) => (
                <SourceChip key={name} name={name} wt={active} repo={repo} trunk={trunk} onClose={refocus} />
              ))}
            {ringShown && (
              // the panel is a DOM child of this wrapper even in the top layer, so leaving it and
              // the ring together is the one mouseleave
              <span
                className="usage-knob"
                onMouseEnter={() => {
                  // the menu is up over the ring; the figures would only cover it
                  if (usageMenuOpen) return;
                  window.clearTimeout(usageTimer.current);
                  usageTimer.current = window.setTimeout(() => setUsageHover(true), USAGE_HOVER_MS);
                }}
                onMouseLeave={() => {
                  window.clearTimeout(usageTimer.current);
                  setUsageHover(false);
                }}
                // the ring is silent to the shared tooltip, so the panel answers the keyboard the
                // way that one does: at once on a focus the keyboard gave, gone on blur
                onFocus={(e) => {
                  if (usageMenuOpen || !e.target.matches(":focus-visible")) return;
                  window.clearTimeout(usageTimer.current);
                  setUsageHover(true);
                }}
                onBlur={closeUsage}
              >
                <IconButton
                  icon={
                    <Ring
                      fraction={ringUsage ? ringUsage.used / ringUsage.size : 0}
                      level={limits ? limitLevel(limits, now) : undefined}
                    />
                  }
                  tone="chrome"
                  on={usageMenuOpen}
                  // the panel is the hover; the name is the screen reader's, with the nudge once
                  // there is one
                  silent
                  label={
                    ringUsage
                      ? `${Math.round((100 * ringUsage.used) / ringUsage.size)}% of context`
                      : limits
                        ? limitSummary(limits, now)
                        : ""
                  }
                  detail={[...(ringUsage && limits ? [limitSummary(limits, now)] : []), ...(nudge ? [nudge] : [])]}
                  // a summary cannot be taken back, so a click opens the menu rather than
                  // compacting, and the row there is the second press; a right-click opens the same
                  {...cm.dropdown(compactItems, "left", "usage", usageHead)}
                  {...cm.contextMenu(compactItems, "usage")}
                />
                {usageHover && (
                  // the hover's float was opened by no press, so the click that opens the menu is
                  // an outside press to the stack and closes it
                  <UsagePanel usage={ringUsage} limits={limits} auth={agentInfo?.auth} now={now} onClose={closeUsage} />
                )}
              </span>
            )}
          </span>
          <span className="spawn-tools">
            {project?.chip}
            {/* the way in for a picture or a file where there is no paste or drop to bring it: a
              phone, above all. Only in a box that takes a message. */}
            {boxId && (active || takes || project) && (
              <IconButton
                icon="attach"
                tone="chrome"
                label={onScreen ? "Attach a picture or a file" : "Attach a picture or a file, or drop one here"}
                onClick={() => pickAttachments(store, boxId)}
              />
            )}
            {/* the terminal is one shell per worktree, so it belongs with the other per-worktree
              actions rather than in the app's top bar. Not on an empty project, a chat Toyon is not
              running or a phone's screen: the pane is hidden there or has no procs to show, and a
              button that flips a hidden pane is a dead button. */}
            {!greenfield && !outside && !onScreen && !project && (
              <IconButton
                icon="terminal"
                tone="chrome"
                on={termOpen}
                className="composer-term"
                disabled={!active}
                label={trouble ? trouble.tip : "Terminal"}
                hint={chord("terminal")}
                badge={trouble && <span className="composer-term-dot" />}
                onClick={() => {
                  // opening onto the badge's own tab: the dot is the only thing that says a proc died,
                  // so following it should land on the crash, not on whichever tab you left open
                  if (trouble && !termOpen && id) dispatch({ a: "term-stream", id, stream: trouble.stream });
                  else dispatch({ a: "toggle-terminal" });
                }}
                // the button opens the pane, so one level in is its tabs: a restart per proc and the shell
                {...cm.contextMenu(() =>
                  active && id ? terminalItems(active.procs, id, termOpen, { sock, dispatch: store.dispatch }) : [],
                )}
              />
            )}
            {/* The one button for pointing at the page: the picker's chat verb is on its chord and in
              the palette. The key beside it is the other way in: held over the page, with no
              button pressed. */}
            {!greenfield && hasPage && !outside && !onScreen && !project && (
              <IconButton
                icon="mark"
                label="Attach a picture of the page: click a thing, or drag a box"
                hint="⌥"
                on={marking === "armed"}
                disabled={!frameId}
                onClick={() => frameId && toggleMark(frameId, picking, marking, dispatch)}
              />
            )}
            {/* the send where return breaks the line: a touch window, and last in the row, under
              the thumb. The press keeps the caret where it is: a sent message lets go of the box
              itself (restHand), and a refused one keeps the keyboard up for the fix. */}
            {touch && boxId && (active || takes || project) && (
              <IconButton
                icon="send"
                tone="primary"
                label={project ? "Create the project" : "Send"}
                disabled={refused || (project ? project.busy || project.empty : blank)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={send}
              />
            )}
            {/* The new project's box says how it is sent, where another app would put a send
              button: return here makes a project, and someone who has never used a chat like this
              one has nothing else to tell them. It is drawn as the key and it presses, since a
              key that did nothing read as a dead button; with nothing in the box it is dim, as
              return itself does nothing there. The chat's own box has none. */}
            {project && !touch && (
              <Button
                className="composer-send"
                disabled={refused || project.busy || project.empty}
                onMouseDown={(e) => e.preventDefault()}
                onClick={send}
                {...tip(`Use the ${RETURN_KEY} key to ${project.clone ? "clone the project" : "send your message"}`)}
              >
                <Kbd k={`${RETURN_KEY} \u23ce`} chip />
              </Button>
            )}
          </span>
        </div>
      )}
      {/* under the knobs, behind a rule: the state of where this message lands and the one thing to
          do about it now, each on its own line so the row above keeps its shape. Main against
          origin while drafting, with the pull, since a new worktree starts from main as it is and
          a main nobody has pulled today hands the agent stale code. What the message will be
          (main's files coming along) is the intro's, above the box. How far a
          worktree trails main is not a row here: land takes main in first, so the count is a fact
          on the verb's tooltip, and a row that left as the land ran moved the verb from under the
          cursor before archive took its place. The sync itself stays in the changes tab's foot and
          the rail menu. */}
      {(agentNote || (origin && trunk) || queuedPieces.length > 0) && (
        <div className="composer-notes">
          {/* pieces of this worktree's plan waiting on a sibling: one line each, the branch as the
              chip a message draws it as, or the piece of the same list by its title while it is
              not a worktree yet, so the wait is read where the next message is written. A piece
              queued after this very branch says so in words: a chip naming the worktree whose box
              this is would repeat the title read just above it */}
          {queuedPieces.map((q) => (
            <div key={`${q.proposalId}/${q.pieceId}`} className="hint composer-note">
              <span>
                {q.title} starts when{" "}
                {"id" in q.after ? (
                  q.after.id === active?.worktree.id ? (
                    "this branch"
                  ) : (
                    <WorktreeChip id={q.after.id} />
                  )
                ) : (
                  queuedTitle(q, q.after.piece, queuedPieces)
                )}{" "}
                lands
              </span>
            </div>
          ))}
          {/* the agent that cannot take the message, and the way out: the adapter fetched again,
              or, while the agent is still being chosen, one that is ready */}
          {agentNote && agentInfo && (
            <div className="hint composer-note" role="status">
              <span>{agentNote.text}</span>
              {(agentNote.retry || otherAgent) && (
                <span className="composer-note-actions">
                  {agentNote.retry && (
                    <Button variant="outline" onClick={() => sock?.send(installMsg(agentInfo))}>
                      {agentNote.retry}
                    </Button>
                  )}
                  {otherAgent && (
                    <Button
                      variant="outline"
                      data-tip={`${otherAgent.name} is installed and takes this message instead`}
                      onClick={() => pickAgent(otherAgent.id)}
                    >
                      use {otherAgent.name}
                    </Button>
                  )}
                </span>
              )}
            </div>
          )}
          {origin && trunk && (
            <div className="hint composer-note">
              <span>{origin}</span>
              {/* a diverged main is a terminal's job: no button promises what a fast-forward cannot do.
                  A dirty main keeps the button: the pull goes through past files it does not touch,
                  and names the one in its way when it refuses */}
              {canPull(trunk) && (
                <Button
                  variant="outline"
                  busy={trunkOp === "pull-main"}
                  disabled={!!trunkOp}
                  data-tip="Fast-forward main to origin"
                  onClick={() => shipOp(sock, dispatch, { t: "pull-main", worktreeId: trunk.id })}
                >
                  pull
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
