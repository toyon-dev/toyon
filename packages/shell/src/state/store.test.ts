import { describe, expect, setSystemTime, test } from "bun:test";
import {
  type AgentEvent,
  type AgentInfo,
  type ArchivedWorktree,
  ATTACHMENT_LIMITS,
  type AttachmentInput,
  diskKey,
  type GitFileStatus,
  type GithubState,
  indexKey,
  MANAGED_NONE,
  nextNumbers,
  type OwnedWorktree,
  PROTOCOL_VERSION,
  type RepoInfo,
  type ShipOp,
  type TrunkStatus,
  type WorktreeInfo,
  type WorktreeStatus,
} from "@toyon/shared";
import type { Drawn, Shot } from "../surfaces/center/asks.ts";
import { type PickShotDeps, shootPick } from "../surfaces/center/pickShot.ts";
import { attachWidths, type WidthDeps } from "../surfaces/center/widths.ts";
import { openCard } from "../surfaces/chat/cards.ts";
import { openHandoff } from "../surfaces/chat/handoff.ts";
import { takeAutoSend } from "./actions/project.ts";
import { addToChat, attachMark, attachPick } from "./attach.ts";
import { createStore } from "./context.tsx";
import {
  agentAnswered,
  firstWaitAgent,
  firstWaitAuth,
  firstWaitMessage,
  firstWaitSent,
  firstWaitStage,
} from "./firstWait.ts";
import { openFromOutside } from "./openOutside.ts";
import { outBoxId, outBoxOf, readyToGo } from "./outbox.ts";
import { isUploading, settledInputs, tieOf, toInput } from "./pending.ts";
import { snapshotOf } from "./snapshot.ts";
import {
  type Action,
  archivedDrafts,
  asksSetup,
  BACK_MS,
  backFace,
  barCentre,
  bornFrom,
  centreKind,
  centreStream,
  changesTabShown,
  changesTabStep,
  chatChordAction,
  chatRepoOf,
  type Draft,
  type DropZone,
  type EditorDisk,
  type EditorView,
  EMPTY_LOCAL,
  firstRunBack,
  firstRunView,
  guestOf,
  hasPage,
  initialState,
  isBare,
  isChatCentred,
  isFirstRun,
  isGreenfield,
  isSubPicker,
  knownOf,
  localOf,
  NEW_PROJECT_BOX,
  type NewProjectState,
  newProjectState,
  type OpenFile,
  type OpenLoose,
  owedElsewhere,
  previewIdOf,
  previewReload,
  reducer,
  routeTarget,
  type State,
  type StoreServerMsg,
  sentAttachments,
  startsTurn,
  whatsNew,
  zenShowsFile,
} from "./store.ts";

// The reducer's rules the UI depends on and nothing else documents: which worktree becomes active,
// how agent events fold into chat items, when a preview reload is requested, overlay exclusivity,
// and that per-worktree records follow the worktree list.

const ME = "tab-1";

function wt(
  id: string,
  kind: "main" | "worktree" | "spare" = "worktree",
  createdBy?: string,
  repoId = "r",
  from?: WorktreeInfo["from"],
): WorktreeStatus {
  return {
    id,
    repoId,
    path: `/w/${id}`,
    name: id,
    branch: `toyon/${id}`,
    worktree: {
      id,
      repoId,
      path: `/w/${id}`,
      branch: `toyon/${id}`,
      kind,
      proxyPort: 1,
      title: id,
      createdAt: 0,
      ...(createdBy ? { createdBy } : {}),
      ...(from ? { from } : {}),
    },
    procs: [],
    agent: "idle",
    login: false,
  };
}

const initial = initialState({ clientId: ME });
const server = (msg: StoreServerMsg): Action => ({ a: "server", msg });
/** what fileSync hands the store once a read of `path` on worktree `a` lands */
const readInto = (
  path: string,
  disk: Partial<EditorDisk> = {},
  more: { ref?: string; error?: string } = {},
): Action => ({
  a: "editor-read",
  file: { worktreeId: "a", path, ...(more.ref ? { ref: more.ref } : {}) },
  disk: more.error
    ? null
    : { before: "", after: "", version: "v1", writable: true, binary: false, tooLarge: false, ...disk },
  ...(more.error ? { error: more.error } : {}),
});
/** what openFile dispatches, on worktree `a` unless the test says otherwise */
const opening = (v: Partial<OpenFile> & { path: string; seq: number }): Action => ({
  a: "open-file",
  v: { worktreeId: "a", focus: true, ...v },
});
/** a set-up project with a page to preview; `pageless` is one confirmed with nothing to run */
const repo = (id: string): RepoInfo => ({
  id,
  path: `/p/${id}`,
  name: id,
  defaultBranch: "main",
  config: { run: { web: "vite" } },
  configFile: ".toyon/settings.json",
  needsSetup: false,
});
const pageless = (id: string): RepoInfo => ({ ...repo(id), config: { run: {} } });
/** what the daemon says of each project's main checkout: `id` names main's record, which is a row
 * of its own only while the project has no spare to stand in for it */
const trunksOf = (rows: WorktreeStatus[], over: Partial<TrunkStatus> = {}): Record<string, TrunkStatus> =>
  Object.fromEntries(
    rows
      .filter((w) => w.worktree?.kind === "main")
      .map((w) => [w.repoId, { id: w.id, dirty: 0, empty: false, ...over }]),
  );
/** the stamps a daemon's hello carries, as the frames below move them */
const STAMPS = { rows: "w1", repos: "p1", visits: "v1", themes: "t1" };
const helloIn = (repos: RepoInfo[], ...w: WorktreeStatus[]): Action =>
  server({
    t: "hello",
    stamps: STAMPS,
    version: "0",
    machine: "box",
    install: "npm",
    macApp: null,
    registry: null,
    protocol: PROTOCOL_VERSION,
    repos,
    rows: w,
    trunks: trunksOf(w),
    themes: initial.themes,
    themePrefs: initial.themePrefs,
    agents: [],
    defaultAgent: "claude",
    agentChosen: true,
    home: "/home/t",
    folderDialog: false,
    keepAwake: null,
    remote: null,
    letIn: false,
    knocks: [],
    tailscale: { state: "not-installed", name: null, line: "" },
    machines: [],
    gitIdentity: true,
    person: null,
    github: null,
    pending: [],
    visits: {},
    self: null,
    update: null,
    globalInstall: null,
    drafts: {},
    attachments: {},
    managed: MANAGED_NONE,
  });
const hello = (...w: WorktreeStatus[]): Action => helloIn([], ...w);
/** a frame with every row: what the daemon sends when all of them moved, and the whole list */
const worktrees = (...w: WorktreeStatus[]): Action =>
  server({ t: "worktrees", ids: w.map((x) => x.id), rows: w, trunks: trunksOf(w), stamp: "w2" });
const repos = (...r: RepoInfo[]): Action => server({ t: "repos", repos: r, stamp: "p2" });
const agent = (id: string, event: AgentEvent): Action => server({ t: "agent", worktreeId: id, seq: 0, event });

function run(actions: Action[], from: State = initial): State {
  return actions.reduce(reducer, from);
}

describe("active worktree", () => {
  test("hello names the machine, for a shell that lists several", () => {
    expect(run([hello(wt("main", "main"))]).machine).toBe("box");
  });
  test("hello picks the first worktree when nothing is active", () => {
    expect(run([hello(wt("main", "main"), wt("a"))]).activeId).toBe("main");
  });

  test("with nothing remembered it lands on main, wherever the daemon lists it", () => {
    expect(run([hello(wt("a"), wt("main", "main"))]).activeId).toBe("main");
  });
  test("hello restores the worktree selected before a reload", () => {
    const s = run([hello(wt("main", "main"), wt("a"))], initialState({ clientId: ME, storedActive: "a" }));
    expect(s.activeId).toBe("a");
  });
  test("hello keeps the current selection if it still exists", () => {
    const s = run([hello(wt("main", "main"), wt("a")), { a: "activate", id: "a" }]);
    expect(run([hello(wt("main", "main"), wt("a"))], s).activeId).toBe("a");
  });
  test("a worktree this tab created steals focus (the prompt-spawns-a-tab moment)", () => {
    const s = run([hello(wt("main", "main"))]);
    expect(run([worktrees(wt("main", "main"), wt("fresh", "worktree", ME))], s).activeId).toBe("fresh");
  });
  test("a worktree created from another tab or the CLI does not", () => {
    const s = run([hello(wt("main", "main"))]);
    expect(run([worktrees(wt("main", "main"), wt("fresh", "worktree", "tab-2"))], s).activeId).toBe("main");
    expect(run([worktrees(wt("main", "main"), wt("cli"))], s).activeId).toBe("main");
  });
  test("the row a send moved onto is the one the centre carries the old app over; a hand's choice is not", () => {
    const s = run([hello(wt("main", "main"))]);
    const made = run([worktrees(wt("main", "main"), wt("fresh", "worktree", ME))], s);
    expect(made.carryTo).toBe("fresh");
    expect(run([worktrees(wt("main", "main"), wt("fresh", "worktree", "tab-2"))], s).carryTo).toBeNull();
    expect(run([{ a: "activate", id: "main" }], made).carryTo).toBeNull();
  });
  test("the first worktrees list after an empty state does not count as new", () => {
    expect(run([worktrees(wt("main", "main"), wt("a", "worktree", ME))]).activeId).toBe("main");
  });
  test("archiving the active worktree falls back to the first", () => {
    const s = run([hello(wt("main", "main"), wt("a")), { a: "activate", id: "a" }]);
    expect(run([worktrees(wt("main", "main"))], s).activeId).toBe("main");
  });
  test("the rows chosen by hand are the viewed walk, and a step back lands on the one before", () => {
    const s = run([
      hello(wt("main", "main"), wt("a"), wt("b")),
      { a: "activate", id: "a" },
      { a: "activate", id: "b" },
    ]);
    expect(s.viewed).toEqual({ ids: ["main", "a", "b"], at: 2 });
    const back = reducer(s, { a: "viewed-land", at: 1 });
    expect(back.activeId).toBe("a");
    expect(back.viewed).toEqual({ ids: ["main", "a", "b"], at: 1 });
    expect(back.screen).toBe("chat");
    expect(back.carryTo).toBeNull();
  });
  test("a choice made after a step back drops what was ahead, as a browser's does", () => {
    const s = run([
      hello(wt("main", "main"), wt("a"), wt("b")),
      { a: "activate", id: "a" },
      { a: "activate", id: "b" },
      { a: "viewed-land", at: 0 },
      { a: "activate", id: "b" },
    ]);
    expect(s.viewed).toEqual({ ids: ["main", "b"], at: 1 });
  });
  test("the selection a worktrees frame keeps valid is not a place anyone went", () => {
    const s = run([hello(wt("main", "main"), wt("a")), { a: "activate", id: "a" }]);
    const gone = run([worktrees(wt("main", "main"))], s);
    expect(gone.activeId).toBe("main");
    expect(gone.viewed).toEqual({ ids: ["main"], at: 0 });
  });
  test("a step onto a row that went in the meantime lands nowhere", () => {
    const s = run([hello(wt("main", "main"), wt("a")), { a: "activate", id: "a" }]);
    const held = { ...s, viewed: { ids: ["gone", "a"], at: 1 } };
    expect(reducer(held, { a: "viewed-land", at: 0 })).toBe(held);
  });
  test("activate closes the open file", () => {
    const s = run([hello(wt("main", "main"), wt("a")), opening({ worktreeId: "main", path: "x", seq: 1 })]);
    expect(s.editor).not.toBeNull();
    expect(reducer(s, { a: "activate", id: "a" }).editor).toBeNull();
  });
});

// The phone frame shows one screen at a time and the desk shows a row of docks, and the two are in
// one store. What keeps them from treading on each other is that `screen` moves only on something
// the person did to the selection, and that nothing moving it touches the layout: the docks are
// remembered per project and travel to the next window that opens it, so a phone that navigated
// through them would rearrange a desk nobody is sitting at.
describe("the phone's screen", () => {
  const panelFlags = (s: State) => ({ layout: s.layout, layouts: s.layouts });

  test("a reload on a row comes back to its chat, and a fresh launch to the list", () => {
    expect(initialState({ clientId: ME, storedActive: "a", storedPhoneRow: true }).screen).toBe("chat");
    expect(initialState({ clientId: ME, storedActive: "a" }).screen).toBe("home");
    expect(initial.screen).toBe("home");
  });

  test("choosing a row opens its chat, whatever the row is doing", () => {
    const at = (...rows: WorktreeStatus[]) => run([helloIn([repo("r")], ...rows), { a: "screen", to: "home" }]);
    const pick = (s: State, id: string) => reducer(s, { a: "activate", id }).screen;
    expect(pick(at(wt("main", "main"), wt("a")), "a")).toBe("chat");
    expect(pick(at(wt("main", "main"), { ...wt("a"), agent: "waiting" }), "a")).toBe("chat");
    expect(pick(at(wt("main", "main"), wt("a")), "main")).toBe("chat");
  });

  test("the way back to the list remembers the face it left, for a moment", () => {
    try {
      setSystemTime(new Date(1000));
      const on = run([hello(wt("main", "main"), wt("a")), { a: "activate", id: "a" }, { a: "screen", to: "changes" }]);
      expect(backFace(on, 1000)).toBe(null);
      const back = run([{ a: "screen", to: "home" }], on);
      expect(back.left).toEqual({ face: "changes", at: 1000 });
      expect(backFace(back, 1000 + BACK_MS - 1)).toBe("changes");
      expect(backFace(back, 1000 + BACK_MS)).toBe(null);
      // the list asked for again writes nothing new: there is no face under it to return to
      setSystemTime(new Date(5000));
      expect(run([{ a: "screen", to: "home" }], back).left).toEqual({ face: "changes", at: 1000 });
      // a row going out from under its screen is not a way back
      expect(run([{ a: "archive-worktrees", ids: ["a"] }], { ...on, frame: "phone" }).left).toBe(null);
    } finally {
      setSystemTime();
    }
  });

  test("a worktrees frame does not, though it re-asserts the selection", () => {
    const s = run([hello(wt("main", "main"), wt("a")), { a: "activate", id: "a" }, { a: "screen", to: "home" }]);
    expect(run([worktrees(wt("main", "main"), wt("a"))], s).screen).toBe("home");
  });

  test("arriving at the code tab lands on the changes, and a diff closed over it leaves its tab alone", () => {
    const at = run([hello(wt("main", "main"), wt("a")), { a: "activate", id: "a" }]);
    expect(at.layout.changesTab).toBe("files");
    const code = run([{ a: "screen", to: "changes" }], at);
    expect(code.layout.changesTab).toBe("changes");
    const over = run([{ a: "changes-tab", v: "history" }, opening({ path: "x.ts", seq: 1 })], code);
    expect(run([{ a: "screen", to: "changes" }], over).layout.changesTab).toBe("history");
  });

  test("a tab or the way back closes the diff over the screen, the tab under it included", () => {
    const open = run([
      hello(wt("main", "main"), wt("a")),
      { a: "activate", id: "a" },
      { a: "screen", to: "changes" },
      opening({ path: "x.ts", seq: 1 }),
    ]);
    expect(open.editor).not.toBeNull();
    for (const to of ["chat", "preview", "changes", "home"] as const) {
      expect(run([{ a: "screen", to }], open).editor).toBeNull();
    }
  });

  test("moving around leaves the desk's layout byte-identical", () => {
    const s = run([hello(wt("main", "main"), wt("a")), { a: "activate", id: "a" }]);
    const before = panelFlags(s);
    const after = panelFlags(
      run(
        [
          { a: "screen", to: "home" },
          { a: "activate", id: "main" },
          { a: "screen", to: "chat" },
          { a: "activate", id: "a" },
          { a: "focus-rail" },
        ],
        s,
      ),
    );
    expect(after).toEqual(before);
  });

  // The rule above is held by the reducer, not by the phone's own controls: the row menu and the
  // palette are shared, reach the phone, and offer the dock and pane toggles. On the phone a toggle
  // still flips its flag (a chord from an attached keyboard is a real request) but the project
  // remembers nothing from it, and the desk comes back to what it had.
  const onPhone = initialState({ clientId: ME, frame: "phone" });

  test("on the phone, a dock toggle flips its flag and writes nothing the desk remembers", () => {
    const s = run([hello(wt("main", "main"), wt("a"))], onPhone);
    const next = run([{ a: "toggle-changes" }, { a: "toggle-terminal" }], s);
    expect([next.layout.changes, next.layout.term]).toEqual([!s.layout.changes, !s.layout.term]);
    expect(next.layouts).toEqual(s.layouts);
  });

  test("back on the desk, the project's remembered layout comes back", () => {
    const desk = run([hello(wt("main", "main"), wt("a")), { a: "toggle-changes" }]);
    const remembered = desk.layouts[desk.activeRepoId!]!;
    const drifted = run([{ a: "frame", v: "phone" }, { a: "toggle-changes" }, { a: "toggle-terminal" }], desk);
    expect(drifted.layout.changes).not.toBe(remembered.changes);
    expect(panelFlags(reducer(drifted, { a: "frame", v: "desk" }))).toEqual({
      layout: remembered,
      layouts: desk.layouts,
    });
  });

  test("entering a project on the phone writes no first layout", () => {
    const rows = [wt("main", "main"), wt("m2", "main", undefined, "r2")];
    expect(run([hello(...rows), { a: "activate", id: "m2" }]).layouts.r2).toBeDefined();
    expect(run([hello(...rows), { a: "activate", id: "m2" }], onPhone).layouts.r2).toBeUndefined();
  });

  test("the frame and the touch are separate facts", () => {
    const s = reducer(initial, { a: "touch", v: true });
    expect([s.frame, s.touch]).toEqual(["desk", true]);
    expect(reducer(s, { a: "frame", v: "phone" }).touch).toBe(true);
  });
});

describe("per-worktree records", () => {
  test("an unknown worktree reads as the shared empty record", () => {
    expect(localOf(initial, "nope")).toBe(EMPTY_LOCAL);
    expect(localOf(initial, null)).toBe(EMPTY_LOCAL);
  });
  test("records are dropped when the worktree leaves the list, and untouched otherwise", () => {
    const s = run([
      hello(wt("main", "main"), wt("a")),
      server({ t: "log", worktreeId: "a", proc: "web", line: "ready" }),
      server({ t: "log", worktreeId: "main", proc: "web", line: "ready" }),
    ]);
    expect(s.local.a?.log).toEqual([{ proc: "web", line: "ready" }]);
    const after = reducer(s, worktrees(wt("main", "main")));
    expect(after.local.a).toBeUndefined();
    expect(after.local.main).toBe(s.local.main);
  });
  test("git-status invalidates that worktree's changed-range cache only", () => {
    const s = run([
      hello(wt("a"), wt("b")),
      server({ t: "changed-ranges", worktreeId: "a", path: "x.ts", ranges: [[1, 2]], lineOffset: 3 }),
      server({ t: "changed-ranges", worktreeId: "b", path: "y.ts", ranges: [[5, 5]], lineOffset: 0 }),
      server({ t: "git-status", worktreeId: "a", version: 1, files: [] }),
    ]);
    expect(s.local.a?.changedRanges).toEqual({});
    expect(s.local.b?.changedRanges["y.ts"]).toEqual({ ranges: [[5, 5]], offset: 0 });
  });
  test("greenfield holds on an empty, unconfigured main until the first message lands", () => {
    const fresh = { ...repo("r"), needsSetup: true };
    const main = wt("main", "main");
    // the empty-tree fact rides on the trunk, beside the rows
    const emptyTrunk = (...rows: WorktreeStatus[]): Action =>
      server({
        t: "worktrees",
        ids: rows.map((w) => w.id),
        rows,
        trunks: trunksOf(rows, { empty: true }),
        stamp: "w2",
      });
    const s = run([helloIn([fresh], main), emptyTrunk(main), { a: "activate", id: "main" }]);
    expect(isGreenfield(s)).toBe(true);
    // a repo with history, a configured repo, and a busy agent are each not greenfield
    expect(isGreenfield(run([worktrees(main)], s))).toBe(false);
    expect(isGreenfield(run([repos(repo("r"))], s))).toBe(false);
    expect(isGreenfield(run([emptyTrunk({ ...main, agent: "working" })], s))).toBe(false);
    // the first message starts a worktree, and its row ends it while main stays empty
    expect(isGreenfield(run([emptyTrunk(main, wt("make-a-site"))], s))).toBe(false);
    // a message said on main itself ends it for good
    const spoken = run([agent("main", { type: "user-message", text: "make a site", ts: 0 })], s);
    expect(isGreenfield(spoken)).toBe(false);
    // hiding the dock leaves no trace: show-chat opens it, and only that is remembered
    expect(s.layout.chat).toBe(true);
    expect(reducer({ ...s, layout: { ...s.layout, chat: false } }, { a: "show-chat" }).layout.chat).toBe(true);
  });
  test("a repo confirmed with nothing to run puts the chat in the centre, with no preview", () => {
    const s = run([helloIn([pageless("r")], wt("main", "main"))]);
    expect(isChatCentred(s)).toBe(true);
    expect(previewIdOf(s)).toBeNull();
    // a repo that runs something, or one not set up yet, keeps its preview and its dock
    expect(isChatCentred(run([repos(repo("r"))], s))).toBe(false);
    expect(isChatCentred(run([repos({ ...pageless("r"), needsSetup: true })], s))).toBe(false);
    expect(previewIdOf(run([repos(repo("r"))], s))).toBe("main");
  });
  test("a repo assumed to have nothing to run opens on the chat and asks no setup", () => {
    const assumed: RepoInfo = { ...pageless("r"), needsSetup: true, assumed: "Cargo.toml" };
    const s = run([helloIn([assumed], wt("main", "main"))]);
    expect(isChatCentred(s)).toBe(true);
    expect(asksSetup(assumed)).toBe(false);
    // unconfirmed with nothing assumed is still asked; a scaffold that ends the assumption asks again
    expect(asksSetup({ ...assumed, assumed: undefined })).toBe(true);
    const scaffolded = { ...assumed, assumed: undefined, config: { run: { web: "vite" } } };
    expect(isChatCentred(run([repos(scaffolded)], s))).toBe(false);
  });
  test("main's draft on a repo that runs nothing previews nothing; a web repo's previews main", () => {
    const drafting = (r: RepoInfo) => run([helloIn([r], wt("main", "main"))]);
    const nothing = drafting(pageless("r"));
    expect(nothing.draft).not.toBeNull();
    expect(previewIdOf(nothing)).toBeNull();
    expect(previewIdOf(drafting(repo("r")))).toBe("main");
  });
  test("with the chat in the centre, what would open or toggle a panel leaves the layout alone", () => {
    const booted = run([helloIn([pageless("r")], wt("main", "main"))]);
    const s = { ...booted, layout: { ...booted.layout, chat: false } };
    const moves: Action[] = [
      { a: "open-draft" },
      { a: "show-chat" },
      { a: "toggle-chat" },
      { a: "toggle-zen" },
      { a: "toggle-design" },
      { a: "attach", id: "main", items: [] },
    ];
    for (const move of moves) {
      const next = reducer(s, move);
      expect([move.a, next.layout.chat, next.zen, next.layout.design]).toEqual([move.a, false, false, false]);
      expect(next.layouts).toBe(s.layouts);
    }
    // the box is still asked for: it is the centre's now
    expect(reducer(s, { a: "focus-chat" })).toMatchObject({ layout: { chat: false }, focusChat: s.focusChat + 1 });
  });
  test("nothing is heard until a hello, from the socket or the bootstrap alike", () => {
    expect(initial.heard).toBe(false);
    expect(isGreenfield(initial)).toBe(false);
    expect(run([hello()]).heard).toBe(true);
  });
});

describe("chat folding", () => {
  test("the chat carries when it last changed; an event that changed nothing leaves the stamp", () => {
    try {
      setSystemTime(new Date(1000));
      const s = run([hello(wt("a")), agent("a", { type: "thinking-delta", text: "hm" })]);
      expect(s.local.a?.chatAt).toBe(1000);
      setSystemTime(new Date(5000));
      // a chunk for a call that never opened a row
      const same = run([agent("a", { type: "tool-delta", toolId: "nope", text: "x" })], s);
      expect(same.local.a?.chatAt).toBe(1000);
      const moved = run([agent("a", { type: "thinking-delta", text: "m" })], s);
      expect(moved.local.a?.chatAt).toBe(5000);
    } finally {
      setSystemTime();
    }
  });
  test("the head call of a batch carries when it got there; the next takes over when it closes", () => {
    const start = (toolId: string): AgentEvent => ({ type: "tool-start", toolId, name: "Bash", input: {} });
    try {
      setSystemTime(new Date(1000));
      let s = run([hello(wt("a")), agent("a", start("t1"))]);
      expect(s.local.a?.running).toEqual({ id: "t1", at: 1000 });
      setSystemTime(new Date(2000));
      // a second call written behind the first is queued, not running: the stamp stays t1's
      s = run([agent("a", start("t2"))], s);
      expect(s.local.a?.running).toEqual({ id: "t1", at: 1000 });
      setSystemTime(new Date(3000));
      s = run([agent("a", { type: "tool-end", toolId: "t1", output: "", isError: false })], s);
      expect(s.local.a?.running).toEqual({ id: "t2", at: 3000 });
      s = run([agent("a", { type: "tool-end", toolId: "t2", output: "", isError: false })], s);
      expect(s.local.a?.running).toBeUndefined();
    } finally {
      setSystemTime();
    }
  });
  test("a message Toyon sent the agent itself is its reason on the chat, never a bubble", () => {
    const s = run([
      hello(wt("a")),
      agent("a", {
        type: "fix-asked",
        text: "The repo's check failed. Fix what it reports.",
        ts: 0,
        kind: "check",
        why: "the check failed",
      }),
    ]);
    expect(s.local.a?.chat).toEqual([{ kind: "asked", about: "check", why: "the check failed" }]);
  });
  test("Toyon's message for news of the work handed off is a message row under the landing, with what was sent", () => {
    const landing: AgentEvent = {
      type: "piece-landed",
      worktreeId: "b",
      repoName: "toyon",
      title: "Handoff review",
      same: true,
      sent: true,
      wake: true,
      ts: 1,
    };
    const s = run([
      hello(wt("a")),
      agent("a", landing),
      agent("a", {
        type: "fix-asked",
        text: "The worktree this one sent a piece to has landed; check that the landing holds the piece.",
        ts: 2,
        kind: "news",
        why: "to check that it holds the piece",
        from: [{ id: "b", title: "Handoff review" }],
      }),
    ]);
    expect(s.local.a?.chat).toEqual([
      {
        kind: "piece-landed",
        worktreeId: "b",
        repoName: "toyon",
        title: "Handoff review",
        same: true,
        sent: true,
        ts: 1,
      },
      {
        kind: "news",
        why: "to check that it holds the piece",
        from: [{ id: "b", title: "Handoff review" }],
        text: "The worktree this one sent a piece to has landed; check that the landing holds the piece.",
        ts: 2,
      },
    ]);
    // a chat stored before the message had a kind of its own reads back as the row it was written as
    const stored = run([
      hello(wt("a")),
      agent("a", {
        type: "fix-asked",
        text: "The work this worktree handed off has landed.",
        ts: 2,
        kind: "handoff",
        why: '"Handoff review" landed, so the agent takes up what it handed off',
      }),
    ]);
    expect(stored.local.a?.chat).toEqual([
      { kind: "asked", about: "handoff", why: '"Handoff review" landed, so the agent takes up what it handed off' },
    ]);
  });
  test("Toyon's own message for a failure is a message row that names the row it fixes; the failure's record draws nothing", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "tool-start", toolId: "c1", name: "check", input: { command: "bun run check" } }),
      agent("a", { type: "tool-end", toolId: "c1", output: "exit 1", isError: true, fixable: { kind: "check" } }),
      agent("a", { type: "failure", kind: "check", toolId: "c1", ts: 1 }),
      agent("a", {
        type: "fix-asked",
        text: "The repo's check failed. Fix what it reports.",
        ts: 2,
        kind: "news",
        why: "to fix the failed check",
        toolId: "c1",
      }),
    ]);
    // the row is marked as the daemon's to tell the agent about, so the box attaches it to nothing
    expect(s.local.a?.chat).toMatchObject([
      { kind: "tool", id: "c1", done: true, fixable: { kind: "check" }, owed: true },
      { kind: "news", why: "to fix the failed check", toolId: "c1", ts: 2 },
    ]);
    expect(s.local.a?.chat).toHaveLength(2);
    expect(s.local.a?.chat[1]).not.toHaveProperty("from");
  });
  test("a worktree gone before it landed is a row that says what it was to this chat", () => {
    const s = run([
      hello(wt("a")),
      agent("a", {
        type: "piece-gone",
        worktreeId: "b",
        title: "Composer",
        archived: true,
        awaited: true,
        pieces: ["Mine"],
        wake: true,
        ts: 1,
      }),
      agent("a", { type: "piece-gone", worktreeId: "c", sent: true, ts: 2 }),
    ]);
    // `wake` is the daemon's own: the message under the row says what it started
    expect(s.local.a?.chat).toEqual([
      {
        kind: "piece-gone",
        worktreeId: "b",
        title: "Composer",
        archived: true,
        awaited: true,
        pieces: ["Mine"],
        ts: 1,
      },
      { kind: "piece-gone", worktreeId: "c", sent: true, ts: 2 },
    ]);
  });
  test("a failed command keeps the daemon's mark that it can be fixed, and the ask about it names its row", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "tool-start", toolId: "t1", name: "shell", input: { command: "bun test" } }),
      agent("a", { type: "tool-end", toolId: "t1", output: "exit 1", isError: true, fixable: { kind: "command" } }),
      agent("a", {
        type: "fix-asked",
        text: "Fix it.",
        ts: 0,
        kind: "command",
        why: "`bun test` failed",
        toolId: "t1",
      }),
    ]);
    expect(s.local.a?.chat).toMatchObject([
      { kind: "tool", id: "t1", done: true, fixable: { kind: "command" } },
      { kind: "asked", why: "`bun test` failed", toolId: "t1" },
    ]);
  });
  test("text deltas append to the open assistant item; a user message starts a new one", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "user-message", text: "hi", ts: 0 }),
      agent("a", { type: "text-delta", text: "hel" }),
      agent("a", { type: "text-delta", text: "lo" }),
      agent("a", { type: "user-message", text: "more", ts: 0 }),
      agent("a", { type: "text-delta", text: "x" }),
    ]);
    expect(
      s.local.a?.chat.map((i) => (i.kind === "user" || i.kind === "assistant" ? `${i.kind}:${i.text}` : i.kind)),
    ).toEqual(["user:hi", "assistant:hello", "user:more", "assistant:x"]);
  });
  test("what Toyon sent on another agent's behalf is its own row, never the person's bubble", () => {
    const origin = { id: "o", repoId: "r", branch: "toyon/plan", title: "The plan" };
    const s = run([
      hello(wt("a")),
      agent("a", {
        type: "handed",
        via: "plan",
        text: "Your plan is at .toyon/plans/1.md.",
        path: ".toyon/plans/1.md",
        note: "and tests",
        origin,
        ts: 5,
      }),
      agent("a", {
        type: "handed",
        via: "message",
        text: "Fix the rail.\n\nThis is one piece…",
        body: "Fix the rail.",
        origin,
        ts: 6,
      }),
      agent("a", { type: "user-message", text: "thanks", ts: 0 }),
    ]);
    expect(s.local.a?.chat).toEqual([
      { kind: "handed", via: "plan", path: ".toyon/plans/1.md", note: "and tests", origin, seq: 0, ts: 5 },
      { kind: "handed", via: "message", body: "Fix the rail.", origin, seq: 0, ts: 6 },
      { kind: "user", text: "thanks", seq: 0 },
    ]);
  });
  test("a message handed in from another chat opens a turn as the person's does: it cuts a reply, and its chips take numbers", () => {
    const origin = { id: "o", repoId: "r", branch: "toyon/plan", title: "The plan" };
    const img = {
      kind: "image" as const,
      n: 1,
      name: "a.png",
      mimeType: "image/png",
      bytes: 1,
      width: 1,
      height: 1,
      file: "a",
    };
    const s = run([
      hello(wt("a")),
      server({ t: "agent", worktreeId: "a", seq: 1, event: { type: "text-delta", text: "head", messageId: "m1" } }),
      server({
        t: "agent",
        worktreeId: "a",
        seq: 2,
        event: {
          type: "handed",
          via: "message",
          text: "Fix the rail.",
          body: "Fix the rail.",
          origin,
          attachments: [img],
          ts: 0,
        },
      }),
      server({ t: "agent", worktreeId: "a", seq: 3, event: { type: "text-delta", text: " tail", messageId: "m1" } }),
    ]);
    const chat = s.local.a?.chat ?? [];
    expect(chat).toEqual([
      { kind: "assistant", text: "head tail", seq: 1, messageId: "m1" },
      { kind: "handed", via: "message", body: "Fix the rail.", origin, attachments: [img], seq: 2, ts: 0 },
    ]);
    expect(chat.map(startsTurn)).toEqual([false, true]);
    expect(sentAttachments(chat)).toEqual([undefined, [img]]);
    expect(nextNumbers(sentAttachments(chat))).toEqual({ image: 2, file: 1, paste: 1, pick: 1 });
  });
  test("the rest of a reply cut by a message sent mid-stream rejoins its row; the answer opens one below", () => {
    const head = "| Route | Time |\n|---|---|\n| react | 6";
    const s = run([
      hello(wt("a")),
      server({ t: "agent", worktreeId: "a", seq: 1, event: { type: "text-delta", text: head, messageId: "m1" } }),
      server({ t: "agent", worktreeId: "a", seq: 2, event: { type: "user-message", text: "so far?", ts: 0 } }),
      server({ t: "agent", worktreeId: "a", seq: 3, event: { type: "text-delta", text: "1s |", messageId: "m1" } }),
      server({ t: "agent", worktreeId: "a", seq: 4, event: { type: "text-delta", text: "So far", messageId: "m2" } }),
      server({ t: "agent", worktreeId: "a", seq: 5, event: { type: "text-delta", text: ": fine", messageId: "m2" } }),
    ]);
    expect(s.local.a?.chat).toEqual([
      { kind: "assistant", text: `${head}1s |`, seq: 1, messageId: "m1" },
      { kind: "user", text: "so far?", seq: 2 },
      { kind: "assistant", text: "So far: fine", seq: 4, messageId: "m2" },
    ]);
    // a call between them means the message moved on: the chunk opens its own row
    const moved = run([
      hello(wt("a")),
      agent("a", { type: "text-delta", text: "a", messageId: "m1" }),
      agent("a", { type: "user-message", text: "q", ts: 0 }),
      agent("a", { type: "tool-start", toolId: "t", name: "Read", input: {} }),
      agent("a", { type: "text-delta", text: "b", messageId: "m1" }),
    ]);
    expect(moved.local.a?.chat.map((i) => i.kind)).toEqual(["assistant", "user", "tool", "assistant"]);
  });
  test("a chunk under another message's id opens its own row; a harness notice names none", () => {
    const notice = "**Notice:** the safeguards stopped the response above";
    const s = run([
      hello(wt("a")),
      server({ t: "agent", worktreeId: "a", seq: 1, event: { type: "text-delta", text: "On it", messageId: "m1" } }),
      server({ t: "agent", worktreeId: "a", seq: 2, event: { type: "text-delta", text: notice } }),
      server({ t: "agent", worktreeId: "a", seq: 3, event: { type: "text-delta", text: "The edit", messageId: "m2" } }),
      server({ t: "agent", worktreeId: "a", seq: 4, event: { type: "text-delta", text: " failed.", messageId: "m2" } }),
    ]);
    expect(s.local.a?.chat).toEqual([
      { kind: "assistant", text: "On it", seq: 1, messageId: "m1" },
      { kind: "assistant", text: notice, seq: 2 },
      { kind: "assistant", text: "The edit failed.", seq: 3, messageId: "m2" },
    ]);
    // an agent that names no messages still streams one row
    const unnamed = run([
      hello(wt("a")),
      agent("a", { type: "text-delta", text: "a" }),
      agent("a", { type: "text-delta", text: "b" }),
    ]);
    expect(unnamed.local.a?.chat.map((i) => i.kind === "assistant" && i.text)).toEqual(["ab"]);
  });
  test("an error that repeats the prose just streamed takes its place", () => {
    const limit = "You've hit your monthly spend limit";
    const s = run([
      hello(wt("a")),
      agent("a", { type: "user-message", text: "hi", ts: 0 }),
      agent("a", { type: "text-delta", text: limit }),
      agent("a", { type: "agent-error", message: `Internal error: ${limit}`, ts: 0 }),
    ]);
    expect(s.local.a?.chat).toEqual([
      { kind: "user", text: "hi", seq: 0 },
      { kind: "error", text: `Internal error: ${limit}`, seq: 0 },
    ]);
    const other = run([
      hello(wt("a")),
      agent("a", { type: "text-delta", text: "done" }),
      agent("a", { type: "agent-error", message: "model overloaded", ts: 0 }),
    ]);
    expect(other.local.a?.chat.map((i) => i.kind)).toEqual(["assistant", "error"]);
  });
  test("an agent's notice is a row of its own between the two halves of the reply it cut", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "text-delta", text: "Downloading." }),
      agent("a", {
        type: "agent-notice",
        severity: "warning",
        title: "A hook didn't answer in time, so it didn't check this action.",
        ts: 0,
      }),
      agent("a", { type: "text-delta", text: "Both are on disk." }),
      agent("a", { type: "agent-notice", severity: "info", title: "Task stopped by user", detail: "build.", ts: 0 }),
    ]);
    expect(s.local.a?.chat).toMatchObject([
      { kind: "assistant", text: "Downloading." },
      { kind: "notice", severity: "warning", title: "A hook didn't answer in time, so it didn't check this action." },
      { kind: "assistant", text: "Both are on disk." },
      { kind: "notice", severity: "info", title: "Task stopped by user", detail: "build." },
    ]);
    expect(s.local.a?.chat[1]).not.toHaveProperty("detail");
  });
  test("a graft marker is a divider item; what follows folds as usual", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "grafted", title: "beta", branch: "toyon/beta", ts: 0 }),
      agent("a", { type: "user-message", text: "in beta", ts: 0 }),
    ]);
    expect(s.local.a?.chat).toEqual([
      { kind: "grafted", title: "beta", branch: "toyon/beta" },
      { kind: "user", text: "in beta", seq: 0 },
    ]);
  });
  test("a restore marker is a row of its own; what follows is the chat going on", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "user-message", text: "before", ts: 0 }),
      agent("a", { type: "restored", archivedAt: 5, branch: "toyon/beta", uncommitted: true, ts: 9 }),
      agent("a", { type: "user-message", text: "after", ts: 9 }),
    ]);
    expect(s.local.a?.chat).toEqual([
      { kind: "user", text: "before", seq: 0 },
      { kind: "restored", archivedAt: 5, branch: "toyon/beta", uncommitted: true, ts: 9 },
      { kind: "user", text: "after", seq: 0 },
    ]);
  });
  test("tool-end completes the matching tool-start", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "tool-start", toolId: "t1", name: "Read", input: {} }),
      agent("a", { type: "tool-start", toolId: "t2", name: "Edit", input: {} }),
      agent("a", { type: "tool-end", toolId: "t1", output: "ok" }),
    ]);
    const tools = s.local.a?.chat.filter((i) => i.kind === "tool") ?? [];
    expect(tools.map((t) => (t.kind === "tool" ? [t.id, t.done] : null))).toEqual([
      ["t1", true],
      ["t2", false],
    ]);
  });
  test("tool-end keeps the pictures the call returned on the row", () => {
    const images = [{ file: "0123456789abcdef.png", mimeType: "image/png", bytes: 4 }];
    const s = run([
      hello(wt("a")),
      agent("a", { type: "tool-start", toolId: "t1", name: "Read", input: { file_path: "/tmp/shot.png" } }),
      agent("a", { type: "tool-end", toolId: "t1", output: "", images }),
    ]);
    const tool = s.local.a?.chat.find((i) => i.kind === "tool");
    expect(tool?.kind === "tool" && tool.images).toEqual(images);
  });
  test("tool-delta streams into the spawning row, and its report supersedes what streamed", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "tool-start", toolId: "t1", name: "Task", input: {}, subagent: true }),
      agent("a", { type: "tool-delta", toolId: "t1", text: "looking" }),
      agent("a", { type: "tool-delta", toolId: "t1", text: " and found it" }),
      agent("a", { type: "tool-delta", toolId: "gone", text: "no row" }),
    ]);
    const streamed = s.local.a?.chat.filter((i) => i.kind === "tool") ?? [];
    expect(streamed.map((t) => (t.kind === "tool" ? [t.id, t.output, t.done] : null))).toEqual([
      ["t1", "looking and found it", false],
    ]);
    const done = run([
      hello(wt("a")),
      agent("a", { type: "tool-start", toolId: "t1", name: "Task", input: {}, subagent: true }),
      agent("a", { type: "tool-delta", toolId: "t1", text: "looking" }),
      agent("a", { type: "tool-end", toolId: "t1", output: "the report" }),
    ]);
    const tools = done.local.a?.chat.filter((i) => i.kind === "tool") ?? [];
    expect(tools.map((t) => (t.kind === "tool" ? [t.output, t.done] : null))).toEqual([["the report", true]]);
  });
  test("a running command's output fills its row, replaces it when told to, and never follows the end", () => {
    const out = (text: string, replace?: true): Action =>
      server({ t: "tool-output", worktreeId: "a", toolId: "t1", text, ...(replace ? { replace } : {}) });
    const start = agent("a", {
      type: "tool-start",
      toolId: "t1",
      name: "Bash",
      input: { command: "make" },
      kind: "execute",
    });
    const row = (s: ReturnType<typeof run>) => {
      const tool = s.local.a?.chat.find((i) => i.kind === "tool");
      return tool?.kind === "tool" ? [tool.output, tool.done] : null;
    };
    const s = run([hello(wt("a")), start, out("line 1\n"), out("line 2\n")]);
    expect(row(s)).toEqual(["line 1\nline 2\n", false]);
    expect(row(run([out("line 90\n", true), out("line 91\n")], s))).toEqual(["line 90\nline 91\n", false]);
    // the result is the row's output for good, and a chunk for a row that is not there is let go
    const ended = run([agent("a", { type: "tool-end", toolId: "t1", output: "```console\nall\n```" })], s);
    expect(row(run([out("late\n")], ended))).toEqual(["```console\nall\n```", true]);
    const none = run([hello(wt("a"))]);
    expect(run([out("x")], none).local.a?.chat ?? []).toEqual(none.local.a?.chat ?? []);
  });
  test("tool-update refines a running tool row in place", () => {
    const s = run([
      hello(wt("a")),
      agent("a", {
        type: "tool-start",
        toolId: "t1",
        name: "Preparing file…",
        input: {},
        kind: "edit",
        title: "Preparing file…",
      }),
      agent("a", {
        type: "tool-update",
        toolId: "t1",
        name: "Write x.ts",
        title: "Write x.ts",
        input: { file_path: "x.ts" },
      }),
      agent("a", { type: "tool-update", toolId: "nope", name: "ignored" }),
    ]);
    expect(s.local.a?.chat).toEqual([
      {
        kind: "tool",
        id: "t1",
        name: "Write x.ts",
        input: { file_path: "x.ts" },
        done: false,
        toolKind: "edit",
        title: "Write x.ts",
      },
    ]);
  });

  test("tool-update marks a row whose shell has exited while what it started runs on", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "tool-start", toolId: "t1", name: "shell", input: { command: "bun dev &" } }),
      agent("a", { type: "tool-update", toolId: "t1", background: true }),
    ]);
    expect(s.local.a?.chat).toEqual([
      { kind: "tool", id: "t1", name: "shell", input: { command: "bun dev &" }, done: false, background: true },
    ]);
  });

  test("an auth request becomes a card, and auth-ok closes every card still open", () => {
    const methods = [{ id: "api-key", name: "API Key", kind: "agent" as const, needsKey: true }];
    const required = agent("a", { type: "agent-auth-required", agent: "codex", agentName: "Codex", methods, ts: 0 });
    let s = run([hello(wt("a")), required]);
    expect(s.local.a?.chat).toEqual([{ kind: "auth", agent: "codex", agentName: "Codex", methods, done: false }]);
    // a second message sent before logging in leaves a second card
    s = reducer(s, required);
    s = reducer(s, agent("a", { type: "agent-auth-ok", ts: 1 }));
    expect(s.local.a?.chat.map((i) => i.kind === "auth" && i.done)).toEqual([true, true]);
  });

  test("the turn-end after an auth card closes what the refused turn left open", () => {
    const methods = [{ id: "claude-ai-login", name: "Claude Subscription", kind: "terminal" as const }];
    const s = run([
      hello(wt("a")),
      agent("a", { type: "tool-start", toolId: "t1", name: "Bash", input: { command: "grep x" } }),
      agent("a", { type: "tool-start", toolId: "t2", name: "Bash", input: { command: "grep y" } }),
      agent("a", { type: "agent-auth-required", agent: "claude", agentName: "Claude Code", methods, ts: 0 }),
      agent("a", { type: "turn-end", stopReason: "auth", ts: 0 }),
    ]);
    // the card itself closes nothing: the turn's own end does, and neither row shines on
    expect(s.local.a?.chat.map((i) => i.kind === "tool" && i.done)).toEqual([true, true, false]);
    expect(s.local.a?.running).toBeUndefined();
  });

  test("a lapsed AWS session carries its provider and the refresh command already set", () => {
    const methods = [{ id: "aws-login", name: "log in to AWS", kind: "terminal" as const }];
    const s = run([
      hello(wt("a")),
      agent("a", {
        type: "agent-auth-required",
        agent: "claude",
        agentName: "Claude",
        methods,
        rejected: true,
        provider: "aws",
        detail: "Token is expired.",
        refresh: "aws sso login --profile claude",
        ts: 0,
      }),
    ]);
    expect(s.local.a?.chat).toEqual([
      {
        kind: "auth",
        agent: "claude",
        agentName: "Claude",
        methods,
        rejected: true,
        provider: "aws",
        detail: "Token is expired.",
        refresh: "aws sso login --profile claude",
        done: false,
      },
    ]);
  });

  const questions = [{ id: "question_0", text: "", options: [{ value: "a", label: "A" }] }];

  test("a question replaces the tool row it came from, and closes when the answer lands", () => {
    let s = run([
      hello(wt("a")),
      agent("a", { type: "tool-start", toolId: "t1", name: "AskUserQuestion", input: {} }),
      agent("a", { type: "agent-question", id: "k1", message: "Which?", questions, toolId: "t1", ts: 0 }),
    ]);
    // one call, one row: the card says everything the tool row would have
    expect(s.local.a?.chat).toEqual([
      { kind: "ask", id: "k1", ask: { kind: "question", message: "Which?", questions } },
    ]);
    const answers = [{ selected: ["a"], note: "with a caveat" }];
    s = reducer(s, agent("a", { type: "agent-ask-end", id: "k1", outcome: "answered", answers, ts: 1 }));
    expect(s.local.a?.chat[0]).toMatchObject({ kind: "ask", outcome: "answered", answers });
  });

  test("a permission card carries the plan and the agent's own options", () => {
    const choices = [{ id: "ok", name: "Yes", kind: "allow_once" as const }];
    let s = run([
      hello(wt("a")),
      agent("a", { type: "agent-permission", id: "k1", title: "Approve Plan", detail: "# plan", choices, ts: 0 }),
    ]);
    expect(s.local.a?.chat[0]).toEqual({
      kind: "ask",
      id: "k1",
      ask: { kind: "permission", title: "Approve Plan", detail: "# plan", choices },
    });
    s = reducer(s, agent("a", { type: "agent-ask-end", id: "k1", outcome: "answered", choiceId: "ok", ts: 1 }));
    expect(s.local.a?.chat[0]).toMatchObject({ outcome: "answered", choiceId: "ok" });
  });

  test("a permission keeps the row of the call it gates, and a yes leaves that row alone", () => {
    const choices = [
      { id: "ok", name: "Yes", kind: "allow_once" as const },
      { id: "no", name: "No", kind: "reject_once" as const },
    ];
    const tool = agent("a", { type: "tool-start", toolId: "t1", name: "Bash", input: { command: "ls" } });
    const ask = agent("a", {
      type: "agent-permission",
      id: "k1",
      title: "List the files",
      command: "ls",
      choices,
      toolId: "t1",
      ts: 0,
    });
    const open = run([hello(wt("a")), tool, ask]);
    expect(open.local.a?.chat.map((i) => i.kind)).toEqual(["tool", "ask"]);
    // the sentence and the command reach the card apart, so it can set them in their own faces
    expect(open.local.a?.chat[1]).toMatchObject({ ask: { title: "List the files", command: "ls" } });
    // the output has a row to land in, and the verdict would only say the command again
    let s = reducer(open, agent("a", { type: "agent-ask-end", id: "k1", outcome: "answered", choiceId: "ok", ts: 1 }));
    s = reducer(s, agent("a", { type: "tool-end", toolId: "t1", output: "a.txt", isError: false }));
    expect(s.local.a?.chat).toMatchObject([{ kind: "tool", id: "t1", output: "a.txt", done: true }]);
    // a no stays under the row as the verdict
    s = reducer(open, agent("a", { type: "agent-ask-end", id: "k1", outcome: "answered", choiceId: "no", ts: 1 }));
    expect(s.local.a?.chat).toMatchObject([{ kind: "tool" }, { kind: "ask", toolId: "t1", choiceId: "no" }]);
  });

  test("a plan's card takes the place of its call's row", () => {
    const choices = [{ id: "ok", name: "Yes", kind: "allow_once" as const }];
    const s = run([
      hello(wt("a")),
      agent("a", { type: "tool-start", toolId: "t1", name: "ExitPlanMode", input: {}, kind: "switch_mode" }),
      agent("a", { type: "agent-permission", id: "k1", title: "Approve Plan", choices, toolId: "t1", ts: 0 }),
    ]);
    expect(s.local.a?.chat.map((i) => i.kind)).toEqual(["ask"]);
  });

  test("a command the reviewer passed is marked on its row, and one it flagged says why on the card", () => {
    const choices = [{ id: "ok", name: "Yes", kind: "allow_once" as const }];
    const bash = (toolId: string): AgentEvent => ({
      type: "tool-start",
      toolId,
      name: "Bash",
      input: { command: "bun run check" },
      kind: "execute",
    });
    const s = run([
      hello(wt("a")),
      agent("a", bash("t1")),
      agent("a", { type: "agent-reviewed", toolId: "t1", command: "bun run check", model: "haiku", ms: 2100, ts: 0 }),
      agent("a", bash("t2")),
      agent("a", {
        type: "agent-permission",
        id: "k1",
        title: "run this command outside the sandbox?",
        command: "cat ~/.toyon/token",
        review: "secrets",
        choices,
        toolId: "t2",
        ts: 1,
      }),
      // a mark for a row that is not there is nothing to draw
      agent("a", { type: "agent-reviewed", toolId: "gone", command: "ls", ms: 1, ts: 2 }),
    ]);
    const chat = s.local.a?.chat ?? [];
    expect(chat.map((i) => i.kind)).toEqual(["tool", "tool", "ask"]);
    expect(chat[0]).toMatchObject({ id: "t1", reviewed: true });
    expect(chat[1]).not.toHaveProperty("reviewed");
    expect(chat[2]).toMatchObject({ ask: { review: "secrets" }, toolId: "t2" });
  });

  test("a plan written to the worktree reaches the card as the file to open", () => {
    const choices = [{ id: "ok", name: "Yes", kind: "allow_once" as const }];
    const s = run([
      hello(wt("a")),
      agent("a", {
        type: "agent-permission",
        id: "k1",
        title: "Approve Plan",
        detail: "# plan",
        plan: ".toyon/plan.md",
        choices,
        ts: 0,
      }),
    ]);
    expect(s.local.a?.chat[0]).toMatchObject({ ask: { plan: ".toyon/plan.md" } });
  });

  test("a card the daemon lost comes back closed, and a stray end event changes nothing", () => {
    // the daemon writes the expired end on its way out, so backfill replays the pair
    let s = run([
      hello(wt("a")),
      agent("a", { type: "agent-question", id: "k1", message: "Which?", questions, ts: 0 }),
      agent("a", { type: "agent-ask-end", id: "k1", outcome: "expired", ts: 1 }),
    ]);
    expect(s.local.a?.chat).toHaveLength(1);
    expect(s.local.a?.chat[0]).toMatchObject({ kind: "ask", outcome: "expired" });
    // an end whose card never arrived (a torn transcript line) has nothing to close
    s = reducer(s, agent("a", { type: "agent-ask-end", id: "gone", outcome: "answered", ts: 2 }));
    expect(s.local.a?.chat).toHaveLength(1);
    // and the card only closes once
    s = reducer(s, agent("a", { type: "agent-ask-end", id: "k1", outcome: "answered", ts: 3 }));
    expect(s.local.a?.chat[0]).toMatchObject({ outcome: "expired" });
  });

  test("a card a restart closed comes back open in the box; one a stop closed waits folded", () => {
    const question = (id: string) => agent("a", { type: "agent-question", id, message: "Which?", questions, ts: 0 });
    // nobody pressed anything: the question is still owed, so the box shows it again
    let s = run([
      hello(wt("a")),
      question("k1"),
      agent("a", { type: "agent-ask-end", id: "k1", outcome: "expired", ts: 1 }),
    ]);
    expect(s.local.a?.askRevived).toBe("k1");
    // escape on the revived card sets it aside, as it does on a card revived by hand
    s = reducer(s, { a: "ask-revive", id: "a" });
    expect(s.local.a?.askRevived).toBeUndefined();
    // the stop was the person's own press, so the folded line is what they expect back
    s = run([
      hello(wt("a")),
      question("k2"),
      agent("a", { type: "agent-ask-end", id: "k2", outcome: "cancelled", ts: 1 }),
    ]);
    expect(s.local.a?.askRevived).toBeUndefined();
    // a new question takes the box over from the revived one
    s = run([
      hello(wt("a")),
      question("k3"),
      agent("a", { type: "agent-ask-end", id: "k3", outcome: "expired", ts: 1 }),
      question("k4"),
    ]);
    expect(s.local.a?.askRevived).toBeUndefined();
  });

  test("the box's answers and a parked ask live per worktree, and end with the ask", () => {
    const question = agent("a", { type: "agent-question", id: "k1", message: "Which?", questions, ts: 0 });
    let s = run([hello(wt("a"), wt("b")), question]);
    const card = { id: "k1", draft: [{ selected: ["a"] }], current: 0 };
    s = reducer(s, { a: "card-draft", id: "a", card });
    s = reducer(s, { a: "card-park", id: "a", cardId: "k1" });
    expect(s.local.a).toMatchObject({ card, cardParked: "k1" });
    expect(s.local.b?.cardParked).toBeUndefined();
    s = reducer(s, { a: "card-unpark", id: "a" });
    expect(s.local.a?.cardParked).toBeUndefined();
    expect(s.local.a?.card).toEqual(card);
    // an end for another ask leaves them be; the end of this one takes both
    s = reducer(s, { a: "card-park", id: "a", cardId: "k1" });
    s = reducer(s, agent("a", { type: "agent-ask-end", id: "other", outcome: "answered", ts: 1 }));
    expect(s.local.a).toMatchObject({ card, cardParked: "k1" });
    s = reducer(s, agent("a", { type: "agent-ask-end", id: "k1", outcome: "answered", ts: 2 }));
    expect(s.local.a?.card).toBeUndefined();
    expect(s.local.a?.cardParked).toBeUndefined();
  });

  test("what is attached to a card goes with its close, and a stop keeps it for the revived question", () => {
    const paste = { kind: "paste" as const, key: "p1", text: "a\nb", chars: 3, lines: 2, preview: "a" };
    const question = agent("a", { type: "agent-question", id: "k1", message: "Which?", questions, ts: 0 });
    let s = run([hello(wt("a")), question, { a: "attach", id: "card:k1", items: [paste] }]);
    expect(s.local["card:k1"]?.attachments).toEqual([paste]);
    // another card's close leaves it; a stop leaves it too, with the answers
    s = reducer(s, agent("a", { type: "agent-ask-end", id: "other", outcome: "answered", ts: 1 }));
    s = reducer(s, agent("a", { type: "agent-ask-end", id: "k1", outcome: "cancelled", ts: 2 }));
    expect(s.local["card:k1"]?.attachments).toEqual([paste]);
    s = reducer(s, agent("a", { type: "agent-ask-end", id: "k1", outcome: "answered", ts: 3 }));
    expect(s.local["card:k1"]?.attachments).toEqual([]);
  });

  test("a message after a stopped question moves what its card held into the plain box", () => {
    const paste = { kind: "paste" as const, key: "p1", text: "a\nb", chars: 3, lines: 2, preview: "a" };
    const other = { kind: "paste" as const, key: "p2", text: "c", chars: 1, lines: 1, preview: "c" };
    let s = run([
      hello(wt("a")),
      agent("a", { type: "agent-question", id: "k1", message: "Which?", questions, ts: 0 }),
      { a: "attach", id: "card:k1", items: [paste] },
      { a: "attach", id: "a", items: [other] },
      agent("a", { type: "agent-ask-end", id: "k1", outcome: "cancelled", ts: 1 }),
    ]);
    expect(s.local["card:k1"]?.attachments).toEqual([paste]);
    // the person sent something else: the card's chips join the box's own, after them
    s = reducer(s, agent("a", { type: "user-message", text: "never mind", ts: 2 }));
    expect(s.local["card:k1"]?.attachments).toEqual([]);
    expect(s.local.a?.attachments).toEqual([other, paste]);
    // and a message after that finds nothing to move
    s = reducer(s, agent("a", { type: "user-message", text: "and so on", ts: 3 }));
    expect(s.local.a?.attachments).toEqual([other, paste]);
  });

  test("a stop keeps the box's answers, and the stopped question can take the box again", () => {
    let s = run([
      hello(wt("a")),
      agent("a", { type: "agent-question", id: "k1", message: "Which?", questions, ts: 0 }),
    ]);
    const card = { id: "k1", draft: [{ selected: ["a"] }], current: 0 };
    s = reducer(s, { a: "card-draft", id: "a", card });
    s = reducer(s, { a: "card-park", id: "a", cardId: "k1" });
    s = reducer(s, agent("a", { type: "agent-ask-end", id: "k1", outcome: "cancelled", ts: 1 }));
    expect(s.local.a?.card).toEqual(card);
    expect(s.local.a?.cardParked).toBeUndefined();
    s = reducer(s, { a: "ask-revive", id: "a", askId: "k1" });
    expect(s.local.a?.askRevived).toBe("k1");
    s = reducer(s, { a: "ask-revive", id: "a" });
    expect(s.local.a?.askRevived).toBeUndefined();
    // a new ask takes the box from a revived one, and starts its answers over
    s = reducer(s, { a: "ask-revive", id: "a", askId: "k1" });
    s = reducer(s, agent("a", { type: "agent-question", id: "k2", message: "And?", questions, ts: 2 }));
    expect(s.local.a?.askRevived).toBeUndefined();
    expect(s.local.a?.card).toBeUndefined();
  });

  test("a new ask starts over and takes the box back from a parked one", () => {
    let s = run([
      hello(wt("a")),
      agent("a", { type: "agent-question", id: "k1", message: "Which?", questions, ts: 0 }),
    ]);
    s = reducer(s, { a: "card-draft", id: "a", card: { id: "k1", draft: [{ selected: ["a"] }], current: 0 } });
    s = reducer(s, { a: "card-park", id: "a", cardId: "k1" });
    s = reducer(s, agent("a", { type: "agent-question", id: "k2", message: "And?", questions, ts: 1 }));
    expect(s.local.a?.card).toBeUndefined();
    expect(s.local.a?.cardParked).toBeUndefined();
  });

  test("an ask on the worktree on screen opens a shut chat, the way a notice does", () => {
    let s = run([hello(wt("a"), wt("b"))]);
    s = { ...s, layout: { ...s.layout, chat: false } };
    // another worktree's question is the rail's to announce
    s = reducer(s, agent("b", { type: "agent-question", id: "k0", message: "Which?", questions, ts: 0 }));
    expect(s.layout.chat).toBe(false);
    s = reducer(s, agent("a", { type: "agent-permission", id: "k1", title: "Run it?", choices: [], ts: 0 }));
    expect(s.layout.chat).toBe(true);
  });

  test("hello and agents carry the registry, the default and whether anyone picked it", () => {
    const list = [{ id: "claude", name: "Claude", available: true, sandboxed: true }];
    let s = run([hello(wt("a"))]);
    expect(s.agents).toEqual([]);
    expect(s.agentChosen).toBe(true);
    s = reducer(s, server({ t: "agents", agents: list, defaultAgent: "claude", agentChosen: false }));
    expect(s.agents).toEqual(list);
    expect(s.defaultAgent).toBe("claude");
    expect(s.agentChosen).toBe(false);
  });

  test("backfill rebuilds the chat from the transcript", () => {
    const s = run([
      hello(wt("a")),
      server({
        t: "backfill",
        last: 0,
        worktreeId: "a",
        events: [
          { seq: 0, event: { type: "user-message", text: "q", ts: 0 } },
          { seq: 1, event: { type: "text-delta", text: "a" } },
        ],
      }),
    ]);
    expect(s.local.a?.chat.length).toBe(2);
  });

  test("a row held open for a wakeup the agent booked keeps the time it is due, and is not the call waited on", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "turn-start", ts: 0 }),
      agent("a", { type: "tool-start", toolId: "k1", name: "ScheduleWakeup", input: { delaySeconds: 600 } }),
      agent("a", { type: "tool-update", toolId: "k1", background: true, until: 1_700_000_000_000 }),
      agent("a", { type: "turn-end", stopReason: "end_turn", ts: 0 }),
    ]);
    const tools = s.local.a!.chat.filter((i) => i.kind === "tool");
    expect(tools).toMatchObject([{ id: "k1", done: false, background: true, until: 1_700_000_000_000 }]);
    expect(s.local.a?.running).toBeUndefined();
  });

  test("a turn-end leaves a row held open for a command running in the background: its own end closes it", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "turn-start", ts: 0 }),
      agent("a", {
        type: "tool-start",
        toolId: "t1",
        name: "",
        input: { command: "bun run check", run_in_background: true },
      }),
      agent("a", { type: "tool-update", toolId: "t1", background: true }),
      agent("a", { type: "tool-start", toolId: "t2", name: "Bash", input: {} }),
      agent("a", { type: "turn-end", stopReason: "end_turn", ts: 0 }),
    ]);
    const tools = s.local.a!.chat.filter((i) => i.kind === "tool");
    expect(tools.map((t) => t.done)).toEqual([false, true]);
    // the command is not the call the agent waits on: no stamp counts it
    expect(s.local.a?.running).toBeUndefined();
    const ended = run(
      [
        agent("a", { type: "tool-delta", toolId: "t1", text: "12 pass\n" }),
        agent("a", { type: "tool-end", toolId: "t1", output: "```\n12 pass\n```", isError: false }),
      ],
      s,
    );
    expect(ended.local.a!.chat[0]).toMatchObject({ id: "t1", done: true, output: "```\n12 pass\n```" });
  });

  test("a turn-end closes the calls it left open: a turn cut off by a restart is not still running", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "turn-start", ts: 0 }),
      agent("a", { type: "tool-start", toolId: "t1", name: "Bash", input: {} }),
      agent("a", { type: "tool-end", toolId: "t1", output: "ok", isError: false }),
      agent("a", { type: "tool-start", toolId: "t2", name: "Bash", input: {} }),
      agent("a", { type: "turn-end", stopReason: "interrupted", ts: 0 }),
    ]);
    const tools = s.local.a!.chat.filter((i) => i.kind === "tool");
    expect(tools.map((t) => t.done)).toEqual([true, true]);
    expect(tools[1]).not.toHaveProperty("output");
    // and the stop is marked where it landed; a turn that finished leaves no such row
    expect(s.local.a?.chat.at(-1)).toEqual({ kind: "stopped", seq: 0 });
    // a stop another chat's agent asked for names that chat and carries its reason
    const by = { origin: { id: "o", repoId: "r", branch: "toyon/o", title: "Origin" }, reason: "on hold" };
    const asked = run([hello(wt("a")), agent("a", { type: "turn-end", stopReason: "interrupted", by, ts: 0 })]);
    expect(asked.local.a?.chat.at(-1)).toEqual({ kind: "stopped", by, seq: 0 });
    const finished = run([hello(wt("a")), agent("a", { type: "turn-end", stopReason: "end_turn", ts: 0 })]);
    expect(finished.local.a?.chat).toEqual([]);
    // a turn lost with its daemon was nobody's press: its rows close and no stop is drawn
    const lost = run([
      hello(wt("a")),
      agent("a", { type: "tool-start", toolId: "t1", name: "Bash", input: {} }),
      agent("a", { type: "turn-end", stopReason: "lost", ts: 0 }),
    ]);
    expect(lost.local.a?.chat).toEqual([{ kind: "tool", id: "t1", name: "Bash", input: {}, done: true }]);
  });

  test("a daemon stopped under an open plan card leaves a chat the box offers to go on from", () => {
    const at = (seq: number, event: AgentEvent): Action => server({ t: "agent", worktreeId: "a", seq, event });
    const listClosed: AgentEvent = {
      type: "handoff-declined",
      id: "l1",
      reason: "the plan card closed before it was answered",
      ts: 2,
    };
    const expired: AgentEvent = { type: "agent-ask-end", id: "ask1", outcome: "expired", ts: 2 };
    const open = [
      hello(wt("a")),
      at(0, { type: "turn-start", ts: 0 }),
      at(1, {
        type: "agent-permission",
        id: "ask1",
        title: "Approve Plan",
        plan: ".toyon/plans/1.md",
        choices: [{ id: "yes", name: "Yes", kind: "allow_once" }],
        ts: 1,
      }),
      at(2, { type: "handoff-proposed", id: "l1", pieces: [], mode: "plan", held: true, by: "toyon", ts: 1 }),
    ];
    // as two sessions over the one file once wrote it: both ends, and the list closed after the stop
    const s = run([
      ...open,
      at(3, expired),
      at(3, expired),
      at(4, listClosed),
      at(4, { type: "turn-end", stopReason: "lost", ts: 1 }),
      at(5, { type: "turn-end", stopReason: "interrupted", ts: 2 }),
      at(5, listClosed),
    ]);
    expect(s.local.a?.chat.at(-1)).toEqual({ kind: "stopped", seq: 5 });
    expect(s.local.a?.stop).toEqual({ kind: "stopped", seq: 5 });
    // a page that loads the chat whole reads the same end, and one that takes its tail goes on from it
    const events: { seq: number; event: AgentEvent }[] = [
      { seq: 3, event: expired },
      { seq: 4, event: listClosed },
      { seq: 5, event: { type: "turn-end", stopReason: "interrupted", ts: 2 } },
    ];
    const tail = run([...open, server({ t: "backfill", worktreeId: "a", events, last: 5, after: 2 })]);
    expect(tail.local.a?.stop).toEqual({ kind: "stopped", seq: 5 });
    // the press's own message, or a word of the person's, and the chat no longer ends on the stop
    const pressed = run(
      [at(6, { type: "fix-asked", kind: "stopped", why: "to ask about the plan again", text: "Ask again.", ts: 3 })],
      s,
    );
    expect(pressed.local.a?.stop).toBeUndefined();
    const whole = run([
      hello(wt("a")),
      server({
        t: "backfill",
        worktreeId: "a",
        events: [...events, { seq: 6, event: { type: "user-message", text: "go", ts: 3 } }],
        last: 6,
      }),
    ]);
    expect(whole.local.a?.stop).toBeUndefined();
  });

  test("a failed turn's own end closes the calls the failure cut", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "turn-start", ts: 0 }),
      agent("a", { type: "tool-start", toolId: "t1", name: "Bash", input: {} }),
      agent("a", { type: "tool-end", toolId: "t1", output: "ok", isError: false }),
      // the API died while the agent was still writing this call: its input never finished
      agent("a", { type: "tool-start", toolId: "t2", name: "", input: {} }),
      agent("a", {
        type: "tool-start",
        toolId: "t3",
        name: "",
        input: { command: "bun run dev", run_in_background: true },
      }),
      agent("a", { type: "tool-update", toolId: "t3", background: true }),
      agent("a", { type: "agent-error", message: "API Error: Can't reach the API server (ENOTFOUND)", ts: 0 }),
      agent("a", { type: "turn-end", stopReason: "failed", ts: 0 }),
    ]);
    const tools = s.local.a!.chat.filter((i) => i.kind === "tool");
    expect(tools.map((t) => t.done)).toEqual([true, true, false]);
    expect(tools[1]).not.toHaveProperty("output");
    expect(s.local.a?.chat.at(-1)).toEqual({
      kind: "error",
      text: "API Error: Can't reach the API server (ENOTFOUND)",
      seq: 0,
    });
    expect(s.local.a?.running).toBeUndefined();
  });

  test("an error row mid-turn closes nothing: the agent that took the text and not the image goes on", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "turn-start", ts: 0 }),
      agent("a", { type: "tool-start", toolId: "t1", name: "Bash", input: {} }),
      agent("a", { type: "agent-error", message: "Codex does not accept images; the message went without it", ts: 0 }),
      agent("a", { type: "text-delta", text: "looking" }),
    ]);
    const tools = s.local.a!.chat.filter((i) => i.kind === "tool");
    expect(tools.map((t) => t.done)).toEqual([false]);
    expect(s.local.a?.running?.id).toBe("t1");
  });
});

describe("preview reload after a turn", () => {
  const turn = (id: string, edits: boolean, hmr: boolean): Action[] => [
    agent(id, { type: "turn-start", ts: 0 }),
    ...(edits ? [agent(id, { type: "tool-start", toolId: "t", name: "Edit", input: {} })] : []),
    ...(hmr ? [{ a: "hmr", id } as Action] : []),
    agent(id, { type: "turn-end", stopReason: "done", ts: 0 }),
  ];
  test("edits with no HMR ask for a reload", () => {
    expect(run([hello(wt("a")), ...turn("a", true, false)]).reloadReq).toEqual({ id: "a", n: 1 });
  });
  test("edits covered by HMR do not", () => {
    expect(run([hello(wt("a")), ...turn("a", true, true)]).reloadReq).toBeNull();
  });
  test("a Bash tool counts as an edit (installs, migrations)", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "turn-start", ts: 0 }),
      agent("a", { type: "tool-start", toolId: "t", name: "Bash", input: {} }),
      agent("a", { type: "turn-end", stopReason: "done", ts: 0 }),
    ]);
    expect(s.reloadReq?.n).toBe(1);
  });
  test("a read-only turn does not", () => {
    expect(run([hello(wt("a")), ...turn("a", false, false)]).reloadReq).toBeNull();
  });
  test("an ACP tool kind decides when present: execute edits, read does not, whatever the name", () => {
    const kinded = (kind: "execute" | "read") =>
      run([
        hello(wt("a")),
        agent("a", { type: "turn-start", ts: 0 }),
        agent("a", { type: "tool-start", toolId: "t", name: "Edit", input: {}, kind }),
        agent("a", { type: "turn-end", stopReason: "done", ts: 0 }),
      ]);
    expect(kinded("execute").reloadReq?.n).toBe(1);
    expect(kinded("read").reloadReq).toBeNull();
  });
  test("each qualifying turn bumps the counter", () => {
    expect(run([hello(wt("a")), ...turn("a", true, false), ...turn("a", true, false)]).reloadReq?.n).toBe(2);
  });
});

describe("warming a preview after a turn", () => {
  const turn = (id: string): Action[] => [
    agent(id, { type: "turn-start", ts: 0 }),
    agent(id, { type: "turn-end", stopReason: "done", ts: 0 }),
  ];
  test("every turn that ends asks for its worktree's frame, whatever the turn did", () => {
    expect(run([hello(wt("a"))]).warmReq).toBeNull();
    expect(run([hello(wt("a")), ...turn("a")]).warmReq).toEqual({ id: "a", n: 1 });
  });
  test("a second turn is a new ask, on the same worktree or another", () => {
    expect(run([hello(wt("a"), wt("b")), ...turn("a"), ...turn("a")]).warmReq).toEqual({ id: "a", n: 2 });
    expect(run([hello(wt("a"), wt("b")), ...turn("a"), ...turn("b")]).warmReq).toEqual({ id: "b", n: 2 });
  });
});

// A worktree that does not exist yet. The lead row (the repo's spare, or main while it has none)
// has no task, so while it is on screen its box always drafts one, and nothing else does.
describe("drafting a worktree", () => {
  const helloR = (...w: WorktreeStatus[]): Action => helloIn([repo("r")], ...w);
  const found = (...w: WorktreeStatus[]) => run([helloR(...w)]);
  const fresh = (): Draft => ({ agent: "claude" });

  test("the lead on screen is always a draft; a worktree on screen is not", () => {
    const s = found(wt("main", "main"), wt("a"));
    expect(s.activeId).toBe("main");
    expect(s.draft).toEqual(fresh());
    expect(run([{ a: "activate", id: "a" }], s).draft).toBeNull();
    expect(
      run(
        [
          { a: "activate", id: "a" },
          { a: "activate", id: "main" },
        ],
        s,
      ).draft,
    ).toEqual(fresh());
    // a snapshot that keeps main keeps what was chosen on it; leaving main starts over
    const chosen = run([{ a: "draft-carry", v: true }, worktrees(wt("main", "main"), wt("a"))], s);
    expect(chosen.draft?.carry).toBe(true);
    expect(
      run(
        [
          { a: "activate", id: "a" },
          { a: "activate", id: "main" },
        ],
        chosen,
      ).draft,
    ).toEqual(fresh());
  });

  test("open-draft goes to the lead and asks for the box, from a task or from the lead itself", () => {
    const s = run([{ a: "activate", id: "a" }, { a: "open-draft" }], found(wt("main", "main"), wt("a")));
    expect(s.activeId).toBe("main");
    expect(s.carryTo).toBe("main");
    expect(s.draft).toEqual(fresh());
    expect(s.layout.chat).toBe(true);
    const again = reducer(s, { a: "open-draft" });
    expect(again.draft).toEqual(fresh());
    expect(again.focusChat).toBe(s.focusChat + 1);
  });

  test("the spare is the lead: it lands first, drafts, and its box is its own", () => {
    const s = found(wt("a"), wt("sp", "spare"));
    expect(s.activeId).toBe("sp");
    expect(s.draft).toEqual(fresh());
    expect(s.visible.map((w) => w.id)).toEqual(["sp", "a"]);
    expect(run([{ a: "activate", id: "a" }, { a: "open-draft" }], s).activeId).toBe("sp");
    const typed = run([{ a: "set-draft", id: "sp", text: "hi" }], s);
    expect(localOf(typed, "sp").draft).toBe("hi");
  });

  test("carrying main's changes is the draft's checkbox", () => {
    const s = run([{ a: "draft-carry", v: true }], found(wt("main", "main")));
    expect(s.draft?.carry).toBe(true);
    expect(run([{ a: "draft-carry", v: false }], s).draft?.carry).toBe(false);
  });

  test("a `!` command from a draft opens the base's shell and waits there until it is typed", () => {
    const s = run([{ a: "term-run", id: "main", command: "git pull" }], found(wt("main", "main")));
    expect(s.layout.term).toBe(true);
    expect(s.termRun).toEqual({ id: "main", command: "git pull" });
    expect(localOf(s, "main").termStream).toBe("shell");
    expect(run([{ a: "term-ran" }], s).termRun).toBeNull();
  });

  test("the row this tab created takes the selection, and main's draft with it", () => {
    const s = found(wt("main", "main"));
    const after = run([worktrees(wt("main", "main"), wt("b", "worktree", ME))], s);
    expect(after.draft).toBeNull();
    expect(after.activeId).toBe("b");
  });

  test("a send from the spare makes that row the task in place: nothing moves, the draft closes", () => {
    const s = run([{ a: "set-draft", id: "sp", text: "typed" }], found(wt("sp", "spare"), wt("a")));
    // the daemon's frame: the same id, a worktree now, made by this tab
    const claimed = run([worktrees(wt("sp", "worktree", ME), wt("a"))], s);
    expect(claimed.activeId).toBe("sp");
    expect(claimed.draft).toBeNull();
    // the words went with the row; what the daemon's draft frame says clears them like any box's
    expect(localOf(claimed, "sp").draft).toBe("typed");
    // the next spare arrives as the lead, and the selection stays on the task
    const next = run([worktrees(wt("sp", "worktree", ME), wt("a"), wt("sp2", "spare"))], claimed);
    expect(next.activeId).toBe("sp");
    expect(next.visible.map((w) => w.id)).toEqual(["sp2", "sp", "a"]);
    expect(run([{ a: "open-draft" }], next).activeId).toBe("sp2");
    // another tab's send took the row: this tab is on its task now, and a cold row this tab made
    // beside it takes the selection the way any row it created does
    const theirs = run([worktrees(wt("sp", "worktree", "tab-2"), wt("mine", "worktree", ME), wt("a"))], s);
    expect(theirs.activeId).toBe("mine");
  });

  test("a refusal reads on the lead's chat, and its text stays where it was typed", () => {
    const s = run([{ a: "set-draft", id: "sp", text: "hi" }], found(wt("sp", "spare")));
    const refused = run([server({ t: "error", message: "no such agent", worktreeId: "sp" })], s);
    expect(refused.draft).toEqual(fresh());
    expect(localOf(refused, "sp").draft).toBe("hi");
    expect(localOf(refused, "sp").chat.at(-1)).toMatchObject({ kind: "error", text: "no such agent" });
  });

  test("its text lives under the row's id, which its snapshots keep", () => {
    const s = run(
      [{ a: "set-draft", id: "main", text: "hi" }, worktrees(wt("main", "main"))],
      found(wt("main", "main")),
    );
    expect(localOf(s, "main").draft).toBe("hi");
    expect(run([{ a: "draft-agent", id: "codex" }], s).draft).toEqual({ agent: "codex" });
  });

  test("the lead's preview is its own app while it drafts, and the trunk rides beside the rows", () => {
    const rows = [wt("sp", "spare"), wt("a")];
    const trunk: TrunkStatus = { id: "main-rec", behind: 3, dirty: 2, empty: false };
    const s = run(
      [server({ t: "worktrees", ids: rows.map((w) => w.id), rows, trunks: { r: trunk }, stamp: "w2" })],
      found(...rows),
    );
    expect(previewIdOf(s)).toBe("sp");
    expect(s.trunks.r).toEqual(trunk);
    // a pull is pressed under the lead's box and shows working from the press; a frame built
    // before the daemon had it does not take that back
    const pulling = run([{ a: "shipping", id: "main-rec", op: "pull-main" }], s);
    expect(pulling.shipping["main-rec"]).toEqual({ op: "pull-main", sent: true });
    expect(
      run([server({ t: "worktrees", ids: rows.map((w) => w.id), rows, trunks: { r: trunk }, stamp: "w2" })], pulling)
        .shipping["main-rec"],
    ).toEqual({
      op: "pull-main",
      sent: true,
    });
    // the daemon lists the op on the trunk with its step, and a tab that never pressed shows it too
    const listed: TrunkStatus = { ...trunk, shipping: { op: "pull-main", step: "pulling main from origin" } };
    const stepped = run(
      [server({ t: "worktrees", ids: rows.map((w) => w.id), rows, trunks: { r: listed }, stamp: "w2" })],
      pulling,
    );
    expect(stepped.shipping["main-rec"]).toEqual({ op: "pull-main", step: "pulling main from origin" });
    expect(
      run([server({ t: "worktrees", ids: rows.map((w) => w.id), rows, trunks: { r: listed }, stamp: "w2" })], s)
        .shipping["main-rec"],
    ).toEqual({
      op: "pull-main",
      step: "pulling main from origin",
    });
    // listed, it rests on the frame that stops listing it, not on the word, which comes first
    const worded = run([server({ t: "shipped", worktreeId: "main-rec", ok: true, message: "pulled" })], stepped);
    expect(worded.shipping).toBe(stepped.shipping);
    expect(
      run([server({ t: "worktrees", ids: rows.map((w) => w.id), rows, trunks: { r: trunk }, stamp: "w2" })], worded)
        .shipping,
    ).toEqual({});
    // a press over before any frame listed it rests on the word
    expect(
      run([server({ t: "shipped", worktreeId: "main-rec", ok: true, message: "pulled" })], pulling).shipping,
    ).toEqual({});
    // main's failure has no row to answer on: it reads under the box on screen
    const failed = run([server({ t: "shipped", worktreeId: "main-rec", ok: false, message: "dirty" })], pulling);
    expect(localOf(failed, "sp").notice).toBe("dirty");
    // the lead's own record (its page state) lives while it is listed
    const paged = run([{ a: "page", id: "sp", url: "http://x/about" }], s);
    expect(localOf(paged, "sp").page.url).toBe("http://x/about");
    expect(localOf(run([worktrees(wt("a"))], paged), "sp").page.url).toBeUndefined();
  });
});

// the address bar, ⌘U and ⌘P's `/` all send a path here, and all of them wait for an app to take it
describe("where a typed path goes", () => {
  const app = (w: WorktreeStatus, status: string): WorktreeStatus => ({
    ...w,
    procs: [{ name: "web", status } as WorktreeStatus["procs"][number]],
  });

  test("the active worktree's preview, while its app is running or on its way up", () => {
    const s = run([helloIn([repo("r")], app(wt("main", "main"), "running"), app(wt("a"), "exited"), wt("b"))]);
    expect(routeTarget(s)).toEqual({ worktreeId: "main", repoId: "r" });
    expect(routeTarget(run([{ a: "activate", id: "a" }], s))).toBeNull();
    expect(routeTarget(run([{ a: "activate", id: "b" }], s))).toBeNull();
    const starting = run([worktrees(wt("main", "main"), app(wt("a"), "starting")), { a: "activate", id: "a" }], s);
    expect(routeTarget(starting)).toEqual({ worktreeId: "a", repoId: "r" });
  });

  test("⌘R reloads the frame while the app is up, asks for the app while it is down, and is the browser's with no preview", () => {
    const s = run([helloIn([repo("r")], app(wt("main", "main"), "running"), app(wt("a"), "crashed"), wt("b"))]);
    expect(previewReload(s)).toEqual({ id: "main", act: "frame" });
    expect(previewReload(run([{ a: "activate", id: "a" }], s))).toEqual({ id: "a", act: "start" });
    // no procs yet: asleep under a port ceiling, or a start that failed, reads the same from here
    expect(previewReload(run([{ a: "activate", id: "b" }], s))).toEqual({ id: "b", act: "start" });
    // a chat in the centre has nothing that could be a preview, so the key reloads the shell
    expect(previewReload(run([repos(pageless("r"))], s))).toBeNull();
  });
});

describe("a command in a terminal where the page would be", () => {
  const cli = (id: string): RepoInfo => ({
    ...repo(id),
    config: { run: { cli: { cmd: "cargo run", view: "terminal" } } },
  });
  /** a row whose run resolved to the terminal command, in the state given */
  const running = (w: WorktreeStatus, over: Partial<WorktreeStatus["procs"][number]> = {}): WorktreeStatus => ({
    ...w,
    preview: { proc: "cli", view: "terminal" },
    procs: [{ name: "cli", command: "cargo run", port: 1, status: "running", view: "terminal", ...over }],
  });
  const on = (id: string): Action => ({ a: "activate", id });

  test("the repo's settings say so until the row does: no page, no chat in the centre", () => {
    const s = run([helloIn([cli("r")], wt("main", "main"))]);
    expect(centreKind(s)).toBe("terminal");
    expect(centreStream(s)).toBe("cli");
    expect(hasPage(s)).toBe(false);
    expect(isChatCentred(s)).toBe(false);
    expect(previewIdOf(s)).toBeNull();
    // a page and a chat have no stream
    expect(centreStream(run([repos(repo("r"))], s))).toBeNull();
    expect(centreStream(run([repos(pageless("r"))], s))).toBeNull();
  });

  test("the row answers over the repo: a branch that adds a command, and one that serves a page", () => {
    // a project that ran nothing, and a worktree whose own settings run a command
    const added = run([helloIn([pageless("r")], wt("main", "main"), running(wt("a"))), on("a")]);
    expect(centreKind(added)).toBe("terminal");
    expect(isChatCentred(added)).toBe(false);
    expect(centreKind(run([on("main")], added))).toBe("chat");
    // the same for a page: its row shows it, with the chat back in its dock
    const page: WorktreeStatus = { ...wt("b"), preview: { proc: "web", view: "page" } };
    const served = run([helloIn([pageless("r")], wt("main", "main"), page), on("b")]);
    expect(centreKind(served)).toBe("page");
    expect(previewIdOf(served)).toBe("b");
    // and a page row in a project whose settings name a terminal command is a page
    const over = run([helloIn([cli("r")], wt("main", "main"), page), on("b")]);
    expect(hasPage(over)).toBe(true);
    expect(centreStream(over)).toBeNull();
  });

  test("an archived page is nobody's centre", () => {
    const s = run([helloIn([pageless("r")], wt("main", "main"), running(wt("a"))), on("a")]);
    expect(centreKind({ ...s, archivedPage: "x" })).toBe("chat");
  });

  test("a running command is no page to send a path to", () => {
    const s = run([helloIn([cli("r")], wt("main", "main"), running(wt("a"))), on("a")]);
    expect(routeTarget(s)).toBeNull();
    expect(previewIdOf(s)).toBeNull();
  });

  test("⌘R runs it again, running or ended; before it exists or asleep it is asked for like a page", () => {
    const at = (w: WorktreeStatus) => run([helloIn([cli("r")], wt("main", "main"), w), on("a")]);
    expect(previewReload(at(running(wt("a"))))).toEqual({ id: "a", act: "rerun", stream: "cli" });
    expect(previewReload(at(running(wt("a"), { status: "stopped", exitCode: 1 })))).toEqual({
      id: "a",
      act: "rerun",
      stream: "cli",
    });
    expect(previewReload(at(running(wt("a"), { status: "asleep" })))).toEqual({ id: "a", act: "start" });
    expect(previewReload(at(wt("a")))).toEqual({ id: "a", act: "start" });
    // the release notes cover it: the key is the browser's
    expect(previewReload({ ...at(running(wt("a"))), notesPage: true })).toBeNull();
  });

  test("zen and the design pane have no page to work on; the chat dock is a dock as on a web row", () => {
    const s = run([helloIn([cli("r")], wt("main", "main"), running(wt("a"))), on("a")]);
    expect(run([{ a: "toggle-zen" }], s).zen).toBe(false);
    expect(run([{ a: "toggle-design" }], s).layout.design).toBe(s.layout.design);
    expect(zenShowsFile({ ...s, zen: true, zenFile: true })).toBe(false);
    const toggled = run([{ a: "toggle-chat" }], s);
    expect(toggled.layout.chat).toBe(!s.layout.chat);
    const open = { ...s, layout: { ...s.layout, chat: true } };
    expect(chatChordAction(open)).toEqual({ a: "toggle-chat" });
  });
});

describe("overlays", () => {
  test("opening one replaces the other", () => {
    const s = run([
      { a: "open", overlay: { kind: "quick-open" } },
      { a: "open", overlay: { kind: "search" } },
    ]);
    expect(s.overlay).toEqual({ kind: "search" });
  });
  test("toggle closes the same kind and opens a different one", () => {
    const s = run([{ a: "toggle", overlay: { kind: "keys" } }]);
    expect(s.overlay?.kind).toBe("keys");
    expect(reducer(s, { a: "toggle", overlay: { kind: "keys" } }).overlay).toBeNull();
    expect(reducer(s, { a: "toggle", overlay: { kind: "commands" } }).overlay?.kind).toBe("commands");
  });
  test("closing a sub-picker with back returns to the palette it came from, query intact", () => {
    const s = run([
      { a: "open", overlay: { kind: "commands" } },
      { a: "palette-return", v: { mode: "commands", q: "the" } },
      { a: "open", overlay: { kind: "theme", slot: "theme" } },
      { a: "close", back: true },
    ]);
    expect(s.overlay).toEqual({ kind: "commands" });
    expect(s.paletteReturn?.q).toBe("the");
  });
  test("the folder chooser opens over the new-project view and backs out onto it, unchanged", () => {
    const page = newProjectState({ mode: "create", name: "my-app", parent: "~/Projects" });
    const choosing = run([
      { a: "new-project", v: page },
      { a: "open", overlay: { kind: "choose-folder" } },
    ]);
    expect(isSubPicker(choosing.overlay ?? { kind: "keys" })).toBe(true);
    const back = reducer(choosing, { a: "close", back: true });
    expect(back.overlay).toBeNull();
    expect(back.newProject).toEqual(page);
  });
  test("each folder-chosen answer is numbered, so the form can tell a new one from the last", () => {
    const answer = (path: string | null): Action =>
      server({ t: "folder-chosen", folder: path ? { path, kind: "empty" } : null });
    const s = run([answer("~/a"), answer(null)]);
    expect(s.chosenFolder).toEqual({ seq: 2, folder: null });
  });
  test("a plain close forgets the return; opening a palette does too", () => {
    const s = run([
      { a: "palette-return", v: { mode: "keys", q: "x" } },
      { a: "open", overlay: { kind: "appearance" } },
    ]);
    expect(s.paletteReturn?.mode).toBe("keys");
    expect(reducer(s, { a: "close" }).paletteReturn).toBeNull();
    expect(reducer(s, { a: "open", overlay: { kind: "quick-open" } }).paletteReturn).toBeNull();
  });
  test("any overlay change drops the theme picker's live preview", () => {
    const theme = initial.themes[0]!;
    const s = run([
      { a: "open", overlay: { kind: "theme", slot: "theme" } },
      { a: "preview-theme", theme },
    ]);
    expect(s.previewTheme).toBe(theme);
    expect(reducer(s, { a: "close" }).previewTheme).toBeNull();
    expect(reducer(s, { a: "open", overlay: { kind: "keys" } }).previewTheme).toBeNull();
  });
});

describe("attachments", () => {
  const img = {
    kind: "image" as const,
    key: "k1",
    name: "a.png",
    mimeType: "image/png" as const,
    upload: "u1",
    width: 2,
    height: 1,
    bytes: 3,
  };
  const paste = { kind: "paste" as const, key: "p1", text: "a\nb", chars: 3, lines: 2, preview: "a" };
  test("waiting attachments are kept per box in the order they came, removable by key, cleared on send", () => {
    let s = run([hello(wt("a"), wt("b")), { a: "attach", id: "a", items: [img] }]);
    s = run([{ a: "attach", id: "a", items: [paste, { ...img, key: "k2" }] }], s);
    expect(s.local.a?.attachments.map((x) => x.key)).toEqual(["k1", "p1", "k2"]);
    expect(localOf(s, "b").attachments).toEqual([]);
    s = run([{ a: "detach", id: "a", key: "p1" }], s);
    expect(s.local.a?.attachments.map((x) => x.key)).toEqual(["k1", "k2"]);
    s = run([{ a: "clear-attachments", id: "a" }], s);
    expect(s.local.a?.attachments).toEqual([]);
  });
  test("a picture drawn on takes the place of the chip it was drawn from, or joins the end when that one has gone", () => {
    const drawn = { ...img, key: "k3", upload: "", uploading: true };
    let s = run([hello(wt("a")), { a: "attach", id: "a", items: [img, paste, { ...img, key: "k2" }] }]);
    s = run([{ a: "attach", id: "a", items: [drawn], over: "k1" }], s);
    expect(s.local.a?.attachments.map((x) => x.key)).toEqual(["k3", "p1", "k2"]);
    s = run([{ a: "attach", id: "a", items: [{ ...drawn, key: "k4" }], over: "k1" }], s);
    expect(s.local.a?.attachments.map((x) => x.key)).toEqual(["k3", "p1", "k2", "k4"]);
  });
  test("a chip can join directly behind another, and joins the end when that one has gone", () => {
    const shot = { ...img, key: "k3", shows: ["#buy"], drawn: "outline" as const };
    let s = run([hello(wt("a")), { a: "attach", id: "a", items: [img, paste, { ...img, key: "k2" }] }]);
    s = run([{ a: "attach", id: "a", items: [shot], after: "k1" }], s);
    expect(s.local.a?.attachments.map((x) => x.key)).toEqual(["k1", "k3", "p1", "k2"]);
    s = run([{ a: "attach", id: "a", items: [{ ...shot, key: "k4" }], after: "nobody" }], s);
    expect(s.local.a?.attachments.map((x) => x.key)).toEqual(["k1", "k3", "p1", "k2", "k4"]);
    // what ties a picture to its element goes to the wire with it, and to the picture drawn over it
    expect(toInput(s.local.a!.attachments[1]!)).toMatchObject({ shows: ["#buy"], drawn: "outline" });
    expect(tieOf(s.local.a!.attachments, "k3")).toEqual({ shows: ["#buy"], drawn: "outline" });
    expect(tieOf(s.local.a!.attachments, "k1")).toEqual({});
    expect(tieOf(s.local.a!.attachments, "p1")).toEqual({});
  });
  const file = { kind: "file" as const, upload: "u2", name: "run.jsonl", bytes: 9, text: true };
  test("an upload's chip is up while its bytes travel, settles when they land, and stays off if taken off", () => {
    const flying = { ...file, key: "f1", upload: "", text: false, uploading: true };
    let s = run([hello(wt("a")), { a: "attach", id: "a", items: [flying] }]);
    expect(s.local.a?.attachments.map(isUploading)).toEqual([true]);
    // nothing the daemon can be told, or a message can carry, until it lands
    expect(settledInputs(s.local.a?.attachments ?? [])).toEqual([]);
    s = run([{ a: "attached", id: "a", key: "f1", item: { ...file, key: "f1" } }], s);
    expect(settledInputs(s.local.a?.attachments ?? [])).toEqual([file]);
    const gone = run([{ a: "detach", id: "a", key: "f1" }], s);
    expect(reducer(gone, { a: "attached", id: "a", key: "f1", item: { ...file, key: "f1" } })).toBe(gone);
  });
  test("an upload's chip ticks in percent while its bytes go, and the figure leaves with the wire and the landing", () => {
    const flying = { ...file, key: "f1", upload: "", text: false, uploading: true };
    let s = run([hello(wt("a")), { a: "attach", id: "a", items: [flying] }]);
    s = run([{ a: "upload-progress", id: "a", key: "f1", progress: 37 }], s);
    expect(s.local.a?.attachments[0]).toMatchObject({ progress: 37 });
    expect(toInput(s.local.a?.attachments[0] ?? flying)).not.toHaveProperty("progress");
    s = run([{ a: "attached", id: "a", key: "f1", item: { ...file, key: "f1" } }], s);
    expect(s.local.a?.attachments[0]).not.toHaveProperty("progress");
    // a chip that has landed, or is gone, takes no figure
    expect(reducer(s, { a: "upload-progress", id: "a", key: "f1", progress: 50 })).toBe(s);
    expect(reducer(s, { a: "upload-progress", id: "a", key: "nope", progress: 50 })).toBe(s);
  });
  test("what goes to the wire leaves the key, the local thumbnail and the chip's figures behind", () => {
    expect(toInput({ ...img, local: "blob:x", uploading: false })).toEqual({
      kind: "image",
      name: "a.png",
      mimeType: "image/png",
      upload: "u1",
      width: 2,
      height: 1,
      bytes: 3,
    });
    expect(toInput(paste)).toEqual({ kind: "paste", text: "a\nb" });
  });
  test("hello lays the daemon's chips into the boxes, but not over what this tab attached meanwhile", () => {
    const h = hello(wt("a"), wt("b"));
    if (h.a !== "server" || h.msg.t !== "hello") throw new Error("hello is a server frame");
    const lists = { a: [file, { kind: "paste" as const, text: "a\nb" }], b: [file] };
    const s = run([{ a: "attach", id: "b", items: [paste] }, server({ ...h.msg, attachments: lists })]);
    // a paste back from the daemon gets the figures its chip shows
    expect(s.local.a?.attachments).toMatchObject([file, { kind: "paste", text: "a\nb", lines: 2, preview: "a" }]);
    expect(new Set(s.local.a?.attachments.map((x) => x.key)).size).toBe(2);
    expect(s.local.b?.attachments).toEqual([paste]);
  });
  test("another tab's list replaces the box's, keeps the chips it shares and this tab's uploads in flight", () => {
    const flying = { ...file, key: "f9", upload: "", uploading: true };
    let s = run([hello(wt("a")), { a: "attach", id: "a", items: [paste, { ...file, key: "f1" }, flying] }]);
    const frame = (items: AttachmentInput[], clientId = "other") =>
      server({ t: "attachments", boxId: "a", items, clientId });
    s = run([frame([file, { kind: "file", upload: "u3", name: "b.pdf", bytes: 2, text: false }])], s);
    expect(s.local.a?.attachments.map((x) => (x.kind === "file" ? x.upload : x.kind))).toEqual(["u2", "u3", ""]);
    // the chip both lists hold is the same chip, so nothing on screen is rebuilt
    expect(s.local.a?.attachments[0]?.key).toBe("f1");
    // this tab's own frame is one it already has
    expect(reducer(s, frame([], ME))).toBe(s);
    s = run([frame([])], s);
    expect(s.local.a?.attachments).toEqual([flying]);
  });
  test("an attachment opens a collapsed chat, since its chip is the only sign it landed", () => {
    const s = run([hello(wt("a")), { a: "toggle-chat" }, { a: "attach", id: "a", items: [paste] }]);
    expect(s.layout.chat).toBe(true);
  });
  test("a sent message keeps its refs for the bubble, in the order they were attached", () => {
    const refs = [
      { kind: "paste" as const, n: 1, chars: 3, lines: 2, preview: "a", file: "1.txt" },
      {
        kind: "image" as const,
        n: 1,
        name: "a.png",
        mimeType: "image/png",
        bytes: 3,
        width: 2,
        height: 1,
        file: "1.png",
      },
    ];
    const s = run([hello(wt("a")), agent("a", { type: "user-message", text: "see", ts: 0, attachments: refs })]);
    expect(s.local.a?.chat[0]).toEqual({ kind: "user", text: "see", attachments: refs, seq: 0 });
  });
});

describe("agent slash commands", () => {
  test("the advertised list is kept per worktree and replaced wholesale", () => {
    const one = [{ name: "review", description: "review a PR" }];
    let s = run([hello(wt("a"), wt("b")), server({ t: "agent-commands", worktreeId: "a", commands: one })]);
    expect(s.local.a?.commands).toEqual(one);
    expect(localOf(s, "b").commands).toEqual([]);
    const two = [{ name: "ship", description: "ship it", hint: "<branch>" }];
    s = run([server({ t: "agent-commands", worktreeId: "a", commands: two })], s);
    expect(s.local.a?.commands).toEqual(two);
  });
});

describe("drafts", () => {
  test("the composer draft is kept per worktree and survives switching", () => {
    const s = run([
      hello(wt("a"), wt("b")),
      { a: "set-draft", id: "a", text: "half a thought" },
      { a: "activate", id: "b" },
    ]);
    expect(s.local.a?.draft).toBe("half a thought");
    expect(localOf(s, "b").draft).toBe("");
  });
  const helloWith = (drafts: Record<string, string>, ...w: WorktreeStatus[]): Action => {
    const h = hello(...w);
    if (h.a !== "server" || h.msg.t !== "hello") throw new Error("hello is a server frame");
    return server({ ...h.msg, drafts });
  };
  test("hello lays the daemon's drafts into the boxes, but not over what this tab wrote meanwhile", () => {
    const s = run([
      { a: "set-draft", id: "b", text: "typed offline" },
      helloWith({ a: "from the phone", b: "older", "draft:r1": "a new worktree" }, wt("a"), wt("b")),
    ]);
    expect(s.local.a?.draft).toBe("from the phone");
    expect(s.local.b?.draft).toBe("typed offline");
    expect(s.local["draft:r1"]?.draft).toBe("a new worktree");
  });
  test("another tab's draft fills the box; this tab's own frame and a walk in progress are left alone", () => {
    let s = run([hello(wt("a")), server({ t: "draft", boxId: "a", text: "from elsewhere", clientId: "other" })]);
    expect(s.local.a?.draft).toBe("from elsewhere");
    const before = run([{ a: "set-draft", id: "a", text: "mine, newer" }], s);
    expect(reducer(before, server({ t: "draft", boxId: "a", text: "mine", clientId: ME }))).toBe(before);
    s = run([{ a: "walk", id: "a", walk: { at: 1, from: "" }, text: "a sent message" }], s);
    s = run([server({ t: "draft", boxId: "a", text: "late", clientId: "other" })], s);
    expect(s.local.a?.draft).toBe("a sent message");
  });
  test("a box with words in it outlives its row, which an archive keeps under the same id", () => {
    let s = run([hello(wt("a"), wt("b")), { a: "set-draft", id: "a", text: "unsent" }]);
    s = run([worktrees(wt("b"))], s);
    expect(s.local.a?.draft).toBe("unsent");
    s = run([server({ t: "draft", boxId: "a", text: "", clientId: "daemon" }), worktrees(wt("b"))], s);
    expect(s.local.a).toBeUndefined();
  });
  test("a message sent from an archived page is a plain send, carried into the row the daemon lists for it", () => {
    // the daemon lists the row at the press and checks its tree out behind it: the bubble is up
    // from the send, and the row arriving under the same id takes the page's place with it
    let s = run([hello(wt("b")), { a: "sending", id: "a", message: { text: "one more thing" } }]);
    expect(s.local.a?.sending).toEqual({ message: { text: "one more thing" }, at: expect.any(Number) });
    s = run([worktrees(wt("b"), wt("a", "worktree", ME))], s);
    expect(s.activeId).toBe("a");
    expect(s.local.a?.sending?.message).toEqual({ text: "one more thing" });
    // the mark holds through the checkout, until the agent's own copy and the row's word arrive
    s = run([agent("a", { type: "user-message", text: "one more thing", ts: 0 })], s);
    expect(s.local.a?.sending).toEqual({ at: expect.any(Number) });
    expect(s.local.a?.chat.at(-1)).toMatchObject({ kind: "user", text: "one more thing" });
    s = run([worktrees(wt("b"), { ...wt("a", "worktree", ME), agent: "working" })], s);
    expect(s.local.a?.sending).toBeUndefined();
  });
  test("a message sent from a found worktree's page goes with the selection to the record that takes its place", () => {
    // a found row has no record; the daemon lists one under an id of its own and the found row
    // leaves the list, so the bubble has to move before the found row's local is pruned
    const found: WorktreeStatus = { ...wt("found"), worktree: undefined };
    let s = run([
      hello(wt("b"), found),
      { a: "activate", id: "found" },
      { a: "sending", id: "found", message: { text: "mine now" } },
    ]);
    s = run([worktrees(wt("b"), wt("new", "worktree", ME))], s);
    expect(s.activeId).toBe("new");
    expect(s.local.new?.sending).toEqual({ message: { text: "mine now" }, at: expect.any(Number) });
    expect(s.local.found).toBeUndefined();
  });
  test("a send from the lead row shows as sent and working until the row says so itself", () => {
    let s = run([
      hello(wt("main", "main"), wt("sp", "spare")),
      { a: "sending", id: "sp", message: { text: "fix it" } },
    ]);
    expect(s.local.sp?.sending).toEqual({ message: { text: "fix it" }, at: expect.any(Number) });
    // the agent's copy takes the words; the mark holds until a status frame says busy
    s = run([agent("sp", { type: "user-message", text: "fix it", ts: 0 })], s);
    expect(s.local.sp?.sending).toEqual({ at: expect.any(Number) });
    s = run([worktrees(wt("main", "main"), { ...wt("sp", "worktree", ME), agent: "working" })], s);
    expect(s.local.sp?.sending).toBeUndefined();
    // the status outrunning the message leaves the words up, and the message then takes it all
    s = run(
      [worktrees(wt("main", "main"), wt("sp", "worktree", ME)), { a: "sending", id: "sp", message: { text: "more" } }],
      s,
    );
    s = run([worktrees(wt("main", "main"), { ...wt("sp", "worktree", ME), agent: "working" })], s);
    expect(s.local.sp?.sending).toEqual({ message: { text: "more" }, at: expect.any(Number) });
    s = run([agent("sp", { type: "user-message", text: "more", ts: 2 })], s);
    expect(s.local.sp?.sending).toBeUndefined();
    // a turn over before any status frame ends it too, and so does a message handed back
    s = run(
      [
        { a: "sending", id: "sp", message: { text: "again" } },
        agent("sp", { type: "turn-end", stopReason: "end_turn", ts: 1 }),
      ],
      s,
    );
    expect(s.local.sp?.sending).toBeUndefined();
    s = run([{ a: "sending", id: "sp", message: { text: "again" } }], s);
    s = run([server({ t: "unsent", boxId: "sp", text: "again", items: [], message: "refused" })], s);
    expect(s.local.sp?.sending).toBeUndefined();
  });
  test("sent from main as the lead, the placeholder moves to the row made for the message", () => {
    let s = run([hello(wt("main", "main")), { a: "sending", id: "main", message: { text: "fix it" } }]);
    s = run([worktrees(wt("main", "main"), wt("new", "worktree", ME))], s);
    expect(s.activeId).toBe("new");
    expect(s.local.main?.sending).toBeUndefined();
    expect(s.local.new?.sending).toEqual({ message: { text: "fix it" }, at: expect.any(Number) });
  });
  test("a send empties the box here, ends a walk, and counts, so the log goes to its end on every one", () => {
    const chip = { kind: "file" as const, key: "f1", upload: "u1", name: "run.jsonl", bytes: 9, text: true };
    let s = run([hello(wt("a"))]);
    expect(s.local.a?.sent).toBeUndefined();
    s = run(
      [
        { a: "walk", id: "a", walk: { at: 3, from: "" }, text: "said before" },
        { a: "attach", id: "a", items: [chip] },
        { a: "notice", id: "a", text: "still uploading" },
        { a: "sent-box", id: "a" },
      ],
      s,
    );
    expect(s.local.a?.draft).toBe("");
    expect(s.local.a?.attachments).toEqual([]);
    expect(s.local.a?.mark).toBeUndefined();
    expect(s.local.a?.notice).toBeUndefined();
    s = run([{ a: "sent-box", id: "a" }], s);
    expect(s.local.a?.sent).toBe(2);
  });
  test("an answer to an ask counts as a send for the log, and leaves the plain box's draft alone", () => {
    let s = run([hello(wt("a")), { a: "set-draft", id: "a", text: "half a thought" }]);
    s = run([{ a: "answered", id: "a" }], s);
    expect(s.local.a?.sent).toBe(1);
    expect(s.local.a?.draft).toBe("half a thought");
  });
  test("a message no agent took comes back to its box, words and chips, with the reason under it", () => {
    const item = { kind: "file" as const, upload: "u1", name: "run.jsonl", bytes: 9, text: true };
    let s = run([hello(wt("a"), wt("b")), { a: "sent-box", id: "a" }]);
    // an error is said and gives nothing back
    s = run([server({ t: "error", message: "the check is still running", worktreeId: "a" })], s);
    expect(s.local.a?.draft ?? "").toBe("");
    // something attached since stays, after what comes back
    const since = { ...item, key: "f3", upload: "u3", name: "new.txt" };
    s = run([{ a: "attach", id: "a", items: [since] }], s);
    const message = "worktree still starting; try again in a moment";
    s = run([server({ t: "unsent", boxId: "a", text: "what failed here", items: [item], message })], s);
    expect(s.local.a?.draft).toBe("what failed here");
    expect(s.local.a?.attachments.map((a) => ("upload" in a ? a.upload : ""))).toEqual(["u1", "u3"]);
    expect(s.local.a?.notice).toBe(message);
  });
  test("words typed since a message was sent stay when it comes back unsent", () => {
    let s = run([hello(wt("a")), { a: "sent-box", id: "a" }, { a: "set-draft", id: "a", text: "second thought" }]);
    s = run([server({ t: "unsent", boxId: "a", text: "first", items: [], message: "refused" })], s);
    expect(s.local.a?.draft).toBe("second thought");
    expect(s.local.a?.notice).toBe("refused");
  });
  test("a restore handed back unsent stops showing as sent and is back in the page's box", () => {
    let s = run([
      hello(wt("b")),
      { a: "sending", id: "a", message: { text: "one more thing" } },
      { a: "sent-box", id: "a" },
    ]);
    const message = "that archived worktree is gone";
    s = run([server({ t: "unsent", boxId: "a", text: "one more thing", items: [], message })], s);
    expect(s.local.a?.sending).toBeUndefined();
    expect(s.local.a?.draft).toBe("one more thing");
    expect(s.local.a?.notice).toBe(message);
  });
  test("a restore refused after its row was listed brings the archived page back up with the box", () => {
    const gone = {
      id: "a",
      repoId: "r",
      title: "a",
      branch: "toyon/a",
      path: "/tmp/a",
      createdAt: 0,
      archivedAt: 0,
      restorable: true,
      transcript: "/x/a/transcript.jsonl",
    };
    // the row came and went: the tab followed it off the page, and the daemon re-listed the archive
    let s = run([
      hello(wt("b")),
      server({ t: "archived", repoId: "r", items: [gone] }),
      { a: "open-archived", id: "a" },
      { a: "sending", id: "a", message: { text: "one more thing" } },
      { a: "sent-box", id: "a" },
      worktrees(wt("b"), wt("a", "worktree", ME)),
    ]);
    expect(s.archivedPage).toBeNull();
    expect(s.activeId).toBe("a");
    s = run([worktrees(wt("b"))], s);
    expect(s.activeId).toBe("b");
    const message = "a's kept commits are gone from git";
    s = run([server({ t: "unsent", boxId: "a", text: "one more thing", items: [], message })], s);
    expect(s.archivedPage).toBe("a");
    expect(s.local.a?.draft).toBe("one more thing");
    expect(s.local.a?.notice).toBe(message);
    // a plain refusal into a row that is still listed opens no page
    const t = run([hello(wt("b"), wt("a")), server({ t: "unsent", boxId: "a", text: "x", items: [], message })]);
    expect(t.archivedPage).toBeNull();
  });
  test("a walk writes the draft and its place together, and any other write to the draft ends it", () => {
    let s = run([hello(wt("a")), { a: "walk", id: "a", walk: { at: 3, from: "" }, text: "fix the header" }]);
    expect(s.local.a?.draft).toBe("fix the header");
    expect(s.local.a?.mark).toEqual({ by: "walk", at: 3, from: "" });
    s = run([{ a: "set-draft", id: "a", text: "fix the header again" }], s);
    expect(s.local.a?.draft).toBe("fix the header again");
    expect(s.local.a?.mark).toBeUndefined();
  });
  test("a search hit marks its row; a walk takes the mark, and a message or leaving the worktree ends it", () => {
    let s = run([hello(wt("a"), wt("b")), { a: "activate", id: "a" }, { a: "reveal", id: "a", seq: 4 }]);
    expect(s.local.a?.mark).toEqual({ by: "reveal", seq: 4, n: 1 });
    // the same hit picked again scrolls to it again
    s = run([{ a: "reveal", id: "a", seq: 4 }], s);
    expect(s.local.a?.mark).toEqual({ by: "reveal", seq: 4, n: 2 });
    // writing a reply leaves it; walking back through what was sent takes it
    s = run([{ a: "set-draft", id: "a", text: "and" }], s);
    expect(s.local.a?.mark?.by).toBe("reveal");
    s = run([{ a: "walk", id: "a", walk: { at: 1, from: "" }, text: "fix" }], s);
    expect(s.local.a?.mark).toEqual({ by: "walk", at: 1, from: "" });
    s = run([{ a: "reveal", id: "a", seq: 4 }], s);
    expect(s.local.a?.mark).toEqual({ by: "reveal", seq: 4, n: 1 });
    s = run([{ a: "walk", id: "a", walk: null, text: "" }], s);
    expect(s.local.a?.mark?.by).toBe("reveal");
    s = run([agent("a", { type: "user-message", text: "next", ts: 0 })], s);
    expect(s.local.a?.mark).toBeUndefined();
    s = run(
      [
        { a: "reveal", id: "a", seq: 4 },
        { a: "activate", id: "b" },
      ],
      s,
    );
    expect(s.local.a?.mark).toBeUndefined();
  });
  test("a row carries the seq a search names it by, live or backfilled: a message its own, prose its first delta's", () => {
    const said = { type: "user-message" as const, text: "q", ts: 0 };
    const live = run([
      hello(wt("a")),
      server({ t: "agent", worktreeId: "a", seq: 3, event: said }),
      server({ t: "agent", worktreeId: "a", seq: 4, event: { type: "text-delta", text: "an" } }),
      server({ t: "agent", worktreeId: "a", seq: 5, event: { type: "text-delta", text: "swer" } }),
    ]);
    expect(live.local.a?.chat).toEqual([
      { kind: "user", text: "q", seq: 3 },
      { kind: "assistant", text: "answer", seq: 4 },
    ]);
    const events = [
      { seq: 3, event: said },
      { seq: 4, event: { type: "text-delta" as const, text: "answer" } },
    ];
    const back = run([hello(wt("a")), server({ t: "backfill", worktreeId: "a", events, last: 0 })]);
    expect(back.local.a?.chat).toEqual(live.local.a?.chat);
  });
  test("a hit in an archived chat opens its page with the hit marked", () => {
    const gone = {
      id: "z",
      repoId: "r",
      title: "side",
      branch: "toyon/side",
      path: "/w/z",
      createdAt: 0,
      archivedAt: 1,
      restorable: true,
      transcript: "/a/z/transcript.jsonl",
    };
    const said = { type: "user-message" as const, text: "q", ts: 0 };
    const s = run([
      hello(wt("a")),
      server({ t: "archived", repoId: "r", items: [gone] }),
      { a: "open", overlay: { kind: "chats" } },
      { a: "open-archived", id: "z" },
      { a: "reveal", id: "z", seq: 0 },
      { a: "close" },
      server({ t: "backfill", worktreeId: "z", events: [{ seq: 0, event: said }], last: 0 }),
      worktrees(wt("a")),
    ]);
    expect(s.archivedPage).toBe("z");
    expect(s.local.z?.mark).toEqual({ by: "reveal", seq: 0, n: 1 });
  });
  test("the chats palette's answer is kept for its project and goes with the project", () => {
    const answer = { query: "footer", hits: [], truncated: false, asks: {} };
    let s = run([helloIn([repo("r")], wt("a")), server({ t: "chat-hits", repoId: "r", ...answer })]);
    expect(s.chats.r).toEqual(answer);
    s = run([hello(wt("a"))], s);
    expect(s.chats.r).toBeUndefined();
  });
  test("a failure the agent was sent to fix draws nothing: the transcript's own row says it", () => {
    const s = run([
      hello(wt("main", "main"), wt("a")),
      { a: "activate", id: "main" },
      server({ t: "shipped", worktreeId: "a", ok: false, message: "conflicts", asked: true }),
    ]);
    expect(s.activeId).toBe("main");
    expect(localOf(s, "a").chat).toEqual([]);
    expect(s.local.a?.draft ?? "").toBe("");
  });
});

describe("git status", () => {
  test("a frame below the version held is dropped, and the same version again lands only with the extras", () => {
    const s = run([
      hello(wt("a")),
      server({ t: "git-status", worktreeId: "a", version: 3, files: [{ xy: " M", path: "x" }] }),
    ]);
    const old = reducer(s, server({ t: "git-status", worktreeId: "a", version: 2, files: [] }));
    expect(old.local.a?.git?.files).toHaveLength(1);
    const same = reducer(s, server({ t: "git-status", worktreeId: "a", version: 3, files: [] }));
    expect(same.local.a?.git).toBe(s.local.a?.git);
    const full = { xy: " M", path: "x", add: 2, del: 1 };
    const extras = reducer(
      s,
      server({ t: "git-status", worktreeId: "a", version: 3, files: [full], extras: { committed: [] } }),
    );
    expect(extras.local.a?.git?.files).toEqual([full]);
    expect(extras.local.a?.git?.extras).toEqual({ committed: [] });
  });
  test("a core frame keeps a file's counts while its letter stands, and the extras while HEAD does", () => {
    const committed = [{ xy: "M ", path: "c" }];
    const full = server({
      t: "git-status",
      worktreeId: "a",
      version: 2,
      head: "h1",
      files: [
        { xy: " M", path: "x", add: 2, del: 1 },
        { xy: "??", path: "y", add: 5, del: 0 },
      ],
      extras: { committed, turn: { base: "b", files: [] } },
    });
    const s = run([hello(wt("a")), full]);
    const core = reducer(
      s,
      server({
        t: "git-status",
        worktreeId: "a",
        version: 3,
        head: "h1",
        files: [
          { xy: " M", path: "x" },
          { xy: "A ", path: "y" },
          { xy: " M", path: "z" },
        ],
      }),
    );
    expect(core.local.a?.git?.files).toEqual([
      { xy: " M", path: "x", add: 2, del: 1 },
      { xy: "A ", path: "y" },
      { xy: " M", path: "z" },
    ]);
    expect(core.local.a?.git?.extras).toEqual({ committed, turn: { base: "b", files: [] } });
    // HEAD moved: the committed list and the turn went with it
    const moved = reducer(
      s,
      server({ t: "git-status", worktreeId: "a", version: 3, head: "h2", files: [{ xy: " M", path: "x" }] }),
    );
    expect(moved.local.a?.git?.extras).toBeUndefined();
    // a clean tree has no turn to show
    const clean = reducer(s, server({ t: "git-status", worktreeId: "a", version: 3, head: "h1", files: [] }));
    expect(clean.local.a?.git?.extras).toEqual({ committed });
  });
  test("changed ranges survive the extras over the same state, go for listed files on a new one, and all go with HEAD", () => {
    const s = run([
      hello(wt("a")),
      server({
        t: "git-status",
        worktreeId: "a",
        version: 1,
        head: "h1",
        files: [
          { xy: " M", path: "x.ts", add: 1, del: 0 },
          { xy: " M", path: "y.ts", add: 1, del: 0 },
        ],
        extras: { committed: [{ xy: "M ", path: "z.ts" }] },
      }),
      server({ t: "changed-ranges", worktreeId: "a", path: "x.ts", ranges: [[1, 2]], lineOffset: 0 }),
      server({ t: "changed-ranges", worktreeId: "a", path: "y.ts", ranges: [[3, 3]], lineOffset: 0 }),
      server({ t: "changed-ranges", worktreeId: "a", path: "z.ts", ranges: [[7, 9]], lineOffset: 0 }),
    ]);
    // a core frame for a new state: x.ts is still listed and y.ts was, so either may have moved;
    // z.ts is committed work nothing in the tree touched
    const core = reducer(
      s,
      server({ t: "git-status", worktreeId: "a", version: 2, head: "h1", files: [{ xy: " M", path: "x.ts" }] }),
    );
    expect(Object.keys(core.local.a?.changedRanges ?? {})).toEqual(["z.ts"]);
    const again = reducer(
      core,
      server({ t: "changed-ranges", worktreeId: "a", path: "x.ts", ranges: [[1, 1]], lineOffset: 0 }),
    );
    const extras = reducer(
      again,
      server({
        t: "git-status",
        worktreeId: "a",
        version: 2,
        head: "h1",
        files: [{ xy: " M", path: "x.ts", add: 1, del: 0 }],
        extras: { committed: [] },
      }),
    );
    expect(Object.keys(extras.local.a?.changedRanges ?? {})).toEqual(["z.ts", "x.ts"]);
    const head = reducer(extras, server({ t: "git-status", worktreeId: "a", version: 3, head: "h2", files: [] }));
    expect(head.local.a?.changedRanges).toEqual({});
  });
  test("a new socket may be a new daemon: hello lets the first frame land, and the drop asks the listing again", () => {
    const s = run([
      hello(wt("a")),
      server({ t: "git-status", worktreeId: "a", version: 9, files: [{ xy: " M", path: "x" }] }),
      { a: "files-asked", worktreeId: "a", index: "i", disk: "d" },
    ]);
    expect(s.local.a?.filesFor).toEqual({ index: "i", disk: "d" });
    const down = reducer(s, { a: "connected", v: false });
    expect(down.local.a?.filesFor).toBeUndefined();
    expect(down.local.a?.git?.files).toHaveLength(1);
    const back = reducer(down, hello(wt("a")));
    expect(back.local.a?.git?.version).toBe(0);
    const first = reducer(back, server({ t: "git-status", worktreeId: "a", version: 1, files: [] }));
    expect(first.local.a?.git?.files).toEqual([]);
  });
  describe("the files, made from the index and the status", () => {
    const status = (version: number, files: GitFileStatus[], head = "h1") =>
      server({ t: "git-status", worktreeId: "a", version, head, files });
    const asked = (files: GitFileStatus[], head: string | undefined = "h1"): Action => ({
      a: "files-asked",
      worktreeId: "a",
      index: indexKey(head, files),
      disk: diskKey(files),
    });
    const index = (...paths: string[]) => server({ t: "files", worktreeId: "a", paths, submodules: [] });
    const dirty: GitFileStatus[] = [
      { xy: " D", path: "gone.ts" },
      { xy: "??", path: "new.ts" },
    ];
    const listed = run([hello(wt("a")), status(1, dirty), asked(dirty), index("a.ts", "gone.ts")]);

    test("the index's paths are read against the status in hand", () => {
      expect(listed.local.a?.files).toEqual(["a.ts", "new.ts"]);
    });
    test("an edit moves no file in or out, so the list in hand stays", () => {
      const edited = reducer(listed, status(2, [...dirty, { xy: " M", path: "a.ts" }]));
      expect(edited.local.a?.files).toBe(listed.local.a?.files);
    });
    test("a file that is new or gone is in the list as the status says so, with nothing asked", () => {
      const more = reducer(listed, status(2, [...dirty, { xy: "??", path: "b.ts" }]));
      expect(more.local.a?.files).toEqual(["a.ts", "new.ts", "b.ts"]);
      const back = reducer(more, status(3, [{ xy: "??", path: "new.ts" }]));
      expect(back.local.a?.files).toEqual(["a.ts", "gone.ts", "new.ts"]);
    });
    test("a status under another index stands the list still until the index is read again", () => {
      // the commit took new.ts out of the status, and the index in hand was read before it held
      // the file: read against that, the file would leave the list
      const committed = reducer(listed, status(2, [], "h2"));
      expect(committed.local.a?.files).toBe(listed.local.a?.files);
      const reread = run([asked([], "h2"), index("a.ts", "new.ts")], committed);
      expect(reread.local.a?.files).toEqual(["a.ts", "new.ts"]);
      const after = reducer(reread, status(3, [{ xy: " D", path: "a.ts" }], "h2"));
      expect(after.local.a?.files).toEqual(["new.ts"]);
    });
    test("an index read back the same after a commit keeps the lists in hand, and stays in step from there", () => {
      // an edit committed: HEAD moves, the paths do not, and the status still names what it named
      const edited = run([status(2, dirty, "h2"), asked(dirty, "h2"), index("a.ts", "gone.ts")], listed);
      expect(edited.local.a?.tracked).toBe(listed.local.a?.tracked);
      expect(edited.local.a?.files).toBe(listed.local.a?.files);
      expect(edited.local.a?.submodules).toBe(listed.local.a?.submodules);
      const more = reducer(edited, status(3, [...dirty, { xy: "??", path: "b.ts" }], "h2"));
      expect(more.local.a?.files).toEqual(["a.ts", "new.ts", "b.ts"]);
      // the same paths under a status that moved a file: the index's list stays, the files do not
      const cleaned = run([status(4, [], "h3"), asked([], "h3"), index("a.ts", "gone.ts")], more);
      expect(cleaned.local.a?.tracked).toBe(listed.local.a?.tracked);
      expect(cleaned.local.a?.files).toEqual(["a.ts", "gone.ts"]);
    });
    test("the ignored files found again leave the list in hand where it is", () => {
      const first = reducer(listed, server({ t: "ignored-files", worktreeId: "a", ignored: [".env", "dist/"] }));
      expect(first.local.a?.ignored).toEqual([".env", "dist/"]);
      const again = reducer(first, server({ t: "ignored-files", worktreeId: "a", ignored: [".env", "dist/"] }));
      expect(again).toBe(first);
    });
    test("a listing asked before the first status is taken as asked under it, whichever lands first", () => {
      const under = { index: indexKey("h1", dirty), disk: diskKey(dirty) };
      const early = run([hello(wt("a")), asked([], undefined)]);
      const statusFirst = run([status(1, dirty), index("a.ts", "gone.ts")], early);
      expect(statusFirst.local.a?.filesFor).toEqual(under);
      expect(statusFirst.local.a?.files).toEqual(["a.ts", "new.ts"]);
      const indexFirst = run([index("a.ts", "gone.ts"), status(1, dirty)], early);
      expect(indexFirst.local.a?.filesFor).toEqual(under);
      expect(indexFirst.local.a?.files).toEqual(["a.ts", "new.ts"]);
      // and from there the status keeps the list in step, as it does for one asked under it
      const more = reducer(indexFirst, status(2, [...dirty, { xy: "??", path: "b.ts" }]));
      expect(more.local.a?.files).toEqual(["a.ts", "new.ts", "b.ts"]);
    });
  });
  test("the changes panel starts closed and opens itself once, at the first diff", () => {
    const clean = run([
      hello(wt("main", "main")),
      server({ t: "git-status", worktreeId: "main", version: 2, files: [] }),
    ]);
    // an empty status does not spend the one shot
    expect([clean.layout.changes, clean.changesAuto]).toEqual([false, true]);
    const dirty = server({ t: "git-status", worktreeId: "main", version: 3, files: [{ xy: " M", path: "a" }] });
    const opened = reducer(clean, dirty);
    expect([opened.layout.changes, opened.changesAuto]).toEqual([true, false]);
    // closed by hand, it stays closed however dirty the worktree gets
    const shut = reducer(opened, { a: "toggle-changes" });
    expect(reducer(shut, dirty).layout.changes).toBe(false);
  });
  test("a status for another worktree does not open the panel", () => {
    const s = run([
      hello(wt("main", "main"), wt("w1", "worktree")),
      server({ t: "git-status", worktreeId: "w1", version: 4, files: [{ xy: " M", path: "a" }] }),
    ]);
    expect(s.layout.changes).toBe(false);
  });
  test("a row the daemon marks landed drops the files its land committed; an edit after dirties it again", () => {
    const dirtyMsg = { t: "git-status" as const, worktreeId: "a", version: 5, files: [{ xy: " M", path: "x" }] };
    const dirty = server(dirtyMsg);
    const s = run([hello(wt("main", "main"), wt("a")), dirty]);
    expect(s.local.a?.git?.files).toHaveLength(1);
    const row = wt("a");
    const landed: WorktreeStatus = { ...row, dirty: 0, worktree: row.worktree && { ...row.worktree, landed: true } };
    // a row marked landed with a file still counted keeps its list: the file rode over the landing
    const kept = reducer(s, worktrees(wt("main", "main"), { ...landed, dirty: 1 }));
    expect(kept.local.a?.git?.files).toHaveLength(1);
    const on = reducer(s, worktrees(wt("main", "main"), landed));
    expect(on.local.a?.git?.files).toEqual([]);
    // a frame from before the land, the state the mark retired, is dropped; one after it stands
    const stale = reducer(on, dirty);
    expect(stale.local.a?.git?.files).toEqual([]);
    const edited = reducer(on, server({ ...dirtyMsg, version: 99 }));
    expect(edited.local.a?.git?.files).toHaveLength(1);
    expect(reducer(edited, worktrees(wt("main", "main"), landed)).local.a?.git?.files).toHaveLength(1);
  });
  test("focus-changes opens a shut panel and asks for the keyboard every time", () => {
    const shut = run([
      hello(wt("main", "main")),
      server({ t: "git-status", worktreeId: "main", version: 6, files: [] }),
    ]);
    expect(shut.layout.changes).toBe(false);
    const once = reducer(shut, { a: "focus-changes" });
    expect(once.layout.changes).toBe(true);
    expect(once.focusChanges).toBe(shut.focusChanges + 1);
    // already open and already asked: the request still has to be new, or the panel would only
    // take focus the first time
    expect(reducer(once, { a: "focus-changes" }).focusChanges).toBe(once.focusChanges + 1);
  });
  test("focus-changes with a tab opens the panel on it, and without one keeps the tab it had", () => {
    const s = run([hello(wt("main", "main"))]);
    const files = reducer(s, { a: "focus-changes", tab: "files" });
    expect([files.layout.changes, files.layout.changesTab]).toEqual([true, "files"]);
    expect(reducer(files, { a: "focus-changes" }).layout.changesTab).toBe("files");
    expect(reducer(files, { a: "changes-tab", v: "history" }).layout.changesTab).toBe("history");
  });
  test("the tab walk wraps both ways: files, changes, history", () => {
    const s = run([hello(wt("main", "main"))]);
    const on = (changesTab: "files" | "changes" | "history") => ({ ...s, layout: { ...s.layout, changesTab } });
    expect(changesTabStep(on("files"), 1)).toBe("changes");
    expect(changesTabStep(on("history"), 1)).toBe("files");
    expect(changesTabStep(on("files"), -1)).toBe("history");
  });
  test("focus-chat and focus-rail open their panels and ask for the keyboard every time", () => {
    const s = run([hello(wt("main", "main"))]);
    const shut = reducer(reducer(s, { a: "toggle-chat" }), { a: "toggle-rail" });
    const right = reducer(shut, { a: "focus-chat" });
    expect([shut.layout.chat, right.layout.chat, right.focusChat]).toEqual([false, true, shut.focusChat + 1]);
    expect(reducer(right, { a: "focus-chat" }).focusChat).toBe(right.focusChat + 1);
    const rail = reducer({ ...shut, railOpen: false }, { a: "focus-rail" });
    expect([rail.railOpen, rail.focusRail]).toEqual([true, shut.focusRail + 1]);
    expect(reducer(rail, { a: "focus-rail" }).focusRail).toBe(rail.focusRail + 1);
  });
  test("focus-terminal opens the pane and asks for the keyboard every time", () => {
    const s = run([hello(wt("main", "main"))]);
    const once = reducer(s, { a: "focus-terminal" });
    expect([s.layout.term, once.layout.term, once.focusTerm]).toEqual([false, true, s.focusTerm + 1]);
    expect(reducer(once, { a: "focus-terminal" }).focusTerm).toBe(once.focusTerm + 1);
  });
});

describe("terminal tabs", () => {
  test("a worktree starts on its shell and remembers the tab it was left on", () => {
    const s = run([hello(wt("a"), wt("b"))]);
    expect(localOf(s, "a").termStream).toBe("shell");
    const onWeb = reducer(s, { a: "term-stream", id: "a", stream: "web" });
    expect(localOf(onWeb, "a").termStream).toBe("web");
    // per worktree: picking a tab in one leaves the other where it was
    expect(localOf(onWeb, "b").termStream).toBe("shell");
  });

  test("opening a stream opens the pane, which is how the rail shows a crashed proc", () => {
    const s = run([hello(wt("a"))]);
    expect(s.layout.term).toBe(false);
    expect(reducer(s, { a: "term-stream", id: "a", stream: "api" }).layout.term).toBe(true);
  });
});

describe("streams and notices", () => {
  test("proc logs keep the last 401 lines per worktree", () => {
    const lines = Array.from({ length: 450 }, (_, i) =>
      server({ t: "log", worktreeId: "a", proc: "dev", line: `l${i}` }),
    );
    const s = run([hello(wt("a")), ...lines]);
    expect(localOf(s, "a").log.length).toBe(401);
    expect(localOf(s, "a").log[0]).toEqual({ proc: "dev", line: "l49" });
    expect(localOf(s, "a").log.at(-1)).toEqual({ proc: "dev", line: "l449" });
  });
  test("an error frame naming a worktree is read on its chat, which opens for it", () => {
    const shut = run([hello(wt("a")), { a: "toggle-chat" }]);
    expect(shut.layout.chat).toBe(false);
    const s = run([server({ t: "error", message: "nope", worktreeId: "a" })], shut);
    expect(localOf(s, "a").chat).toEqual([{ kind: "error", text: "nope" }]);
    expect(s.layout.chat).toBe(true);
  });
  test("an error frame naming no worktree is read under the composer on screen", () => {
    const s = run([hello(wt("a")), server({ t: "error", message: "nope" })]);
    expect(localOf(s, "a").notice).toBe("nope");
    expect(localOf(s, "a").chat).toEqual([]);
    // with no box on screen there is nowhere to say it, and nothing to say it about
    expect(run([server({ t: "error", message: "nope" })]).local).toEqual({});
  });
  test("a refused create is read on the new-project view, until the next edit", () => {
    const page = { ...newProjectState({ mode: "create", name: "x", parent: "~/p" }), phase: "creating" as const };
    const s = run([{ a: "new-project", v: page }, server({ t: "error", message: "x already exists" })]);
    expect(s.newProject).toMatchObject({ phase: "editing", error: "x already exists" });
    expect(run([{ a: "new-project-set", v: { phase: "editing" } }], s).newProject?.error).toBe("x already exists");
    expect(run([{ a: "new-project-set", v: { name: "y" } }], s).newProject?.error).toBeUndefined();
  });
  test("a merged land is a row on the chat with the siblings to clean up; a page the land sends is opened once", () => {
    const base = [hello(wt("a"), wt("b"))];
    // the row is the daemon's transcript event, so it reads back after a reload; the frame that
    // ends the op adds nothing to the chat
    const merged = run([
      ...base,
      agent("a", { type: "landed", message: "a is on main", ts: 0 }),
      server({ t: "shipped", worktreeId: "a", ok: true, message: "a is on main" }),
    ]);
    expect(localOf(merged, "a").chat).toEqual([{ kind: "landed", text: "a is on main", ts: 0 }]);
    expect(merged.openUrl).toBeNull();
    // the landing rides along when the event carries it, so the row can say what landed
    const mark = { base: "x", tip: "y", at: 0, subjects: ["add the thing"] };
    const said = run([...base, agent("a", { type: "landed", message: "m", mark, ts: 0 })]);
    expect(localOf(said, "a").chat).toEqual([{ kind: "landed", text: "m", mark, ts: 0 }]);
    // and the pull request it went through, for the row to link once the foot no longer offers it
    const byPr = run([...base, agent("a", { type: "landed", message: "m", mark, url: "https://x/pull/1", ts: 0 })]);
    expect(localOf(byPr, "a").chat).toEqual([{ kind: "landed", text: "m", mark, url: "https://x/pull/1", ts: 0 }]);
    // a PR the land opened sends no page: the row's own press opens it
    const pr = run([...base, server({ t: "shipped", worktreeId: "a", ok: true, message: "PR #1 opened" })]);
    expect(localOf(pr, "a").chat).toEqual([]);
    expect(pr.openUrl).toBeNull();
    const compare = run([...base, server({ t: "shipped", worktreeId: "a", ok: true, message: "m", url: "u" })]);
    expect(localOf(compare, "a").chat).toEqual([]);
    expect(compare.openUrl).toBe("u");
    expect(run([{ a: "opened-url" }], compare).openUrl).toBeNull();
  });
  test("a failed op is read on the worktree's chat, or under the composer when it had none", () => {
    const base = [hello(wt("a"))];
    const failed = run([...base, server({ t: "shipped", worktreeId: "a", ok: false, message: "nothing to commit" })]);
    expect(localOf(failed, "a").chat).toEqual([{ kind: "error", text: "nothing to commit" }]);
    const none = run([...base, server({ t: "shipped", worktreeId: "", ok: false, message: "setup failed" })]);
    expect(localOf(none, "a").notice).toBe("setup failed");
  });
  test("a notice stays under the box until something is written or attached", () => {
    const said = run([hello(wt("a")), { a: "notice", id: "a", text: "too many" }]);
    expect(localOf(said, "a").notice).toBe("too many");
    // a refused command empties the box on its way to saying why, so emptying keeps it
    expect(localOf(run([{ a: "set-draft", id: "a", text: "" }], said), "a").notice).toBe("too many");
    expect(localOf(run([{ a: "set-draft", id: "a", text: "h" }], said), "a").notice).toBeUndefined();
    const item = { kind: "paste" as const, key: "k", text: "t", chars: 1, lines: 1, preview: "t" };
    expect(localOf(run([{ a: "attach", id: "a", items: [item] }], said), "a").notice).toBeUndefined();
  });
  test("a named connect failure survives a later bare close and clears once the socket is back", () => {
    const down = run([{ a: "connected", v: false, failure: "down" }]);
    expect(down.connectFailure).toBe("down");
    expect(run([{ a: "connected", v: false }], down).connectFailure).toBe("down");
    expect(run([{ a: "connected", v: false, failure: null }], down).connectFailure).toBeNull();
    expect(run([{ a: "connected", v: true }], down).connectFailure).toBeNull();
  });
  test("a protocol mismatch marks the tab incompatible and disconnected", () => {
    const s = run([{ a: "connected", v: true }, { a: "incompatible" }]);
    expect(s.incompatible).toBe(true);
    expect(s.connected).toBe(false);
  });
  test("a mismatch names the newer side, and a daemon read again clears it", () => {
    expect(run([{ a: "incompatible" }]).daemonAhead).toBe(false);
    expect(run([{ a: "incompatible", ahead: true }]).daemonAhead).toBe(true);
    // a second hello from the other side of this app's protocol replaces the first
    expect(
      run([
        { a: "incompatible", ahead: true },
        { a: "incompatible", ahead: false },
      ]).daemonAhead,
    ).toBe(false);
    const level = run([
      { a: "incompatible", ahead: true },
      { a: "incompatible", v: false },
    ]);
    expect(level.incompatible).toBe(false);
    expect(level.daemonAhead).toBe(false);
  });
  test("an incompatible tab is bare: the rail, the docks and the panes have nothing to show", () => {
    expect(isBare(run([{ a: "connected", v: true }]))).toBe(false);
    const s = run([{ a: "connected", v: true }, { a: "incompatible" }]);
    expect(isBare(s)).toBe(true);
    expect(isFirstRun(s)).toBe(false);
  });
  test("the update frame replaces what hello said about Toyon's own version", () => {
    const update = {
      running: "0.2.0",
      latest: null,
      installed: "0.3.0",
      method: "npm",
      installing: false,
      failed: null,
      blocked: null,
      restarting: null,
    } as const;
    const s = run([hello(), server({ t: "update", update })]);
    expect(s.update?.installed).toBe("0.3.0");
    expect(run([server({ t: "update", update: null })], s).update).toBeNull();
  });
  test("zen toggles, and says nothing: the toggle's own tip carries the key", () => {
    const on = run([{ a: "toggle-zen" }]);
    expect(on.zen).toBe(true);
    const off = run([{ a: "toggle-zen" }], on);
    expect(off.zen).toBe(false);
  });
  test("zen asked for from the file gives the file the window, and closing it leaves zen on the page", () => {
    const open = run([hello(wt("a")), opening({ path: "README.md", seq: 1 })]);
    const onFile = run([{ a: "toggle-zen", file: true }], open);
    expect([onFile.zen, zenShowsFile(onFile)]).toEqual([true, true]);
    const closed = run([{ a: "close-editor" }], onFile);
    expect([closed.zen, zenShowsFile(closed)]).toEqual([true, false]);
    // a file opened under zen after that is a pane, off screen with the others
    expect(zenShowsFile(run([opening({ path: "b.ts", seq: 2 })], closed))).toBe(false);
    // and the way out takes the file's turn with it: the next zen is asked afresh
    const out = run([{ a: "toggle-zen" }], onFile);
    expect([out.zen, out.zenFile, out.editor?.path]).toEqual([false, false, "README.md"]);
  });
  test("zen on a file ends when a panel, the keyboard in one, or another row is asked for", () => {
    const onFile = run([
      hello(wt("a"), wt("b")),
      { a: "activate", id: "a" },
      opening({ path: "README.md", seq: 1 }),
      { a: "toggle-zen", file: true },
    ]);
    expect(zenShowsFile(onFile)).toBe(true);
    const asks: Action[] = [
      { a: "focus-chat" },
      { a: "focus-changes", tab: "files" },
      { a: "focus-rail" },
      { a: "focus-terminal" },
      { a: "toggle-chat" },
      { a: "toggle-design" },
      { a: "activate", id: "b" },
    ];
    for (const ask of asks) {
      const next = run([ask], onFile);
      expect([ask.a, next.zen, next.zenFile]).toEqual([ask.a, false, false]);
    }
    // a palette over the file, and a file opened in its place, are the file's window still
    const stays: Action[] = [{ a: "open", overlay: { kind: "quick-open" } }, opening({ path: "b.ts", seq: 2 })];
    for (const stay of stays) expect([stay.a, zenShowsFile(run([stay], onFile))]).toEqual([stay.a, true]);
    // zen on the page is left alone by all of it
    const onPage = run([hello(wt("a")), { a: "toggle-zen" }]);
    expect(run([{ a: "focus-chat" }], onPage).zen).toBe(true);
  });
  test("zen from the file with no file open is the page's, and a file run hands the window over", () => {
    expect(zenShowsFile(run([hello(wt("a")), { a: "toggle-zen", file: true }]))).toBe(false);
    const onFile = run([hello(wt("a")), opening({ path: "index.html", seq: 1 }), { a: "toggle-zen", file: true }]);
    const page = run([{ a: "zen-page" }], onFile);
    expect([page.zen, zenShowsFile(page), page.editor?.path]).toEqual([true, false, "index.html"]);
  });
  test("the terminal pane starts hidden and toggles", () => {
    expect(initial.layout.term).toBe(false);
    const on = run([{ a: "toggle-terminal" }]);
    expect(on.layout.term).toBe(true);
    expect(reducer(on, { a: "toggle-terminal" }).layout.term).toBe(false);
  });
});

// A dragover arrives every few hundred milliseconds; the store only moves when the place under the
// pointer does, so nothing re-renders on the beat.
describe("where a file drag is", () => {
  test("the same place again is the same state; another folder, or nowhere, is not", () => {
    const over = (v: DropZone | null): Action => ({ a: "drag-files", v });
    const s = reducer(initial, over({ at: "tree", worktreeId: "a", dir: "src" }));
    expect(reducer(s, over({ at: "tree", worktreeId: "a", dir: "src" }))).toBe(s);
    expect(reducer(s, over({ at: "tree", worktreeId: "a", dir: "" })).dragFiles).toEqual({
      at: "tree",
      worktreeId: "a",
      dir: "",
    });
    const c = reducer(s, over({ at: "centre" }));
    expect(reducer(c, over({ at: "centre" }))).toBe(c);
    expect(reducer(c, over(null)).dragFiles).toBeNull();
    const r = reducer(c, over({ at: "rail", worktreeId: "a" }));
    expect(reducer(r, over({ at: "rail", worktreeId: "a" }))).toBe(r);
    expect(reducer(r, over({ at: "rail", worktreeId: "b" })).dragFiles).toEqual({ at: "rail", worktreeId: "b" });
  });
});

// The pane opens a file before the daemon has read it; fileSync reads it and hands the store what
// it found, for the file the pane has open and no other.
describe("the editor's open file", () => {
  test("an open shows the file loading until a read of it lands", () => {
    const opened = run([hello(wt("a")), opening({ path: "x.ts", seq: 1 })]);
    expect(opened.editor).toMatchObject({ path: "x.ts", seq: 1, view: null, disk: null, focus: true, conflict: null });
    const read = reducer(opened, readInto("x.ts", { before: "a", after: "b" }));
    expect(read.editor).toMatchObject({
      view: "diff",
      disk: { before: "a", after: "b", version: "v1", writable: true },
    });
  });

  test("a loose file opens with its text as the disk, and no read of the daemon's touches it", () => {
    const loose = (v: Partial<OpenLoose> = {}): Action => ({
      a: "open-loose",
      v: {
        worktreeId: "a",
        name: "notes.md",
        text: "# hi",
        binary: false,
        tooLarge: false,
        source: { kind: "bytes" },
        seq: 3,
        ...v,
      },
    });
    const s = run([hello(wt("a")), loose()]);
    expect(s.editor).toMatchObject({
      path: "notes.md",
      seq: 3,
      view: "preview",
      focus: true,
      loose: { source: { kind: "bytes" } },
      disk: { before: "# hi", after: "# hi", version: null, writable: false, binary: false, tooLarge: false },
    });
    // a worktree file of the same name is another file
    expect(reducer(s, readInto("notes.md", { after: "x" }))).toBe(s);
    expect(reducer(s, { a: "editor-conflict", file: { worktreeId: "a", path: "notes.md" }, theirs: null })).toBe(s);
    // text with nothing behind it, a brief out of the transcript, is read and never saved
    const text = run([hello(wt("a")), loose({ source: { kind: "text" } })]);
    expect(text.editor).toMatchObject({
      view: "preview",
      loose: { source: { kind: "text" } },
      disk: { writable: false },
    });
    // a handle writes; more than the pane shows opens empty and locked whatever came with it
    const handle = { kind: "file" } as unknown as FileSystemFileHandle;
    expect(run([hello(wt("a")), loose({ source: { kind: "handle", handle } })]).editor?.disk?.writable).toBe(true);
    // the daemon's grant writes too
    const granted = run([
      hello(wt("a")),
      loose({ source: { kind: "grant", id: "g1", path: "/h/notes.md", version: "v1" } }),
    ]);
    expect(granted.editor?.disk?.writable).toBe(true);
    const big = run([hello(wt("a")), loose({ text: "", tooLarge: true, source: { kind: "handle", handle } })]);
    expect(big.editor?.disk).toMatchObject({ writable: false, tooLarge: true });
    // a save the browser refused locks the text, since no fresh read will come to unlock it
    const refused = reducer(run([hello(wt("a")), loose({ source: { kind: "handle", handle } })]), {
      a: "editor-refused",
      file: { worktreeId: "a", path: "notes.md" },
      message: "read-only: the browser would not save notes.md",
    });
    expect(refused.editor).toMatchObject({
      refused: "read-only: the browser would not save notes.md",
      disk: { writable: false },
    });
  });

  test("a read of a file that is not the open one changes nothing", () => {
    const s = run([hello(wt("a")), opening({ path: "b.ts", seq: 2 })]);
    expect(reducer(s, readInto("a.ts", { after: "a" }))).toBe(s);
    // a commit's copy of the same path is a different file
    expect(reducer(s, readInto("b.ts", { after: "b" }, { ref: "abc1234" }))).toBe(s);
    expect(run([{ a: "close-editor" }, readInto("b.ts")], s).editor).toBeNull();
  });

  test("with no view asked for, a changed file opens on its diff and an unchanged one as the file", () => {
    const viewOf = (before: string, after: string, view?: EditorView) =>
      run([hello(wt("a")), opening({ path: "x.ts", seq: 1, view }), readInto("x.ts", { before, after })]).editor?.view;
    expect(viewOf("a", "b")).toBe("diff");
    expect(viewOf("a", "a")).toBe("file");
    expect(viewOf("a", "b", "file")).toBe("file");
    // a file new to the branch is all additions: the file is its diff, even when the diff was asked for
    expect(viewOf("", "b")).toBe("file");
    expect(viewOf("", "b", "diff")).toBe("file");
  });

  test("a markdown file opens to be read rendered, unless its diff or its text was asked for", () => {
    const viewOf = (before: string, after: string, view?: EditorView) =>
      run([hello(wt("a")), opening({ path: "docs/x.md", seq: 1, view }), readInto("docs/x.md", { before, after })])
        .editor?.view;
    expect(viewOf("a", "a")).toBe("preview");
    // a changed one too: its diff is the page, marked
    expect(viewOf("a", "b")).toBe("preview");
    expect(viewOf("a", "b", "diff")).toBe("diff");
    expect(viewOf("a", "b", "file")).toBe("file");
    expect(viewOf("", "b")).toBe("preview");
    expect(viewOf("", "b", "diff")).toBe("preview");
    expect(viewOf("", "b", "file")).toBe("file");
    // a page that cannot be marked has its diff in its text
    const html = run([
      hello(wt("a")),
      opening({ path: "x.html", seq: 1 }),
      readInto("x.html", { before: "a", after: "b" }),
    ]);
    expect(html.editor?.view).toBe("diff");
  });

  test("a page opened with no view asked for is marked, and one asked for by name is read as it is", () => {
    const changed = { before: "a", after: "b" };
    const row = run([hello(wt("a")), opening({ path: "a.md", seq: 1 }), readInto("a.md", changed)]);
    expect(row.editor).toMatchObject({ view: "preview", marks: true });
    const eye = [opening({ path: "a.md", seq: 2, view: "preview", picked: true }), readInto("a.md", changed)];
    expect(run(eye, row).editor).toMatchObject({ view: "preview", marks: false });
    // the open file asked for again with no view keeps what the person left it showing
    expect(run([...eye, opening({ path: "a.md", seq: 3 })], row).editor).toMatchObject({
      view: "preview",
      marks: false,
    });
    // and the next file is marked again: the eye was that file's
    expect(run([...eye, opening({ path: "b.md", seq: 3 }), readInto("b.md", changed)], row).editor).toMatchObject({
      view: "preview",
      marks: true,
    });
    // the head's switch turns the marks on the page, and its seats carry the diff's answer across
    expect(reducer(row, { a: "editor-marks", v: false }).editor).toMatchObject({ view: "preview", marks: false });
    const code = reducer(row, { a: "editor-view", v: "diff" });
    expect(reducer(code, { a: "editor-view", v: "preview", marks: true }).editor).toMatchObject({
      view: "preview",
      marks: true,
    });
    // a page named with nothing said about its marks, as a file's menu names it, is the page as it is
    expect(reducer(code, { a: "editor-view", v: "preview" }).editor).toMatchObject({ view: "preview", marks: false });
    expect(reducer(initial, { a: "editor-marks", v: true }).editor).toBeNull();
  });

  test("opening the open file again keeps its text on screen while the fresh read is out", () => {
    const s = run([
      hello(wt("a")),
      opening({ path: "x.ts", seq: 1 }),
      readInto("x.ts", { before: "a", after: "b" }),
      opening({ path: "x.ts", seq: 2, focus: false }),
    ]);
    expect(s.editor).toMatchObject({ seq: 2, view: "diff", disk: { after: "b" }, focus: false });
    expect(reducer(s, opening({ path: "y.ts", seq: 3 })).editor).toMatchObject({
      path: "y.ts",
      view: null,
      disk: null,
    });
    // a commit's copy of the same path is a different file
    expect(reducer(s, opening({ path: "x.ts", ref: "abc1234", seq: 4 })).editor?.disk).toBeNull();
  });

  test("a line the page reported waits for the offset that maps it back to the file", () => {
    const line = { n: 55, fiber: true };
    const ranges = server({ t: "changed-ranges", worktreeId: "a", path: "x.tsx", ranges: [], lineOffset: 3 });
    // revealing 55 before the offset is known would land three lines past the element
    const waiting = run([hello(wt("a")), opening({ path: "x.tsx", seq: 1, view: "file", line })]);
    expect(waiting.editor?.line).toEqual(line);
    expect(reducer(waiting, ranges).editor?.line).toEqual({ n: 52 });
    // an offset already known places it as the file opens; a search hit is a file line already
    const known = run([hello(wt("a")), ranges, opening({ path: "x.tsx", seq: 1, line })]);
    expect(known.editor?.line).toEqual({ n: 52 });
    expect(reducer(known, opening({ path: "x.tsx", seq: 2, line: { n: 55 } })).editor?.line).toEqual({ n: 55 });
  });

  test("switching view keeps the file and spends the line it jumped to", () => {
    const s = run([
      hello(wt("a")),
      opening({ path: "x.tsx", seq: 1, view: "file", line: { n: 9 } }),
      readInto("x.tsx", { before: "a", after: "b" }),
    ]);
    const diff = reducer(s, { a: "editor-view", v: "diff" });
    expect(diff.editor).toMatchObject({ path: "x.tsx", view: "diff", disk: { after: "b" } });
    expect(diff.editor?.line).toBeUndefined();
    expect(reducer(initial, { a: "editor-view", v: "file" }).editor).toBeNull();
  });

  test("the rendered view picked by hand holds for the files opened after it", () => {
    // html pages: a changed one opens on the diff of its text unless the pick holds, where a
    // markdown file opens rendered either way
    const changed = { before: "a", after: "b" };
    const first = [hello(wt("a")), opening({ path: "a.html", seq: 1 }), readInto("a.html", changed)];
    const next = (path: string, seq: number) => [opening({ path, seq }), readInto(path, changed)];
    const toggled: Action[] = [...first, { a: "editor-view", v: "preview" }];
    expect(run(first).editor?.view).toBe("diff");
    expect(run([...first, ...next("b.html", 2)]).editor?.view).toBe("diff");
    expect(run([...toggled, ...next("b.html", 2)]).editor?.view).toBe("preview");
    // a file that does not render opens on its diff, and the pick is there for the one after it
    expect(run([...toggled, ...next("x.tsx", 2)]).editor?.view).toBe("diff");
    expect(run([...toggled, ...next("x.tsx", 2), ...next("b.html", 3)]).editor?.view).toBe("preview");
    // picking another view ends it, and an open that names its view is not second-guessed
    expect(run([...toggled, { a: "editor-view", v: "diff" }, ...next("b.html", 2)]).editor?.view).toBe("diff");
    const asked = [opening({ path: "b.html", seq: 2, view: "diff" }), readInto("b.html", changed)];
    expect(run([...toggled, ...asked]).editor?.view).toBe("diff");
    // a row's eye is a pick; a caller that opens every page rendered is not
    const eye = [opening({ path: "a.html", seq: 1, view: "preview", picked: true }), readInto("a.html", changed)];
    expect(run([hello(wt("a")), ...eye, ...next("b.html", 2)]).editor?.view).toBe("preview");
    const tree = [opening({ path: "a.html", seq: 1, view: "preview" }), readInto("a.html", changed)];
    expect(run([hello(wt("a")), ...tree, ...next("b.html", 2)]).editor?.view).toBe("diff");
  });

  test("a read that failed closes a pane with nothing in it, and over text only says why", () => {
    const empty = run([
      hello(wt("a")),
      opening({ path: "../x", seq: 1 }),
      readInto("../x", {}, { error: "path escapes worktree" }),
    ]);
    expect(empty.editor).toBeNull();
    // why is read on the worktree's chat, since the pane is what went
    expect(localOf(empty, "a").chat.at(-1)).toEqual({ kind: "error", text: "path escapes worktree" });
    const shown = run([
      hello(wt("a")),
      opening({ path: "x.ts", seq: 1 }),
      readInto("x.ts", { after: "a" }),
      readInto("x.ts", {}, { error: "not a file" }),
    ]);
    expect(shown.editor?.disk?.after).toBe("a");
    expect(localOf(shown, "a").chat.at(-1)).toEqual({ kind: "error", text: "not a file" });
  });
  test("a save refused for good is said on the pane, over the text", () => {
    const x = { worktreeId: "a", path: "x.ts" };
    const s = run([
      hello(wt("a")),
      opening({ path: "x.ts", seq: 1 }),
      { a: "editor-refused", file: x, message: "not text" },
    ]);
    expect(s.editor?.refused).toBe("not text");
    // another file's refusal is not this pane's
    const other = run([{ a: "editor-refused", file: { worktreeId: "a", path: "y.ts" }, message: "no" }], s);
    expect(other.editor?.refused).toBe("not text");
  });

  test("a conflict lands on its own file, survives opening it again, and clears", () => {
    const s = run([hello(wt("a")), opening({ path: "x.ts", seq: 1 }), readInto("x.ts", { after: "a" })]);
    const theirs = { after: "agent", version: "v2" };
    const x = { worktreeId: "a", path: "x.ts" };
    const conflicted = reducer(s, { a: "editor-conflict", file: x, theirs });
    expect(conflicted.editor?.conflict).toEqual(theirs);
    expect(reducer(s, { a: "editor-conflict", file: { ...x, path: "y.ts" }, theirs })).toBe(s);
    expect(reducer(conflicted, opening({ path: "x.ts", seq: 2 })).editor?.conflict).toEqual(theirs);
    expect(reducer(conflicted, { a: "editor-conflict", file: x, theirs: null }).editor?.conflict).toBeNull();
  });

  test("a worktrees frame that keeps the selection keeps the open file; one that moves it closes it", () => {
    // a status read pushes the rows whenever a count moves, often while the file's own read is out
    const s = run([hello(wt("a"), wt("b")), { a: "activate", id: "a" }, opening({ path: "x.ts", seq: 1 })]);
    expect(reducer(s, worktrees(wt("a"), wt("b"))).editor).toMatchObject({ path: "x.ts", seq: 1 });
    // the open row gone: the selection lands elsewhere, and the file went with its worktree
    expect(reducer(s, worktrees(wt("b"))).editor).toBeNull();
  });

  test("an element found in the source opens when one line is clearly it, lists when not, and says when none", () => {
    const hit = (path: string, line: number) => ({ path, line, text: "<header>" });
    const sources = (seq: number, hits: ReturnType<typeof hit>[], sure: boolean) =>
      server({ t: "element-sources", worktreeId: "a", seq, hits, sure });
    const booted = run([hello(wt("a"))]);
    const closed = booted.layout.changes ? reducer(booted, { a: "toggle-changes" }) : booted;
    const sure = reducer(closed, sources(5, [hit("src/render.ts", 33)], true));
    expect(sure.editor).toMatchObject({ path: "src/render.ts", view: "file", line: { n: 33 }, seq: 5, focus: true });
    expect(sure.layout.changes).toBe(true);
    const listed = reducer(closed, sources(5, [hit("src/a.ts", 3), hit("src/b.ts", 7)], false));
    expect(listed.editor).toBeNull();
    expect(listed.overlay).toMatchObject({
      kind: "element-sources",
      hits: [{ path: "src/a.ts" }, { path: "src/b.ts" }],
    });
    // nothing found is said under the box the pick was for
    expect(localOf(reducer(closed, sources(5, [], false)), "a").notice).toMatch(/nothing in the source/);
    // a file opened after the pick was made is the one the person chose
    const later = run([opening({ path: "x.ts", seq: 9 })], closed);
    expect(reducer(later, sources(5, [hit("src/render.ts", 33)], true))).toBe(later);
  });
});

// The shell is scoped to one project at a time while the daemon runs them all: `visible` is what
// the rail and ⌘1–9 see, and switching projects must never leave the scope and the selection
// disagreeing.
describe("projects", () => {
  const two = () =>
    helloIn(
      [repo("r1"), repo("r2")],
      wt("m1", "main", undefined, "r1"),
      wt("a", "worktree", undefined, "r1"),
      wt("m2", "main", undefined, "r2"),
      wt("b", "worktree", undefined, "r2"),
    );

  test("hello scopes to the active worktree's project and shows only its worktrees", () => {
    const s = run([two()]);
    expect(s.activeRepoId).toBe("r1");
    expect(s.visible.map((w) => w.worktree.id)).toEqual(["m1", "a"]);
  });

  test("a stored project outlives a stored worktree that is gone", () => {
    const from = initialState({ clientId: ME, storedActive: "deleted", storedRepo: "r2" });
    const s = run([two()], from);
    expect(s.activeRepoId).toBe("r2");
    expect(s.activeId).toBe("m2");
  });

  test("switching projects lands on that project's main, then returns to where you left off", () => {
    let s = run([two(), { a: "activate", id: "a" }]);
    s = reducer(s, { a: "activate-repo", id: "r2" });
    expect(s.activeId).toBe("m2");
    expect(s.visible.map((w) => w.worktree.id)).toEqual(["m2", "b"]);
    s = reducer(s, { a: "activate", id: "b" });
    // back to r1: the worktree selected there last, not its main
    s = reducer(s, { a: "activate-repo", id: "r1" });
    expect(s.activeId).toBe("a");
    s = reducer(s, { a: "activate-repo", id: "r2" });
    expect(s.activeId).toBe("b");
  });

  test("a reload restores each project's worktree, not just the active one's", () => {
    const from = initialState({
      clientId: ME,
      storedActive: "a",
      storedRepo: "r1",
      storedLastActive: { r1: "a", r2: "b" },
    });
    const s = reducer(run([two()], from), { a: "activate-repo", id: "r2" });
    expect(s.activeId).toBe("b");
  });

  test("a remembered worktree that is gone lands on that project's main", () => {
    const from = initialState({ clientId: ME, storedLastActive: { r1: "m1", r2: "deleted" } });
    let s = run([two()], from);
    expect(s.lastActive.r2).toBeUndefined();
    s = reducer(s, { a: "activate-repo", id: "r2" });
    expect(s.activeId).toBe("m2");
  });

  test("selecting a worktree carries its project with it (a chord can't split the two)", () => {
    const s = reducer(run([two()]), { a: "activate", id: "b" });
    expect(s.activeRepoId).toBe("r2");
    expect(s.visible.map((w) => w.worktree.id)).toEqual(["m2", "b"]);
  });

  test("archiving the active worktree falls back inside the project, not to the daemon's first row", () => {
    const s = run([two(), { a: "activate", id: "b" }]);
    const next = reducer(
      s,
      worktrees(
        wt("m1", "main", undefined, "r1"),
        wt("a", "worktree", undefined, "r1"),
        wt("m2", "main", undefined, "r2"),
      ),
    );
    expect(next.activeId).toBe("m2");
    expect(next.activeRepoId).toBe("r2");
  });

  test("a project opened from this tab becomes the active one; other tabs' do not", () => {
    let s = run([two()]);
    s = reducer(s, repos(repo("r1"), repo("r2"), repo("r3")));
    expect(s.activeRepoId).toBe("r1");
    s = reducer(run([two(), { a: "open-repo" }]), repos(repo("r1"), repo("r2"), repo("r3")));
    expect(s.activeRepoId).toBe("r3");
    // and the flag is spent: the next repo to arrive does not steal the scope again
    expect(reducer(s, repos(repo("r1"), repo("r2"), repo("r3"), repo("r4"))).activeRepoId).toBe("r3");
  });

  test("a project made for a piece takes no tab's view: one waiting for its own goes on waiting", () => {
    const made = { ...repo("r3"), forPiece: true as const };
    let s = reducer(run([two(), { a: "open-repo" }]), repos(repo("r1"), repo("r2"), made));
    expect(s.activeRepoId).toBe("r1");
    expect(s.repos.map((r) => r.id)).toEqual(["r1", "r2", "r3"]);
    // the project the tab did ask for still lands
    expect(s.pendingOpen).toBe(true);
    s = reducer(s, repos(repo("r1"), repo("r2"), made, repo("r4")));
    expect(s.activeRepoId).toBe("r4");
  });

  test("a project arriving from this tab leaves the last one's draft behind", () => {
    let s = run([two(), { a: "open-draft" }, { a: "open-repo" }]);
    expect(s.draft).not.toBeNull();
    s = reducer(s, repos(repo("r1"), repo("r2"), repo("r3")));
    expect(s.activeRepoId).toBe("r3");
    // the new project has no rows yet, so nothing is on screen to draft from
    expect(s.draft).toBeNull();
  });

  test("forgetting the active project moves the scope to a remaining one", () => {
    let s = run([two(), { a: "activate", id: "b" }]);
    s = reducer(s, repos(repo("r1")));
    expect(s.activeRepoId).toBe("r1");
    expect(s.activeId).toBe("m1");
  });

  test("the first repo the daemon ever reports becomes the scope without an open request", () => {
    const s = reducer(run([hello()]), repos(repo("r1")));
    expect(s.activeRepoId).toBe("r1");
  });
});

describe("new-project view", () => {
  const one = () => helloIn([repo("r1")], wt("m1", "main", undefined, "r1"));
  const page = (over: Partial<NewProjectState> = {}): NewProjectState => ({
    ...newProjectState({ mode: "create", name: "my-app", parent: "~/Projects" }),
    ...over,
  });
  const made = (): RepoInfo => ({ ...repo("r2"), path: "/p/my-app", name: "my-app", needsSetup: true, made: "folder" });
  const creating = (over: Partial<NewProjectState> = {}): Action[] => [
    one(),
    { a: "new-project", v: page(over) },
    { a: "open-repo" },
    { a: "new-project-set", v: { phase: "creating" } },
  ];

  test("with no project anywhere the page is what there is, offering ~/Projects", () => {
    const s = run([hello()]);
    expect(s.newProject).toEqual(newProjectState({ mode: "create", name: "", parent: "~/Projects" }));
    expect(isFirstRun(s)).toBe(true);
    // with no project behind it, leaving it has nowhere to go
    expect(reducer(s, { a: "close-new-project" }).newProject).not.toBeNull();
    // and forgetting the last project brings it back
    expect(run([one(), repos()]).newProject?.parent).toBe("~/Projects");
  });

  test("the bar keeps no cluster over it: no project to steer, or one that is off screen", () => {
    // no project at all still reads as a page to the centre, which is why the bar asks apart
    const none = run([hello()]);
    expect(hasPage(none)).toBe(true);
    expect(barCentre(none)).toBeNull();
    // over a project the row behind stays active with its app up, and the bar lets go of it
    const behind = run([one()]);
    expect(barCentre(behind)).toBe("page");
    const over = run([{ a: "new-project", v: page() }], behind);
    expect(over.activeId).toBe("m1");
    expect(barCentre(over)).toBeNull();
    expect(barCentre(reducer(over, { a: "close-new-project" }))).toBe("page");
    // a command in a terminal has its run bar in the cluster's place, and loses it the same way
    const cli: RepoInfo = { ...repo("r1"), config: { run: { cli: { cmd: "cargo run", view: "terminal" } } } };
    const term = run([helloIn([cli], wt("m1", "main", undefined, "r1"))]);
    expect(barCentre(term)).toBe("terminal");
    expect(barCentre(run([{ a: "new-project", v: page() }], term))).toBeNull();
    // and a project that runs nothing never had one
    expect(barCentre(run([helloIn([pageless("r1")], wt("m1", "main", undefined, "r1"))]))).toBe("chat");
  });

  test("opening it closes the picker, and leaving it lands on the project behind it", () => {
    const s = run([
      one(),
      { a: "open", overlay: { kind: "projects", form: "center" } },
      { a: "new-project", v: page() },
    ]);
    expect(s.overlay).toBeNull();
    expect(s.newProject?.name).toBe("my-app");
    const left = reducer(s, { a: "close-new-project" });
    expect(left.newProject).toBeNull();
    expect(left.activeId).toBe("m1");
    // choosing a project from the picker over the page leaves it too, the one behind it included
    expect(reducer(s, { a: "activate-repo", id: "r1" }).newProject).toBeNull();
  });

  test("nothing drafts from it, and a Finder dialog it asked for goes with it", () => {
    const s = run([one(), { a: "new-project", v: page() }, { a: "choosing-folder", v: "location" }]);
    expect(reducer(s, { a: "open-draft" }).draft).toBeNull();
    expect(reducer(s, { a: "close-new-project" }).choosingFolder).toBe(false);
  });

  test("it holds until the project it made has a main row, then gives way with what was typed", () => {
    let s: State = {
      ...run([{ a: "set-draft", id: NEW_PROJECT_BOX, text: "a todo list" }, ...creating()]),
      gitIdentity: false,
    };
    s = reducer(s, repos(repo("r1"), made()));
    // listed with no rows yet: the page stays rather than flash a project with nothing in it
    expect(s.activeRepoId).toBe("r2");
    expect(s.newProject).toMatchObject({ phase: "creating", repoId: "r2" });
    // made from nothing means committed to, so a way back to the page does not ask for git's name again
    expect(s.gitIdentity).toBe(true);
    // and a pair set with no project made, which only the daemon's frame can say
    expect(reducer({ ...s, gitIdentity: false }, server({ t: "git-identity", known: true })).gitIdentity).toBe(true);
    s = reducer(s, worktrees(wt("m1", "main", undefined, "r1"), wt("m2", "main", undefined, "r2")));
    expect(s.newProject).toBeNull();
    expect(s.activeId).toBe("m2");
    expect(localOf(s, "m2").draft).toBe("a todo list");
    expect(localOf(s, NEW_PROJECT_BOX).draft).toBe("");
  });

  test("what git holds is kept as the daemon answered, and dropped when it changes", () => {
    let s = run([]);
    expect(s.gitHeld).toBeNull();
    s = reducer(s, server({ t: "git-identity-held", name: "Ada", email: "ada@example.com" }));
    expect(s.gitHeld).toEqual({ name: "Ada", email: "ada@example.com" });
    // the frame that says the pair changed carries no values: whatever shows them asks again
    expect(reducer(s, server({ t: "git-identity", known: true })).gitHeld).toBeNull();
  });

  test("where the machine stands with GitHub follows the daemon's frames", () => {
    const s = run([]);
    expect(s.github).toBeNull();
    const github: GithubState = {
      accounts: [{ host: "github.com", login: "octocat", name: null, email: "1+octocat@users.noreply.github.com" }],
      signIn: { kind: "code", host: "github.acme.com", code: "WDJB-MJHT", url: "https://github.acme.com/login/device" },
    };
    expect(reducer(s, server({ t: "github", github })).github).toEqual(github);
  });

  test("what was described is sent once, by the composer of the row it moved to", () => {
    let s = run([{ a: "set-draft", id: NEW_PROJECT_BOX, text: "a todo list" }, ...creating()]);
    s = reducer(s, repos(repo("r1"), made()));
    s = reducer(s, worktrees(wt("m1", "main", undefined, "r1"), wt("m2", "main", undefined, "r2")));
    expect(s.autoSend).toBe("m2");
    const store = createStore(s);
    expect(takeAutoSend(store, "m1")).toBe(false);
    expect(takeAutoSend(store, "m2")).toBe(true);
    // an effect run a second time over the same render asks again, and finds it spent
    expect(takeAutoSend(store, "m2")).toBe(false);
    expect(store.getState().autoSend).toBeNull();
    // the draft is the composer's to clear as it sends, not the flag's
    expect(localOf(store.getState(), "m2").draft).toBe("a todo list");
  });

  test("a window that only watched the first project arrive sends nothing: the one that made it does", () => {
    // no project anywhere, so this window's view is up too, and the box's draft reached it from
    // the window that was typed in
    let s = run([hello(), server({ t: "draft", boxId: NEW_PROJECT_BOX, text: "a todo list", clientId: "tab-2" })]);
    expect(localOf(s, NEW_PROJECT_BOX).draft).toBe("a todo list");
    s = reducer(s, repos(made()));
    // the daemon's first project takes this window with it, with the view up until its row is listed
    expect(s.activeRepoId).toBe("r2");
    expect(s.newProject).toMatchObject({ phase: "yielding", repoId: "r2" });
    s = reducer(s, worktrees(wt("m2", "main", undefined, "r2")));
    expect(s.newProject).toBeNull();
    expect(s.activeId).toBe("m2");
    expect(s.autoSend).toBeNull();
    expect(localOf(s, "m2").draft).toBe("");
    expect(takeAutoSend(createStore(s), "m2")).toBe(false);
  });

  test("with nothing described, nothing is sent: the box waits empty", () => {
    let s = reducer(run(creating()), repos(repo("r1"), made()));
    s = reducer(s, worktrees(wt("m1", "main", undefined, "r1"), wt("m2", "main", undefined, "r2")));
    expect(s.newProject).toBeNull();
    expect(s.autoSend).toBeNull();
    expect(takeAutoSend(createStore(s), "m2")).toBe(false);
  });

  test("a refused create comes back to the page, and a refused take-back to the project", () => {
    const refused = reducer(run(creating()), server({ t: "error", message: "my-app already exists" }));
    expect(refused.newProject?.phase).toBe("editing");
    // left armed, the flag would hand this tab the next project anyone opened
    expect(refused.pendingOpen).toBe(false);
    const unmaking = run([one(), { a: "new-project", v: page({ phase: "unmaking", repoId: "r1" }) }]);
    expect(reducer(unmaking, server({ t: "error", message: "my-app has files in it now" })).newProject).toBeNull();
  });

  test("a project taken back leaves the page to the person, name and all", () => {
    let s = run([one(), { a: "new-project", v: page({ phase: "unmaking", repoId: "r1" }) }]);
    s = reducer(s, repos(repo("r1")));
    expect(s.newProject?.phase).toBe("unmaking");
    s = reducer(s, repos());
    expect(s.newProject).toEqual(page());
  });

  test("a clone it started is watched in the import pane instead", () => {
    let s = run(creating({ mode: "clone", url: "https://example.com/my-app.git" }));
    s = reducer(
      s,
      server({
        t: "pending-repos",
        pending: [
          {
            id: "p1",
            name: "my-app",
            parent: "~/Projects",
            url: "https://example.com/my-app.git",
            startedAt: 0,
            lines: [],
          },
        ],
      }),
    );
    expect(s.newProject).toBeNull();
    expect(s.activeImportId).toBe("p1");
  });

  const cloning = (id: string): Action =>
    server({
      t: "pending-repos",
      pending: [
        { id, name: "my-app", parent: "~/Projects", url: "https://example.com/my-app.git", startedAt: 0, lines: [] },
      ],
    });

  test("the phone's page is the view, then a clone being watched, then an empty project's box", () => {
    expect(firstRunView(run([one()]))).toBeNull();
    expect(firstRunView(run([one(), { a: "new-project", v: page() }]))).toBe("new-project");
    const watched = run([one(), cloning("p1"), { a: "watch-import", id: "p1" }]);
    expect(firstRunView(watched)).toBe("import");
    // the view stands for everything, a clone under it included
    expect(firstRunView(reducer(watched, { a: "new-project", v: page() }))).toBe("new-project");
    // a clone nobody is watching, and one that went, cover nothing
    expect(firstRunView(run([one(), cloning("p1")]))).toBeNull();
    expect(firstRunView(reducer(watched, server({ t: "pending-repos", pending: [] })))).toBeNull();
  });

  test("the way back is there only when something is under the view", () => {
    // with no project the view is all there is
    expect(firstRunBack(run([hello()]))).toBeNull();
    expect(firstRunBack(run([one(), { a: "new-project", v: page() }]))).toEqual({ a: "close-new-project" });
    // waiting on the daemon's answer, as escape is on the desk
    expect(firstRunBack(run(creating()))).toBeNull();
    // a clone stops being watched and runs on
    const watched = run([one(), cloning("p1"), { a: "watch-import", id: "p1" }]);
    expect(firstRunBack(watched)).toEqual({ a: "watch-import", id: null });
    expect(firstRunBack(run([one()]))).toBeNull();
  });

  describe("a message typed for a clone", () => {
    const typed: Action = { a: "set-draft", id: NEW_PROJECT_BOX, text: "add dark mode" };
    const at = (parent: string, error?: string): Action =>
      server({
        t: "pending-repos",
        pending: [
          {
            id: "p1",
            name: "my-app",
            parent,
            url: "https://example.com/my-app.git",
            startedAt: 0,
            lines: [],
            ...(error ? { error } : {}),
          },
        ],
      });
    const none = server({ t: "pending-repos", pending: [] });
    const cloned = (): RepoInfo => ({ ...repo("r2"), path: "/p/my-app", name: "my-app" });
    const started = () => run([typed, ...creating({ mode: "clone", url: "https://example.com/my-app.git" }), at("/p")]);

    test("leaves the view's box with the clone, which is the next new project's box from there", () => {
      const s = started();
      expect(s.newProject).toBeNull();
      expect(localOf(s, NEW_PROJECT_BOX).draft).toBe("");
      expect(s.cloneCarry).toMatchObject({ importId: "p1", path: "/p/my-app", draft: "add dark mode" });
    });

    test("is sent in the cloned project once its row is listed", () => {
      let s = run([none, repos(repo("r1"), cloned())], started());
      // listed with no row yet: the words wait for the box they go in
      expect(s.cloneCarry?.repoId).toBe("r2");
      expect(s.autoSend).toBeNull();
      s = reducer(s, worktrees(wt("m1", "main", undefined, "r1"), wt("m2", "main", undefined, "r2")));
      expect(s.cloneCarry).toBeNull();
      expect(s.activeId).toBe("m2");
      expect(localOf(s, "m2").draft).toBe("add dark mode");
      expect(s.autoSend).toBe("m2");
    });

    test("waits unsent in that project's box when the person is somewhere else by then", () => {
      let s = run(
        [
          { a: "watch-import", id: null },
          { a: "activate", id: "m1" },
        ],
        started(),
      );
      // left running and walked away from: nothing asks for the project to open when it lands
      s = run([none, repos(repo("r1"), cloned())], { ...s, pendingOpen: false });
      s = reducer(s, worktrees(wt("m1", "main", undefined, "r1"), wt("m2", "main", undefined, "r2")));
      expect(s.activeId).toBe("m1");
      expect(localOf(s, "m2").draft).toBe("add dark mode");
      expect(s.autoSend).toBeNull();
      expect(s.cloneCarry).toBeNull();
    });

    test("goes back to the view's box when the clone fails, or is stopped", () => {
      const failed = reducer(started(), at("/p", "repository not found"));
      expect(failed.cloneCarry).toBeNull();
      expect(localOf(failed, NEW_PROJECT_BOX).draft).toBe("add dark mode");
      const stopped = reducer(started(), { a: "import-stopped", id: "p1" });
      expect(localOf(stopped, NEW_PROJECT_BOX).draft).toBe("add dark mode");
      // stopped from another window: nothing says so here, so the view finds it out as it opens
      const elsewhere = run([none, { a: "new-project", v: page() }], started());
      expect(elsewhere.cloneCarry).toBeNull();
      expect(localOf(elsewhere, NEW_PROJECT_BOX).draft).toBe("add dark mode");
    });

    test("a view opened while the clone still runs keeps its own box", () => {
      const s = run([{ a: "new-project", v: page() }], started());
      expect(localOf(s, NEW_PROJECT_BOX).draft).toBe("");
      expect(s.cloneCarry?.importId).toBe("p1");
    });

    test("a clone with nothing typed carries nothing", () => {
      const s = run([...creating({ mode: "clone", url: "https://example.com/my-app.git" }), at("/p")]);
      expect(s.cloneCarry).toBeNull();
    });
  });

  test("letting go of a first project's clone brings the view back, since nothing else is there", () => {
    let s = run([
      hello(),
      { a: "new-project-set", v: { mode: "clone", phase: "creating" } },
      { a: "open-repo" },
      cloning("p1"),
    ]);
    expect(s.newProject).toBeNull();
    expect(firstRunView(s)).toBe("import");
    s = reducer(s, { a: "watch-import", id: null });
    expect(s.newProject?.parent).toBe("~/Projects");
    // with a project behind it, the project is what is left
    expect(
      run([one(), cloning("p1"), { a: "watch-import", id: "p1" }, { a: "watch-import", id: null }]).newProject,
    ).toBeNull();
  });

  test("a first message sent from the phone lands on the chat and writes no layout", () => {
    const from = initialState({ clientId: ME, frame: "phone" });
    const s = run([one()], from);
    const hidden = { ...s, layout: { ...s.layout, chat: false } };
    const sent = reducer(hidden, { a: "show-chat" });
    expect(sent.screen).toBe("chat");
    expect(sent.layout).toBe(hidden.layout);
  });
});

describe("worktree panel", () => {
  test("a window that never chose starts with the panel open", () => {
    expect(initialState({ clientId: ME }).railOpen).toBe(true);
  });
  test("a reload keeps the panel the way it was left", () => {
    expect(initialState({ clientId: ME, storedRailOpen: false }).railOpen).toBe(false);
    expect(initialState({ clientId: ME, storedRailOpen: true }).railOpen).toBe(true);
  });
});

describe("chat side", () => {
  test("the chat stands on the right until told otherwise", () => {
    expect(initial.chatSide).toBe("left");
  });
  test("a reload paints the stored side before hello, and hello keeps it", () => {
    const from = initialState({ clientId: ME, storedChatSide: "right" });
    expect(from.chatSide).toBe("right");
    expect(run([hello(wt("m1", "main"))], from).chatSide).toBe("right");
  });
  test("the toggle flips it and flips it back", () => {
    const once = reducer(initial, { a: "toggle-chat-side" });
    expect(once.chatSide).toBe("right");
    expect(reducer(once, { a: "toggle-chat-side" }).chatSide).toBe("left");
  });
});

describe("black ground", () => {
  test("off until this browser asks, kept across a reload, and hello leaves it alone", () => {
    expect(initial.blackGround).toBe(false);
    const from = initialState({ clientId: ME, storedBlackGround: true });
    expect(from.blackGround).toBe(true);
    expect(run([hello(wt("m1", "main"))], from).blackGround).toBe(true);
  });
  test("the toggle flips it and flips it back", () => {
    const once = reducer(initial, { a: "toggle-black-ground" });
    expect(once.blackGround).toBe(true);
    expect(reducer(once, { a: "toggle-black-ground" }).blackGround).toBe(false);
  });
});

describe("panel layout", () => {
  const two = () =>
    helloIn([repo("r1"), repo("r2")], wt("m1", "main", undefined, "r1"), wt("m2", "main", undefined, "r2"));

  test("opening a panel remembers it under the active project", () => {
    const s = run([two(), { a: "toggle-design" }, { a: "toggle-changes" }]);
    expect(s.layouts.r1).toEqual({ changes: true, changesTab: "files", chat: true, term: false, design: true });
  });

  test("the changes dock's tab is remembered, so a reload with the files tree up comes back to it", () => {
    const s = run([two(), { a: "focus-changes", tab: "files" }]);
    expect(s.layouts.r1?.changesTab).toBe("files");
    const reloaded = run([two()], initialState({ clientId: ME, storedRepo: "r1", storedLayouts: s.layouts }));
    expect(reloaded.layout.changes).toBe(true);
    expect(reloaded.layout.changesTab).toBe("files");
  });

  test("switching projects paints that project's layout, and switching back restores this one", () => {
    let s = run([two(), { a: "toggle-design" }]);
    // r2 has never been laid out: it adopts what is on screen rather than jumping
    s = reducer(s, { a: "activate-repo", id: "r2" });
    expect(s.layout.design).toBe(true);
    s = run([{ a: "toggle-design" }, { a: "toggle-terminal" }], s);
    s = reducer(s, { a: "activate-repo", id: "r1" });
    expect(s.layout.design).toBe(true);
    expect(s.layout.term).toBe(false);
    const back = reducer(s, { a: "activate-repo", id: "r2" });
    expect(back.layout.design).toBe(false);
    expect(back.layout.term).toBe(true);
  });

  test("selecting a worktree in another project carries that project's layout with it", () => {
    let s = run([two(), { a: "toggle-terminal" }, { a: "activate-repo", id: "r2" }, { a: "toggle-terminal" }]);
    expect(s.layout.term).toBe(false);
    s = reducer(s, { a: "activate", id: "m1" });
    expect(s.layout.term).toBe(true);
  });

  test("a reload paints the stored project's layout before hello, and hello keeps it", () => {
    const from = initialState({
      clientId: ME,
      storedRepo: "r2",
      storedLayouts: { r2: { changes: false, changesTab: "changes", chat: true, term: false, design: true } },
    });
    expect(from.layout.changes).toBe(false);
    expect(from.layout.design).toBe(true);
    const s = run([two()], from);
    expect(s.activeRepoId).toBe("r2");
    expect(s.layout.changes).toBe(false);
    expect(s.layout.design).toBe(true);
  });

  test("the first-diff auto-open is not learned as the project's layout", () => {
    const s = run([two(), server({ t: "git-status", worktreeId: "m1", version: 7, files: [{ xy: " M", path: "a" }] })]);
    expect(s.layout.changes).toBe(true);
    // it opened for this session only: a reload on a clean worktree starts closed again
    expect(s.layouts.r1?.changes).toBe(false);
  });

  test("a remembered layout outranks the first-diff auto-open", () => {
    const from = initialState({
      clientId: ME,
      storedRepo: "r1",
      storedLayouts: { r1: { changes: false, changesTab: "changes", chat: true, term: false, design: false } },
    });
    const s = run(
      [two(), server({ t: "git-status", worktreeId: "m1", version: 8, files: [{ xy: " M", path: "a" }] })],
      from,
    );
    expect(s.layout.changes).toBe(false);
  });
});

describe("ref search", () => {
  test("replies are kept per project, newest query wins, and a forgotten project takes its rows", () => {
    const hit = { kind: "branch" as const, ref: "x", name: "x" };
    const s = run([
      helloIn([repo("r"), repo("q")], wt("main", "main")),
      server({ t: "refs", repoId: "r", query: "", refs: [hit] }),
      server({ t: "refs", repoId: "q", query: "", refs: [] }),
      server({ t: "refs", repoId: "r", query: "x", refs: [hit] }),
    ]);
    expect(s.refs.r).toEqual({ query: "x", refs: [hit] });
    expect(s.refs.q).toEqual({ query: "", refs: [] });
    const after = run([helloIn([repo("r")], wt("main", "main"))], s);
    expect(Object.keys(after.refs)).toEqual(["r"]);
  });
});

describe("content search", () => {
  test("a search's parts add to its page in the order they came, and a first part starts it over", () => {
    const hit = (path: string) => ({ path, line: 1, text: "needle" });
    const part = (query: string, paths: string[], first: boolean, done: boolean) =>
      server({ t: "search-results", worktreeId: "a", query, hits: paths.map(hit), first, done, truncated: false });
    const scanning = run([
      hello(wt("a")),
      part("needle", ["m.ts"], true, false),
      part("needle", ["b.ts"], false, false),
    ]);
    // the later file is not put before the row already shown
    expect(scanning.local.a?.search).toEqual({
      query: "needle",
      hits: [hit("m.ts"), hit("b.ts")],
      truncated: false,
      done: false,
    });
    const whole = run([part("needle", [], false, true)], scanning);
    expect(whole.local.a?.search).toEqual({
      query: "needle",
      hits: [hit("m.ts"), hit("b.ts")],
      truncated: false,
      done: true,
    });
    // the same word asked again is a page of its own, not more of the last one
    const again = run([part("needle", ["m.ts"], true, true)], whole);
    expect(again.local.a?.search?.hits).toEqual([hit("m.ts")]);
  });
});

describe("discovered worktrees", () => {
  // "r" is what the wt() fixture defaults its repoId to. A found row is the same shape with no
  // record: nothing runs there, so no procs and an idle agent.
  const found = (path: string, repoId = "r"): WorktreeStatus => ({
    id: `disc-${path}`,
    repoId,
    path,
    name: path.split("/").pop()!,
    branch: path.split("/").pop()!,
    procs: [],
    agent: "idle",
    login: false,
  });
  const withFound = (...d: WorktreeStatus[]): Action => worktrees(wt("main", "main"), ...d);
  // the remembered-section map is keyed by repo, so these need the repo to actually exist
  const helloR = (...w: WorktreeStatus[]): Action => helloIn([repo("r")], ...w);

  test("they stay out of the list ⌘1-9 and the palette number over, and nothing in it moves", () => {
    const before = run([helloR(wt("main", "main"), wt("a"))]);
    expect(before.visible.map((w) => w.id)).toEqual(["main", "a"]);
    const s = run([worktrees(wt("main", "main"), found("/w/stray"), wt("a"), found("/w/x"))], before);
    // the whole reason for a second view: these positions must not move
    expect(s.visible.map((w) => w.id)).toEqual(["main", "a"]);
    expect(s.visibleDiscovered.map((d) => d.path)).toEqual(["/w/stray", "/w/x"]);
  });

  test("a discovered row is never landed on", () => {
    const s = run([helloR(wt("main", "main")), withFound(found("/w/stray"))]);
    expect(s.activeId).toBe("main");
  });

  test("selecting one scopes the project but is not its landing spot", () => {
    const s = run([
      helloR(wt("main", "main"), wt("a")),
      worktrees(wt("main", "main"), wt("a"), found("/w/stray")),
      { a: "activate", id: "a" },
    ]);
    const on = run([{ a: "activate", id: "disc-/w/stray" }], s);
    expect(on.activeId).toBe("disc-/w/stray");
    expect(on.activeRepoId).toBe("r");
    expect(on.lastActive.r).toBe("a");
  });

  test("its records survive a push, and a reload restores it while it is still listed", () => {
    const s = run([
      helloR(wt("main", "main")),
      withFound(found("/w/stray")),
      { a: "activate", id: "disc-/w/stray" },
      server({ t: "git-status", worktreeId: "disc-/w/stray", version: 9, files: [], ahead: 0, behind: 2 }),
      withFound(found("/w/stray")),
    ]);
    expect(localOf(s, "disc-/w/stray").git?.behind).toBe(2);
    const reloaded = run([helloR(wt("main", "main"), found("/w/stray"))], {
      ...s,
      activeId: null,
      storedActive: s.activeId,
    });
    expect(reloaded.activeId).toBe("disc-/w/stray");
    expect(run([helloR(wt("main", "main"))], { ...s, activeId: null, storedActive: s.activeId }).activeId).toBe("main");
  });

  test("git status for one fills its record and never closes the changes panel: only main does", () => {
    const booted = run([helloR(wt("main", "main")), withFound(found("/w/stray"))]);
    const from = { ...booted, layout: { ...booted.layout, changes: true }, changesAuto: true };
    const s = run(
      [
        { a: "activate", id: "disc-/w/stray" },
        server({ t: "git-status", worktreeId: "disc-/w/stray", version: 10, files: [] }),
      ],
      from,
    );
    expect(localOf(s, "disc-/w/stray").git?.files).toEqual([]);
    expect(s.layout.changes).toBe(true);
  });

  test("they are narrowed to the active project, like worktrees are", () => {
    const m1 = wt("m1", "main", undefined, "r1");
    const m2 = wt("m2", "main", undefined, "r2");
    const s = run([
      helloIn([repo("r1"), repo("r2")], m1, m2),
      { a: "activate", id: "m2" },
      worktrees(m1, m2, found("/w/one", "r1"), found("/w/two", "r2")),
    ]);
    expect(s.rows.filter((r) => !r.worktree)).toHaveLength(2);
    expect(s.visibleDiscovered.map((d) => d.path)).toEqual(["/w/two"]);
  });

  test("the section starts collapsed and the toggle round-trips per project", () => {
    const shut = run([helloR(wt("main", "main")), withFound(found("/w/stray"))]);
    expect(shut.discoveredOpen.r).toBeUndefined();
    const open = run([{ a: "toggle-discovered" }], shut);
    expect(open.discoveredOpen.r).toBe(true);
    expect(run([{ a: "toggle-discovered" }], open).discoveredOpen.r).toBe(false);
  });

  test("a remembered section survives a reload", () => {
    const from = initialState({ clientId: ME, storedDiscoveredOpen: { r: true } });
    expect(run([helloR(wt("main", "main")), withFound(found("/w/stray"))], from).discoveredOpen.r).toBe(true);
  });

  test("forgetting a project drops its remembered section", () => {
    const from = initialState({ clientId: ME, storedDiscoveredOpen: { r: true, gone: true } });
    const s = run([helloR(wt("m1", "main"))], from);
    expect(s.discoveredOpen).toEqual({ r: true });
  });

  test("the archived section keeps its own open state, per project, with the same lifetime", () => {
    const shut = run([helloR(wt("main", "main"))]);
    expect(shut.archivedOpen.r).toBeUndefined();
    const open = run([{ a: "toggle-archived" }], shut);
    expect(open.archivedOpen.r).toBe(true);
    // one section's toggle leaves the other alone
    expect(open.discoveredOpen.r).toBeUndefined();
    const from = initialState({ clientId: ME, storedArchivedOpen: { r: true, gone: true } });
    expect(run([helloR(wt("m1", "main"))], from).archivedOpen).toEqual({ r: true });
  });

  test("the drafts section keeps its own open state, per project, with the same lifetime", () => {
    const shut = run([helloR(wt("main", "main"))]);
    expect(shut.draftsOpen.r).toBeUndefined();
    const open = run([{ a: "toggle-drafts" }], shut);
    expect(open.draftsOpen.r).toBe(true);
    expect(open.archivedOpen.r).toBeUndefined();
    expect(run([{ a: "toggle-drafts" }], open).draftsOpen.r).toBe(false);
    const from = initialState({ clientId: ME, storedDraftsOpen: { r: true, gone: true } });
    expect(run([helloR(wt("m1", "main"))], from).draftsOpen).toEqual({ r: true });
  });

  test("the committed section folds per project, open until someone shuts it, and a forgotten project drops it", () => {
    const open = run([helloR(wt("main", "main"))]);
    expect(open.committedShut.r).toBeUndefined();
    const shut = run([{ a: "toggle-committed" }], open);
    expect(shut.committedShut.r).toBe(true);
    expect(run([{ a: "toggle-committed" }], shut).committedShut.r).toBe(false);
    const from = initialState({ clientId: ME, storedCommittedShut: { r: true, gone: true } });
    expect(run([helloR(wt("m1", "main"))], from).committedShut).toEqual({ r: true });
  });

  test("the last turn section is shut until opened, per project, and a project that left takes its entry", () => {
    const shut = run([helloR(wt("main", "main"))]);
    expect(shut.turnOpen.r).toBeUndefined();
    const open = run([{ a: "toggle-turn" }], shut);
    expect(open.turnOpen.r).toBe(true);
    expect(run([{ a: "toggle-turn" }], open).turnOpen.r).toBe(false);
    const from = initialState({ clientId: ME, storedTurnOpen: { r: true, gone: true } });
    expect(run([helloR(wt("m1", "main"))], from).turnOpen).toEqual({ r: true });
  });

  test("a folder opened by hand in the files tab is remembered per worktree; closing the last forgets the entry", () => {
    const one = run([{ a: "tree-folder", worktreeId: "w1", path: "src", open: true }]);
    expect(one.treeOpen).toEqual({ w1: ["src"] });
    const two = run([{ a: "tree-folder", worktreeId: "w1", path: "src/ui", open: true }], one);
    expect(two.treeOpen.w1).toEqual(["src", "src/ui"]);
    // said again, nothing moves
    expect(run([{ a: "tree-folder", worktreeId: "w1", path: "src", open: true }], two)).toBe(two);
    const shut = run(
      [
        { a: "tree-folder", worktreeId: "w1", path: "src", open: false },
        { a: "tree-folder", worktreeId: "w1", path: "src/ui", open: false },
      ],
      two,
    );
    expect(shut.treeOpen).toEqual({});
  });

  test("a folder named in the chat opens in the files tab along with the folders over it", () => {
    const one = run([{ a: "tree-folder", worktreeId: "w1", path: "src", open: true }]);
    const shown = run([{ a: "tree-reveal", worktreeId: "w1", path: "src/ui/menu" }], one);
    expect(shown.treeOpen.w1).toEqual(["src", "src/ui", "src/ui/menu"]);
    expect([shown.layout.changes, shown.layout.changesTab]).toEqual([true, "files"]);
    expect(shown.focusChanges).toBe(one.focusChanges + 1);
    expect(shown.treeReveal).toEqual({ worktreeId: "w1", path: "src/ui/menu" });
    // the same folder again still asks the tree to point at it
    const again = run([{ a: "tree-reveal", worktreeId: "w1", path: "src/ui/menu" }], shown);
    expect(again.treeOpen).toBe(shown.treeOpen);
    expect(again.treeReveal).not.toBe(shown.treeReveal);
  });

  test("a remembered tree survives a reload and goes with its worktree", () => {
    const from = initialState({ clientId: ME, storedTreeOpen: { m1: ["src"], gone: ["lib"] } });
    expect(run([helloR(wt("m1", "main"))], from).treeOpen).toEqual({ m1: ["src"] });
  });
});

// An archived worktree has no row to select, so its page is a tab over the active row, like the
// draft: the rail marks it, the centre shows what was kept and the restore button, and the row
// underneath keeps its place until something else is chosen.
describe("an archived worktree's page", () => {
  const archived = (repoId: string, ...ids: string[]): Action =>
    server({
      t: "archived",
      repoId,
      items: ids.map((id) => ({
        id,
        repoId,
        title: id,
        branch: `toyon/${id}`,
        path: `/tmp/${id}`,
        createdAt: 0,
        archivedAt: 0,
        restorable: true,
        transcript: `/a/${id}/transcript.jsonl`,
      })),
    });
  const listed = () => run([hello(wt("main", "main"), wt("a")), { a: "activate", id: "a" }, archived("r", "x", "y")]);

  test("opens over the active row and leaves it in place", () => {
    const s = run([{ a: "open-archived", id: "x" }], listed());
    expect(s.archivedPage).toBe("x");
    expect(s.activeId).toBe("a");
    // the page covers the preview, so nothing steers or picks from it
    expect(previewIdOf(s)).toBeNull();
    expect(routeTarget(s)).toBeNull();
    // opened over a draft, it takes the draft's place
    expect(run([{ a: "open-draft" }, { a: "open-archived", id: "x" }], listed()).draft).toBeNull();
  });

  test("its chat belongs to the project that archived it, so a message there names that project's rows", () => {
    const s = listed();
    expect(chatRepoOf(s, "x")).toBe("r");
    expect(chatRepoOf(s, "a")).toBe("r");
    expect(chatRepoOf(s, "nope")).toBeUndefined();
    expect(chatRepoOf(s, null)).toBeUndefined();
  });

  test("its changes panel is one list with no strip, and the kept tab is back when the page closes", () => {
    const s = run(
      [
        { a: "changes-tab", v: "files" },
        { a: "open-archived", id: "x" },
      ],
      listed(),
    );
    expect(changesTabShown(s)).toBe("history");
    expect(changesTabStep(s, 1)).toBe("history");
    // a chord naming a tab opens the panel without moving the tab the next live worktree shows
    const asked = reducer(s, { a: "focus-changes", tab: "changes" });
    expect([asked.layout.changes, asked.layout.changesTab]).toEqual([true, "files"]);
    expect(changesTabShown(run([{ a: "activate", id: "a" }], asked))).toBe("files");
  });

  test("only for an item the project on screen lists", () => {
    expect(run([{ a: "open-archived", id: "nope" }], listed()).archivedPage).toBeNull();
  });

  describe("the archived rows listed under drafts", () => {
    const notes = (s: State): Array<[string, string | null]> => JSON.parse(archivedDrafts(s) || "[]");
    const type = (id: string, text: string): Action => ({ a: "set-draft", id, text });

    test("the active project's archived rows whose box holds a draft, each with its note on a line", () => {
      expect(archivedDrafts(listed())).toBe("");
      // a live row's draft and another project's archive are not the rail's drafts
      const s = run(
        [type("y", "  check the\n retry path "), type("a", "live"), archived("q", "z"), type("z", "theirs")],
        listed(),
      );
      expect(notes(s)).toEqual([["y", "check the retry path"]]);
      // in the archive's order, whichever was typed in first
      expect(notes(run([type("x", "first row")], s)).map(([id]) => id)).toEqual(["x", "y"]);
      // whitespace is no draft, as the daemon reads the box
      expect(archivedDrafts(run([type("y", "  ")], s))).toBe("");
    });

    test("the same string while nothing about the notes changes, so the rail does not re-render", () => {
      const s = run([type("y", "later")], listed());
      expect(archivedDrafts(run([type("a", "typing in a live row")], s))).toBe(archivedDrafts(s));
    });

    test("the page's row keeps the section it was opened from until the page closes or another opens", () => {
      // opened from archived: a note typed there does not move it under the pointer
      const opened = run([{ a: "open-archived", id: "x" }, type("x", "check this")], listed());
      expect(notes(opened)).toEqual([]);
      expect(notes(run([{ a: "activate", id: "a" }], opened))).toEqual([["x", "check this"]]);
      expect(notes(run([{ a: "open-archived", id: "y" }], opened))).toEqual([["x", "check this"]]);
      // opened from drafts: emptied to retype, it stays, with no note to show
      const drafted = run([{ a: "close-archived" }, { a: "open-archived", id: "x" }, type("x", "")], opened);
      expect(notes(drafted)).toEqual([["x", null]]);
      expect(notes(run([type("x", "check that")], drafted))).toEqual([["x", "check that"]]);
      expect(notes(run([{ a: "close-archived" }], drafted))).toEqual([]);
      // the page coming up again on the row it already shows keeps the reading it opened with
      expect(notes(run([{ a: "open-archived", id: "x" }], drafted))).toEqual([["x", null]]);
    });
  });

  test("choosing a row closes it, and so does escape's close", () => {
    const s = run([{ a: "open-archived", id: "x" }], listed());
    expect(run([{ a: "activate", id: "main" }], s).archivedPage).toBeNull();
    expect(run([{ a: "open-draft" }], s).archivedPage).toBeNull();
    expect(run([{ a: "close-archived" }], s).archivedPage).toBeNull();
    expect(previewIdOf(run([{ a: "close-archived" }], s))).toBe("a");
  });

  test("a frame that keeps the selection keeps the page", () => {
    const s = run([{ a: "open-archived", id: "x" }], listed());
    expect(run([worktrees(wt("main", "main"), wt("a"))], s).archivedPage).toBe("x");
    expect(run([archived("r", "x", "y")], s).archivedPage).toBe("x");
  });

  test("opening a page by hand is a step in the viewed walk, and escape's close is the step back", () => {
    const s = run([{ a: "open-archived", id: "x" }], listed());
    expect(s.viewed).toEqual({ ids: ["main", "a", "x"], at: 2 });
    const back = reducer(s, { a: "viewed-land", at: 1 });
    expect([back.archivedPage, back.activeId]).toEqual([null, "a"]);
    const again = reducer(back, { a: "viewed-land", at: 2 });
    expect([again.archivedPage, again.activeId]).toEqual(["x", "a"]);
    const closed = reducer(s, { a: "close-archived" });
    expect(closed.viewed).toEqual({ ids: ["main", "a", "x", "a"], at: 3 });
    // one the machine opened (a search hit landing in an archived chat) is not a place anyone went
    expect(run([{ a: "open-archived", id: "nope" }], listed()).viewed).toEqual({ ids: ["main", "a"], at: 1 });
  });

  test("a row viewed and then archived stays in the walk, and a step back lands on its page", () => {
    // the daemon lists the archive before the frame drops the row, as it does on the wire
    const s = run([{ a: "activate", id: "main" }, archived("r", "a"), worktrees(wt("main", "main"))], listed());
    expect(s.viewed).toEqual({ ids: ["main", "a", "main"], at: 2 });
    const back = reducer(s, { a: "viewed-land", at: 1 });
    expect([back.archivedPage, back.activeId]).toEqual(["a", "main"]);
    expect(back.viewed.at).toBe(1);
    // deleted from the archive, it is out of reach and leaves the walk
    expect(run([archived("r")], s).viewed).toEqual({ ids: ["main"], at: 0 });
  });

  test("a step back onto another project's archived page switches to that project", () => {
    const s = run([
      helloIn([repo("r"), repo("q")], wt("main", "main"), wt("a"), wt("qm", "main", undefined, "q")),
      { a: "activate", id: "a" },
      archived("q", "z"),
      { a: "activate", id: "qm" },
      { a: "open-archived", id: "z" },
      { a: "activate", id: "a" },
    ]);
    expect([s.activeRepoId, s.viewed]).toEqual(["r", { ids: ["main", "a", "qm", "z", "a"], at: 4 }]);
    const back = reducer(s, { a: "viewed-land", at: 3 });
    expect([back.activeRepoId, back.archivedPage, back.activeId]).toEqual(["q", "z", "qm"]);
  });

  test("another project's archived page opened by hand switches to that project, and a step back returns", () => {
    const s = run([
      helloIn([repo("r"), repo("q")], wt("main", "main"), wt("a"), wt("qm", "main", undefined, "q")),
      { a: "activate", id: "a" },
      archived("q", "z"),
      { a: "open-archived", id: "z" },
    ]);
    expect([s.activeRepoId, s.archivedPage, s.activeId]).toEqual(["q", "z", "qm"]);
    expect(s.viewed).toEqual({ ids: ["main", "a", "z"], at: 2 });
    const back = reducer(s, { a: "viewed-land", at: 1 });
    expect([back.activeRepoId, back.archivedPage, back.activeId]).toEqual(["r", null, "a"]);
  });

  test("the release notes give way to it, and it to them", () => {
    const s = run([{ a: "open-release-notes" }, { a: "open-archived", id: "x" }], listed());
    expect([s.notesPage, s.archivedPage]).toEqual([false, "x"]);
    const back = run([{ a: "open-release-notes" }], s);
    expect(back.notesPage).toBe(true);
    // the archived page is still underneath, for Escape to come back to
    expect(back.archivedPage).toBe("x");
  });

  test("what it left opens the changes panel, on its own record", () => {
    const committed = [{ path: "a.ts", xy: "M " }];
    const s = run(
      [
        { a: "open-archived", id: "x" },
        server({ t: "git-status", worktreeId: "x", version: 11, files: [], extras: { committed } }),
      ],
      listed(),
    );
    expect(s.layout.changes).toBe(true);
    expect(localOf(s, "x").git?.extras?.committed).toEqual(committed);
    // nothing kept and nothing landed: the panel is left as it was
    const empty = run(
      [{ a: "open-archived", id: "x" }, server({ t: "git-status", worktreeId: "x", version: 12, files: [] })],
      listed(),
    );
    expect(empty.layout.changes).toBe(false);
  });

  test("a file of its worktree open in the editor closes with the page; the row's own file stays", () => {
    const onPage = run([{ a: "open-archived", id: "x" }, opening({ worktreeId: "x", path: "a.ts", seq: 1 })], listed());
    expect(onPage.editor?.worktreeId).toBe("x");
    expect(run([{ a: "close-archived" }], onPage).editor).toBeNull();
    expect(run([archived("r", "y")], onPage).editor).toBeNull();
    const rowFile = run([opening({ path: "b.ts", seq: 1 }), { a: "open-archived", id: "x" }], listed());
    // opening the page put the row's file away already; one opened on the row after the page closes stays
    const reopened = run([{ a: "close-archived" }, opening({ path: "b.ts", seq: 2 })], rowFile);
    expect(reopened.editor?.worktreeId).toBe("a");
  });

  test("the item leaving the list ends it: restored or deleted", () => {
    const s = run([{ a: "open-archived", id: "x" }], listed());
    expect(run([archived("r", "y")], s).archivedPage).toBeNull();
    // the restored worktree this tab asked for is the row to look at now
    const back = run([worktrees(wt("main", "main"), wt("a"), wt("x", "worktree", ME))], s);
    expect(back.archivedPage).toBeNull();
    expect(back.activeId).toBe("x");
    // the row is listed before the archive list catches up: the page ends on the row all the same
    const listedFirst = run([worktrees(wt("main", "main"), wt("a"), wt("x", "worktree"))], s);
    expect(listedFirst.archivedPage).toBeNull();
    expect(listedFirst.activeId).toBe("a");
  });

  test("its chat is under its own id, kept while the page is up and the row's once it is back", () => {
    const said = { type: "user-message" as const, text: "tidy the footer", ts: 1 };
    const s = run(
      [
        { a: "open-archived", id: "x" },
        server({ t: "backfill", worktreeId: "x", events: [{ seq: 0, event: said }], last: 0 }),
      ],
      listed(),
    );
    expect(s.local.x?.chat).toHaveLength(1);
    // a rows frame prunes what no row holds, and the page holds this
    const ticked = run([worktrees(wt("main", "main"), wt("a"))], s);
    expect(ticked.local.x?.chat).toHaveLength(1);
    // restored: the same record is the row's
    const back = run([worktrees(wt("main", "main"), wt("a"), wt("x", "worktree", ME))], s);
    expect(back.local.x?.chat).toHaveLength(1);
    // closed without a restore: the next rows frame lets it go
    const left = run([{ a: "close-archived" }, worktrees(wt("main", "main"), wt("a"))], s);
    expect(left.local.x).toBeUndefined();
  });

  test("an attachment waiting in its box outlives the page the way words do", () => {
    const image = {
      kind: "image" as const,
      key: "img1",
      name: "shot.png",
      mimeType: "image/png" as const,
      upload: "u1",
      width: 1,
      height: 1,
      bytes: 4,
    };
    const s = run(
      [
        { a: "open-archived", id: "x" },
        { a: "attach", id: "x", items: [image] },
      ],
      listed(),
    );
    expect(s.local.x?.attachments).toHaveLength(1);
    // the box is still written in, so leaving the page must not drop it
    const left = run([{ a: "close-archived" }, worktrees(wt("main", "main"), wt("a"))], s);
    expect(left.local.x?.attachments).toHaveLength(1);
    // taken off again, the box is empty and the next frame lets it go
    const emptied = run([{ a: "detach", id: "x", key: "img1" }, worktrees(wt("main", "main"), wt("a"))], left);
    expect(emptied.local.x).toBeUndefined();
  });
});

describe("release notes", () => {
  /** a page loaded over `stored`, the version the browser last ran, hearing `version` now */
  const loaded = (stored: string | null, version = "0.14.0") => {
    const h = helloIn([repo("r")], wt("main", "main"), wt("a")) as { a: "server"; msg: { t: "hello" } };
    return run(
      [{ a: "server", msg: { ...h.msg, version } } as Action, { a: "activate", id: "a" }],
      initialState({ clientId: ME, storedVersion: stored }),
    );
  };

  test("offered once the version has moved past the one this browser last ran", () => {
    expect(whatsNew(loaded("0.11.0"))).toBe("0.14.0");
    expect(loaded("0.11.0").ranBefore).toBe("0.11.0");
  });
  test("not on a first run, nor on the same or a newer version, nor before hello", () => {
    expect(whatsNew(loaded(null))).toBeNull();
    expect(whatsNew(loaded("0.14.0"))).toBeNull();
    expect(whatsNew(loaded("0.15.0"))).toBeNull();
    expect(whatsNew(initialState({ clientId: ME, storedVersion: "0.11.0" }))).toBeNull();
  });
  test("the press opens the page over the row, closes the card, and is the one offer", () => {
    const s = run([{ a: "open", overlay: { kind: "keys" } }, { a: "open-release-notes" }], loaded("0.11.0"));
    expect([s.notesPage, s.overlay, s.activeId]).toEqual([true, null, "a"]);
    expect(whatsNew(s)).toBeNull();
    // the page covers the preview, so nothing steers or picks from it
    expect(previewIdOf(s)).toBeNull();
    expect(routeTarget(s)).toBeNull();
    const closed = run([{ a: "close-release-notes" }], s);
    expect(closed.notesPage).toBe(false);
    expect(whatsNew(closed)).toBeNull();
    expect(previewIdOf(closed)).toBe("a");
  });
  test("choosing a row, starting a project or a row this tab made closes it; a frame that keeps the selection keeps it", () => {
    const s = run([{ a: "open-release-notes" }], loaded("0.11.0"));
    expect(run([{ a: "activate", id: "main" }], s).notesPage).toBe(false);
    expect(run([{ a: "open-draft" }], s).notesPage).toBe(false);
    expect(
      run([{ a: "new-project", v: newProjectState({ mode: "create", name: "x", parent: "~/p" }) }], s).notesPage,
    ).toBe(false);
    expect(run([worktrees(wt("main", "main"), wt("a"))], s).notesPage).toBe(true);
    expect(run([worktrees(wt("main", "main"), wt("a"), wt("b", "worktree", ME))], s).notesPage).toBe(false);
  });
  test("the new-project view is not dropped for the chip", () => {
    const page = newProjectState({ mode: "create", name: "x", parent: "~/p" });
    const s = run([{ a: "new-project", v: page }, { a: "open-release-notes" }], loaded("0.11.0"));
    expect(s.notesPage).toBe(false);
    expect(s.newProject).toEqual(page);
    expect(whatsNew(s)).toBe("0.14.0");
  });
});

// The rail sorts `visible` (railOrder.ts has the rules); `rows` stays as the daemon sent it, since
// the preview frames are keyed in that order and one moved in the DOM reloads.
// Marking the row on screen unread would be undone by the moment of looking that clears rings, so
// the store holds the mark until the selection moves on.
describe("marking unread", () => {
  test("a hold on the row you are on lasts until you select another", () => {
    let s = run([hello(wt("main", "main"), wt("a")), { a: "activate", id: "a" }, { a: "hold-unread", id: "a" }]);
    expect(s.unreadHold).toBe("a");
    // a push from the daemon is not a move
    s = reducer(s, worktrees(wt("main", "main"), wt("a")));
    expect(s.unreadHold).toBe("a");
    s = reducer(s, { a: "activate", id: "main" });
    expect(s.unreadHold).toBeNull();
  });

  test("a hold on a row that is not on screen has nothing to hold", () => {
    const s = run([hello(wt("main", "main"), wt("a")), { a: "hold-unread", id: "a" }]);
    expect(s.unreadHold).toBeNull();
  });
});

describe("rail order", () => {
  const sent = (w: WorktreeStatus, promptedAt: number): WorktreeStatus => ({
    ...w,
    worktree: { ...w.worktree!, promptedAt },
  });

  test("a send moves its row to just under main, and the daemon's list keeps its order", () => {
    const before = run([hello(wt("main", "main"), sent(wt("a"), 1), sent(wt("b"), 2))]);
    expect(before.visible.map((w) => w.id)).toEqual(["main", "b", "a"]);
    const s = run([worktrees(wt("main", "main"), sent(wt("a"), 3), sent(wt("b"), 2))], before);
    expect(s.visible.map((w) => w.id)).toEqual(["main", "a", "b"]);
    expect(s.rows.map((w) => w.id)).toEqual(["main", "a", "b"]);
  });
});

// A remove leaves the screen on the click. The daemon's list is untouched until its snapshot
// says so; what the person sees is `visible`, and the selection has to move with the row.
describe("archiving a worktree", () => {
  const three = () => hello(wt("main", "main"), wt("a"), wt("b"));
  const ids = (s: State) => s.visible.map((w) => w.worktree.id);
  /** the record as the daemon lists it once written */
  const listed = (id: string): ArchivedWorktree => ({
    id,
    repoId: "r",
    title: id,
    branch: `toyon/${id}`,
    path: `/w/${id}`,
    createdAt: 0,
    archivedAt: 5,
    restorable: true,
    transcript: `/x/${id}.jsonl`,
  });

  test("the row is hidden at once and the daemon's list is left alone", () => {
    const s = run([three(), { a: "archive-worktrees", ids: ["a"] }]);
    expect(ids(s)).toEqual(["main", "b"]);
    expect(s.rows.map((w) => w.id)).toEqual(["main", "a", "b"]);
  });

  test("archiving the active worktree with nothing else going lands on the lead, with its box open", () => {
    const s = run([three(), { a: "activate", id: "a" }, { a: "archive-worktrees", ids: ["a"] }]);
    expect(s.activeId).toBe("main");
    expect(s.lastActive.r).toBe("main");
    expect(s.draft).not.toBeNull();
  });

  test("on the phone, archiving the open worktree goes back to the list rather than into another row", () => {
    const onPhone = initialState({ clientId: ME, frame: "phone" });
    const open = run([three(), { a: "activate", id: "a" }, { a: "screen", to: "chat" }], onPhone);
    const s = reducer(open, { a: "archive-worktrees", ids: ["a"] });
    expect(s.screen).toBe("home");
    expect(ids(s)).toEqual(["main", "b"]);
    // a row on the list archived from its menu leaves the list up
    expect(reducer(s, { a: "archive-worktrees", ids: ["b"] }).screen).toBe("home");
  });

  test("archiving the active worktree lands on the next row the rail owes the person", () => {
    const five = (over: Record<string, Partial<WorktreeStatus>>) =>
      hello(...[wt("main", "main"), wt("a"), wt("b"), wt("c"), wt("d")].map((w) => ({ ...w, ...over[w.id] })));
    const after = (over: Record<string, Partial<WorktreeStatus>>, ids = ["b"]) =>
      run([five(over), { a: "activate", id: "b" }, { a: "archive-worktrees", ids }]).activeId;
    // a row waiting on an answer beats a nearer one that only finished or is still working
    expect(after({ a: { agent: "waiting" }, c: { unseen: true }, d: { agent: "working" } })).toBe("a");
    expect(after({ c: { agent: "working" }, d: { agent: "waiting" } })).toBe("d");
    // the rows above where the row sat come first whatever their tier (the rail is newest first,
    // so the work touched more recently); below is looked at only when nothing above qualifies
    expect(after({ a: { agent: "working" }, d: { unseen: true } })).toBe("a");
    expect(after({ a: { agent: "working" }, c: { agent: "working" }, d: { agent: "working" } })).toBe("a");
    // below, the nearest, never the far end of the list
    expect(after({ c: { agent: "working" }, d: { agent: "working" } })).toBe("c");
    expect(after({ d: { agent: "working" } })).toBe("d");
    // a row going in the same press is not somewhere to land
    expect(after({ c: { agent: "waiting" }, d: { agent: "working" } }, ["b", "c"])).toBe("d");
  });

  test("archiving the active worktree lands on the next row that is done too, after one that is waiting", () => {
    const up = [{ name: "web", status: "running" }] as WorktreeStatus["procs"];
    const landed = (id: string, over: Partial<WorktreeStatus> = {}): WorktreeStatus => {
      const w = wt(id);
      return { ...w, procs: up, ...over, worktree: { ...w.worktree!, landed: true } };
    };
    const after = (...rows: WorktreeStatus[]) =>
      run([hello(wt("main", "main"), ...rows), { a: "activate", id: "b" }, { a: "archive-worktrees", ids: ["b"] }])
        .activeId;
    // a row waiting on an answer still wins; one unseen or working does not
    expect(after({ ...wt("a"), agent: "waiting" }, wt("b"), wt("c"), landed("d"))).toBe("a");
    expect(after(wt("a"), wt("b"), { ...wt("c"), agent: "working" }, landed("d"))).toBe("d");
    // the rows above come first whatever their tier
    expect(after({ ...wt("a"), unseen: true }, wt("b"), { ...wt("c"), agent: "working" }, landed("d"))).toBe("a");
    expect(after(landed("a"), wt("b"), landed("c"))).toBe("a");
    expect(after(landed("a"), wt("b"), wt("c"))).toBe("a");
    // below, the nearest done row, never the far end of the list
    expect(after(wt("a"), wt("b"), landed("c"), landed("d"))).toBe("c");
    // a landed row whose agent is at work again is not done
    expect(after(wt("a"), wt("b"), landed("c", { agent: "working" }), landed("d"))).toBe("d");
    // nor is one edited since the land: it is a task open again, the last rung, behind a done row
    expect(after(wt("a"), wt("b"), landed("c", { dirty: 2 }), landed("d"))).toBe("d");
    // a landed row with nothing running under it is quiet, asleep or never started: the done row
    // past it is taken, then a row whose app is up, and with neither the lead
    const asleep = [{ name: "web", status: "asleep" }] as WorktreeStatus["procs"];
    expect(after(wt("a"), wt("b"), landed("c", { procs: asleep }), landed("d"))).toBe("d");
    expect(after(wt("a"), wt("b"), { ...wt("c"), procs: up }, landed("d", { procs: [] }))).toBe("c");
    expect(after(landed("a", { procs: asleep }), wt("b"), landed("c", { procs: [] }))).toBe("main");
  });

  test("with nothing owed, archiving the active worktree lands on the closest row whose app is up", () => {
    const up: Partial<WorktreeStatus> = { procs: [{ name: "web", status: "running" }] as WorktreeStatus["procs"] };
    const after = (over: Record<string, Partial<WorktreeStatus>>) =>
      run([
        hello(
          ...[wt("main", "main"), wt("a"), wt("b"), wt("c"), wt("d"), wt("e")].map((w) => ({ ...w, ...over[w.id] })),
        ),
        { a: "activate", id: "c" },
        { a: "archive-worktrees", ids: ["c"] },
      ]).activeId;
    // above first, however far; below only with nothing above
    expect(after({ a: up, d: up })).toBe("a");
    expect(after({ b: up, e: up })).toBe("b");
    expect(after({ b: up, d: up })).toBe("b");
    expect(after({ d: up, e: up })).toBe("d");
    // main's app being up is not a task to carry on: the lead is where the next one starts
    expect(after({ main: up })).toBe("main");
    // an app up above beats work owed below: the rows above are looked at first whatever the tier
    expect(after({ b: up, e: { agent: "working" } })).toBe("b");
    expect(after({ d: up, e: { agent: "working" } })).toBe("e");
  });

  test("archiving a row other than the one on screen moves nothing", () => {
    const s = run([
      hello(wt("main", "main"), wt("a"), { ...wt("b"), agent: "waiting" }, wt("c")),
      { a: "activate", id: "c" },
      { a: "archive-worktrees", ids: ["a"] },
    ]);
    expect(s.activeId).toBe("c");
  });

  test("the row lands in the archive on the press, as the daemon will list it", () => {
    const dirty = { ...wt("a"), dirty: 3, transcript: "/x/a.jsonl", usage: { used: 1, size: 2, cost: 0.5 } };
    const landed = { ...wt("b"), worktree: { ...wt("b").worktree!, landed: true } };
    const s = run([hello(wt("main", "main"), dirty, landed), { a: "archive-worktrees", ids: ["a", "b"] }]);
    expect(s.archived.r?.map((a) => a.id)).toEqual(["b", "a"]);
    expect(s.archived.r?.[1]).toMatchObject({
      title: "a",
      branch: "toyon/a",
      restorable: true,
      uncommitted: true,
      dirty: 3,
      cost: 0.5,
      transcript: "/x/a.jsonl",
    });
    expect(s.archived.r?.[0]).toMatchObject({ title: "b", landed: true });
    expect(s.archived.r?.[0]?.uncommitted).toBeUndefined();
  });

  test("the daemon's list takes the row's place; one sent for another change keeps it meanwhile", () => {
    let s = run([three(), server({ t: "archived", repoId: "r", items: [listed("old")] })]);
    s = reducer(s, { a: "archive-worktrees", ids: ["a"] });
    expect(s.archived.r?.map((a) => a.id)).toEqual(["a", "old"]);
    // another row's delete re-lists the archive before a's record is written: a stays
    s = reducer(s, server({ t: "archived", repoId: "r", items: [] }));
    expect(s.archived.r?.map((a) => a.id)).toEqual(["a"]);
    // the record is written, and the daemon's row is the one shown from here on
    s = reducer(s, server({ t: "archived", repoId: "r", items: [listed("a")] }));
    expect(s.archived.r).toEqual([listed("a")]);
    s = reducer(s, worktrees(wt("main", "main"), wt("b")));
    expect(s.archiving).toEqual([]);
    expect(s.archived.r).toEqual([listed("a")]);
  });

  test("an error frame takes the row it names back out of the archive", () => {
    const both = run([three(), { a: "archive-worktrees", ids: ["a", "b"] }]);
    expect(
      run([server({ t: "error", message: "held by git", worktreeId: "a" })], both).archived.r?.map((a) => a.id),
    ).toEqual(["b"]);
    expect(run([server({ t: "error", message: "held by git" })], both).archived.r).toEqual([]);
  });

  test("a snapshot that still lists the row keeps it hidden; one without it retires the pending remove", () => {
    let s = run([three(), { a: "archive-worktrees", ids: ["a"] }]);
    // another worktree's proc event pushes the whole list, the removed row included
    s = reducer(s, worktrees(wt("main", "main"), wt("a"), wt("b")));
    expect(ids(s)).toEqual(["main", "b"]);
    expect(s.archiving).toEqual(["a"]);
    s = reducer(s, worktrees(wt("main", "main"), wt("b")));
    expect(ids(s)).toEqual(["main", "b"]);
    expect(s.archiving).toEqual([]);
  });

  test("a message sent while the archive ran brings the row back, though no frame showed it gone", () => {
    let s = run([three(), { a: "archive-worktrees", ids: ["a"] }, { a: "open-archived", id: "a" }]);
    // the record is written: the remove is done, whatever the rows in hand say
    s = reducer(s, server({ t: "archived", repoId: "r", items: [listed("a")] }));
    expect(s.archiving).toEqual([]);
    expect(s.rows.map((w) => w.id)).toEqual(["main", "b"]);
    expect(s.archivedPage).toBe("a");
    // the restore took the record back out and listed the row under its id, in one breath
    s = reducer(s, server({ t: "archived", repoId: "r", items: [] }));
    s = reducer(s, worktrees(wt("main", "main"), wt("a", "worktree", ME), wt("b")));
    expect(ids(s)).toEqual(["main", "a", "b"]);
    expect(s.archivedPage).toBeNull();
    expect(s.activeId).toBe("a");
  });

  test("the row's page opens from the press, over a row the daemon still lists, and stays as it goes", () => {
    const said = server({
      t: "backfill",
      worktreeId: "a",
      events: [{ seq: 0, event: { type: "user-message", text: "tidy the footer", ts: 1 } }],
      last: 0,
      log: [],
    });
    const open = run([three(), said, { a: "archive-worktrees", ids: ["a"] }, { a: "open-archived", id: "a" }]);
    expect(open.archivedPage).toBe("a");
    // another worktree's proc event pushes the whole list, the row still in it
    const still = reducer(open, worktrees(wt("main", "main"), wt("a"), wt("b")));
    expect(still.archivedPage).toBe("a");
    // the row goes, and the page keeps the chat the row held
    const gone = reducer(still, worktrees(wt("main", "main"), wt("b")));
    expect(gone.archivedPage).toBe("a");
    expect(localOf(gone, "a").chat).toHaveLength(1);
    // an archive the daemon refused hands the row back, and the page goes with the archive's row
    expect(run([server({ t: "error", message: "held by git", worktreeId: "a" })], open).archivedPage).toBeNull();
  });

  test("an error frame brings the row it names back, with the reason on its chat", () => {
    const both = run([three(), { a: "archive-worktrees", ids: ["a", "b"] }]);
    const s = run([server({ t: "error", message: "held by git", worktreeId: "a" })], both);
    expect(ids(s)).toEqual(["main", "a"]);
    expect(localOf(s, "a").chat).toEqual([{ kind: "error", text: "held by git" }]);
    // a frame naming no row brings every pending one back: the snapshot re-hides the ones that went
    expect(ids(run([server({ t: "error", message: "held by git" })], both))).toEqual(["main", "a", "b"]);
  });

  test("a reconnect starts clean, since the daemon may still have the row", () => {
    const s = run([three(), { a: "archive-worktrees", ids: ["a"] }, three()]);
    expect(ids(s)).toEqual(["main", "a", "b"]);
  });

  test("switching projects never lands on a hidden row", () => {
    // `b` is where r2 was left; with its remove pending the landing falls through to r2's main
    const s = run([
      helloIn(
        [repo("r1"), repo("r2")],
        wt("m1", "main", undefined, "r1"),
        wt("m2", "main", undefined, "r2"),
        wt("b", "worktree", undefined, "r2"),
      ),
      { a: "activate", id: "b" },
      { a: "activate-repo", id: "r1" },
      { a: "archive-worktrees", ids: ["b"] },
      { a: "activate-repo", id: "r2" },
    ]);
    expect(s.activeId).toBe("m2");
  });

  test("unknown or already pending ids are ignored", () => {
    const s = run([three(), { a: "archive-worktrees", ids: ["a"] }]);
    expect(reducer(s, { a: "archive-worktrees", ids: ["a", "nope"] })).toBe(s);
  });
});

describe("a landing op in flight", () => {
  const three = () => hello(wt("main", "main"), wt("a"), wt("b"));
  const sync = (id: string): Action => ({ a: "shipping", id, op: "sync-main" });
  const shipped = (id: string, ok = true): Action =>
    server({ t: "shipped", worktreeId: id, ok, message: ok ? "synced" : "conflicts" });

  /** the row as the daemon lists it while the op runs */
  const shipping = (id: string, op: ShipOp, step?: string): WorktreeStatus => ({
    ...wt(id),
    shipping: { op, ...(step ? { step } : {}) },
  });

  test("a press marks the worktree until its own shipped frame, ok or not", () => {
    let s = run([three(), sync("a")]);
    expect(s.shipping).toEqual({ a: { op: "sync-main", sent: true } });
    s = reducer(s, shipped("b"));
    expect(s.shipping).toEqual({ a: { op: "sync-main", sent: true } });
    s = reducer(s, shipped("a", false));
    expect(s.shipping).toEqual({});
  });

  test("the daemon's frame takes over the press, names its steps, and rests it when it stops listing it", () => {
    let s = run([three(), sync("a"), worktrees(wt("main", "main"), shipping("a", "sync-main"), wt("b"))]);
    expect(s.shipping).toEqual({ a: { op: "sync-main" } });
    s = reducer(s, worktrees(wt("main", "main"), shipping("a", "sync-main", "rebasing onto main"), wt("b")));
    expect(s.shipping).toEqual({ a: { op: "sync-main", step: "rebasing onto main" } });
    // the word comes before the frame that ends it, and takes nothing back
    const worded = reducer(s, shipped("a"));
    expect(worded.shipping).toBe(s.shipping);
    s = reducer(worded, worktrees(wt("main", "main"), wt("a"), wt("b")));
    expect(s.shipping).toEqual({});
  });

  test("an op another tab pressed shows from the frame alone", () => {
    const s = run([three(), worktrees(wt("main", "main"), wt("a"), shipping("b", "land", "committing"))]);
    expect(s.shipping).toEqual({ b: { op: "land", step: "committing" } });
    // and a press here on that row is the double press the daemon would refuse
    expect(reducer(s, sync("b"))).toBe(s);
    // a hello lists it the same way
    expect(run([helloIn([], wt("main", "main"), shipping("b", "land"))]).shipping).toEqual({ b: { op: "land" } });
  });

  test("a second press while one is out is ignored, as is an unknown worktree", () => {
    const s = run([three(), sync("a")]);
    expect(reducer(s, sync("a"))).toBe(s);
    expect(reducer(s, { a: "shipping", id: "a", op: "commit" })).toBe(s);
    expect(reducer(s, sync("nope"))).toBe(s);
  });

  test("a snapshot that still lists the row keeps it in flight, and the same object", () => {
    const before = run([three(), sync("a")]);
    const s = reducer(before, worktrees(wt("main", "main"), wt("a"), wt("b")));
    expect(s.shipping).toBe(before.shipping);
  });

  test("an error frame carries no id, so every op comes to rest", () => {
    const s = run([three(), sync("a"), sync("b"), server({ t: "error", message: "sync from a worktree, not main" })]);
    expect(s.shipping).toEqual({});
  });

  test("a merge whose worktree is then removed, and a reconnect, both retire it", () => {
    let s = run([three(), { a: "shipping", id: "a", op: "land" }, worktrees(wt("main", "main"), wt("b"))]);
    expect(s.shipping).toEqual({});
    s = run([three(), sync("a"), three()]);
    expect(s.shipping).toEqual({});
  });

  test("a land's row offers nothing to remove: the worktree stays, with close in its box", () => {
    const s = run([
      three(),
      { a: "shipping", id: "a", op: "land" },
      agent("a", { type: "landed", message: "a is on main", ts: 0 }),
      server({ t: "shipped", worktreeId: "a", ok: true, message: "a is on main" }),
    ]);
    expect(s.shipping).toEqual({});
    expect(localOf(s, "a").chat).toEqual([{ kind: "landed", text: "a is on main", ts: 0 }]);
  });
});

describe("usage", () => {
  test("the last figures ride on the worktree, live and from a backfill, and never in the chat", () => {
    const usage = (cost: number | undefined, used = 1000): AgentEvent => ({
      type: "usage",
      used,
      size: 4000,
      ...(cost !== undefined ? { cost } : {}),
      ts: 0,
    });
    let s = run([hello(wt("a")), agent("a", usage(0.1)), agent("a", { type: "text-delta", text: "hi" })]);
    // a live figure is stamped on arrival, by the shell's clock
    expect(s.local.a?.usage).toEqual({ used: 1000, size: 4000, cost: 0.1, heard: expect.any(Number) });
    expect(s.local.a?.chat).toEqual([{ kind: "assistant", text: "hi", seq: 0 }]);
    s = run([agent("a", usage(undefined, 2100))], s);
    expect(s.local.a?.usage).toEqual({ used: 2100, size: 4000, heard: expect.any(Number) });
    s = run(
      [
        server({
          t: "backfill",
          last: 0,
          worktreeId: "a",
          events: [
            { seq: 0, event: usage(0.2) },
            { seq: 1, event: { type: "text-delta", text: "later" } },
            { seq: 2, event: usage(0.5, 3000) },
          ],
          log: [],
        }),
      ],
      s,
    );
    expect(s.local.a?.usage).toEqual({ used: 3000, size: 4000, cost: 0.5 });
    expect(s.local.a?.chat).toEqual([{ kind: "assistant", text: "later", seq: 1 }]);
  });
});

describe("model", () => {
  test("session-info records what the agent reported running, per worktree", () => {
    const s = run([hello(wt("a"), wt("b")), agent("a", { type: "session-info", sessionId: "s1", model: "big" })]);
    expect(s.local.a?.model).toBe("big");
    expect(s.local.b?.model).toBeUndefined();
    // a session-info without a model (a resume that says nothing) keeps the last one
    expect(run([agent("a", { type: "session-info", sessionId: "s1" })], s).local.a?.model).toBe("big");
  });
});

describe("add to chat", () => {
  const source = { path: "src/App.tsx", startLine: 3, endLine: 5 };
  const storeOn = () => createStore(run([hello(wt("a"))]));

  test("a selection joins the active box as a chip named for its lines, and the box takes the keyboard", () => {
    const store = storeOn();
    const asked = store.getState().focusChat;
    addToChat(store, { worktreeId: "a", source, text: "one\ntwo\nthree\n" });
    expect(store.getState().local.a?.attachments).toMatchObject([
      { kind: "paste", text: "one\ntwo\nthree", source, lines: 3 },
    ]);
    expect(store.getState().focusChat).toBe(asked + 1);
  });
  test("the same lines again only move the keyboard", () => {
    const store = storeOn();
    const asked = store.getState().focusChat;
    addToChat(store, { worktreeId: "a", source, text: "x" });
    addToChat(store, { worktreeId: "a", source, text: "x" });
    expect(store.getState().local.a?.attachments).toHaveLength(1);
    expect(store.getState().focusChat).toBe(asked + 2);
  });
  test("nothing selected toggles the chat: an open dock shuts, a shut one opens with the keyboard", () => {
    const store = storeOn();
    const asked = store.getState().focusChat;
    expect(store.getState().layout.chat).toBe(true);
    addToChat(store, null);
    expect(store.getState()).toMatchObject({ layout: { chat: false }, focusChat: asked });
    addToChat(store, null);
    expect(store.getState()).toMatchObject({ layout: { chat: true }, focusChat: asked + 1 });
  });
  test("lines from a worktree that is not on screen attach nothing", () => {
    const store = storeOn();
    addToChat(store, { worktreeId: "b", source, text: "x" });
    expect(store.getState().local.a?.attachments ?? []).toHaveLength(0);
  });
  test("a selection out of a rendered document is named for its file, with no lines, once per text", () => {
    const store = storeOn();
    addToChat(store, { worktreeId: "a", name: "docs/PLAN.md", text: "a sentence of the plan" });
    addToChat(store, { worktreeId: "a", name: "docs/PLAN.md", text: "a sentence of the plan" });
    addToChat(store, { worktreeId: "a", name: "docs/PLAN.md", text: "another sentence" });
    const got = store.getState().local.a?.attachments ?? [];
    expect(got).toMatchObject([
      { kind: "paste", name: "docs/PLAN.md", text: "a sentence of the plan", lines: 1 },
      { kind: "paste", name: "docs/PLAN.md", text: "another sentence" },
    ]);
    expect(got[0]).not.toHaveProperty("source");
  });
});

describe("attach a pick", () => {
  const picked = {
    component: "Button",
    file: "/w/a/src/ui/Button.tsx",
    line: 3,
    callFile: "/w/a/src/pages/Home.tsx",
    callLine: 9,
    tag: "button",
    selector: "main > button",
    classes: "",
    text: "Save",
    html: "<button>Save</button>",
    route: "/",
    element: { tag: "button", id: "", classes: [], text: "Save", attrs: [] },
  };

  test("the element joins its frame's box with paths relative to that checkout, once, and picking ends", () => {
    const store = createStore(run([hello(wt("a")), { a: "set-picking", v: "chat" }]));
    const asked = store.getState().focusChat;
    attachPick(store, "a", picked);
    attachPick(store, "a", picked);
    const s = store.getState();
    expect(s.picking).toBe(false);
    expect(s.local.a?.attachments).toMatchObject([
      { kind: "pick", file: "src/ui/Button.tsx", callFile: "src/pages/Home.tsx", selector: "main > button" },
    ]);
    // the click left the keyboard in the frame, so each pick hands it back to the box
    expect(s.focusChat).toBe(asked + 2);
  });
  test("a second element stacks beside the first rather than replacing it", () => {
    const store = createStore(run([hello(wt("a"))]));
    attachPick(store, "a", picked);
    attachPick(store, "a", { ...picked, selector: "nav" });
    expect(store.getState().local.a?.attachments.map((x) => (x.kind === "pick" ? x.selector : x.kind))).toEqual([
      "main > button",
      "nav",
    ]);
  });
  test("a path outside the checkout is left as it came", () => {
    const store = createStore(run([hello(wt("a"))]));
    attachPick(store, "a", { ...picked, file: "/elsewhere/x.tsx", callFile: null, callLine: null });
    expect(store.getState().local.a?.attachments).toMatchObject([{ file: "/elsewhere/x.tsx", callFile: null }]);
  });
  test("on the lead, a pick from its frame goes to its own box, and a frame nobody lists nowhere", () => {
    const store = createStore(run([hello(wt("sp", "spare"), wt("a")), { a: "open-draft" }]));
    attachPick(store, "sp", picked);
    attachPick(store, "gone-1", { ...picked, selector: "nav" });
    expect(store.getState().local.sp?.attachments).toHaveLength(1);
    expect(store.getState().local["gone-1"]?.attachments ?? []).toHaveLength(0);
  });
  test("a mark's elements join the frame's box, each once, and marking ends", () => {
    const store = createStore(run([hello(wt("a")), { a: "set-marking", v: "armed" }]));
    const asked = store.getState().focusChat;
    const at = attachMark(store, "a", [picked, { ...picked, selector: "nav" }, picked]);
    const s = store.getState();
    // it says which of them went in as chips: the third was the first again
    expect(at).toEqual({
      boxId: "a",
      added: s.local.a!.attachments.map((x) => ({ selector: x.kind === "pick" ? x.selector : "", key: x.key })),
    });
    expect(attachMark(store, "a", [picked])).toEqual({ boxId: "a", added: [] });
    expect(s.marking).toBe(false);
    expect(s.local.a?.attachments.map((x) => (x.kind === "pick" ? x.selector : x.kind))).toEqual([
      "main > button",
      "nav",
    ]);
    // one mark, one hand back to the box, however many elements it took in
    expect(s.focusChat).toBe(asked + 1);
  });
  test("a mark over a frame nobody lists ends the mode and has no box", () => {
    const store = createStore(run([hello(wt("a")), { a: "set-marking", v: "armed" }]));
    expect(attachMark(store, "gone-1", [picked])).toBeNull();
    expect(store.getState().marking).toBe(false);
  });
  test("a pick answers with its box and its chip's key, and with nothing when no chip went in", () => {
    const store = createStore(run([hello(wt("a"))]));
    const at = attachPick(store, "a", picked);
    expect(at).toEqual({ boxId: "a", key: store.getState().local.a?.attachments[0]?.key ?? "" });
    expect(attachPick(store, "a", picked)).toBeNull();
    expect(attachPick(store, "gone-1", picked)).toBeNull();
  });

  describe("with its picture", () => {
    const shotImg = { kind: "image" as const, name: "preview.png", mimeType: "image/png" as const, upload: "u9" };
    const paste = { kind: "paste" as const, key: "p1", text: "a", chars: 1, lines: 1, preview: "a" };
    /** a page that draws when told to, and a box that takes the picture the way the real one does */
    const page = (drawn: Partial<Drawn> = { box: [10, 20, 30, 40], across: 1265 }) => {
      const asked: Array<Shot | undefined> = [];
      let land: (d: Drawn) => void = () => {};
      let fail: (e: Error) => void = () => {};
      const d: PickShotDeps = {
        shot: (_id, how) => {
          asked.push(how);
          return new Promise<Drawn>((resolve, reject) => {
            land = resolve;
            fail = reject;
          });
        },
        outlined: async (shot) => ({ blob: shot.blob, stroked: !!shot.box }),
        attach: async (store, boxId, blob, name = "preview.png", how = {}) => {
          const { after, still, ...tie } = how;
          if (still && !still()) return;
          const item = { ...shotImg, name, key: "shot", bytes: blob.size, width: 2, height: 1, ...tie };
          store.dispatch({ a: "attach", id: boxId, items: [item], after });
        },
        accent: "#fa891e",
      };
      const draw = (warnings: string[] = []) => land({ blob: new Blob(["png"]), warnings, ...drawn });
      return { asked, d, draw, fail: (text: string) => fail(new Error(text)) };
    };
    const keys = (store: ReturnType<typeof createStore>) =>
      store.getState().local.a?.attachments.map((x) => x.kind) ?? [];

    test("the element is in the box at once, and its picture joins it there, named for it and outlined", async () => {
      const store = createStore(run([hello(wt("a"))]));
      const { asked, d, draw } = page();
      const done = shootPick(store, "a", picked, d);
      expect(keys(store)).toEqual(["pick"]);
      expect(asked).toEqual([{ outline: "main > button" }]);
      // something attached while the page was drawing does not come between the two
      store.dispatch({ a: "attach", id: "a", items: [paste] });
      draw();
      await done;
      expect(keys(store)).toEqual(["pick", "image", "paste"]);
      expect(store.getState().local.a?.attachments[1]).toMatchObject({ shows: ["main > button"], drawn: "outline" });
    });
    test("a picture the element could not be found in still goes, and says nothing was drawn on it", async () => {
      const store = createStore(run([hello(wt("a"))]));
      const { d, draw } = page({ across: 1265 });
      const done = shootPick(store, "a", picked, d);
      draw(["iframe-cross-origin"]);
      await done;
      const image = store.getState().local.a?.attachments[1];
      expect(image).toMatchObject({ shows: ["main > button"] });
      expect(image).not.toHaveProperty("drawn");
      expect(store.getState().local.a?.notice).toBe("not in the picture: a frame from another site");
    });
    test("an element taken off, or sent, while the page was drawing gets no picture and no word of it", async () => {
      const store = createStore(run([hello(wt("a"))]));
      const { d, draw } = page();
      const done = shootPick(store, "a", picked, d);
      store.dispatch({ a: "clear-attachments", id: "a" });
      // the same element picked again is another chip: the first picture is not its picture
      const again = page();
      const second = shootPick(store, "a", picked, again.d);
      draw(["iframe-cross-origin"]);
      await done;
      expect(keys(store)).toEqual(["pick"]);
      expect(store.getState().local.a?.notice).toBeUndefined();
      again.draw();
      await second;
      expect(keys(store)).toEqual(["pick", "image"]);
    });
    test("a page that draws no picture leaves the element alone in the box, with the reason", async () => {
      const store = createStore(run([hello(wt("a"))]));
      const { d, fail } = page();
      const done = shootPick(store, "a", picked, d);
      fail("the page did not draw its picture");
      await done;
      expect(keys(store)).toEqual(["pick"]);
      expect(store.getState().local.a?.notice).toBe("the page did not draw its picture");
      // and nothing is said under a box the element has left
      const gone = page();
      const second = shootPick(store, "a", { ...picked, selector: "nav" }, gone.d);
      store.dispatch({ a: "clear-attachments", id: "a" });
      gone.fail("the page did not draw its picture");
      await second;
      expect(store.getState().local.a?.notice).toBeUndefined();
    });
    test("no picture is asked for an element already waiting, or for a box with no room for one", async () => {
      const full = Array.from({ length: ATTACHMENT_LIMITS.image }, (_, i) => ({
        ...shotImg,
        key: `i${i}`,
        bytes: 1,
        width: 2,
        height: 1,
      }));
      const store = createStore(run([hello(wt("a")), { a: "attach", id: "a", items: full }]));
      const { asked, d } = page();
      await shootPick(store, "a", picked, d);
      await shootPick(store, "a", picked, d);
      expect(asked).toEqual([]);
      expect(keys(store).filter((k) => k === "pick")).toEqual(["pick"]);
      // the element is what was asked for: no line about images under the box
      expect(store.getState().local.a?.notice).toBeUndefined();
    });
  });

  describe("at three widths", () => {
    const page = (fail?: number) => {
      const asked: number[] = [];
      const attached: string[] = [];
      const d: WidthDeps = {
        shot: async (_id, width) => {
          asked.push(width);
          if (width === fail) throw new Error("the page did not draw its picture");
          return { blob: new Blob([String(width)]), warnings: width === 390 ? ["iframe-cross-origin"] : [] };
        },
        attach: async (_box, _blob, name) => void attached.push(name),
      };
      return { asked, attached, d };
    };
    // on a phone the page is on screen while its face is
    const onPhone = () =>
      createStore(run([hello(wt("a")), { a: "frame", v: "phone" }, { a: "screen", to: "preview" }]));

    test("each is taken in turn and named for its screen, and all are attached once the last is drawn", async () => {
      const store = onPhone();
      const { asked, attached, d } = page();
      let done = 0;
      await attachWidths(store, "a", () => done++, d);
      expect(asked).toEqual([390, 768, 1280]);
      expect(attached).toEqual(["phone-390.png", "tablet-768.png", "desk-1280.png"]);
      expect(done).toBe(1);
      expect(store.getState().local.a?.notice).toBe("not in the picture: a frame from another site");
    });
    test("a width the page will not draw ends it there, with the rest attached and the reason said", async () => {
      const store = onPhone();
      const { asked, attached, d } = page(768);
      await attachWidths(store, "a", undefined, d);
      expect(asked).toEqual([390, 768]);
      expect(attached).toEqual(["phone-390.png"]);
      expect(store.getState().local.a?.notice).toBe("the page did not draw its picture");
    });
    test("a person who has gone elsewhere by the time it is drawn is left where they are", async () => {
      const store = onPhone();
      const { attached, d } = page();
      const asked: number[] = [];
      let done = 0;
      const leaving: WidthDeps = {
        ...d,
        shot: async (id, width) => {
          asked.push(width);
          // they switch to the code while the second width is being drawn
          if (width === 768) store.dispatch({ a: "screen", to: "changes" });
          return d.shot(id, width);
        },
      };
      const focused = store.getState().focusChat;
      await attachWidths(store, "a", () => done++, leaving);
      expect(asked).toEqual([390, 768]);
      expect(attached).toEqual([]);
      expect(done).toBe(0);
      expect(store.getState()).toMatchObject({ screen: "changes", focusChat: focused });
    });
    test("on the desk, a page that is not on screen is not drawn, and the box says so", async () => {
      const store = createStore(run([hello(wt("a"))]));
      const { asked, d } = page();
      await attachWidths(store, "a", undefined, d);
      expect(asked).toEqual([]);
      expect(store.getState().local.a?.notice).toBe("the preview is not on screen, so there is no page to draw");
    });
  });
  test("on a phone the mark goes to the app's face, and leaving that face calls it off", () => {
    const phone = run([hello(wt("a")), { a: "frame", v: "phone" }, { a: "screen", to: "chat" }]);
    const armed = reducer(phone, { a: "set-marking", v: "armed" });
    expect(armed).toMatchObject({ screen: "preview", marking: "armed" });
    expect(reducer(armed, { a: "screen", to: "chat" })).toMatchObject({ screen: "chat", marking: false });
    // the desk has no faces to go to, and its mark is not theirs to end
    expect(run([hello(wt("a")), { a: "set-marking", v: "armed" }]).screen).not.toBe("preview");
  });
  test("the picker and the mark are never armed together: both take the next press on the page", () => {
    expect(run([hello(wt("a")), { a: "set-picking", v: "chat" }, { a: "set-marking", v: "armed" }])).toMatchObject({
      picking: false,
      marking: "armed",
    });
    expect(run([hello(wt("a")), { a: "set-marking", v: "armed" }, { a: "set-picking", v: "code" }])).toMatchObject({
      picking: "code",
      marking: false,
    });
    // the key's hold gives way to the picker like any other mark
    expect(run([hello(wt("a")), { a: "set-marking", v: "held" }, { a: "set-picking", v: "chat" }]).marking).toBe(false);
    // letting one go leaves the other as it was
    expect(run([hello(wt("a")), { a: "set-marking", v: "armed" }, { a: "set-picking", v: false }]).marking).toBe(
      "armed",
    );
  });
});

describe("the delta hello", () => {
  const full = () => helloIn([repo("r")], wt("main", "main"), wt("a"));
  const same = (): Action => {
    const h = full();
    if (h.a !== "server" || h.msg.t !== "hello" || h.msg.same) throw new Error("expected a full hello");
    const { rows: _r, trunks: _t, repos: _p, visits: _v, themes: _th, ...light } = h.msg;
    return server({ ...light, same: true, machine: "box2" });
  };
  test("a hello marked same keeps the rows, repos, trunks, visits and themes held, and reads the rest", () => {
    const before = run([full(), worktrees(wt("main", "main"), wt("a"), wt("b"))]);
    const s = run([same()], before);
    expect(s.rows).toBe(before.rows);
    expect(s.repos).toBe(before.repos);
    expect(s.trunks).toBe(before.trunks);
    expect(s.visits).toBe(before.visits);
    expect(s.themes).toBe(before.themes);
    expect(s.machine).toBe("box2");
    expect(s.heard).toBe(true);
    expect(s.activeId).toBe("main");
  });
  test("a hello without themes keeps the themes held; one with them takes them", () => {
    const h = full();
    if (h.a !== "server" || h.msg.t !== "hello") throw new Error("expected a hello");
    const { themes: _th, ...rest } = h.msg;
    const before = run([full()]);
    expect(run([server(rest as typeof h.msg)], before).themes).toBe(before.themes);
    const imported = [...initial.themes];
    expect(run([server({ ...h.msg, themes: imported })], before).themes).toBe(imported);
  });
  test("the stamps follow the frames that move each part; a proc frame blanks the rows", () => {
    expect(knownOf(initial)).toBeNull();
    let s = run([full()]);
    expect(knownOf(s)).toBe("w1.p1.v1.t1");
    s = run([worktrees(wt("main", "main"), wt("a"))], s);
    expect(knownOf(s)).toBe("w2.p1.v1.t1");
    s = run([repos(repo("r"))], s);
    expect(knownOf(s)).toBe("w2.p2.v1.t1");
    s = run([server({ t: "visits", repoId: "r", pages: [], stamp: "v2" })], s);
    expect(knownOf(s)).toBe("w2.p2.v2.t1");
    s = run([server({ t: "themes", themes: initial.themes, prefs: initial.themePrefs, stamp: "t2" })], s);
    expect(knownOf(s)).toBe("w2.p2.v2.t2");
    // a frame naming an id this page holds nothing for cannot be vouched for
    s = run([server({ t: "worktrees", ids: ["main", "a", "ghost"], rows: [], stamp: "w3" })], s);
    expect(knownOf(s)).toBe(".p2.v2.t2");
    expect(s.rows.map((w) => w.id)).toEqual(["main", "a"]);
    s = run([worktrees(wt("main", "main"), wt("a"))], s);
    expect(knownOf(s)).toBe("w2.p2.v2.t2");
  });
  test("a worktrees frame carries the rows that moved; the rest keep their identity and the trunks hold", () => {
    const before = run([full(), { a: "activate", id: "a" }]);
    const main = before.rows[0]!;
    const moved = run(
      [
        server({
          t: "worktrees",
          ids: ["main", "a", "b"],
          rows: [{ ...wt("a"), agent: "working" as const }, wt("b")],
          stamp: "w3",
        }),
      ],
      before,
    );
    expect(moved.rows.map((w) => w.id)).toEqual(["main", "a", "b"]);
    expect(moved.rows[0]).toBe(main);
    expect(moved.rows[1]?.agent).toBe("working");
    expect(moved.trunks).toBe(before.trunks);
    expect(moved.activeId).toBe("a");
    expect(knownOf(moved)).toBe("w3.p1.v1.t1");
    // a row gone from the ids is gone, with what the page kept of it
    const gone = run([server({ t: "worktrees", ids: ["main", "b"], rows: [], stamp: "w4" })], moved);
    expect(gone.rows.map((w) => w.id)).toEqual(["main", "b"]);
    expect(gone.local.a).toBeUndefined();
    expect(gone.activeId).toBe("main");
  });
  test("a frame before any hello stamps nothing: the page holds nothing the daemon sent", () => {
    expect(knownOf(run([worktrees(wt("main", "main"))]))).toBeNull();
  });
  test("a recalled page can vouch for nothing; the live hello after it can", () => {
    const h = full();
    if (h.a !== "server" || h.msg.t !== "hello" || h.msg.same) throw new Error("expected a full hello");
    const kept = snapshotOf({ ...run([full()]), machine: "box", handed: [] }, 1);
    if (!kept) throw new Error("nothing kept");
    const recalled = run([{ a: "recall", hello: kept, chats: {} }]);
    expect(recalled.stamps).toBeNull();
    expect(knownOf(recalled)).toBeNull();
    expect(knownOf(run([full()], recalled))).toBe("w1.p1.v1.t1");
  });
  test("a backfill past a since adds to the chat held; one without replaces it", () => {
    const said = { type: "user-message" as const, text: "q", ts: 0 };
    const held = run([
      hello(wt("a")),
      server({ t: "backfill", worktreeId: "a", events: [{ seq: 0, event: said }], last: 0 }),
    ]);
    const tail = [{ seq: 1, event: { type: "text-delta" as const, text: "answer" } }];
    const added = run([server({ t: "backfill", worktreeId: "a", events: tail, after: 0, last: 1 })], held);
    expect(added.local.a?.chat).toEqual([
      { kind: "user", text: "q", seq: 0 },
      { kind: "assistant", text: "answer", seq: 1 },
    ]);
    const replaced = run([server({ t: "backfill", worktreeId: "a", events: tail, last: 1 })], held);
    expect(replaced.local.a?.chat).toEqual([{ kind: "assistant", text: "answer", seq: 1 }]);
    // a tail for a chat this page does not hold cannot add to it: taken as what is there
    const fresh = run([hello(wt("a")), server({ t: "backfill", worktreeId: "a", events: tail, after: 0, last: 1 })]);
    expect(fresh.local.a?.chat).toEqual([{ kind: "assistant", text: "answer", seq: 1 }]);
  });
});

describe("visits", () => {
  test("hello brings every repo's history and a visits frame replaces one of them", () => {
    const page = (path: string, title?: string) => ({ path, score: 1, last: 0, ...(title ? { title } : {}) });
    const h = helloIn([repo("r"), repo("q")]);
    if (h.a !== "server" || h.msg.t !== "hello" || h.msg.same) throw new Error("expected a full hello");
    const s = run([
      server({ ...h.msg, visits: { r: [page("/a")], q: [page("/b", "Docs")] } }),
      server({ t: "visits", repoId: "r", pages: [page("/c", "Pricing"), page("/a")], stamp: "v2" }),
    ]);
    expect(s.visits).toEqual({ r: [page("/c", "Pricing"), page("/a")], q: [page("/b", "Docs")] });
    // a repo forgotten takes its history with it, as it does on the daemon
    expect(run([repos(repo("r"))], s).visits).toEqual({ r: [page("/c", "Pricing"), page("/a")] });
  });
});

describe("routes", () => {
  test("a worktree's pages are kept with their badges", () => {
    const routes = [
      { path: "/users/[id]", source: "next" as const, file: "app/users/[id]/page.tsx", dynamic: true, endpoint: false },
    ];
    const unseen = { "app/users/[id]/page.tsx": "new" as const };
    const s = run([hello(wt("a")), server({ t: "routes", worktreeId: "a", routes, unseen })]);
    expect(localOf(s, "a").pages).toEqual({ routes, unseen });
  });

  test("links a page showed join the worktree's, and nothing new leaves its record alone", () => {
    const first = run([
      hello(wt("a")),
      { a: "links", id: "a", links: [{ path: "/pricing?ref=nav", text: "Pricing" }] },
    ]);
    expect(localOf(first, "a").links).toEqual([{ path: "/pricing", text: "Pricing" }]);
    const again = reducer(first, { a: "links", id: "a", links: [{ path: "/pricing", text: "Plans" }] });
    expect(localOf(again, "a")).toBe(localOf(first, "a"));
  });
});

describe("the checkout's build", () => {
  const building = server({ t: "self", self: { repoId: "r1", rebuild: true, restart: false, building: true } });

  test("a build this page saw start and finish marks the page as the stale half, until a reload", () => {
    const s = run([hello(wt("a")), building, server({ t: "self", self: null })]);
    expect(s.rebuilt).toBe(true);
    // the daemon's later frames do not take it back: only a fresh page is level with disk
    const later = run(
      [server({ t: "self", self: { repoId: "r1", rebuild: true, restart: false, building: false } })],
      s,
    );
    expect(later.rebuilt).toBe(true);
    expect(run([hello(wt("a"))], s).rebuilt).toBe(true);
    expect(initial.rebuilt).toBe(false);
  });

  test("a build that stopped leaves it alone, and so does the daemon going quiet about anything else", () => {
    const failed = server({
      t: "self",
      self: { repoId: "r1", rebuild: true, restart: false, building: false, buildFailed: "tsc: 3 errors" },
    });
    expect(run([hello(wt("a")), building, failed]).rebuilt).toBe(false);
    // a null with no build before it is a restart no longer owed, not a build ending
    expect(run([hello(wt("a")), server({ t: "self", self: null })]).rebuilt).toBe(false);
    // a land that touched only the daemon runs the commands with nothing to build: the page is
    // not behind the disk, the process is
    const daemonOnly = server({ t: "self", self: { repoId: "r1", rebuild: false, restart: true, building: true } });
    const done = server({ t: "self", self: { repoId: "r1", rebuild: false, restart: true, building: false } });
    expect(run([hello(wt("a")), daemonOnly, done]).rebuilt).toBe(false);
  });
});

describe("a sibling's landing, and a guest from another project", () => {
  // a piece of r1's worktree `a` was started in r2 as `g`, pointing back at `a`, which is what
  // makes `g` a guest of r1's rail
  const guest = (origin = "a", originRepo = "r1") =>
    wt("g", "worktree", undefined, "r2", {
      kind: "worktree",
      ref: "toyon/a",
      origin: { id: origin, repoId: originRepo },
    });
  const rows = () => [
    wt("m1", "main", undefined, "r1"),
    wt("a", "worktree", undefined, "r1"),
    wt("m2", "main", undefined, "r2"),
    wt("b", "worktree", undefined, "r2"),
  ];
  const both = (...extra: WorktreeStatus[]) => helloIn([repo("r1"), repo("r2")], ...rows(), ...extra);
  const ids = (s: State) => s.visible.map((w) => w.worktree.id);

  test("a landing elsewhere is a row, and so is one that landed again, one a piece was sent to and one the work waited for", () => {
    const landed: AgentEvent = {
      type: "piece-landed",
      worktreeId: "g",
      repoName: "r2",
      title: "Bump the pin",
      url: "https://x/1",
      ts: 3,
    };
    const subjects = ["deps: bump the pin"];
    const s = run([
      hello(wt("a")),
      agent("a", landed),
      agent("a", { ...landed, subjects, same: true, again: true, ts: 4 }),
      // the branch and the pieces are the daemon's, for the wake; the row says only why
      agent("a", { ...landed, branch: "toyon/bump", same: true, sent: true, ts: 5 }),
      agent("a", { ...landed, branch: "toyon/bump", same: true, awaited: true, pieces: ["Mine"], ts: 6 }),
      // its own landing, noted to start the next part: the `landed` row said it, so this is no row
      agent("a", { ...landed, worktreeId: "a", same: true, awaited: true, own: true, pieces: ["Part 2"], ts: 7 }),
    ]);
    expect(s.local.a?.chat).toEqual([
      { kind: "piece-landed", worktreeId: "g", repoName: "r2", title: "Bump the pin", url: "https://x/1", ts: 3 },
      {
        kind: "piece-landed",
        worktreeId: "g",
        repoName: "r2",
        title: "Bump the pin",
        url: "https://x/1",
        subjects,
        same: true,
        again: true,
        ts: 4,
      },
      {
        kind: "piece-landed",
        worktreeId: "g",
        repoName: "r2",
        title: "Bump the pin",
        url: "https://x/1",
        same: true,
        sent: true,
        ts: 5,
      },
      {
        kind: "piece-landed",
        worktreeId: "g",
        repoName: "r2",
        title: "Bump the pin",
        url: "https://x/1",
        same: true,
        awaited: true,
        ts: 6,
      },
    ]);
  });

  test("a row born from a piece names its origin while it is on the rail or in the archive", () => {
    const s = run([both(guest("a", "r1"))]);
    const born = s.visible.find((w) => w.id === "g")!;
    expect(bornFrom(born, s.rows, [])).toBe("a");
    // the origin archived: the archive's title stands in for the row's
    const archived = { id: "a", title: "Branding page" } as ArchivedWorktree;
    const without = s.rows.filter((w) => w.id !== "a");
    expect(bornFrom(born, without, [archived])).toBe("Branding page");
    // gone from both, there is nothing the name would open
    expect(bornFrom(born, without, [])).toBeNull();
    // a row started from a prompt was born from nothing
    const plain = s.visible.find((w) => w.id === "a")!;
    expect(bornFrom(plain, s.rows, [archived])).toBeNull();
  });

  test("a guest is on this rail while its origin is, and leaves with it", () => {
    let s = run([both(guest())]);
    expect(s.activeRepoId).toBe("r1");
    expect(ids(s)).toEqual(expect.arrayContaining(["m1", "a", "g"]));
    expect(ids(s)).not.toContain("b");
    expect(guestOf(s.visible.find((w) => w.id === "g")!, "r1", s.rows)?.id).toBe("a");
    // on its own project's rail it is a plain row
    const own = reducer(s, { a: "activate-repo", id: "r2" });
    expect(ids(own)).toEqual(expect.arrayContaining(["m2", "b", "g"]));
    expect(guestOf(own.visible.find((w) => w.id === "g")!, "r2", own.rows)).toBeNull();
    // the origin gone, the guest goes from this rail with it
    s = reducer(s, worktrees(wt("m1", "main", undefined, "r1"), ...rows().slice(2), guest()));
    expect(ids(s)).toEqual(["m1"]);
    // an origin whose archive is still in flight takes its guest with it
    const archiving = reducer(run([both(guest())]), { a: "archive-worktrees", ids: ["a"] });
    expect(ids(archiving)).toEqual(["m1"]);
  });

  test("a guest is absent from a third project's rail, and a piece from a row not here is no guest", () => {
    let s = run([helloIn([repo("r1"), repo("r2"), repo("r3")], ...rows(), wt("m3", "main", undefined, "r3"), guest())]);
    s = reducer(s, { a: "activate-repo", id: "r3" });
    expect(ids(s)).toEqual(["m3"]);
    // a row whose origin names this rail but is of some other project is not this rail's either
    const stray = run([both(guest("b", "r1"))]);
    expect(ids(stray)).not.toContain("g");
  });

  test("choosing a guest keeps the rail, and remembers the guest as its own project's landing", () => {
    let s = run([both(guest()), { a: "activate", id: "a" }]);
    s = reducer(s, { a: "activate", id: "g" });
    expect(s.activeId).toBe("g");
    expect(s.activeRepoId).toBe("r1");
    expect(s.lastActive.r1).toBe("a");
    expect(s.lastActive.r2).toBe("g");
    // the other project opens on it, and coming back lands where this rail was left
    s = reducer(s, { a: "activate-repo", id: "r2" });
    expect(s.activeId).toBe("g");
    expect(s.activeRepoId).toBe("r2");
    s = reducer(s, { a: "activate-repo", id: "r1" });
    expect(s.activeId).toBe("a");
    // the chat is centred by the worktree's project, not the rail's
    const pageless2 = helloIn([repo("r1"), pageless("r2")], ...rows(), guest());
    const onGuest = run([pageless2, { a: "activate", id: "g" }]);
    expect(onGuest.activeRepoId).toBe("r1");
    expect(isChatCentred(onGuest)).toBe(true);
    expect(isChatCentred(reducer(onGuest, { a: "activate", id: "a" }))).toBe(false);
  });

  test("with the origin gone the selection on a guest falls back inside the rail's project", () => {
    const s = run([both(guest()), { a: "activate", id: "a" }, { a: "activate", id: "g" }]);
    // the origin removed: the frame keeps the guest, which is still listed, and the rail lands
    const gone = reducer(s, worktrees(wt("m1", "main", undefined, "r1"), ...rows().slice(2), guest()));
    expect(gone.activeRepoId).toBe("r1");
    expect(gone.activeId).toBe("m1");
    // the origin archived from this tab, its row off screen before the daemon answers
    const archived = reducer(s, { a: "archive-worktrees", ids: ["a"] });
    expect(archived.activeRepoId).toBe("r1");
    expect(archived.activeId).toBe("m1");
  });

  test("a reload on a guest comes back to the rail it was read from", () => {
    const from = initialState({ clientId: ME, storedActive: "g", storedRepo: "r1" });
    const s = run([both(guest())], from);
    expect(s.activeId).toBe("g");
    expect(s.activeRepoId).toBe("r1");
    // stored on the guest's own rail, it comes back there
    const own = run([both(guest())], initialState({ clientId: ME, storedActive: "g", storedRepo: "r2" }));
    expect(own.activeRepoId).toBe("r2");
  });

  // r2's row `b` needs someone: its agent stopped on a question, or a turn finished there and
  // nobody looked. It is listed on r1's rail while it does, the way a guest is, and no longer
  const waiting = (): WorktreeStatus => ({ ...wt("b", "worktree", undefined, "r2"), agent: "waiting" });
  const unseen = (): WorktreeStatus => ({ ...wt("b", "worktree", undefined, "r2"), unseen: true });
  const withB = (b: WorktreeStatus) => [
    wt("m1", "main", undefined, "r1"),
    wt("a", "worktree", undefined, "r1"),
    wt("m2", "main", undefined, "r2"),
    b,
  ];

  test("a row owed from another project is on this rail while it is owed", () => {
    expect(ids(run([helloIn([repo("r1"), repo("r2")], ...withB(waiting()))]))).toContain("b");
    expect(ids(run([helloIn([repo("r1"), repo("r2")], ...withB(unseen()))]))).toContain("b");
    expect(owedElsewhere(waiting() as OwnedWorktree, "r1")).toBe(true);
    // a row still working owes nothing; an idle one that has been looked at is nobody's business here
    const working: WorktreeStatus = { ...wt("b", "worktree", undefined, "r2"), agent: "working" };
    expect(ids(run([helloIn([repo("r1"), repo("r2")], ...withB(working))]))).not.toContain("b");
    expect(ids(run([both()]))).not.toContain("b");
    // on its own rail it is a plain row, owed to no one
    expect(owedElsewhere(waiting() as OwnedWorktree, "r2")).toBe(false);
    // answered while nobody here was reading it, it leaves at once
    let s = run([helloIn([repo("r1"), repo("r2")], ...withB(waiting()))]);
    s = reducer(s, worktrees(...withB(wt("b", "worktree", undefined, "r2"))));
    expect(ids(s)).not.toContain("b");
    expect(s.lent).toBeNull();
  });

  test("choosing an owed row lends it to this rail until the next choice", () => {
    let s = run([helloIn([repo("r1"), repo("r2")], ...withB(waiting())), { a: "activate", id: "b" }]);
    expect(s.activeId).toBe("b");
    expect(s.activeRepoId).toBe("r1");
    expect(s.lent).toBe("b");
    // the look answers it: the row stays listed and selected rather than leaving under the reader
    s = reducer(s, worktrees(...withB(wt("b", "worktree", undefined, "r2"))));
    expect(s.activeId).toBe("b");
    expect(s.activeRepoId).toBe("r1");
    expect(ids(s)).toContain("b");
    // the next choice ends the loan, and the row is gone from this rail
    s = reducer(s, { a: "activate", id: "a" });
    expect(s.lent).toBeNull();
    expect(ids(s)).not.toContain("b");
    // its own project still lists it, and switching there starts with no loan
    s = reducer(s, { a: "activate-repo", id: "r2" });
    expect(ids(s)).toContain("b");
    expect(s.lent).toBeNull();
  });

  test("a guest that is also owed is one row, and its origin going still takes it", () => {
    const owedGuest = { ...guest(), agent: "waiting" as const };
    let s = run([both(owedGuest)]);
    expect(ids(s).filter((id) => id === "g")).toHaveLength(1);
    // the guest rule, not the loan, is what lists it: choosing it takes out no loan
    s = reducer(s, { a: "activate", id: "g" });
    expect(s.lent).toBeNull();
    expect(s.activeRepoId).toBe("r1");
  });

  test("a reload on an owed row read from this rail comes back here, with the loan", () => {
    const from = initialState({ clientId: ME, storedActive: "b", storedRepo: "r1" });
    const s = run([helloIn([repo("r1"), repo("r2")], ...withB(waiting()))], from);
    expect(s.activeId).toBe("b");
    expect(s.activeRepoId).toBe("r1");
    expect(s.lent).toBe("b");
    // answered while the tab was away, it is its own project's again and the reload lands there
    const answered = run([helloIn([repo("r1"), repo("r2")], ...withB(wt("b", "worktree", undefined, "r2")))], from);
    expect(answered.activeRepoId).toBe("r2");
    expect(answered.lent).toBeNull();
  });

  test("a row made from a piece never steals focus: no tab asked for it", () => {
    const s = run([both(), { a: "activate", id: "a" }]);
    const next = reducer(s, worktrees(...rows(), guest()));
    expect(next.activeId).toBe("a");
    expect(ids(next)).toContain("g");
  });
});

describe("the outbox", () => {
  const landed = { kind: "file" as const, key: "f1", upload: "u1", name: "run.jsonl", bytes: 9, text: true };
  const {
    local: _thumb,
    uploading: _flight,
    ...settledImg
  } = {
    kind: "image" as const,
    key: "i1",
    name: "a.png",
    mimeType: "image/png" as const,
    upload: "u9",
    width: 2,
    height: 1,
    bytes: 3,
    local: "blob:x",
    uploading: true,
  };
  const flying = { ...settledImg, upload: "", local: "blob:x", uploading: true };
  const chat = { t: "chat" as const, worktreeId: "a", clientId: ME };
  const outOf = (s: State) => s.outbox[0]?.id ?? "";
  const helloWith = (drafts: Record<string, string>, attachments: Record<string, AttachmentInput[]>): Action => {
    const h = hello(wt("a"));
    if (h.a !== "server" || h.msg.t !== "hello") throw new Error("not a hello");
    return server({ ...h.msg, drafts, attachments });
  };

  test("a send while a chip uploads takes the box into an outgoing box, named for this tab and the box", () => {
    let s = run([
      hello(wt("a")),
      { a: "attach", id: "a", items: [landed, flying] },
      { a: "notice", id: "a", text: "x" },
      { a: "walk", id: "a", walk: { at: 3, from: "" }, text: "look at this" },
    ]);
    s = run([{ a: "hold-send", id: "a", log: "a", text: "look at this", frame: chat }], s);
    const out = outOf(s);
    expect(outBoxOf(out)).toEqual({ clientId: ME, source: "a" });
    expect(s.outbox).toEqual([{ id: out, log: "a", kinds: ["file", "image"] }]);
    expect(s.local[out]).toMatchObject({
      draft: "look at this",
      attachments: [landed, flying],
      outgoing: { frame: chat, log: "a" },
    });
    expect(s.local.a).toMatchObject({ draft: "", attachments: [] });
    expect(s.local.a?.mark).toBeUndefined();
    expect(s.local.a?.notice).toBeUndefined();
    // the daemon has not had the message: the count that says it has holds still
    expect(s.local.a?.sent).toBeUndefined();
    expect(reducer(s, { a: "hold-send", id: "nowhere", log: "a", text: "", frame: chat })).toBe(s);
  });

  test("the upload lands in the outgoing box, and the message goes with its placeholder and count on the log", () => {
    let s = run([
      hello(wt("a")),
      { a: "attach", id: "a", items: [flying] },
      { a: "hold-send", id: "a", log: "a", text: "see", frame: chat },
    ]);
    const out = outOf(s);
    expect(readyToGo(s.outbox, s.local)).toEqual([]);
    s = run([{ a: "attached", id: out, key: "i1", item: settledImg }], s);
    expect(readyToGo(s.outbox, s.local)).toEqual([out]);
    s = run([{ a: "sent-out", id: out }], s);
    expect(s.local[out]).toBeUndefined();
    expect(s.outbox).toEqual([]);
    expect(s.local.a?.sending).toEqual({
      message: { text: "see", attachments: [toInput(settledImg)] },
      at: expect.any(Number),
    });
    expect(s.local.a?.sent).toBe(1);
    expect(reducer(s, { a: "sent-out", id: out })).toBe(s);
  });

  test("mid-turn the message joins the turn with no bubble of its own; a restore is a plain send into its row", () => {
    let s = run([
      hello({ ...wt("a"), agent: "working" }),
      { a: "attach", id: "a", items: [landed] },
      { a: "hold-send", id: "a", log: "a", text: "more", frame: chat },
    ]);
    s = run([{ a: "sent-out", id: outOf(s) }], s);
    expect(s.local.a?.sending).toBeUndefined();
    expect(s.local.a?.sent).toBe(1);
    const restore = { t: "restore-worktree" as const, archiveId: "old", clientId: ME };
    let r = run([
      hello(wt("b")),
      { a: "attach", id: "old", items: [landed] },
      { a: "hold-send", id: "old", log: "old", text: "back", frame: restore },
    ]);
    r = run([{ a: "sent-out", id: outOf(r) }], r);
    // the chips go on the row with the words, the way a plain send's do
    expect(r.local.old?.sending).toEqual({
      message: { text: "back", attachments: [toInput(landed)] },
      at: expect.any(Number),
    });
    // a take-over's the same: the daemon lists its record at once
    const adopt = { t: "adopt-worktree" as const, worktreeId: "found", clientId: ME };
    let f = run([
      hello(wt("b")),
      { a: "attach", id: "found", items: [landed] },
      { a: "hold-send", id: "found", log: "found", text: "mine now", frame: adopt },
    ]);
    f = run([{ a: "sent-out", id: outOf(f) }], f);
    expect(f.local.found?.sending).toEqual({
      message: { text: "mine now", attachments: [toInput(landed)] },
      at: expect.any(Number),
    });
  });

  test("behind a queue the message has no placeholder: its queued row keeps the send order; a landing op is no wait", () => {
    // a landing op out on the row leaves the chat going: the message is shown at the press
    let s = run([
      hello(wt("a")),
      { a: "shipping", id: "a", op: "commit" },
      { a: "attach", id: "a", items: [landed] },
      { a: "hold-send", id: "a", log: "a", text: "first", frame: chat },
    ]);
    s = run([{ a: "sent-out", id: outOf(s) }], s);
    expect(s.local.a?.sending).toEqual({
      message: { text: "first", attachments: [toInput(landed)] },
      at: expect.any(Number),
    });
    expect(s.local.a?.sent).toBe(1);
    // messages waiting already, the agent idle: this one goes behind them
    let q = run([
      hello({ ...wt("b"), queued: 1 }),
      { a: "attach", id: "b", items: [landed] },
      { a: "hold-send", id: "b", log: "b", text: "second", frame: chat },
    ]);
    q = run([{ a: "sent-out", id: outOf(q) }], q);
    expect(q.local.b?.sending).toBeUndefined();
    expect(q.local.b?.sent).toBe(1);
  });

  test("a chip lost on the way puts the message back whole: words into an empty box, chips ahead, the reason under it", () => {
    let s = run([
      hello(wt("a")),
      { a: "attach", id: "a", items: [landed, flying] },
      { a: "hold-send", id: "a", log: "a", text: "see", frame: chat },
    ]);
    const out = outOf(s);
    const since = { ...landed, key: "f2", upload: "u2", name: "since.txt" };
    s = run(
      [
        { a: "set-draft", id: "a", text: "typed since" },
        { a: "attach", id: "a", items: [since] },
      ],
      s,
    );
    s = run(
      [
        { a: "detach", id: out, key: "i1" },
        { a: "notice", id: out, text: "a.png: too big" },
      ],
      s,
    );
    expect(s.outbox).toEqual([]);
    expect(s.local.a?.draft).toBe("typed since");
    expect(s.local.a?.attachments).toEqual([landed, since]);
    expect(s.local.a?.notice).toBe("a.png: too big");
    expect(s.local[out]).toBeUndefined();
    // and a box left empty gets the words back
    let e = run([
      hello(wt("a")),
      { a: "attach", id: "a", items: [flying] },
      { a: "hold-send", id: "a", log: "a", text: "see", frame: chat },
    ]);
    e = run([{ a: "unsend", id: outOf(e) }], e);
    expect(e.local.a?.draft).toBe("see");
    expect(e.local.a?.attachments).toEqual([flying]);
  });

  test("dropped from its row, the message is gone and the box keeps what was written since", () => {
    let s = run([
      hello(wt("a")),
      { a: "attach", id: "a", items: [flying] },
      { a: "hold-send", id: "a", log: "a", text: "see", frame: chat },
      { a: "set-draft", id: "a", text: "typed since" },
    ]);
    const out = outOf(s);
    s = run([{ a: "drop-out", id: out }], s);
    expect(s.outbox).toEqual([]);
    expect(s.local.a).toMatchObject({ draft: "typed since", attachments: [] });
    expect(s.local[out]).toBeUndefined();
  });

  test("the daemon's refusal of a message sent from an outgoing box goes back into the box it left", () => {
    let s = run([
      hello(wt("a")),
      { a: "attach", id: "a", items: [landed] },
      { a: "hold-send", id: "a", log: "a", text: "see", frame: chat },
    ]);
    const out = outOf(s);
    s = run([{ a: "sent-out", id: out }], s);
    s = run([server({ t: "unsent", boxId: out, text: "see", items: [toInput(landed)], message: "no agent" })], s);
    expect(s.local.a?.sending).toBeUndefined();
    expect(s.local.a?.draft).toBe("see");
    expect(s.local.a?.attachments.map(toInput)).toEqual([toInput(landed)]);
    expect(s.local.a?.notice).toBe("no agent");
  });

  test("another tab's outgoing box is its own: never a box here, at hello or as it changes", () => {
    const theirs = outBoxId("tab-2", 1, "a");
    const item = toInput(landed);
    const s = run([helloWith({ [theirs]: "on its way", b: "mine" }, { [theirs]: [item], b: [item] })]);
    expect(s.local[theirs]).toBeUndefined();
    expect(s.local.b).toMatchObject({ draft: "mine" });
    expect(s.local.b?.attachments.map(toInput)).toEqual([item]);
    const changed = run(
      [
        server({ t: "draft", boxId: theirs, text: "changed", clientId: "tab-2" }),
        server({ t: "attachments", boxId: theirs, items: [item], clientId: "tab-2" }),
      ],
      s,
    );
    expect(changed.local[theirs]).toBeUndefined();
  });

  test("a message answering a stopped question holds in the card's box and shows on the worktree's log", () => {
    const box = "card:q1";
    let s = run([
      hello(wt("a")),
      { a: "attach", id: box, items: [flying] },
      { a: "hold-send", id: box, log: "a", text: "yes", frame: chat },
    ]);
    const out = outOf(s);
    expect(outBoxOf(out)).toEqual({ clientId: ME, source: box });
    expect(s.outbox).toEqual([{ id: out, log: "a", kinds: ["image"] }]);
    s = run(
      [
        { a: "attached", id: out, key: "i1", item: settledImg },
        { a: "sent-out", id: out },
      ],
      s,
    );
    expect(s.local.a?.sending).toEqual({
      message: { text: "yes", attachments: [toInput(settledImg)] },
      at: expect.any(Number),
    });
  });
});

describe("a list read off the plan", () => {
  const pieces = [{ id: "p1", title: "Rail", plan: "Fix.", attachments: [], fate: "worktree" as const }];
  const card: AgentEvent = {
    type: "agent-permission",
    id: "k1",
    title: "Approve Plan",
    plan: ".toyon/plans/1.md",
    choices: [{ id: "yes", name: "Yes", kind: "allow_once" }],
    ts: 1,
  };
  const late: AgentEvent = { type: "handoff-proposed", id: "l2", pieces, mode: "plan", held: true, by: "toyon", ts: 2 };

  test("held after the card went up, it is the card's and sits on the card's file", () => {
    const s = run([hello(wt("a")), agent("a", card), agent("a", late)]);
    expect(s.local.a?.chat.at(-1)).toMatchObject({
      kind: "handoff",
      id: "l2",
      by: "toyon",
      companion: "k1",
      plan: ".toyon/plans/1.md",
      state: "held",
    });
    // and the card learns its list, so it says what its yes starts
    expect(s.local.a?.chat.at(-2)).toMatchObject({ kind: "ask", id: "k1", ask: { handoff: "l2" } });
  });

  test("the card says the read is under way until a list lands, the read finds none, or the card closes", () => {
    const reading: AgentEvent = { type: "plan-read", card: "k1", ts: 2 };
    const asked = (s: State) => {
      const item = s.local.a?.chat.find((i) => i.kind === "ask" && i.id === "k1");
      return item?.kind === "ask" && item.ask.kind === "permission" ? item.ask : null;
    };
    const up = run([hello(wt("a")), agent("a", card), agent("a", reading)]);
    expect(asked(up)?.reading).toBe(true);
    const landed = reducer(up, agent("a", late));
    expect(asked(landed)).toMatchObject({ handoff: "l2" });
    expect(asked(landed)).not.toHaveProperty("reading");
    const none = reducer(up, agent("a", { type: "plan-read", card: "k1", none: true, ts: 3 }));
    expect(asked(none)).not.toHaveProperty("reading");
    expect(asked(none)).not.toHaveProperty("handoff");
    const closed = reducer(up, agent("a", { type: "agent-ask-end", id: "k1", outcome: "expired", ts: 3 }));
    expect(asked(closed)).not.toHaveProperty("reading");
    // a read for a card that is not up marks nothing
    const other = run([hello(wt("a")), agent("a", card), agent("a", { type: "plan-read", card: "k9", ts: 2 })]);
    expect(asked(other)).not.toHaveProperty("reading");
  });
});

describe("a pieces list", () => {
  const pieces = [
    { id: "p1", title: "Rail", plan: "Fix the rail.", attachments: [], fate: "worktree" as const },
    { id: "p2", title: "Notes", plan: "Add notes.", attachments: [], fate: "here" as const },
  ];
  const held: AgentEvent = { type: "handoff-proposed", id: "l1", pieces, mode: "plan", held: true, ts: 1 };
  const shown: AgentEvent = {
    type: "handoff-proposed",
    id: "l1",
    pieces,
    mode: "auto",
    plan: ".toyon/plans/2.md",
    ts: 1,
  };
  const chatOf = (s: State) => s.local.a?.chat ?? [];

  test("a held list is no card: it waits for the plan card, which names it, and the plan's yes closes it", () => {
    const s = run([hello(wt("a")), agent("a", held)]);
    expect(chatOf(s)).toEqual([
      {
        kind: "handoff",
        id: "l1",
        pieces,
        fates: { p1: "worktree", p2: "here" },
        mode: "plan",
        held: true,
        state: "held",
        outcomes: [],
        later: [],
        ts: 1,
      },
    ]);
    expect(openCard(chatOf(s))).toBeNull();
    expect(openHandoff(chatOf(s))?.id).toBe("l1");
    const card: AgentEvent = {
      type: "agent-permission",
      id: "k1",
      title: "Approve Plan",
      plan: ".toyon/plans/1.md",
      handoff: "l1",
      choices: [{ id: "yes", name: "Yes", kind: "allow_once" }],
      ts: 2,
    };
    const asked = reducer(s, agent("a", card));
    // the list learns its card and the card's file, so it sits on that plan and on no later one
    expect(chatOf(asked)[0]).toMatchObject({ kind: "handoff", companion: "k1", plan: ".toyon/plans/1.md" });
    expect(chatOf(asked)[1]).toMatchObject({
      kind: "ask",
      ask: { kind: "permission", plan: ".toyon/plans/1.md", handoff: "l1" },
    });
    const going = reducer(asked, agent("a", { type: "handoff-go", id: "l1", ts: 3 }));
    expect(chatOf(going)[0]).toMatchObject({ state: "going" });
    // each piece's word as go reaches it, read by the going row; the list's own word replaces them
    const partly = reducer(
      going,
      agent("a", {
        type: "handoff-piece",
        id: "l1",
        outcome: { pieceId: "p1", fate: "worktree", worktreeId: "g", title: "Rail" },
        ts: 3,
      }),
    );
    expect(chatOf(partly)[0]).toMatchObject({ state: "going", outcomes: [{ pieceId: "p1", worktreeId: "g" }] });
    const done = reducer(
      partly,
      agent("a", {
        type: "handoff",
        id: "l1",
        outcomes: [
          { pieceId: "p1", fate: "worktree", worktreeId: "g", title: "Rail" },
          { pieceId: "p2", fate: "here" },
        ],
        ts: 4,
      }),
    );
    expect(chatOf(done)[0]).toMatchObject({
      state: "done",
      outcomes: [
        { pieceId: "p1", worktreeId: "g" },
        { pieceId: "p2", fate: "here" },
      ],
    });
    // a done list is still what the plan draws, with its outcomes; a sent-back one is not
    expect(openHandoff(chatOf(done))?.state).toBe("done");
    const back = reducer(asked, agent("a", { type: "handoff-declined", id: "l1", ts: 3 }));
    expect(chatOf(back)[0]).toMatchObject({ state: "declined" });
    expect(openHandoff(chatOf(back))).toBeNull();
    // sent back with a page of its own, the list leaves the plan it rode beside
    const paged = reducer(asked, agent("a", { type: "handoff-declined", id: "l1", plan: ".toyon/plans/2.md", ts: 3 }));
    expect(chatOf(paged)[0]).toMatchObject({ state: "declined", plan: ".toyon/plans/2.md" });
    expect(chatOf(paged)[0]).not.toHaveProperty("companion");
  });

  test("an unheld list is Toyon's own card at once, and a held one becomes it when shown", () => {
    const s = run([hello(wt("a")), agent("a", shown)]);
    expect(chatOf(s)[0]).toMatchObject({ kind: "handoff", state: "proposed", plan: ".toyon/plans/2.md" });
    expect(openCard(chatOf(s))?.id).toBe("l1");
    const h = run([hello(wt("a")), agent("a", held)]);
    const later = reducer(h, agent("a", { type: "handoff-shown", id: "l1", ts: 2 }));
    expect(chatOf(later)[0]).toMatchObject({ state: "proposed", held: true });
    expect(openCard(chatOf(later))?.id).toBe("l1");
    // the card's note starts over when the card arrives, and goes with the go or the decline
    const noted = reducer(later, {
      a: "card-draft",
      id: "a",
      card: { id: "l1", draft: [{ selected: [], note: "n" }], current: 0 },
    });
    expect(noted.local.a?.card?.id).toBe("l1");
    expect(reducer(noted, agent("a", { type: "handoff-go", id: "l1", ts: 3 })).local.a?.card).toBeUndefined();
    expect(reducer(noted, agent("a", { type: "handoff-declined", id: "l1", ts: 3 })).local.a?.card).toBeUndefined();
  });

  test("Toyon's own card, answered, moves to where it was answered with the answer on it; a held list stays", () => {
    const reply: AgentEvent = { type: "text-delta", messageId: "m1", text: "Nothing has started yet." };
    const s = run([hello(wt("a")), agent("a", shown), agent("a", reply)]);
    expect(chatOf(s).map((i) => i.kind)).toEqual(["handoff", "assistant"]);
    const going = reducer(s, agent("a", { type: "handoff-go", id: "l1", note: "carefully", ts: 9 }));
    expect(chatOf(going).map((i) => i.kind)).toEqual(["assistant", "handoff"]);
    expect(chatOf(going)[1]).toMatchObject({ state: "going", answered: { go: true, note: "carefully" }, ts: 9 });
    // a reply still streaming when go was pressed goes on in its row, over the answer, as it
    // does over a message of the person's
    const more = reducer(going, agent("a", { type: "text-delta", messageId: "m1", text: " Ask away." }));
    expect(chatOf(more).map((i) => i.kind)).toEqual(["assistant", "handoff"]);
    expect(chatOf(more)[0]).toMatchObject({ kind: "assistant", text: "Nothing has started yet. Ask away." });
    const notNow = reducer(s, agent("a", { type: "handoff-declined", id: "l1", ts: 9 }));
    expect(chatOf(notNow)[1]).toMatchObject({ state: "declined", answered: { go: false } });
    const why = reducer(s, agent("a", { type: "handoff-declined", id: "l1", note: "merge the two", ts: 9 }));
    expect(chatOf(why)[1]).toMatchObject({ state: "declined", answered: { go: false, note: "merge the two" } });
    // Toyon closing the list is not the person's answer, and a held list's answer is its plan card's
    const failed = reducer(s, agent("a", { type: "handoff-declined", id: "l1", reason: "gone", ts: 9 }));
    expect(chatOf(failed)[0]).toMatchObject({ state: "declined", reason: "gone" });
    expect(chatOf(failed)[0]).not.toHaveProperty("answered");
    const h = run([hello(wt("a")), agent("a", held), agent("a", reply)]);
    const heldGo = reducer(h, agent("a", { type: "handoff-go", id: "l1", ts: 9 }));
    expect(chatOf(heldGo)[0]).toMatchObject({ kind: "handoff", state: "going" });
    expect(chatOf(heldGo)[0]).not.toHaveProperty("answered");
  });

  test("a fate pressed is the last word per piece, and what came later rides on the list and as a row of its own", () => {
    const s = run([
      hello(wt("a")),
      agent("a", shown),
      agent("a", { type: "handoff-fate", id: "l1", pieceId: "p1", fate: "skip", ts: 2 }),
    ]);
    expect(chatOf(s)[0]).toMatchObject({ fates: { p1: "skip", p2: "here" } });
    const again = reducer(s, agent("a", { type: "handoff-fate", id: "l1", pieceId: "p1", fate: "here", ts: 3 }));
    expect(chatOf(again)[0]).toMatchObject({ fates: { p1: "here", p2: "here" } });
    const done = run(
      [
        agent("a", { type: "handoff-go", id: "l1", ts: 4 }),
        agent("a", {
          type: "handoff",
          id: "l1",
          outcomes: [
            { pieceId: "p1", fate: "worktree", after: "toyon/x" },
            { pieceId: "p2", fate: "here" },
          ],
          ts: 5,
        }),
      ],
      s,
    );
    const made = reducer(
      done,
      agent("a", { type: "piece-made", id: "l1", pieceId: "p1", worktreeId: "g", title: "Rail", ts: 6 }),
    );
    expect(chatOf(made)[0]).toMatchObject({ later: [{ pieceId: "p1", worktreeId: "g", title: "Rail" }] });
    expect(chatOf(made)[1]).toEqual({
      kind: "piece-later",
      id: "l1",
      pieceId: "p1",
      title: "Rail",
      worktreeId: "g",
      ts: 6,
    });
    const dropped = reducer(
      done,
      agent("a", { type: "piece-dropped", id: "l1", pieceId: "p1", reason: "gone", ts: 6 }),
    );
    expect(chatOf(dropped)[1]).toEqual({
      kind: "piece-later",
      id: "l1",
      pieceId: "p1",
      title: "Rail",
      reason: "gone",
      ts: 6,
    });
  });

  test("outcomes with no list to close still leave the record", () => {
    const s = run([
      hello(wt("a")),
      agent("a", {
        type: "handoff",
        id: "l1",
        outcomes: [{ pieceId: "p1", fate: "worktree", worktreeId: "g", title: "Rail" }],
        ts: 5,
      }),
    ]);
    expect(chatOf(s)).toHaveLength(1);
    expect(chatOf(s)[0]).toMatchObject({ kind: "handoff", id: "l1", state: "done", pieces: [] });
  });
});

describe("the last-known machine", () => {
  /** what a page before this one kept: the store as a hello left it, taken as a snapshot */
  const kept = (...rows: WorktreeStatus[]) => {
    const snap = snapshotOf(run([helloIn([repo("r")], ...rows)]), 5);
    if (!snap) throw new Error("nothing kept");
    return snap;
  };
  const events = [
    { seq: 0, event: { type: "user-message", text: "hi", ts: 1 } as AgentEvent },
    { seq: 1, event: { type: "turn-start", ts: 1 } as AgentEvent },
    { seq: 2, event: { type: "tool-start", toolId: "t", name: "Bash", input: {}, ts: 1 } as AgentEvent },
  ];
  const chat = { protocol: PROTOCOL_VERSION, at: 5, events, seq: 2 };
  const fresh = initialState({ clientId: ME, storedActive: "a", storedPhoneRow: true, frame: "phone" });

  test("lays the hello in unheard, with the time it was heard, and comes back to the stored row", () => {
    const s = run([{ a: "recall", hello: kept(wt("a"), wt("b")), chats: { a: chat } }], fresh);
    expect(s.heard).toBe(false);
    expect(s.recalledAt).toBe(5);
    expect(s.rows.map((w) => w.id)).toEqual(["a", "b"]);
    expect(s.repos.map((r) => r.id)).toEqual(["r"]);
    expect(s.activeId).toBe("a");
    expect(s.screen).toBe("chat");
    expect(s.visible.map((w) => w.id)).toEqual(["a", "b"]);
  });

  test("a chat comes back with its open calls closed and nothing running", () => {
    const s = run([{ a: "recall", hello: kept(wt("a")), chats: { a: { ...chat, draft: "typed" } } }], fresh);
    const l = s.local.a;
    expect(l?.chat.map((i) => i.kind)).toEqual(["user", "tool"]);
    expect(l?.chat.every((i) => i.kind !== "tool" || i.done)).toBe(true);
    expect(l?.running).toBeUndefined();
    // dated by the newest stamp in the tail, so a wait counted from it says the truth
    expect(l?.chatAt).toBe(1);
    expect(l?.draft).toBe("typed");
  });

  test("the page's own facts stay its own: version, install, knocks, update, the new-project view", () => {
    const before = { ...fresh, version: "9", install: "bun" as const, knocks: [{ id: "k" }] as never, letIn: true };
    const s = run([{ a: "recall", hello: kept(wt("a")), chats: {} }], before);
    expect(s.version).toBe("9");
    expect(s.install).toBe("bun");
    expect(s.knocks).toEqual(before.knocks);
    expect(s.letIn).toBe(true);
    expect(s.newProject).toBeNull();
    expect(s.themes).toBe(fresh.themes);
  });

  test("goes home when the stored row has no chat kept, and skips a chat with no row", () => {
    const s = run([{ a: "recall", hello: kept(wt("a")), chats: { gone: chat } }], fresh);
    expect(s.screen).toBe("home");
    expect(s.local.gone).toBeUndefined();
  });

  test("a chat this build cannot read is dropped alone", () => {
    const bad = new Proxy({ type: "tool-start" } as Record<string, unknown>, {
      get: (t, k) => {
        if (k === "type") return t.type;
        throw new Error("unreadable");
      },
    }) as unknown as AgentEvent;
    const s = run(
      [
        {
          a: "recall",
          hello: kept(wt("a"), wt("b")),
          chats: { a: chat, b: { ...chat, events: [{ seq: 0, event: bad }] } },
        },
      ],
      fresh,
    );
    expect(s.local.a?.chat).toHaveLength(2);
    expect(s.local.b?.chat ?? []).toHaveLength(0);
  });

  test("the hello that follows clears the recall and stamps when it was heard", () => {
    const recalled = run([{ a: "recall", hello: kept(wt("a")), chats: {} }], fresh);
    const s = run([hello(wt("a"))], recalled);
    expect(s.heard).toBe(true);
    expect(s.recalledAt).toBeNull();
    expect(s.heardAt).not.toBeNull();
  });
});

describe("PR comments", () => {
  test("the daemon's answer is kept on the worktree for its page", () => {
    const comments = [{ id: "c1", author: "pat", body: "b", url: "u", at: 1, path: "a.ts", line: 2 }];
    const s = run([hello(wt("a")), server({ t: "pr-comments", worktreeId: "a", comments })]);
    expect(s.local.a?.prComments).toEqual(comments);
  });

  test("the page opens in the editor pane as no file: nothing to save, no read to wait on", () => {
    const s = run([
      hello(wt("a")),
      {
        a: "open-loose",
        v: {
          worktreeId: "a",
          name: "PR #12 comments",
          text: "",
          binary: false,
          tooLarge: false,
          source: { kind: "pr-comments" },
          seq: 1,
        },
      },
    ]);
    expect(s.editor).toMatchObject({ worktreeId: "a", loose: { source: { kind: "pr-comments" } } });
    expect(s.editor?.disk?.writable).toBe(false);
  });
});

describe("a picture the reply names", () => {
  const picture = (path: string, file = "ab12.png"): AgentEvent => ({
    type: "picture",
    path,
    file,
    mimeType: "image/png",
    bytes: 4,
  });

  test("lands on the reply whose prose names it, once, and the latest copy wins", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "text-delta", text: "before ![offer](/tmp/a.png)", messageId: "m1" }),
      agent("a", { type: "user-message", text: "and?", ts: 1 }),
      agent("a", { type: "text-delta", text: "after ![done](/tmp/b.png)", messageId: "m2" }),
      agent("a", picture("/tmp/a.png")),
      agent("a", picture("/tmp/b.png", "cd34.png")),
      agent("a", picture("/tmp/b.png", "ef56.png")),
    ]);
    const chat = s.local.a?.chat ?? [];
    expect(chat[0]).toMatchObject({ kind: "assistant", pictures: [{ path: "/tmp/a.png", file: "ab12.png" }] });
    expect(chat[2]).toMatchObject({ kind: "assistant", pictures: [{ path: "/tmp/b.png", file: "ef56.png" }] });
    expect((chat[2] as { pictures?: unknown[] }).pictures).toHaveLength(1);
  });

  test("goes to the last reply when none names the path, and nowhere with no reply", () => {
    const s = run([
      hello(wt("a")),
      agent("a", { type: "text-delta", text: "a word" }),
      agent("a", picture("/tmp/elsewhere.png")),
    ]);
    expect(s.local.a?.chat[0]).toMatchObject({ pictures: [{ path: "/tmp/elsewhere.png" }] });
    const none = run([hello(wt("a")), agent("a", picture("/tmp/a.png"))]);
    expect(none.local.a?.chat).toEqual([]);
  });

  test("reads back from a backfill the same way", () => {
    const s = run([
      hello(wt("a")),
      server({
        t: "backfill",
        worktreeId: "a",
        last: 2,
        events: [
          { seq: 1, event: { type: "text-delta", text: "see ![x](/tmp/a.png)" } },
          { seq: 2, event: picture("/tmp/a.png") },
        ],
      }),
    ]);
    expect(s.local.a?.chat[0]).toMatchObject({ kind: "assistant", pictures: [{ file: "ab12.png" }] });
  });
});

describe("a row told of from outside", () => {
  test("`toyon send` selects the row it made or reached; a row this tab does not list is left alone", () => {
    const store = createStore(run([hello(wt("main", "main"), wt("a"), wt("b"))]));
    store.dispatch({ a: "activate", id: "a" });
    openFromOutside(store, null, { t: "open-worktree", worktreeId: "b" });
    expect(store.getState().activeId).toBe("b");
    openFromOutside(store, null, { t: "open-worktree", worktreeId: "nope" });
    expect(store.getState().activeId).toBe("b");
  });
});

describe("the first message's wait", () => {
  const fresh: RepoInfo = { ...repo("r"), needsSetup: true, made: "folder" };
  const main = wt("main", "main");
  const emptyTrunk = (...rows: WorktreeStatus[]): Action =>
    server({ t: "worktrees", ids: rows.map((w) => w.id), rows, trunks: trunksOf(rows, { empty: true }), stamp: "w2" });
  const info = (over: Partial<AgentInfo> = {}): AgentInfo => ({
    id: "claude",
    name: "Claude Code",
    available: true,
    sandboxed: true,
    ...over,
  });
  const says = (a: AgentInfo): Action =>
    server({ t: "agents", agents: [a], defaultAgent: "claude", agentChosen: true });
  const missing = info({ available: false, reason: "not installed yet", install: "missing", approxMb: 460 });
  const installing = info({ available: false, reason: "installing", installing: true, approxMb: 460 });
  const signedIn = info({ models: [{ id: "f", name: "Fable" }], auth: { kind: "account", label: "Claude plan" } });
  const signedOut = info({ checkFailed: "Claude is not logged in" });
  /** an empty project on screen with its first message written and left to be sent */
  const held = (a: AgentInfo) =>
    run([
      helloIn([fresh], main),
      emptyTrunk(main),
      { a: "activate", id: "main" },
      { a: "set-draft", id: "main", text: "a recipe app" },
      { a: "auto-send-hold", id: "main" },
      says(a),
    ]);
  /** the same, sent: the row made for it is on screen */
  const sent = (a: AgentInfo) =>
    run(
      [
        { a: "auto-sent" },
        { a: "sending", id: "main", message: { text: "a recipe app" } },
        { a: "sent-box", id: "main" },
        emptyTrunk(main, wt("task", "worktree", ME)),
      ],
      held(a),
    );
  const asks: Action = agent("task", {
    type: "agent-auth-required",
    agent: "claude",
    agentName: "Claude Code",
    methods: [{ id: "claude-login", name: "Claude account", kind: "terminal" }],
    ts: 0,
  });
  const said: Action = agent("task", { type: "user-message", text: "a recipe app", ts: 0 });

  test("an agent still on its way is a download, and one that will not come says so", () => {
    expect(firstWaitStage(held(missing))).toBe("download");
    expect(firstWaitStage(held(installing))).toBe("download");
    expect(firstWaitStage(held(info({ available: false, install: { failed: "registry unreachable" } })))).toBe(
      "failed",
    );
    // a reason no download fixes is the same stage, with nothing to try again
    expect(firstWaitStage(held(info({ available: false, reason: "no build for linux riscv64" })))).toBe("failed");
    expect(firstWaitMessage(held(installing))).toBe("a recipe app");
    expect(firstWaitAgent(held(installing))?.approxMb).toBe(460);
    // the page is over the project's own box: nothing is sent, so the dock has nothing to hide
    expect(firstWaitSent(held(installing))).toBe(false);
  });

  test("an agent that is up waits for the daemon's look at it, and then the message goes", () => {
    expect(agentAnswered(info())).toBe(false);
    expect(firstWaitStage(held(info()))).toBe("starting");
    expect(firstWaitStage(held(signedIn))).toBeNull();
    // found short of a login is an answer too: the message goes, and the agent asks for one
    expect(agentAnswered(signedOut)).toBe(true);
    expect(firstWaitStage(held(signedOut))).toBeNull();
  });

  test("with nothing left to send there is no wait, whatever the agent's state", () => {
    const s = held(installing);
    expect(firstWaitStage(reducer(s, { a: "auto-send-clear" }))).toBeNull();
    // the words stay in the box they were written in
    expect(localOf(reducer(s, { a: "auto-send-clear" }), "main").draft).toBe("a recipe app");
  });

  test("a send waiting in a box is dropped when another row comes on screen", () => {
    const two = run([helloIn([fresh, repo("r2")], main, wt("m2", "main", undefined, "r2")), emptyTrunk(main)]);
    const s = run(
      [
        { a: "activate", id: "main" },
        { a: "auto-send-hold", id: "main" },
      ],
      two,
    );
    expect(s.autoSend).toBe("main");
    // the same row chosen again keeps it
    expect(reducer(s, { a: "activate", id: "main" }).autoSend).toBe("main");
    const away = reducer(s, { a: "activate-repo", id: "r2" });
    expect(away.autoSend).toBeNull();
    expect(reducer(away, { a: "activate-repo", id: "r" }).autoSend).toBeNull();
  });

  test("between the send and the row made for it, the page stays up for an agent that is not signed in", () => {
    const inFlight = (a: AgentInfo) =>
      run(
        [
          { a: "auto-sent" },
          { a: "sending", id: "main", message: { text: "a recipe app" } },
          { a: "sent-box", id: "main" },
        ],
        held(a),
      );
    expect(firstWaitStage(inFlight(signedOut))).toBe("starting");
    expect(firstWaitMessage(inFlight(signedOut))).toBe("a recipe app");
    expect(firstWaitStage(inFlight(signedIn))).toBeNull();
  });

  test("sent to an agent that is not signed in: starting, then its login, then the chat", () => {
    let s = sent(signedOut);
    expect(s.activeId).toBe("task");
    expect(firstWaitStage(s)).toBe("starting");
    expect(firstWaitSent(s)).toBe(true);
    expect(firstWaitMessage(s)).toBe("a recipe app");
    s = run([said, asks], s);
    expect(firstWaitStage(s)).toBe("signin");
    expect(firstWaitAuth(s)?.methods[0]?.id).toBe("claude-login");
    expect(firstWaitMessage(s)).toBe("a recipe app");
    // the provider's own words beside the card do not end it
    expect(firstWaitStage(run([agent("task", { type: "agent-error", message: "401", ts: 0 })], s))).toBe("signin");
    // the login went through: the chat is where the reply is read
    const through = run([agent("task", { type: "agent-auth-ok", ts: 0 })], s);
    expect(firstWaitStage(through)).toBeNull();
    expect(firstWaitAuth(through)).toBeNull();
    expect(firstWaitSent(through)).toBe(false);
  });

  test("an agent that is signed in, or at work, or failing on its own has no page over its chat", () => {
    expect(firstWaitStage(sent(signedIn))).toBeNull();
    const working = run([said, agent("task", { type: "text-delta", text: "On it." })], sent(signedOut));
    expect(firstWaitStage(working)).toBeNull();
    const broke = run(
      [said, agent("task", { type: "agent-error", message: "the adapter exited", ts: 0 })],
      sent(signedOut),
    );
    expect(firstWaitStage(broke)).toBeNull();
  });

  test("only a first project's first message waits this way", () => {
    // a second chat in the same project
    const second = run([emptyTrunk(main, wt("task", "worktree", ME), wt("other"))], sent(signedOut));
    expect(firstWaitStage(second)).toBeNull();
    // a project with something in it, or one whose setup is confirmed
    expect(firstWaitStage(run([worktrees(main, wt("task", "worktree", ME))], sent(signedOut)))).toBeNull();
    expect(firstWaitStage(run([repos(repo("r"))], sent(signedOut)))).toBeNull();
  });
});
