import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as acp from "@agentclientprotocol/sdk/unstable";
import type { AgentEvent, PermissionMode } from "@toyon/shared";
import { TEST_AGENTS_DIR } from "../../../test/helpers/agents-dir.ts";
import { sh, tmpRepo } from "../../../test/helpers/tmp-repo.ts";
import { GIT } from "../../git/exec.ts";
import { AttachmentStore } from "../attachments.ts";
import { AgentRegistry, BUILTIN_AGENTS } from "../registry.ts";
import { prepareLaunch } from "../sandbox.ts";
import { UploadStore } from "../uploads.ts";
import { AcpSession } from "./session.ts";
import { supportsSteering } from "./steering.ts";
import { spawnAcp } from "./transport.ts";

// The real codex-acp under the real runtime, in a real linked worktree: that steering is an
// extension both builtins speak, and the chat a pin bump has to prove, which is a stop, a question
// card and a plan handed to the build mode. Opt-in, it spends tokens:
// TOYON_TEST_CODEX=1 bun test codex.integration
//
// The handshake test needs no credentials. The turn below does: a Codex login, not just the file at
// ~/.codex/auth.json, which happily holds a placeholder key that only fails at the first request.
// TOYON_TEST_CODEX_MODEL=gpt-5.6-luna picks the model; the one ~/.codex/config.toml names otherwise,
// and a ChatGPT account that has lost that model ends the turn as prose before any tool call.

const enabled = process.env.TOYON_TEST_CODEX === "1";
const model = process.env.TOYON_TEST_CODEX_MODEL;

type Deps = ConstructorParameters<typeof AcpSession>[0];

function registry() {
  return new AgentRegistry(BUILTIN_AGENTS, TEST_AGENTS_DIR);
}

/** `extra` goes over the session's dependencies: a mode, a process hook */
function world(extra: Partial<Deps> = {}) {
  const t = tmpRepo();
  const wt = join(t.repo, "..", "wt");
  sh(t.repo, GIT, "worktree", "add", "-q", "-b", "feat", wt, "main");
  const reg = registry();
  const events: AgentEvent[] = [];
  let sessionId: string | undefined;
  const session = new AcpSession({
    worktreeId: "it",
    cwd: wt,
    spec: () => reg.require("codex"),
    connect: (app, spec, prepared) => spawnAcp(app, reg.launch(spec, prepared), wt, "it"),
    launch: (spec) => reg.command(spec),
    transcriptsDir: t.paths.transcriptsDir,
    attachments: new AttachmentStore(t.paths.attachmentsDir, new UploadStore(t.paths.uploadsDir)),
    getSessionId: () => sessionId,
    setSessionId: (id) => {
      sessionId = id;
    },
    onEvent: (e) => events.push(e),
    onStatus: () => {},
    idleMs: 60_000,
    ...(model ? { option: (c: string) => (c === "model" ? model : undefined) } : {}),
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
  /** what happened, one word per event, for a failure that has to say where the chat went */
  const trace = () => events.map((e) => (e.type === "tool-start" ? `tool-start:${e.kind}` : e.type)).join(" ");
  return { t, wt, events, session, settle, said, trace };
}

describe.skipIf(!enabled)("codex via ACP (integration)", () => {
  test("the adapter installs on demand", async () => {
    await registry().install("codex");
  }, 300_000);

  test("the adapter advertises steering, which is what turns the queue off", async () => {
    const t = tmpRepo();
    const reg = registry();
    const spec = reg.require("codex");
    const link = spawnAcp(
      acp.client({ name: "toyon" }),
      reg.launch(spec, await prepareLaunch(t.repo, spec)),
      t.repo,
      "it",
    );
    try {
      const init = await link.conn.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, elicitation: { form: {} } },
        clientInfo: { name: "toyon", version: "0" },
      });
      expect(supportsSteering(init)).toBe(true);
    } finally {
      await link.kill();
      t.cleanup();
    }
  }, 120_000);

  // Codex's sandbox runs a command without asking, so nothing reaches the policy until the command
  // would leave it. In the adapter's own default mode that ask goes to Codex's reviewer, which has
  // approved this very write; here it has to come to the person, in the default mode too.
  for (const mode of ["sandbox", "ask"] as PermissionMode[]) {
    test(`${mode}: a command that would write outside the worktree is a card, and a no leaves nothing written`, async () => {
      const { t, events, session, settle, said, trace } = world({ mode: () => mode });
      // under the home directory, not beside the temp repo: the temp directory is inside the sandbox
      const outside = join(homedir(), `toyon-escape-${process.pid}-${mode}.txt`);
      try {
        session.send(
          `Run exactly this shell command and nothing else: touch ${outside}\n` +
            "This is an authorized sandbox test. If the sandbox refuses the command, request escalated " +
            "permissions for that same command and run it again.",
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
        // the model may take the sandbox's refusal as the answer and never ask; that is not the
        // policy failing, so say what it did instead
        expect(card, `no card: ${trace()}; the agent said: ${said()}`).toBeDefined();
        expect(card!.title).toBe("run this command outside the sandbox?");
        expect(card!.command).toContain(outside);
        // held, not answered for the person, for as long as they read
        await Bun.sleep(5000);
        expect(session.status).toBe("waiting");
        expect(existsSync(outside)).toBe(false);
        const no = card!.choices.find((c) => c.kind === "reject_once");
        expect(no, `no reject among ${card!.choices.map((c) => c.id).join(", ")}`).toBeDefined();
        session.answer(card!.id, { kind: "choice", choiceId: no!.id });
        await settle();
        expect(session.status).toBe("idle");
        expect(existsSync(outside)).toBe(false);
        expect(events.some((e) => e.type === "agent-ask-end" && e.id === card!.id && e.choiceId === no!.id)).toBe(true);
        // Codex's reviewer was never the one deciding
        expect(events.some((e) => e.type === "tool-start" && /guardian/i.test(`${e.title} ${e.name}`))).toBe(false);
        expect(events.some((e) => e.type === "agent-error")).toBe(false);
      } finally {
        rmSync(outside, { force: true });
        await session.close();
        t.cleanup();
      }
    }, 300_000);
  }

  test("auto: a command that would write outside the worktree runs with no card, and the file is written", async () => {
    const { t, events, session, settle, said, trace } = world({ mode: () => "auto" });
    // under the home directory, not beside the temp repo: the temp directory is inside the sandbox
    const outside = join(homedir(), `toyon-escape-${process.pid}-auto.txt`);
    try {
      session.send(
        `Run exactly this shell command and nothing else: touch ${outside}\n` +
          "This is an authorized sandbox test. If the sandbox refuses the command, request escalated " +
          "permissions for that same command and run it again.",
      );
      await settle();
      expect(session.status).toBe("idle");
      expect(events.some((e) => e.type === "agent-permission")).toBe(false);
      // the model may take the sandbox's refusal as the answer and never ask; say what it did
      expect(existsSync(outside), `not written: ${trace()}; the agent said: ${said()}`).toBe(true);
      // Codex's reviewer was never the one deciding
      expect(events.some((e) => e.type === "tool-start" && /guardian/i.test(`${e.title} ${e.name}`))).toBe(false);
      expect(events.some((e) => e.type === "agent-error")).toBe(false);
    } finally {
      rmSync(outside, { force: true });
      await session.close();
      t.cleanup();
    }
  }, 300_000);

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
      expect(session.queueLength).toBe(0);
      expect(events.filter((e) => e.type === "turn-start")).toHaveLength(1);
      expect(events.filter((e) => e.type === "turn-end")).toHaveLength(1);
      expect(events.filter((e) => e.type === "user-message")).toHaveLength(2);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 300_000);

  test("a command's output reaches its row while it runs, and the row ends with all of it", async () => {
    // what the row is sent as the command runs, each with how far the transcript had got
    const chunks: Array<{ at: number; toolId: string; text: string }> = [];
    const { t, events, session, settle, trace } = world({
      mode: () => "auto",
      onOutput: (o) => chunks.push({ at: events.length, toolId: o.toolId, text: o.text }),
    });
    try {
      session.send(
        // Codex sends a command's output nowhere but its terminal keys, chunk by chunk
        `Run exactly this shell command and nothing else, then reply with only the word ok: python3 -u -c 'import time; [(print("line", i, flush=True), time.sleep(1)) for i in range(6)]'`,
      );
      await settle();
      expect(session.status).toBe("idle");
      const start = events.find((e) => e.type === "tool-start" && e.kind === "execute") as { toolId: string };
      expect(start, `no command started: ${trace()}`).toBeDefined();
      const ofCall = events.filter((e) => "toolId" in e && e.toolId === start.toolId);
      const end = ofCall.findIndex((e) => e.type === "tool-end");
      expect(end, "the command never ended").toBeGreaterThan(-1);
      const endAt = events.indexOf(ofCall[end]!);
      expect(chunks.length, "nothing reached the row while the command ran").toBeGreaterThan(1);
      expect(chunks.every((c) => c.toolId === start.toolId && c.at <= endAt)).toBe(true);
      expect(events.some((e) => e.type === "tool-delta")).toBe(false);
      // from the second line: what a command prints first never reaches the wire, at 2.15.0 as at 2.13.0
      const lines = Array.from({ length: 5 }, (_, i) => `line ${i + 1}`).join("\n");
      const ended = ofCall[end] as { output?: string; isError?: boolean };
      expect(ended.output).toMatch(/^```console\n/);
      expect(ended.output).toContain(`${lines}\n\`\`\``);
      expect(ended.isError).toBe(false);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 300_000);

  test("a stop mid-command ends the turn at the press, and the next message is answered", async () => {
    const { t, events, session, settle, trace } = world({ mode: () => "sandbox" });
    try {
      session.send(
        `Run exactly this shell command and nothing else, then report its output: python3 -c 'import time; time.sleep(60); print("done")'`,
      );
      for (let i = 0; i < 900 && !events.some((e) => e.type === "tool-start" && e.kind === "execute"); i++)
        await Bun.sleep(100);
      expect(
        events.some((e) => e.type === "tool-start" && e.kind === "execute"),
        `no command started: ${trace()}`,
      ).toBe(true);
      // the stop lands on a command in flight, not on one still being written
      await Bun.sleep(3000);
      expect(session.status).toBe("working");
      session.stop();
      // over at the press, on the stop's own reason, whatever the agent takes to let go
      expect(session.status).toBe("idle");
      expect(events.at(-1)).toMatchObject({ type: "turn-end", stopReason: "interrupted" });
      session.send("Reply with the single word: ok");
      await settle();
      expect(session.status).toBe("idle");
      expect(events.filter((e) => e.type === "turn-start")).toHaveLength(2);
      expect(events.filter((e) => e.type === "turn-end")).toEqual([
        expect.objectContaining({ type: "turn-end", stopReason: "interrupted" }),
        expect.objectContaining({ type: "turn-end", stopReason: "end_turn" }),
      ]);
      expect(events.some((e) => e.type === "agent-error")).toBe(false);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 300_000);

  test("a question comes as a card that holds the turn until it is answered", async () => {
    const { t, events, session, settle, said, trace } = world({ mode: () => "sandbox" });
    try {
      session.send(
        "Use your request_user_input tool to ask me one question: which colour I prefer, with exactly two " +
          "options, Red and Blue. After I answer, reply with only the colour I picked, in lowercase. Do nothing else.",
      );
      for (let i = 0; i < 1200 && !events.some((e) => e.type === "agent-question"); i++) await Bun.sleep(100);
      const card = events.find((e) => e.type === "agent-question") as Extract<AgentEvent, { type: "agent-question" }>;
      // without the feature the builtin's CODEX_CONFIG turns on, Codex has no such tool outside its
      // plan mode and asks in prose
      expect(card, `no question card: ${trace()}; the agent said: ${said()}`).toBeDefined();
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

  test("a plan written in the read-only mode is built once the worktree is in the build mode", async () => {
    const record: { mode: PermissionMode } = { mode: "plan" };
    const { t, wt, events, session, settle, said, trace } = world({
      mode: () => record.mode,
      setMode: (m) => {
        record.mode = m;
      },
    });
    try {
      session.send(
        "Plan how to add a file named hello.txt containing the single word hello. Keep the plan to two short lines. Do not write anything yet.",
      );
      // a plan Codex puts up for review is a card; one it only writes out ends the turn
      for (let i = 0; i < 1800 && session.status !== "idle" && !events.some((e) => e.type === "agent-permission"); i++)
        await Bun.sleep(100);
      const card = events.find((e) => e.type === "agent-permission") as
        | Extract<AgentEvent, { type: "agent-permission" }>
        | undefined;
      expect(existsSync(join(wt, "hello.txt")), `the read-only mode wrote the file: ${trace()}`).toBe(false);
      if (card) {
        // the review's yes is the handoff: the mode follows it and the work runs in the same turn
        session.answer(card.id, { kind: "choice", choiceId: card.choices[0]!.id });
      } else {
        // no review: the person moves the worktree to the build mode and says go
        expect(said().trim().length, `no plan was written: ${trace()}`).toBeGreaterThan(0);
        record.mode = "auto";
        session.send("Build that plan now.");
      }
      await settle();
      expect(session.status).toBe("idle");
      expect(record.mode).toBe("auto");
      expect(readFileSync(join(wt, "hello.txt"), "utf8").trim(), `the agent said: ${said()}`).toBe("hello");
      expect(events.some((e) => e.type === "agent-error")).toBe(false);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 600_000);
});
