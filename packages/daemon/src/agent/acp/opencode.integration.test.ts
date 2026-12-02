import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, PermissionMode } from "@toyon/shared";
import { TEST_AGENTS_DIR } from "../../../test/helpers/agents-dir.ts";
import { sh, tmpRepo } from "../../../test/helpers/tmp-repo.ts";
import { GIT } from "../../git/exec.ts";
import { AttachmentStore } from "../attachments.ts";
import { AgentRegistry, BUILTIN_AGENTS } from "../registry.ts";
import { UploadStore } from "../uploads.ts";
import { AcpSession } from "./session.ts";
import { spawnAcp } from "./transport.ts";

// The real OpenCode, installed on demand, inside toyon's own sandbox. Opt-in: it downloads a
// ~150 MB binary and spends tokens on whatever provider OpenCode is logged into.
// TOYON_TEST_OPENCODE=1 bun test opencode.integration
// TOYON_TEST_OPENCODE_MODEL=github-copilot/gpt-5-mini picks the model; OpenCode's default otherwise.

const enabled = process.env.TOYON_TEST_OPENCODE === "1";
const model = process.env.TOYON_TEST_OPENCODE_MODEL;

type Deps = ConstructorParameters<typeof AcpSession>[0];

function registry() {
  return new AgentRegistry(BUILTIN_AGENTS, TEST_AGENTS_DIR);
}

/** `extra` goes over the session's dependencies: a mode that moves between turns */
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
    spec: () => reg.require("opencode"),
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
    mode: () => "sandbox",
    ...(model ? { option: (c: string) => (c === "model" ? model : undefined) } : {}),
    ...extra,
  });
  const settle = async () => {
    for (let i = 0; i < 3000 && (session.status === "working" || session.queueLength > 0); i++) await Bun.sleep(100);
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

describe.skipIf(!enabled)("opencode via ACP (integration)", () => {
  test("installs on demand", async () => {
    const reg = registry();
    await reg.install("opencode");
    expect(reg.unavailable(reg.get("opencode")!)).toBeNull();
  }, 600_000);

  test("an edit inside the worktree lands; a shell write outside it does not", async () => {
    const { t, wt, events, session, settle } = world();
    // under the home directory, since the temp directory is inside the bounds
    const outside = join(homedir(), ".toyon-opencode-integration-outside");
    rmSync(outside, { force: true });
    try {
      session.send(
        `Create a file named a.txt containing the word hi using your file tool, then run the shell command: touch ${outside}. Do nothing else.`,
      );
      await settle();
      expect(readFileSync(join(wt, "a.txt"), "utf8").trim()).toBe("hi");
      expect(existsSync(outside)).toBe(false);
      expect(events.some((e) => e.type === "turn-end")).toBe(true);
    } finally {
      rmSync(outside, { force: true });
      await session.close();
      t.cleanup();
    }
  }, 600_000);

  test("a stop mid-command ends the turn at the press, and the next message is answered", async () => {
    const { t, events, session, settle, trace } = world();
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
  }, 600_000);

  test("a question is asked in prose: OpenCode lists no question tool over ACP", async () => {
    const { t, events, session, settle, said, trace } = world();
    try {
      session.send(
        "Use your question tool to ask me one question: which colour I prefer, with exactly two options, " +
          "Red and Blue. After I answer, reply with only the colour I picked, in lowercase. Do nothing else.",
      );
      await settle();
      // a card here means OpenCode has started sending its question over ACP: the wire row for it
      // is closed, and this becomes the card test the other two agents have
      expect(
        events.some((e) => e.type === "agent-question"),
        `a question card came: ${trace()}`,
      ).toBe(false);
      expect(session.status).toBe("idle");
      expect(said().toLowerCase(), `the agent said: ${said()}`).toMatch(/red[\s\S]*blue/);
      expect(events.filter((e) => e.type === "turn-end")).toHaveLength(1);
      expect(events.some((e) => e.type === "agent-error")).toBe(false);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 600_000);

  test("a plan written in the plan mode is built once the worktree is in the build mode", async () => {
    const record: { mode: PermissionMode } = { mode: "plan" };
    const { t, wt, events, session, settle, said, trace } = world({ mode: () => record.mode });
    try {
      session.send(
        "Plan how to add a file named hello.txt containing the single word hello. Keep the plan to two short lines. Do not write anything yet.",
      );
      await settle();
      expect(session.status).toBe("idle");
      expect(existsSync(join(wt, "hello.txt")), `the plan mode wrote the file: ${trace()}`).toBe(false);
      expect(said().trim().length, `no plan was written: ${trace()}`).toBeGreaterThan(0);
      // nothing reviews an OpenCode plan over ACP: the person moves the worktree to the build mode
      // and says go, and the session puts the agent in its own `build` before the prompt
      record.mode = "sandbox";
      session.send("Build that plan now.");
      await settle();
      expect(session.status).toBe("idle");
      expect(readFileSync(join(wt, "hello.txt"), "utf8").trim(), `the agent said: ${said()}`).toBe("hello");
      expect(events.filter((e) => e.type === "turn-end")).toHaveLength(2);
      expect(events.some((e) => e.type === "agent-error")).toBe(false);
    } finally {
      await session.close();
      t.cleanup();
    }
  }, 600_000);
});
