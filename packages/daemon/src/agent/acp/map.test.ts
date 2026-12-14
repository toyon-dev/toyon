import { describe, expect, test } from "bun:test";
import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import type { AgentEvent } from "@toyon/shared";
import {
  endOfAsk,
  mapCommands,
  mapStopReason,
  mapUpdate,
  preempted,
  printedSince,
  release,
  shownOutput,
  summarizeToolOutput,
  type ToolMemos,
  truncate,
  truncateEnd,
} from "./map.ts";

const run = (updates: SessionUpdate[], memos: ToolMemos = new Map()) =>
  updates.flatMap((u) => mapUpdate(u, memos, "t"));

describe("mapUpdate", () => {
  test("message and thought chunks become deltas; non-text blocks are dropped", () => {
    expect(
      run([
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" }, messageId: "m1" },
        { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hm" } },
        { sessionUpdate: "agent_message_chunk", content: { type: "image", data: "", mimeType: "image/png" } },
        { sessionUpdate: "user_message_chunk", content: { type: "text", text: "me" } },
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "!" }, messageId: null },
      ]),
    ).toEqual([
      { type: "text-delta", text: "hi", messageId: "m1" },
      { type: "thinking-delta", text: "hm" },
      { type: "text-delta", text: "!" },
    ]);
  });

  test("a picture in a call's content is handed to the sink and named on the end", () => {
    const written: string[] = [];
    const data = Buffer.from("png!").toString("base64");
    const updates: SessionUpdate[] = [
      { sessionUpdate: "tool_call", toolCallId: "r", title: "Read /tmp/shot.png", kind: "read", status: "pending" },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "r",
        status: "completed",
        content: [
          { type: "content", content: { type: "image", data, mimeType: "image/png" } },
          { type: "content", content: { type: "image", data: "", mimeType: "image/png" } },
        ],
      },
    ];
    const memos: ToolMemos = new Map();
    const events = updates.flatMap((u) => mapUpdate(u, memos, "t", (file) => written.push(file)));
    expect(written).toEqual(["53ec22c455168e29.png"]);
    expect(events.at(-1)).toEqual({
      type: "tool-end",
      toolId: "r",
      output: "",
      isError: false,
      images: [{ file: "53ec22c455168e29.png", mimeType: "image/png", bytes: 4 }],
    });
    // without a sink nobody writes the file, so the end names none
    expect(run(updates).at(-1)).toEqual({ type: "tool-end", toolId: "r", output: "", isError: false });
  });

  test("tool_call then tool_call_update completed → one start and one end with the merged output", () => {
    const memos: ToolMemos = new Map();
    const events = run(
      [
        {
          sessionUpdate: "tool_call",
          toolCallId: "c1",
          title: "Edit files",
          kind: "edit",
          status: "pending",
          rawInput: { file_path: "/a" },
        },
        { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "in_progress" },
        // the first field closing, with nothing else: a partial input, not yet the call
        { sessionUpdate: "tool_call_update", toolCallId: "c1", title: "Write /a", rawInput: { file_path: "/a" } },
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "c1",
          title: "Write /a",
          rawInput: { file_path: "/a", content: "y" },
          content: [],
        },
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "c1",
          status: "completed",
          content: [{ type: "diff", path: "/a", oldText: "x", newText: "y\nz" }],
        },
        { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" },
      ],
      memos,
    );
    expect(events).toEqual([
      {
        type: "tool-start",
        toolId: "c1",
        name: "",
        input: { file_path: "/a" },
        kind: "edit",
        title: "Edit files",
      },
      {
        type: "tool-update",
        toolId: "c1",
        title: "Write /a",
        input: { file_path: "/a", content: "y" },
      },
      { type: "tool-end", toolId: "c1", output: "```diff\n@@ -1,1 +1,2 @@\n-x\n+y\n+z\n```", isError: false },
    ]);
  });

  test("a later update's content replaces the earlier content rather than adding to it", () => {
    // the Claude adapter sends an Edit's diff twice: the hunk built from the input, then the
    // real patch with context once the hook has run; the card shows the last one alone
    const events = run([
      { sessionUpdate: "tool_call", toolCallId: "e", title: "Edit /a", kind: "edit", status: "pending" },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "e",
        content: [{ type: "diff", path: "/a", oldText: "x", newText: "y" }],
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "e",
        status: "completed",
        content: [{ type: "diff", path: "/a", oldText: "w\nx\nz", newText: "w\ny\nz" }],
      },
    ]);
    expect(events.at(-1)).toEqual({
      type: "tool-end",
      toolId: "e",
      output: "```diff\n@@ -1,3 +1,3 @@\n w\n-x\n+y\n z\n```",
      isError: false,
    });
  });

  test("a one-shot completed tool_call, a failed one, and an update before its call", () => {
    expect(
      run([
        {
          sessionUpdate: "tool_call",
          toolCallId: "c2",
          title: "ls",
          name: "Bash",
          kind: "execute",
          status: "completed",
          rawOutput: { stdout: "a\nb" },
        },
        {
          sessionUpdate: "tool_call",
          toolCallId: "c3",
          title: "run",
          kind: "execute",
          status: "failed",
          content: [{ type: "content", content: { type: "text", text: "boom" } }],
        },
        { sessionUpdate: "tool_call_update", toolCallId: "c4", title: "late", status: "completed", rawOutput: "raw" },
      ]),
    ).toEqual([
      { type: "tool-start", toolId: "c2", name: "Bash", input: { locations: [] }, kind: "execute", title: "ls" },
      { type: "tool-end", toolId: "c2", output: "a\nb", isError: false },
      { type: "tool-start", toolId: "c3", name: "", input: { locations: [] }, kind: "execute", title: "run" },
      { type: "tool-end", toolId: "c3", output: "boom", isError: true },
      { type: "tool-start", toolId: "c4", name: "", input: { locations: [] }, title: "late" },
      { type: "tool-end", toolId: "c4", output: "raw", isError: false },
    ]);
  });

  test("a call still being written when the agent moves on ends there: nothing more comes for it", () => {
    const bash = (toolCallId: string): SessionUpdate => ({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "Terminal",
      kind: "execute",
      status: "pending",
      rawInput: {},
    });
    const start = (toolId: string): AgentEvent => ({
      type: "tool-start",
      toolId,
      name: "",
      input: {},
      kind: "execute",
      title: "Terminal",
    });
    // a message sent mid-turn pre-empts the generation after c1 opened: the agent's answer to it
    // starts with a new call, and c1 never gets an update
    expect(run([bash("c1"), bash("c2")])).toEqual([
      start("c1"),
      { type: "tool-end", toolId: "c1", cut: true },
      start("c2"),
    ]);
    // the same, cut off after a field of the input closed (a partial refine the map holds back)
    expect(
      run([
        bash("c3"),
        { sessionUpdate: "tool_call_update", toolCallId: "c3", rawInput: { command: "ls" } },
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Instead" } },
      ]),
    ).toEqual([start("c3"), { type: "tool-end", toolId: "c3", cut: true }, { type: "text-delta", text: "Instead" }]);
    // two calls in one message: the first's input is in before the second opens, so it stays open
    expect(
      run([
        bash("c4"),
        { sessionUpdate: "tool_call_update", toolCallId: "c4", rawInput: { command: "echo one" }, content: [] },
        bash("c5"),
      ]),
    ).toEqual([start("c4"), { type: "tool-update", toolId: "c4", input: { command: "echo one" } }, start("c5")]);
    // a call with nothing to write is whole on arrival: nothing to cut off
    expect(
      run([
        { sessionUpdate: "tool_call", toolCallId: "c6", title: "Task", kind: "think", status: "pending", rawInput: {} },
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "on it" } },
      ]).filter((e) => e.type === "tool-end"),
    ).toEqual([]);
  });

  test("an input with no content is held until its call moves on, then sent before what follows", () => {
    const open = (toolCallId: string, title: string, kind: "read" | "execute"): SessionUpdate => ({
      sessionUpdate: "tool_call",
      toolCallId,
      title,
      kind,
      status: "pending",
      rawInput: {},
    });
    const text = (t: string) => [{ type: "content" as const, content: { type: "text" as const, text: t } }];
    // a read: the adapter leaves out the content its first report already carried, so the whole
    // input looks like a field closing. The result is what says it was whole.
    expect(
      run([
        open("r1", "Read File", "read"),
        { sessionUpdate: "tool_call_update", toolCallId: "r1", title: "Read /a", rawInput: { file_path: "/a" } },
        { sessionUpdate: "tool_call_update", toolCallId: "r1", status: "completed", content: text("x") },
      ]).slice(1),
    ).toEqual([
      { type: "tool-update", toolId: "r1", title: "Read /a", input: { file_path: "/a" } },
      { type: "tool-end", toolId: "r1", output: "x", isError: false },
    ]);
    // two commands in one message: the first is whole when the second opens, and still to run
    const memos: ToolMemos = new Map();
    expect(
      run(
        [
          open("p1", "Terminal", "execute"),
          { sessionUpdate: "tool_call_update", toolCallId: "p1", title: "ls", rawInput: { command: "ls" } },
          open("p2", "Terminal", "execute"),
          { sessionUpdate: "tool_call_update", toolCallId: "p1", status: "completed", content: text("a") },
        ],
        memos,
      ).filter((e) => e.type !== "tool-start"),
    ).toEqual([
      { type: "tool-update", toolId: "p1", title: "ls", input: { command: "ls" } },
      { type: "tool-end", toolId: "p1", output: "a", isError: false },
    ]);
    // a field closing and then the rest: one update, the later input with the earlier title
    expect(
      run([
        open("w1", "Terminal", "execute"),
        { sessionUpdate: "tool_call_update", toolCallId: "w1", title: "ls", rawInput: { command: "ls" } },
        { sessionUpdate: "tool_call_update", toolCallId: "w1", rawInput: { command: "ls", timeout: 5 } },
        { sessionUpdate: "tool_call_update", toolCallId: "w1", status: "in_progress" },
      ]).slice(1),
    ).toEqual([{ type: "tool-update", toolId: "w1", title: "ls", input: { command: "ls", timeout: 5 } }]);
  });

  test("release sends a held input once, and nothing for a call that ended first", () => {
    const memos: ToolMemos = new Map();
    run(
      [
        { sessionUpdate: "tool_call", toolCallId: "h1", title: "Terminal", kind: "execute", rawInput: {} },
        { sessionUpdate: "tool_call_update", toolCallId: "h1", title: "ls", rawInput: { command: "ls" } },
      ],
      memos,
    );
    const memo = memos.get("h1")!;
    expect(memo.writing).toBe(true);
    expect(release("h1", memo)).toEqual({ type: "tool-update", toolId: "h1", title: "ls", input: { command: "ls" } });
    expect(memo.writing).toBe(false);
    expect(release("h1", memo)).toBeNull();
    // cut off by prose after a field closed: the row is gone, and the input with it
    run(
      [
        { sessionUpdate: "tool_call", toolCallId: "h2", title: "Terminal", kind: "execute", rawInput: {} },
        { sessionUpdate: "tool_call_update", toolCallId: "h2", rawInput: { command: "ls" } },
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Instead" } },
      ],
      memos,
    );
    expect(release("h2", memos.get("h2")!)).toBeNull();
  });

  test("a call a steer cut after a field closed ends unwritten when the agent answers with a call", () => {
    const open = (toolCallId: string, meta?: Record<string, unknown>): SessionUpdate => ({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "Terminal",
      kind: "execute",
      status: "pending",
      rawInput: {},
      ...(meta ? { _meta: meta } : {}),
    });
    const memos: ToolMemos = new Map();
    run([open("k1")], memos);
    preempted(memos);
    // the field that was closing trails in after the steer, and then the answer to it opens
    expect(
      run(
        [{ sessionUpdate: "tool_call_update", toolCallId: "k1", title: "ls", rawInput: { command: "ls" } }, open("k2")],
        memos,
      ).map((e) => [e.type, "toolId" in e && e.toolId]),
    ).toEqual([
      ["tool-end", "k1"],
      ["tool-start", "k2"],
    ]);
    // a call whose whole input was held when the steer landed, and was running: its result says so
    const running: ToolMemos = new Map();
    run(
      [open("k3"), { sessionUpdate: "tool_call_update", toolCallId: "k3", title: "ls", rawInput: { command: "ls" } }],
      running,
    );
    preempted(running);
    expect(run([{ sessionUpdate: "tool_call_update", toolCallId: "k3", status: "completed" }], running)).toMatchObject([
      { type: "tool-update", toolId: "k3", input: { command: "ls" } },
      { type: "tool-end", toolId: "k3" },
    ]);
    // a subagent's call is not the generation a steer pre-empts
    const nested: ToolMemos = new Map();
    run([open("k4", { claudeCode: { parentToolUseId: "task1" } })], nested);
    preempted(nested);
    expect(nested.get("k4")!.cut).toBeUndefined();
    // an Edit whose path closed and went out on a quiet second, cut between the path and its
    // strings: it reads as whole, but a whole call that ran returns before the agent's next word,
    // so one still open then never ran. The end says so, since the shell has the path already.
    const edit: ToolMemos = new Map();
    run(
      [
        { sessionUpdate: "tool_call", toolCallId: "k5", title: "Edit", kind: "edit", status: "pending", rawInput: {} },
        { sessionUpdate: "tool_call_update", toolCallId: "k5", title: "Edit a.ts", rawInput: { file_path: "a.ts" } },
      ],
      edit,
    );
    expect(release("k5", edit.get("k5")!)).toMatchObject({ type: "tool-update", toolId: "k5" });
    expect(edit.get("k5")!.writing).toBe(false);
    preempted(edit);
    expect(run([{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Sure" } }], edit)).toEqual([
      { type: "tool-end", toolId: "k5", cut: true },
      { type: "text-delta", text: "Sure" },
    ]);
    // the same call, whole and running when the steer landed: its result still ends it as a run
    const ran: ToolMemos = new Map();
    run(
      [
        { sessionUpdate: "tool_call", toolCallId: "k6", title: "Edit", kind: "edit", status: "pending", rawInput: {} },
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "k6",
          rawInput: { file_path: "a.ts", old_string: "a", new_string: "b" },
        },
      ],
      ran,
    );
    release("k6", ran.get("k6")!);
    preempted(ran);
    expect(
      run([{ sessionUpdate: "tool_call_update", toolCallId: "k6", status: "completed", content: [] }], ran).map(
        (e) => e.type,
      ),
    ).toEqual(["tool-end"]);
    expect(run([{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done" } }], ran)).toEqual([
      { type: "text-delta", text: "Done" },
    ]);
  });

  test("a call released on a guess ends unwritten when the agent's own words follow it, steer or not", () => {
    // a Write whose path went out on the quiet second and whose content never came: the adapter
    // injected a steer accepted minutes earlier into the middle of the call, so no mark was set
    // here, and the row shone with its clock ticking until the next message. A thought from the
    // main agent says the call never ran, since one that did returns before the agent thinks again.
    const memos: ToolMemos = new Map();
    run(
      [
        { sessionUpdate: "tool_call", toolCallId: "w1", title: "Preparing file…", kind: "edit", rawInput: {} },
        { sessionUpdate: "tool_call_update", toolCallId: "w1", title: "Write a.md", rawInput: { file_path: "a.md" } },
      ],
      memos,
    );
    expect(release("w1", memos.get("w1")!)).toMatchObject({ type: "tool-update", toolId: "w1" });
    expect(memos.get("w1")!.cut).toBeUndefined();
    expect(run([{ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Instead" } }], memos)).toEqual([
      { type: "tool-end", toolId: "w1", cut: true },
      { type: "thinking-delta", text: "Instead" },
    ]);
    // the first call of two in one message is released by the second opening and is whole: it
    // runs, and its result lands before the agent's next word, so nothing cuts it
    const batch: ToolMemos = new Map();
    run(
      [
        { sessionUpdate: "tool_call", toolCallId: "b1", title: "Terminal", kind: "execute", rawInput: {} },
        { sessionUpdate: "tool_call_update", toolCallId: "b1", title: "ls", rawInput: { command: "ls" } },
        {
          sessionUpdate: "tool_call",
          toolCallId: "b2",
          title: "Terminal",
          kind: "execute",
          rawInput: { command: "pwd" },
        },
      ],
      batch,
    );
    expect(batch.get("b1")!.released).toBe(true);
    expect(batch.get("b1")!.ended).toBe(false);
    expect(
      run([{ sessionUpdate: "tool_call_update", toolCallId: "b1", status: "completed", content: [] }], batch).map(
        (e) => e.type,
      ),
    ).toEqual(["tool-end"]);
    // a subagent's words say nothing about the main agent's released call
    const spawn: ToolMemos = new Map();
    run(
      [
        { sessionUpdate: "tool_call", toolCallId: "s1", title: "Terminal", kind: "execute", rawInput: {} },
        { sessionUpdate: "tool_call_update", toolCallId: "s1", title: "ls", rawInput: { command: "ls" } },
      ],
      spawn,
    );
    release("s1", spawn.get("s1")!);
    expect(
      run(
        [
          {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "found it" },
            _meta: { claudeCode: { parentToolUseId: "task1" } },
          },
        ],
        spawn,
      ).map((e) => e.type),
    ).toEqual(["tool-delta"]);
    expect(spawn.get("s1")!.ended).toBe(false);
  });

  test("an ask a steer cut while the question was being written ends when the agent moves on", () => {
    // the adapter sends an ask with no kind of its own, so the question is what says it is written.
    // Left open it would hold the head of the batch for the rest of the turn: every command and
    // edit after it reads as queued, and the stale row shines with the count beside it.
    const ask = (toolCallId: string): SessionUpdate => ({
      sessionUpdate: "tool_call",
      toolCallId,
      name: "AskUserQuestion",
      title: "Asking for your input",
      kind: "other",
      status: "pending",
      rawInput: {},
    });
    // answered in prose: the message sent mid-turn was a question, so the agent talks instead
    expect(
      run([ask("a1"), { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "The better fix" } }]),
    ).toMatchObject([{ type: "tool-start", toolId: "a1" }, { type: "tool-end", toolId: "a1" }, { type: "text-delta" }]);
    // answered with a call
    expect(
      run([
        ask("a2"),
        { sessionUpdate: "tool_call", toolCallId: "c1", title: "Terminal", kind: "execute", rawInput: {} },
      ]).map((e) => [e.type, "toolId" in e && e.toolId]),
    ).toEqual([
      ["tool-start", "a2"],
      ["tool-end", "a2"],
      ["tool-start", "c1"],
    ]);
    // an ask whose question is in is whole: the next call releases its input and leaves it open
    // for the card and the answer
    const memos: ToolMemos = new Map();
    expect(
      run(
        [
          ask("a3"),
          { sessionUpdate: "tool_call_update", toolCallId: "a3", rawInput: { questions: [{ question: "Go?" }] } },
          { sessionUpdate: "tool_call", toolCallId: "c2", title: "Terminal", kind: "execute", rawInput: {} },
        ],
        memos,
      ).map((e) => [e.type, "toolId" in e && e.toolId]),
    ).toEqual([
      ["tool-start", "a3"],
      ["tool-update", "a3"],
      ["tool-start", "c2"],
    ]);
    expect(memos.get("a3")).toMatchObject({ ended: false, writing: false });
  });

  test("a subagent writing a call is read apart from the main agent, and the other way round", () => {
    const meta = { claudeCode: { parentToolUseId: "task1" } };
    const events = run([
      {
        sessionUpdate: "tool_call",
        toolCallId: "m1",
        title: "Terminal",
        kind: "execute",
        status: "pending",
        rawInput: {},
      },
      // the subagent's stream opens a call of its own while the main agent is still writing m1
      { sessionUpdate: "tool_call", toolCallId: "s1", title: "Read File", kind: "read", rawInput: {}, _meta: meta },
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "sub" }, _meta: meta },
      // and the main agent moving on ends only its own
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "main" } },
    ]);
    expect(events.filter((e) => e.type === "tool-end").map((e) => e.toolId)).toEqual(["s1", "m1"]);
    expect(events.map((e) => e.type)).toEqual([
      "tool-start",
      "tool-start",
      "tool-end",
      "tool-delta",
      "tool-end",
      "text-delta",
    ]);
  });

  test("a command sent to the background keeps its row open once the session takes it on, and closes as usual otherwise", () => {
    const started =
      "Command running in background with ID: b1. Output is being written to: /t/claude-501/-wt/s1/tasks/b1.output. You will be notified when it completes.";
    const updates: SessionUpdate[] = [
      {
        sessionUpdate: "tool_call",
        toolCallId: "c1",
        title: "Terminal",
        kind: "execute",
        status: "pending",
        rawInput: { command: "bun run check", run_in_background: true, timeout: 600000 },
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "c1",
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: started } }],
      },
    ];
    const taken: unknown[] = [];
    const memos: ToolMemos = new Map();
    const events = updates.flatMap((u) =>
      mapUpdate(u, memos, "t", undefined, (toolId, start) => {
        taken.push([toolId, start]);
        return true;
      }),
    );
    expect(events.map((e) => e.type)).toEqual(["tool-start", "tool-update"]);
    expect(events[1]).toEqual({ type: "tool-update", toolId: "c1", background: true });
    expect(taken).toEqual([["c1", { taskId: "b1", file: "/t/claude-501/-wt/s1/tasks/b1.output" }]]);
    // nothing more comes for it on the wire, and the memo says so
    expect(memos.get("c1")?.ended).toBe(true);
    // the session declines (the log is not where it looks for it): the row ends the way any call does
    const declining: ToolMemos = new Map();
    const declined = updates.flatMap((u) => mapUpdate(u, declining, "t", undefined, () => false));
    expect(declined.map((e) => e.type)).toEqual(["tool-start", "tool-end"]);
    expect(declined[1]).toMatchObject({ output: started, isError: false });
    // a command that ran in the foreground is never offered
    const plain: ToolMemos = new Map();
    const foreground = [
      { ...updates[0]!, rawInput: { command: "bun run check" } } as SessionUpdate,
      updates[1]!,
    ].flatMap((u) => mapUpdate(u, plain, "t", undefined, () => true));
    expect(foreground.map((e) => e.type)).toEqual(["tool-start", "tool-end"]);
  });

  test("a task the agent stopped is named to the session once the stop has worked, and the call closes as usual", () => {
    const stop = (status: "completed" | "failed"): SessionUpdate[] => [
      {
        sessionUpdate: "tool_call",
        toolCallId: "s1",
        title: "TaskStop",
        kind: "other",
        status: "pending",
        rawInput: { task_id: "b1" },
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "s1",
        status,
        content: [{ type: "content", content: { type: "text", text: "Successfully stopped task: b1" } }],
      },
    ];
    const told: string[] = [];
    const memos: ToolMemos = new Map();
    const events = stop("completed").flatMap((u) =>
      mapUpdate(u, memos, "t", undefined, undefined, undefined, (taskId) => told.push(taskId)),
    );
    expect(events.map((e) => e.type)).toEqual(["tool-start", "tool-end"]);
    expect(told).toEqual(["b1"]);
    // a stop that failed stopped nothing: the task's row waits on
    const failed: string[] = [];
    const failing: ToolMemos = new Map();
    for (const u of stop("failed")) {
      mapUpdate(u, failing, "t", undefined, undefined, undefined, (taskId) => failed.push(taskId));
    }
    expect(failed).toEqual([]);
  });

  test("a wakeup the agent booked keeps its row open with the time, and one ending the loop closes as usual", () => {
    const booking = (rawInput: unknown): SessionUpdate[] => [
      {
        sessionUpdate: "tool_call",
        toolCallId: "k1",
        title: "ScheduleWakeup",
        kind: "other",
        status: "pending",
        rawInput,
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "k1",
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: "Wakeup scheduled" } }],
      },
    ];
    const taken: unknown[] = [];
    const memos: ToolMemos = new Map();
    const before = Date.now();
    const events = booking({ delaySeconds: 600, reason: "watching CI" }).flatMap((u) =>
      mapUpdate(u, memos, "t", undefined, undefined, (toolId, until) => taken.push([toolId, until])),
    );
    expect(events.map((e) => e.type)).toEqual(["tool-start", "tool-update"]);
    const update = events[1] as Extract<AgentEvent, { type: "tool-update" }>;
    expect(update).toMatchObject({ toolId: "k1", background: true });
    expect(update.until).toBeGreaterThanOrEqual(before + 600_000);
    expect(taken).toEqual([["k1", update.until]]);
    expect(memos.get("k1")?.ended).toBe(true);
    // the loop's end books nothing: the row ends the way any call does, and the session hears
    // that the booking before it is off
    const stopping: ToolMemos = new Map();
    const ended: unknown[] = [];
    const stopped = booking({ stop: true }).flatMap((u) =>
      mapUpdate(u, stopping, "t", undefined, undefined, (toolId, until) => ended.push([toolId, until])),
    );
    expect(stopped.map((e) => e.type)).toEqual(["tool-start", "tool-end"]);
    expect(ended).toEqual([["k1", null]]);
    // a call with no delay to book is neither: nothing is said to the session
    const malformed: ToolMemos = new Map();
    const said: unknown[] = [];
    booking({ reason: "x" }).flatMap((u) => mapUpdate(u, malformed, "t", undefined, undefined, (...a) => said.push(a)));
    expect(said).toEqual([]);
  });

  test("a command reported completed that exited non-zero is an error (OpenCode marks every call completed)", () => {
    expect(
      run([
        {
          sessionUpdate: "tool_call",
          toolCallId: "c5",
          title: "touch /x",
          kind: "execute",
          status: "completed",
          rawOutput: { output: "touch: /x: Operation not permitted", metadata: { exit: 1 } },
        },
      ]),
    ).toEqual([
      {
        type: "tool-start",
        toolId: "c5",
        name: "",
        input: { locations: [] },
        kind: "execute",
        title: "touch /x",
      },
      { type: "tool-end", toolId: "c5", output: "touch: /x: Operation not permitted", isError: true },
    ]);
  });

  test("model config updates surface as session-info; everything else is ignored", () => {
    expect(
      run([
        {
          sessionUpdate: "config_option_update",
          configOptions: [
            { id: "model", name: "Model", category: "model", type: "select", currentValue: "gpt-5", options: [] },
          ],
        },
        { sessionUpdate: "plan", entries: [] },
        { sessionUpdate: "available_commands_update", availableCommands: [] },
        { sessionUpdate: "current_mode_update", currentModeId: "agent" },
      ]),
    ).toEqual([{ type: "session-info", sessionId: "", model: "gpt-5" }]);
  });

  test("usage_update carries the context figures, and the cost only when it is in dollars", () => {
    const events = run([
      { sessionUpdate: "usage_update", used: 42_300, size: 200_000, cost: { amount: 1.03, currency: "USD" } },
      { sessionUpdate: "usage_update", used: 42_300, size: 200_000 },
      { sessionUpdate: "usage_update", used: 1, size: 2, cost: { amount: 9, currency: "EUR" } },
    ]);
    expect(events.map((e) => ({ ...e, ts: 0 }))).toEqual([
      { type: "usage", used: 42_300, size: 200_000, cost: 1.03, ts: 0 },
      { type: "usage", used: 42_300, size: 200_000, ts: 0 },
      { type: "usage", used: 1, size: 2, ts: 0 },
    ]);
  });

  test("a notice is the adapter's word and never the reply's: title, detail, and a severity it knows", () => {
    const events = run([
      { sessionUpdate: "notice", severity: "warning", title: "A hook didn't answer in time." },
      { sessionUpdate: "notice", severity: "error", title: " MCP server failed ", description: " Run /mcp. " },
      { sessionUpdate: "notice", severity: "loud", title: "", description: "Only a description." },
      { sessionUpdate: "notice", severity: "info", title: " ", description: null },
    ]);
    expect(events.map((e) => ({ ...e, ts: 0 }))).toEqual([
      { type: "agent-notice", severity: "warning", title: "A hook didn't answer in time.", ts: 0 },
      { type: "agent-notice", severity: "error", title: "MCP server failed", detail: "Run /mcp.", ts: 0 },
      { type: "agent-notice", severity: "info", title: "Only a description.", ts: 0 },
    ]);
  });

  test("a Task and the calls it spawned carry the spawn flag and the parent id", () => {
    expect(
      run([
        {
          sessionUpdate: "tool_call",
          toolCallId: "task1",
          title: "Task",
          kind: "other",
          status: "pending",
          _meta: { claudeCode: { toolName: "Task", subagent: true } },
        },
        {
          sessionUpdate: "tool_call",
          toolCallId: "kid1",
          title: "Read /a",
          kind: "read",
          status: "pending",
          _meta: { claudeCode: { toolName: "Read", parentToolUseId: "task1" } },
        },
      ]),
    ).toEqual([
      {
        type: "tool-start",
        toolId: "task1",
        name: "",
        input: { locations: [] },
        kind: "other",
        title: "Task",
        subagent: true,
      },
      {
        type: "tool-start",
        toolId: "kid1",
        name: "",
        input: { locations: [] },
        kind: "read",
        title: "Read /a",
        parentToolId: "task1",
      },
    ]);
  });

  test("a spawn that returns with its subagent only launched ends detached", () => {
    // the call returns its brief and then the sentence, and a brief outruns the cut on the output
    const brief = "Map the daemon. ".repeat(400);
    const ends = (toolName: string, text: string) =>
      run([
        {
          sessionUpdate: "tool_call",
          toolCallId: "task1",
          title: "Task",
          kind: "think",
          status: "pending",
          rawInput: { description: "Map the daemon", prompt: brief },
          _meta: { claudeCode: { toolName } },
        },
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "task1",
          status: "completed",
          content: [{ type: "content", content: { type: "text", text } }],
        },
      ]).at(-1);
    expect(ends("Agent", `${brief}\nAsync agent launched successfully.\nagentId: a1`)).toMatchObject({
      type: "tool-end",
      detached: true,
    });
    // waited on: the call came back with the report
    expect(ends("Agent", "The daemon has three layers.")).not.toHaveProperty("detached");
    // the sentence in what some other call printed says nothing about that call
    expect(ends("Read", "Async agent launched successfully.")).not.toHaveProperty("detached");
  });

  test("codex marks its subagent markers but names no parent, so its rows stay flat", () => {
    expect(
      run([
        {
          sessionUpdate: "tool_call",
          toolCallId: "c1",
          title: "Start subagent reviewer",
          kind: "other",
          status: "pending",
          _meta: { codex: { subagent: { threadId: "t1", path: "a/reviewer", activity: "started" } } },
        },
      ]),
    ).toEqual([
      {
        type: "tool-start",
        toolId: "c1",
        name: "",
        input: { locations: [] },
        kind: "other",
        title: "Start subagent reviewer",
        subagent: true,
      },
    ]);
  });

  test("a bare codex key is not a subagent marker; the marker's own shape is", () => {
    const flags = run([
      { sessionUpdate: "tool_call", toolCallId: "a", title: "x", status: "pending", _meta: { codex: {} } },
      {
        sessionUpdate: "tool_call",
        toolCallId: "b",
        title: "y",
        status: "pending",
        _meta: { codex: { subagent: {} } },
      },
      {
        sessionUpdate: "tool_call",
        toolCallId: "c",
        title: "z",
        status: "pending",
        _meta: { codex: { subagent: { threadId: "t1" } } },
      },
    ]);
    expect(flags.map((e) => (e.type === "tool-start" ? [e.toolId, e.subagent] : null))).toEqual([
      ["a", undefined],
      ["b", undefined],
      ["c", true],
    ]);
  });

  test("an update for a call we never saw start keeps its parent", () => {
    expect(
      run([
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "orphan",
          title: "Grep",
          status: "completed",
          _meta: { claudeCode: { toolName: "Grep", parentToolUseId: "task1" } },
        },
      ]),
    ).toEqual([
      {
        type: "tool-start",
        toolId: "orphan",
        name: "",
        input: { locations: [] },
        title: "Grep",
        parentToolId: "task1",
      },
      { type: "tool-end", toolId: "orphan", output: "", isError: false },
    ]);
  });

  test("a subagent's prose goes to the row that spawned it, and its thinking is let go", () => {
    expect(
      run([
        {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "found it" },
          _meta: { claudeCode: { parentToolUseId: "task1" } },
        },
        {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "hmm" },
          _meta: { claudeCode: { parentToolUseId: "task1" } },
        },
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "top level" } },
        { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "mine" } },
      ]),
    ).toEqual([
      { type: "tool-delta", toolId: "task1", text: "found it" },
      { type: "text-delta", text: "top level" },
      { type: "thinking-delta", text: "mine" },
    ]);
  });

  test("Claude's spawn is known by the tool's name, with no flag beside it", () => {
    const flags = run([
      {
        sessionUpdate: "tool_call",
        toolCallId: "a",
        name: "Agent",
        title: "Task",
        kind: "think",
        status: "pending",
        rawInput: {},
        _meta: { claudeCode: { toolName: "Agent" } },
      },
      {
        sessionUpdate: "tool_call",
        toolCallId: "b",
        name: "Read",
        title: "Read /a",
        kind: "read",
        status: "pending",
        _meta: { claudeCode: { toolName: "Read" } },
      },
    ]);
    expect(flags.map((e) => (e.type === "tool-start" ? [e.toolId, e.subagent] : null))).toEqual([
      ["a", true],
      ["b", undefined],
    ]);
  });

  test("an agent that stamps no subagent meta gets neither field", () => {
    expect(
      run([{ sessionUpdate: "tool_call", toolCallId: "p", title: "Read", kind: "read", status: "pending" }]),
    ).toEqual([{ type: "tool-start", toolId: "p", name: "", input: { locations: [] }, kind: "read", title: "Read" }]);
  });
});

// The frames are the Claude adapter's at 0.114.0 for a client declaring `terminal_output_delta`,
// and codex-acp's at 2.13.0, as recorded off the wire.
describe("a command's output on the terminal channel", () => {
  const open = (toolCallId: string, rawInput: unknown = {}): SessionUpdate => ({
    sessionUpdate: "tool_call",
    toolCallId,
    name: "Bash",
    title: "Terminal",
    kind: "execute",
    status: "pending",
    rawInput,
    content: [{ type: "terminal", terminalId: toolCallId }],
    _meta: { claudeCode: { toolName: "Bash" }, terminal_info: { terminal_id: toolCallId } },
  });
  const chunk = (toolCallId: string, data: string, key = "terminal_output_delta"): SessionUpdate => ({
    sessionUpdate: "tool_call_update",
    toolCallId,
    _meta: { [key]: { terminal_id: toolCallId, data } },
  });
  const whole = (toolCallId: string, data: string) => chunk(toolCallId, data, "terminal_output");
  const exit = (toolCallId: string, status: "completed" | "failed", code: number | null): SessionUpdate => ({
    sessionUpdate: "tool_call_update",
    toolCallId,
    status,
    _meta: {
      claudeCode: { toolName: "Bash" },
      terminal_exit: { terminal_id: toolCallId, exit_code: code, signal: null },
    },
  });

  test("a chunk is kept, not sent: the row gets what it lacks when asked, once", () => {
    const memos: ToolMemos = new Map();
    expect(run([open("c1"), chunk("c1", "line 0\nline 1\n")], memos).map((e) => e.type)).toEqual(["tool-start"]);
    const memo = memos.get("c1")!;
    expect(printedSince("c1", memo)).toEqual({ toolId: "c1", text: "line 0\nline 1\n" });
    expect(printedSince("c1", memo)).toBeNull();
    // two chunks between looks go out as one
    expect(run([chunk("c1", "line 2\n"), chunk("c1", "line 3\n")], memos)).toEqual([]);
    expect(printedSince("c1", memo)).toEqual({ toolId: "c1", text: "line 2\nline 3\n" });
  });

  test("the whole output again replaces what the row holds, unless it only adds to it", () => {
    const memos: ToolMemos = new Map();
    run([open("c1"), whole("c1", "x 23\nx 24\n")], memos);
    const memo = memos.get("c1")!;
    // nothing shown yet, so the first snapshot is all there is to add
    expect(printedSince("c1", memo)).toEqual({ toolId: "c1", text: "x 23\nx 24\n" });
    run([chunk("c1", "x 25\n")], memos);
    expect(printedSince("c1", memo)).toEqual({ toolId: "c1", text: "x 25\n" });
    // a snapshot that starts as the row does is only its new end
    run([whole("c1", "x 23\nx 24\nx 25\nx 26\n")], memos);
    expect(printedSince("c1", memo)).toEqual({ toolId: "c1", text: "x 26\n" });
    // the adapter fell behind and sends the last of what the command printed
    run([whole("c1", "x 90\nx 91\n")], memos);
    expect(printedSince("c1", memo)).toEqual({ toolId: "c1", text: "x 90\nx 91\n", replace: true });
  });

  test("a tab that starts watching is owed what the rows of running commands hold, whole", () => {
    const memos: ToolMemos = new Map();
    run(
      [
        open("c1", { command: "a" }),
        chunk("c1", "one\n"),
        open("c2", { command: "b" }),
        chunk("c2", "kept back\n"),
        open("c3", { command: "c" }),
        chunk("c3", "x"),
      ],
      memos,
    );
    // only what a row was sent: the rest reaches every tab alike when it goes
    printedSince("c1", memos.get("c1")!);
    run([chunk("c1", "two\n")], memos);
    printedSince("c3", memos.get("c3")!);
    run([exit("c3", "completed", 0)], memos);
    expect(shownOutput(memos)).toEqual([{ toolId: "c1", text: "one\n", replace: true }]);
  });

  test("the first chunk says the command is running: an input still held goes out with it", () => {
    const memos: ToolMemos = new Map();
    const events = run(
      [
        open("c1"),
        { sessionUpdate: "tool_call_update", toolCallId: "c1", title: "make", rawInput: { command: "make" } },
        chunk("c1", "cc main.c\n"),
      ],
      memos,
    );
    expect(events.at(-1)).toEqual({ type: "tool-update", toolId: "c1", title: "make", input: { command: "make" } });
    expect(memos.get("c1")?.held).toBeUndefined();
  });

  test("the result is the output on the channel and then the status: the row ends with it, fenced", () => {
    const memos: ToolMemos = new Map();
    // a command that ran long enough to stream: the result repeats the whole output
    const events = run(
      [
        open("c1"),
        chunk("c1", "line 0\nline 1\n"),
        chunk("c1", "line 2\n"),
        whole("c1", "line 0\nline 1\nline 2"),
        exit("c1", "completed", 0),
      ],
      memos,
    );
    expect(events).toEqual([
      expect.objectContaining({ type: "tool-start", toolId: "c1" }),
      { type: "tool-end", toolId: "c1", output: "```console\nline 0\nline 1\nline 2\n```", isError: false },
    ]);
    // the end is the row's output now: nothing of the stream follows it, and the memo, which
    // outlives the call, lets go of the text, whatever trails in for the call afterwards
    expect(printedSince("c1", memos.get("c1")!)).toBeNull();
    expect(run([chunk("c1", "late\n")], memos)).toEqual([]);
    expect(memos.get("c1")).toMatchObject({ ended: true });
    expect(memos.get("c1")?.printed).toBeUndefined();
    expect(memos.get("c1")?.shown).toBeUndefined();
    // a quick command never streams: its output comes once, as a chunk, with the result
    expect(run([open("c2"), chunk("c2", "hello\nworld"), exit("c2", "completed", 0)]).at(-1)).toEqual({
      type: "tool-end",
      toolId: "c2",
      output: "```console\nhello\nworld\n```",
      isError: false,
    });
    // and one that printed nothing ends with nothing
    expect(run([open("c3"), chunk("c3", ""), exit("c3", "completed", 0)]).at(-1)).toEqual({
      type: "tool-end",
      toolId: "c3",
      output: "",
      isError: false,
    });
  });

  test("a failed command ends as an error with what it printed, and an exit code alone is one too", () => {
    expect(
      run([
        open("c1"),
        chunk("c1", "line 0\n"),
        whole("c1", "Exit code 3\nline 0\nline 1"),
        exit("c1", "failed", 3),
      ]).at(-1),
    ).toEqual({ type: "tool-end", toolId: "c1", output: "```\nExit code 3\nline 0\nline 1\n```", isError: true });
    expect(run([open("c2"), chunk("c2", "no\n"), exit("c2", "completed", 2)]).at(-1)).toMatchObject({ isError: true });
    // no code is no verdict: the status says how it went
    expect(run([open("c3"), chunk("c3", "ok\n"), exit("c3", "completed", null)]).at(-1)).toMatchObject({
      isError: false,
    });
  });

  test("a call closed without a result keeps what it printed above the sentence that closed it", () => {
    const closed: SessionUpdate = {
      sessionUpdate: "tool_call_update",
      toolCallId: "c1",
      status: "failed",
      content: [{ type: "content", content: { type: "text", text: "Claude stopped this tool call before it ran." } }],
      _meta: { terminal_exit: { terminal_id: "c1", exit_code: null, signal: null } },
    };
    expect(run([open("c1"), chunk("c1", "half\n"), closed]).at(-1)).toEqual({
      type: "tool-end",
      toolId: "c1",
      output: "```\nhalf\n```\nClaude stopped this tool call before it ran.",
      isError: true,
    });
  });

  test("a command sent to the background is read off the channel, and its late exit says nothing", () => {
    const started =
      "Command running in background with ID: b1. Output is being written to: /t/claude-501/-wt/s1/tasks/b1.output. You will be notified when it completes.";
    const updates: SessionUpdate[] = [
      open("c1", { command: "bun run check", run_in_background: true }),
      chunk("c1", started),
      // the terminal runs on with the task, so the result carries no exit
      { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" },
    ];
    const taken: unknown[] = [];
    const memos: ToolMemos = new Map();
    const take = (u: SessionUpdate) =>
      mapUpdate(u, memos, "t", undefined, (toolId, start) => {
        taken.push([toolId, start]);
        return true;
      });
    expect(updates.flatMap(take).at(-1)).toEqual({ type: "tool-update", toolId: "c1", background: true });
    expect(taken).toEqual([["c1", { taskId: "b1", file: "/t/claude-501/-wt/s1/tasks/b1.output" }]]);
    // the notice is not the command's output, and the row is the tail's from here
    expect(printedSince("c1", memos.get("c1")!)).toBeNull();
    // the task ended: the adapter exits the terminal, with no code
    const late: SessionUpdate = {
      sessionUpdate: "tool_call_update",
      toolCallId: "c1",
      _meta: { terminal_exit: { terminal_id: "c1", exit_code: null, signal: null } },
    };
    expect(take(late)).toEqual([]);
  });

  test("Codex's form: chunks as the command prints, the last of them on the update that ends it", () => {
    const start = (toolCallId: string, kind: "execute" | "read"): SessionUpdate => ({
      sessionUpdate: "tool_call",
      toolCallId,
      name: "exec_command",
      kind,
      title: "ls",
      status: "in_progress",
      rawInput: { command: "ls" },
    });
    const memos: ToolMemos = new Map();
    run([start("e1", "execute"), chunk("e1", "line 1\n"), chunk("e1", "line 2\n")], memos);
    expect(printedSince("e1", memos.get("e1")!)).toEqual({ toolId: "e1", text: "line 1\nline 2\n" });
    expect(run([exit("e1", "completed", 0)], memos)).toEqual([
      { type: "tool-end", toolId: "e1", output: "```console\nline 1\nline 2\n```", isError: false },
    ]);
    // a quick command: output, exit and status in one update
    const quick: SessionUpdate = {
      sessionUpdate: "tool_call_update",
      toolCallId: "e2",
      status: "completed",
      _meta: {
        terminal_output_delta: { terminal_id: "e2", data: "hello\n" },
        terminal_exit: { terminal_id: "e2", exit_code: 0, signal: null },
      },
    };
    expect(run([start("e2", "execute"), quick]).at(-1)).toEqual({
      type: "tool-end",
      toolId: "e2",
      output: "```console\nhello\n```",
      isError: false,
    });
    // a command with no terminal says how it went as a raw exit code, which is not its output
    const listing = (code: number, data?: string): SessionUpdate => ({
      sessionUpdate: "tool_call_update",
      toolCallId: "e3",
      status: code === 0 ? "completed" : "failed",
      rawOutput: { exit_code: code },
      ...(data ? { _meta: { terminal_output_delta: { terminal_id: "e3", data } } } : {}),
    });
    expect(run([start("e3", "read"), listing(1, "ls: /x: No such file or directory\n")]).at(-1)).toEqual({
      type: "tool-end",
      toolId: "e3",
      output: "```\nls: /x: No such file or directory\n```",
      isError: true,
    });
    expect(run([start("e3", "read"), listing(0)]).at(-1)).toEqual({
      type: "tool-end",
      toolId: "e3",
      output: "",
      isError: false,
    });
  });

  test("a long command's row ends with the end of what it printed", () => {
    const lines = Array.from({ length: 1000 }, (_, i) => `line ${i}\n`).join("");
    const ended = run([open("c1"), whole("c1", lines), exit("c1", "completed", 0)]).at(-1) as { output: string };
    const cut = lines.trimEnd().length - 4000;
    expect(ended.output.startsWith(`\`\`\`console\n… (${cut} earlier chars)\n`)).toBe(true);
    expect(ended.output.endsWith("line 998\nline 999\n```")).toBe(true);
  });

  test("a command that outran the cap still ends its row with the last it printed", () => {
    const memos: ToolMemos = new Map();
    const ended = run(
      [
        open("c1"),
        chunk("c1", "a".repeat(150_000)),
        chunk("c1", "b".repeat(150_000)),
        chunk("c1", "the end\n"),
        exit("c1", "completed", 0),
      ],
      memos,
    ).at(-1) as { output: string };
    // 300,007 characters printed once the last newline is trimmed, and the row keeps 4000
    expect(ended.output).toBe(`\`\`\`console\n… (296007 earlier chars)\n${"b".repeat(3993)}the end\n\`\`\``);
    expect(memos.get("c1")).not.toHaveProperty("past");
    expect(memos.get("c1")).not.toHaveProperty("over");
  });

  describe("a command that prints fences of its own", () => {
    const ticks = (n: number) => "`".repeat(n);
    const ended = (printed: string, status: "completed" | "failed" = "completed") =>
      (
        run([open("c1"), whole("c1", printed), exit("c1", status, status === "failed" ? 1 : 0)]).at(-1) as {
          output: string;
        }
      ).output;

    test("a triple fence opening a line: the row's fence is one longer, at both ends", () => {
      const readme = `# readme\n${ticks(3)}sh\nbun install\n${ticks(3)}\nthen run it`;
      expect(ended(`${readme}\n`)).toBe(`${ticks(4)}console\n${readme}\n${ticks(4)}`);
      // a failed command's plain block the same
      expect(ended(`${readme}\n`, "failed")).toBe(`${ticks(4)}\n${readme}\n${ticks(4)}`);
    });

    test("a fence indented by up to three spaces counts, as markdown closes on one; by four it is code", () => {
      for (const indent of [" ", "  ", "   "]) {
        const list = `- step\n${indent}${ticks(3)}\n${indent}ls\n${indent}${ticks(3)}`;
        expect(ended(list)).toBe(`${ticks(4)}console\n${list}\n${ticks(4)}`);
      }
      const code = `- step\n    ${ticks(3)}\n    ls`;
      expect(ended(code)).toBe(`${ticks(3)}console\n${code}\n${ticks(3)}`);
      // backticks inside a line open nothing
      expect(ended(`run ${ticks(3)}ls${ticks(3)} here`)).toBe(
        `${ticks(3)}console\nrun ${ticks(3)}ls${ticks(3)} here\n${ticks(3)}`,
      );
    });

    test("a longer fence: the row's is longer than the longest", () => {
      const nested = `${ticks(5)}md\n${ticks(3)}sh\nls\n${ticks(3)}\n${ticks(5)}`;
      expect(ended(nested)).toBe(`${ticks(6)}console\n${nested}\n${ticks(6)}`);
    });

    test("a cut output is fenced for what the row keeps", () => {
      // the fence scrolled off with the start of the output: nothing left to outrun
      const early = `${ticks(5)}\n${"x".repeat(5000)}`;
      expect(ended(early)).toBe(`${ticks(3)}console\n… (1006 earlier chars)\n${"x".repeat(4000)}\n${ticks(3)}`);
      // one in the end the row keeps closes on the same length it opened with
      const late = `${"x".repeat(5000)}\n${ticks(4)}\nend`;
      expect(ended(late)).toBe(`${ticks(5)}console\n… (1009 earlier chars)\n${late.slice(-4000)}\n${ticks(5)}`);
      // the cut lands inside a line, on a run of backticks that opened nothing until then
      const inline = `${"x".repeat(100)} ${ticks(4)}${"y".repeat(3996)}`;
      expect(ended(inline)).toBe(
        `${ticks(5)}console\n… (101 earlier chars)\n${ticks(4)}${"y".repeat(3996)}\n${ticks(5)}`,
      );
    });
  });

  test("a command that prints without end stops adding to its row at the cap", () => {
    const memos: ToolMemos = new Map();
    run([open("c1"), chunk("c1", "a".repeat(150_000)), chunk("c1", "b".repeat(150_000)), chunk("c1", "c")], memos);
    expect(memos.get("c1")?.printed).toHaveLength(200_000);
    // the whole output again starts the count over: it is what the adapter holds now
    run([whole("c1", "tail\n")], memos);
    expect(memos.get("c1")?.printed).toBe("tail\n");
  });
});

describe("summarizeToolOutput / truncate / stop reasons", () => {
  test("content wins over rawOutput; object rawOutput picks a known text field, else JSON", () => {
    expect(summarizeToolOutput([{ type: "content", content: { type: "text", text: "c" } }], "raw")).toBe("c");
    expect(summarizeToolOutput([], { formatted_output: "f", output: "o" })).toBe("f");
    expect(summarizeToolOutput([], { n: 1 })).toBe('{\n "n": 1\n}');
    expect(summarizeToolOutput([], { exit_code: 0 })).toBe("");
    expect(summarizeToolOutput([], undefined)).toBe("");
  });
  test("a picture is the output: the raw result behind it (the same picture as base64) is not printed", () => {
    const image = {
      type: "content" as const,
      content: { type: "image" as const, data: "iVBOR", mimeType: "image/png" },
    };
    const raw = [{ type: "image", source: { type: "base64", data: "iVBOR" } }];
    expect(summarizeToolOutput([image], raw)).toBe("");
    expect(summarizeToolOutput([image, { type: "content", content: { type: "text", text: "1 file" } }], raw)).toBe(
      "1 file",
    );
  });
  test("truncate keeps the head and says how much is missing", () => {
    expect(truncate("x".repeat(4010))).toMatch(/… \(10 more chars\)$/);
  });
  test("truncateEnd keeps the end, says how much came before it, and cuts inside a fence", () => {
    expect(truncateEnd("short")).toBe("short");
    expect(truncateEnd(`${"x".repeat(4010)}end`)).toBe(`… (13 earlier chars)\n${"x".repeat(3997)}end`);
    expect(truncateEnd(`\`\`\`console\n${"x".repeat(4010)}end\n\`\`\``)).toBe(
      `\`\`\`console\n… (13 earlier chars)\n${"x".repeat(3997)}end\n\`\`\``,
    );
    // what was let go before the text got here is counted with what is cut now
    expect(truncateEnd("end", 4000, 7)).toBe("… (7 earlier chars)\nend");
    // a block in a longer fence closes on the length it opened with
    const ticks = (n: number) => "`".repeat(n);
    expect(truncateEnd(`${ticks(5)}console\n${"x".repeat(4000)}\n${ticks(3)}\nend\n${ticks(5)}`)).toBe(
      `${ticks(5)}console\n… (8 earlier chars)\n${"x".repeat(3992)}\n${ticks(3)}\nend\n${ticks(5)}`,
    );
    // and on a longer one where the cut opened a line with as many
    expect(truncateEnd(`${ticks(3)}\n${"x".repeat(10)}${ticks(3)}${"y".repeat(3997)}\n${ticks(3)}`)).toBe(
      `${ticks(4)}\n… (10 earlier chars)\n${ticks(3)}${"y".repeat(3997)}\n${ticks(4)}`,
    );
  });
  test("a command with no terminal keeps the end of its output; a read keeps the start", () => {
    const call = (kind: "execute" | "read"): SessionUpdate => ({
      sessionUpdate: "tool_call",
      toolCallId: "o1",
      title: "x",
      kind,
      status: "completed",
      rawOutput: { output: `start${"x".repeat(4000)}end` },
    });
    const output = (kind: "execute" | "read") => (run([call(kind)]).at(-1) as { output: string }).output;
    expect(output("execute")).toBe(`… (8 earlier chars)\n${"x".repeat(3997)}end`);
    expect(output("read")).toBe(`start${"x".repeat(3995)}\n… (8 more chars)`);
  });
  test("cancelled reads as interrupted, others pass through", () => {
    expect(mapStopReason("cancelled")).toBe("interrupted");
    expect(mapStopReason("end_turn")).toBe("end_turn");
  });
});

describe("network asks", () => {
  // the shape the Claude adapter sends: no `name`, the tool's name in the meta and as the title
  const call = (name: string): SessionUpdate => ({
    _meta: { claudeCode: { toolName: name } },
    sessionUpdate: "tool_call",
    toolCallId: "n1",
    title: name,
    kind: "other",
    status: "pending",
    rawInput: { host: "fonts.googleapis.com" },
    content: [],
  });
  const ask = (name = "SandboxNetworkAccess"): RequestPermissionRequest => ({
    sessionId: "s",
    toolCall: { toolCallId: "n1", name, title: "fonts.googleapis.com", kind: "other" },
    options: [
      { optionId: "yes", name: "Yes", kind: "allow_once" },
      { optionId: "no", name: "No", kind: "reject_once" },
    ],
  });
  const chose = (optionId: string): RequestPermissionResponse => ({ outcome: { outcome: "selected", optionId } });

  test("the row reads as the host under the fetch glyph, not as the check's name", () => {
    expect(run([call("SandboxNetworkAccess")])).toEqual([
      {
        type: "tool-start",
        toolId: "n1",
        name: "",
        input: { host: "fonts.googleapis.com" },
        kind: "fetch",
        title: "fonts.googleapis.com",
      },
    ]);
  });

  test("the answer ends the row once: allowed, or refused as an error", () => {
    const memos: ToolMemos = new Map();
    run([call("SandboxNetworkAccess")], memos);
    expect(endOfAsk(ask(), chose("yes"), memos)).toEqual({
      type: "tool-end",
      toolId: "n1",
      output: "allowed",
      isError: false,
    });
    expect(endOfAsk(ask(), chose("yes"), memos)).toBeNull();

    const refused: ToolMemos = new Map();
    run([call("SandboxNetworkAccess")], refused);
    expect(endOfAsk(ask(), chose("no"), refused)).toMatchObject({ output: "refused", isError: true });
    const cancelled: ToolMemos = new Map();
    run([call("SandboxNetworkAccess")], cancelled);
    expect(endOfAsk(ask(), { outcome: { outcome: "cancelled" } }, cancelled)).toMatchObject({ isError: true });
  });

  test("any other request leaves its call to the tool that runs it", () => {
    const memos: ToolMemos = new Map();
    run([call("Bash")], memos);
    expect(endOfAsk(ask("Bash"), chose("yes"), memos)).toBeNull();
    expect(memos.get("n1")?.ended).toBe(false);
  });
});

describe("tool searches", () => {
  // the shape the Claude adapter sends for a ToolSearch: no `name`, the loader's name as the title
  // and in the meta, kind `other`, and the query only in the input update that follows
  const start: SessionUpdate = {
    _meta: { claudeCode: { toolName: "ToolSearch" } },
    sessionUpdate: "tool_call",
    toolCallId: "t1",
    title: "ToolSearch",
    kind: "other",
    status: "pending",
    rawInput: {},
  };
  const input = (query: string): SessionUpdate => ({
    _meta: { claudeCode: { toolName: "ToolSearch" } },
    sessionUpdate: "tool_call_update",
    toolCallId: "t1",
    title: "ToolSearch",
    rawInput: { query, max_results: 2 },
    content: [],
  });

  test("the row is a plain-dot sentence saying the tools it loaded once they arrive, never the loader's name", () => {
    const memos: ToolMemos = new Map();
    expect(run([start, input("select:WebSearch,WebFetch")], memos)).toEqual([
      { type: "tool-start", toolId: "t1", name: "ToolSearch", input: {}, kind: "other", title: "loading a tool" },
      {
        type: "tool-update",
        toolId: "t1",
        title: "loaded WebSearch, WebFetch",
        input: { query: "select:WebSearch,WebFetch", max_results: 2 },
      },
    ]);
    expect(memos.get("t1")?.writing).toBe(false);
  });

  test("an MCP tool loaded is said as its server and its words, not its wire name", () => {
    expect(run([start, input("select:mcp__Amplitude__search_amp_entities,WebFetch")]).at(-1)).toMatchObject({
      title: "loaded Amplitude search amp entities, WebFetch",
    });
  });

  test("a keyword query reads as what was looked for, as typed", () => {
    expect(run([start, input("  notebook jupyter ")]).at(-1)).toMatchObject({
      title: "looked for a tool: notebook jupyter",
    });
  });

  test("until the query is in, the call is being written, so a cut-off one is ended", () => {
    const memos: ToolMemos = new Map();
    run([start], memos);
    expect(memos.get("t1")?.writing).toBe(true);
    expect(run([{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "so" } }], memos)).toEqual([
      { type: "tool-end", toolId: "t1", cut: true },
      { type: "text-delta", text: "so" },
    ]);
  });
});

describe("handoff", () => {
  test("Toyon's own tool folds to its bare name in every spelling, and another server's is left alone", () => {
    const named = (name: string) =>
      run([{ sessionUpdate: "tool_call", toolCallId: "x", name, title: name, kind: "other", status: "pending" }])[0];
    expect(named("toyon/handoff")).toMatchObject({ name: "handoff", title: "handoff" });
    expect(named("mcp__toyon__handoff")).toMatchObject({ name: "handoff" });
    expect(named("mcp__other__handoff")).toMatchObject({ name: "mcp__other__handoff" });
  });

  test("any tool of Toyon's folds to its bare name: titled as the adapter did, else as the name", () => {
    const call = (title: string): SessionUpdate => ({
      sessionUpdate: "tool_call",
      toolCallId: "d1",
      name: "mcp__toyon__design_check",
      title,
      kind: "other",
      status: "pending",
    });
    expect(run([call("mcp__toyon__design_check")])[0]).toMatchObject({
      name: "design_check",
      title: "design_check",
      kind: "other",
    });
    expect(run([call("Check #ff0000 for a token")])[0]).toMatchObject({
      name: "design_check",
      title: "Check #ff0000 for a token",
    });
    // the adapter's update repeats its own spelling; the folded name holds
    const memos: ToolMemos = new Map();
    run([call("mcp__toyon__design_check")], memos);
    run(
      [{ sessionUpdate: "tool_call_update", toolCallId: "d1", name: "mcp__toyon__design_check", content: [] }],
      memos,
    );
    expect(memos.get("d1")?.name).toBe("design_check");
  });
});

describe("an MCP call's title", () => {
  const call = (name: string, title: string): SessionUpdate => ({
    sessionUpdate: "tool_call",
    toolCallId: "m1",
    name,
    title,
    kind: "other",
    status: "pending",
  });

  test("the adapter's respelling of the wire name folds back to the name, so the row reads server and tool", () => {
    const name = "mcp__Amplitude__search_amp_entities";
    expect(run([call(name, "Amplitude: search_amp_entities")])[0]).toMatchObject({ name, title: name });
    // a sentence about the call is the call's own, and stays
    expect(run([call(name, "Search for the signup funnel")])[0]).toMatchObject({
      name,
      title: "Search for the signup funnel",
    });
    // a tool that is no MCP server's keeps a title of that shape
    expect(run([call("Read", "notes: read")])[0]).toMatchObject({ name: "Read", title: "notes: read" });
  });

  test("an update repeating the respelling refines nothing", () => {
    const name = "mcp__Amplitude__search_amp_entities";
    const memos: ToolMemos = new Map();
    run([call(name, "Amplitude: search_amp_entities")], memos);
    run(
      [{ sessionUpdate: "tool_call_update", toolCallId: "m1", name, title: "Amplitude: search_amp_entities" }],
      memos,
    );
    expect(memos.get("m1")?.title).toBe(name);
  });

  test("Toyon's own tool keeps its bare name under the respelling, on the call and on its updates", () => {
    const name = "mcp__toyon__design_check";
    const memos: ToolMemos = new Map();
    expect(run([call(name, "toyon: design_check")], memos)[0]).toMatchObject({
      name: "design_check",
      title: "design_check",
    });
    run([{ sessionUpdate: "tool_call_update", toolCallId: "m1", name, title: "toyon: design_check" }], memos);
    expect(memos.get("m1")?.title).toBe("design_check");
    run([{ sessionUpdate: "tool_call_update", toolCallId: "m1", name, title: name }], memos);
    expect(memos.get("m1")?.title).toBe("design_check");
  });
});

describe("mapCommands", () => {
  test("lifts the hint out of the input, defaults a missing description", () => {
    expect(mapCommands([{ name: "review", description: "look at a PR", input: { hint: "<pr>" } }])).toEqual([
      { name: "review", description: "look at a PR", hint: "<pr>" },
    ]);
    expect(mapCommands([{ name: "ship" } as never])).toEqual([{ name: "ship", description: "" }]);
  });

  test("keeps an MCP name verbatim: the adapter re-expands it on the way back", () => {
    expect(mapCommands([{ name: "mcp:linear:issue", description: "" }])[0]!.name).toBe("mcp:linear:issue");
  });

  test("drops nameless entries and caps a flood", () => {
    expect(mapCommands([{ name: "", description: "" }])).toEqual([]);
    expect(mapCommands([{ name: "x".repeat(200), description: "" }])).toEqual([]);
    const many = Array.from({ length: 400 }, (_, i) => ({ name: `c${i}`, description: "" }));
    expect(mapCommands(many)).toHaveLength(300);
  });

  test("keeps the first of two commands with one name", () => {
    expect(
      mapCommands([
        { name: "review", description: "user" },
        { name: "ship", description: "" },
        { name: "review", description: "project" },
      ]),
    ).toEqual([
      { name: "review", description: "user" },
      { name: "ship", description: "" },
    ]);
  });
});
