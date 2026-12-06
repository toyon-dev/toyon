// The logic behind the pieces list, kept out of the components so it has tests without a DOM. A
// pieces list is the agent's hand-over of its work: what the plan page draws at its head, what the
// plan card's byline and Toyon's own card say about it, and what a press on a row sends.

import {
  type ClientMsg,
  makesProject,
  type Piece,
  type PieceFate,
  type PieceOutcome,
  type WorktreeInfo,
} from "@toyon/shared";
import type { ChatItem } from "../../state/store.ts";

export type HandoffItem = Extract<ChatItem, { kind: "handoff" }>;

/** the list the document draws on the plan: the newest one that was not sent back. A done list
 * stays, with its outcomes, for as long as its plan is the one open. */
export function openHandoff(chat: readonly ChatItem[]): HandoffItem | null {
  const item = chat.findLast((i) => i.kind === "handoff" && i.state !== "declined");
  return item?.kind === "handoff" ? item : null;
}

/** The list the page at `path` draws at its head: the newest one not sent back that names that
 * file, else, on the worktree's own plan, the newest held one with no file of its own yet, which
 * sits on that plan until its card comes. An older list keeps its track once a newer one is
 * proposed, since its page is still the one its worktrees were born from. */
export function handoffOn(chat: readonly ChatItem[], path: string, planPath: string | undefined): HandoffItem | null {
  const item = chat.findLast((i) => i.kind === "handoff" && i.state !== "declined" && (i.plan ?? planPath) === path);
  return item?.kind === "handoff" ? item : null;
}

/** The worktrees go is making, as the going row names them: every piece going to a new worktree
 * now, in list order, with the row it became once the daemon says so (`handoff-piece`), so each
 * name's dot turns from the idle grey to the row's own as its worktree comes up. A piece whose
 * wait had landed already is made now too, and joins the names as its outcome arrives. */
export function startingPieces(
  item: Pick<HandoffItem, "pieces" | "fates" | "outcomes">,
): Array<{ pieceId: string; title: string; worktreeId?: string; repoName?: string }> {
  return item.pieces.flatMap((p) => {
    const o = item.outcomes.find((o) => o.pieceId === p.id);
    const made = o?.fate === "worktree" ? o.worktreeId : undefined;
    if (!made && (effectiveFate(item, p) !== "worktree" || p.after)) return [];
    return [
      {
        pieceId: p.id,
        title: o?.title ?? p.title,
        ...(made ? { worktreeId: made } : {}),
        ...(o?.repoName ? { repoName: o.repoName } : {}),
      },
    ];
  });
}

/** what the answered list's row says happened, as its one word */
export type HandoffWord = "started" | "queued" | "sent";

/** The word the answered list's row carries: the most that became of any piece. "started" is a
 * worktree made, the verb the card asks with; "queued" is one that waits for a branch to land;
 * "sent" is a piece put into a chat already open, which starts none, and is the other end of the
 * "message" row that chat shows. A piece kept here is this plan starting here, as the card's
 * byline has it, so a list of only those is "started". A piece that failed went nowhere and is
 * left out, unless every piece did: then the word is what the list was for, which the row
 * negates. Read off the outcomes, which are what a stored chat holds; while go acts they are
 * still arriving, so off the fates it acts on. */
export function handoffWord(item: Pick<HandoffItem, "state" | "pieces" | "fates" | "outcomes">): HandoffWord {
  type Kind = PieceFate | "queued";
  const word = (kinds: Kind[]): HandoffWord =>
    kinds.includes("worktree")
      ? "started"
      : kinds.includes("queued")
        ? "queued"
        : kinds.includes("send")
          ? "sent"
          : "started";
  if (item.state === "going") {
    return word(
      item.pieces.map((p) => {
        const fate = effectiveFate(item, p);
        return fate === "worktree" && p.after ? "queued" : fate;
      }),
    );
  }
  const kind = (o: PieceOutcome): Kind => (o.fate === "worktree" && !o.worktreeId && o.after ? "queued" : o.fate);
  const went = item.outcomes.filter((o) => !o.error);
  return word((went.length ? went : item.outcomes).map(kind));
}

/** The pieces sent into open chats, as the row names them: the piece by its title, since the
 * worktree it went to is a chat about something else, then that worktree. A send that failed is
 * not one; its error is the line under the row. While go acts, a piece it has not reached is
 * named from the list, by where the agent aimed it, so the row already reads the sentence it
 * ends on. */
export function sentPieces(
  item: Pick<HandoffItem, "state" | "pieces" | "fates" | "outcomes">,
): Array<{ pieceId: string; title: string; worktreeId: string; to?: string; repoName?: string }> {
  const titled = (pieceId: string) => item.pieces.find((p) => p.id === pieceId)?.title ?? pieceId;
  const reached = item.outcomes.flatMap((o) =>
    o.fate === "send" && o.worktreeId
      ? [
          {
            pieceId: o.pieceId,
            title: titled(o.pieceId),
            worktreeId: o.worktreeId,
            ...(o.title ? { to: o.title } : {}),
            ...(o.repoName ? { repoName: o.repoName } : {}),
          },
        ]
      : [],
  );
  if (item.state !== "going") return reached;
  // go acts in list order, so the pieces it has not reached follow the ones it has
  const coming = item.pieces.flatMap((p) =>
    p.to && effectiveFate(item, p) === "send" && !item.outcomes.some((o) => o.pieceId === p.id)
      ? [
          {
            pieceId: p.id,
            title: p.title,
            worktreeId: p.to.id,
            to: p.to.title,
            ...(p.project ? { repoName: p.project.name } : {}),
          },
        ]
      : [],
  );
  return [...reached, ...coming];
}

/** Whether the file the list sits on is the page Toyon wrote for it (each piece's text under its
 * own heading), rather than an agent's plan. A held list has no file of its own: it sits on the
 * worktree's plan and takes the plan card's path when the card comes, as its `companion`; a list
 * shown as Toyon's own card names the page. There the block is the whole page, since the rows
 * unfold to the same text the file holds; the file itself stays, for a restart. */
export function listPage(item: Pick<HandoffItem, "plan" | "companion">): boolean {
  return !!item.plan && !item.companion;
}

/** The file the list a tool call handed over sits on, for that call's row to open: the agent's
 * plan while the list is held beside a plan card, else the page Toyon wrote for it. The list is
 * the first one in the chat after the call, since the daemon notes it while the call runs and
 * gives it an id of its own; nothing, until the daemon has said where it sits. */
export function handoffPage(chat: readonly ChatItem[], toolId: string): string | undefined {
  const at = chat.findIndex((i) => i.kind === "tool" && i.id === toolId);
  if (at < 0) return undefined;
  const item = chat.slice(at + 1).find((i) => i.kind === "handoff");
  return item?.kind === "handoff" ? item.plan : undefined;
}

/** where the piece stands: the person's last press, else what the agent proposed */
export function effectiveFate(item: Pick<HandoffItem, "fates">, piece: Piece): PieceFate {
  return item.fates[piece.id] ?? piece.fate;
}

/** what a `worktree` piece waits for before it starts: a worktree already open, or a piece of
 * the same list, named by its title; null for one that starts at once */
export type Wait = { kind: "branch"; id: string; branch: string; title: string } | { kind: "piece"; title: string };

export function waitOf(item: Pick<HandoffItem, "pieces">, piece: Piece): Wait | null {
  const after = piece.after;
  if (!after) return null;
  if ("piece" in after) {
    return { kind: "piece", title: item.pieces.find((p) => p.id === after.piece)?.title ?? "another piece" };
  }
  return { kind: "branch", ...after };
}

/** the wait as a sentence names it: a branch, or a piece's title */
const waitName = (wait: Wait): string => (wait.kind === "branch" ? wait.branch : wait.title);

/** What a piece done here would wait for if go were pressed now, as the daemon reads it then: a
 * branch it named that is open and has not landed, or a piece of the list that goes to a
 * worktree, made, queued or sent on. A branch landed or gone, and a piece kept here or skipped,
 * is nothing to wait for, and the agent starts at once. Read off the fates as they stand, so a
 * press on the other piece moves this one's line with it; a piece that fails at go is the one
 * thing not known ahead. `awaited` is the row of the worktree the piece named, when it is still
 * open. A wait on this worktree's own landing is asked of waitsOnSelf, which holds whatever
 * landed before. */
export function waitHere(
  item: Pick<HandoffItem, "pieces" | "fates">,
  piece: Piece,
  awaited: Pick<WorktreeInfo, "kind" | "landed"> | null | undefined,
): Wait | null {
  const after = piece.after;
  if (!after) return null;
  if ("id" in after) return awaited?.kind === "worktree" && !awaited.landed ? { kind: "branch", ...after } : null;
  const on = item.pieces.find((p) => p.id === after.piece);
  if (!on) return null;
  const fate = effectiveFate(item, on);
  return fate === "worktree" || fate === "send" ? { kind: "piece", title: on.title } : null;
}

/** Whether the piece, done here, waits for this worktree's own landing: work built in parts in
 * one worktree, each landed before the next. `selfId` is the worktree the list is in. */
export const waitsOnSelf = (piece: Piece, selfId: string | undefined): boolean =>
  !!selfId && !!piece.after && "id" in piece.after && piece.after.id === selfId;

/** The parts of this worktree's own work that wait for it to land, in the order they start: the
 * next landing starts the first. Read off the record, which loses a part as its landing comes,
 * where the list in the chat would go on naming it. */
export function ownParts(w: Pick<WorktreeInfo, "id" | "watches">): string[] {
  return w.watches?.find((x) => x.id === w.id && x.as === "await")?.pieces ?? [];
}

/** how the list would act on a yes, by fate: siblings made now, siblings queued behind a branch
 * or a piece, messages sent on, pieces kept here, and pieces skipped */
export function handoffCounts(item: Pick<HandoffItem, "pieces" | "fates">) {
  const counts = { worktrees: 0, queued: 0, sent: 0, here: 0, skipped: 0 };
  for (const piece of item.pieces) {
    const fate = effectiveFate(item, piece);
    if (fate === "worktree") {
      if (piece.after) counts.queued++;
      else counts.worktrees++;
    } else if (fate === "send") counts.sent++;
    else if (fate === "here") counts.here++;
    else counts.skipped++;
  }
  return counts;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** a, b and c */
const joinAnd = (parts: string[]): string =>
  parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

/** Where a piece's worktree is when that is not this project, as the words after its name: read
 * off the piece, which knows whether the project was made for it, and off the outcome's project
 * name for a piece that is not at hand. Nothing for this project. */
export function inProject(piece: Pick<Piece, "project"> | undefined, repoName?: string): string {
  const project = piece?.project;
  if (makesProject(project)) return ` in the new project ${project.name}`;
  const name = project?.name ?? repoName;
  return name ? ` in ${name}` : "";
}

/** The projects a yes would make, as a sentence with its trailing space, or nothing: a folder on
 * disk is more than a worktree, so it is said by name and place wherever the list is answered
 * without its rows in view. Only pieces whose fate still stands at a worktree. */
export function makesLine(item: Pick<HandoffItem, "pieces" | "fates">): string {
  const made = item.pieces.flatMap((p) =>
    makesProject(p.project) && effectiveFate(item, p) === "worktree" ? [p.project] : [],
  );
  if (made.length === 0) return "";
  // one parent, since Toyon picks it for the whole list
  const noun = made.length === 1 ? "project" : "projects";
  return `Makes the ${noun} ${joinAnd(made.map((m) => m.name))} in ${made[0]!.parent}. `;
}

/** The byline under a plan card that carries a list: what its yes starts, as fact. `selfId` is
 * the worktree the card is in, so a wait on its own branch reads "this branch". */
export function handoffLine(item: Pick<HandoffItem, "pieces" | "fates">, selfId?: string): string {
  const c = handoffCounts(item);
  const acts: string[] = [];
  if (c.here) acts.push("this plan here");
  if (c.worktrees) acts.push(`${plural(c.worktrees, "worktree")} now`);
  if (c.queued) {
    const waits = item.pieces.filter((p) => effectiveFate(item, p) === "worktree" && p.after);
    const own = waits.every((p) => p.after && "id" in p.after && p.after.id === selfId);
    const one = waits.length === 1 ? waitOf(item, waits[0]!) : null;
    acts.push(
      own
        ? `${c.queued} when this branch lands`
        : one
          ? `1 when ${one.kind === "branch" ? one.branch : one.title} lands`
          : `${c.queued} queued`,
    );
  }
  if (c.sent) acts.push(`${c.sent} sent on`);
  const skipped = c.skipped ? `; ${c.skipped} skipped` : "";
  if (acts.length === 0) return `Starts nothing${skipped}.`;
  const makes = makesLine(item).trimEnd();
  return `Starts ${joinAnd(acts)}${skipped}.${makes ? ` ${makes}` : ""}`;
}

/** the question Toyon's own card asks: one piece by what the agent proposed for it, a list by
 * its counts as the fates stand */
export function handoffQuestion(item: Pick<HandoffItem, "pieces" | "fates">): string {
  const only = item.pieces.length === 1 ? item.pieces[0] : undefined;
  if (only) {
    if (only.fate === "send") return `Send ${only.title} to ${only.to?.title ?? "the worktree"}?`;
    if (only.fate === "here") return `Keep ${only.title} here?`;
    if (makesProject(only.project)) return `Start a new project, ${only.project.name}?`;
    if (only.project) return `Continue in ${only.project.name}?`;
    return only.after ? `Queue a worktree for ${only.title}?` : `Start a worktree for ${only.title}?`;
  }
  const c = handoffCounts(item);
  const parts = [
    c.worktrees ? `start ${plural(c.worktrees, "worktree")}` : "",
    c.queued ? `queue ${c.queued}` : "",
    c.sent ? `send ${c.sent}` : "",
    c.here ? `do ${c.here} here` : "",
    c.skipped ? `skip ${c.skipped}` : "",
  ].filter(Boolean);
  const line = parts.join(", ");
  return `${line.charAt(0).toUpperCase()}${line.slice(1)}?`;
}

/** one row of Toyon's card for a single piece: the fate it answers with (null for not now), its
 * label and a line under it. Every row takes a note: a fate's goes to the agent the piece is sent
 * to, not now's to this worktree's agent as what to change. */
export interface OneRow {
  fate: PieceFate | null;
  label: string;
  description?: string;
}

/** the rows for one piece, in digit order: what the agent proposed first, so enter on an
 * untouched card is the proposal, the alternative, then not now. A piece for another project has
 * no "here": the work does not belong in this worktree. `selfId` is the worktree the card is in,
 * so a piece that waits for its own landing says when "here" starts; `hereWait` is what it would
 * wait for done here otherwise (waitHere), since moving a piece here does not drop its wait. */
export function oneRows(
  item: Pick<HandoffItem, "pieces">,
  piece: Piece,
  selfId?: string,
  hereWait: Wait | null = null,
): OneRow[] {
  const wait = waitOf(item, piece);
  const where = wait ? ` once ${waitName(wait)} lands` : "";
  const worktree: OneRow = makesProject(piece.project)
    ? {
        fate: "worktree",
        label: `start the project ${piece.project.name}`,
        description: `a new folder in ${piece.project.parent}, and a worktree of it with this text as its plan`,
      }
    : piece.project
      ? {
          fate: "worktree",
          label: `start a worktree in ${piece.project.name}`,
          description: `a copy of that project, with this text as its plan${where}`,
        }
      : {
          fate: "worktree",
          label: wait ? "queue a worktree" : "start a worktree",
          description: `a copy of this project, with this text as its plan${where}`,
        };
  const here: OneRow = {
    fate: "here",
    label: "do it here",
    description: waitsOnSelf(piece, selfId)
      ? "this worktree's agent, once this lands"
      : hereWait
        ? `this worktree's agent, once ${waitName(hereWait)} lands`
        : "this worktree's agent, after its turn",
  };
  const notNow: OneRow = { fate: null, label: "not now" };
  if (piece.fate === "send") {
    return [
      {
        fate: "send",
        label: `send to ${piece.to?.title ?? "the worktree"}`,
        description: "that worktree's agent, as a message",
      },
      notNow,
    ];
  }
  if (piece.fate === "here") return [here, worktree, notNow];
  return piece.project ? [worktree, notNow] : [worktree, here, notNow];
}

/** the rows for a list: its fates are moved on its page, so the card is go or not now */
export const LIST_ROWS: readonly OneRow[] = [
  { fate: "worktree", label: "go" },
  { fate: null, label: "not now" },
];

/** the row a letter typed on the card writes under: not now, since words on the card are nearly
 * always what to change about the list, as on a plan card; null when no row is one */
export function notNowRow(shape: readonly OneRow[]): number | null {
  const i = shape.findIndex((r) => r.fate === null);
  return i < 0 ? null : i;
}

/** what the note's field says before anything is typed: who reads the words, and with which
 * answer they go. `only`: the card is one piece's, whose rows are its fates. */
export function notePlaceholder(row: OneRow, only: boolean): string {
  if (row.fate === null) return "what to change, sent with your not now";
  if (!only) return "a note for every agent this hands to, sent with go";
  return row.fate === "here"
    ? "a note for this worktree's agent, sent with it"
    : "a note for the agent there, sent with it";
}

/** the fate as the row's words: the plain state of the piece before go */
export function fateWord(piece: Piece, fate: PieceFate): string {
  if (fate === "worktree") {
    if (makesProject(piece.project)) return `new worktree in a new project, ${piece.project.name}`;
    return piece.project ? `new worktree in ${piece.project.name}` : "new worktree";
  }
  if (fate === "here") return "here";
  if (fate === "skip") return "skip";
  return `sent to ${piece.to?.title ?? "the worktree"}`;
}

/** what the fate does once the list is answered, as the sentence the open row states. `wait` is
 * the fate's own: waitOf for a worktree, waitHere for a piece done here. `self`: done here, the
 * piece waits for this worktree's own landing (waitsOnSelf). */
export function fateSentence(piece: Piece, fate: PieceFate, wait: Wait | null, self = false): string {
  if (fate === "worktree") {
    if (makesProject(piece.project)) {
      const { name, parent } = piece.project;
      return `Makes the project ${name} in ${parent} and starts as a new worktree there, with this text as its plan.`;
    }
    const where = piece.project ? ` in ${piece.project.name}` : "";
    const when = wait ? `, once ${waitName(wait)} lands` : "";
    return `Starts as a new worktree${where}${when}, with this text as its plan.`;
  }
  if (fate === "here") {
    if (self) return "This worktree's agent does it, once this lands.";
    return wait ? `This worktree's agent does it, once ${waitName(wait)} lands.` : "This worktree's agent does it.";
  }
  if (fate === "send") return `Goes to ${piece.to?.title ?? "that worktree"}'s agent as a message.`;
  return "Skipped: nothing happens to it.";
}

/** Toyon's own card as the person answered it, for their bubble: the row they picked, by its
 * label on the card, and the note under it. One piece reads back the fate it went with, since
 * that row is what was pressed; a list's row was go. Not now reads back with what was typed
 * under it. Null for a list no card asked about. */
export function handoffSaid(item: Pick<HandoffItem, "pieces" | "fates" | "answered">): string | null {
  const a = item.answered;
  if (!a) return null;
  if (!a.go) return a.note ? `not now\n${a.note}` : "not now";
  const only = item.pieces.length === 1 ? item.pieces[0] : undefined;
  const picked = only ? oneRows(item, only).find((r) => r.fate === effectiveFate(item, only))?.label : undefined;
  const label = picked ?? "go";
  return a.note ? `${label}\n${a.note}` : label;
}

/** the answer to Toyon's own card: `note` rides with go or not now, trimmed, and a blank one is left off */
export function handoffAnswer(
  item: Pick<HandoffItem, "id">,
  worktreeId: string,
  go: boolean,
  note: string | undefined,
): Extract<ClientMsg, { t: "handoff-answer" }> {
  const said = note?.trim();
  return { t: "handoff-answer", worktreeId, id: item.id, go, ...(said ? { note: said } : {}) };
}

/** a press on a row: the fate goes to the daemon, which records it for every tab */
export function pieceFate(
  item: Pick<HandoffItem, "id">,
  worktreeId: string,
  pieceId: string,
  fate: PieceFate,
): Extract<ClientMsg, { t: "handoff-fate" }> {
  return { t: "handoff-fate", worktreeId, id: item.id, pieceId, fate };
}

/** the fates a piece may take from a press: a piece aimed at an open worktree is sent there or
 * skipped; one for another project goes there or is skipped; any other goes here, to a new
 * worktree, or is skipped */
export function fatesFor(piece: Piece, pieces: readonly Piece[] = []): PieceFate[] {
  if (piece.fate === "send") return ["send", "skip"];
  // a piece that waits for one later on the list is never made in time, since go acts in list
  // order: the origin's own, or skipped
  const after = piece.after;
  const later =
    !!after &&
    "piece" in after &&
    pieces.findIndex((p) => p.id === after.piece) > pieces.findIndex((p) => p.id === piece.id);
  if (later) return ["here", "skip"];
  return piece.project ? ["worktree", "skip"] : ["here", "worktree", "skip"];
}

/** whether the list is still the person's to move */
export const deciding = (item: Pick<HandoffItem, "state">): boolean =>
  item.state === "held" || item.state === "proposed";

/** The strip's order, fixed from what the agent proposed, so a press on a fate moves no tab: the
 * origin's own pieces first, beside the plan they are part of, then worktrees made now, then the
 * queued, then what is sent on. The agent's order within each. */
export function pieceOrder(item: Pick<HandoffItem, "pieces">): Piece[] {
  const rank = (p: Piece) => (p.fate === "here" ? 0 : p.fate === "worktree" ? (p.after ? 2 : 1) : 3);
  return [...item.pieces].sort((a, b) => rank(a) - rank(b));
}

/** the small word at a tab's end: the fate while the list is the person's, what became of the
 * piece once answered; a worktree the piece became stands there by its row's dot and age instead */
export type PieceMark = { word: string } | { worktreeId: string; title?: string };

export function pieceMark(item: HandoffItem, piece: Piece): PieceMark {
  // the origin's own work that waits names what it waits for, since that is the one thing about
  // it the strip should say: "here" alone read as ready to go
  const wait = waitOf(item, piece);
  const after = wait ? { word: `after ${wait.title}` } : null;
  if (deciding(item)) {
    const fate = effectiveFate(item, piece);
    if (fate === "worktree") return { word: piece.after ? "queued" : "worktree" };
    if (fate === "send") return { word: "sent" };
    if (fate === "here" && after) return after;
    return { word: fate };
  }
  const s = pieceStanding(item, piece);
  if (s.kind === "worktree" || (s.kind === "sent" && s.worktreeId)) {
    return { worktreeId: s.worktreeId!, ...(s.title ? { title: s.title } : {}) };
  }
  if (s.kind === "here" && after) return after;
  return { word: s.kind === "sent" ? "sent" : s.kind };
}

/** Whether a piece's page carries a line under its title. Only when the line says something the
 * tab does not: before go it holds the other fates to press, and when the piece stands alone there
 * is no tab, so the line is the only place its fate is said. After go, only a row to open, a wait,
 * or a reason; a piece kept here with nothing to wait for, one skipped, and one starting are all
 * said by the tab's own word. */
export function bylineShown(item: HandoffItem, piece: Piece, alone: boolean): boolean {
  if (alone || deciding(item)) return true;
  const s = pieceStanding(item, piece);
  if (s.kind === "here") return !!piece.after;
  return s.kind !== "skipped" && s.kind !== "starting";
}

/** what became of the piece once the list was answered, as a fact the page's line states */
export type PieceStanding =
  | { kind: "starting" }
  | { kind: "failed"; error: string }
  | { kind: "here" }
  | { kind: "skipped" }
  | { kind: "dropped"; reason: string }
  | { kind: "sent"; worktreeId?: string; title?: string; repoName?: string }
  | { kind: "worktree"; worktreeId: string; title?: string; repoName?: string }
  /** waiting for its turn: the branch it waits for, by its open row when there is one */
  | { kind: "queued"; after: Wait | null; said?: string };

export function pieceStanding(item: HandoffItem, piece: Piece): PieceStanding {
  if (item.state === "going") return { kind: "starting" };
  const outcome = item.outcomes.find((o) => o.pieceId === piece.id);
  const later = item.later.findLast((l) => l.pieceId === piece.id);
  if (!outcome) return { kind: "skipped" };
  if (outcome.error) return { kind: "failed", error: outcome.error };
  if (outcome.fate === "here") return { kind: "here" };
  if (outcome.fate === "skip") return { kind: "skipped" };
  const crossed = outcome.repoName ? { repoName: outcome.repoName } : {};
  if (outcome.fate === "send") {
    return {
      kind: "sent",
      ...(outcome.worktreeId ? { worktreeId: outcome.worktreeId } : {}),
      ...(outcome.title ? { title: outcome.title } : {}),
      ...crossed,
    };
  }
  const made = outcome.worktreeId ? outcome : later?.worktreeId ? later : null;
  if (made?.worktreeId) {
    return {
      kind: "worktree",
      worktreeId: made.worktreeId,
      ...(made.title ? { title: made.title } : {}),
      ...("repoName" in made && made.repoName ? { repoName: made.repoName } : {}),
    };
  }
  if (later?.reason) return { kind: "dropped", reason: later.reason };
  return { kind: "queued", after: waitOf(item, piece), ...(outcome.after ? { said: outcome.after } : {}) };
}

/** The tab a page opens on: the plan when the page has one, since that is the file opened. On a
 * page with none, the first piece while the list is the person's; once answered, the origin's own
 * piece, which is this worktree's plan. */
export function defaultTab(item: HandoffItem, hasPlan: boolean): string {
  if (hasPlan) return "plan";
  const order = pieceOrder(item);
  const own = deciding(item) ? undefined : order.find((p) => effectiveFate(item, p) === "here");
  return own?.id ?? order[0]?.id ?? "plan";
}

/** What the origin's own work waits for, once the list was answered: the worktrees its here
 * pieces named, a piece of the list by the worktree it became. Nothing before go, and nothing
 * for a wait that never became a worktree. Each once. Not the origin itself (`selfId`): a wait
 * for its own landing is no other row to point at, and is read off its record (ownParts). */
export function hereWaits(item: HandoffItem, selfId?: string): Array<{ id: string; title: string }> {
  if (item.state !== "done") return [];
  const out = new Map<string, string>();
  for (const piece of item.pieces) {
    const after = piece.after;
    if (!after || effectiveFate(item, piece) !== "here") continue;
    if ("id" in after) {
      if (after.id !== selfId) out.set(after.id, after.title);
      continue;
    }
    const on = item.pieces.find((p) => p.id === after.piece);
    const became = on ? pieceStanding(item, on) : null;
    if (became?.kind === "worktree" || (became?.kind === "sent" && became.worktreeId)) {
      out.set(became.worktreeId!, became.title ?? on?.title ?? "the worktree");
    }
  }
  return [...out].map(([id, title]) => ({ id, title }));
}
