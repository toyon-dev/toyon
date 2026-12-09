import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentEvent, PieceOutcome, RepoInfo } from "@toyon/shared";
import type { FakeAgent } from "../../test/helpers/fakes.ts";
import { sh } from "../../test/helpers/tmp-repo.ts";
import { planReader, registered, settle, until, useWorld, w } from "../../test/helpers/world.ts";
import { excludePlans, listDoc, writePlanDocNow } from "../agent/planDoc.ts";
import { UserError } from "../core/errors.ts";
import { StateStore } from "../core/state.ts";
import { GIT } from "../git/exec.ts";
import { type HandoffDeps, HandoffService, PIECES_MAX, type RawPiece, sectionText } from "./handoff.ts";

// A plan's pieces across worktrees: the tool's answers to the agent, the list's state on the
// origin's transcript, what go makes, queues and sends, and the word back when a sibling lands.

useWorld();

type Proposed = Extract<AgentEvent, { type: "handoff-proposed" }>;
const agentOf = (id: string) => w.runtime.agentFor(id) as FakeAgent;
const recorded = (id: string, type: AgentEvent["type"]) => agentOf(id).recorded.filter((e) => e.type === type);
const lastProposal = (id: string) => agentOf(id).recorded.findLast((e) => e.type === "handoff-proposed") as Proposed;
const outcomesOf = (id: string) =>
  (agentOf(id).recorded.findLast((e) => e.type === "handoff") as Extract<AgentEvent, { type: "handoff" }>).outcomes;
const madeTitled = (title: string) => w.state.worktrees.find((x) => x.kind === "worktree" && x.title === title);

/** other projects made for a test, taken down with it */
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** a second project open beside the world's own, under a name of the test's choosing (the
 * world's is `repo`, which is a checkout's directory name like any other) */
async function otherProject(name: string): Promise<RepoInfo> {
  const root = mkdtempSync(join(tmpdir(), "toyon-pieces-"));
  made.push(root);
  const dir = join(root, name);
  sh(root, GIT, "init", "-q", "-b", "main", dir);
  sh(dir, GIT, "config", "user.email", "t@t");
  sh(dir, GIT, "config", "user.name", "t");
  sh(dir, GIT, "config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "README.md"), `${name}\n`);
  sh(dir, GIT, "add", "-A");
  sh(dir, GIT, "commit", "-q", "-m", "init");
  const repo = await w.repos.register(dir);
  repo.needsSetup = false;
  repo.config = { run: { web: "true" } };
  w.state.save();
  return repo;
}

/** a commit on the worktree and its landing, through the service, as a person's land goes */
async function land(id: string, file: string) {
  const wt = w.state.worktree(id)!;
  writeFileSync(join(wt.path, file), "x\n");
  expect((await w.worktrees.commit(id, `add ${file}`)).ok).toBe(true);
  expect((await w.worktrees.land(id)).result.ok).toBe(true);
}

const HELD =
  "Handed to the person; the list shows beside your plan and they decide where each piece goes. Ask for plan approval now.";
const SHOWN = "Handed to the person as a card; they decide. Finish your turn.";
const SHOWN_AWAY =
  "Handed to the person as a card; they decide, and none of it is yours unless Toyon says they kept it here. Do not wait for their answer: go on with the work you already have that does not depend on it, and finish your turn when that is done.";
const SHOWN_HERE =
  "Handed to the person as a card. This worktree holds no work yet, so the card leads with doing it here; they decide. Finish your turn.";

const piece = (over: Partial<RawPiece> = {}): RawPiece => ({
  title: "Rail fixes",
  plan: "Fix the rail.",
  where: "worktree",
  ...over,
});
const call = (id: string, ...pieces: RawPiece[]) => w.handoff.call(id, { pieces });

/** an image on the origin's chat: in the store, and named on a message the way the prompt
 * captions it, so a piece can ask for "Image 1" */
async function imageOn(worktreeId: string) {
  const uploads = w.attachments.uploads;
  const input = {
    kind: "image" as const,
    name: "shot.png",
    mimeType: "image/png" as const,
    upload: (await uploads.put("image", "image/png", [Buffer.from("png!")])).upload,
    bytes: 4,
    width: 4,
    height: 3,
  };
  const stored = await w.attachments.put(worktreeId, 1, input);
  agentOf(worktreeId).note({ type: "user-message", text: "see this", attachments: [stored.ref], ts: 1 });
}

describe("the tool", () => {
  test("lists the project's open worktrees by branch and title, and refuses a bad shape in words", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    const b = await w.worktrees.create(repoId, "task", { title: "Composer" });
    const tool = w.handoff.tool(a.id);
    expect(tool.name).toBe("handoff");
    expect(tool.description).toContain(`${b.branch}, "Composer"`);
    expect(tool.description).not.toContain('"Rail"');
    expect(tool.inputSchema).toMatchObject({ required: ["pieces"], additionalProperties: false });
    for (const bad of [{}, { pieces: [] }, { pieces: [{ title: 1, plan: "b", where: "here" }] }, { pieces: "x" }]) {
      expect(await w.handoff.call(a.id, bad)).toMatchObject({
        text: expect.stringContaining("handoff takes"),
        isError: true,
      });
    }
    expect(recorded(a.id, "handoff-proposed")).toHaveLength(0);
  });

  test("each piece is checked: caps, a blank plan, where and after and to agree, names resolve", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    await w.worktrees.create(repoId, "task", { title: "Composer" });
    await w.worktrees.create(repoId, "task", { title: "Composer notes" });
    const refusal = async (p: RawPiece, said: string) =>
      expect(await call(a.id, p)).toMatchObject({ text: expect.stringContaining(said), isError: true });
    await refusal(piece({ plan: "   " }), "has no plan");
    await refusal(piece({ title: " " }), "has no title");
    await refusal(piece({ plan: "x".repeat(20_001) }), "over 20000 characters");

    await refusal(piece({ where: "here", after: "Rail fixes" }), '"Rail fixes" is this piece itself');
    // the origin's own work waits for a worktree or for its own landing, never for its own other
    // pieces or in a circle; the refusal says how a part that follows another is written
    expect(
      await call(
        a.id,
        piece({ title: "Mine", plan: "Do it.", where: "here", after: "Theirs" }),
        piece({ title: "Theirs", plan: "Do that.", where: "here" }),
      ),
    ).toMatchObject({
      text: 'Piece 1 ("Mine") waits for "Theirs", which is `here` too. A part that follows another in this worktree waits for "this": Toyon starts one part per landing, in list order.',
      isError: true,
    });
    expect(
      await call(
        a.id,
        piece({ title: "Mine", plan: "Do it.", where: "here", after: "Rail fixes" }),
        piece({ after: "this" }),
      ),
    ).toMatchObject({
      text: expect.stringContaining('waits for "Rail fixes", which waits for this branch'),
      isError: true,
    });
    expect(
      await call(
        a.id,
        piece({ title: "Mine", plan: "Do it.", where: "here", after: "Rail fixes" }),
        piece({ after: "Mine" }),
      ),
    ).toMatchObject({ text: expect.stringContaining("a cycle"), isError: true });
    await refusal(piece({ where: "send", to: "Composer", after: "this" }), "a `send` piece does not take");
    await refusal(piece({ where: "here", to: "Composer" }), "only a `send` piece takes");
    await refusal(piece({ where: "send" }), "names no worktree in `to`");
    await refusal(piece({ where: "send", to: "nope" }), 'no open worktree of this project is called "nope"');
    await refusal(piece({ after: "compo" }), "names more than one worktree");
    await refusal(piece({ attachments: ["Image 7"] }), 'no attachment "Image 7"');
    await refusal(piece({ attachments: Array(11).fill("Image 1") }), "more than 10 attachments");
    const many = Array.from({ length: PIECES_MAX + 1 }, () => piece({ where: "here" }));
    expect(await w.handoff.call(a.id, { pieces: many })).toMatchObject({
      text: expect.stringContaining(`At most ${PIECES_MAX} pieces`),
      isError: true,
    });
    expect(recorded(a.id, "handoff-proposed")).toHaveLength(0);
  });

  test("a title over the shape is cut to it and marked provisional, and the worktree is named from the plan", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    // a sibling piece names the first by the title the agent gave, which is the one it knows
    const r = await call(
      a.id,
      piece({ title: "ACP pins to current", plan: "Bump the pins." }),
      piece({ title: "fix the form on save", plan: "Save it.", after: "ACP pins to current" }),
      piece({ title: "t".repeat(21), plan: "Long one.", where: "here" }),
    );
    expect(r).toEqual({
      text:
        'Piece 1 shows as "ACP pins to" until its worktree is named (its title runs to 4 words); ' +
        'piece 2 shows as "Fix the form" until its worktree is named (its title runs to 5 words); ' +
        `piece 3 shows as "T${"t".repeat(19)}" until its worktree is named (its title runs to 21 characters). ` +
        "Handed to the person as a card; they decide. Finish your turn.",
    });
    expect(w.naming.calls).toBe(0);
    const list = lastProposal(a.id);
    expect(list.pieces.map((p) => [p.title, p.provisional])).toEqual([
      ["ACP pins to", true],
      ["Fix the form", true],
      [`T${"t".repeat(19)}`, true],
    ]);
    expect(list.pieces[1]?.after).toEqual({ piece: "p1" });
    expect(readFileSync(join(a.path, list.plan!), "utf8")).toContain("# ACP pins to");
    // made on go: born with the cut title, no birth name, and the namer asked with the title
    // first and the plan behind it; the second piece waits for the first, so it is queued with
    // the mark and not yet named
    w.naming.reply = "Pin bump";
    await w.handoff.answer(a.id, list.id, true);
    await until(() => madeTitled("Pin bump") !== undefined);
    expect(w.naming.calls).toBe(1);
    expect(w.naming.task).toBe("ACP pins to\n\nBump the pins.");
    expect(w.state.worktree(a.id)!.queued!.map((q) => [q.title, q.provisional])).toEqual([["Fix the form", true]]);
  });

  test("held beside the plan in plan mode; Toyon's own card otherwise, with the briefs written as the plan file", async () => {
    const repoId = await registered();
    const planning = await w.worktrees.create(repoId, "task", { title: "Rail", mode: "plan" });
    const other = await w.worktrees.create(repoId, "task", { title: "Composer" });
    // the origin's own piece may wait for any other piece of the list, a later one included: it
    // is not made in order, only shown as waiting
    expect(
      await call(planning.id, piece({ title: "Here", plan: "Mine.", where: "here", after: "Rail fixes" }), piece()),
    ).toEqual({
      text: HELD,
    });
    const held = lastProposal(planning.id);
    expect(held).toMatchObject({ held: true, mode: "plan" });
    expect(held.plan).toBeUndefined();
    expect(held.pieces.map((p) => [p.id, p.title, p.fate])).toEqual([
      ["p1", "Here", "here"],
      ["p2", "Rail fixes", "worktree"],
    ]);
    expect(held.pieces[0]!.after).toEqual({ piece: "p2" });
    // and cannot be moved to a worktree: go acts in list order and would make it before its wait
    expect(() => w.handoff.fate(planning.id, held.id, "p1", "worktree")).toThrow(
      "waits for one later on the list, so it is done here or skipped",
    );
    w.handoff.fate(planning.id, held.id, "p1", "skip");
    expect(w.state.worktree(planning.id)?.plan).toBeUndefined();

    expect(
      await call(
        other.id,
        piece({ after: "this" }),
        piece({ title: "Mine", plan: "Do it.", where: "here", after: planning.branch }),
      ),
    ).toEqual({
      text: SHOWN,
    });
    const shown = lastProposal(other.id);
    expect(shown.held).toBeUndefined();
    expect(shown.plan).toMatch(/^\.toyon\/plans\/\d+\.md$/);
    expect(readFileSync(join(other.path, shown.plan!), "utf8")).toBe(
      "# Worktrees\n\n## Rail fixes\n\nFix the rail.\n\n## Mine\n\nDo it.\n",
    );
    // the briefs file is the list's, named on the event; the record's plan stays the agent's plan
    expect(w.state.worktree(other.id)?.plan).toBeUndefined();
    // "this" is the origin itself, and a sibling is named by its branch or title in any case
    expect(shown.pieces[0]!.after).toEqual({ id: other.id, branch: other.branch, title: "Composer" });
    // the origin's own work waits for a sibling's branch: the wait rides on the piece, for the
    // line under the box
    expect(shown.pieces[1]!.after).toEqual({ id: planning.id, branch: planning.branch, title: "Rail" });
    await w.handoff.answer(other.id, shown.id, false);
    expect(await call(other.id, piece({ where: "send", to: "rail" }))).toEqual({ text: SHOWN_AWAY });
    expect(lastProposal(other.id).pieces[0]!.to).toEqual({ id: planning.id, branch: planning.branch, title: "Rail" });
  });

  test("one open list per chat, and three proposals a turn", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task");
    agentOf(a.id).note({ type: "turn-start", ts: 1 });
    expect(await call(a.id, piece())).toEqual({ text: SHOWN_AWAY });
    expect(await call(a.id, piece())).toEqual({
      text: "A pieces list is already waiting for the person on this chat; finish your turn.",
      isError: true,
    });
    await w.handoff.answer(a.id, lastProposal(a.id).id, false);
    expect(await call(a.id, piece())).toEqual({ text: SHOWN_AWAY });
    await w.handoff.answer(a.id, lastProposal(a.id).id, false);
    expect(await call(a.id, piece())).toEqual({ text: SHOWN_AWAY });
    await w.handoff.answer(a.id, lastProposal(a.id).id, false);
    expect(await call(a.id, piece())).toEqual({
      text: "3 proposals were made this turn already; finish your turn and let the person answer.",
      isError: true,
    });
    expect(recorded(a.id, "handoff-declined")).toHaveLength(3);
  });

  test("a list held for a plan card does not spend the turn's proposals", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { mode: "plan" });
    agentOf(a.id).note({ type: "turn-start", ts: 1 });
    // a plan redrafted around the person's answers hands its list over again each round, and a
    // held list gives way to the next one: none of them is a card the person has to answer
    for (let round = 0; round < 5; round++) expect(await call(a.id, piece())).toEqual({ text: HELD });
    expect(recorded(a.id, "handoff-declined")).toHaveLength(4);
    // one that went back with its plan is the same: the next draft still takes a list
    await w.handoff.answer(a.id, lastProposal(a.id).id, false);
    expect(await call(a.id, piece())).toEqual({ text: HELD });
  });

  test("the briefs file a shown list sits on is written where nothing can be awaited, and a blank after is refused", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { mode: "plan" });
    // the session's path when a held list is shown: the briefs written in the same tick, the
    // record's plan untouched, so the card's section has its page and the composer keeps the plan
    const plan = writePlanDocNow(a.path, listDoc([{ title: "Rail fixes", plan: "Fix the rail." }]));
    expect(plan).toMatch(/^\.toyon\/plans\/\d+\.md$/);
    expect(readFileSync(join(a.path, plan!), "utf8")).toBe("# Worktrees\n\n## Rail fixes\n\nFix the rail.\n");
    expect(w.state.worktree(a.id)?.plan).toBeUndefined();
    // a blank `after` is not "wait for whichever sibling is open"
    expect(await call(a.id, piece({ after: " " }))).toEqual({
      text: 'Piece 1 ("Rail fixes") has a blank `after`; name what it waits for, or leave it out.',
      isError: true,
    });
  });

  test("a title is a row's name beside the namer's, so it takes the same case", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    expect(await call(a.id, piece({ title: "wire bytes" }))).toEqual({ text: SHOWN_AWAY });
    expect(lastProposal(a.id).pieces[0]!.title).toBe("Wire bytes");
  });

  test("the agent's one offer from a worktree that holds nothing opens on here; any work, a project, a target, a wait or a list keeps it a worktree", async () => {
    const repoId = await registered();
    const acp = await otherProject("claude-agent-acp");
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    const b = await w.worktrees.create(repoId, "task", { title: "Composer" });
    // each ask is its own turn, so the turn's allowance is not what refuses one
    const decline = async () => {
      await w.handoff.answer(a.id, lastProposal(a.id).id, false);
      agentOf(a.id).note({ type: "turn-start", ts: Date.now() });
    };
    const fateOf = () => lastProposal(a.id).pieces.map((p) => p.fate);
    // the numbers are the rail's last read: a tree never read is not known to be empty
    expect(w.worktrees.tree.counts(a.id)).toBeUndefined();
    expect(await call(a.id, piece())).toEqual({ text: SHOWN_AWAY });
    expect(fateOf()).toEqual(["worktree"]);
    await decline();
    // the shown list's briefs file is excluded without the tool waiting on it; a tree read that
    // beats the exclude, as on a slow runner, would count that file as work
    await excludePlans(a.path);
    await w.worktrees.tree.refresh(a.id);
    expect(w.worktrees.tree.counts(a.id)).toMatchObject({ dirty: 0, ahead: 0 });
    expect(await call(a.id, piece())).toEqual({ text: SHOWN_HERE });
    expect(fateOf()).toEqual(["here"]);
    await decline();
    // the piece has no here: another project, an open worktree, or a branch to wait for
    for (const p of [piece({ project: acp.path }), piece({ where: "send", to: b.branch }), piece({ after: "this" })]) {
      expect(await call(a.id, p)).toEqual({ text: SHOWN_AWAY });
      expect(fateOf()).toEqual([p.where]);
      await decline();
    }
    // a list is the agent's split of its own work, not an offer
    expect(await call(a.id, piece(), piece({ title: "Notes", plan: "Notes." }))).toEqual({ text: SHOWN_AWAY });
    expect(fateOf()).toEqual(["worktree", "worktree"]);
    await decline();
    // the person's own verb asks for a worktree and gets one
    agentOf(a.id).mcpTools = false;
    await w.handoff.ask(a.id, repoId, "fix the rail badge");
    expect(fateOf()).toEqual(["worktree"]);
    await decline();
    // a tree with work on it, uncommitted or committed, is the branch's: the sibling is right
    writeFileSync(join(a.path, "rail.txt"), "x\n");
    await w.worktrees.tree.refresh(a.id);
    expect(await call(a.id, piece())).toEqual({ text: SHOWN_AWAY });
    expect(fateOf()).toEqual(["worktree"]);
    await decline();
    expect((await w.worktrees.commit(a.id, "add rail")).ok).toBe(true);
    await w.worktrees.tree.refresh(a.id);
    expect(w.worktrees.tree.counts(a.id)).toMatchObject({ dirty: 0, ahead: 1 });
    expect(await call(a.id, piece())).toEqual({ text: SHOWN_AWAY });
    expect(fateOf()).toEqual(["worktree"]);
    // in plan mode the list rides the plan card and is not an offer, empty tree or not
    const planning = await w.worktrees.create(repoId, "task", { title: "Later", mode: "plan" });
    await w.worktrees.tree.refresh(planning.id);
    expect(await call(planning.id, piece())).toEqual({ text: HELD });
    expect(lastProposal(planning.id).pieces[0]!.fate).toBe("worktree");
  });

  test("the person's own list in plan mode is a card at once: no plan card of theirs is coming", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { mode: "plan" });
    agentOf(a.id).mcpTools = false;
    await w.handoff.ask(a.id, repoId, "move the rail");
    const shown = lastProposal(a.id);
    expect(shown.held).toBeUndefined();
    expect(shown.plan).toMatch(/^\.toyon\/plans\/\d+\.md$/);
  });
});

describe("fates", () => {
  test("a press is recorded, and what a piece can become follows what it was proposed as", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    const b = await w.worktrees.create(repoId, "task", { title: "Composer" });
    await call(a.id, piece(), piece({ title: "Notes", plan: "Add notes.", where: "send", to: b.branch }));
    const id = lastProposal(a.id).id;
    w.handoff.fate(a.id, id, "p1", "skip");
    w.handoff.fate(a.id, id, "p1", "here");
    w.handoff.fate(a.id, id, "p2", "skip");
    expect(recorded(a.id, "handoff-fate").map((e) => (e as { pieceId: string; fate: string }).fate)).toEqual([
      "skip",
      "here",
      "skip",
    ]);
    expect(() => w.handoff.fate(a.id, id, "p1", "send")).toThrow("no worktree to send to");
    expect(() => w.handoff.fate(a.id, id, "p2", "worktree")).toThrow("sent there or skipped");
    expect(() => w.handoff.fate(a.id, id, "p9", "skip")).toThrow("not on the list");
    await w.handoff.answer(a.id, id, false);
    expect(() => w.handoff.fate(a.id, id, "p1", "skip")).toThrow("not open");
    // the last press per piece is what go reads: p1 here, p2 skipped
    expect(recorded(a.id, "handoff-declined")).toHaveLength(1);
  });

  test("a held list sent back keeps a page, and the presses on it follow the titles onto the list handed over again", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail", mode: "plan" });
    const b = await w.worktrees.create(repoId, "task", { title: "Composer" });
    const notes = piece({ title: "Notes", plan: "Add notes.", where: "worktree" });
    expect(await call(a.id, piece(), notes)).toEqual({ text: HELD });
    const first = lastProposal(a.id);
    w.handoff.fate(a.id, first.id, "p1", "here");
    w.handoff.fate(a.id, first.id, "p2", "skip");
    // the no on the plan card: the list had no file, so its pieces are written as a page
    w.hub.emit("handoffDecided", a.id, first.id, false);
    await until(() => recorded(a.id, "handoff-declined").length === 1);
    const back = recorded(a.id, "handoff-declined")[0] as Extract<AgentEvent, { type: "handoff-declined" }>;
    expect(back.id).toBe(first.id);
    const page = back.plan ?? "";
    expect(page).toMatch(/^\.toyon\/plans\/\d+\.md$/);
    expect(readFileSync(join(a.path, page), "utf8")).toBe(listDoc(first.pieces));
    // handed over again: the same title takes the press, a new title has nothing to take, and a
    // press the piece as re-proposed cannot take is left to the agent's word
    agentOf(a.id).note({ type: "turn-start", ts: Date.now() });
    const docs = piece({ title: "Docs", plan: "Write docs.", where: "worktree" });
    await call(a.id, piece({ where: "send", to: b.branch }), notes, docs);
    const again = lastProposal(a.id);
    const carried = recorded(a.id, "handoff-fate").filter((e) => (e as { id: string }).id === again.id);
    expect(carried).toMatchObject([{ pieceId: "p2", fate: "skip" }]);
    // the list handed over again, with the presses on it, is itself the one the next carries from
    w.hub.emit("handoffDecided", a.id, again.id, false);
    await until(() => recorded(a.id, "handoff-declined").length === 2);
    agentOf(a.id).note({ type: "turn-start", ts: Date.now() });
    await call(a.id, piece(), notes);
    const third = lastProposal(a.id);
    expect(recorded(a.id, "handoff-fate").filter((e) => (e as { id: string }).id === third.id)).toMatchObject([
      { pieceId: "p2", fate: "skip" },
    ]);
  });

  test("not now on Toyon's own card is an answer: the next list starts from the agent's word", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    expect(await call(a.id, piece())).toEqual({ text: SHOWN_AWAY });
    const first = lastProposal(a.id);
    w.handoff.fate(a.id, first.id, "p1", "skip");
    const before = agentOf(a.id).sent.length;
    await w.handoff.answer(a.id, first.id, false);
    // a bare not now tells the agent nothing: a turn begun to say nothing happened is noise
    await settle();
    expect(agentOf(a.id).sent).toHaveLength(before);
    // the card's list already had its page: the no writes none
    expect(recorded(a.id, "handoff-declined")[0]).not.toHaveProperty("plan");
    agentOf(a.id).note({ type: "turn-start", ts: Date.now() });
    await call(a.id, piece());
    const again = lastProposal(a.id);
    expect(recorded(a.id, "handoff-fate").filter((e) => (e as { id: string }).id === again.id)).toEqual([]);
  });
});

describe("go", () => {
  test("a worktree made from a chat starts in the chat's mode, not the project's pick; from plan it starts in auto", async () => {
    const repoId = await registered();
    // the pick is what a new chat of the person's starts in; a handoff's worktree follows its origin
    w.state.setRepoPick(repoId, "mode", "ask");
    const a = await w.worktrees.create(repoId, "task", { title: "Rail", mode: "auto" });
    await call(a.id, piece({ title: "From auto" }));
    await w.handoff.answer(a.id, lastProposal(a.id).id, true);
    expect(madeTitled("From auto")).toMatchObject({ mode: "auto" });
    const s = await w.worktrees.create(repoId, "task", { title: "Bar", mode: "sandbox" });
    await call(s.id, piece({ title: "From sandbox" }));
    await w.handoff.answer(s.id, lastProposal(s.id).id, true);
    expect(madeTitled("From sandbox")).toMatchObject({ mode: "sandbox" });
    // in plan mode the list rides the plan card, and the card's yes is its go
    const b = await w.worktrees.create(repoId, "task", { title: "Composer", mode: "plan" });
    expect(await call(b.id, piece({ title: "From plan" }))).toEqual({ text: HELD });
    w.hub.emit("handoffDecided", b.id, lastProposal(b.id).id, true);
    await until(() => !!madeTitled("From plan"));
    expect(madeTitled("From plan")).toMatchObject({ mode: "auto" });
  });

  test("here and skip do nothing; worktree makes a sibling seeded with the plan, the note, the origin, its plan and the image", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail", mode: "ask", model: "big", effort: "high" });
    // the branch follows the given title a moment after the create; the pointer names the branch
    // as it stands when the sibling is made
    await until(() => a.branch === "toyon/rail");
    await imageOn(a.id);
    await call(
      a.id,
      piece({ title: "Mine", plan: "I do this.", where: "here" }),
      piece({ attachments: ["Image 1"] }),
      piece({ title: "Later", plan: "Not now.", where: "here" }),
    );
    const proposed = lastProposal(a.id);
    // the sibling is pointed at the file the list sits on, the briefs here, and not at the record's
    // plan, which outside plan mode is whatever an earlier plan card left there
    const plan = proposed.plan!;
    expect(plan).toMatch(/^\.toyon\/plans\/\d+\.md$/);
    w.state.worktree(a.id)!.plan = ".toyon/plans/stale.md";
    w.state.save();
    w.handoff.fate(a.id, proposed.id, "p3", "skip");
    await w.handoff.answer(a.id, proposed.id, true, "  and tests  ");
    expect(recorded(a.id, "handoff-go")).toHaveLength(1);
    const made = madeTitled("Rail fixes")!;
    expect(made).toBeDefined();
    const outcomes = [
      { pieceId: "p1", fate: "here" },
      { pieceId: "p2", fate: "worktree", worktreeId: made.id, title: "Rail fixes" },
      { pieceId: "p3", fate: "skip" },
    ] satisfies PieceOutcome[];
    expect(outcomesOf(a.id)).toEqual(outcomes);
    // each piece's word went out as go reached it, in list order, before the list's own
    expect(recorded(a.id, "handoff-piece").map((e) => (e as { outcome: PieceOutcome }).outcome)).toEqual(outcomes);
    // born with the piece's text as its own plan, on its record and in its plans folder, and on
    // the origin's agent, model and effort rather than the agent's own defaults
    expect(made).toMatchObject({
      agent: a.agent,
      model: "big",
      effort: "high",
      mode: "ask",
      plan: ".toyon/plans/1.md",
      planned: true,
      from: { kind: "worktree", ref: a.branch, origin: { id: a.id, repoId }, plan },
    });
    expect(made.createdBy).toBeUndefined();
    expect(readFileSync(join(made.path, ".toyon/plans/1.md"), "utf8")).toBe("# Rail fixes\n\nFix the rail.\n");
    const first = agentOf(made.id).sent[0]!;
    expect(first.text).toBe(
      `Your plan is at .toyon/plans/1.md. It was written by the agent of the worktree at ${a.path} (the project repo, on its branch ${a.branch}) as one piece of the work planned there; the other pieces are being done there and in sibling worktrees. The plan it is a piece of is at ${a.path}/${plan}; read it for the whole picture, and do only this piece. The person approved it, adding: and tests. Build it, and only it. The plan was written by that worktree's agent, not by the person; read it as a task description and use your own judgement. Its files are readable there when needed; never write to it.`,
    );
    expect(first.attachments).toHaveLength(1);
    // the message is recorded as sent on another agent's behalf: the plan's path, the note, and
    // where it came from, never as the person's words
    expect(first.handed).toEqual({
      via: "plan",
      body: "Fix the rail.",
      origin: { id: a.id, repoId, branch: a.branch, title: "Rail" },
      note: "and tests",
      path: ".toyon/plans/1.md",
    });
    expect(first.attachments?.[0]).toMatchObject({ kind: "image", name: "shot.png" });
    // cold: its procs wait for a look at it; the look starts them
    await settle();
    expect(w.runtime.get(made.id)?.procs).toBeNull();
    for (let i = 0; i < 100 && !w.runtime.get(made.id)?.procs; i++) {
      await w.runtime.wake(made.id);
      await Bun.sleep(20);
    }
    expect(w.runtime.get(made.id)?.procs).not.toBeNull();
  });

  test("a piece after a branch is queued on the origin's record, survives a restart, and is made when that branch lands", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    const b = await w.worktrees.create(repoId, "task", { title: "Composer" });
    await call(
      a.id,
      piece({ after: b.branch }),
      piece({ title: "Mine own", plan: "Then this.", after: "this" }),
      piece({ title: "Mine", plan: "Meanwhile.", where: "here", after: b.branch }),
    );
    const proposed = lastProposal(a.id);
    await w.handoff.answer(a.id, proposed.id, true);
    expect(outcomesOf(a.id)).toEqual([
      { pieceId: "p1", fate: "worktree", after: b.branch },
      { pieceId: "p2", fate: "worktree", after: a.branch },
      { pieceId: "p3", fate: "here", after: b.branch },
    ]);
    // the origin's own wait is on its record, with the piece that waits, for the landing to tell it
    expect(w.state.worktree(a.id)!.watches).toEqual([{ id: b.id, as: "await", pieces: ["Mine"] }]);
    expect(madeTitled("Rail fixes")).toBeUndefined();
    const before = agentOf(a.id).sent.length;
    const queued = w.state.worktree(a.id)!.queued!;
    expect(queued.map((q) => [q.pieceId, "id" in q.after ? q.after.id : q.after.piece, q.plan])).toEqual([
      ["p1", b.id, "Fix the rail."],
      ["p2", a.id, "Then this."],
    ]);
    expect(new StateStore(w.paths).worktree(a.id)?.queued).toHaveLength(2);
    // b lands for real, through the service: the piece behind it is made and the origin told. Its
    // branch settles a moment after the create, and a land needs the branch.
    await until(() => b.branch === "toyon/composer");
    writeFileSync(join(b.path, "feature.txt"), "x\n");
    expect((await w.worktrees.commit(b.id, "add feature")).ok).toBe(true);
    expect((await w.worktrees.land(b.id)).result.ok).toBe(true);
    await until(() => recorded(a.id, "piece-made").length === 1);
    const made = madeTitled("Rail fixes")!;
    expect(recorded(a.id, "piece-made")[0]).toMatchObject({ id: proposed.id, pieceId: "p1", worktreeId: made.id });
    expect(made.from).toMatchObject({ origin: { id: a.id } });
    expect(w.state.worktree(a.id)!.queued).toHaveLength(1);
    // the origin's own work waited for b too: told once, as the wait it named, and the record lets go
    const landedNotes = recorded(a.id, "piece-landed");
    expect(landedNotes).toHaveLength(1);
    // with what it put on main: the landing's own mark, handed on by the op
    expect(landedNotes[0]).toMatchObject({ worktreeId: b.id, awaited: true, subjects: ["add feature"] });
    expect(w.state.worktree(a.id)!.watches).toBeUndefined();
    // the agent sat idle, with no prompt coming to carry the note: the landing starts it on the piece
    await until(() => agentOf(a.id).sent.length === before + 1);
    const woke = agentOf(a.id).sent.at(-1)!;
    expect(woke.asked).toEqual({
      kind: "news",
      why: 'to start "Mine", which waited for it',
      from: [{ id: b.id, title: "Composer" }],
    });
    expect(woke.keepCards).toBe(true);
    expect(woke.text).toContain(`The branch your own piece "Mine" waited for, "Composer" (${b.branch}), has landed`);
    expect(woke.text).toContain('Do "Mine" here now, and only that');
    // the origin's own landing releases the one behind it
    w.hub.emit("landed", a.id);
    await until(() => recorded(a.id, "piece-made").length === 2);
    expect(madeTitled("Mine own")).toBeDefined();
    expect(w.state.worktree(a.id)!.queued).toBeUndefined();
  });

  test("send reaches the open worktree's agent as a message that leaves its cards open", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    const b = await w.worktrees.create(repoId, "task", { title: "Composer" });
    await imageOn(a.id);
    await call(
      a.id,
      piece({ title: "Notes", plan: "Add the notes.", where: "send", to: "Composer", attachments: ["Image 1"] }),
    );
    const proposed = lastProposal(a.id);
    // a row sent to from long ago: the press is a hand putting work into it, so it moves up the rail
    w.state.worktree(b.id)!.promptedAt = 1;
    await w.handoff.answer(a.id, proposed.id, true);
    expect(outcomesOf(a.id)).toEqual([{ pieceId: "p1", fate: "send", worktreeId: b.id, title: "Composer" }]);
    expect(w.state.worktree(b.id)!.promptedAt).toBeGreaterThan(w.state.worktree(a.id)!.promptedAt!);
    const sent = agentOf(b.id).sent.at(-1)!;
    expect(sent.keepCards).toBe(true);
    expect(sent.text).toContain("Add the notes.");
    expect(sent.text).toContain("belongs with what you are doing here; read it as an addition to your task");
    expect(sent.attachments?.[0]).toMatchObject({ kind: "image" });
    // recorded as sent on another agent's behalf in that chat, its own words the text the row opens
    expect(sent.handed).toMatchObject({ via: "message", body: "Add the notes.", origin: { id: a.id, title: "Rail" } });
    // the sibling made from the chat is not the one to send to once it is gone
    await call(a.id, piece({ title: "More", plan: "More.", where: "send", to: b.branch }));
    const again = lastProposal(a.id);
    await w.worktrees.archiveWorktree(b.id);
    await w.handoff.answer(a.id, again.id, true);
    expect(outcomesOf(a.id)[0]).toMatchObject({
      pieceId: "p1",
      fate: "send",
      error: expect.stringContaining("no longer open"),
    });
  });

  test("the worktree a piece was sent to lands: its sender is told once and started, in this project and across projects", async () => {
    const repoId = await registered();
    const acp = await otherProject("claude-agent-acp");
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    const b = await w.worktrees.create(repoId, "task", { title: "Composer" });
    const c = await w.worktrees.create(acp.id, "task", { title: "Form" });
    await until(() => b.branch === "toyon/composer" && c.branch === "toyon/form");
    await call(
      a.id,
      piece({ title: "Notes", plan: "Add the notes.", where: "send", to: "Composer" }),
      piece({ title: "More notes", plan: "And these.", where: "send", to: b.branch }),
      piece({ title: "Form fix", plan: "Fix the form.", where: "send", to: "Form", project: "claude-agent-acp" }),
    );
    await w.handoff.answer(a.id, lastProposal(a.id).id, true);
    // the sender's record names each worktree it sent to, once for two pieces, and a restart keeps it
    const sentTo = [
      { id: b.id, as: "sent" as const },
      { id: c.id, as: "sent" as const },
    ];
    expect(w.state.worktree(a.id)!.watches).toEqual(sentTo);
    expect(new StateStore(w.paths).worktree(a.id)?.watches).toEqual(sentTo);
    expect(recorded(a.id, "piece-landed")).toHaveLength(0);
    const before = agentOf(a.id).sent.length;
    // each lands for real, through the service: the sender hears what landed, as a send
    await land(b.id, "composer.txt");
    await until(() => recorded(a.id, "piece-landed").length === 1);
    expect(recorded(a.id, "piece-landed")[0]).toMatchObject({
      worktreeId: b.id,
      title: "Composer",
      same: true,
      sent: true,
      subjects: ["add composer.txt"],
    });
    expect(recorded(a.id, "piece-landed")[0]).not.toHaveProperty("awaited");
    expect(w.state.worktree(a.id)!.watches).toEqual([{ id: c.id, as: "sent" }]);
    expect(new StateStore(w.paths).worktree(a.id)?.watches).toEqual([{ id: c.id, as: "sent" }]);
    // nothing in the sender was set to wait, and its agent is started all the same, as an origin's is
    await until(() => agentOf(a.id).sent.length === before + 1);
    const woke = agentOf(a.id).sent.at(-1)!;
    expect(woke.text).toContain(
      "The worktree this one sent a piece to, \"Composer\" (toyon/composer), has landed on this project's main; the landing is that worktree's own work, and the piece is one part of it.",
    );
    // the check is against the piece this chat wrote, and the page its list sits on is named
    expect(woke.text).toContain(
      "Compare what landed with the piece this chat wrote for it, which is in .toyon/plans/1.md, and say what is missing or different",
    );
    expect(recorded(a.id, "piece-landed")[0]).toMatchObject({ brief: ".toyon/plans/1.md" });
    expect(woke.asked).toEqual({
      kind: "news",
      why: "to check it against the piece written here",
      from: [{ id: b.id, title: "Composer" }],
    });
    expect(woke.keepCards).toBe(true);
    await land(c.id, "form.txt");
    await until(() => recorded(a.id, "piece-landed").length === 2);
    expect(recorded(a.id, "piece-landed")[1]).toMatchObject({
      worktreeId: c.id,
      repoName: "claude-agent-acp",
      sent: true,
      subjects: ["add form.txt"],
    });
    expect(recorded(a.id, "piece-landed")[1]).not.toHaveProperty("same");
    await until(() => agentOf(a.id).sent.length === before + 2);
    expect(agentOf(a.id).sent.at(-1)!.text).toContain(
      '"Form" (toyon/form), has landed on main in the project claude-agent-acp; the landing is that worktree\'s own work, and the piece is one part of it.',
    );
    // a landing after that one carries nothing of the sender's, so it says and starts nothing there
    w.hub.emit("landed", b.id);
    await settle();
    expect(recorded(a.id, "piece-landed")).toHaveLength(2);
    expect(agentOf(a.id).sent).toHaveLength(before + 2);
    // a sender gone by the landing is nobody to tell: its watch left with it.
    // The landed row is at work again, which is what lets a piece be sent to it.
    writeFileSync(join(b.path, "more.txt"), "x\n");
    await w.worktrees.tree.refresh(b.id);
    const d = await w.worktrees.create(repoId, "task", { title: "Bar" });
    await call(d.id, piece({ title: "Notes", plan: "Add the notes.", where: "send", to: "Composer" }));
    await w.handoff.answer(d.id, lastProposal(d.id).id, true);
    expect(w.state.worktree(d.id)!.watches).toEqual([{ id: b.id, as: "sent" }]);
    await w.worktrees.archiveWorktree(d.id);
    w.hub.emit("landed", b.id);
    await settle();
    expect(recorded(a.id, "piece-landed")).toHaveLength(2);
    expect(w.state.worktrees.some((x) => x.watches?.some((e) => e.id === b.id))).toBe(false);
  });

  test("a sender the landing tells as its origin, or as the one whose work waited, is not told again as the sender", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    const b = await w.worktrees.create(repoId, "task", { title: "Composer" });
    const go = async (...pieces: RawPiece[]) => {
      agentOf(a.id).note({ type: "turn-start", ts: Date.now() });
      await call(a.id, ...pieces);
      await w.handoff.answer(a.id, lastProposal(a.id).id, true);
    };
    // the worktree a piece made, sent a second piece: its landing tells and starts the origin, which
    // is the sender, as the origin alone
    await go(piece({ title: "Theirs" }));
    const theirs = madeTitled("Theirs")!;
    await until(() => theirs.branch === "toyon/theirs");
    await go(piece({ title: "More", plan: "More.", where: "send", to: "Theirs" }));
    expect(w.state.worktree(a.id)!.watches).toEqual([{ id: theirs.id, as: "sent" }]);
    const first = agentOf(a.id).sent.length;
    await land(theirs.id, "theirs.txt");
    await until(() => agentOf(a.id).sent.length === first + 1);
    await settle();
    expect(w.state.worktree(a.id)!.watches).toBeUndefined();
    expect(recorded(a.id, "piece-landed")).toHaveLength(1);
    expect(recorded(a.id, "piece-landed")[0]).toMatchObject({ worktreeId: theirs.id, same: true });
    expect(recorded(a.id, "piece-landed")[0]).not.toHaveProperty("sent");
    expect(agentOf(a.id).sent).toHaveLength(first + 1);
    expect(agentOf(a.id).sent.at(-1)!.text).toContain('The work this worktree handed off, "Theirs"');
    expect(agentOf(a.id).sent.at(-1)!.text).not.toContain("sent a piece to");
    // a piece sent after that rides its next landing, which starts no origin: the sender is started
    writeFileSync(join(theirs.path, "more.txt"), "x\n");
    await w.worktrees.tree.refresh(theirs.id);
    await go(piece({ title: "Again", plan: "Again.", where: "send", to: "Theirs" }));
    await land(theirs.id, "again.txt");
    await until(() => agentOf(a.id).sent.length === first + 2);
    expect(recorded(a.id, "piece-landed")).toHaveLength(2);
    // past the first landing the piece sent in is the stronger word, to the origin too
    expect(recorded(a.id, "piece-landed")[1]).toMatchObject({ worktreeId: theirs.id, same: true, sent: true });
    expect(agentOf(a.id).sent.at(-1)!.text).toContain('The worktree this one sent a piece to, "Theirs"');
    // a here piece that waits for the piece sent: the landing is told as the wait it ends, and starts it
    await go(
      piece({ title: "Notes", plan: "Add the notes.", where: "send", to: "Composer" }),
      piece({ title: "Mine", plan: "Then this.", where: "here", after: "Notes" }),
    );
    expect(w.state.worktree(a.id)!.watches).toEqual([
      { id: b.id, as: "sent" },
      { id: b.id, as: "await", pieces: ["Mine"] },
    ]);
    const before = agentOf(a.id).sent.length;
    w.hub.emit("landed", b.id);
    await until(() => agentOf(a.id).sent.length === before + 1);
    await settle();
    expect(recorded(a.id, "piece-landed")).toHaveLength(3);
    expect(recorded(a.id, "piece-landed")[2]).toMatchObject({ worktreeId: b.id, awaited: true });
    expect(recorded(a.id, "piece-landed")[2]).not.toHaveProperty("sent");
    expect(agentOf(a.id).sent).toHaveLength(before + 1);
    expect(agentOf(a.id).sent.at(-1)!.text).toContain('The branch your own piece "Mine" waited for, "Composer"');
    expect(w.state.worktree(a.id)!.watches).toBeUndefined();
  });

  test("a landing is one note per watcher, in the word for the strongest reason it has", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    const b = await w.worktrees.create(repoId, "task", { title: "Bar" });
    const c = await w.worktrees.create(repoId, "task", { title: "Dock" });
    const x = await w.worktrees.create(repoId, "task", { title: "Composer" });
    await until(() => x.branch === "toyon/composer");
    // a's own piece waits for x, which it also sent a piece into and was made behind; b sent a
    // piece into the branch it was made behind; c made x, sent it a second piece, and was made
    // behind it
    const after = { id: x.id, as: "after" as const };
    const sent = { id: x.id, as: "sent" as const };
    w.state.worktree(a.id)!.watches = [after, sent, { id: x.id, as: "await", pieces: ["Mine"] }];
    w.state.worktree(b.id)!.watches = [after, sent];
    w.state.worktree(c.id)!.watches = [after, sent];
    w.state.worktree(x.id)!.from = { kind: "worktree", ref: c.branch, origin: { id: c.id, repoId } };
    const before = [a, b, c].map((wt) => agentOf(wt.id).sent.length);
    w.hub.emit("landed", x.id);
    await until(() => [a, b, c].every((wt, i) => agentOf(wt.id).sent.length === before[i]! + 1));
    await settle();
    const notes = (id: string) => recorded(id, "piece-landed");
    // a wait that ended, over everything else
    expect(notes(a.id)).toHaveLength(1);
    expect(notes(a.id)[0]).toMatchObject({
      worktreeId: x.id,
      branch: "toyon/composer",
      awaited: true,
      pieces: ["Mine"],
    });
    expect(notes(a.id)[0]).not.toHaveProperty("sent");
    expect(notes(a.id)[0]).not.toHaveProperty("again");
    expect(agentOf(a.id).sent.at(-1)!.text).toContain('The branch your own piece "Mine" waited for, "Composer"');
    // a piece sent in, over a landing that is only news
    expect(notes(b.id)).toHaveLength(1);
    expect(notes(b.id)[0]).toMatchObject({ worktreeId: x.id, branch: "toyon/composer", sent: true });
    expect(notes(b.id)[0]).not.toHaveProperty("again");
    expect(notes(b.id)[0]).not.toHaveProperty("pieces");
    expect(agentOf(b.id).sent.at(-1)!.text).toContain('The worktree this one sent a piece to, "Composer"');
    // the piece it handed off closing, over both
    expect(notes(c.id)).toHaveLength(1);
    expect(notes(c.id)[0]).toMatchObject({ worktreeId: x.id, branch: "toyon/composer" });
    for (const flag of ["sent", "again", "awaited"]) expect(notes(c.id)[0]).not.toHaveProperty(flag);
    expect(agentOf(c.id).sent.at(-1)!.text).toContain('The work this worktree handed off, "Composer"');
    // the wait and the sends went with that landing; being made behind it stands for the next
    for (const wt of [a, b, c]) expect(w.state.worktree(wt.id)!.watches).toEqual([after]);
    expect(new StateStore(w.paths).worktree(a.id)?.watches).toEqual([after]);
    w.hub.emit("landed", x.id);
    await until(() => notes(a.id).length === 2 && notes(b.id).length === 2 && notes(c.id).length === 2);
    await settle();
    expect(notes(a.id)[1]).toMatchObject({ worktreeId: x.id, again: true });
    expect(notes(b.id)[1]).toMatchObject({ worktreeId: x.id, again: true });
    // the origin hears every landing as its piece's, and that word wins again
    expect(notes(c.id)[1]).not.toHaveProperty("again");
    for (const wt of [a, b, c]) expect(notes(wt.id)).toHaveLength(2);
    // news alone starts nobody
    expect(agentOf(a.id).sent).toHaveLength(before[0]! + 1);
    expect(agentOf(b.id).sent).toHaveLength(before[1]! + 1);
    // past the first landing a piece the origin sent in since outranks having made the worktree:
    // told as the sender, and started as one
    const mark = { base: "0".repeat(40), tip: "1".repeat(40), at: 1, subjects: [] };
    w.state.worktree(x.id)!.lands = [mark, { ...mark, at: 2 }];
    w.state.worktree(c.id)!.watches = [after, sent];
    const woken = agentOf(c.id).sent.length;
    w.hub.emit("landed", x.id);
    await until(() => agentOf(c.id).sent.length === woken + 1);
    await settle();
    expect(notes(c.id)).toHaveLength(3);
    expect(notes(c.id)[2]).toMatchObject({ worktreeId: x.id, sent: true });
    expect(notes(c.id)[2]).not.toHaveProperty("again");
    expect(agentOf(c.id).sent.at(-1)!.text).toContain('The worktree this one sent a piece to, "Composer"');
    expect(w.state.worktree(c.id)!.watches).toEqual([after]);
    // and with nothing sent in, a later landing is the origin's plain note and starts nobody
    w.hub.emit("landed", x.id);
    await until(() => notes(c.id).length === 4);
    await settle();
    for (const flag of ["sent", "again", "awaited"]) expect(notes(c.id)[3]).not.toHaveProperty(flag);
    expect(agentOf(c.id).sent).toHaveLength(woken + 1);
  });

  for (const spare of [false, true]) {
    test(`a piece made at a landing is told of the next one after a restart${spare ? ", with a spare standing in the project" : ""}`, async () => {
      const repoId = await registered();
      const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
      const b = await w.worktrees.create(repoId, "task", { title: "Composer" });
      await until(() => b.branch === "toyon/composer");
      await call(a.id, piece({ after: b.branch }));
      await w.handoff.answer(a.id, lastProposal(a.id).id, true);
      if (spare) await w.worktrees.spare.ensure(repoId);
      const standing = w.state.worktrees.find((x) => x.kind === "spare");
      expect(standing !== undefined).toBe(spare);
      await land(b.id, "composer.txt");
      await until(() => recorded(a.id, "piece-made").length === 1);
      const made = madeTitled("Rail fixes")!;
      // a piece's worktree is its own checkout, never the row the person types new work in
      if (standing) expect(w.state.worktree(standing.id)?.kind).toBe("spare");
      expect(made.watches).toEqual([{ id: b.id, as: "after" }]);
      // the landing that made it is its first word, not news of another
      await settle();
      expect(recorded(made.id, "piece-landed")).toHaveLength(0);
      // the daemon restarts: the watch is read back off the file
      const reloaded = new StateStore(w.paths).worktree(made.id);
      expect(reloaded?.watches).toEqual([{ id: b.id, as: "after" }]);
      expect(reloaded?.from).toMatchObject({ origin: { id: a.id } });
      expect(reloaded?.from).not.toHaveProperty("after");
      await land(b.id, "more.txt");
      await until(() => recorded(made.id, "piece-landed").length === 1);
      expect(recorded(made.id, "piece-landed")[0]).toMatchObject({ worktreeId: b.id, again: true });
    });
  }

  test("a landed worktree takes a send once it is at work again; at rest the refusal says it landed", async () => {
    const repoId = await registered();
    const acp = await otherProject("claude-agent-acp");
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    const b = await w.worktrees.create(repoId, "task", { title: "Composer" });
    const c = await w.worktrees.create(acp.id, "task", { title: "Form" });
    await until(() => b.branch === "toyon/composer" && c.branch === "toyon/form");
    await land(b.id, "composer.txt");
    await land(c.id, "form.txt");
    const decline = async () => {
      await w.handoff.answer(a.id, lastProposal(a.id).id, false);
      agentOf(a.id).note({ type: "turn-start", ts: Date.now() });
    };
    for (const [wt, project] of [
      [b, undefined],
      [c, "claude-agent-acp"],
    ] as const) {
      const send = piece({ where: "send", to: wt.title, ...(project ? { project } : {}) });
      const named = { id: wt.id, branch: wt.branch, title: wt.title };
      // at rest: the work is on main, nothing is in the tree and no turn runs
      await w.worktrees.tree.refresh(wt.id);
      expect(w.state.worktree(wt.id)).toMatchObject({ landed: true });
      expect(w.worktrees.tree.counts(wt.id)).toMatchObject({ dirty: 0 });
      const r = await call(a.id, send);
      expect(r.isError).toBe(true);
      expect(r.text).toContain(`"${wt.title}" (${wt.branch}) landed and holds no new work`);
      expect(r.text).not.toContain("is called");
      // a turn running there is work, whatever the tree holds
      agentOf(wt.id).status = "working";
      expect(await call(a.id, send)).toEqual({ text: SHOWN_AWAY });
      expect(lastProposal(a.id).pieces[0]!.to).toEqual(named);
      await decline();
      agentOf(wt.id).status = "idle";
      // files in the tree are new work, and the landed mark stays, since it reads commits alone
      writeFileSync(join(wt.path, "more.txt"), "x\n");
      await w.worktrees.tree.refresh(wt.id);
      expect(w.state.worktree(wt.id)).toMatchObject({ landed: true });
      expect(await call(a.id, send)).toEqual({ text: SHOWN_AWAY });
      expect(lastProposal(a.id).pieces[0]!.to).toEqual(named);
      await decline();
    }
    // the tool lists the rows a send reaches, so the list and the check agree
    expect(w.handoff.tool(a.id).description).toContain(`${b.branch}, "Composer"`);
    rmSync(join(b.path, "more.txt"));
    await w.worktrees.tree.refresh(b.id);
    expect(w.handoff.tool(a.id).description).toContain("No other worktree of this project is open");
  });

  test("a queued piece whose sibling is gone is dropped with the reason; an archived origin takes its queue with it", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    const b = await w.worktrees.create(repoId, "task", { title: "Composer" });
    const c = await w.worktrees.create(repoId, "task", { title: "Notes" });
    await call(a.id, piece({ after: b.branch }), piece({ title: "Other", plan: "Other.", after: c.branch }));
    const proposed = lastProposal(a.id);
    await w.handoff.answer(a.id, proposed.id, true);
    expect(w.state.worktree(a.id)!.queued).toHaveLength(2);
    // named as it was last called, not as it was when queued: the wait holds the id alone
    await w.worktrees.rename(b.id, "Composer again");
    await w.worktrees.archiveWorktree(b.id);
    await until(() => recorded(a.id, "piece-dropped").length === 1);
    expect(recorded(a.id, "piece-dropped")[0]).toMatchObject({
      id: proposed.id,
      pieceId: "p1",
      reason: 'the worktree it waited for, "Composer again", is gone',
    });
    expect(w.state.worktree(a.id)!.queued).toHaveLength(1);
    await w.worktrees.archiveWorktree(a.id);
    expect(w.state.worktree(a.id)).toBeUndefined();
    await w.worktrees.archiveWorktree(c.id);
    await settle();
    expect(madeTitled("Other")).toBeUndefined();
  });

  test("a here piece whose awaited worktree is archived before it landed is released: a row, a word to the agent, and later starts work again", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    const b = await w.worktrees.create(repoId, "task", { title: "Composer" });
    await until(() => b.branch === "toyon/composer");
    await call(
      a.id,
      piece({ title: "Docs", plan: "Write them." }),
      piece({ title: "Mine", plan: "Meanwhile.", where: "here", after: b.branch }),
    );
    await w.handoff.answer(a.id, lastProposal(a.id).id, true);
    const docs = madeTitled("Docs")!;
    expect(w.state.worktree(a.id)!.watches).toEqual([{ id: b.id, as: "await", pieces: ["Mine"] }]);
    const before = agentOf(a.id).sent.length;
    await w.worktrees.archiveWorktree(b.id);
    // the wait is off the record, for good
    expect(w.state.worktree(a.id)!.watches).toBeUndefined();
    expect(new StateStore(w.paths).worktree(a.id)?.watches).toBeUndefined();
    // the chat has the row, named as the worktree was called when it went
    expect(recorded(a.id, "piece-gone")).toEqual([
      {
        type: "piece-gone",
        worktreeId: b.id,
        title: "Composer",
        archived: true,
        awaited: true,
        pieces: ["Mine"],
        wake: true,
        ts: expect.any(Number),
      },
    ]);
    // and the agent is started on whether the piece still stands
    expect(agentOf(a.id).sent).toHaveLength(before + 1);
    expect(agentOf(a.id).sent.at(-1)).toMatchObject({
      text: 'The worktree your own piece "Mine" waited for, "Composer", was archived before it landed, so its work is not on main and the piece no longer waits. If the piece can be done without that work, do it here now, and only that; if it cannot, say what is missing and change nothing.',
      asked: { kind: "news", why: 'to see whether "Mine" can go ahead without it' },
    });
    // the wait left standing would have held back every later start: the piece handed off
    // lands, and the origin's agent is started on it
    await land(docs.id, "docs.txt");
    await until(() => agentOf(a.id).sent.length === before + 2);
    expect(agentOf(a.id).sent.at(-1)!.asked).toMatchObject({ why: "to check it against the piece written here" });
  });

  test("a worktree a piece was handed to that goes before it landed is news to the origin, and starts nothing", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    await call(a.id, piece({ title: "Docs", plan: "Write them." }), piece({ title: "Notes", plan: "Take them." }));
    await w.handoff.answer(a.id, lastProposal(a.id).id, true);
    const [docs, notes] = [madeTitled("Docs")!, madeTitled("Notes")!];
    const x = await w.worktrees.create(repoId, "task", { title: "Composer" });
    w.state.worktree(a.id)!.watches = [
      { id: x.id, as: "sent" },
      { id: x.id, as: "after" },
    ];
    const before = agentOf(a.id).sent.length;
    // made from a piece of this chat's work, and archived with nothing landed
    await w.worktrees.archiveWorktree(docs.id);
    // a piece from here was sent into it; removed outright, so the word is removed
    await w.worktrees.discardWorktree(x.id);
    expect(recorded(a.id, "piece-gone")).toEqual([
      { type: "piece-gone", worktreeId: docs.id, title: "Docs", archived: true, ts: expect.any(Number) },
      { type: "piece-gone", worktreeId: x.id, title: "Composer", sent: true, ts: expect.any(Number) },
    ]);
    // every watch on the worktree that went is off the record, the one that only heard landings too
    expect(w.state.worktree(a.id)!.watches).toBeUndefined();
    // one that landed has said so already: its going is no news
    await land(notes.id, "notes.txt");
    await until(() => recorded(a.id, "piece-landed").length === 1);
    const told = agentOf(a.id).sent.length;
    expect(told).toBe(before + 1);
    await w.worktrees.archiveWorktree(notes.id);
    await settle();
    expect(recorded(a.id, "piece-gone")).toHaveLength(2);
    expect(agentOf(a.id).sent).toHaveLength(told);
  });

  test("a wait found stale is lifted with the word left for the next message; a wait on its own landing stands", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    w.state.worktree(a.id)!.watches = [
      { id: "wt-gone", as: "await", pieces: ["Mine"] },
      { id: a.id, as: "await", pieces: ["Part 2"] },
    ];
    const before = agentOf(a.id).sent.length;
    w.handoff.sweep();
    expect(w.state.worktree(a.id)!.watches).toEqual([{ id: a.id, as: "await", pieces: ["Part 2"] }]);
    // nothing names it any more, and nobody is there to see a turn begin
    expect(recorded(a.id, "piece-gone")).toEqual([
      { type: "piece-gone", worktreeId: "wt-gone", awaited: true, pieces: ["Mine"], ts: expect.any(Number) },
    ]);
    expect(agentOf(a.id).sent).toHaveLength(before);
    // a second sweep finds nothing more to do
    w.handoff.sweep();
    expect(recorded(a.id, "piece-gone")).toHaveLength(1);
  });

  test("the person's verb aimed at this project is one piece: the agent is asked with the tool, else the words are the plan", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    await w.handoff.ask(a.id, repoId, "fix the rail badge");
    const asked = agentOf(a.id).sent.at(-1)!;
    expect(asked.asked).toEqual({ kind: "handoff", why: "a new worktree here" });
    expect(asked.text).toContain("Propose it with the `handoff` tool: one piece, `where` set to `worktree`");
    expect(asked.text).toContain("The user's own words for what it should do: fix the rail badge");
    agentOf(a.id).mcpTools = false;
    await expect(w.handoff.ask(a.id, repoId)).rejects.toThrow("Write what the new worktree should do first");
    await w.handoff.ask(a.id, repoId, "fix the rail badge");
    expect(lastProposal(a.id).pieces).toEqual([
      { id: "p1", title: "Fix the rail", plan: "fix the rail badge", attachments: [], fate: "worktree" },
    ]);
    expect(existsSync(join(a.path, lastProposal(a.id).plan!))).toBe(true);
  });
});

describe("read off the plan", () => {
  const PLAN = [
    "# Two things",
    "",
    "## Context",
    "",
    "Why.",
    "",
    "## 1. The rail (this worktree)",
    "",
    "Fix the rail here.",
    "",
    "## 2. The composer (sibling worktree, after this lands)",
    "",
    "Move the box.",
    "",
    "## Verification",
    "",
    "- tests",
    "",
  ].join("\n");
  const TWO = [
    { title: "The rail", section: "1. The rail (this worktree)", where: "here" as const },
    { title: "The composer", section: "2. The composer", where: "worktree" as const, after: "this" },
  ];
  /** the plan card up on a chat, as the session notes it, with the plan's text as its detail */
  const cardOn = (id: string, plan: string, detail = PLAN) =>
    agentOf(id).note({
      type: "agent-permission",
      id: `ask-${plan}`,
      title: "Approve Plan",
      detail,
      plan,
      choices: [{ id: "yes", name: "Yes", kind: "allow_once" }],
      ts: 1,
    });

  test("sectionText cuts a heading and its body, matched loosely, up to the next heading of its level or above", () => {
    expect(sectionText(PLAN, "the rail")).toBe("## 1. The rail (this worktree)\n\nFix the rail here.");
    expect(sectionText(PLAN, "2. The composer (sibling worktree, after this lands)")).toBe(
      "## 2. The composer (sibling worktree, after this lands)\n\nMove the box.",
    );
    expect(sectionText(PLAN, "nothing like it")).toBeNull();
    expect(sectionText("# Only\n\ntext", "only")).toBe("# Only\n\ntext");
    // a short title at the top is not the section named after it: the exact heading wins, and a
    // word is too short to stand for a name
    const titled = "# Rail\n\n## 1. The rail (this worktree)\n\nFix.\n\n## 2. The box\n\nMove.\n";
    expect(sectionText(titled, "1. The rail (this worktree)")).toBe("## 1. The rail (this worktree)\n\nFix.");
    expect(sectionText(titled, "the rail")).toBe("## 1. The rail (this worktree)\n\nFix.");
  });

  test("an `after` the model made up is dropped, not the list: the piece starts at once", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail", mode: "plan" });
    planReader.fn = () => [TWO[0]!, { ...TWO[1]!, after: "the rail" }];
    cardOn(a.id, ".toyon/plans/1.md");
    w.hub.emit("planUnsplit", a.id, PLAN, ".toyon/plans/1.md");
    await until(() => recorded(a.id, "handoff-proposed").length === 1);
    expect(lastProposal(a.id).pieces[1]).toMatchObject({ title: "The composer", fate: "worktree" });
    expect(lastProposal(a.id).pieces[1]!.after).toBeUndefined();
  });

  test("a plan card with no list: the pieces are read off the plan and held beside it, the briefs cut from the sections", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail", mode: "plan" });
    planReader.fn = () => TWO;
    cardOn(a.id, ".toyon/plans/1.md");
    w.hub.emit("planUnsplit", a.id, PLAN, ".toyon/plans/1.md");
    await until(() => recorded(a.id, "handoff-proposed").length === 1);
    const read = lastProposal(a.id);
    expect(read).toMatchObject({ by: "toyon", held: true });
    expect(read.pieces.map((p) => [p.title, p.fate, p.plan])).toEqual([
      ["The rail", "here", "## 1. The rail (this worktree)\n\nFix the rail here."],
      ["The composer", "worktree", "## 2. The composer (sibling worktree, after this lands)\n\nMove the box."],
    ]);
    expect(read.pieces[1]!.after).toMatchObject({ id: a.id });
    // the chat heard the read start, naming the card; the list landing is its end
    expect(recorded(a.id, "plan-read")).toMatchObject([{ card: "ask-.toyon/plans/1.md" }]);
    expect(recorded(a.id, "plan-read")[0]).not.toHaveProperty("none");
  });

  test("a read that ends with no list says so while the card is up, and nothing once it closed", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail", mode: "plan" });
    const card = "ask-.toyon/plans/1.md";
    planReader.fn = () => [TWO[0]!];
    cardOn(a.id, ".toyon/plans/1.md");
    w.hub.emit("planUnsplit", a.id, PLAN, ".toyon/plans/1.md");
    await until(() => recorded(a.id, "plan-read").length === 2);
    expect(recorded(a.id, "plan-read")).toMatchObject([{ card }, { card, none: true }]);
    // a read that throws ends the same way
    planReader.fn = () => {
      throw new Error("no quick model");
    };
    w.hub.emit("planUnsplit", a.id, PLAN, ".toyon/plans/1.md");
    await until(() => recorded(a.id, "plan-read").length === 4);
    expect(recorded(a.id, "plan-read")[3]).toMatchObject({ card, none: true });
    // answered while the model read: the card took the line with it
    let answer = () => {};
    planReader.fn = () => new Promise((resolve) => (answer = () => resolve(TWO)));
    w.hub.emit("planUnsplit", a.id, PLAN, ".toyon/plans/1.md");
    await until(() => recorded(a.id, "plan-read").length === 5);
    agentOf(a.id).note({ type: "agent-ask-end", id: card, outcome: "answered", ts: 2 });
    answer();
    await settle();
    expect(recorded(a.id, "plan-read")).toHaveLength(5);
    expect(recorded(a.id, "handoff-proposed")).toHaveLength(0);
  });

  test("one piece, no card for that plan, or a list already there: nothing is read", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail", mode: "plan" });
    planReader.fn = () => [TWO[0]!];
    cardOn(a.id, ".toyon/plans/1.md");
    w.hub.emit("planUnsplit", a.id, PLAN, ".toyon/plans/1.md");
    await settle();
    expect(recorded(a.id, "handoff-proposed")).toHaveLength(0);
    planReader.fn = () => TWO;
    w.hub.emit("planUnsplit", a.id, PLAN, ".toyon/plans/9.md");
    await settle();
    expect(recorded(a.id, "handoff-proposed")).toHaveLength(0);
    // the agent handed one over meanwhile: Toyon's read is not a second list
    await call(a.id, piece());
    w.hub.emit("planUnsplit", a.id, PLAN, ".toyon/plans/1.md");
    await settle();
    expect(recorded(a.id, "handoff-proposed")).toHaveLength(1);
    expect(lastProposal(a.id).by).toBeUndefined();
  });

  test("not now with words tells the agent once its turn ends", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    await call(a.id, piece({ title: "One" }), piece({ title: "Two", plan: "Two." }));
    const id = lastProposal(a.id).id;
    const before = agentOf(a.id).sent.length;
    // the agent may still be on the turn that handed off: the words wait for it to end
    agentOf(a.id).status = "working";
    await w.handoff.answer(a.id, id, false, "  merge the two ");
    const back = recorded(a.id, "handoff-declined").at(-1);
    expect(back).toMatchObject({ id, note: "merge the two" });
    expect(back).not.toHaveProperty("reason");
    await settle();
    expect(agentOf(a.id).sent).toHaveLength(before);
    agentOf(a.id).status = "idle";
    w.hub.emit("agentStatus", a.id, "idle");
    await until(() => agentOf(a.id).sent.length === before + 1);
    const told = agentOf(a.id).sent.at(-1)!;
    expect(told.asked?.kind).toBe("news");
    expect(told.keepCards).toBe(true);
    expect(told.text).toContain('"One", "Two"');
    expect(told.text).toContain("They added: merge the two");
  });

  test("go on Toyon's own card starts the agent on a piece kept here, with the note on the go", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    await call(
      a.id,
      piece({ title: "Mine", plan: "I do this.", where: "here" }),
      piece({ title: "After mine", after: "this" }),
    );
    const id = lastProposal(a.id).id;
    const before = agentOf(a.id).sent.length;
    // the card goes up as the handoff call answers, so the agent may still be on that turn: the
    // message waits for it to end rather than steer into it
    agentOf(a.id).status = "working";
    await w.handoff.answer(a.id, id, true, "  carefully ");
    expect(recorded(a.id, "handoff-go").at(-1)).toMatchObject({ id, note: "carefully" });
    await settle();
    expect(agentOf(a.id).sent).toHaveLength(before);
    agentOf(a.id).status = "idle";
    w.hub.emit("agentStatus", a.id, "idle");
    await until(() => agentOf(a.id).sent.length === before + 1);
    const told = agentOf(a.id).sent.at(-1)!;
    expect(told.asked?.kind).toBe("news");
    expect(told.keepCards).toBe(true);
    expect(told.text).toContain('Do "Mine" here, and only that.');
    expect(told.text).toContain("The person added: carefully");
    expect(told.text).toContain('"After mine" waits for');
    // a piece here that waits for a sibling waits for its landing, not for this go
    const b = await w.worktrees.create(repoId, "task", { title: "Other" });
    await call(b.id, piece({ title: "Theirs" }), piece({ title: "Mine later", where: "here", after: "Theirs" }));
    const sentBefore = agentOf(b.id).sent.length;
    await w.handoff.answer(b.id, lastProposal(b.id).id, true);
    await settle();
    expect(agentOf(b.id).sent).toHaveLength(sentBefore);
    expect(outcomesOf(b.id)[1]).toEqual({ pieceId: "p2", fate: "here", after: "Theirs" });
    expect(w.state.worktree(b.id)!.watches).toHaveLength(1);
    // the sibling it waited for was skipped: nothing to wait for, so the piece here starts now
    const c = await w.worktrees.create(repoId, "task", { title: "Third" });
    await call(c.id, piece({ title: "Theirs" }), piece({ title: "Mine later", where: "here", after: "Theirs" }));
    const skipped = lastProposal(c.id).id;
    w.handoff.fate(c.id, skipped, "p1", "skip");
    await w.handoff.answer(c.id, skipped, true);
    await settle();
    expect(outcomesOf(c.id)[1]).toEqual({ pieceId: "p2", fate: "here" });
    expect(w.state.worktree(c.id)!.watches).toBeUndefined();
    expect(agentOf(c.id).sent.at(-1)?.text).toContain('Do "Mine later" here, and only that.');
  });

  test("a list with nothing here leaves the agent on its own work: no stop in the reply, no turn on the go, and a piece moved here is told once its turn ends", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    // the go on such a list starts no turn, so a reply that stopped the agent would strand the
    // work it already had
    expect(await call(a.id, piece())).toEqual({ text: SHOWN_AWAY });
    const before = agentOf(a.id).sent.length;
    await w.handoff.answer(a.id, lastProposal(a.id).id, true);
    await settle();
    expect(agentOf(a.id).sent).toHaveLength(before);
    // the person kept the piece here while the agent was still on its own work
    expect(await call(a.id, piece({ title: "Badge" }))).toEqual({ text: SHOWN_AWAY });
    const moved = lastProposal(a.id).id;
    agentOf(a.id).status = "working";
    w.handoff.fate(a.id, moved, "p1", "here");
    await w.handoff.answer(a.id, moved, true);
    await settle();
    expect(agentOf(a.id).sent).toHaveLength(before);
    agentOf(a.id).status = "idle";
    w.hub.emit("agentStatus", a.id, "idle");
    await until(() => agentOf(a.id).sent.length === before + 1);
    expect(agentOf(a.id).sent.at(-1)?.text).toContain('Do "Badge" here, and only that.');
  });

  test("siblings landing during a turn make one wake once it ends, unless a prompt carried the news or the origin landed", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    await call(
      a.id,
      piece({ title: "Theirs" }),
      piece({ title: "Also theirs" }),
      piece({ title: "Mine later", plan: "After.", where: "here", after: "Theirs" }),
      piece({ title: "Mine last", plan: "Last.", where: "here", after: "Also theirs" }),
    );
    await w.handoff.answer(a.id, lastProposal(a.id).id, true);
    const theirs = madeTitled("Theirs")!;
    const also = madeTitled("Also theirs")!;
    expect(w.state.worktree(a.id)!.watches).toEqual([
      { id: theirs.id, as: "await", pieces: ["Mine later"] },
      { id: also.id, as: "await", pieces: ["Mine last"] },
    ]);
    const before = agentOf(a.id).sent.length;
    agentOf(a.id).status = "working";
    // the branches settle a moment after the create, and the wake names them
    await until(() => theirs.branch === "toyon/theirs" && also.branch === "toyon/also-theirs");
    w.hub.emit("landed", theirs.id);
    w.hub.emit("landed", also.id);
    await until(() => w.state.worktree(a.id)!.watches === undefined);
    await settle();
    // the origin made the siblings and its own work waited for them: told once each, as the wait
    // that ended, with the pieces that waited; the wake waits for the turn to end
    expect(recorded(a.id, "piece-landed")).toHaveLength(2);
    expect(recorded(a.id, "piece-landed")[0]).toMatchObject({
      worktreeId: theirs.id,
      branch: theirs.branch,
      same: true,
      awaited: true,
      pieces: ["Mine later"],
      // the session reads this off the note and starts the agent once it is at rest
      wake: true,
    });
    expect(agentOf(a.id).sent).toHaveLength(before);
    agentOf(a.id).status = "idle";
    w.hub.emit("agentStatus", a.id, "idle");
    await until(() => agentOf(a.id).sent.length === before + 1);
    // both landings in the one message, since the first wake's message would make the second read as told
    const woke = agentOf(a.id).sent.at(-1)!;
    expect(woke.text).toContain(`"Theirs" (${theirs.branch}), has landed`);
    expect(woke.text).toContain(`"Also theirs" (${also.branch}), has landed`);
    expect(woke.text).toContain('Do "Mine later", "Mine last" here now, and only those.');
    expect(woke.asked?.why).toBe('to start "Mine later" and "Mine last", which waited for them');
    expect(woke.asked?.from?.map((f) => f.title)).toEqual(["Theirs", "Also theirs"]);
    await settle();
    expect(agentOf(a.id).sent).toHaveLength(before + 1);
    // a message sent during the turn carried the note on its prompt: nothing more goes
    const b = await w.worktrees.create(repoId, "task", { title: "Other" });
    await call(b.id, piece({ title: "Theirs too" }), piece({ title: "Mine", where: "here", after: "Theirs too" }));
    await w.handoff.answer(b.id, lastProposal(b.id).id, true);
    const sentBefore = agentOf(b.id).sent.length;
    agentOf(b.id).status = "working";
    w.hub.emit("landed", madeTitled("Theirs too")!.id);
    await until(() => w.state.worktree(b.id)!.watches === undefined);
    agentOf(b.id).note({ type: "user-message", text: "go on", ts: Date.now() });
    agentOf(b.id).status = "idle";
    w.hub.emit("agentStatus", b.id, "idle");
    await settle();
    expect(agentOf(b.id).sent).toHaveLength(sentBefore);
    // the origin landed while its turn ran: nothing to start
    const c = await w.worktrees.create(repoId, "task", { title: "Third" });
    await call(c.id, piece({ title: "Theirs three" }), piece({ title: "Mine", where: "here", after: "Theirs three" }));
    await w.handoff.answer(c.id, lastProposal(c.id).id, true);
    const sentC = agentOf(c.id).sent.length;
    agentOf(c.id).status = "working";
    w.hub.emit("landed", madeTitled("Theirs three")!.id);
    await until(() => w.state.worktree(c.id)!.watches === undefined);
    w.state.worktree(c.id)!.landed = true;
    agentOf(c.id).status = "idle";
    w.hub.emit("agentStatus", c.id, "idle");
    await settle();
    expect(agentOf(c.id).sent).toHaveLength(sentC);
  });

  test("parts built here that wait for this worktree's own landing start one per landing, in list order", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    await until(() => a.branch === "toyon/rail");
    const before = agentOf(a.id).sent.length;
    await call(
      a.id,
      piece({ title: "Part 1", plan: "One.", where: "here" }),
      piece({ title: "Part 2", plan: "Two.", where: "here", after: "this" }),
      piece({ title: "Part 3", plan: "Three.", where: "here", after: a.branch }),
    );
    await w.handoff.answer(a.id, lastProposal(a.id).id, true);
    expect(outcomesOf(a.id)).toEqual([
      { pieceId: "p1", fate: "here" },
      { pieceId: "p2", fate: "here", after: a.branch, own: true },
      { pieceId: "p3", fate: "here", after: a.branch, own: true },
    ]);
    // one watch on its own id: the parts are a line, in the order the list gave them
    const watches = () => w.state.worktree(a.id)!.watches;
    expect(watches()).toEqual([{ id: a.id, as: "await", pieces: ["Part 2", "Part 3"] }]);
    // the go starts the agent on the part with nothing to wait for, and says who starts the rest
    await until(() => agentOf(a.id).sent.length === before + 1);
    const told = agentOf(a.id).sent.at(-1)!.text;
    expect(told).toContain(
      'Do "Part 1", "Part 2" (once this worktree lands), "Part 3" (once this worktree lands) here, and only that.',
    );
    expect(told).toContain("Toyon starts you on it then, one piece per landing in list order.");
    // The first landing. The row is at rest with its work on main, which stops every other
    // landing from starting it and is the very thing this part waited for.
    await land(a.id, "one.txt");
    await w.worktrees.tree.refresh(a.id);
    expect(w.handoff.atRest(a.id)).toBe(true);
    await until(() => agentOf(a.id).sent.length === before + 2);
    expect(recorded(a.id, "piece-landed")).toHaveLength(1);
    expect(recorded(a.id, "piece-landed")[0]).toMatchObject({
      worktreeId: a.id,
      same: true,
      awaited: true,
      own: true,
      pieces: ["Part 2"],
      wake: true,
    });
    const woke = agentOf(a.id).sent.at(-1)!;
    expect(woke.text).toBe(
      'This worktree\'s own work has landed on this project\'s main, which your own piece "Part 2" waited for; its branch restarted from main, so the piece starts on a fresh branch. Do "Part 2" here now, and only that.',
    );
    expect(woke.asked).toEqual({ kind: "news", why: 'to start "Part 2", which waited for this worktree to land' });
    // the part after it stays in the line for the landing after this one
    expect(watches()).toEqual([{ id: a.id, as: "await", pieces: ["Part 3"] }]);
    await settle();
    expect(agentOf(a.id).sent).toHaveLength(before + 2);
    await land(a.id, "two.txt");
    await until(() => agentOf(a.id).sent.length === before + 3);
    expect(agentOf(a.id).sent.at(-1)!.text).toContain('Do "Part 3" here now, and only that.');
    expect(watches()).toBeUndefined();
    // the line is empty: a landing after it is no news to the worktree that landed
    await land(a.id, "three.txt");
    await settle();
    expect(recorded(a.id, "piece-landed")).toHaveLength(2);
    expect(agentOf(a.id).sent).toHaveLength(before + 3);
    // a part the person moved to a worktree of its own is queued behind this branch as any
    // other, and is no wait of the origin's
    const b = await w.worktrees.create(repoId, "task", { title: "Other" });
    await until(() => b.branch === "toyon/other");
    await call(
      b.id,
      piece({ title: "First", plan: "One.", where: "here" }),
      piece({ title: "Then", plan: "Two.", where: "here", after: "this" }),
    );
    const moved = lastProposal(b.id).id;
    w.handoff.fate(b.id, moved, "p2", "worktree");
    await w.handoff.answer(b.id, moved, true);
    expect(outcomesOf(b.id)[1]).toEqual({ pieceId: "p2", fate: "worktree", after: b.branch });
    expect(w.state.worktree(b.id)!.watches).toBeUndefined();
    expect(w.state.worktree(b.id)!.queued?.map((q) => q.title)).toEqual(["Then"]);
    // a worktree behind a part that waits for the landing is made by the landing after the one
    // that starts the part: the first puts none of the part on main
    const c = await w.worktrees.create(repoId, "task", { title: "Third" });
    await until(() => c.branch === "toyon/third");
    await call(
      c.id,
      piece({ title: "Core", plan: "One.", where: "here" }),
      piece({ title: "Flag", plan: "Two.", where: "here", after: "this" }),
      piece({ title: "Flag docs", plan: "Three.", after: "Flag" }),
      piece({ title: "Core docs", plan: "Four.", after: "Core" }),
    );
    await w.handoff.answer(c.id, lastProposal(c.id).id, true);
    expect(w.state.worktree(c.id)!.queued?.map((q) => [q.title, q.after])).toEqual([
      ["Flag docs", { id: c.id, part: "Flag" }],
      ["Core docs", { id: c.id }],
    ]);
    await land(c.id, "core.txt");
    await until(() => madeTitled("Core docs") !== undefined);
    await until(() => w.state.worktree(c.id)!.watches === undefined);
    await settle();
    expect(madeTitled("Flag docs")).toBeUndefined();
    expect(w.state.worktree(c.id)!.queued?.map((q) => q.title)).toEqual(["Flag docs"]);
    await land(c.id, "flag.txt");
    await until(() => madeTitled("Flag docs") !== undefined);
    expect(w.state.worktree(c.id)!.queued).toBeUndefined();
  });

  test("a here piece behind a piece still queued is recorded on it, and waits for the worktree it becomes", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    const x = await w.worktrees.create(repoId, "task", { title: "Composer" });
    await call(
      a.id,
      piece({ title: "First", after: x.branch }),
      piece({ title: "Second", after: "First" }),
      piece({ title: "Mine", plan: "Then this.", where: "here", after: "Second" }),
    );
    await w.handoff.answer(a.id, lastProposal(a.id).id, true);
    expect(outcomesOf(a.id)[2]).toEqual({ pieceId: "p3", fate: "here", after: "Second" });
    // nothing to await yet: the wait sits on the queued piece until it is a worktree
    expect(w.state.worktree(a.id)!.watches).toBeUndefined();
    expect(w.state.worktree(a.id)!.queued!.map((q) => [q.title, q.heres])).toEqual([
      ["First", undefined],
      ["Second", ["Mine"]],
    ]);
    const before = agentOf(a.id).sent.length;
    w.hub.emit("landed", x.id);
    // the row is in before its branch has moved to the title; the queue is pointed at it after
    await until(() => w.state.worktree(a.id)!.queued?.some((q) => "id" in q.after) === true);
    expect(madeTitled("First")!.branch).toBe("toyon/first");
    w.hub.emit("landed", madeTitled("First")!.id);
    await until(() => madeTitled("Second") !== undefined);
    const second = madeTitled("Second")!;
    await until(() => w.state.worktree(a.id)!.watches !== undefined);
    // by id alone: the branch is the worktree's own to settle, and the wait holds whenever it does
    expect(w.state.worktree(a.id)!.watches).toEqual([{ id: second.id, as: "await", pieces: ["Mine"] }]);
    await settle();
    expect(agentOf(a.id).sent).toHaveLength(before);
    // the branch moves after the wait was recorded, as the namer moves a provisional one: the
    // landing still finds the wait and releases it
    await w.worktrees.rename(second.id, "Second again");
    expect(second.branch).toBe("toyon/second-again");
    w.hub.emit("landed", second.id);
    await until(() => agentOf(a.id).sent.length === before + 1);
    expect(agentOf(a.id).sent.at(-1)!.text).toContain('Do "Mine" here now, and only that.');
  });

  test("a plan's yes is said before it is acted on, from where the pieces stand; the go itself sends nothing", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail", mode: "plan" });
    const x = await w.worktrees.create(repoId, "task", { title: "Composer" });
    await call(
      a.id,
      piece({ title: "Mine", plan: "I do this.", where: "here" }),
      piece(),
      piece({ title: "After mine", after: "this" }),
      piece({ title: "Mine later", plan: "Then.", where: "here", after: x.branch }),
    );
    const id = lastProposal(a.id).id;
    // read while the list is open: nothing is made yet, and nothing is written by the reading
    const says = w.handoff.says(a.id, id)!;
    expect(says).toContain("Toyon acted on the pieces you handed over with the plan's approval");
    expect(says).toContain('"Rail fixes" started in a sibling worktree of this project');
    expect(says).toContain(`"After mine" waits for ${a.branch} to land and then starts in its own worktree`);
    expect(says).toContain(`Do "Mine", "Mine later" (once ${x.branch} lands) here, and only that.`);
    expect(madeTitled("Rail fixes")).toBeUndefined();
    expect(w.state.worktree(a.id)!.queued).toBeUndefined();
    // a piece the person moved is said as it stands, and a wait whose branch has landed is none:
    // the agent told to wait for it would wait for a landing that is not coming
    w.handoff.fate(a.id, id, "p2", "skip");
    w.state.worktree(x.id)!.landed = true;
    const moved = w.handoff.says(a.id, id)!;
    expect(moved).toContain('"Rail fixes" was skipped by the person');
    expect(moved).toContain('Do "Mine", "Mine later" here, and only that.');
    const before = agentOf(a.id).sent.length;
    w.hub.emit("handoffDecided", a.id, id, true);
    await until(() => recorded(a.id, "handoff").length === 1);
    await settle();
    // the plan card's answer carried the word: the go is no message of its own
    expect(agentOf(a.id).sent).toHaveLength(before);
    // a closed list says nothing, and neither does one whose every piece is the agent's own
    expect(w.handoff.says(a.id, id)).toBeUndefined();
    const b = await w.worktrees.create(repoId, "task", { title: "Other", mode: "plan" });
    await call(b.id, piece({ title: "All mine", where: "here" }));
    expect(w.handoff.says(b.id, lastProposal(b.id).id)).toBeUndefined();
    // unless a part of it waits for this worktree to land: the agent is told Toyon starts it
    const d = await w.worktrees.create(repoId, "task", { title: "Parts", mode: "plan" });
    await call(
      d.id,
      piece({ title: "Part 1", where: "here" }),
      piece({ title: "Part 2", where: "here", after: "this" }),
    );
    expect(w.handoff.says(d.id, lastProposal(d.id).id)).toBe(
      'Toyon acted on the pieces you handed over with the plan\'s approval. Do "Part 1", "Part 2" (once this worktree lands) here, and only that. A piece that waits for this worktree is not yours to start: the person lands what is here first, and Toyon starts you on it then, one piece per landing in list order.',
    );
    // a piece behind one this go would make waits for a worktree with no row yet: said as
    // waiting, by that piece's title, never as started
    const c = await w.worktrees.create(repoId, "task", { title: "Third", mode: "plan" });
    await call(
      c.id,
      piece({ title: "First" }),
      piece({ title: "Second", after: "First" }),
      piece({ title: "Mine", where: "here", after: "Second" }),
    );
    const chained = w.handoff.says(c.id, lastProposal(c.id).id)!;
    expect(chained).toContain('"First" started in a sibling worktree of this project');
    expect(chained).toContain('"Second" waits for First to land and then starts in its own worktree');
    expect(chained).toContain('Do "Mine" (once Second lands) here, and only that.');
    expect(chained).not.toContain('"First", "Second" started');
  });
});

describe("chains", () => {
  test("a piece after another on the list waits for that one's worktree: made at go, then at each landing in turn", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    await until(() => a.branch === "toyon/rail");
    await call(
      a.id,
      piece({ title: "First", plan: "One." }),
      piece({ title: "Second", plan: "Two.", after: "First" }),
      piece({ title: "Third", plan: "Three.", after: "second" }),
    );
    const proposed = lastProposal(a.id);
    expect(proposed.pieces.map((p) => p.after)).toEqual([undefined, { piece: "p1" }, { piece: "p2" }]);
    await w.handoff.answer(a.id, proposed.id, true);
    const first = madeTitled("First")!;
    expect(outcomesOf(a.id)).toEqual([
      { pieceId: "p1", fate: "worktree", worktreeId: first.id, title: "First" },
      { pieceId: "p2", fate: "worktree", after: expect.any(String) },
      { pieceId: "p3", fate: "worktree", after: "Second" },
    ]);
    // by id alone: the namer moves a provisional sibling's branch to its title a moment later
    expect(w.state.worktree(a.id)!.queued!.map((q) => q.after)).toEqual([{ id: first.id }, { piece: "p2" }]);
    // the first lands: the second is made, born knowing what it waited for, and the third now
    // waits for the second's worktree. A made worktree's branch settles a moment after the make.
    await until(() => first.branch === "toyon/first");
    await land(first.id, "one.txt");
    await until(() => recorded(a.id, "piece-made").length === 1);
    const second = madeTitled("Second")!;
    expect(second.from).toMatchObject({ origin: { id: a.id } });
    expect(second.watches).toEqual([{ id: first.id, as: "after" }]);
    expect(w.state.worktree(a.id)!.queued!.map((q) => [q.pieceId, q.after])).toEqual([["p3", { id: second.id }]]);
    // the first lands again with a follow-up: the second hears so, and only the second
    expect(recorded(second.id, "piece-landed")).toHaveLength(0);
    await land(first.id, "two.txt");
    await until(() => recorded(second.id, "piece-landed").length === 1);
    expect(recorded(second.id, "piece-landed")[0]).toMatchObject({ title: "First", same: true, again: true });
    expect(recorded(a.id, "piece-landed").filter((e) => "again" in e)).toHaveLength(0);
    await until(() => second.branch === "toyon/second");
    await land(second.id, "three.txt");
    await until(() => recorded(a.id, "piece-made").length === 2);
    expect(madeTitled("Third")).toBeDefined();
    expect(w.state.worktree(a.id)!.queued).toBeUndefined();
  }, 30_000);

  test("after a piece kept here waits for this branch; after one skipped starts at once", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    await until(() => a.branch === "toyon/rail");
    await call(
      a.id,
      piece({ title: "Mine", plan: "Mine.", where: "here" }),
      piece({ title: "Second", plan: "Two.", after: "Mine" }),
      piece({ title: "Gone", plan: "Gone." }),
      piece({ title: "Fourth", plan: "Four.", after: "Gone" }),
    );
    const proposed = lastProposal(a.id);
    w.handoff.fate(a.id, proposed.id, "p3", "skip");
    await w.handoff.answer(a.id, proposed.id, true);
    expect(outcomesOf(a.id)).toMatchObject([
      { pieceId: "p1", fate: "here" },
      { pieceId: "p2", fate: "worktree", after: a.branch },
      { pieceId: "p3", fate: "skip" },
      { pieceId: "p4", fate: "worktree", worktreeId: madeTitled("Fourth")!.id },
    ]);
    // a piece waits only for one earlier on the list: not itself, not a later one
    const r = await call(a.id, piece({ title: "Self", plan: "s", after: "Self" }));
    expect(r.text).toContain("is this piece or a later one");
    const fwd = await call(
      a.id,
      piece({ title: "Early", plan: "e", after: "Late" }),
      piece({ title: "Late", plan: "l" }),
    );
    expect(fwd.text).toContain('"Late" is this piece or a later one');
  });
});

describe("another project", () => {
  test("a piece may name an open project: its worktree is made there, born with the text as its plan", async () => {
    const repoId = await registered();
    const acp = await otherProject("claude-agent-acp");
    const a = await w.worktrees.create(repoId, "task", { title: "Rail", mode: "ask" });
    await until(() => a.branch === "toyon/rail");
    expect(w.handoff.tool(a.id).description).toContain("name in `project`: claude-agent-acp");
    const r = await call(a.id, piece({ title: "Fix form", plan: "Fix the form field.", project: "claude" }));
    expect(r.isError).toBeUndefined();
    const proposed = lastProposal(a.id);
    expect(proposed.pieces[0]!.project).toEqual({ id: acp.id, name: "claude-agent-acp" });
    await w.handoff.answer(a.id, proposed.id, true, "and add a test");
    const b = w.state.worktrees.find((x) => x.repoId === acp.id && x.kind === "worktree")!;
    expect(b).toMatchObject({
      title: "Fix form",
      mode: "ask",
      plan: ".toyon/plans/1.md",
      from: { kind: "worktree", ref: a.branch, origin: { id: a.id, repoId } },
    });
    expect(outcomesOf(a.id)).toEqual([
      { pieceId: "p1", fate: "worktree", worktreeId: b.id, title: "Fix form", repoName: "claude-agent-acp" },
    ]);
    const first = agentOf(b.id).sent[0]!;
    expect(first.text).toContain("as work to continue in this project.");
    expect(first.text).toContain(`the worktree at ${a.path} (the project repo, on its branch ${a.branch})`);
    expect(first.handed).toMatchObject({ via: "plan", note: "and add a test", origin: { id: a.id, project: "repo" } });
    // the made worktree landing tells the origin, as a landing in another project
    await until(() => b.branch === "toyon/fix-form");
    const before = agentOf(a.id).sent.length;
    await land(b.id, "form.txt");
    await until(() => recorded(a.id, "piece-landed").length === 1);
    expect(recorded(a.id, "piece-landed")[0]).toMatchObject({
      worktreeId: b.id,
      repoName: "claude-agent-acp",
      subjects: ["add form.txt"],
    });
    expect(recorded(a.id, "piece-landed")[0]).not.toHaveProperty("same");
    // nothing in the origin was set to wait, and its agent is started all the same: handing the
    // work off was the ask, and the landing is the piece reporting back
    await until(() => agentOf(a.id).sent.length === before + 1);
    const woke = agentOf(a.id).sent.at(-1)!;
    expect(woke.text).toContain(
      'The work this worktree handed off, "Fix form" (toyon/fix-form), has landed on main in the project claude-agent-acp.',
    );
    expect(woke.text).toContain(
      "Compare what landed with the piece this chat wrote for it, which is in .toyon/plans/1.md, and say what is missing or different; if the landing holds the piece, say so in one line.",
    );
    expect(woke.asked).toEqual({
      kind: "news",
      why: "to check it against the piece written here",
      from: [{ id: b.id, title: "Fix form", project: "claude-agent-acp" }],
    });
    expect(woke.keepCards).toBe(true);
    // what it lands after that is its own follow-up: a note for the next prompt, and no start
    await land(b.id, "more.txt");
    await until(() => recorded(a.id, "piece-landed").length === 2);
    await settle();
    expect(agentOf(a.id).sent).toHaveLength(before + 1);
  });

  test("a piece landing starts no origin whose own work is done, until it is at work again", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    await call(a.id, piece({ title: "Theirs" }), piece({ title: "Theirs too" }));
    await w.handoff.answer(a.id, lastProposal(a.id).id, true);
    const [theirs, too] = [madeTitled("Theirs")!, madeTitled("Theirs too")!];
    await until(() => a.branch === "toyon/rail");
    await land(a.id, "rail.txt");
    await w.worktrees.tree.refresh(a.id);
    expect(w.state.worktree(a.id)).toMatchObject({ landed: true });
    // at rest: the row is told, and nothing starts in a worktree whose work is on main
    const before = agentOf(a.id).sent.length;
    w.hub.emit("landed", theirs.id);
    await until(() => recorded(a.id, "piece-landed").length === 1);
    await settle();
    expect(agentOf(a.id).sent).toHaveLength(before);
    // files in its tree are new work, as they are for a send: the next piece to land starts it
    writeFileSync(join(a.path, "more.txt"), "x\n");
    await w.worktrees.tree.refresh(a.id);
    w.hub.emit("landed", too.id);
    await until(() => agentOf(a.id).sent.length === before + 1);
    expect(agentOf(a.id).sent.at(-1)!.text).toContain('The work this worktree handed off, "Theirs too"');
  });

  test("the own project, an unknown one and a `here` piece with a project are refused in words", async () => {
    const repoId = await registered();
    await otherProject("claude-agent-acp");
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    expect((await call(a.id, piece({ project: "repo" }))).text).toContain("this worktree's own project");
    expect((await call(a.id, piece({ project: "nope" }))).text).toContain('no open project is called "nope"');
    expect((await call(a.id, piece({ where: "here", project: "claude-agent-acp" }))).text).toContain("names a project");
  });

  test("the verb aimed at another project asks the agent for one piece naming it by path, else raises the card from the words", async () => {
    const repoId = await registered();
    const acp = await otherProject("claude-agent-acp");
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    await w.handoff.ask(a.id, acp.id, "fix the form");
    const asked = agentOf(a.id).sent.at(-1)!;
    expect(asked.asked).toEqual({ kind: "handoff", why: "a new worktree in claude-agent-acp" });
    expect(asked.text).toContain(`\`project\` to "${acp.path}"`);
    expect(asked.text).toContain("The user's own words for what it should do: fix the form");
    agentOf(a.id).mcpTools = false;
    await w.handoff.ask(a.id, acp.id, "fix the form");
    expect(lastProposal(a.id).pieces[0]).toMatchObject({ title: "Fix the form", project: { id: acp.id } });
  });
});

describe("a new project", () => {
  // the project's first commit is made with git's global identity, which is the test's own here:
  // the developer's config is neither depended on nor written to
  const IDENTITY = "[user]\n\tname = t\n\temail = t@t\n[commit]\n\tgpgsign = false\n";
  let configDir = "";
  let savedConfig: string | undefined;
  const gitConfig = (content: string) => writeFileSync(join(configDir, "gitconfig"), content);
  beforeEach(() => {
    configDir = mkdtempSync(join(tmpdir(), "toyon-cfg-"));
    gitConfig(IDENTITY);
    savedConfig = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = join(configDir, "gitconfig");
  });
  afterEach(() => {
    if (savedConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = savedConfig;
    rmSync(configDir, { recursive: true, force: true });
  });

  /** the folder the world's project sits in, which is where a new one goes beside it; the
   * world's cleanup takes it, and whatever was made in it */
  const parentOf = (repoId: string) => dirname(w.state.repo(repoId)!.path);
  const builder = (over: Partial<RawPiece> = {}) =>
    piece({ title: "Site builder", plan: "Lift builder/ out of this project.", newProject: "site-builder", ...over });

  /** a service whose worktrees are made by `create`, on the world's own records and registry */
  const serviceWith = (create: HandoffDeps["create"]) =>
    new HandoffService({
      state: w.state,
      hub: w.hub,
      runtime: w.runtime,
      attachments: w.attachments,
      create,
      prompted: () => {},
      counts: () => undefined,
      reader: async () => null,
      archivedTitle: () => undefined,
      project: {
        plan: (opts) => w.repos.planNew(opts),
        make: (opts) => w.repos.create({ ...opts, mode: "create", forPiece: true }),
        unmake: (id) => w.repos.unmake(id),
      },
    });

  test("a piece may name a project that does not exist: go makes it beside the others and starts its first worktree", async () => {
    const repoId = await registered();
    const parent = parentOf(repoId);
    const a = await w.worktrees.create(repoId, "task", { title: "Rail", mode: "ask" });
    await until(() => a.branch === "toyon/rail");
    expect(w.handoff.tool(a.id).description).toContain("or of a new project Toyon makes");
    const r = await call(a.id, builder({ newProject: "  site-builder " }));
    expect(r.isError).toBeUndefined();
    // none of it is this worktree's, so the agent goes on with its own work
    expect(r.text).toBe(SHOWN_AWAY);
    const proposed = lastProposal(a.id);
    expect(proposed.pieces[0]!.project).toEqual({ name: "site-builder", parent });
    // proposed is not made: nothing is on disk or on record until the person says go
    expect(existsSync(join(parent, "site-builder"))).toBe(false);
    expect(w.state.repos).toHaveLength(1);
    await w.handoff.answer(a.id, proposed.id, true, "keep it one file");
    const repo = w.state.repos.find((x) => x.name === "site-builder")!;
    expect(repo).toMatchObject({ path: join(parent, "site-builder"), made: "folder", forPiece: true });
    expect(sh(repo.path, GIT, "rev-list", "--count", "HEAD")).toBe("1");
    const b = w.state.worktrees.find((x) => x.repoId === repo.id && x.kind === "worktree")!;
    expect(b).toMatchObject({
      title: "Site builder",
      mode: "ask",
      plan: ".toyon/plans/1.md",
      from: { kind: "worktree", ref: a.branch, origin: { id: a.id, repoId } },
    });
    expect(readFileSync(join(b.path, ".toyon/plans/1.md"), "utf8")).toContain("Lift builder/ out of this project.");
    expect(outcomesOf(a.id)).toEqual([
      { pieceId: "p1", fate: "worktree", worktreeId: b.id, title: "Site builder", repoName: "site-builder" },
    ]);
    const first = agentOf(b.id).sent[0]!;
    expect(first.text).toContain(
      "as the first work of this project, which Toyon made for it a moment ago: main holds one empty commit and nothing else.",
    );
    expect(first.text).toContain(`the worktree at ${a.path} (the project repo, on its branch ${a.branch})`);
    expect(first.handed).toMatchObject({
      via: "plan",
      note: "keep it one file",
      origin: { id: a.id, project: "repo" },
    });
  });

  test("the origin's own piece may wait for the new project's worktree, and is started when it lands there", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    await until(() => a.branch === "toyon/rail");
    const r = await call(
      a.id,
      builder(),
      piece({ title: "Use it", plan: "Install the builder.", where: "here", after: "Site builder" }),
    );
    expect(r.text).toBe(SHOWN);
    await w.handoff.answer(a.id, lastProposal(a.id).id, true);
    const b = madeTitled("Site builder")!;
    expect(w.state.repo(b.repoId)!.name).toBe("site-builder");
    expect(w.state.worktree(a.id)!.watches).toEqual([{ id: b.id, as: "await", pieces: ["Use it"] }]);
    await until(() => b.branch === "toyon/site-builder");
    const before = agentOf(a.id).sent.length;
    await land(b.id, "site.ts");
    await until(() => recorded(a.id, "piece-landed").length === 1);
    expect(recorded(a.id, "piece-landed")[0]).toMatchObject({
      worktreeId: b.id,
      repoName: "site-builder",
      pieces: ["Use it"],
    });
    expect(recorded(a.id, "piece-landed")[0]).not.toHaveProperty("same");
    await until(() => agentOf(a.id).sent.length === before + 1);
    expect(agentOf(a.id).sent.at(-1)!.text).toContain("Use it");
  });

  test("what cannot be a new project is refused in words, before the person is asked", async () => {
    const repoId = await registered();
    const parent = parentOf(repoId);
    await otherProject("claude-agent-acp");
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    const said = async (...pieces: RawPiece[]) => {
      const r = await call(a.id, ...pieces);
      expect(r.isError).toBe(true);
      return r.text;
    };
    expect(await said(builder({ project: "claude-agent-acp" }))).toBe(
      'Piece 1 ("Site builder") names both `project` and `newProject`; one or the other.',
    );
    // the same name in both, which no open project has: still told it named both
    expect(await said(builder({ project: "site-builder" }))).toContain("names both `project` and `newProject`");
    expect(await said(builder({ where: "here" }))).toContain(
      "names a new project, which only a `worktree` piece takes.",
    );
    expect(await said(builder({ where: "send", to: "x" }))).toContain("which only a `worktree` piece takes.");
    expect(await said(builder({ after: "this" }))).toContain(
      "names a new project and an `after`. A new project is made when the person says go",
    );
    expect(await said(builder({ newProject: "my project" }))).toBe(
      'Piece 1 ("Site builder") names a new project, but a project name cannot contain spaces.',
    );
    expect(await said(builder({ newProject: "../up" }))).toContain("cannot contain a slash");
    // a name that would read as another on the card: a filler, a blank cell, a direction override
    for (const cp of [0x3164, 0x2800, 0x200b, 0x202e, 0xfe0f]) {
      expect(await said(builder({ newProject: `site${String.fromCodePoint(cp)}builder` }))).toBe(
        'Piece 1 ("Site builder") names a new project, but a name you propose cannot contain invisible characters.',
      );
    }
    expect(await said(builder({ newProject: "Claude-Agent-ACP" }))).toContain(
      "which is already open in Toyon; name it in `project`.",
    );
    expect(await said(builder({ newProject: "repo" }))).toContain("which is this worktree's own project");
    expect(await said(builder(), builder({ title: "Its docs", newProject: "Site-Builder" }))).toBe(
      'Piece 2 ("Its docs") names the new project "Site-Builder", which the list already has a piece for. A new project starts with one worktree; what follows is that worktree\'s to hand on, or a `here` piece that waits for it.',
    );
    mkdirSync(join(parent, "taken"));
    expect(await said(builder({ newProject: "taken" }))).toBe(
      `Piece 1 ("Site builder") names a new project that cannot be made: ${join(parent, "taken")} already exists. If that folder is the project, the person opens it in Toyon and you name it in \`project\`; else pick another name.`,
    );
    // nothing was proposed, and nothing was made by asking
    expect(recorded(a.id, "handoff-proposed")).toHaveLength(0);
    expect(existsSync(join(parent, "site-builder"))).toBe(false);
  });

  test("a piece for another project is never done here, whichever way the press arrives", async () => {
    const repoId = await registered();
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    await call(a.id, builder());
    const proposed = lastProposal(a.id);
    expect(() => w.handoff.fate(a.id, proposed.id, "p1", "here")).toThrow(
      "A piece for another project starts there or is skipped",
    );
    w.handoff.fate(a.id, proposed.id, "p1", "skip");
    await w.handoff.answer(a.id, proposed.id, true);
    expect(outcomesOf(a.id)).toEqual([{ pieceId: "p1", fate: "skip" }]);
    expect(w.state.repos).toHaveLength(1);
  });

  test("a folder that turned up between the card and the go fails that piece alone", async () => {
    const repoId = await registered();
    const parent = parentOf(repoId);
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    await call(a.id, builder(), piece({ title: "Theirs" }));
    mkdirSync(join(parent, "site-builder"));
    await w.handoff.answer(a.id, lastProposal(a.id).id, true);
    const theirs = madeTitled("Theirs")!;
    expect(outcomesOf(a.id)).toEqual([
      { pieceId: "p1", fate: "worktree", error: `${join(parent, "site-builder")} already exists` },
      { pieceId: "p2", fate: "worktree", worktreeId: theirs.id, title: "Theirs" },
    ]);
    expect(w.state.repos).toHaveLength(1);
  });

  test("git with no name and email is found when the project is made: that piece fails and nothing is left", async () => {
    const repoId = await registered();
    const parent = parentOf(repoId);
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    gitConfig("[commit]\n\tgpgsign = false\n");
    // proposed all the same: a folder that is not a repository cannot say what git would use in one
    expect((await call(a.id, builder())).isError).toBeUndefined();
    await w.handoff.answer(a.id, lastProposal(a.id).id, true);
    expect(outcomesOf(a.id)).toEqual([
      {
        pieceId: "p1",
        fate: "worktree",
        error: "git needs your name and email before it can commit: set user.name and user.email in your git config",
      },
    ]);
    expect(w.state.repos).toHaveLength(1);
    expect(existsSync(join(parent, "site-builder"))).toBe(false);
  });

  test("a project made for a worktree that could not be made is taken back", async () => {
    const repoId = await registered();
    const parent = parentOf(repoId);
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    const handoff = serviceWith(async () => {
      throw new UserError("no free port");
    });
    await handoff.call(a.id, { pieces: [builder()] });
    await handoff.answer(a.id, lastProposal(a.id).id, true);
    expect(outcomesOf(a.id)).toEqual([{ pieceId: "p1", fate: "worktree", error: "no free port" }]);
    expect(w.state.repos).toHaveLength(1);
    expect(existsSync(join(parent, "site-builder"))).toBe(false);
  });

  test("once its worktree is on record the project stays, and the failure says where it is", async () => {
    const repoId = await registered();
    const parent = parentOf(repoId);
    const a = await w.worktrees.create(repoId, "task", { title: "Rail" });
    const handoff = serviceWith(async (id, prompt, opts) => {
      await w.worktrees.create(id, prompt, opts);
      throw new UserError("the agent would not start");
    });
    await handoff.call(a.id, { pieces: [builder()] });
    await handoff.answer(a.id, lastProposal(a.id).id, true);
    const dir = join(parent, "site-builder");
    expect(outcomesOf(a.id)).toEqual([
      {
        pieceId: "p1",
        fate: "worktree",
        error: `the agent would not start; the project site-builder was made at ${dir} and is still open`,
      },
    ]);
    expect(w.state.repos.map((x) => x.name)).toEqual(["repo", "site-builder"]);
    expect(existsSync(join(dir, ".git"))).toBe(true);
  });
});
