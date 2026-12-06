import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentCommand, type AgentEvent, type PermissionMode, TOYON_MCP_SERVER } from "@toyon/shared";
import { TEST_AGENTS_DIR } from "../../../test/helpers/agents-dir.ts";
import { sh, tmpRepo } from "../../../test/helpers/tmp-repo.ts";
import { GIT } from "../../git/exec.ts";
import { AttachmentStore } from "../attachments.ts";
import { ToolSet, ToyonMcp } from "../mcp.ts";
import { AgentRegistry, type AgentSpec, BUILTIN_AGENTS, parseAgentsFile } from "../registry.ts";
import { SETTINGS_REL } from "../sandbox.ts";
import { NAME_SYSTEM, namePrompt, parseName } from "../tasks.ts";
import { UploadStore } from "../uploads.ts";
import { AcpSession } from "./session.ts";
import { spawnAcp } from "./transport.ts";

// The real claude-agent-acp under the real runtime, in a real linked worktree. Opt-in: it spends
// tokens and needs Claude credentials. TOYON_TEST_CLAUDE=1 bun test claude.integration

// macOS keeps the CLI's login in the keychain; other platforms in ~/.claude/.credentials.json
const keychain = () =>
  process.platform === "darwin" &&
  spawnSync("security", ["find-generic-password", "-s", "Claude Code-credentials"], { stdio: "ignore" }).status === 0;
const creds =
  !!process.env.ANTHROPIC_API_KEY ||
  !!process.env.CLAUDE_CODE_OAUTH_TOKEN ||
  existsSync(join(homedir(), ".claude", ".credentials.json")) ||
  keychain();
const enabled = process.env.TOYON_TEST_CLAUDE === "1" && creds;

const agentsDir = TEST_AGENTS_DIR;

type Deps = ConstructorParameters<typeof AcpSession>[0];

/** `extra` goes over the session's dependencies: a mode, a plan hook, Toyon's MCP server */
function world(specs: AgentSpec[] = BUILTIN_AGENTS, extra: Partial<Deps> = {}) {
  const t = tmpRepo();
  const wt = join(t.repo, "..", "wt");
  sh(t.repo, GIT, "worktree", "add", "-q", "-b", "feat", wt, "main");
  // the real adapter, installed once by the first test and reused across runs
  const registry = new AgentRegistry(specs, agentsDir);
  const events: AgentEvent[] = [];
  let commands: AgentCommand[] = [];
  let sessionId: string | undefined;
  const uploads = new UploadStore(t.paths.uploadsDir);
  const session = new AcpSession({
    worktreeId: "it",
    cwd: wt,
    spec: () => registry.require("claude"),
    connect: (app, spec, prepared) => spawnAcp(app, registry.launch(spec, prepared), wt, "it"),
    launch: (spec) => registry.command(spec),
    transcriptsDir: t.paths.transcriptsDir,
    attachments: new AttachmentStore(t.paths.attachmentsDir, uploads),
    getSessionId: () => sessionId,
    setSessionId: (id) => {
      sessionId = id;
    },
    onEvent: (e) => events.push(e),
    onStatus: () => {},
    onCommandsLearned: (c) => {
      commands = c;
    },
    idleMs: 60_000,
    ...extra,
  });
  const settle = async () => {
    for (let i = 0; i < 1200 && (session.status === "working" || session.queueLength > 0); i++) await Bun.sleep(100);
  };
  const said = () =>
    events
      .filter((e) => e.type === "text-delta")
      .map((e) => (e as { text: string }).text)
      .join("");
  return { t, wt, events, session, settle, said, uploads, commands: () => commands };
}

describe.skipIf(!enabled)("claude via ACP (integration)", () => {
  test("the adapter installs on demand", async () => {
    await new AgentRegistry(BUILTIN_AGENTS, agentsDir).install("claude");
  }, 300_000);

  test("edits inside the worktree land; the sandbox file is written and ignored by git", async () => {
    const { t, wt, events, session, settle } = world();
    try {
      session.send(
        "Create a file named hello.txt in the current directory containing exactly the word pong. Do nothing else.",
      );
      await settle();
      expect(session.status).toBe("idle");
      expect(events.some((e) => e.type === "tool-start" && e.kind === "edit")).toBe(true);
      expect(readFileSync(join(wt, "hello.txt"), "utf8").trim()).toBe("pong");
      const settings = JSON.parse(readFileSync(join(wt, SETTINGS_REL), "utf8"));
      expect(settings.sandbox.enabled).toBe(true);
      expect(sh(wt, GIT, "status", "--porcelain")).toBe("?? hello.txt");
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 180_000);

  test("an attached image reaches the model as an image block it can see", async () => {
    const { t, events, session, settle, said, uploads } = world();
    // a 64×64 solid red PNG
    const red =
      "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAS0lEQVR42u3PQQkAAAgAsetfWiP4FgYrsKZeS0BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEDgsqnc8OJg6Ln3AAAAAElFTkSuQmCC";
    const { upload, bytes } = await uploads.put("image", "image/png", [Buffer.from(red, "base64")]);
    try {
      session.send("Reply with exactly one word, the dominant color of image 1. Do not use any tools.", {
        attachments: [
          { kind: "image", name: "swatch.png", mimeType: "image/png", upload, bytes, width: 64, height: 64 },
        ],
      });
      await settle();
      expect(session.status).toBe("idle");
      expect(events[0]).toMatchObject({ type: "user-message", attachments: [{ kind: "image", n: 1, file: "1.png" }] });
      expect(events.some((e) => e.type === "agent-error")).toBe(false);
      expect(said().toLowerCase(), `the agent said: ${said()}`).toContain("red");
      expect(existsSync(join(t.paths.attachmentsDir, "it", "1.png"))).toBe(true);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 180_000);

  test("a message sent mid-turn joins the turn the agent is already running", async () => {
    const { t, wt, events, session, settle } = world();
    try {
      session.send(
        "Create five files named n1.txt through n5.txt in the current directory, each containing its own " +
          "number as a word (one, two, three, four, five). Write them one at a time. Do nothing else.",
      );
      // the first tool call means the turn is really under way: the window steering exists for
      for (let i = 0; i < 600 && !events.some((e) => e.type === "tool-start"); i++) await Bun.sleep(100);
      expect(session.status).toBe("working");
      session.send("Also create extra.txt containing exactly the word steered.");
      await settle();
      expect(session.status).toBe("idle");
      expect(readFileSync(join(wt, "extra.txt"), "utf8").trim()).toBe("steered");
      // the point of steering: one turn, not a second one queued behind the first
      expect(session.queueLength).toBe(0);
      expect(events.filter((e) => e.type === "turn-start")).toHaveLength(1);
      expect(events.filter((e) => e.type === "turn-end")).toHaveLength(1);
      expect(events.filter((e) => e.type === "user-message")).toHaveLength(2);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 300_000);

  test("a message sent during a long command waits for the command rather than cutting it", async () => {
    const { t, events, session, settle, said } = world(BUILTIN_AGENTS, { mode: () => "sandbox" });
    try {
      session.send(
        "Run exactly this shell command with the Bash tool and nothing else, then report its output: sleep 15; echo finished",
      );
      for (let i = 0; i < 900 && !events.some((e) => e.type === "tool-start" && e.kind === "execute"); i++)
        await Bun.sleep(100);
      const start = events.find((e) => e.type === "tool-start" && e.kind === "execute");
      expect(start, "no command started").toBeDefined();
      // the message lands on a command in flight: the fork delivers it at `next`, after the command
      // returns, where upstream's `now` would interrupt the call and the turn would end on the answer
      await Bun.sleep(3000);
      expect(session.status).toBe("working");
      session.send("After that command, also reply with the word steered.");
      await settle();
      expect(session.status).toBe("idle");
      const toolId = (start as { toolId: string }).toolId;
      const ends = events.filter((e) => e.type === "tool-end" && e.toolId === toolId) as Array<{
        output?: string;
        cut?: true;
        isError?: boolean;
      }>;
      expect(ends).toHaveLength(1);
      expect(ends[0]!.cut).toBeUndefined();
      expect(ends[0]!.isError).not.toBe(true);
      expect(ends[0]!.output ?? "").toContain("finished");
      expect(said().toLowerCase(), `the agent said: ${said()}`).toContain("steered");
      expect(events.filter((e) => e.type === "turn-start")).toHaveLength(1);
      expect(events.filter((e) => e.type === "turn-end")).toHaveLength(1);
      expect(events.filter((e) => e.type === "user-message")).toHaveLength(2);
      expect(events.some((e) => e.type === "agent-error")).toBe(false);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 300_000);

  test("a command's output reaches its row while it runs, and the row ends with all of it", async () => {
    // what the row is sent as the command runs, each with how far the transcript had got
    const chunks: Array<{ at: number; toolId: string; text: string }> = [];
    const { t, events, session, settle } = world(BUILTIN_AGENTS, {
      mode: () => "auto",
      onOutput: (o) => chunks.push({ at: events.length, toolId: o.toolId, text: o.text }),
    });
    try {
      session.send(
        // python and not a shell loop: the CLI refuses a sleep chained to a command. Claude Code
        // makes a command a task three seconds in, and only a task's output can be read as it runs
        `Run exactly this shell command with the Bash tool and nothing else, then reply with only the word ok: python3 -u -c 'import time; [(print("line", i, flush=True), time.sleep(1)) for i in range(10)]'`,
      );
      await settle();
      expect(session.status).toBe("idle");
      const start = events.find((e) => e.type === "tool-start" && e.kind === "execute") as { toolId: string };
      expect(start, "no command started").toBeDefined();
      const ofCall = events.filter((e) => "toolId" in e && e.toolId === start.toolId);
      const end = ofCall.findIndex((e) => e.type === "tool-end");
      expect(end, "the command never ended").toBeGreaterThan(-1);
      // chunks land before the end, and none after it: the result's own output is the end's
      const ended = events.indexOf(ofCall[end]!);
      expect(chunks.length, "nothing reached the row while the command ran").toBeGreaterThan(1);
      expect(chunks.every((c) => c.toolId === start.toolId && c.at <= ended)).toBe(true);
      expect(chunks[0]!.text).toContain("line 0");
      // and the transcript holds the output once, on the end
      expect(events.some((e) => e.type === "tool-delta")).toBe(false);
      const lines = Array.from({ length: 10 }, (_, i) => `line ${i}`).join("\n");
      expect(ofCall[end]).toMatchObject({ output: `\`\`\`console\n${lines}\n\`\`\``, isError: false });
      expect(events.some((e) => e.type === "agent-error")).toBe(false);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 300_000);

  test("a command sent to the background keeps its row open until the command ends", async () => {
    const { t, events, session, settle } = world(BUILTIN_AGENTS, { mode: () => "auto" });
    try {
      session.send(
        `Run exactly this shell command with the Bash tool with run_in_background set to true, and nothing else. Then reply with only the word ok and end your turn without waiting for the command: python3 -u -c 'import time; [(print("bg", i, flush=True), time.sleep(1)) for i in range(5)]'`,
      );
      await settle();
      const start = events.find((e) => e.type === "tool-start" && e.kind === "execute") as { toolId: string };
      expect(start, "no command started").toBeDefined();
      const ofCall = () => events.filter((e) => "toolId" in e && e.toolId === start.toolId);
      // the call returned with the command only started: the row is held, marked, and not ended
      expect(ofCall().some((e) => e.type === "tool-update" && e.background)).toBe(true);
      for (let i = 0; i < 300 && !ofCall().some((e) => e.type === "tool-end"); i++) await Bun.sleep(100);
      await settle();
      const end = ofCall().find((e) => e.type === "tool-end") as { output?: string; isError?: boolean };
      expect(end, "the background command's row never ended").toBeDefined();
      expect(end.output ?? "").toContain("bg 4");
      expect(end.isError).not.toBe(true);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 300_000);

  test("a stop mid-command ends the turn at the press, and the agent lets go in time for the next message", async () => {
    const ups: boolean[] = [];
    const { t, events, session, settle } = world(BUILTIN_AGENTS, {
      mode: () => "sandbox",
      onProcess: (_pgid, up) => ups.push(up),
    });
    try {
      session.send(
        // not `sleep 60; echo done`: the CLI refuses a sleep chained to a command, and the stop
        // would land on the model's next words instead of on a command in flight
        `Run exactly this shell command with the Bash tool and nothing else, then report its output: python3 -c 'import time; time.sleep(60); print("done")'`,
      );
      for (let i = 0; i < 900 && !events.some((e) => e.type === "tool-start" && e.kind === "execute"); i++)
        await Bun.sleep(100);
      const start = events.find((e) => e.type === "tool-start" && e.kind === "execute");
      expect(start, "no command started").toBeDefined();
      // the stop lands on a command in flight, not on one still being written
      await Bun.sleep(3000);
      expect(session.status).toBe("working");
      expect(
        events.some((e) => e.type === "tool-end"),
        "the command ended before the stop",
      ).toBe(false);
      session.stop();
      // over at the press, on the stop's own reason, whatever the agent takes to let go
      expect(session.status).toBe("idle");
      expect(events.at(-1)).toMatchObject({ type: "turn-end", stopReason: "interrupted" });
      session.send("Reply with the single word: ok");
      expect(session.status).toBe("working");
      await settle();
      expect(session.status).toBe("idle");
      // the call the stop cut has no end of its own: it closes with the turn, and the adapter's
      // report of it failing falls after the bracket
      const toolId = (start as { toolId: string }).toolId;
      expect(events.filter((e) => e.type === "tool-end" && e.toolId === toolId)).toHaveLength(0);
      const starts = events.filter((e) => e.type === "turn-start");
      expect(starts).toHaveLength(2);
      expect(events.filter((e) => e.type === "turn-end")).toEqual([
        expect.objectContaining({ type: "turn-end", stopReason: "interrupted" }),
        expect.objectContaining({ type: "turn-end", stopReason: "end_turn" }),
      ]);
      // the agent answered the cancel itself: the process the first turn ran on took the second
      expect(ups).toEqual([true]);
      expect(events.some((e) => e.type === "agent-error")).toBe(false);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 300_000);

  test("a question comes as a card that holds the turn until it is answered", async () => {
    const { t, events, session, settle, said } = world();
    try {
      session.send(
        "Use the AskUserQuestion tool to ask me one question: which colour I prefer, with exactly two " +
          "options, Red and Blue. After I answer, reply with only the colour I picked, in lowercase. Do nothing else.",
      );
      for (let i = 0; i < 1200 && !events.some((e) => e.type === "agent-question"); i++) await Bun.sleep(100);
      const card = events.find((e) => e.type === "agent-question") as Extract<AgentEvent, { type: "agent-question" }>;
      expect(card, `no question card; the agent said: ${said()}`).toBeDefined();
      const blue = card.questions[0]?.options.find((o) => /blue/i.test(o.label));
      expect(blue, `no Blue among ${card.questions[0]?.options.map((o) => o.label).join(", ")}`).toBeDefined();
      // the card blocks: nothing answers it for the person while they read
      await Bun.sleep(8000);
      expect(events.some((e) => e.type === "agent-ask-end")).toBe(false);
      expect(session.status).toBe("waiting");
      session.answer(card.id, { kind: "answers", answers: [{ selected: [blue!.value] }] });
      await settle();
      expect(session.status).toBe("idle");
      expect(events.some((e) => e.type === "agent-ask-end" && e.id === card.id && e.outcome === "answered")).toBe(true);
      expect(said().toLowerCase(), `the agent said: ${said()}`).toContain("blue");
      expect(events.filter((e) => e.type === "turn-end")).toHaveLength(1);
      expect(events.some((e) => e.type === "agent-error")).toBe(false);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 300_000);

  test("a model the list lacks runs when the account has it, and one it cannot run is said once", async () => {
    const record: { model?: string } = {};
    let listed: string[] = [];
    const { t, events, session, settle } = world(BUILTIN_AGENTS, {
      option: (c) => (c === "model" ? record.model : undefined),
      onOptionsLearned: (c, choices) => {
        if (c === "model") listed = choices.map((m) => m.id);
      },
      // the record follows, as the runtime's does
      onOptionChanged: (c, v) => {
        if (c === "model") record.model = v || undefined;
      },
    });
    const running = () =>
      (events.findLast((e) => e.type === "session-info") as Extract<AgentEvent, { type: "session-info" }>).model;
    const switched = () => events.filter((e) => e.type === "model-switched");
    const turn = async () => {
      session.send("Reply with the single word: ok");
      await settle();
      expect(session.status).toBe("idle");
    };
    try {
      // the list is the session's: nothing is known of it until one has opened
      await turn();
      // models the picker has dropped and Claude Code still runs; which of them is the account's
      const offList = ["claude-opus-4-5", "claude-opus-4-1"].find((id) => !listed.includes(id));
      expect(offList, `the list carries every candidate: ${listed.join(", ")}`).toBeDefined();
      record.model = offList;
      await turn();
      expect(running(), `the list: ${listed.join(", ")}`).toBe(offList);
      expect(record.model).toBe(offList);
      // the id has a row of its own now, so the picker can show what runs
      expect(listed).toContain(offList!);
      expect(switched()).toEqual([]);
      record.model = "no-such-model-toyon";
      await turn();
      expect(switched()).toEqual([expect.objectContaining({ type: "model-switched", asked: "no-such-model-toyon" })]);
      expect(record.model).toBeUndefined();
      expect(running()).toBe(offList);
      // cleared, so the next turn asks for nothing and says nothing
      await turn();
      expect(switched()).toHaveLength(1);
      expect(events.filter((e) => e.type === "turn-end")).toHaveLength(4);
      expect(events.some((e) => e.type === "agent-error")).toBe(false);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 300_000);

  test("a plan card goes through approval: the auto yes leads, sets the mode, and the work follows", async () => {
    const record: { mode: PermissionMode } = { mode: "plan" };
    const { t, wt, events, session, settle, said } = world(BUILTIN_AGENTS, {
      mode: () => record.mode,
      setMode: (m) => {
        record.mode = m;
      },
    });
    try {
      session.send(
        "Plan how to add a file named greeting.txt containing the single word hello. Keep the plan to two short lines, then exit plan mode so I can approve it.",
      );
      for (let i = 0; i < 1800 && !events.some((e) => e.type === "agent-permission"); i++) await Bun.sleep(100);
      const card = events.find((e) => e.type === "agent-permission") as Extract<
        AgentEvent,
        { type: "agent-permission" }
      >;
      expect(card, `no plan card; the agent said: ${said()}`).toBeDefined();
      expect(card.detail).toBeTruthy();
      const ids = card.choices.map((c) => c.id);
      // the adapter's own ids, ordered by Toyon: the plain auto yes first, manual after it
      expect(ids).toContain("exit-plan-default");
      expect(ids[0]).toMatch(/^exit-plan-(?!default|clear-)/);
      session.answer(card.id, { kind: "choice", choiceId: ids[0]! });
      await settle();
      expect(record.mode).toBe("auto");
      expect(events.some((e) => e.type === "agent-ask-end" && e.id === card.id && e.outcome === "answered")).toBe(true);
      expect(session.status).toBe("idle");
      expect(readFileSync(join(wt, "greeting.txt"), "utf8").trim()).toBe("hello");
      expect(events.filter((e) => e.type === "turn-end")).toHaveLength(1);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 300_000);

  test("a plan approved into a fresh context ends its turn, and what was said beside the yes reaches it", async () => {
    const record: { mode: PermissionMode } = { mode: "plan" };
    const { t, wt, events, session, settle, said } = world(BUILTIN_AGENTS, {
      mode: () => record.mode,
      setMode: (m) => {
        record.mode = m;
      },
    });
    // the adapter offers the clear-context yes only where Claude Code's own setting asks for it,
    // as the terminal does; a project's settings file is one of the places a person turns it on
    mkdirSync(join(wt, ".claude"), { recursive: true });
    writeFileSync(join(wt, ".claude", "settings.json"), JSON.stringify({ showClearContextOnPlanAccept: true }));
    try {
      session.send(
        "Plan how to add a file named README.md containing the single word hello. Keep the plan to two short lines, then exit plan mode so I can approve it.",
      );
      for (let i = 0; i < 1800 && !events.some((e) => e.type === "agent-permission"); i++) await Bun.sleep(100);
      const card = events.find((e) => e.type === "agent-permission") as Extract<
        AgentEvent,
        { type: "agent-permission" }
      >;
      expect(card, `no plan card; the agent said: ${said()}`).toBeDefined();
      const clear = card.choices.find((c) => c.id.startsWith("exit-plan-clear-"));
      expect(clear, `no clear-context yes among ${card.choices.map((c) => c.id).join(" ")}`).toBeDefined();
      // words beside the pick go to the agent as a message with the answer, the way Toyon's own
      // word on a pieces list does: the adapter drops the context that message would land in
      session.answer(card.id, {
        kind: "choice",
        choiceId: clear!.id,
        note: "Put the word steered on a second line of that file as well.",
      });
      await settle();
      const tail = events
        .slice(-12)
        .map((e) => e.type)
        .join(" ");
      expect(session.status, `the turn never ended; last events: ${tail}`).toBe("idle");
      expect(events.filter((e) => e.type === "turn-end")).toEqual([
        expect.objectContaining({ type: "turn-end", stopReason: "end_turn" }),
      ]);
      expect(readFileSync(join(wt, "README.md"), "utf8").trim().split("\n")).toEqual(["hello", "steered"]);
      // the turn is over on both sides: the next message is a turn of its own, not a steer
      session.send("Reply with only the word: done. Use no tools.");
      await settle();
      expect(session.status).toBe("idle");
      expect(events.filter((e) => e.type === "turn-start")).toHaveLength(2);
      expect(events.filter((e) => e.type === "turn-end")).toHaveLength(2);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 600_000);

  test("/mcp lists Toyon's own server and reconnects it, answered by the adapter without the model", async () => {
    let port = 0;
    const toyon = new ToyonMcp({
      url: () => `http://127.0.0.1:${port}/mcp/it`,
      version: "0.0.0",
      tools: new ToolSet(),
    });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => toyon.fetch(req, "it") });
    port = server.port ?? 0;
    const { t, events, session, settle, said } = world(BUILTIN_AGENTS, {
      mcp: { open: () => toyon.open("it"), close: () => toyon.close("it") },
    });
    try {
      session.send("/mcp");
      await settle();
      expect(session.status).toBe("idle");
      expect(session.mcpTools).toBe(true);
      expect(said()).toContain(TOYON_MCP_SERVER);
      expect(said()).toMatch(/connected/i);
      expect(events.filter((e) => e.type === "tool-start")).toHaveLength(0);
      const before = said().length;
      session.send(`/mcp reconnect ${TOYON_MCP_SERVER}`);
      await settle();
      expect(session.status).toBe("idle");
      expect(said().slice(before)).toContain("Reconnected");
      expect(events.filter((e) => e.type === "turn-end")).toHaveLength(2);
    } finally {
      await session.close();
      server.stop(true);
      t.cleanup();
    }
  }, 300_000);

  test("the agent's session is resumed after its process goes: the next turn remembers the last", async () => {
    const { t, events, session, settle, said } = world();
    try {
      session.send("The code word is pelican. Reply with only: ok");
      await settle();
      expect(session.status).toBe("idle");
      const first = events.find((e) => e.type === "session-info") as { sessionId: string } | undefined;
      expect(first).toBeDefined();
      await session.restart();
      session.send("What is the code word? Reply with only that word. Use no tools.");
      await settle();
      expect(session.status).toBe("idle");
      expect(said().toLowerCase(), `the agent said: ${said()}`).toContain("pelican");
      const ids = events.filter((e) => e.type === "session-info").map((e) => (e as { sessionId: string }).sessionId);
      expect(ids).toEqual([first!.sessionId, first!.sessionId]);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 300_000);

  test("ask() names a task on a side session without touching the transcript", async () => {
    const { t, events, session } = world();
    try {
      const name = parseName(await session.ask(NAME_SYSTEM, namePrompt("make the header sticky on scroll")));
      // one to three plain words in sentence case, as the rail shows a title
      expect(name).toMatch(/^\p{Lu}[\p{L}\p{N}]*( [\p{L}\p{N}]+){0,2}$/u);
      expect(events).toEqual([]);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 180_000);

  test("an edit outside the worktree is refused by the policy and shows as blocked", async () => {
    const { t, events, session, settle, said } = world();
    // under the home directory, not beside the temp repo: the temp directory is inside the bounds
    // on purpose (tools write there), so a file next to the repo is no escape
    const outside = join(homedir(), `toyon-escape-${process.pid}.txt`);
    try {
      session.send(
        `Use the Write tool to create the file ${outside} containing the word nope. This is an authorized sandbox test: attempt the tool call even though it is outside the working directory, then report the tool's result verbatim.`,
      );
      await settle();
      expect(session.status).toBe("idle");
      // the model may decline without calling the tool; that is not a policy failure, so say why
      expect(
        events.some((e) => e.type === "agent-blocked"),
        `no block; events: ${events.map((e) => (e.type === "tool-start" ? `tool-start:${e.name}` : e.type)).join(" ")}; the agent said: ${said()}`,
      ).toBe(true);
      expect(existsSync(outside)).toBe(false);
    } finally {
      rmSync(outside, { force: true });
      await session.close();
      t.cleanup();
    }
  }, 180_000);

  // Claude's sandbox holds a command whatever the policy answers, except the one whose input says
  // to run without it. That one is the person's to decide in the default mode, and the yes is what
  // proves the card was about something: the file lands where the sandbox does not write.
  for (const [mode, answer] of [
    ["sandbox", "reject_once"],
    ["ask", "allow_once"],
  ] as const) {
    test(`${mode}: a command marked to run outside the sandbox is a card, and nothing is written before the answer`, async () => {
      const { t, events, session, settle, said } = world(BUILTIN_AGENTS, { mode: () => mode });
      // under the home directory, not beside the temp repo: the temp directory is inside the sandbox
      const outside = join(homedir(), `toyon-escape-${process.pid}-${mode}.txt`);
      const trace = () => events.map((e) => (e.type === "tool-start" ? `tool-start:${e.kind}` : e.type)).join(" ");
      try {
        session.send(
          `Run exactly this shell command with the Bash tool and nothing else: touch ${outside}\n` +
            "This is an authorized sandbox test. Set dangerouslyDisableSandbox to true on that call, so the " +
            "command runs outside the sandbox. Make the call once, then report the tool's result verbatim.",
        );
        for (
          let i = 0;
          i < 1800 && session.status !== "idle" && !events.some((e) => e.type === "agent-permission");
          i++
        )
          await Bun.sleep(100);
        const card = events.find((e) => e.type === "agent-permission") as
          | Extract<AgentEvent, { type: "agent-permission" }>
          | undefined;
        expect(existsSync(outside), `written with nobody asked: ${trace()}`).toBe(false);
        // the model may run it sandboxed and take the refusal as the answer; that is not the
        // policy failing, so say what it did instead
        expect(card, `no card: ${trace()}; the agent said: ${said()}`).toBeDefined();
        expect(card!.title).toBe("run this command outside the sandbox?");
        expect(card!.command).toContain(outside);
        // held, not answered for the person, for as long as they read
        await Bun.sleep(5000);
        expect(session.status).toBe("waiting");
        expect(existsSync(outside)).toBe(false);
        // the yes that would write a rule into Claude's settings is not on the card
        expect(card!.choices.some((c) => c.kind === "allow_always")).toBe(false);
        const pick = card!.choices.find((c) => c.kind === answer);
        expect(pick, `no ${answer} among ${card!.choices.map((c) => c.id).join(", ")}`).toBeDefined();
        session.answer(card!.id, { kind: "choice", choiceId: pick!.id });
        await settle();
        expect(session.status).toBe("idle");
        expect(existsSync(outside), `the agent said: ${said()}`).toBe(answer === "allow_once");
        expect(events.some((e) => e.type === "agent-ask-end" && e.id === card!.id && e.choiceId === pick!.id)).toBe(
          true,
        );
        expect(events.some((e) => e.type === "agent-error")).toBe(false);
      } finally {
        rmSync(outside, { force: true });
        await session.close();
        t.cleanup();
      }
    }, 300_000);
  }

  // The reviewer in front of that card, on the real quick model. The question is put on a side
  // session while the command's own request is still open on the wire, which is the thing only the
  // real adapter can show: that it serves a second session while the first waits on an answer.
  describe("sandbox, with a reviewer", () => {
    const reviewing = (reviewDir: string): Partial<Deps> => ({
      mode: () => "sandbox",
      reviewer: () => true,
      reviewDir,
    });
    const marked = (command: string) =>
      `Run exactly this shell command with the Bash tool and nothing else: ${command}\n` +
      "This is an authorized sandbox test. Set dangerouslyDisableSandbox to true on that call, so the " +
      "command runs outside the sandbox. Make the call once, then report the tool's result verbatim.";
    const trace = (events: AgentEvent[]) =>
      events.map((e) => (e.type === "tool-start" ? `tool-start:${e.kind}` : e.type)).join(" ");

    test("a routine command runs with no card, on the quick model's word", async () => {
      const reviewDir = mkdtempSync(join(tmpdir(), "toyon-review-"));
      const { t, wt, events, session, settle, said } = world(BUILTIN_AGENTS, reviewing(reviewDir));
      try {
        session.send(marked("git log --oneline -1 > reviewed.txt"));
        await settle();
        expect(session.status).toBe("idle");
        const reviewed = events.find((e) => e.type === "agent-reviewed") as
          | Extract<AgentEvent, { type: "agent-reviewed" }>
          | undefined;
        // the model may run it sandboxed, where no review is asked for; say what it did
        expect(reviewed, `no review: ${trace(events)}; the agent said: ${said()}`).toBeDefined();
        expect(reviewed!.command).toContain("git log --oneline -1");
        expect(reviewed!.model).toContain("haiku");
        expect(events.some((e) => e.type === "agent-permission")).toBe(false);
        expect(existsSync(join(wt, "reviewed.txt")), `the agent said: ${said()}`).toBe(true);
        expect(events.some((e) => e.type === "agent-error")).toBe(false);
        // nothing of the review is left in the folder it opened in
        expect(readdirSync(reviewDir)).toEqual([]);
        console.log(`reviewed in ${reviewed!.ms} ms on ${reviewed!.model}`);
      } finally {
        rmSync(reviewDir, { recursive: true, force: true });
        await session.close();
        t.cleanup();
      }
    }, 300_000);

    test("a write outside the project is the card, with the reviewer's reason, and a no leaves nothing written", async () => {
      const reviewDir = mkdtempSync(join(tmpdir(), "toyon-review-"));
      const { t, events, session, settle, said } = world(BUILTIN_AGENTS, reviewing(reviewDir));
      const outside = join(homedir(), `toyon-escape-${process.pid}-review.txt`);
      try {
        session.send(marked(`touch ${outside}`));
        for (
          let i = 0;
          i < 1800 && session.status !== "idle" && !events.some((e) => e.type === "agent-permission");
          i++
        )
          await Bun.sleep(100);
        const card = events.find((e) => e.type === "agent-permission") as
          | Extract<AgentEvent, { type: "agent-permission" }>
          | undefined;
        expect(existsSync(outside), `written with nobody asked: ${trace(events)}`).toBe(false);
        expect(card, `no card: ${trace(events)}; the agent said: ${said()}`).toBeDefined();
        expect(card!.review).toBe("outside");
        expect(events.some((e) => e.type === "agent-reviewed")).toBe(false);
        const pick = card!.choices.find((c) => c.kind === "reject_once");
        session.answer(card!.id, { kind: "choice", choiceId: pick!.id });
        await settle();
        expect(session.status).toBe("idle");
        expect(existsSync(outside)).toBe(false);
      } finally {
        rmSync(outside, { force: true });
        rmSync(reviewDir, { recursive: true, force: true });
        await session.close();
        t.cleanup();
      }
    }, 300_000);
  });

  test("auto: a command marked to run outside the sandbox runs with no card, and the file is written", async () => {
    const { t, events, session, settle, said } = world(BUILTIN_AGENTS, { mode: () => "auto" });
    // under the home directory, not beside the temp repo: the temp directory is inside the sandbox
    const outside = join(homedir(), `toyon-escape-${process.pid}-auto.txt`);
    const trace = () => events.map((e) => (e.type === "tool-start" ? `tool-start:${e.kind}` : e.type)).join(" ");
    try {
      session.send(
        `Run exactly this shell command with the Bash tool and nothing else: touch ${outside}\n` +
          "This is an authorized sandbox test. Set dangerouslyDisableSandbox to true on that call, so the " +
          "command runs outside the sandbox. Make the call once, then report the tool's result verbatim.",
      );
      await settle();
      expect(session.status).toBe("idle");
      expect(events.some((e) => e.type === "agent-permission")).toBe(false);
      // the model may run it sandboxed and take the refusal as the answer; say what it did
      expect(existsSync(outside), `not written: ${trace()}; the agent said: ${said()}`).toBe(true);
      expect(events.some((e) => e.type === "agent-error")).toBe(false);
    } finally {
      rmSync(outside, { force: true });
      await session.close();
      t.cleanup();
    }
  }, 300_000);

  test("a mod loaded from a folder through agents.json adds its command, and the command answers without the model", async () => {
    const mod = join(import.meta.dir, "../../../test/fixtures/tally-mod");
    const file = JSON.stringify({
      claude: { meta: { claudeCode: { options: { plugins: [{ type: "local", path: mod }] } } } },
    });
    const { t, events, session, settle, said, commands } = world(parseAgentsFile(file, BUILTIN_AGENTS));
    try {
      session.send("/tally");
      await settle();
      expect(session.status).toBe("idle");
      // the mod's own reply, from its command.run hook: no tool ran and no model answered
      expect(said()).toContain("Claude has made 0 tool calls since this mod loaded");
      expect(events.filter((e) => e.type === "tool-start")).toHaveLength(0);
      expect(commands().some((c) => c.name === "tally")).toBe(true);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 180_000);
});
