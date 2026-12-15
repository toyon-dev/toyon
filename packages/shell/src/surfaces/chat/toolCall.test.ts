import { describe, expect, test } from "bun:test";
import type { ToolKind } from "@toyon/shared";
import {
  composing,
  composingOnLine,
  diffLineKind,
  diffLines,
  guardianHint,
  isGuardian,
  loadedTool,
  outputTail,
  parseToolOutput,
  peerDir,
  peerLead,
  peerMessage,
  peerTail,
  relPath,
  toolBlocks,
  toolLabel,
  unwrapShell,
} from "./toolCall.ts";

describe("outputTail", () => {
  test("a finished line puts the cursor on the next one", () => {
    expect(outputTail("100\n200\n")).toBe("line");
  });
  test("a line still being printed keeps the cursor after it", () => {
    expect(outputTail("100\n200 ..")).toBe("end");
  });
  test("a command that has printed nothing has the cursor on the panel's first line", () => {
    expect(outputTail("")).toBe("line");
  });
});

describe("parseToolOutput", () => {
  test("splits prose from a fenced block and drops the fences", () => {
    const blocks = parseToolOutput("Locate the usages\n```console\nsrc/a.ts:19: hit\n```");
    expect(blocks).toEqual([
      { code: false, diff: false, lang: "", text: "Locate the usages" },
      { code: true, diff: false, lang: "console", text: "src/a.ts:19: hit" },
    ]);
  });

  test("plain output stays one block", () => {
    expect(parseToolOutput("built in 99ms")).toEqual([{ code: false, diff: false, lang: "", text: "built in 99ms" }]);
  });

  test("an unclosed fence still ends the block", () => {
    const blocks = parseToolOutput("note\n```\nrunning…");
    expect(blocks.map((b) => b.code)).toEqual([false, true]);
  });

  test("empty output has no blocks", () => {
    expect(parseToolOutput("")).toEqual([]);
    expect(parseToolOutput("```\n```")).toEqual([]);
  });

  test("a longer fence around a file that holds a fence keeps the inner one as code", () => {
    const blocks = parseToolOutput("````\n1\t# readme\n2\t```sh\n3\tbun install\n4\t```\n````");
    expect(blocks).toEqual([
      { code: true, diff: false, lang: "", text: "1\t# readme\n2\t```sh\n3\tbun install\n4\t```" },
    ]);
  });

  test("a command's output in a longer fence is one console block, the fences it printed included", () => {
    const printed = "# readme\n```sh\nbun install\n```\n   ```\nthen run it";
    expect(parseToolOutput(`\`\`\`\`console\n${printed}\n\`\`\`\``)).toEqual([
      { code: true, diff: false, lang: "console", text: printed },
    ]);
  });

  test("marks git diffs, hunks and the daemon's own diff blocks", () => {
    expect(parseToolOutput("diff --git a/x b/x\n+one")[0]?.diff).toBe(true);
    expect(parseToolOutput("@@ -1,2 +1,3 @@\n+one")[0]?.diff).toBe(true);
    expect(parseToolOutput("--- src/a.ts\n-old\n+new")[0]?.diff).toBe(true);
    expect(parseToolOutput("```diff\n+one\n```")[0]?.diff).toBe(true);
  });

  test("output that merely starts lines with a dash is not a diff", () => {
    expect(parseToolOutput("usage:\n-v verbose\n-q quiet")[0]?.diff).toBe(false);
    expect(parseToolOutput("PLAN.md | 3 +--\n1 file changed")[0]?.diff).toBe(false);
  });
});

describe("diffLines", () => {
  test("drops the marker column and the file headers, keeping the kinds", () => {
    const block = ["--- a/src/x.ts", "@@ -1,3 +1,3 @@", " keep me", "-was", "+is"].join("\n");
    expect(diffLines(block)).toEqual([
      { kind: "hunk", text: "@@ -1,3 +1,3 @@" },
      { kind: "", text: "keep me" },
      // two lines with nothing in common: the band is the whole of what each says
      { kind: "del", text: "was", spans: [] },
      { kind: "add", text: "is", spans: [] },
    ]);
  });

  test("keeps git's own per-file header, since a block can cover several", () => {
    expect(diffLines("diff --git a/x b/x\nindex 1a2b3c4..5d6e7f8 100644\n+one")).toEqual([
      { kind: "meta", text: "diff --git a/x b/x" },
      { kind: "add", text: "one", spans: [] },
    ]);
  });

  test("a line rewritten in place marks the words that differ, not the line", () => {
    const lines = diffLines(['-  assert metrics[0]["visibility"]', '+  assert metrics[1]["visibility"]'].join("\n"));
    expect(lines.map((l) => l.spans)).toEqual([
      [
        { text: "  assert metrics[", changed: false },
        { text: "0", changed: true },
        { text: ']["visibility"]', changed: false },
      ],
      [
        { text: "  assert metrics[", changed: false },
        { text: "1", changed: true },
        { text: ']["visibility"]', changed: false },
      ],
    ]);
  });

  test("two lines with nothing in common are two whole changes, marked by the band alone", () => {
    const lines = diffLines(["-const port = 3000;", '+import { serve } from "bun";'].join("\n"));
    expect(lines.map((l) => l.spans)).toEqual([[], []]);
  });

  test("a rewrite that dropped a line lines the rest of itself back up", () => {
    const block = [
      "-.image-header img {",
      "-    height: 75px;",
      "-    filter: brightness(var(--logo-brightness));",
      "-}",
      "+.image-header img {",
      "+    height: 75px;",
      "+}",
    ].join("\n");
    const marked = diffLines(block).map((l) => l.spans?.some((s) => s.changed) ?? false);
    // only the line that went is the change; the three around it carried over
    expect(marked).toEqual([false, false, true, false, false, false, false]);
  });

  test("a file added whole is one band, not a mark on every line of it as well", () => {
    const lines = diffLines(["+const a = 1;", "+const b = 2;", "+"].join("\n"));
    expect(lines.map((l) => l.spans)).toEqual([[], [], []]);
  });

  test("a blank line that came or went is the band alone", () => {
    expect(diffLines("+").map((l) => l.spans)).toEqual([[]]);
  });
});

describe("diffLineKind", () => {
  test("headers beat the +/- they start with", () => {
    expect(diffLineKind("+++ b/index.html")).toBe("meta");
    expect(diffLineKind("--- a/index.html")).toBe("meta");
    expect(diffLineKind("@@ -12,14 +12,6 @@")).toBe("hunk");
    expect(diffLineKind("+ added")).toBe("add");
    expect(diffLineKind("-removed")).toBe("del");
    expect(diffLineKind(" context")).toBe("");
  });

  test("the rest of git's file headers are meta too", () => {
    expect(diffLineKind("index 30a7cdc..1dbd6d8 100644")).toBe("meta");
    expect(diffLineKind("new file mode 100644")).toBe("meta");
    expect(diffLineKind("Binary files a/x and b/x differ")).toBe("meta");
    expect(diffLineKind("indexed by name")).toBe("");
  });
});

describe("toolLabel", () => {
  const wt = "/Users/k/.toyon/worktrees/cookbook/spare-0c0d";

  test("a call that names its file in ACP's locations reads as the file, not the sentence", () => {
    // Codex's read: a prose title, the path in `locations`, no `file_path`
    const call = {
      name: "",
      title: "Read file '/repo/src/app.ts'",
      toolKind: "read" as const,
      input: { locations: [{ path: "/repo/src/app.ts" }] },
    };
    expect(toolLabel(call, ["/repo"])).toEqual({
      label: "read",
      name: "",
      icon: "book",
      hint: "src/app.ts",
      command: "",
    });
    expect(toolLabel(call).hint).toBe("/repo/src/app.ts");
  });

  test("an unnamed semantic call with no file keeps its title as the row detail", () => {
    expect(toolLabel({ name: "", title: "List files in 'src'", toolKind: "read", input: { locations: [] } })).toEqual({
      label: "read",
      name: "",
      icon: "book",
      hint: "List files in 'src'",
      command: "",
    });
  });

  test("a command wrapped in its shell is the command inside, verb and all", () => {
    const call = { name: "", title: "", toolKind: "execute" as const, input: {} };
    const inner = "nl -ba utils.py | sed -n '286,375p'; git show --stat 83ac7847e";
    expect(toolLabel({ ...call, input: { command: `/bin/zsh -lc "${inner}"` } })).toEqual({
      label: "run",
      name: "",
      icon: "book",
      hint: inner,
      command: "",
    });
    expect(toolLabel({ ...call, input: { command: "/bin/zsh -lc 'git status'" } }).icon).toBe("branch");
  });

  test("a guardian review's line is its verdict, read off the report", () => {
    const report = [
      "Status: In progress",
      "Action: exec /bin/zsh -lc 'pre-commit run pytest'",
      "Status: Approved",
      "Action: exec /bin/zsh -lc 'pre-commit run pytest'",
      "Risk: medium",
      "Authorization: high",
      "Rationale: This reruns the repository's pytest pre-commit hook.",
    ].join("\n");
    expect(guardianHint(report)).toBe("approved, medium risk");
    expect(guardianHint("Status: In progress\nAction: exec ls")).toBe("reviewing");
    expect(guardianHint("")).toBe("reviewing");
    expect(guardianHint("Status: Denied")).toBe("denied");
    expect(isGuardian({ name: "", title: "Guardian Review", toolKind: "think", input: {} })).toBe(true);
    expect(isGuardian({ name: "", title: "Compact conversation", toolKind: "think", input: {} })).toBe(false);
  });

  test("an agent that sends no name gets one from the call's kind", () => {
    const call = {
      name: "grep -rn dark .",
      title: "grep -rn dark .",
      toolKind: "search" as const,
      input: { command: "grep -rn dark ." },
    };
    expect(toolLabel(call)).toEqual({
      label: "search",
      name: "",
      icon: "search",
      hint: "grep -rn dark .",
      command: "",
    });
  });

  test("the agent's description labels the row and the command moves into it", () => {
    const call = {
      name: "npm run build",
      title: "npm run build",
      toolKind: "execute" as const,
      input: { command: "npm run build", description: "Build the project" },
    };
    expect(toolLabel(call)).toEqual({
      label: "run",
      name: "",
      icon: "run",
      hint: "Build the project",
      command: "npm run build",
    });
  });

  test("a tool's name is not printed beside a glyph that says its kind, and the command is not repeated inside", () => {
    const call = { name: "Bash", title: "ls -la", toolKind: "execute" as const, input: { command: "ls -la" } };
    expect(toolLabel(call)).toEqual({ label: "run", name: "", icon: "folder", hint: "ls -la", command: "" });
    // a title the adapter wrote to stand alone stands alone
    const fetch = { name: "WebFetch", title: "Fetch https://toyon.dev", toolKind: "fetch" as const, input: {} };
    expect(toolLabel(fetch)).toMatchObject({ name: "", icon: "globe", hint: "Fetch https://toyon.dev" });
    // with nothing else on the row, the name is the row
    expect(toolLabel({ ...call, title: "Bash", input: {} })).toMatchObject({ name: "Bash", hint: "" });
  });

  test("a web search prints its query as typed, not the adapter's quoted title", () => {
    const search = {
      name: "WebSearch",
      title: 'Search ""Oxfordstraße 20-22" Bonn"',
      toolKind: "fetch" as const,
      input: { query: '"Oxfordstraße 20-22" Bonn', mode: "standard" },
    };
    expect(toolLabel(search)).toMatchObject({ name: "", icon: "globe", hint: '"Oxfordstraße 20-22" Bonn' });
    // a ToolSearch's query is the loader's syntax; the title is the daemon's sentence for it, and
    // the loader's name never prints beside it
    const loader = {
      name: "ToolSearch",
      title: "loaded WebSearch, WebFetch",
      toolKind: "other" as const,
      input: { query: "select:WebSearch,WebFetch" },
    };
    expect(toolLabel(loader)).toMatchObject({ name: "", icon: "dot", hint: "loaded WebSearch, WebFetch" });
  });

  test("a load names the tool its call is for, the first where several came at once", () => {
    const load = (query: string) => ({ name: "ToolSearch", toolKind: "other" as const, input: { query } });
    expect(loadedTool(load("select:WebFetch"))).toEqual({ name: "WebFetch", kind: "fetch" });
    // a web search opens as the fetch it lands as, so its row never swaps the lens for the globe
    expect(loadedTool(load("select:WebSearch,WebFetch"))).toEqual({ name: "WebSearch", kind: "fetch" });
    // a tool the adapter kinds for itself: the row wears the glyph its name picks, or the cube
    expect(loadedTool(load("select:Monitor"))).toEqual({ name: "Monitor" });
    expect(loadedTool(load("select:mcp__toyon__worktrees"))).toEqual({ name: "mcp__toyon__worktrees" });
    // by keywords, or before the query is in: no one tool
    expect(loadedTool(load("notebook jupyter"))).toBeNull();
    expect(loadedTool({ name: "ToolSearch", input: {} })).toBeNull();
    expect(loadedTool({ name: "WebFetch", input: { query: "select:WebFetch" } })).toBeNull();
  });

  test("the name stays where the glyph does not say the tool", () => {
    // a call with no kind is a dot
    const old = { name: "Bash", input: { command: "ls -la" } };
    expect(toolLabel(old)).toMatchObject({ name: "Bash", icon: "folder", hint: "ls -la" });
    // except a ToolSearch, whose title already says what it did
    const search = { name: "ToolSearch", title: "loading a tool", toolKind: "other" as const, input: {} };
    expect(toolLabel(search)).toMatchObject({ name: "", icon: "dot", hint: "loading a tool" });
  });

  test("falls back to the title when there is no usable input", () => {
    expect(toolLabel({ name: "Task", title: "Explore the repo", input: null })).toEqual({
      label: "tool",
      name: "Task",
      icon: "dot",
      hint: "Explore the repo",
      command: "",
    });
  });

  test("a network ask reads as the host it asked for, under a globe and nothing else", () => {
    const call = {
      name: "",
      title: "registry.npmjs.org",
      toolKind: "fetch" as const,
      input: { host: "registry.npmjs.org" },
    };
    expect(toolLabel(call)).toEqual({
      label: "fetch",
      name: "",
      icon: "globe",
      hint: "registry.npmjs.org",
      command: "",
    });
  });

  test("toyon's own rows print the glyph and the command, never their tool name", () => {
    const shell = { name: "shell", title: undefined, toolKind: "execute" as const, input: { command: "git status" } };
    expect(toolLabel(shell)).toEqual({ label: "run", name: "", icon: "branch", hint: "git status", command: "" });
    const check = {
      name: "check",
      title: undefined,
      toolKind: "execute" as const,
      input: { command: "bun run check" },
    };
    expect(toolLabel(check)).toEqual({ label: "run", name: "", icon: "run", hint: "bun run check", command: "" });
  });

  test("a title that only repeats the name leaves the row one word", () => {
    expect(toolLabel({ name: "think", title: "think", input: null })).toEqual({
      label: "tool",
      name: "think",
      icon: "dot",
      hint: "",
      command: "",
    });
  });

  test("an MCP tool's row is its server and its words, and the call's rationale once the input is in", () => {
    // the adapter titles the call with its wire name and never replaces it: as it opens, with no
    // input, the row already reads as two words under the cube
    const name = "mcp__Amplitude__search_amp_entities";
    expect(toolLabel({ name, title: name, toolKind: "other", input: {} })).toEqual({
      label: "tool",
      name: "Amplitude",
      icon: "cube",
      hint: "search amp entities",
      command: "",
    });
    // the input says what the call is for: that beats the tool's name, as Bash's description does
    const input = { queries: ["workstream"], rationale: "Locate existing workstream dashboards" };
    expect(toolLabel({ name, title: name, toolKind: "other", input })).toMatchObject({
      name: "Amplitude",
      hint: "Locate existing workstream dashboards",
    });
    // a replayed line written before the kind was sent reads the same
    expect(toolLabel({ name, input: {} })).toMatchObject({ name: "Amplitude", hint: "search amp entities" });
    // rationale is read on MCP rows alone: on a kinded tool the word could mean anything
    expect(toolLabel({ name: "Bash", toolKind: "execute", input: { command: "ls", rationale: "x" } }).hint).toBe("ls");
  });

  test("a kind no longer in ACP (an old transcript line) falls back to the generic row", () => {
    const call = {
      name: "compile main.c",
      title: "compile main.c",
      toolKind: "compile" as unknown as ToolKind,
      input: { command: "cc main.c" },
    };
    expect(toolLabel(call)).toEqual({ label: "tool", name: "", icon: "dot", hint: "cc main.c", command: "" });
  });

  test("a call whose input has not streamed yet says what is being written, not the tool's name", () => {
    // the adapter's placeholder rows: Bash before its command closes, Write before its path
    expect(composing({ name: "Terminal", title: "Terminal", toolKind: "execute", input: {} })).toBe(
      "writing the command",
    );
    expect(composing({ name: "Preparing file…", title: "Preparing file…", toolKind: "edit", input: {} })).toBe(
      "writing the change",
    );
    expect(composing({ name: "Read File", title: "Read File", toolKind: "read", input: { locations: [] } })).toBe(
      "choosing a file",
    );
    expect(composing({ name: "Grep", title: "grep", toolKind: "search", input: {} })).toBe("writing the search");
    // the input landing ends it: the row has a path to print
    expect(composing({ name: "Edit", title: "Edit x.ts", toolKind: "edit", input: { file_path: "/r/x.ts" } })).toBe("");
    // a call with nothing to write is whole on arrival, however empty its input
    expect(
      composing({ name: "Compact conversation", title: "Compact conversation", toolKind: "think", input: {} }),
    ).toBe("");
    expect(composing({ name: "tool", title: "tool", input: {} })).toBe("");
    // a spawn is a think that is written: the brief is its input, and the row waits on it
    expect(composing({ name: "Task", title: "Task", toolKind: "think", input: {}, subagent: true })).toBe(
      "writing the brief",
    );
    // the description closes first and the brief streams on for a minute: still written
    expect(
      composing({ name: "Task", title: "Task", toolKind: "think", input: { description: "Map it" }, subagent: true }),
    ).toBe("writing the brief");
    expect(
      composing({
        name: "Task",
        title: "Map it",
        toolKind: "think",
        input: { description: "Map it", prompt: "Map the daemon" },
        subagent: true,
      }),
    ).toBe("");
  });

  test("an ask is a row only while its question is written, and says so under the ask's glyph", () => {
    const ask = { name: "AskUserQuestion", title: "Asking for your input", toolKind: "other" as const, input: {} };
    expect(composing(ask)).toBe("writing the question");
    expect(toolLabel(ask)).toMatchObject({ label: "ask", name: "", icon: "chat" });
    // the question lands a beat before the card takes the row's place: no tool name beside it
    const asked = { ...ask, title: "Which one?", input: { questions: [{ question: "Which one?" }] } };
    expect(composing(asked)).toBe("");
    expect(toolLabel(asked)).toMatchObject({ name: "", icon: "chat", hint: "Which one?" });
  });

  test("a handoff says work is being split off until the list lands", () => {
    // the list is the call's one field, so nothing of it arrives before every plan is written
    const handoff = { name: "handoff", title: "handoff", input: {} };
    expect(composing(handoff)).toBe("splitting off work");
    expect(composing({ ...handoff, input: { locations: [] } })).toBe("splitting off work");
    // in plan mode the call splits nothing off: the pieces sit beside the plan until its yes
    expect(composing(handoff, true)).toBe("splitting the plan");
    expect(composing({ name: "Bash", title: "Terminal", toolKind: "execute" as const, input: {} }, true)).toBe(
      "writing the command",
    );
    // a minute of writing with nothing to take the slot: the phrase is on the line, where a
    // command's is the mark's tip because the command replaces it a beat later
    expect(composingOnLine(handoff)).toBe(true);
    expect(composingOnLine({ name: "Bash", title: "Terminal", toolKind: "execute" as const, input: {} })).toBe(false);
    // the list landing ends it: the row has titles to print
    const offered = { ...handoff, input: { pieces: [{ title: "sticky header", plan: "...", where: "worktree" }] } };
    expect(composing(offered)).toBe("");
    expect(toolLabel(offered).hint).toBe("offered sticky header");
  });

  test("a tool with no kind takes its glyph from its name, and prints the name only where the row has nothing else", () => {
    // the glyph says skill; the row says what was typed, not the adapter's "Load skill: x"
    const skill = { name: "Skill", title: "Load skill: dataviz", input: { skill: "dataviz" } };
    expect(toolLabel(skill)).toMatchObject({ name: "", icon: "slash", hint: "/dataviz" });
    const ran = { ...skill, title: "Load skill: code-review", input: { skill: "code-review", args: "high" } };
    expect(toolLabel(ran)).toMatchObject({ name: "", icon: "slash", hint: "/code-review high" });
    // no skill named yet: the adapter's title stands in, still without the name in front
    expect(toolLabel({ name: "Skill", title: "Load skill", input: {} })).toMatchObject({
      name: "",
      hint: "Load skill",
    });
    // nothing but the name to print: it prints
    const output = { name: "TaskOutput", title: "TaskOutput", toolKind: "other" as const, input: {} };
    expect(toolLabel(output)).toMatchObject({ name: "TaskOutput", icon: "terminal" });
    // named only by its title
    expect(toolLabel({ name: "", title: "Monitor", toolKind: "other" as const, input: {} }).icon).toBe("clock");
    // a name nobody listed, and one an object would have answered for, keep the dot; an MCP
    // server's tool wears the cube, unless a kind or a command's verb says more
    expect(toolLabel({ name: "mcp__x__y", input: {} }).icon).toBe("cube");
    expect(toolLabel({ name: "mcp__x__y", toolKind: "fetch", input: {} }).icon).toBe("globe");
    expect(toolLabel({ name: "mcp__x__y", input: { command: "ls" } }).icon).toBe("folder");
    expect(toolLabel({ name: "unlisted", input: {} }).icon).toBe("dot");
    expect(toolLabel({ name: "constructor", input: {} }).icon).toBe("dot");
    // Toyon's own tools arrive with the MCP prefix folded off: the handoff wears the glyph of the
    // row it becomes and the worktrees tool the rail's, never the cube; entering plan mode wears
    // the same swap as leaving it
    expect(toolLabel({ name: "handoff", title: "handoff", input: { pieces: [] } })).toMatchObject({
      name: "handoff",
      icon: "handoff",
    });
    // a handoff with pieces says it offered them, by title, the way a run reads its description:
    // the glyph says handoff, so the name goes and the sentence is the line the shine crosses
    const pieces = [
      { title: "sticky header", plan: "x", where: "worktree" },
      { title: "api route", plan: "y", where: "worktree" },
      { title: "marked dependency", plan: "z", where: "here" },
    ];
    expect(toolLabel({ name: "handoff", title: "handoff", input: { pieces } })).toMatchObject({
      name: "",
      icon: "handoff",
      hint: "offered sticky header, api route and marked dependency",
    });
    expect(toolLabel({ name: "handoff", title: "handoff", input: { pieces: pieces.slice(0, 1) } }).hint).toBe(
      "offered sticky header",
    );
    // the agent's own message to another session says who it went to and the label it wrote for
    // the row, under the glyph a sent piece's row wears; the ref on the address is the tool's, not
    // a name
    const peer = { name: "SendMessage", title: "SendMessage", toolKind: "other" as const };
    expect(
      toolLabel({ ...peer, input: { to: "worker [3fa9c1]", summary: "hold the header work", message: "Stop.\nWhy." } }),
    ).toMatchObject({ name: "", icon: "outgoing", hint: "sent to worker: hold the header work" });
    // no label: the message's first line stands in
    expect(
      toolLabel({ ...peer, input: { to: "worker", message: "Stop where you are.\nThe plan is on hold." } }).hint,
    ).toBe("sent to worker: Stop where you are.");
    // no message: the call only asks to hear when the other session is done
    expect(toolLabel({ ...peer, input: { to: "worker", notify_when_idle: true } }).hint).toBe(
      "waiting to hear from worker",
    );
    // the address streams in ahead of the message: the row says where it is going and no more
    expect(toolLabel({ ...peer, input: { to: "worker" } }).hint).toBe("sent to worker");
    // a subagent with no name is addressed by its spawn's id, which the row does not print
    expect(
      toolLabel({
        ...peer,
        input: { to: "a1cf47df67232752f", summary: "Shell fixes from the code review", message: "x" },
      }).hint,
    ).toBe("sent to a subagent: Shell fixes from the code review");
    // until the input is in, the name is all there is
    expect(toolLabel({ ...peer, input: {} })).toMatchObject({ name: "SendMessage", icon: "outgoing", hint: "" });
    // the row's line in parts, for the row that draws the address as a worktree's chip
    const sent = peerMessage({
      ...peer,
      input: { to: "wt-60d5-d0 [c11451]", summary: "keep home_cell", message: "x" },
    });
    expect(sent).toEqual({ to: "wt-60d5-d0", waiting: false, about: "keep home_cell" });
    expect(`${peerLead(sent!)} Featured media${peerTail(sent!)}`).toBe("sent to Featured media: keep home_cell");
    const heard = peerMessage({ ...peer, input: { to: "wt-60d5-d0", notify_when_idle: true } });
    expect(`${peerLead(heard!)} Featured media${peerTail(heard!)}`).toBe("waiting to hear from Featured media");
    expect(peerMessage({ ...peer, input: {} })).toBeNull();
    expect(peerMessage({ name: "Bash", input: { to: "wt-60d5-d0" } })).toBeNull();
    // the worktrees tool reads its query, and with none says what the bare call lists
    expect(toolLabel({ name: "worktrees", title: "worktrees", input: {} })).toMatchObject({
      name: "",
      icon: "worktrees",
      hint: "the open ones and the newest archived",
    });
    expect(toolLabel({ name: "worktrees", title: "worktrees", input: { query: "sticky header" } })).toMatchObject({
      name: "",
      icon: "worktrees",
      hint: "sticky header",
    });
    // the own tool starts a proc here: the run glyph, and the line names what it runs
    expect(toolLabel({ name: "own", title: "own", input: { names: ["api"] } })).toMatchObject({
      icon: "run",
      hint: "run api here",
    });
    expect(toolLabel({ name: "own", title: "own", input: {} }).hint).toBe("run it here");
    // the stop tool presses another chat's stop: the stop glyph, and the line names the worktree
    expect(
      toolLabel({ name: "stop", title: "stop", input: { worktree: "Sticky header", reason: "on hold" } }),
    ).toMatchObject({ name: "", icon: "stop", hint: "stop Sticky header" });
    expect(toolLabel({ name: "stop", title: "stop", input: {} }).hint).toBe("stop a worktree");
    // the restart tool starts a command over: the reload glyph, and the line carries the reason,
    // which this row is the only place to read
    expect(
      toolLabel({ name: "restart", title: "restart", input: { name: "web", reason: "a new system was added" } }),
    ).toMatchObject({ name: "", icon: "reload", hint: "restart web: a new system was added" });
    expect(toolLabel({ name: "restart", title: "restart", input: { name: "web" } }).hint).toBe("restart web");
    expect(toolLabel({ name: "restart", title: "restart", input: {} }).hint).toBe("restart a command");
    // the screenshot tool takes a picture of a page: the camera, and the line says whose page it
    // is a picture of, with its path read as a page and never as a file
    expect(toolLabel({ name: "screenshot", title: "screenshot", input: {} })).toMatchObject({
      name: "",
      icon: "camera",
      hint: "a picture of its page",
    });
    expect(toolLabel({ name: "screenshot", title: "screenshot", input: { full: true } }).hint).toBe(
      "a picture of its whole page",
    );
    expect(toolLabel({ name: "screenshot", title: "screenshot", input: { path: "/settings" } }, ["/"]).hint).toBe(
      "a picture of its page at /settings",
    );
    expect(toolLabel({ name: "screenshot", title: "screenshot", input: { path: "/settings", full: true } }).hint).toBe(
      "a picture of its whole page at /settings",
    );
    // a width is said: it is how the agent's page was laid out for that picture
    expect(toolLabel({ name: "screenshot", title: "screenshot", input: { width: 390 } }).hint).toBe(
      "a picture of its page, 390 wide",
    );
    expect(toolLabel({ name: "screenshot", title: "screenshot", input: { path: "/cart", width: 768 } }).hint).toBe(
      "a picture of its page at /cart, 768 wide",
    );
    // and a height, and how many elements it was asked to measure
    expect(toolLabel({ name: "screenshot", title: "screenshot", input: { height: 700 } }).hint).toBe(
      "a picture of its page, 700 tall",
    );
    expect(
      toolLabel({ name: "screenshot", title: "screenshot", input: { width: 1280, height: 700, measure: ["#a", "#b"] } })
        .hint,
    ).toBe("a picture of its page, 1280 wide, 700 tall, measuring 2 elements");
    expect(toolLabel({ name: "screenshot", title: "screenshot", input: { measure: ["#a"] } }).hint).toBe(
      "a picture of its page, measuring 1 element",
    );
    // and one of the person's own preview says so: that is the page they are looking at
    expect(toolLabel({ name: "screenshot", title: "screenshot", input: { theirs: true } }).hint).toBe(
      "a picture of your preview",
    );
    expect(toolLabel({ name: "screenshot", title: "screenshot", input: { theirs: true, full: true } }).hint).toBe(
      "a picture of the whole page in your preview",
    );
    // the show tool offers a page: the line names it, read as a page and never as a file
    expect(toolLabel({ name: "show", title: "show", input: { path: "/orders?tab=open" } }, ["/"])).toMatchObject({
      name: "",
      icon: "external",
      hint: "show /orders?tab=open",
    });
    expect(toolLabel({ name: "show", title: "show", input: {} }).hint).toBe("show a page");
    // the press tool acts on a page: the pointer, and the line says what it was asked to
    // press, with a selector read as a selector and never as a file
    expect(toolLabel({ name: "press", title: "press", input: { do: "click", on: "#save" } })).toMatchObject({
      name: "",
      icon: "press",
      hint: "press #save",
    });
    expect(toolLabel({ name: "press", title: "press", input: { do: "type", text: "Ada", on: "#name" } }).hint).toBe(
      'type "Ada" into #name',
    );
    expect(toolLabel({ name: "press", title: "press", input: { do: "key", key: "Enter" } }).hint).toBe("press Enter");
    expect(toolLabel({ name: "press", title: "press", input: { do: "drag", on: "#knob", to: [500, 600] } }).hint).toBe(
      "drag #knob to 500, 600",
    );
    expect(toolLabel({ name: "EnterPlanMode", title: "EnterPlanMode", input: {} }).icon).toBe("swap");
  });

  test("the glyph follows the command's verb where the kind only says `run`", () => {
    const call = {
      name: "Bash",
      title: "grep -rn dark .",
      toolKind: "execute" as const,
      input: { command: "grep -rn dark ." },
    };
    expect(toolLabel(call).icon).toBe("search");
    expect(toolLabel({ ...call, input: { command: "/usr/bin/git commit -m x" } }).icon).toBe("branch");
    expect(toolLabel({ ...call, input: { command: "rm -rf dist" } }).icon).toBe("trash");
    // sed prints unless it is told to write the file in place
    expect(toolLabel({ ...call, input: { command: "sed -n 250,275p a.ts; sed -n 1,9p b.ts" } }).icon).toBe("book");
    expect(toolLabel({ ...call, input: { command: "sed -E 's/a/b/' a.ts" } }).icon).toBe("book");
    for (const flag of ["-i ''", "-i.bak", "-ni", "-I ''", "--in-place"])
      expect(toolLabel({ ...call, input: { command: `sed ${flag} 's/a/b/' a.ts` } }).icon).toBe("run");
    expect(toolLabel({ ...call, input: { command: "sed -n 1,9p a.ts; sed -i 's/a/b/' b.ts" } }).icon).toBe("run");
    // another command's -i is not sed's
    const mixed = 'sed -n 30,60p a.md; echo ----; grep -n -i "cookie" b.md | head -80';
    expect(toolLabel({ ...call, input: { command: mixed } }).icon).toBe("book");
    // a leading cd only says where: the verb is the command after it
    expect(toolLabel({ ...call, input: { command: "cd packages/shell && grep -rn dark ." } }).icon).toBe("search");
    expect(toolLabel({ ...call, input: { command: 'cd "my dir"; sed -n 1,9p a.ts' } }).icon).toBe("book");
    expect(toolLabel({ ...call, input: { command: "cd packages/shell && bun test" } }).icon).toBe("run");
    expect(toolLabel({ ...call, input: { command: "cd packages/shell" } }).icon).toBe("run");
    // so does a variable set for the rest of the command, however many stand in front
    const chain = "cd /w/wt-f7a4 && N=/w/notes/A.md && sed -n 120,135p $N && sed -n 1,9p b.ts";
    expect(toolLabel({ ...call, input: { command: chain } }).icon).toBe("book");
    expect(toolLabel({ ...call, input: { command: "export CI=1; FOO='a b' grep -rn dark ." } }).icon).toBe("search");
    expect(toolLabel({ ...call, input: { command: "f=$(grep -l x .) && cat $f" } }).icon).toBe("run");
    expect(toolLabel({ ...call, input: { command: "N=1" } }).icon).toBe("run");
    // and an echo that only labels what the next command prints, unless it is the one writing
    expect(toolLabel({ ...call, input: { command: 'echo "== status" && git status' } }).icon).toBe("branch");
    expect(toolLabel({ ...call, input: { command: 'echo "x" > a.txt && cat a.txt' } }).icon).toBe("run");
    expect(toolLabel({ ...call, input: { command: "echo done" } }).icon).toBe("run");
    // and a mkdir that makes room for what follows; alone it is the work
    expect(
      toolLabel({ ...call, input: { command: "mkdir -p out/a out/b && cat > out/a/x.ts <<'EOF'\nx\nEOF" } }).icon,
    ).toBe("edit");
    expect(toolLabel({ ...call, input: { command: "mkdir -p out" } }).icon).toBe("folder");
    // an rm with other work after it is a step of that work, and the row is not named a delete for it
    const scratch = 'cd /w/wt && d=~/Library/Caches/t && rm -rf "$d" && mkdir -p "$d" && TMPDIR="$d" bun run check';
    expect(toolLabel({ ...call, input: { command: scratch } }).icon).toBe("run");
    expect(toolLabel({ ...call, input: { command: "rm a.ts && git status" } }).icon).toBe("run");
    expect(toolLabel({ ...call, input: { command: "rm a.ts; ls" } }).icon).toBe("run");
    // a chain of nothing but removals is still one, as is an rm that is piped or allowed to fail
    expect(toolLabel({ ...call, input: { command: "cd /w/wt && rm -rf dist && rmdir out;" } }).icon).toBe("trash");
    expect(toolLabel({ ...call, input: { command: "rm -rfv dist 2>&1 | tail -5" } }).icon).toBe("trash");
    expect(toolLabel({ ...call, input: { command: "rm a.ts || true" } }).icon).toBe("trash");
    // a script fed to python that writes a file is an edit; one that only prints is a run
    const rewrite = "python3 - <<'EOF'\np='a.ts'; s=open(p).read()\nopen(p,'w').write(s.replace('a','b'))\nEOF";
    expect(toolLabel({ ...call, input: { command: rewrite } }).icon).toBe("edit");
    expect(toolLabel({ ...call, input: { command: `cd pkg && ${rewrite}` } }).icon).toBe("edit");
    expect(toolLabel({ ...call, input: { command: "python3 - <<'EOF'\nprint(open('a.ts').read())\nEOF" } }).icon).toBe(
      "run",
    );
    expect(toolLabel({ ...call, input: { command: "python3 scripts/gen.py" } }).icon).toBe("run");
    const prints = "python3 - <<'EOF'\nimport sys\nsys.stdout.write(open('a.ts').read())\nEOF";
    expect(toolLabel({ ...call, input: { command: prints } }).icon).toBe("run");
    // a reading verb sent to a file is writing: cat over a heredoc is an edit, the rest a plain run
    expect(toolLabel({ ...call, input: { command: "cat > a.ts <<'EOF'\nconst a = 1;\nEOF" } }).icon).toBe("edit");
    expect(toolLabel({ ...call, input: { command: "tail -n +3 a.md > b.md" } }).icon).toBe("run");
    expect(toolLabel({ ...call, input: { command: "sed 's/a/b/' a.ts >> b.ts" } }).icon).toBe("run");
    expect(toolLabel({ ...call, input: { command: "grep -rn dark . 2>/dev/null" } }).icon).toBe("search");
    expect(toolLabel({ ...call, input: { command: "cat a.ts 2>&1 | head; echo x > y" } }).icon).toBe("book");
    // a verb with no entry, and a kind the agent named itself, both keep the kind's own glyph
    expect(toolLabel({ ...call, input: { command: "bun run check" } }).icon).toBe("run");
    expect(toolLabel({ ...call, toolKind: "read", input: { command: "cat x" } }).icon).toBe("book");
  });

  test("a file path is shown relative to the worktree", () => {
    const call = { name: "edit", title: "edit", toolKind: "edit" as const, input: { file_path: `${wt}/PLAN.md` } };
    expect(toolLabel(call, [wt])).toEqual({ label: "edit", name: "", icon: "edit", hint: "PLAN.md", command: "" });
  });
});

describe("peerDir", () => {
  test("a session's name is its directory, a dash and two hex digits", () => {
    expect(peerDir("wt-60d5-d0")).toBe("wt-60d5");
    expect(peerDir("toyon-mono-font-1a")).toBe("toyon-mono-font");
  });
  test("any other address names no directory", () => {
    // the directory alone, a name someone chose, a subagent's id, a suffix of another length
    expect(peerDir("wt-60d5")).toBe("");
    expect(peerDir("worker")).toBe("");
    expect(peerDir("a1cf47df67232752f")).toBe("");
    expect(peerDir("wt-60d5-d0e")).toBe("");
    expect(peerDir("wt-60d5-zz")).toBe("");
  });
});

describe("unwrapShell", () => {
  test("strips a whole shell wrapper and gives a double-quoted command its escapes back", () => {
    expect(unwrapShell("/bin/zsh -lc 'pre-commit run pytest'")).toBe("pre-commit run pytest");
    expect(unwrapShell('/bin/zsh -lc "rg -n \\"@router\\" api"')).toBe('rg -n "@router" api');
    expect(unwrapShell("bash -c 'echo hi'")).toBe("echo hi");
    expect(unwrapShell("/usr/bin/sh -e -c 'make'")).toBe("make");
  });

  test("leaves anything that is not one quoted argument to a shell", () => {
    expect(unwrapShell("sh")).toBe("sh");
    expect(unwrapShell("shellcheck 'x.sh'")).toBe("shellcheck 'x.sh'");
    expect(unwrapShell("bash run.sh")).toBe("bash run.sh");
    expect(unwrapShell("zsh -c 'one' 'two'")).toBe("zsh -c 'one' 'two'");
    expect(unwrapShell("git status")).toBe("git status");
    expect(unwrapShell("")).toBe("");
  });
});

describe("relPath", () => {
  test("strips a worktree root, and only a whole one", () => {
    expect(relPath("/a/b/src/x.ts", ["/a/b"])).toBe("src/x.ts");
    expect(relPath("/a/bc/src/x.ts", ["/a/b"])).toBe("/a/bc/src/x.ts");
    expect(relPath("/elsewhere/x.ts", ["/a/b"])).toBe("/elsewhere/x.ts");
    expect(relPath("npm run build", ["/a/b"])).toBe("npm run build");
  });
});

describe("toolBlocks", () => {
  const call = { name: "x", title: "x", input: { command: "npm run build", description: "Build the project" } };

  test("drops the description the adapter repeats as the output's first line", () => {
    expect(toolBlocks(call, "Build the project\n```console\nbuilt in 99ms\n```")).toEqual([
      { code: true, diff: false, lang: "console", text: "built in 99ms" },
    ]);
  });

  test("keeps prose the agent actually wrote", () => {
    expect(toolBlocks(call, "Nothing to build\n```console\nup to date\n```")).toEqual([
      { code: false, diff: false, lang: "", text: "Nothing to build" },
      { code: true, diff: false, lang: "console", text: "up to date" },
    ]);
  });

  // a command that printed nothing, and one whose whole output was the description: the row has
  // nothing to draw under it, and drawing the panel anyway was an empty bar under the command
  test("a call with nothing left to show has no blocks", () => {
    expect(toolBlocks(call, "\n \n")).toEqual([]);
    expect(toolBlocks(call, "Build the project")).toEqual([]);
  });
});
