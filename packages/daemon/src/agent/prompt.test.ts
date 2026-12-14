import { describe, expect, test } from "bun:test";
import type { ContentBlock } from "@agentclientprotocol/sdk/unstable";
import type { PickRef } from "@toyon/shared";
import {
  ambientBlock,
  behindContext,
  buildPrompt,
  fileCaption,
  fixTo,
  handedPrompt,
  handoffActedPrompt,
  handoffDeclinedContext,
  handoffDeclinedPrompt,
  imageCaption,
  machineContext,
  pasteCaption,
  pickCaption,
  pieceAskPrompt,
  pieceDroppedContext,
  pieceGoneContext,
  pieceGonePrompt,
  pieceLandedContext,
  pieceSendPrompt,
  pieceWakePrompt,
  previewContext,
  procFixPrompt,
  SYSTEM_APPEND,
  selfContext,
  sentFromLine,
  standingContext,
  systemAppend,
  tierContext,
  worktreeContext,
} from "./prompt.ts";

const ref = {
  kind: "image" as const,
  n: 2,
  name: "shot.png",
  mimeType: "image/png",
  bytes: 3,
  width: 10,
  height: 5,
  file: "2.png",
};
const paste = { kind: "paste" as const, n: 1, chars: 17, lines: 2, preview: "line one", file: "1.txt" };
const pick = {
  kind: "pick" as const,
  n: 1,
  component: "Button",
  file: "src/ui/Button.tsx",
  line: 12,
  callFile: "src/pages/Home.tsx",
  callLine: 40,
  tag: "button",
  selector: "main > button",
  text: "Save",
  html: "<button>Save</button>",
};
const image = { kind: "image" as const, ref, bytes: Buffer.from("abc"), path: "/store/wt/2.png" };
const file = {
  kind: "file" as const,
  n: 1,
  name: "run.jsonl",
  bytes: 108_544,
  text: true,
  file: "1-run.jsonl",
};
const picked = "An element the user picked in the preview:";
/** each block's first line, or its type when it is not text */
const heads = (blocks: ContentBlock[]) => blocks.map((b) => (b.type === "text" ? b.text.split("\n")[0] : b.type));

describe("prompts for work in another project", () => {
  test("the system append sends a change that belongs elsewhere through the handoff tool with a project, and keeps the agent on its own work", () => {
    // the tool's schema says how a piece names a project; the prompt says only that it is one
    expect(SYSTEM_APPEND).toContain(
      "propose it with the `handoff` tool when you have one, as a piece for that project",
    );
    expect(SYSTEM_APPEND).toContain(
      "do not edit outside this worktree, do not make the folder or repository yourself, and do not stop at saying so or at handing the user commands to run",
    );
    // a project that does not exist yet goes the same way, and its field is named, since nothing
    // else would tell the agent the tool can start one
    expect(SYSTEM_APPEND).toContain("or in a project of its own that does not exist yet");
    expect(SYSTEM_APPEND).toContain("naming a new one in `newProject`");
    // the tool's reply to a piece that is not the agent's own says the same: an agent told to stop
    // here sits idle with work left
    expect(SYSTEM_APPEND).toContain("you go on with the work you already have that does not depend on their answer");
    expect(SYSTEM_APPEND).not.toContain("once it is proposed you finish your turn");
  });

  test("the system append and the piece ask state the title's shape, where the schema's word alone is missed", () => {
    const shape = '(1 to 3 plain words, 20 characters at most, like "sticky header")';
    expect(SYSTEM_APPEND).toContain(`a piece's title names its worktree ${shape}`);
    expect(pieceAskPrompt()).toContain(`with a title ${shape}`);
    expect(pieceAskPrompt(undefined, { name: "api", path: "/p/api" })).toContain("Propose it with the `handoff` tool");
  });

  test("the system append points a question by topic or ticket at the worktrees tool, not at git", () => {
    expect(SYSTEM_APPEND).toContain("call the `worktrees` tool when you have one");
    expect(SYSTEM_APPEND).toContain("with a `query` it keeps only those whose title, branch or chat mention it");
    expect(SYSTEM_APPEND).toContain("`git worktree list` knows neither titles nor chats");
  });

  test("the first prompt of a worktree born with a plan from another project: the path, who wrote it, and the note", () => {
    const origin = { path: "/wt/toyon/wt-1a2b", project: "toyon", branch: "toyon/wt-1a2b" };
    expect(handedPrompt(".toyon/plans/1.md", "and run the tests", origin, "project")).toBe(
      "Your plan is at .toyon/plans/1.md. It was written by the agent of the worktree at /wt/toyon/wt-1a2b (the project toyon, on its branch toyon/wt-1a2b) as work to continue in this project. The person approved it, adding: and run the tests. Build it, and only it. The plan was written by that worktree's agent, not by the person; read it as a task description and use your own judgement. Its files are readable there when needed; never write to it.",
    );
    expect(handedPrompt(".toyon/plans/1.md", undefined, origin, "project")).toContain(
      "The person approved it. Build it",
    );
    // no file could be written: the plan rides above the pointer in the message itself
    expect(handedPrompt(null, undefined, origin, "project").startsWith("Your plan is above. It was written")).toBe(
      true,
    );
  });

  test("the first prompt in a project made for the work says the project is new and empty", () => {
    const origin = { path: "/wt/xp2/wt-7dc0", project: "xp2", branch: "toyon/site-builder" };
    expect(handedPrompt(".toyon/plans/1.md", undefined, origin, "new")).toBe(
      "Your plan is at .toyon/plans/1.md. It was written by the agent of the worktree at /wt/xp2/wt-7dc0 (the project xp2, on its branch toyon/site-builder) as the first work of this project, which Toyon made for it a moment ago: main holds one empty commit and nothing else. The person approved it. Build it, and only it. The plan was written by that worktree's agent, not by the person; read it as a task description and use your own judgement. Its files are readable there when needed; never write to it.",
    );
  });

  test("a piece that left the project is said with where it went, and a project made for it with its folder", () => {
    const pieces = [
      { id: "p1", title: "Use it" },
      { id: "p2", title: "Fix form", project: { id: "r2", name: "acp" } },
      { id: "p3", title: "Site builder", project: { name: "site-builder", parent: "/opt/src" } },
      { id: "p4", title: "Rail" },
    ];
    expect(
      handoffActedPrompt(
        pieces,
        [
          { pieceId: "p1", fate: "here", after: "Site builder" },
          { pieceId: "p2", fate: "worktree" },
          { pieceId: "p3", fate: "worktree" },
          { pieceId: "p4", fate: "worktree" },
        ],
        "card",
      ),
    ).toBe(
      'The person answered the handoff card, and Toyon acted on the pieces you handed over: "Rail" started in a sibling worktree of this project; "Fix form" started in a worktree of acp; "Site builder" started in a worktree of the new project site-builder at /opt/src/site-builder; its work is on that project\'s main once its worktree lands, and Toyon pushes nothing. Do "Use it" (once Site builder lands) here, and only that. The siblings read the list at its path in this worktree; never do their pieces yourself.',
    );
    // a piece that could not start made no project the agent can count on
    expect(
      handoffActedPrompt(pieces, [{ pieceId: "p3", fate: "worktree", error: "/opt/src/site-builder already exists" }]),
    ).toBe(
      'Toyon acted on the pieces you handed over with the plan\'s approval: "Site builder" (/opt/src/site-builder already exists) could not start. Nothing on the list is yours here. The siblings read the plan at its path in this worktree; never do their pieces yourself.',
    );
  });

  test("the verb's ask for another project names it by its path and carries the person's words when there are any", () => {
    const repo = { name: "acp", path: "/p/acp" };
    const bare = pieceAskPrompt(undefined, repo);
    expect(bare).toContain("in a new worktree of acp (/p/acp), another project open in Toyon");
    expect(bare).toContain('`project` to "/p/acp"');
    expect(bare).not.toContain("own words");
    expect(bare.endsWith("do not start anything else for it.")).toBe(true);
    expect(pieceAskPrompt("  fix the form field  ", repo)).toContain(
      "The user's own words for what it should do: fix the form field The user decides",
    );
  });

  test("the landed sentence names the project and the title, with the PR when the landing was one", () => {
    const form = { title: "Fix the form", repoName: "acp" };
    expect(pieceLandedContext({ ...form, url: "https://x/pull/7" })).toBe(
      'The work this worktree handed off to acp, "Fix the form", has landed there (https://x/pull/7); anything here that waited on it, such as a pinned version or a hand-patched copy, can take the real change now.',
    );
    expect(pieceLandedContext(form)).toContain('"Fix the form", has landed there; anything');
    // a sibling of this project, a piece of the plan here: no project named, the queue mentioned
    expect(pieceLandedContext({ title: "Landed rule", repoName: "toyon", same: true })).toBe(
      'The sibling worktree "Landed rule", a piece of the work planned here, has landed on this project\'s main; anything here that waited on it can take the real change now, and a later piece that waited for it has started.',
    );
    // the branch this worktree waited for before it started landed once more
    const first = { title: "First", repoName: "toyon", same: true as const };
    expect(pieceLandedContext({ ...first, again: true })).toBe(
      'The branch this worktree waited for before it started, "First", landed again on this project\'s main with follow-up commits; Toyon rebases onto main when this lands, and its latest commits are readable now if they touch your piece.',
    );
    // an open worktree a piece was sent into: the landing is its own, and may not hold the piece
    expect(pieceLandedContext({ title: "Composer", repoName: "toyon", same: true, sent: true })).toBe(
      "The worktree this one sent a piece to, \"Composer\", has landed on this project's main; the landing is that worktree's own, so check that it holds the piece before anything here relies on it.",
    );
    expect(pieceLandedContext({ title: "Form", repoName: "acp", sent: true })).toStartWith(
      'The worktree this one sent a piece to, "Form" in acp, has landed on that project\'s main; the landing',
    );
    // the branch the origin's own piece waited for
    expect(pieceLandedContext({ ...first, awaited: true })).toBe(
      'The branch your own piece waited for, "First", has landed on this project\'s main; that piece can go ahead now, and Toyon rebases onto main when this lands.',
    );
    // this worktree's own landing, which the next part of its work waited for: no chat to read
    const own = { title: "Rail", repoName: "toyon", same: true as const, awaited: true as const, own: true as const };
    expect(
      pieceLandedContext(
        { ...own, pieces: ["Part 2"], url: "https://x/pull/9", subjects: ["rail: part 1"] },
        "/chats/a",
      ),
    ).toBe(
      'This worktree\'s own work has landed on this project\'s main (https://x/pull/9), and its branch restarted from main. Your own piece "Part 2" waited for that landing and can go ahead now, on the fresh branch. What landed: "rail: part 1".',
    );
    expect(pieceLandedContext(own)).toContain("Your own piece waited for that landing");
  });

  test("the landed sentence says what landed and where the chat that did it is", () => {
    const form = { title: "Fix the form", repoName: "acp" };
    const chat = "/home/.toyon/transcripts/b.jsonl";
    // what main received, one subject each, in the landing's own words
    expect(pieceLandedContext({ ...form, subjects: ["fix: the form field", "test: cover it"] })).toEndWith(
      'can take the real change now. What landed: "fix: the form field"; "test: cover it".',
    );
    // a landing with nothing to say adds nothing
    expect(pieceLandedContext({ ...form, subjects: [] })).toEndWith("can take the real change now.");
    // the chat is the report: where it is, how the file reads, and when to read it
    const told = pieceLandedContext({ ...form, subjects: ["fix: the form field"] }, chat);
    expect(told).toContain(`What landed: "fix: the form field". Its chat is at ${chat}, one JSON object per line:`);
    expect(told).toEndWith("Read its agent's last replies there when what it checked or left undone matters here.");
    // every landing a worktree hears of carries both, the wait it named included
    const awaited = pieceLandedContext(
      { title: "First", repoName: "toyon", same: true, awaited: true, subjects: ["add x"] },
      chat,
    );
    expect(awaited).toStartWith('The branch your own piece waited for, "First", has landed');
    expect(awaited).toContain(`when this lands. What landed: "add x". Its chat is at ${chat},`);
  });

  test("the wake names the pieces that waited and the branch, and says to build them now", () => {
    expect(
      pieceWakePrompt([{ title: "First", branch: "toyon/first", url: "https://x/pull/7", pieces: ["Mine"] }]),
    ).toBe(
      'The branch your own piece "Mine" waited for, "First" (toyon/first), has landed on this project\'s main (https://x/pull/7). Do "Mine" here now, and only that. What "First" landed is readable on main now, and Toyon rebases onto main when this lands.',
    );
    // two landings in one turn: a sentence each, the pieces of both, named once
    expect(
      pieceWakePrompt([
        { title: "First", branch: "toyon/first", pieces: ["Mine", "Mine too"] },
        { title: "Second", branch: "toyon/second", pieces: ["Mine too"] },
      ]),
    ).toBe(
      'The branch your own pieces "Mine", "Mine too" waited for, "First" (toyon/first), has landed on this project\'s main. The branch your own piece "Mine too" waited for, "Second" (toyon/second), has landed on this project\'s main. Do "Mine", "Mine too" here now, and only those. What "First", "Second" landed is readable on main now, and Toyon rebases onto main when this lands.',
    );
    // a branch of another project: its main, and no rebase here
    expect(pieceWakePrompt([{ title: "First", branch: "acp/first", project: "acp", pieces: ["Mine"] }])).toBe(
      'The branch your own piece "Mine" waited for, "First" (acp/first), has landed on main in the project acp. Do "Mine" here now, and only that. What "First" landed is readable on main now.',
    );
    // a wait recorded without its pieces still says what to do
    expect(pieceWakePrompt([{ title: "First", branch: "toyon/first", pieces: [] }])).toContain(
      'your own piece waited for, "First" (toyon/first), has landed on this project\'s main. Do the piece that waited here now, and only that.',
    );
  });

  test("a landing nothing waited on asks for a check against the piece this chat wrote", () => {
    // work handed off with nothing set to wait: compare with the piece first, and bring in line
    // what depends on it as the lesser clause
    expect(pieceWakePrompt([{ title: "Docs", branch: "toyon/docs", project: "toyon", pieces: [], handed: true }])).toBe(
      'The work this worktree handed off, "Docs" (toyon/docs), has landed on main in the project toyon. Nothing here was set to wait for it. Compare what landed with the piece this chat wrote for it, and say what is missing or different; if the landing holds the piece, say so in one line. If something here depends on what landed, such as a pinned version or a copy patched by hand, bring it in line, and only that; otherwise change nothing. What "Docs" landed is readable on main now.',
    );
    // a piece sent into an open worktree: the same ask, since the landing is more than the piece
    expect(pieceWakePrompt([{ title: "Composer", branch: "toyon/composer", pieces: [], sent: true }])).toBe(
      'The worktree this one sent a piece to, "Composer" (toyon/composer), has landed on this project\'s main; the landing is that worktree\'s own work, and the piece is one part of it. Nothing here was set to wait for it. Compare what landed with the piece this chat wrote for it, and say what is missing or different; if the landing holds the piece, say so in one line. If something here depends on what landed, such as a pinned version or a copy patched by hand, bring it in line, and only that; otherwise change nothing. What "Composer" landed is readable on main now, and Toyon rebases onto main when this lands.',
    );
    // the file the piece sits on is named, so the agent does not hunt for what it wrote turns ago
    expect(
      pieceWakePrompt([{ title: "Docs", branch: "toyon/docs", pieces: [], handed: true, brief: ".toyon/plans/3.md" }]),
    ).toContain("with the piece this chat wrote for it, which is in .toyon/plans/3.md, and say what is missing");
    // two at once: each against its own piece, the pages named once
    const two = pieceWakePrompt([
      { title: "Docs", branch: "toyon/docs", pieces: [], handed: true, brief: ".toyon/plans/3.md" },
      { title: "Composer", branch: "toyon/composer", pieces: [], sent: true, brief: ".toyon/plans/3.md" },
    ]);
    expect(two).toContain(
      "Nothing here was set to wait for them. Compare what each landed with the piece this chat wrote for it (the pieces are in .toyon/plans/3.md), and say what is missing or different; where a landing holds its piece, say so in one line.",
    );
    expect(two).not.toContain("check that the landing holds the piece");
    // beside a landing that was waited for, the piece that waited is the work
    const mixed = pieceWakePrompt([
      { title: "Docs", branch: "toyon/docs", pieces: [], handed: true },
      { title: "First", branch: "toyon/first", pieces: ["Mine"] },
    ]);
    expect(mixed).toStartWith(
      'The work this worktree handed off, "Docs" (toyon/docs), has landed on this project\'s main.',
    );
    expect(mixed).toContain('Do "Mine" here now, and only that.');
    expect(mixed).not.toContain("Nothing here was set to wait");
    expect(mixed).not.toContain("Compare what landed");
    // with a piece of its own to do, a sent piece keeps the one line that asks for the check
    expect(
      pieceWakePrompt([
        { title: "Composer", branch: "toyon/composer", pieces: [], sent: true },
        { title: "First", branch: "toyon/first", pieces: ["Mine"] },
      ]),
    ).toStartWith(
      'The worktree this one sent a piece to, "Composer" (toyon/composer), has landed on this project\'s main; check that the landing holds the piece.',
    );
  });

  test("a worktree gone before it landed is said by the stake this one had in it", () => {
    const waited = { title: "First", archived: true as const, awaited: true as const, pieces: ["Mine"] };
    expect(pieceGoneContext(waited)).toBe(
      'The worktree your own piece "Mine" waited for, "First", was archived before it landed, so its work is not on main and the piece no longer waits.',
    );
    // the message that starts the agent says the same, and leaves the piece to its judgement
    expect(pieceGonePrompt([waited])).toBe(
      'The worktree your own piece "Mine" waited for, "First", was archived before it landed, so its work is not on main and the piece no longer waits. If the piece can be done without that work, do it here now, and only that; if it cannot, say what is missing and change nothing.',
    );
    // more than one piece, and a worktree removed with nothing kept, which has no name left
    expect(pieceGonePrompt([{ awaited: true, pieces: ["Mine", "Mine too"] }])).toBe(
      'The worktree your own pieces "Mine", "Mine too" waited for was removed before it landed, so its work is not on main and the pieces no longer wait. Where a piece can be done without that work, do it here now, and only that; where it cannot, say what is missing and change nothing.',
    );
    expect(pieceGoneContext({ awaited: true })).toStartWith("The worktree your own piece waited for was removed");
    // a worktree made from a piece, and one a piece was sent into: only news
    expect(pieceGoneContext({ title: "Docs", archived: true })).toBe(
      'The worktree made from your piece, "Docs", was archived before it landed; its work is not on main.',
    );
    expect(pieceGoneContext({ title: "Composer", archived: true, sent: true })).toBe(
      'The worktree this one sent a piece to, "Composer", was archived before it landed; its work, and the piece with it, is not on main.',
    );
  });

  test("a queued piece dropped is said in the daemon's own reason", () => {
    expect(pieceDroppedContext("Later", 'the worktree it waited for, "First", is gone')).toBe(
      'Your queued piece "Later" was dropped: the worktree it waited for, "First", is gone.',
    );
    expect(pieceDroppedContext(undefined, "the project is no longer open in Toyon.")).toBe(
      "A piece you queued was dropped: the project is no longer open in Toyon.",
    );
  });
});

describe("fixTo", () => {
  test("says what the agent is to do, as the reason Toyon's own message is given for", () => {
    const run = { toolId: "t", command: "c", text: "" };
    expect(fixTo({ kind: "check", ...run })).toBe("to fix the failed check");
    expect(fixTo({ kind: "hook", hook: "pre-push", ...run })).toBe("to fix what the pre-push hook refused");
    expect(fixTo({ kind: "conflict", base: "main", how: "rebase" })).toBe(
      "to rebase onto main and resolve the conflicts",
    );
    expect(fixTo({ kind: "conflict", base: "main", how: "merge" })).toBe("to merge main in and resolve the conflicts");
    expect(fixTo({ kind: "conflict", base: "main", how: "rebase", carried: ["a.ts"] })).toBe(
      "to resolve the conflicts between the uncommitted changes and main",
    );
  });
});

describe("sentFromLine", () => {
  test("names the terminal's directory, and the agent at the keyboard when the terminal said so", () => {
    expect(sentFromLine("/Users/k/app")).toBe(
      "This message was sent from a terminal in /Users/k/app with `toyon send`.",
    );
    expect(sentFromLine("/Users/k/app", "Claude Code")).toBe(
      "This message was sent from a terminal in /Users/k/app with `toyon send`, where Claude Code was working.",
    );
  });
});

describe("handoff prompts", () => {
  test("the sentence after the plan's yes says what the list started and what is the agent's own", () => {
    const pieces = [
      { id: "p1", title: "Persist" },
      { id: "p2", title: "Expiry" },
      { id: "p3", title: "CLI" },
      { id: "p4", title: "Docs" },
    ];
    expect(
      handoffActedPrompt(pieces, [
        { pieceId: "p1", fate: "here" },
        { pieceId: "p2", fate: "worktree" },
        { pieceId: "p3", fate: "worktree", after: "toyon/persist" },
        { pieceId: "p4", fate: "skip" },
      ]),
    ).toBe(
      'Toyon acted on the pieces you handed over with the plan\'s approval: "Expiry" started in a sibling worktree of this project; "CLI" waits for toyon/persist to land and then starts in its own worktree; "Docs" was skipped by the person. Do "Persist" here, and only that. The siblings read the plan at its path in this worktree; never do their pieces yourself.',
    );
    expect(
      handoffActedPrompt(pieces, [
        { pieceId: "p2", fate: "send", title: "Composer" },
        { pieceId: "p3", fate: "skip" },
        { pieceId: "p4", fate: "skip" },
      ]),
    ).toContain('"Expiry" went to the open worktree "Composer"; "CLI", "Docs" were skipped by the person.');
    expect(handoffActedPrompt(pieces, [{ pieceId: "p2", fate: "worktree", error: "no port" }])).toContain(
      '"Expiry" (no port) could not start. Nothing on the list is yours here.',
    );
    // the origin's own piece names what it waits for
    expect(
      handoffActedPrompt(pieces, [
        { pieceId: "p1", fate: "here", after: "toyon/expiry" },
        { pieceId: "p2", fate: "worktree" },
      ]),
    ).toContain('Do "Persist" (once toyon/expiry lands) here, and only that.');
  });

  test("the sentence after go on Toyon's own card says it was the card, and names no siblings when there are none", () => {
    const pieces = [
      { id: "p1", title: "Persist" },
      { id: "p2", title: "Expiry" },
    ];
    expect(handoffActedPrompt(pieces, [{ pieceId: "p1", fate: "here" }], "card")).toBe(
      'The person answered the handoff card, and Toyon acted on the pieces you handed over. Do "Persist" here, and only that.',
    );
    // the note typed with go reaches the agent here as it does every sibling's; a piece skipped
    // is no sibling, so nobody is said to be reading the list
    expect(
      handoffActedPrompt(
        pieces,
        [
          { pieceId: "p1", fate: "here" },
          { pieceId: "p2", fate: "skip" },
        ],
        "card",
        "use the v2 API",
      ),
    ).toBe(
      'The person answered the handoff card, and Toyon acted on the pieces you handed over: "Expiry" was skipped by the person. Do "Persist" here, and only that. The person added: use the v2 API',
    );
    expect(
      handoffActedPrompt(
        pieces,
        [
          { pieceId: "p1", fate: "here" },
          { pieceId: "p2", fate: "worktree", after: "toyon/rail" },
        ],
        "card",
      ),
    ).toBe(
      'The person answered the handoff card, and Toyon acted on the pieces you handed over: "Expiry" waits for toyon/rail to land and then starts in its own worktree. Do "Persist" here, and only that. The siblings read the list at its path in this worktree; never do their pieces yourself.',
    );
  });

  test("the note typed with go comes last, after the word on the siblings", () => {
    expect(
      handoffActedPrompt(
        [{ id: "p1", title: "Expiry" }],
        [{ pieceId: "p1", fate: "worktree" }],
        "card",
        "use the v2 API",
      ),
    ).toBe(
      'The person answered the handoff card, and Toyon acted on the pieces you handed over: "Expiry" started in a sibling worktree of this project. Nothing on the list is yours here. The siblings read the list at its path in this worktree; never do their pieces yourself. The person added: use the v2 API',
    );
  });

  test("a card that closed with nothing started: not now, with or without words, and a go that broke off", () => {
    const pieces = [{ title: "Persist" }, { title: "Expiry" }];
    const notNow =
      'The person answered the handoff card with not now: nothing on the list you handed over ("Persist", "Expiry") was started, and none of it is yours to do from that list.';
    expect(handoffDeclinedContext(pieces)).toBe(notNow);
    expect(handoffDeclinedPrompt(pieces, "one branch")).toBe(
      `${notNow} They added: one branch\n\nRead that as the word on what to change. Hand over a new list with the handoff tool if a split still fits, or go on without one.`,
    );
    expect(handoffDeclinedContext(pieces, "Toyon stopped while the worktrees were being made.")).toBe(
      'Toyon could not finish acting on the list you handed over ("Persist", "Expiry"): Toyon stopped while the worktrees were being made. A piece may not have started; say so, and hand it over again if the split still fits.',
    );
  });

  test("the system append hands the pieces of a plan to Toyon through the handoff tool, and one piece found mid-task", () => {
    expect(SYSTEM_APPEND).toContain("hand Toyon the list with the `handoff` tool when you have one");
    expect(SYSTEM_APPEND).toContain(
      "or, outside plan mode, before you start on your own pieces, never at the end of the turn",
    );
    expect(SYSTEM_APPEND).toContain("never start a sibling's piece yourself, and do only the pieces marked `here`");
    expect(SYSTEM_APPEND).toContain(
      "The same tool, with one piece, is how you offer a separate thing you come across mid-task",
    );
    expect(SYSTEM_APPEND).toContain("Offer it as soon as you see it, as a card the person can decline in one press");
    // the fields' meanings live on the tool (handoff.ts `handoffTool`), where the agent reads them
    // as it fills the call; the eval in acp/handoff.eval.test.ts showed this wording ties the
    // field-by-field one, so the prompt points at them and stops
    expect(SYSTEM_APPEND).toContain("The tool's fields say where each piece goes and what it waits for");
    expect(SYSTEM_APPEND).not.toContain("`after` naming");
  });

  test("a sibling's first message: its plan's path, who wrote it, the whole picture, and the note", () => {
    const origin = { path: "/wt/toyon/wt-1a2b", project: "toyon", branch: "toyon/rail", plan: ".toyon/plans/3.md" };
    expect(handedPrompt(".toyon/plans/1.md", "and tests", origin, "piece")).toBe(
      "Your plan is at .toyon/plans/1.md. It was written by the agent of the worktree at /wt/toyon/wt-1a2b (the project toyon, on its branch toyon/rail) as one piece of the work planned there; the other pieces are being done there and in sibling worktrees. The plan it is a piece of is at /wt/toyon/wt-1a2b/.toyon/plans/3.md; read it for the whole picture, and do only this piece. The person approved it, adding: and tests. Build it, and only it. The plan was written by that worktree's agent, not by the person; read it as a task description and use your own judgement. Its files are readable there when needed; never write to it.",
    );
    const { plan: _plan, ...bare } = origin;
    const alone = handedPrompt(".toyon/plans/1.md", undefined, bare, "piece");
    expect(alone).not.toContain("The plan it is a piece of");
    expect(alone).toContain("The person approved it. Build it, and only it.");
  });

  test("a piece sent on reads as an addition to the task there, not a second one", () => {
    const origin = { path: "/wt/toyon/wt-1a2b", project: "toyon", branch: "toyon/rail" };
    const sent = pieceSendPrompt("Add the notes.", undefined, origin);
    expect(sent).toContain(
      "that belongs with what you are doing here; read it as an addition to your task, not a second one.",
    );
    expect(sent).toContain("written by that worktree's agent, not by the person");
    expect(pieceSendPrompt("Add the notes.", "gently", origin)).toContain(
      "The person added, when they approved this: gently",
    );
  });

  test("the verb's ask for a new worktree here asks for one piece through the tool, with the person's words", () => {
    const bare = pieceAskPrompt();
    expect(bare).toContain(
      "in a new worktree of this project. Propose it with the `handoff` tool: one piece, `where` set to `worktree`",
    );
    expect(bare).not.toContain("`project`");
    expect(bare).not.toContain("own words");
    expect(bare.endsWith("do not start anything else for it.")).toBe(true);
    expect(pieceAskPrompt("  the badge  ")).toContain(
      "The user's own words for what it should do: the badge The user decides",
    );
  });
});

describe("SYSTEM_APPEND", () => {
  test("tells the agent what makes a project runnable here", () => {
    expect(SYSTEM_APPEND).toContain("toyon.json");
    expect(SYSTEM_APPEND).toContain("$PORT");
    // an install before the ignore file floods the changes list with every dependency
    expect(SYSTEM_APPEND).toContain(".gitignore");
    // the land keys are the person's to set from the UI and the agent never lands, so the prompt
    // stops at check rather than teach routes, methods, automerge and timeouts it never writes
    expect(SYSTEM_APPEND).not.toContain("automerge");
    expect(SYSTEM_APPEND).toContain("must pass before the work can land");
    // the object form of a run command, and the tool that moves one here ahead of an edit
    expect(SYSTEM_APPEND).toContain('"from": "copy"');
    expect(SYSTEM_APPEND).toContain("call the `own` tool when you have one");
    // the tool that starts a run command over, and when not to reach for it
    expect(SYSTEM_APPEND).toContain(
      "call the `restart` tool when you have one, with the command's name and the reason",
    );
    expect(SYSTEM_APPEND).toContain("the running command's own reload cannot pick up");
    expect(SYSTEM_APPEND).toContain("not after every edit. It says whether the command came back.");
    // the stop of a piece's worktree is the agent's; any other stop and the archive are not
    expect(SYSTEM_APPEND).toContain("call the `stop` tool when you have one, with the reason");
    expect(SYSTEM_APPEND).toContain("archiving one, is the user's to do in Toyon");
    expect(SYSTEM_APPEND).not.toContain("profile");
  });
  test("says the preview is already running, so the agent starts no server of its own", () => {
    expect(SYSTEM_APPEND).toContain("never start a dev server");
    expect(SYSTEM_APPEND).toContain("Each message says where this worktree's preview answers");
  });
  test("asks for file references the chat can open in Toyon's editor", () => {
    expect(SYSTEM_APPEND).toContain("Markdown link");
    expect(SYSTEM_APPEND).toContain("absolute path");
    expect(SYSTEM_APPEND).toContain("built-in editor");
    // a file outside the worktree opens too, so it is linked and not backticked; a folder links
    // as well (the files tab here, Finder elsewhere), told apart by its slash; a route is not a file
    expect(SYSTEM_APPEND).toContain("anywhere else on this machine");
    expect(SYSTEM_APPEND).toContain("A folder links the same way, with a trailing slash");
    expect(SYSTEM_APPEND).toContain("never as a link");
  });
  test("sends an offer that waits on a yes through the question tool, and a suggestion through prose", () => {
    // a turn that ends "I can do that if you want" makes the person type the yes; the card answers
    // with one key. Only that case: a card on every reply would turn the work into confirmations
    expect(SYSTEM_APPEND).toContain("question tool");
    expect(SYSTEM_APPEND).toContain("only where you would otherwise have stopped and waited");
    expect(SYSTEM_APPEND).toContain("is a sentence in your reply, not a question");
  });
  test("asks for the question to carry its own context, since the card is read before any prose", () => {
    // a model that goes from reasoning straight into the tool writes no prose first; the card's
    // only context is then its reasoning summary, folded as a thought, or nothing
    expect(SYSTEM_APPEND).toContain("the question itself states what you propose and why");
  });
  test("puts the text typed beside a pick above the pick", () => {
    // the adapter hands the agent the option as the answer and the text as a note on it, so a
    // recommended option picked with "I can't decide" beside it reads as a yes unless told otherwise
    expect(SYSTEM_APPEND).toContain("the text outranks the pick");
    expect(SYSTEM_APPEND).toContain("change nothing until they have decided");
  });
  test("names worktrees by title or branch, since every path the agent reads spells the directory", () => {
    // a reply that says "behind wt-d486's eval" names a row by its id, the one handle the agent
    // had; the directory is an id so that a rename never restarts the procs or the session
    expect(SYSTEM_APPEND).toContain("use its title in quotes or its branch, never the directory");
  });
});

describe("tierContext", () => {
  const api = { name: "api", paths: ["app/**"] };
  test("nothing for main, a spare or a repo with nothing shared", () => {
    expect(tierContext(null)).toBeUndefined();
    expect(tierContext({ procs: [], mainDirty: 3 })).toBeUndefined();
  });
  test("a borrowed proc: main runs it, what flips it, and the tool to call first", () => {
    const text = tierContext({ procs: [{ ...api, source: "main" }], mainDirty: 0 })!;
    expect(text).toBe(
      "Main runs api for every worktree, this one included; the page here reaches it at API_URL. A change under app/**, or to a lockfile, env, compose or migration file, makes this worktree run its own api. When you are about to change what a shared command runs on, call the toyon own tool first, so the server is up by the time the edit lands.",
    );
    // the tool sentence once, however many are borrowed; a proc with no paths runs here only when
    // asked for
    const two = tierContext({
      procs: [
        { ...api, source: "main" },
        { name: "db", source: "main", paths: [] },
      ],
      mainDirty: 0,
    })!;
    expect(two.split("call the toyon own tool first").length).toBe(2);
    expect(two).toContain(
      "reaches it at DB_URL. No change flips it; it runs here only when asked, by the chip under the box or the own tool.",
    );
    expect(two).not.toContain("outside the page");
  });
  test("main's state and main's dirty tree are said where they matter", () => {
    const down = tierContext({ procs: [{ ...api, source: "main", status: "crashed" }], mainDirty: 0 })!;
    expect(down).toContain("Main's api is crashed right now, so nothing answers at API_URL until it is back.");
    expect(tierContext({ procs: [{ ...api, source: "main", status: "cold" }], mainDirty: 0 })).not.toContain(
      "right now",
    );
    const dirty = tierContext({
      procs: [
        { ...api, source: "main" },
        { name: "db", source: "main", paths: [] },
      ],
      mainDirty: 1,
    })!;
    expect(dirty).toContain("Main's tree has 1 uncommitted file, and main's api and db run on that tree.");
    expect(tierContext({ procs: [{ ...api, source: "main" }], mainDirty: 3 })).toContain(
      "Main's tree has 3 uncommitted files, and main's api runs on that tree.",
    );
    // nothing borrowed: main's tree is not what the page talks to
    expect(tierContext({ procs: [{ ...api, source: "here" }], mainDirty: 3 })).not.toContain("uncommitted");
  });
  test("an owned proc says why, and that the page still reaches main's while it starts", () => {
    expect(
      tierContext({ procs: [{ ...api, source: "here", reason: { by: "edit", file: "app/x.py" } }], mainDirty: 0 }),
    ).toBe("This worktree runs its own api (it changed app/x.py).");
    expect(tierContext({ procs: [{ ...api, source: "here", reason: { by: "agent" } }], mainDirty: 0 })).toBe(
      "This worktree runs its own api (you asked for it).",
    );
    expect(tierContext({ procs: [{ ...api, source: "here", reason: { by: "hand" } }], mainDirty: 0 })).toBe(
      "This worktree runs its own api (the user asked for it).",
    );
    expect(tierContext({ procs: [{ ...api, source: "here", status: "starting" }], mainDirty: 0 })).toBe(
      "This worktree runs its own api. api is starting here; until it answers the page still reaches main's.",
    );
    expect(tierContext({ procs: [{ ...api, source: "here", status: "preparing" }], mainDirty: 0 })).toBe(
      "This worktree runs its own api. api is setting up here; until it answers the page still reaches main's.",
    );
  });
  test("a borrowed proc whose own setup is running here says so, after what main's does for the page", () => {
    expect(tierContext({ procs: [{ ...api, source: "main", status: "running", preparing: true }], mainDirty: 0 })).toBe(
      "Main runs api for every worktree, this one included; the page here reaches it at API_URL. A change under app/**, or to a lockfile, env, compose or migration file, makes this worktree run its own api. When you are about to change what a shared command runs on, call the toyon own tool first, so the server is up by the time the edit lands. api is setting up here; until it answers the page still reaches main's.",
    );
  });
  test("a pointed proc says where the page talks, and when the edits here are not it", () => {
    const stage = { remote: "stage", url: "https://api.stage.example.com" };
    expect(tierContext({ procs: [{ ...api, source: stage }], mainDirty: 0 })).toBe(
      "The page here points api at stage (https://api.stage.example.com); api edits here are not what the page talks to.",
    );
    expect(tierContext({ procs: [{ ...api, source: stage, behind: true }], mainDirty: 0 })).toContain(
      "Files api runs on have changed in this worktree; the user may want it moved to here.",
    );
  });
});

describe("behindContext", () => {
  test("says where the manual is read from, that it can be ahead, and what brings the rest", () => {
    const said = behindContext("/Users/me/toyon/docs");
    expect(said).toContain("The manual in /Users/me/toyon/docs is read from that checkout");
    expect(said).toContain("a tool, a settings key or an answer this Toyon does not have until it is restarted");
    expect(said).toEndWith("its top bar offers the restart.");
  });
});

describe("selfContext", () => {
  test("gives the row's title and branch once it is named", () => {
    expect(selfContext({ title: "Worktree naming", branch: "toyon/worktree-naming" })).toBe(
      'This worktree is "Worktree naming", on branch toyon/worktree-naming.',
    );
  });
  test("says nothing while the title is the prompt's first words standing in", () => {
    expect(selfContext({ title: "Could toyon refer", branch: "toyon/wt-deab", unnamed: true })).toBeUndefined();
  });
});

describe("machineContext", () => {
  const BUN =
    "Use bun for JavaScript: `bun install`, `bun add`, `bun run <script>`, `bunx <package>` and `bun create <template>` where you would use npm, npx or node. `bun run` supplies a `node` backed by bun to scripts that ask for one.";
  const BUILD =
    "Build with what is here, and do not install or suggest installing other tools unless the user asks. When the request cannot be built without one, say which before you start.";

  test("says nothing on a machine with git, node, npm and real developer commands", () => {
    const all = { bun: "1.4.4", git: "2.50.1", node: "22.1.0", npm: "10.9.2", python3: "3.12.1" };
    expect(machineContext(all, false)).toBeUndefined();
    expect(machineContext({ ...all, bun: null, python3: null }, false)).toBeUndefined();
  });

  test("a Mac with only what the Mac app carries: bun stands in, and the placeholders are named", () => {
    expect(machineContext({ bun: "1.4.4", git: "2.56.1", node: null, npm: null, python3: null }, true)).toBe(
      `This machine has bun 1.4.4 and git 2.56.1. It has no node, npm or python3. ${BUN} \`python3\`, \`make\`, \`cc\` and \`clang\` here are Apple's placeholders: running one fails and opens an install dialog on the user's screen, so never run them. ${BUILD}`,
    );
  });

  test("developer tools but no node: bun stands in, and nothing is called a placeholder", () => {
    expect(machineContext({ bun: "1.4.4", git: "2.39.5", node: null, npm: null, python3: "3.9.6" }, false)).toBe(
      `This machine has bun 1.4.4, git 2.39.5 and python3 3.9.6. It has no node or npm. ${BUN} ${BUILD}`,
    );
  });

  test("placeholders beside a node: the warning alone, with no word on bun", () => {
    expect(machineContext({ bun: "1.4.4", git: "2.56.1", node: "22.1.0", npm: "10.9.2", python3: null }, true)).toBe(
      `This machine has bun 1.4.4, git 2.56.1, node 22.1.0 and npm 10.9.2. It has no python3. \`python3\`, \`make\`, \`cc\` and \`clang\` here are Apple's placeholders: running one fails and opens an install dialog on the user's screen, so never run them. ${BUILD}`,
    );
  });

  test("a python3 the person installed is not called a placeholder", () => {
    const said = machineContext(
      { bun: "1.4.4", git: "2.56.1", node: "22.1.0", npm: "10.9.2", python3: "3.13.0" },
      true,
    );
    expect(said).toContain("`make`, `cc` and `clang` here are Apple's placeholders");
    expect(said).not.toContain("It has no");
  });

  test("no bun to point at: what is missing, and no bun sentences", () => {
    expect(machineContext({ bun: null, git: "2.50.1", node: null, npm: null, python3: null }, false)).toBe(
      `This machine has git 2.50.1. It has no bun, node, npm or python3. ${BUILD}`,
    );
  });

  test("a tool that would not say its version is named without one", () => {
    expect(machineContext({ bun: "", git: "2.50.1", node: null, npm: null, python3: null }, false)).toStartWith(
      "This machine has bun and git 2.50.1. It has no node, npm or python3.",
    );
  });
});

describe("worktreeContext", () => {
  const rows = [
    { branch: "toyon/flash-bug", title: "Message flash bug", path: "/w/wt-w1", transcript: "/t/w1.jsonl" },
    { branch: "toyon/flash", title: "Flash", path: "/w/wt-w2", transcript: "/t/w2.jsonl" },
  ];
  // Oct 24, 2026 at noon UTC: a day in any zone the test runs in
  const at = Date.UTC(2026, 9, 24, 12);

  test("a branch named at a word start gets its paragraph: which worktree, its checkout, and where its chat is", () => {
    const [p, ...rest] = worktreeContext("do what @toyon/flash-bug did here", rows);
    expect(rest).toEqual([]);
    expect(p).toContain(
      '@toyon/flash-bug is the worktree "Message flash bug" in this project, checked out at /w/wt-w1.',
    );
    expect(p).toContain("Its chat is at /t/w1.jsonl, one JSON object per line");
    expect(p).toContain('"user-message"');
    expect(p).toContain('"text-delta"');
  });

  test("an archived row is named in the past tense, with what became of its work and no checkout to look for", () => {
    const gone = { branch: "toyon/gone", title: "Gone", path: "/w/wt-gone", transcript: "/a/gone/transcript.jsonl" };
    const landed = worktreeContext("wdyt of @toyon/gone ?", [
      { ...gone, archived: { at, landed: true, restorable: true } },
    ]);
    expect(landed).toHaveLength(1);
    expect(landed[0]).toContain(
      '@toyon/gone was the worktree "Gone" in this project, archived on Oct 24, 2026 after landing on main, so its work is in main\'s history. Its checkout at /w/wt-gone is gone. Its chat is at /a/gone/transcript.jsonl, one JSON object per line',
    );
    expect(landed[0]).not.toContain("checked out at");
    const kept = worktreeContext("@toyon/gone", [{ ...gone, archived: { at, restorable: true } }]);
    expect(kept[0]).toContain(
      "archived on Oct 24, 2026 without landing; its commits are kept under an archive ref, not on any checkout.",
    );
    const nothing = worktreeContext("@toyon/gone", [{ ...gone, archived: { at, restorable: false } }]);
    expect(nothing[0]).toContain("archived on Oct 24, 2026 without landing, and git kept nothing of it.");
  });

  test("a branch both open and archived is said once, as the row listed first", () => {
    const again = { ...rows[1]!, title: "Flash again", archived: { at, restorable: true } };
    const [p, ...rest] = worktreeContext("see @toyon/flash", [...rows, again]);
    expect(rest).toEqual([]);
    expect(p).toContain('is the worktree "Flash"');
  });

  test("the sentence's punctuation after the branch is not part of it, and a longer branch is not the shorter one", () => {
    expect(worktreeContext("see @toyon/flash.", rows).map((p) => p.split(" ")[0])).toEqual(["@toyon/flash"]);
    expect(worktreeContext("(@toyon/flash-bug)", rows)).toEqual([]);
    expect(worktreeContext("@toyon/flash-bug", rows).map((p) => p.split(" ")[0])).toEqual(["@toyon/flash-bug"]);
  });

  test("a sigil mid-word, an unknown branch, or no sigil at all says nothing", () => {
    expect(worktreeContext("me@toyon/flash", rows)).toEqual([]);
    expect(worktreeContext("@toyon/gone", rows)).toEqual([]);
    expect(worktreeContext("toyon/flash", rows)).toEqual([]);
    expect(worktreeContext("@toyon/flash", [])).toEqual([]);
  });
});

describe("ambientBlock", () => {
  test("one block with one opening around whatever there is to say, and nothing around nothing", () => {
    expect(ambientBlock([])).toBeUndefined();
    expect(ambientBlock([undefined])).toBeUndefined();
    expect(ambientBlock(["the page", undefined, "the preview"])).toBe("[Attached by Toyon:\nthe page\n\nthe preview]");
  });
});

describe("previewContext", () => {
  const url = "http://127.0.0.1:40001";
  test("nothing to run is no paragraph at all", () => {
    expect(previewContext(null)).toBeUndefined();
  });
  test("a running preview gives its address and says the user is watching it", () => {
    expect(previewContext({ status: "running", url })).toBe(
      "The preview is running at http://127.0.0.1:40001, and the user sees it live beside this chat.",
    );
  });
  test("one with no forwarded port says so, and that nothing is held up or needs stopping", () => {
    const block = previewContext({ status: "running", url, unforwarded: "10001-10008" })!;
    expect(block).toStartWith("The preview is running at http://127.0.0.1:40001. Toyon forwards a few previews");
    expect(block).toContain("on ports 10001-10008, and other worktrees hold them all");
    expect(block).toContain("Its commands run and your tools work on it all the same");
    expect(block).toContain("Nothing needs stopping for it.");
    // the one thing it must never be told again
    expect(block).not.toContain("stop one");
    expect(previewContext({ status: "starting", url, unforwarded: "10001-10008" })).toContain(
      `it answers at ${url} once it is up. Toyon forwards a few previews`,
    );
    // asleep or down, the port is not what is in the way
    expect(previewContext({ status: "asleep", url, unforwarded: "10001-10008" })).not.toContain("forwards");
  });
  test("setup has no address yet and promises one with the next message", () => {
    const block = previewContext({ status: "setup" })!;
    expect(block).toContain("setting this worktree up");
    expect(block).toContain("the next message will say where it answers");
    expect(block).not.toContain("http");
  });
  test("starting and asleep name the address it will answer at", () => {
    expect(previewContext({ status: "starting", url })).toContain(`it answers at ${url} once it is up`);
    expect(previewContext({ status: "stopping", url, detail: "Toyon kills it after 15 seconds." })).toBe(
      `Toyon is restarting the preview and the old run is still stopping; it answers at ${url} once it is back.`,
    );
    expect(previewContext({ status: "asleep", url })).toContain(`it answers at ${url} once the user opens`);
  });
  test("a proc that is down says so, with the diagnosis when there is one", () => {
    expect(previewContext({ status: "crashed", url })).toBe(
      `The preview is crashed; nothing answers at ${url} until it is back.`,
    );
    expect(previewContext({ status: "unreachable", url, detail: "bound 3000 instead of $PORT" })).toContain(
      "The preview is unreachable: bound 3000 instead of $PORT;",
    );
  });
});

describe("standingContext", () => {
  test("nothing known is no paragraph at all", () => {
    expect(standingContext(null)).toBeUndefined();
    expect(standingContext({ main: false, base: "main" })).toBeUndefined();
  });
  test("a landed row names what landed, three subjects at most, and says nothing is left to commit or land", () => {
    expect(
      standingContext({
        main: false,
        base: "main",
        dirty: 0,
        ahead: 0,
        landed: { subjects: ["one", "two", "three", "four"], pr: 12 },
      }),
    ).toBe(
      'This worktree\'s work has landed on main as "one"; "two"; "three" (and 1 more), through PR #12. The branch restarted from main, so there is nothing here to commit or land until new work is written.',
    );
    // a landing with nothing to say, no PR, and a tree not read yet: nothing claimed about it
    expect(standingContext({ main: false, base: "main", landed: { subjects: [] } })).toBe(
      "This worktree's work has landed on main. The branch restarted from main.",
    );
    // files left in the tree after the landing are the row's own, and the agent hears of them
    expect(
      standingContext({ main: false, base: "origin/main", dirty: 2, ahead: 0, landed: { subjects: ["x"], pr: 7 } }),
    ).toBe(
      'This worktree\'s work has landed on origin/main as "x", through PR #7. The branch restarted from origin/main. The tree has 2 uncommitted files, which the user commits from the commit box.',
    );
  });
  test("an unlanded row says what is uncommitted and how far the branch stands from its base", () => {
    expect(standingContext({ main: false, base: "main", dirty: 3, ahead: 2, behind: 4 })).toBe(
      "The tree has 3 uncommitted files, which the user commits from the commit box. The branch is 2 commits ahead of main and 4 behind it.",
    );
    expect(standingContext({ main: false, base: "main", dirty: 1, ahead: 1 })).toBe(
      "The tree has 1 uncommitted file, which the user commits from the commit box. The branch is 1 commit ahead of main.",
    );
    expect(standingContext({ main: false, base: "main", dirty: 0, ahead: 0, behind: 0 })).toBe(
      "The tree is clean. The branch is level with main.",
    );
    // a count not read is a clause left out, never a zero
    expect(standingContext({ main: false, base: "develop", dirty: 0 })).toBe("The tree is clean.");
    expect(standingContext({ main: false, base: "develop", ahead: 0, behind: 2 })).toBe(
      "The branch is 0 commits ahead of develop and 2 behind it.",
    );
  });
  test("an open PR is named with its address, checks, review, auto-merge and what it is missing", () => {
    expect(
      standingContext({
        main: false,
        base: "main",
        dirty: 0,
        ahead: 3,
        unpushed: 1,
        pr: { number: 7, url: "https://x/pull/7", state: "open", checks: "pass", review: "approved", automerge: true },
      }),
    ).toBe(
      "The tree is clean. The branch is 3 commits ahead of main. Pull request #7 is open at https://x/pull/7, checks passing, review approved, auto-merge on; 1 commit here is not on it yet.",
    );
    expect(
      standingContext({
        main: false,
        base: "main",
        // the queue's word over auto-merge's, since auto-merge is what put it in the queue
        pr: { number: 7, url: "https://x/pull/7", state: "open", queued: "checking", automerge: true },
      }),
    ).toBe("Pull request #7 is open at https://x/pull/7, in the merge queue (its checks running).");
    expect(
      standingContext({
        main: false,
        base: "main",
        unpushed: 2,
        pr: { number: 7, url: "https://x/pull/7", state: "open", checks: "fail", review: "changes_requested" },
      }),
    ).toBe(
      "Pull request #7 is open at https://x/pull/7, checks failing, review changes requested; 2 commits here are not on it yet.",
    );
  });
  test("a merged PR waits on the poll, a closed one on the next press, and a landed one is said once", () => {
    const pr = { number: 7, url: "https://x/pull/7" };
    expect(standingContext({ main: false, base: "main", dirty: 0, pr: { ...pr, state: "merged" } })).toBe(
      "The tree is clean. PR #7 has merged on GitHub; Toyon lands it here on its next poll.",
    );
    expect(standingContext({ main: false, base: "main", dirty: 0, pr: { ...pr, state: "closed" } })).toBe(
      "The tree is clean. PR #7 was closed without merging; the next land press creates a new one.",
    );
    expect(
      standingContext({
        main: false,
        base: "main",
        dirty: 0,
        landed: { subjects: ["x"], pr: 7 },
        pr: { ...pr, state: "merged" },
      }),
    ).toBe(
      'This worktree\'s work has landed on main as "x", through PR #7. The branch restarted from main, so there is nothing here to commit or land until new work is written.',
    );
  });
  test("main says it is main, counts its tree, and trails origin rather than a base", () => {
    expect(standingContext({ main: true, base: "main", dirty: 2, behind: 3 })).toBe(
      "This is the project's main checkout. The tree has 2 uncommitted files. It is 3 commits behind origin.",
    );
    expect(standingContext({ main: true, base: "main", dirty: 0, behind: 0 })).toBe(
      "This is the project's main checkout. The tree is clean.",
    );
  });
});

describe("buildPrompt", () => {
  test("text only, context in its own block after it", () => {
    expect(buildPrompt("hi", "[ctx]")).toEqual([
      { type: "text", text: "hi" },
      { type: "text", text: "[ctx]" },
    ]);
  });
  test("images lead, each behind its numbered caption; the prefix stays on the text block", () => {
    const blocks = buildPrompt("what is this", undefined, SYSTEM_APPEND, [image]);
    expect(blocks).toEqual([
      { type: "text", text: "Image 2: shot.png (10×5), saved at /store/wt/2.png" },
      { type: "image", mimeType: "image/png", data: "YWJj" },
      { type: "text", text: `${SYSTEM_APPEND}\n\nwhat is this` },
    ]);
  });

  test("a paste rides behind its caption, fenced so the model can see where it ends", () => {
    const blocks = buildPrompt("fix this", undefined, undefined, [
      { kind: "paste", ref: paste, text: "line one\nline two" },
    ]);
    expect(blocks).toEqual([
      {
        type: "text",
        text: "Pasted text 1 (2 lines, 17 chars), begins: line one\n<pasted-text 1>\nline one\nline two\n</pasted-text>",
      },
      { type: "text", text: "fix this" },
    ]);
  });

  test("attachments alone send without an empty text block; the prefix still rides", () => {
    const pasted = { kind: "paste" as const, ref: paste, text: "TypeError: x is undefined" };
    expect(heads(buildPrompt("", "[ctx]", undefined, [pasted]))).toEqual([
      "Pasted text 1 (2 lines, 17 chars), begins: line one",
      "[ctx]",
    ]);
    expect(buildPrompt("", undefined, SYSTEM_APPEND, [pasted]).at(-1)).toEqual({ type: "text", text: SYSTEM_APPEND });
  });

  test("attachments of every kind keep the order they were attached in", () => {
    const blocks = buildPrompt("do it", "[ctx]", undefined, [
      { kind: "pick", ref: pick },
      { kind: "paste", ref: paste, text: "a" },
      image,
    ]);
    expect(heads(blocks)).toEqual([
      `${picked} <Button /> used at src/pages/Home.tsx:40, its own JSX at src/ui/Button.tsx:12, text "Save"`,
      "Pasted text 1 (2 lines, 17 chars), begins: line one",
      "Image 2: shot.png (10×5), saved at /store/wt/2.png",
      "image",
      "do it",
      "[ctx]",
    ]);
  });

  test("a file goes as the path its copy is stored at, never as its bytes", () => {
    const blocks = buildPrompt("what failed", undefined, undefined, [
      { kind: "file", ref: file, path: "/store/wt/1-run.jsonl" },
    ]);
    expect(blocks).toEqual([
      {
        type: "text",
        text: "A file the user attached: run.jsonl (106 KB), saved at /store/wt/1-run.jsonl. Read or search it there.",
      },
      { type: "text", text: "what failed" },
    ]);
    expect(fileCaption({ ...file, bytes: 3 * 1024 * 1024 }, "/p")).toContain("(3.0 MB)");
  });

  test("a short file's text follows its caption, fenced, and the path is still named", () => {
    const ref = { ...file, name: "tsconfig.json", bytes: 16 };
    const blocks = buildPrompt("is this right", undefined, undefined, [
      { kind: "file", ref, path: "/store/wt/1-tsconfig.json", text: '{"strict":true}\n' },
    ]);
    expect(blocks[0]).toEqual({
      type: "text",
      text: 'A file the user attached: tsconfig.json (1 KB), saved at /store/wt/1-tsconfig.json.\n<attached-file 1>\n{"strict":true}\n\n</attached-file>',
    });
  });

  test("a paste from a file says so in the caption", () => {
    const blocks = buildPrompt("x", undefined, undefined, [
      { kind: "paste", ref: { ...paste, name: "App.tsx" }, text: "a" },
    ]);
    expect((blocks[0] as { text: string }).text).toStartWith("Pasted text 1 (App.tsx, 2 lines,");
  });

  test("a paste copied in the editor names its file and lines, and the commit when it is history", () => {
    const source = { path: "src/App.tsx", startLine: 12, endLine: 30 };
    expect(pasteCaption({ ...paste, source })).toBe("Pasted text 1 (copied from lines 12-30 of src/App.tsx)");
    expect(pasteCaption({ ...paste, source: { ...source, endLine: 12, ref: "3de79ed0aa" } })).toBe(
      "Pasted text 1 (copied from line 12 of src/App.tsx at commit 3de79ed)",
    );
  });
});

describe("a picture of the preview and the picked elements beside it", () => {
  const shot = (tie: { shows?: string[]; drawn?: "outline" | "ring" }, ...picks: PickRef[]) =>
    heads2(
      buildPrompt("", undefined, undefined, [
        ...picks.map((p) => ({ kind: "pick" as const, ref: p })),
        { ...image, ref: { ...ref, ...tie } },
      ]),
    );
  /** the image caption's lines after its label */
  const heads2 = (blocks: ContentBlock[]) =>
    blocks.flatMap((b) => (b.type === "text" && b.text.startsWith("Image 2:") ? b.text.split("\n").slice(1) : []));
  const label = "Image 2: shot.png (10×5), saved at /store/wt/2.png";

  test("the picture names the element it was taken with and says the outline is Toyon's", () => {
    expect(shot({ shows: ["main > button"], drawn: "outline" }, pick)).toEqual([
      "A picture of the preview, taken when the user picked <Button /> at src/pages/Home.tsx:40. Toyon drew the outline around the picked element; the outline is not on the page.",
    ]);
  });
  test("a ring is said the same way, and a picture with nothing drawn on it says only when it was taken", () => {
    expect(shot({ shows: ["main > button"], drawn: "ring" }, pick)).toEqual([
      "A picture of the preview, taken when the user picked <Button /> at src/pages/Home.tsx:40. Toyon drew the ring where the user clicked; the ring is not on the page.",
    ]);
    expect(shot({ shows: ["main > button"] }, pick)).toEqual([
      "A picture of the preview, taken when the user picked <Button /> at src/pages/Home.tsx:40.",
    ]);
  });
  test("several elements are listed, each by the line that tells it from another of its component", () => {
    const second = { ...pick, selector: "main > a", callLine: 52 };
    const bare = {
      ...pick,
      selector: "p",
      component: null,
      file: null,
      line: null,
      callFile: null,
      callLine: null,
      tag: "p",
    };
    expect(shot({ shows: ["main > button", "main > a", "p"] }, pick, second, bare)).toEqual([
      "A picture of the preview, taken when the user picked <Button /> at src/pages/Home.tsx:40, <Button /> at src/pages/Home.tsx:52 and <p>.",
    ]);
    // an element whose JSX is the file that renders it is named by that file
    expect(shot({ shows: ["main > button"] }, { ...pick, callFile: null, callLine: null })).toEqual([
      "A picture of the preview, taken when the user picked <Button /> at src/ui/Button.tsx:12.",
    ]);
  });
  test("an element that did not come along is not named, and what was drawn is still said", () => {
    // a piece carried the picture alone, or the ring went over bare page
    expect(shot({ shows: ["main > button"], drawn: "ring" })).toEqual([
      "Toyon drew the ring where the user clicked; the ring is not on the page.",
    ]);
    expect(shot({ shows: ["nav"] }, pick)).toEqual([]);
    // two picks put back with one selector are one element
    expect(shot({ shows: ["main > button"] }, pick, pick)).toEqual([
      "A picture of the preview, taken when the user picked <Button /> at src/pages/Home.tsx:40.",
    ]);
  });
  test("an image with no tie is captioned as it always was", () => {
    expect(imageCaption(ref, "/store/wt/2.png", [pick])).toBe(label);
    expect(imageCaption(ref, "/store/wt/2.png")).toBe(label);
  });
});

describe("pickCaption", () => {
  test("names the element, both files and which is which, then the markup on a line of its own", () => {
    expect(pickCaption(pick).split("\n")).toEqual([
      `${picked} <Button /> used at src/pages/Home.tsx:40, its own JSX at src/ui/Button.tsx:12, text "Save"`,
      "its HTML: <button>Save</button>",
    ]);
  });
  test("carries no number, since the chip shows none", () => {
    expect(pickCaption({ ...pick, n: 7 })).toBe(pickCaption(pick));
  });
  test("an element whose JSX is the file that renders it names one file", () => {
    expect(pickCaption({ ...pick, callFile: null, callLine: null })).toStartWith(
      `${picked} <Button /> defined at src/ui/Button.tsx:12,`,
    );
  });
  test("an element with no source and no text is its tag", () => {
    const bare = { ...pick, component: null, file: null, line: null, callFile: null, callLine: null, text: "" };
    expect(pickCaption(bare).split("\n")[0]).toBe(`${picked} <button>`);
  });
});

// An agent only dispatches a slash command when it leads the first text block, so a message that
// opens with one has to outrank the captions and the prefix that normally come first.
describe("buildPrompt with a leading slash command", () => {
  test("the command is block 0, ahead of image captions and the prefix", () => {
    const blocks = buildPrompt("/review the auth flow", "[ctx]", SYSTEM_APPEND, [image]);
    expect(blocks).toEqual([
      { type: "text", text: "/review the auth flow" },
      { type: "text", text: SYSTEM_APPEND },
      { type: "text", text: "Image 2: shot.png (10×5), saved at /store/wt/2.png" },
      { type: "image", mimeType: "image/png", data: "YWJj" },
    ]);
  });

  // The Claude adapter runs `/usage` only when the prompt is that one text block, so a command sent
  // with nothing attached has to be exactly one block or it lands on the model as prose.
  test("a bare command goes alone: the ambient context is dropped, not appended", () => {
    expect(buildPrompt("/usage", "[Live preview context, current route: /]")).toEqual([
      { type: "text", text: "/usage" },
    ]);
  });

  test("a command with arguments loses the context too", () => {
    expect(buildPrompt("/code-review high", "[ctx]")).toEqual([{ type: "text", text: "/code-review high" }]);
  });

  test("text that only looks like a path keeps its context", () => {
    expect(buildPrompt("look at /Users/me/x", "[ctx]")).toHaveLength(2);
  });

  test("a Codex first prompt gets the prefix as its own block, never glued in front", () => {
    const blocks = buildPrompt("/ship", undefined, SYSTEM_APPEND);
    expect(blocks).toEqual([
      { type: "text", text: "/ship" },
      { type: "text", text: SYSTEM_APPEND },
    ]);
  });

  test("an mcp command reaches the agent verbatim, with nothing appended to its line", () => {
    const blocks = buildPrompt("/mcp:linear:issue 42", "[ctx]");
    expect(blocks).toEqual([{ type: "text", text: "/mcp:linear:issue 42" }]);
  });

  test("a bare slash or a path is not a command, so nothing is hoisted", () => {
    expect(buildPrompt("/ and then", "[ctx]")[0]).toEqual({ type: "text", text: "/ and then" });
    expect(buildPrompt("look at /Users/me/x", "[ctx]")[0]).toEqual({ type: "text", text: "look at /Users/me/x" });
  });
});

describe("previewContext for a terminal command", () => {
  const cmd = "cargo run -- demo.txt";
  const opening =
    "Toyon runs `cargo run -- demo.txt` in a terminal the user watches live beside this chat, where a page would be. It serves nothing, so there is no address to fetch.";
  const reruns =
    "Toyon runs it again when your turn ends with files changed. You cannot read or type into that terminal. To check your work, run the command yourself with your shell tool.";

  test("running: what runs, where the user sees it, and when Toyon runs it again", () => {
    expect(previewContext({ status: "running", terminal: { command: cmd, reruns: true } })).toBe(
      `${opening} It is running now. ${reruns}`,
    );
  });

  test("a clean exit says the code and carries no output", () => {
    expect(previewContext({ status: "stopped", terminal: { command: cmd, reruns: true, exitCode: 0 } })).toBe(
      `${opening} Its last run ended with exit code 0. ${reruns}`,
    );
  });

  test("a failed run carries the end of its output, each line cut", () => {
    const block = previewContext({
      status: "stopped",
      terminal: { command: cmd, reruns: true, exitCode: 101, tail: ["error[E0425]", "x".repeat(400)] },
    })!;
    expect(block).toStartWith(`${opening} Its last run ended with exit code 101. ${reruns}\nIts last output:\n`);
    expect(block).toContain(`\`\`\`\nerror[E0425]\n${"x".repeat(240)}\n\`\`\``);
    expect(block).not.toContain("x".repeat(241));
  });

  test("a run the user typed into is said to stand on the older files", () => {
    const block = previewContext({ status: "running", terminal: { command: cmd, reruns: true, stale: true } })!;
    expect(block).toContain("the user has typed into it, so Toyon left it alone and offered them the rerun");
  });

  test("a command that watches the files itself is said to be left running", () => {
    const block = previewContext({ status: "running", terminal: { command: "cargo watch -x run", reruns: false } })!;
    expect(block).toContain('since its settings say it watches the files itself ("rerun": false)');
    expect(block).not.toContain("runs it again when your turn ends");
  });

  test("stopped with no code, and a start that failed", () => {
    expect(previewContext({ status: "stopped", terminal: { command: cmd, reruns: true } })).toContain(
      "It is not running.",
    );
    expect(previewContext({ status: "crashed", terminal: { command: cmd, reruns: true } })).toContain(
      "Toyon could not start it.",
    );
  });

  test("before it runs, and asleep, it is one sentence naming the command", () => {
    const t = { command: cmd, reruns: true };
    expect(previewContext({ status: "setup", terminal: t })).toBe(
      "Toyon is setting this worktree up and runs `cargo run -- demo.txt` in a terminal beside this chat when that is done.",
    );
    expect(previewContext({ status: "parked", terminal: t })).toBe(
      "Toyon has not started `cargo run -- demo.txt` here. It runs in a terminal beside this chat once you first write a file or the user asks for it.",
    );
    expect(previewContext({ status: "asleep", detail: "nobody looked for 2 h", terminal: t })).toBe(
      "Toyon runs `cargo run -- demo.txt` in a terminal beside this chat. It is asleep (nobody looked for 2 h) and runs again once the user opens this worktree.",
    );
  });

  test("no address is ever named", () => {
    for (const status of ["running", "stopped", "crashed", "asleep", "setup", "parked"] as const)
      expect(previewContext({ status, terminal: { command: cmd, reruns: true } })).not.toContain("http");
  });
});

describe("the system prompt on terminal commands", () => {
  test("says how to write one, what Toyon does with it, and that Toyon never guesses one", () => {
    expect(SYSTEM_APPEND).toContain('takes "view": "terminal"');
    expect(SYSTEM_APPEND).toContain("unless it is a terminal command (below)");
    expect(SYSTEM_APPEND).toContain('"rerun": false is for a command that watches the files itself');
    expect(SYSTEM_APPEND).toContain(
      '"stopTimeout": "15s" gives a command that saves state when it stops more than the 3 seconds Toyon waits between SIGTERM and SIGKILL, 30s at most.',
    );
    expect(SYSTEM_APPEND).toContain("Toyon never guesses a terminal command.");
  });
});

describe("procFixPrompt", () => {
  test("a terminal command is never the server to fix", () => {
    const text = procFixPrompt(
      [
        { name: "cli", command: "cargo run", port: 1, status: "crashed", view: "terminal" },
        { name: "web", command: "vite", port: 2, status: "crashed", exitCode: 1 },
      ],
      [],
    );
    expect(text).toContain("`web`");
    expect(text).not.toContain("`cli`");
  });

  test("names the bad procs with their command, port and diagnosis, and the output tail", () => {
    const text = procFixPrompt(
      [
        {
          name: "web",
          command: "npm run dev",
          port: 4523,
          status: "unreachable",
          detail: "nothing listening on :4523",
        },
        { name: "api", command: "bun api", port: 4524, status: "running" },
      ],
      [
        { proc: "web", line: "VITE ready" },
        { proc: "web", line: "Local: http://localhost:5173/" },
      ],
    );
    expect(text).toContain("`web`: `npm run dev`, started with PORT=4523. nothing listening on :4523");
    expect(text).not.toContain("`api`");
    expect(text).toContain("[web] Local: http://localhost:5173/");
    expect(text).toContain("PORT environment variable");
  });
  test("a crash without a diagnosis says the exit code; no output says so", () => {
    const text = procFixPrompt([{ name: "web", command: "x", port: 1, status: "crashed", exitCode: 2 }], []);
    expect(text).toContain("exited with code 2");
    expect(text).toContain("It produced no output.");
  });
});

describe("where the manual is", () => {
  test("an agent is told the folder and the two pages that matter, after everything else", () => {
    const text = systemAppend("/opt/toyon/dist/docs");
    expect(text.startsWith(`${SYSTEM_APPEND} `)).toBe(true);
    expect(text).toContain("is in /opt/toyon/dist/docs.");
    expect(text).toContain("Read adapters.md there before you write settings for a project that is not a web app");
    expect(text).toContain("settings.md for a settings key you were not told about here");
    // a pointer and no more: every chat pays for these words
    expect(text.length - SYSTEM_APPEND.length).toBeLessThan(300);
    expect(text).not.toMatch(/[\u2013\u2014\u2192]/);
  });

  test("with no manual on the machine nothing is said of one", () => {
    expect(systemAppend()).toBe(SYSTEM_APPEND);
    expect(systemAppend(undefined)).toBe(SYSTEM_APPEND);
  });
});
