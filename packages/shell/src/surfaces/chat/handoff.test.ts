import { describe, expect, test } from "bun:test";
import type { Piece } from "@toyon/shared";
import {
  bylineShown,
  defaultTab,
  effectiveFate,
  fateSentence,
  fatesFor,
  fateWord,
  type HandoffItem,
  handoffAnswer,
  handoffCounts,
  handoffLine,
  handoffOn,
  handoffPage,
  handoffQuestion,
  handoffSaid,
  handoffWord,
  hereWaits,
  inProject,
  LIST_ROWS,
  listPage,
  makesLine,
  notePlaceholder,
  notNowRow,
  oneRows,
  openHandoff,
  ownParts,
  pieceFate,
  pieceMark,
  pieceOrder,
  pieceStanding,
  sentPieces,
  startingPieces,
  waitHere,
  waitOf,
  waitsOnSelf,
} from "./handoff.ts";

describe("handoffSaid", () => {
  test("the person's bubble reads back the row they pressed, with the note under it", () => {
    const one = [piece("p1")];
    expect(handoffSaid(list(one))).toBeNull();
    expect(handoffSaid(list(one, {}, { answered: { go: true } }))).toBe("start a worktree");
    expect(handoffSaid(list(one, { p1: "here" }, { answered: { go: true, note: "carefully" } }))).toBe(
      "do it here\ncarefully",
    );
    expect(handoffSaid(list([piece("p1"), piece("p2")], {}, { answered: { go: true } }))).toBe("go");
    expect(handoffSaid(list(one, {}, { answered: { go: false } }))).toBe("not now");
    expect(handoffSaid(list(one, {}, { answered: { go: false, note: "merge the two" } }))).toBe(
      "not now\nmerge the two",
    );
  });
});

const piece = (id: string, over: Partial<Piece> = {}): Piece => ({
  id,
  title: `Piece ${id}`,
  plan: "do it",
  attachments: [],
  fate: "worktree",
  ...over,
});
const list = (pieces: Piece[], fates: HandoffItem["fates"] = {}, over: Partial<HandoffItem> = {}): HandoffItem => ({
  kind: "handoff",
  id: "l1",
  pieces,
  fates: { ...Object.fromEntries(pieces.map((p) => [p.id, p.fate])), ...fates },
  mode: "auto",
  state: "proposed",
  outcomes: [],
  later: [],
  ts: 1,
  ...over,
});
const after = { id: "b", branch: "toyon/b", title: "B" };
const to = { id: "c", branch: "toyon/c", title: "C" };
const project = { id: "r2", name: "acp" };
/** a project that does not exist yet: Toyon makes it when the piece's worktree is made */
const fresh = { name: "site-builder", parent: "~/Projects" };

describe("fates", () => {
  test("the person's last press stands over the agent's proposal", () => {
    const p = piece("p1");
    expect(effectiveFate(list([p]), p)).toBe("worktree");
    expect(effectiveFate(list([p], { p1: "skip" }), p)).toBe("skip");
  });
  test("a piece for an open worktree is sent there or skipped; one for another project goes there or is skipped; any other goes here, to a worktree, or is skipped", () => {
    expect(fatesFor(piece("p1"))).toEqual(["here", "worktree", "skip"]);
    expect(fatesFor(piece("p1", { fate: "send", to }))).toEqual(["send", "skip"]);
    expect(fatesFor(piece("p1", { project }))).toEqual(["worktree", "skip"]);
    expect(fatesFor(piece("p1", { project: fresh }))).toEqual(["worktree", "skip"]);
  });
  test("a press and an answer are the daemon's frames", () => {
    expect(pieceFate(list([]), "a", "p1", "skip")).toEqual({
      t: "handoff-fate",
      worktreeId: "a",
      id: "l1",
      pieceId: "p1",
      fate: "skip",
    });
    expect(handoffAnswer(list([]), "a", true, "  and tests ")).toEqual({
      t: "handoff-answer",
      worktreeId: "a",
      id: "l1",
      go: true,
      note: "and tests",
    });
    // words with not now go too: they are what to change, and the agent is sent them
    expect(handoffAnswer(list([]), "a", false, "  merge the two ")).toEqual({
      t: "handoff-answer",
      worktreeId: "a",
      id: "l1",
      go: false,
      note: "merge the two",
    });
    expect(handoffAnswer(list([]), "a", false, "  ")).toEqual({
      t: "handoff-answer",
      worktreeId: "a",
      id: "l1",
      go: false,
    });
  });
  test("a wait is a worktree already open, or a piece of the same list by its title", () => {
    const l = list([piece("p1"), piece("p2", { after: { piece: "p1" } }), piece("p3", { after })]);
    expect(waitOf(l, l.pieces[0]!)).toBeNull();
    expect(waitOf(l, l.pieces[1]!)).toEqual({ kind: "piece", title: "Piece p1" });
    expect(waitOf(l, l.pieces[2]!)).toEqual({ kind: "branch", ...after });
    expect(waitOf(l, piece("p4", { after: { piece: "p9" } }))).toEqual({ kind: "piece", title: "another piece" });
  });
  test("a piece moved here keeps its wait: a branch while it is open and unlanded, a piece while it goes to a worktree", () => {
    const open = { kind: "worktree" as const };
    const onBranch = piece("p1", { after });
    const l = list([onBranch], { p1: "here" });
    expect(waitHere(l, onBranch, open)).toEqual({ kind: "branch", ...after });
    // landed, gone from the rail, or a main checkout, which never lands: the agent starts at once
    expect(waitHere(l, onBranch, { ...open, landed: true })).toBeNull();
    expect(waitHere(l, onBranch, undefined)).toBeNull();
    expect(waitHere(l, onBranch, { kind: "main" })).toBeNull();
    expect(waitHere(l, piece("p1"), open)).toBeNull();
    // a piece of the list, by where it stands now: made, queued or sent on is a wait, kept here
    // or skipped is none, and a press on it moves the answer
    const onPiece = piece("p2", { fate: "here", after: { piece: "p1" } });
    const two = [piece("p1"), onPiece];
    expect(waitHere(list(two), onPiece, undefined)).toEqual({ kind: "piece", title: "Piece p1" });
    expect(waitHere(list([piece("p1", { after }), onPiece]), onPiece, undefined)).toEqual({
      kind: "piece",
      title: "Piece p1",
    });
    expect(waitHere(list([piece("p1", { fate: "send", to }), onPiece]), onPiece, undefined)).toEqual({
      kind: "piece",
      title: "Piece p1",
    });
    expect(waitHere(list(two, { p1: "here" }), onPiece, undefined)).toBeNull();
    expect(waitHere(list(two, { p1: "skip" }), onPiece, undefined)).toBeNull();
    // a piece that is not on the list is nothing to wait for
    expect(
      waitHere(list([piece("p4", { after: { piece: "p9" } })]), piece("p4", { after: { piece: "p9" } }), open),
    ).toBeNull();
  });
});

describe("the words", () => {
  const four = [piece("p1"), piece("p2", { after }), piece("p3", { fate: "send", to }), piece("p4", { fate: "here" })];
  test("counts by what a yes does", () => {
    expect(handoffCounts(list(four))).toEqual({ worktrees: 1, queued: 1, sent: 1, here: 1, skipped: 0 });
    expect(handoffCounts(list(four, { p1: "skip", p2: "here" }))).toEqual({
      worktrees: 0,
      queued: 0,
      sent: 1,
      here: 2,
      skipped: 1,
    });
  });
  test("the byline under the plan card: what its yes starts, as fact", () => {
    expect(handoffLine(list(four), "a")).toBe(
      "Starts this plan here, 1 worktree now, 1 when toyon/b lands and 1 sent on.",
    );
    expect(handoffLine(list([piece("p1"), piece("p2"), piece("p3", { fate: "here" })], { p3: "skip" }), "a")).toBe(
      "Starts 2 worktrees now; 1 skipped.",
    );
    // a wait on this branch reads as this branch, and two waits on it as one count
    const self = { id: "a", branch: "toyon/a", title: "A" };
    expect(handoffLine(list([piece("p1", { after: self }), piece("p2", { after: self })]), "a")).toBe(
      "Starts 2 when this branch lands.",
    );
    expect(handoffLine(list([piece("p1", { after: { piece: "p2" } }), piece("p2", { after })]), "a")).toBe(
      "Starts 2 queued.",
    );
    expect(handoffLine(list([piece("p1", { fate: "here" })]), "a")).toBe("Starts this plan here.");
    expect(handoffLine(list([piece("p1")], { p1: "skip" }), "a")).toBe("Starts nothing; 1 skipped.");
  });
  test("the card's question: one piece by what the agent proposed, a list by its counts", () => {
    expect(handoffQuestion(list([piece("p1", { title: "Inbound comments" })]))).toBe(
      "Start a worktree for Inbound comments?",
    );
    expect(handoffQuestion(list([piece("p1", { title: "Later", after })]))).toBe("Queue a worktree for Later?");
    expect(handoffQuestion(list([piece("p1", { title: "Notes", fate: "send", to })]))).toBe("Send Notes to C?");
    expect(handoffQuestion(list([piece("p1", { title: "Notes", project })]))).toBe("Continue in acp?");
    expect(handoffQuestion(list([piece("p1", { title: "Builder", project: fresh })]))).toBe(
      "Start a new project, site-builder?",
    );
    // the rows carry the fates, so a press on the plan page does not move the question
    expect(handoffQuestion(list([piece("p1", { title: "Notes" })], { p1: "skip" }))).toBe(
      "Start a worktree for Notes?",
    );
    expect(handoffQuestion(list(four))).toBe("Start 1 worktree, queue 1, send 1, do 1 here?");
    expect(handoffQuestion(list([piece("p1"), piece("p2"), piece("p3", { fate: "here" })], { p3: "skip" }))).toBe(
      "Start 2 worktrees, skip 1?",
    );
  });
  test("the fate as a row's words, and as the sentence the open row states", () => {
    const p = piece("p1", { after });
    expect(fateWord(p, "worktree")).toBe("new worktree");
    expect(fateWord(piece("p1", { project }), "worktree")).toBe("new worktree in acp");
    expect(fateWord(piece("p1", { project: fresh }), "worktree")).toBe("new worktree in a new project, site-builder");
    expect(fateWord(p, "here")).toBe("here");
    expect(fateWord(p, "skip")).toBe("skip");
    expect(fateWord(piece("p1", { fate: "send", to }), "send")).toBe("sent to C");
    expect(fateSentence(p, "worktree", { kind: "branch", ...after })).toBe(
      "Starts as a new worktree, once toyon/b lands, with this text as its plan.",
    );
    expect(fateSentence(piece("p1", { project }), "worktree", null)).toBe(
      "Starts as a new worktree in acp, with this text as its plan.",
    );
    expect(fateSentence(piece("p1", { project: fresh }), "worktree", null)).toBe(
      "Makes the project site-builder in ~/Projects and starts as a new worktree there, with this text as its plan.",
    );
    expect(fateSentence(p, "here", null)).toBe("This worktree's agent does it.");
    // moved here, the piece still waits, and the line says for what
    expect(fateSentence(p, "here", { kind: "branch", ...after })).toBe(
      "This worktree's agent does it, once toyon/b lands.",
    );
    expect(fateSentence(p, "here", { kind: "piece", title: "Layer 1" })).toBe(
      "This worktree's agent does it, once Layer 1 lands.",
    );
    expect(fateSentence(piece("p1", { fate: "send", to }), "send", null)).toBe("Goes to C's agent as a message.");
    expect(fateSentence(p, "skip", null)).toBe("Skipped: nothing happens to it.");
  });
});

describe("oneRows", () => {
  test("the agent's proposal first, the alternative, then not now", () => {
    const l = list([piece("p1")]);
    expect(oneRows(l, l.pieces[0]!).map((r) => [r.fate, r.label])).toEqual([
      ["worktree", "start a worktree"],
      ["here", "do it here"],
      [null, "not now"],
    ]);
    const here = list([piece("p1", { fate: "here" })]);
    expect(oneRows(here, here.pieces[0]!).map((r) => r.fate)).toEqual(["here", "worktree", null]);
  });
  test("a wait queues the worktree and says what it waits for", () => {
    const l = list([piece("p1", { after: { piece: "p2" } }), piece("p2", { title: "Layer 1" })]);
    const rows = oneRows(l, l.pieces[0]!);
    expect(rows[0]).toEqual({
      fate: "worktree",
      label: "queue a worktree",
      description: "a copy of this project, with this text as its plan once Layer 1 lands",
    });
  });
  test("a piece that waits for a branch says so on the here row too, for as long as the wait holds", () => {
    const p = piece("p1", { after });
    const l = list([p]);
    const [worktree, here] = oneRows(l, p, "a", waitHere(l, p, { kind: "worktree" }));
    expect(worktree).toEqual({
      fate: "worktree",
      label: "queue a worktree",
      description: "a copy of this project, with this text as its plan once toyon/b lands",
    });
    expect(here).toEqual({
      fate: "here",
      label: "do it here",
      description: "this worktree's agent, once toyon/b lands",
    });
    // the branch landed since the list was proposed: done here, it starts after this turn
    expect(oneRows(l, p, "a", waitHere(l, p, { kind: "worktree", landed: true }))[1]!.description).toBe(
      "this worktree's agent, after its turn",
    );
  });
  test("a send piece is sent or not; one for another project goes there or not, never here", () => {
    const send = list([piece("p1", { fate: "send", to })]);
    expect(oneRows(send, send.pieces[0]!).map((r) => [r.fate, r.label])).toEqual([
      ["send", "send to C"],
      [null, "not now"],
    ]);
    const there = list([piece("p1", { project })]);
    expect(oneRows(there, there.pieces[0]!).map((r) => [r.fate, r.label])).toEqual([
      ["worktree", "start a worktree in acp"],
      [null, "not now"],
    ]);
  });
  test("a piece for a project that is not made yet says so on its row, with the folder it goes in", () => {
    const made = list([piece("p1", { project: fresh })]);
    expect(oneRows(made, made.pieces[0]!)).toEqual([
      {
        fate: "worktree",
        label: "start the project site-builder",
        description: "a new folder in ~/Projects, and a worktree of it with this text as its plan",
      },
      { fate: null, label: "not now" },
    ]);
  });
  test("the project a yes would make is said by name and place, for as long as its piece stands at a worktree", () => {
    const one = [piece("p1", { fate: "here" }), piece("p2", { project: fresh })];
    expect(makesLine(list([piece("p1"), piece("p2", { project })]))).toBe("");
    expect(makesLine(list(one))).toBe("Makes the project site-builder in ~/Projects. ");
    expect(makesLine(list([...one, piece("p3", { project: { name: "kit", parent: "~/Projects" } })]))).toBe(
      "Makes the projects site-builder and kit in ~/Projects. ",
    );
    expect(makesLine(list(one, { p2: "skip" }))).toBe("");
    // the plan card's byline carries it after what starts
    expect(handoffLine(list(one), "a")).toBe(
      "Starts this plan here and 1 worktree now. Makes the project site-builder in ~/Projects.",
    );
    expect(handoffLine(list(one, { p2: "skip" }), "a")).toBe("Starts this plan here; 1 skipped.");
  });
  test("where a worktree is, after its name: nothing here, the project's name, or that the project is new", () => {
    expect(inProject(piece("p1"))).toBe("");
    expect(inProject(piece("p1", { project }))).toBe(" in acp");
    expect(inProject(piece("p1", { project: fresh }), "site-builder")).toBe(" in the new project site-builder");
    // a piece that is not at hand is said by the outcome's project name alone
    expect(inProject(undefined, "acp")).toBe(" in acp");
    expect(inProject(undefined)).toBe("");
  });
});

describe("the note", () => {
  test("a letter typed on the card writes under not now", () => {
    const l = list([piece("p1")]);
    expect(notNowRow(oneRows(l, l.pieces[0]!))).toBe(2);
    expect(notNowRow(LIST_ROWS)).toBe(1);
    expect(notNowRow(LIST_ROWS.slice(0, 1))).toBeNull();
  });
  test("the field says who reads the words and with which answer they go", () => {
    const l = list([piece("p1")]);
    const [worktree, here, notNow] = oneRows(l, l.pieces[0]!);
    expect(notePlaceholder(worktree!, true)).toBe("a note for the agent there, sent with it");
    expect(notePlaceholder(here!, true)).toBe("a note for this worktree's agent, sent with it");
    expect(notePlaceholder(notNow!, true)).toBe("what to change, sent with your not now");
    expect(notePlaceholder(LIST_ROWS[0]!, false)).toBe("a note for every agent this hands to, sent with go");
    expect(notePlaceholder(LIST_ROWS[1]!, false)).toBe("what to change, sent with your not now");
  });
});

describe("listPage", () => {
  test("a list with a file of its own and no plan card sits on the page Toyon wrote", () => {
    expect(listPage(list([], {}, { plan: ".toyon/plans/1.md" }))).toBe(true);
    expect(listPage(list([], {}, { held: true, plan: ".toyon/plans/1.md" }))).toBe(true);
    expect(listPage(list([], {}, { held: true, state: "held" }))).toBe(false);
    expect(listPage(list([], {}, { held: true, plan: ".toyon/plans/2.md", companion: "k1" }))).toBe(false);
  });
});

describe("handoffPage", () => {
  test("the file the list a call handed over sits on: the first list after the call, once it has one", () => {
    const call = { kind: "tool" as const, id: "t1", name: "handoff", input: {}, done: true };
    const older = list([], {}, { id: "l0", state: "done", plan: ".toyon/plans/0.md" });
    const shown = list([], {}, { id: "l1", plan: ".toyon/plans/1.md" });
    expect(handoffPage([older, call, shown], "t1")).toBe(".toyon/plans/1.md");
    expect(handoffPage([older, call, list([], {}, { id: "l2", state: "held" })], "t1")).toBeUndefined();
    expect(handoffPage([older, call], "t1")).toBeUndefined();
    expect(handoffPage([older, call, shown], "t9")).toBeUndefined();
  });
});

describe("openHandoff", () => {
  test("the newest list not sent back, in any state the plan should draw", () => {
    const declined = list([], {}, { id: "l0", state: "declined" });
    const done = list([], {}, { id: "l1", state: "done" });
    expect(openHandoff([declined, done])?.id).toBe("l1");
    expect(openHandoff([done, declined])?.id).toBe("l1");
    expect(openHandoff([declined])).toBeNull();
    expect(openHandoff([list([], {}, { state: "held" })])?.state).toBe("held");
  });
});

describe("handoffOn", () => {
  test("the list by the file it sits on: an older list keeps its page once a newer one is proposed", () => {
    const first = list([], {}, { id: "l1", state: "done", plan: ".toyon/plans/1.md" });
    const second = list([], {}, { id: "l2", state: "proposed", plan: ".toyon/plans/2.md" });
    expect(handoffOn([first, second], ".toyon/plans/1.md", undefined)?.id).toBe("l1");
    expect(handoffOn([first, second], ".toyon/plans/2.md", undefined)?.id).toBe("l2");
    expect(handoffOn([first, second], ".toyon/plans/3.md", undefined)).toBeNull();
    // a held list with no file yet sits on the worktree's own plan; a sent-back one is nobody's
    const held = list([], {}, { id: "l3", state: "held" });
    expect(handoffOn([first, held], ".toyon/plans/plan.md", ".toyon/plans/plan.md")?.id).toBe("l3");
    expect(handoffOn([first, held], ".toyon/plans/plan.md", undefined)).toBeNull();
    const back = list([], {}, { id: "l4", state: "declined", plan: ".toyon/plans/4.md" });
    expect(handoffOn([back], ".toyon/plans/4.md", undefined)).toBeNull();
  });
});

describe("startingPieces", () => {
  test("the worktrees go makes now, by name, each with its row once the daemon reports it", () => {
    const now = piece("p1");
    const here = piece("p2", { fate: "here" });
    const queued = piece("p3", { after: { id: "b", branch: "toyon/b", title: "B" } });
    const sent = piece("p4", { fate: "send", to });
    const moved = piece("p5", { fate: "here" });
    const going = list([now, here, queued, sent, moved], { p5: "worktree" }, { state: "going" });
    expect(startingPieces(going)).toEqual([
      { pieceId: "p1", title: "Piece p1" },
      { pieceId: "p5", title: "Piece p5" },
    ]);
    // the row it became, under the title the namer gave it; a queued piece whose wait had landed
    // is made now too and joins as its outcome comes
    const partly = {
      ...going,
      outcomes: [
        { pieceId: "p1", fate: "worktree" as const, worktreeId: "g", title: "Rail fixes" },
        { pieceId: "p3", fate: "worktree" as const, worktreeId: "h", title: "B work", repoName: "acp" },
      ],
    };
    expect(startingPieces(partly)).toEqual([
      { pieceId: "p1", title: "Rail fixes", worktreeId: "g" },
      { pieceId: "p3", title: "B work", worktreeId: "h", repoName: "acp" },
      { pieceId: "p5", title: "Piece p5" },
    ]);
  });
});

describe("the row's word", () => {
  const made = { pieceId: "p1", fate: "worktree" as const, worktreeId: "w1", title: "Piece p1" };
  const sentTo = { pieceId: "p2", fate: "send" as const, worktreeId: "c", title: "C" };
  const kept = { pieceId: "p3", fate: "here" as const };
  const pieces = [piece("p1"), piece("p2", { fate: "send", to }), piece("p3", { fate: "here" })];
  const done = (outcomes: HandoffItem["outcomes"]) => list(pieces, {}, { state: "done", outcomes });

  const waits = { pieceId: "p1", fate: "worktree" as const, after: "toyon/b" };
  const lost = { pieceId: "p2", fate: "send" as const, error: '"C" is no longer open' };

  test("the most that became of any piece: a worktree started, one queued, a piece sent", () => {
    expect(handoffWord(done([made]))).toBe("started");
    expect(handoffWord(done([made, sentTo, kept]))).toBe("started");
    expect(handoffWord(done([made, { ...waits, pieceId: "p4" }]))).toBe("started");
    expect(handoffWord(done([waits]))).toBe("queued");
    expect(handoffWord(done([waits, sentTo, kept]))).toBe("queued");
    expect(handoffWord(done([sentTo]))).toBe("sent");
    // a piece kept here is this plan starting here: it moves no other word, and is one alone
    expect(handoffWord(done([sentTo, kept]))).toBe("sent");
    expect(handoffWord(done([kept]))).toBe("started");
    expect(handoffWord(done([]))).toBe("started");
  });

  test("a piece that failed went nowhere; when every piece did, the word is what the list was for", () => {
    const unmade = { pieceId: "p1", fate: "worktree" as const, error: "no room" };
    expect(handoffWord(done([unmade, sentTo]))).toBe("sent");
    expect(handoffWord(done([lost, kept]))).toBe("started");
    expect(handoffWord(done([lost]))).toBe("sent");
    expect(handoffWord(done([unmade, lost]))).toBe("started");
  });

  test("a stored list with no pieces is worded by its outcomes alone", () => {
    const torn = list([], {}, { state: "done", outcomes: [sentTo] });
    expect(handoffWord(torn)).toBe("sent");
    expect(sentPieces(torn)).toEqual([{ pieceId: "p2", title: "p2", worktreeId: "c", to: "C" }]);
  });

  test("while go acts the word is read off the fates, the person's press over the agent's", () => {
    const only = [piece("p2", { fate: "send", to }), piece("p3", { fate: "here" })];
    expect(handoffWord(list(only, {}, { state: "going" }))).toBe("sent");
    expect(handoffWord(list(pieces, {}, { state: "going" }))).toBe("started");
    expect(handoffWord(list(pieces, { p1: "skip" }, { state: "going" }))).toBe("sent");
    expect(handoffWord(list(only, { p3: "worktree" }, { state: "going" }))).toBe("started");
    const behind = [piece("p1", { after }), piece("p2", { fate: "send", to })];
    expect(handoffWord(list(behind, {}, { state: "going" }))).toBe("queued");
  });

  test("sentPieces: the piece by its title and where it went; a failed send is not one", () => {
    const failed = { pieceId: "p4", fate: "send" as const, error: '"C" is no longer open' };
    const there = { ...sentTo, repoName: "acp" };
    expect(sentPieces(done([made, there, kept, failed]))).toEqual([
      { pieceId: "p2", title: "Piece p2", worktreeId: "c", to: "C", repoName: "acp" },
    ]);
  });

  test("sentPieces while go acts: a piece not reached yet is named from where the agent aimed it", () => {
    const first = piece("p1", { fate: "send", to });
    const second = piece("p2", { fate: "send", to: after, project });
    const skipped = piece("p3", { fate: "send", to });
    const going = list([first, second, skipped], { p3: "skip" }, { state: "going" });
    expect(sentPieces(going)).toEqual([
      { pieceId: "p1", title: "Piece p1", worktreeId: "c", to: "C" },
      { pieceId: "p2", title: "Piece p2", worktreeId: "b", to: "B", repoName: "acp" },
    ]);
    // the outcome stands over the list once it comes: the title the row has now, or the failure
    const reached = { ...going, outcomes: [{ pieceId: "p1", fate: "send" as const, error: "gone" }] };
    expect(sentPieces(reached)).toEqual([
      { pieceId: "p2", title: "Piece p2", worktreeId: "b", to: "B", repoName: "acp" },
    ]);
    // nothing is named ahead of time once the list is done
    expect(sentPieces({ ...going, state: "done" })).toEqual([]);
  });
});

describe("the strip", () => {
  const now = piece("p1");
  const queued = piece("p2", { after });
  const here = piece("p3", { fate: "here", after: { piece: "p1" } });
  const sent = piece("p4", { fate: "send", to: after });
  const outcomes: HandoffItem["outcomes"] = [
    { pieceId: "p1", fate: "worktree", worktreeId: "w1", title: "Piece p1" },
    { pieceId: "p2", fate: "worktree", after: "toyon/b" },
    { pieceId: "p3", fate: "here" },
    { pieceId: "p4", fate: "send", worktreeId: "b", title: "B" },
  ];

  test("bylineShown: a line under the title only when it says what the tab does not", () => {
    const deciding = list([now, queued, here, sent]);
    // before go the line holds the other fates to press
    for (const p of deciding.pieces) expect(bylineShown(deciding, p, false)).toBe(true);
    const done = list(
      [now, queued, here, sent, piece("p5", { fate: "here" })],
      { p5: "here" },
      {
        state: "done",
        outcomes: [...outcomes, { pieceId: "p5", fate: "here" }],
      },
    );
    const shown = (id: string) => bylineShown(done, done.pieces.find((p) => p.id === id)!, false);
    // a row to open, a wait, a wait of its own: said in the line
    expect(shown("p1")).toBe(true);
    expect(shown("p2")).toBe(true);
    expect(shown("p3")).toBe(true);
    expect(shown("p4")).toBe(true);
    // kept here with nothing to wait for: the tab already says "here"
    expect(shown("p5")).toBe(false);
    const skipped = list([now], { p1: "skip" }, { state: "done", outcomes: [{ pieceId: "p1", fate: "skip" }] });
    expect(bylineShown(skipped, now, false)).toBe(false);
    expect(bylineShown(list([now], {}, { state: "going" }), now, false)).toBe(false);
    // alone there is no tab, so the line is the only place the fate is said
    expect(bylineShown(skipped, now, true)).toBe(true);
  });

  test("pieceOrder: the origin's own first, then worktrees now, then queued, then sent; the agent's order within", () => {
    expect(pieceOrder(list([queued, sent, now, here])).map((p) => p.id)).toEqual(["p3", "p1", "p2", "p4"]);
    // fixed from what the agent proposed: a press on a fate moves no tab
    expect(pieceOrder(list([queued, now], { p2: "here" })).map((p) => p.id)).toEqual(["p1", "p2"]);
  });

  test("pieceMark: the fate as a word while the list is the person's, what became of it after", () => {
    const l = list([now, queued, here, sent], { p1: "skip" });
    expect(l.pieces.map((p) => pieceMark(l, p))).toEqual([
      { word: "skip" },
      { word: "queued" },
      // the origin's own piece names what it waits for
      { word: "after Piece p1" },
      { word: "sent" },
    ]);
    const done = list([now, queued, here, sent], {}, { state: "done", outcomes });
    expect(done.pieces.map((p) => pieceMark(done, p))).toEqual([
      { worktreeId: "w1", title: "Piece p1" },
      { word: "queued" },
      { word: "after Piece p1" },
      { worktreeId: "b", title: "B" },
    ]);
    // a here piece with nothing to wait for is plain "here"
    const own = piece("p5", { fate: "here" });
    expect(pieceMark(list([own]), own)).toEqual({ word: "here" });
    expect(pieceMark(list([now], {}, { state: "going" }), now)).toEqual({ word: "starting" });
    const failed = list(
      [now],
      {},
      { state: "done", outcomes: [{ pieceId: "p1", fate: "worktree", error: "no port" }] },
    );
    expect(pieceMark(failed, now)).toEqual({ word: "failed" });
  });

  test("defaultTab: the plan when the page has one; else the first tab, or the origin's own once answered", () => {
    expect(defaultTab(list([queued, now]), true)).toBe("plan");
    expect(defaultTab(list([queued, now]), false)).toBe("p1");
    expect(defaultTab(list([queued, now], { p2: "here" }), false)).toBe("p1");
    expect(defaultTab(list([queued, now], { p2: "here" }, { state: "done", outcomes }), false)).toBe("p2");
    expect(defaultTab(list([], {}), false)).toBe("plan");
  });

  test("pieceStanding: what became of a piece; a queued one by its wait, until its turn came", () => {
    const l = list([queued], {}, { state: "done", outcomes });
    expect(pieceStanding(l, queued)).toEqual({ kind: "queued", after: { kind: "branch", ...after }, said: "toyon/b" });
    const made = list(
      [queued],
      {},
      { state: "done", outcomes, later: [{ pieceId: "p2", worktreeId: "w2", title: "Piece p2" }] },
    );
    expect(pieceStanding(made, queued)).toEqual({ kind: "worktree", worktreeId: "w2", title: "Piece p2" });
    const dropped = list(
      [queued],
      {},
      { state: "done", outcomes, later: [{ pieceId: "p2", reason: "its branch is gone" }] },
    );
    expect(pieceStanding(dropped, queued)).toEqual({ kind: "dropped", reason: "its branch is gone" });
    expect(pieceStanding(list([sent], {}, { state: "done", outcomes }), sent)).toEqual({
      kind: "sent",
      worktreeId: "b",
      title: "B",
    });
  });

  test("hereWaits: the siblings the origin's own piece waits for, once the list is answered", () => {
    const own = piece("p5", { fate: "here", after });
    const l = list(
      [now, queued, here, sent, own],
      {},
      { state: "done", outcomes: [...outcomes, { pieceId: "p5", fate: "here" }] },
    );
    expect(hereWaits(l)).toEqual([
      { id: "w1", title: "Piece p1" },
      { id: "b", title: "B" },
    ]);
    // nothing before go
    expect(hereWaits(list(l.pieces))).toEqual([]);
    // a wait on a piece that was queued, not made, is nothing to point at yet
    const l2 = list([queued, piece("p3", { fate: "here", after: { piece: "p2" } })], {}, { state: "done", outcomes });
    expect(hereWaits(l2)).toEqual([]);
    // a piece the person moved away from here waits for nothing
    expect(hereWaits(list([now, here], { p3: "skip" }, { state: "done", outcomes }))).toEqual([]);
    // a wait for this worktree's own landing is no other row to point at
    expect(hereWaits(l, "b")).toEqual([{ id: "w1", title: "Piece p1" }]);
  });

  test("a part that waits for this worktree's own landing says so, and the record says which are left", () => {
    const part = piece("p2", { fate: "here", after: { id: "a", branch: "toyon/a", title: "A" } });
    expect(waitsOnSelf(part, "a")).toBe(true);
    // another worktree's branch, a piece of the list, no wait, or no worktree to be in
    expect(waitsOnSelf(part, "b")).toBe(false);
    expect(waitsOnSelf(piece("p2", { fate: "here", after: { piece: "p1" } }), "a")).toBe(false);
    expect(waitsOnSelf(piece("p2", { fate: "here" }), "a")).toBe(false);
    expect(waitsOnSelf(part, undefined)).toBe(false);
    // its own landing is always the next one, whatever it landed before
    expect(fateSentence(part, "here", waitHere(list([part]), part, { kind: "worktree", landed: true }), true)).toBe(
      "This worktree's agent does it, once this lands.",
    );
    const l = list([part]);
    expect(oneRows(l, part, "a")[0]).toEqual({
      fate: "here",
      label: "do it here",
      description: "this worktree's agent, once this lands",
    });
    expect(oneRows(l, part, "b")[0]!.description).toBe("this worktree's agent, after its turn");
    // the line of parts is the record's, in the order they start; a wait on a sibling is not one
    const watches = [
      { id: "b", as: "await" as const, pieces: ["Mine"] },
      { id: "a", as: "await" as const, pieces: ["Part 2", "Part 3"] },
    ];
    expect(ownParts({ id: "a", watches })).toEqual(["Part 2", "Part 3"]);
    expect(ownParts({ id: "c", watches })).toEqual([]);
    expect(ownParts({ id: "a" })).toEqual([]);
  });
});

describe("fatesFor with the list", () => {
  test("a piece that waits for one later on the list is done here or skipped, never made", () => {
    const first = piece("p1", { fate: "here", after: { piece: "p2" } });
    const second = piece("p2");
    expect(fatesFor(first, [first, second])).toEqual(["here", "skip"]);
    expect(fatesFor(second, [first, second])).toEqual(["here", "worktree", "skip"]);
    // one that waits for an earlier piece keeps every fate
    const third = piece("p3", { after: { piece: "p1" } });
    expect(fatesFor(third, [first, second, third])).toEqual(["here", "worktree", "skip"]);
  });
});
