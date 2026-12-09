import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHECK_TOOL, SHELL_TOOL } from "@toyon/shared";
import type { FakeAgent } from "../../test/helpers/fakes.ts";
import { sh } from "../../test/helpers/tmp-repo.ts";
import { counted, registered, setRoute, settle, until, useWorld, w } from "../../test/helpers/world.ts";
import { carried, sentence } from "../agent/news.ts";
import { formatOutput } from "../agent/output.ts";
import { fixPrompt } from "../agent/prompt.ts";
import { UserError } from "../core/errors.ts";
import { GIT, git } from "../git/exec.ts";
import { CARRIED } from "../git/land.ts";
import { treeFingerprint } from "../git/status.ts";
import { RunService } from "../runs/service.ts";
import { WorktreeService } from "./service.ts";

// Landing on the merge route: the commit, the sync, the verdict on the tree it saw, and the hooks in the way.

useWorld();

describe("landing", () => {
  /** the subjects on main, newest first */
  const subjects = async () => (await git(w.repo, "log", "--format=%s", "-n", "6")).out.split("\n");
  /** how many parents main's tip has: two for a merge commit, one otherwise */
  const parents = async () => (await git(w.repo, "log", "-1", "--format=%P")).out.split(" ").filter(Boolean).length;

  test("a commit pressed while memory is short stands queued with the reason, and git runs when the wait ends", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    let short: string | null = "memory pressure warn with 35% available, swapping out 161 MB/s";
    const waiting: Array<() => void> = [];
    // a second service over the same state, whose run book is told memory is short
    const held = new WorktreeService({
      state: w.state,
      hub: w.hub,
      runtime: w.runtime,
      paths: w.paths,
      agents: w.registry,
      namer: async () => null,
      fix: w.fix,
      runs: new RunService({
        state: w.state,
        hub: w.hub,
        memory: {
          short: () => short,
          eased: () => (short ? new Promise<void>((r) => waiting.push(r)) : Promise.resolve()),
        },
      }),
    });
    const run = () => w.state.worktree(wt.id)?.runs?.find((r) => r.kind === "commit");
    const head = async () => (await git(wt.path, "log", "-1", "--format=%s")).out;
    const before = await head();
    const pressed = held.commit(wt.id, "add feature");
    await until(() => run()?.stage === "short of memory");
    expect(run()?.status).toBe("queued");
    expect(await head()).toBe(before);
    short = null;
    for (const go of waiting.splice(0)) go();
    expect((await pressed).ok).toBe(true);
    expect(await head()).toBe("add feature");
    expect(run()).toBeUndefined();
  });

  test("a committed branch lands as a fast-forward, marks landed, and restarts from main; an edit keeps the mark, a commit ends it", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    expect((await w.worktrees.commit(wt.id, "add feature")).ok).toBe(true);
    const landedIds: string[] = [];
    w.hub.on("landed", (id) => landedIds.push(id));
    const { result } = await w.worktrees.land(wt.id);
    expect(result.ok).toBe(true);
    // the hub hears of it too, after the row's own word, for a worktree that handed this work off
    expect(landedIds).toEqual([wt.id]);
    // the word on it goes on the transcript, where a reload reads it back
    // with the landing as the record keeps it, what landed included, so the row can say so
    expect(w.agents.get(wt.id)!.recorded.at(-1)).toMatchObject({
      type: "landed",
      message: "merged into main",
      mark: { subjects: ["add feature"] },
    });
    expect(existsSync(join(w.repo, "feature.txt"))).toBe(true);
    // no method on file: main moves onto the commit itself, with no merge commit over it
    expect(await parents()).toBe(1);
    expect(await subjects()).toEqual(["add feature", "init"]);
    expect(w.state.worktree(wt.id)?.landed).toBe(true);
    // the branch now equals main: nothing ahead, nothing behind, a clean base for what comes next
    expect((await git(wt.path, "rev-parse", "HEAD")).out).toBe((await git(w.repo, "rev-parse", "main")).out);
    // an edit leaves the mark: the base has the work either way, and the file is the row's own
    // change to land or discard, counted beside the mark
    writeFileSync(join(wt.path, "more.txt"), "y\n");
    expect(await w.worktrees.gitStatus(wt.id)).toMatchObject({ files: [{ path: "more.txt" }] });
    expect(w.state.worktree(wt.id)?.landed).toBe(true);
    rmSync(join(wt.path, "more.txt"));
    await w.worktrees.gitStatus(wt.id);
    expect(w.state.worktree(wt.id)?.landed).toBe(true);
    // a commit past the landing is new work, and the mark is gone for good
    writeFileSync(join(wt.path, "more.txt"), "y\n");
    expect((await w.worktrees.commit(wt.id, "more")).ok).toBe(true);
    await w.worktrees.gitStatus(wt.id);
    expect(w.state.worktree(wt.id)?.landed).toBeUndefined();
  });

  test("where the work stands is read off the tree as a message goes out: committed, landed, then edited by hand", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    expect(await w.worktrees.standing(wt.id)).toMatchObject({ main: false, base: "main", dirty: 1, ahead: 0 });
    expect((await w.worktrees.commit(wt.id, "add feature")).ok).toBe(true);
    const committed = await w.worktrees.standing(wt.id);
    expect(committed).toMatchObject({ dirty: 0, ahead: 1 });
    expect(committed?.landed).toBeUndefined();
    expect((await w.worktrees.land(wt.id)).result.ok).toBe(true);
    expect(await w.worktrees.standing(wt.id)).toMatchObject({
      dirty: 0,
      ahead: 0,
      landed: { subjects: ["add feature"] },
    });
    // an edit by hand, with nothing to signal it: the read at send time is what makes it known,
    // counted beside the landed mark, which the edit leaves standing
    writeFileSync(join(wt.path, "more.txt"), "y\n");
    const edited = await w.worktrees.standing(wt.id);
    expect(edited).toMatchObject({ dirty: 1, landed: { subjects: ["add feature"] } });
    const main = w.state.worktrees.find((x) => x.repoId === repoId && x.kind === "main")!;
    expect(await w.worktrees.standing(main.id)).toMatchObject({ main: true, dirty: 0 });
  });

  test("a commit by hand keeps the verdict on the tree it saw, without the message that is in git now", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    const row = w.state.worktree(wt.id)!;
    row.landing = {
      at: 1,
      check: "pass",
      ready: true,
      why: "a question is open",
      subject: "add feature",
      body: "One file.",
      fingerprint: await treeFingerprint(wt.path),
    };
    expect((await w.worktrees.commit(wt.id, "add feature")).ok).toBe(true);
    await w.worktrees.gitStatus(wt.id);
    expect(row.landing).toEqual({
      at: 1,
      check: "pass",
      ready: true,
      why: "a question is open",
      fingerprint: await treeFingerprint(wt.path),
    });
    // an edit after the commit is a tree the verdict never saw
    writeFileSync(join(wt.path, "more.txt"), "y\n");
    await w.worktrees.gitStatus(wt.id);
    expect(row.landing?.stale).toBe(true);
  });

  test("a sync keeps the verdict, message and all: the same work over a newer base", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    expect((await w.worktrees.commit(wt.id, "add feature")).ok).toBe(true);
    const row = w.state.worktree(wt.id)!;
    row.landing = {
      at: 1,
      check: "pass",
      ready: true,
      subject: "add feature",
      body: "One file.",
      fingerprint: await treeFingerprint(wt.path),
    };
    writeFileSync(join(w.repo, "other.txt"), "o\n");
    sh(w.repo, GIT, "add", "-A");
    sh(w.repo, GIT, "commit", "-qm", "other");
    expect((await w.worktrees.sync(wt.id)).result.ok).toBe(true);
    await w.worktrees.gitStatus(wt.id);
    expect(row.landing).toEqual({
      at: 1,
      check: "pass",
      ready: true,
      subject: "add feature",
      body: "One file.",
      fingerprint: await treeFingerprint(wt.path),
    });
  });

  test("a landing git did without toyon marks the row landed, keeps the range, and restarts the branch", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    const before = (await git(w.repo, "rev-parse", "main")).out;
    // a row that only answered has no commits of its own: not a landing
    await w.worktrees.gitStatus(wt.id);
    expect(w.state.worktree(wt.id)?.landed).toBeUndefined();
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    expect((await w.worktrees.commit(wt.id, "add feature")).ok).toBe(true);
    const tip = (await git(wt.path, "rev-parse", "HEAD")).out;
    await w.worktrees.gitStatus(wt.id);
    expect(w.state.worktree(wt.id)?.landed).toBeUndefined();
    // the agent fast-forwards main from the main checkout
    const landedIds: string[] = [];
    w.hub.on("landed", (id) => landedIds.push(id));
    expect((await git(w.repo, "merge", "--ff-only", wt.branch)).ok).toBe(true);
    expect(await w.worktrees.gitStatus(wt.id)).toMatchObject({ files: [], ahead: 0, behind: 0 });
    const row = w.state.worktree(wt.id)!;
    expect(row.landed).toBe(true);
    // a landing the siblings and the origin wait on, however it happened
    expect(landedIds).toEqual([wt.id]);
    expect(row.lands).toEqual([{ base: before, tip, at: expect.any(Number), subjects: ["add feature"] }]);
    expect((await git(w.repo, "rev-parse", `refs/toyon/lands/${wt.id}/0`)).out).toBe(tip);
    // a second landing, under a merge commit this time, counts only the commits after the first
    writeFileSync(join(wt.path, "more.txt"), "y\n");
    expect((await w.worktrees.commit(wt.id, "more")).ok).toBe(true);
    await w.worktrees.gitStatus(wt.id);
    expect(row.landed).toBeUndefined();
    const second = (await git(wt.path, "rev-parse", "HEAD")).out;
    expect((await git(w.repo, "merge", "--no-ff", "-m", "land more", wt.branch)).ok).toBe(true);
    await w.worktrees.gitStatus(wt.id);
    expect(row.landed).toBe(true);
    expect(row.lands?.[1]).toMatchObject({ base: tip, tip: second });
    // restarted from main: level with the merge commit, as after the press
    expect((await git(wt.path, "rev-parse", "HEAD")).out).toBe((await git(w.repo, "rev-parse", "main")).out);
  });

  test("commits reset away by hand are not a landing", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    expect((await w.worktrees.commit(wt.id, "add feature")).ok).toBe(true);
    expect((await git(wt.path, "reset", "--hard", "main")).ok).toBe(true);
    await w.worktrees.gitStatus(wt.id);
    expect(w.state.worktree(wt.id)?.landed).toBeUndefined();
  });

  test("a landing git did without toyon is the op out on the row while it settles, and leaves no word on the chat", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    const agent = w.runtime.agentFor(wt.id) as unknown as FakeAgent;
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    expect((await w.worktrees.commit(wt.id, "add feature")).ok).toBe(true);
    await w.worktrees.gitStatus(wt.id);
    // what each frame would carry of the op
    const seen: string[] = [];
    w.hub.on("worktreesChanged", () => {
      const out = w.worktrees.shippingOf(wt.id);
      if (out) seen.push(out.op);
    });
    const holds = agent.holds;
    expect((await git(w.repo, "merge", "--ff-only", wt.branch)).ok).toBe(true);
    await w.worktrees.gitStatus(wt.id);
    expect(w.state.worktree(wt.id)?.landed).toBe(true);
    // a land, with the queue held for the restart alone: a message sent as the branch moves waits
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((op) => op !== "land")).toEqual([]);
    expect(agent.holds).toBe(holds + 1);
    // over: off the frame, and the queue goes again
    expect(w.worktrees.shippingOf(wt.id)).toBeUndefined();
    expect(agent.held).toBe(false);
    // nothing of Toyon's ran, so the transcript holds no word on it
    expect(agent.recorded.map((e) => e.type)).not.toContain("landed");
  });

  test("a press that starts under a landing by hand is the op, and the landing waits for the read after it", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    sh(wt.path, "git", "add", "-A");
    sh(wt.path, "git", "commit", "-q", "-m", "add feature");
    const tip = (await git(wt.path, "rev-parse", "HEAD")).out;
    await w.worktrees.settled();
    // one blocking run with no read in flight: main takes the branch by hand, and the branch is
    // renamed, so the first read to see either sends the frame that says the row follows it
    sh(w.repo, "git", "merge", "-q", "--ff-only", wt.branch);
    sh(wt.path, "git", "branch", "-m", "toyon/other");
    // the press comes inside that read, past its own look for an op
    let press: ReturnType<typeof w.worktrees.land> | undefined;
    let pressed = false;
    w.hub.on("worktreesChanged", () => {
      // the press sends frames of its own, which come back in here before it has returned
      if (pressed || w.state.worktree(wt.id)?.branch !== "toyon/other") return;
      pressed = true;
      press = w.worktrees.land(wt.id);
    });
    await w.worktrees.gitStatus(wt.id);
    expect(press).toBeDefined();
    // main has the work already, so the press has nothing to land; it lets the row go
    expect((await press)?.result.ok).toBe(false);
    expect(w.worktrees.shippingOf(wt.id)).toBeUndefined();
    await w.worktrees.gitStatus(wt.id);
    expect(w.state.worktree(wt.id)?.lands).toMatchObject([{ tip, subjects: ["add feature"] }]);
    expect(w.state.worktree(wt.id)?.landed).toBe(true);
  });

  /** a pre-commit hook for the repo that prints its complaint and refuses; repo-local hooksPath so
   * a global one on this machine does not stand in for it */
  const refusingHook = (lines: string[], hook = "pre-commit") => {
    // beside the checkout, not in it: an untracked hooks folder would dirty main and stop a landing
    const hooks = join(w.repo, "..", "hooks");
    mkdirSync(hooks, { recursive: true });
    const body = lines.map((l) => `echo ${JSON.stringify(l)}`).join("\n");
    writeFileSync(join(hooks, hook), `#!/bin/sh\n${body}\necho "and on stderr" 1>&2\nexit 1\n`, {
      mode: 0o755,
    });
    sh(w.repo, "git", "config", "core.hooksPath", hooks);
  };
  /** the rows the daemon left on the chat: not the record of a failure, which draws nothing, or
   * the message Toyon sent for it */
  const recorded = (id: string) =>
    (w.runtime.agentFor(id) as unknown as FakeAgent).recorded.filter(
      (e) => e.type !== "failure" && e.type !== "fix-asked",
    );
  /** what the agent was sent after the message that made the worktree, and its words alone */
  const sent = (id: string) =>
    (w.runtime.agentFor(id) as unknown as FakeAgent).sent.slice(1).map(({ text, asked }) => ({ text, asked }));
  const asked = (id: string) => sent(id).map((m) => m.text);
  /** what rides behind Toyon's last message as the news it was sent for: the failed command and
   * what it printed, read off the transcript the way the session reads it as the message goes */
  const shown = (id: string) => {
    const entries = (w.runtime.agentFor(id) as unknown as FakeAgent).transcript();
    const message = entries.findLast((e) => e.event.type === "fix-asked");
    return message ? carried(entries, message.seq).flatMap((n) => sentence(n, { said: true }) ?? []) : [];
  };
  /** a failed command for a prompt that only names it: the row and the output are not in its words */
  const ran = (command = "") => ({ toolId: "t", command, text: "" });
  const row = expect.any(String);

  test("a commit git itself refuses asks nobody; a hook's refusal is the agent's, as Toyon's own message", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    w.state.worktree(wt.id)!.promptedAt = 1;
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    // no hook here: an index someone else holds is git's own refusal, with nothing to fix
    const lock = join((await git(wt.path, "rev-parse", "--absolute-git-dir")).out, "index.lock");
    writeFileSync(lock, "");
    const plain = await w.worktrees.commit(wt.id, "add feature");
    expect(plain.ok).toBe(false);
    expect(plain.asked).toBeUndefined();
    expect(asked(wt.id)).toEqual([]);
    rmSync(lock);
    refusingHook(["one file rejected"]);
    const refused = await w.worktrees.commit(wt.id, "add feature");
    expect(refused.asked).toBe(true);
    expect(sent(wt.id)).toEqual([
      {
        text: fixPrompt({ kind: "hook", hook: "pre-commit", ...ran() }),
        asked: { kind: "news", why: "to fix what the pre-commit hook refused", toolId: row },
      },
    ]);
    // the commit was pressed on this row, so it moved up the rail like a send's
    expect(w.state.worktree(wt.id)?.promptedAt).toBeGreaterThan(1);
  });

  test("a commit-msg hook's refusal is answered with a new message, not a turn", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    refusingHook(["subject over 72 characters"], "commit-msg");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    const result = await w.worktrees.commit(wt.id, "add feature");
    expect(result).toMatchObject({
      ok: false,
      message: "the commit-msg hook refused the message: another is being written",
    });
    expect(result.asked).toBeUndefined();
    expect(asked(wt.id)).toEqual([]);
    expect(w.refused).toEqual([[wt.id, "subject over 72 characters\nand on stderr"]]);
  });

  test("a hook that refuses the merge onto main is named and the agent's to fix, and main is left out of the merge", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    expect((await w.worktrees.commit(wt.id, "add feature")).ok).toBe(true);
    const main = (await git(w.repo, "rev-parse", "main")).out;
    refusingHook(["no merges today"], "pre-merge-commit");
    w.state.requireRepo(repoId).config.land = { method: "merge" };
    const { result } = await w.worktrees.land(wt.id);
    expect(result).toMatchObject({ ok: false, asked: true });
    expect(result.message).toMatch(/^merge refused: /);
    expect(sent(wt.id)).toMatchObject([{ asked: { kind: "news", why: expect.stringContaining("pre-merge-commit") } }]);
    // the merge the hook stopped is aborted: left in progress, it would refuse every land after it
    expect(existsSync(join(w.repo, ".git", "MERGE_HEAD"))).toBe(false);
    expect((await git(w.repo, "rev-parse", "main")).out).toBe(main);
    rmSync(join(w.repo, "..", "hooks", "pre-merge-commit"));
    expect((await w.worktrees.land(wt.id)).result.ok).toBe(true);
    // the method on file is the one that landed it
    expect(await parents()).toBe(2);
    expect(w.state.worktree(wt.id)?.landed).toBe(true);
  });

  test("a failed check is the agent's to fix once, until a message that is not that ask", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    const agent = w.runtime.agentFor(wt.id) as unknown as FakeAgent;
    // a fake records no turns, so the person's message is put on its transcript the way a
    // session would; Toyon's own for the news is recorded by the fake as it sends it
    const heard = () => agent.note({ type: "user-message", text: agent.sent.at(-1)!.text, ts: 1 });
    const check = fixPrompt({ kind: "check", ...ran("bun run check") });
    // the check as its row holds it, which is where the message for it reads what it printed
    const failed = (n: number) => {
      const run = { toolId: `check-${n}`, command: "bun run check", text: `${n} errors\n` };
      agent.note({ type: "tool-start", toolId: run.toolId, name: CHECK_TOOL, input: { command: run.command } });
      agent.note({
        type: "tool-end",
        toolId: run.toolId,
        output: formatOutput(run.text, 1, false),
        isError: true,
        fixable: { kind: "check" },
      });
      return run;
    };
    w.hub.emit("checkFailed", wt.id, failed(1));
    expect(sent(wt.id)).toEqual([
      { text: check, asked: { kind: "news", why: "to fix the failed check", toolId: "check-1" } },
    ]);
    // what the check printed goes with the message: nothing else puts it in front of the agent
    expect(shown(wt.id)).toEqual(["What Toyon ran, and what it printed:\n$ bun run check\n1 errors"]);
    // the fix turn ends in the same check: a second failure waits for the person
    w.hub.emit("checkFailed", wt.id, failed(2));
    expect(asked(wt.id)).toEqual([check]);
    await w.worktrees.send(wt.id, { text: "try the other way" });
    heard();
    w.hub.emit("checkFailed", wt.id, failed(3));
    expect(asked(wt.id)).toEqual([check, "try the other way", check]);
  });

  test("the boot pane's fix is the agent's, with the daemon's own diagnosis", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    await w.worktrees.fixPreview(wt.id);
    expect(sent(wt.id)).toEqual([
      {
        text: expect.stringContaining("The dev server in this worktree is not reachable"),
        asked: { kind: "preview", why: "the dev server is not reachable" },
      },
    ]);
  });

  test("a commit a hook refuses goes on the transcript whole, as the rows a ! command leaves", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    refusingHook(["a dash in copy: src/x.ts:3", "one file rejected"]);
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    const result = await w.worktrees.commit(wt.id, "add feature\n\nwith a body");
    expect(result.ok).toBe(false);
    expect(result.message).toBe("commit refused: what git and its hooks printed is on the chat");
    // the hook's output is on the transcript, so the turn that fixes it is sent, not left to type
    expect(result.asked).toBe(true);
    expect(asked(wt.id)).toEqual([fixPrompt({ kind: "hook", hook: "pre-commit", ...ran() })]);
    // and the agent is shown what the hook printed, attached behind the message that asks
    expect(shown(wt.id)).toEqual([
      'What Toyon ran, and what it printed:\n$ git commit -m "add feature"\na dash in copy: src/x.ts:3\none file rejected\nand on stderr',
    ]);
    const rows = recorded(wt.id);
    expect(rows.map((e) => e.type)).toEqual(["tool-start", "tool-end"]);
    const start = rows[0];
    expect(start?.type === "tool-start" && start.name === SHELL_TOOL && start.input).toEqual({
      command: 'git commit -m "add feature"',
      landing: true,
    });
    const end = rows[1];
    expect(end?.type === "tool-end" && end.isError).toBe(true);
    expect(end?.type === "tool-end" && end.fixable).toEqual({ kind: "hook", hook: "pre-commit" });
    expect(end?.type === "tool-end" && end.output).toBe(
      "```\na dash in copy: src/x.ts:3\none file rejected\nand on stderr\n```\nexit 1",
    );
    // land's commit step is the same commit: refused the same way, and nothing lands
    const landed = await w.worktrees.land(wt.id, "add feature");
    expect(landed.result.ok).toBe(false);
    expect(recorded(wt.id).map((e) => e.type)).toEqual(["tool-start", "tool-end", "tool-start", "tool-end"]);
    expect(existsSync(join(w.repo, "feature.txt"))).toBe(false);
  });

  test("a push a pre-push hook refuses goes on the transcript whole, named for the checkout it ran in", async () => {
    const repoId = await registered();
    const origin = join(w.repo, "..", "origin.git");
    sh(w.repo, "git", "init", "-q", "--bare", "-b", "main", origin);
    sh(w.repo, "git", "remote", "add", "origin", origin);
    sh(w.repo, "git", "push", "-q", "-u", "origin", "main");
    await setRoute(repoId, "push");
    refusingHook(["tests: 1 failed"], "pre-push");
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    const { result } = await w.worktrees.land(wt.id, "add feature");
    expect(result.ok).toBe(false);
    expect(result.message).toBe("push failed: what git and its hooks printed is on the chat");
    expect(sent(wt.id)).toEqual([
      {
        text: fixPrompt({ kind: "hook", hook: "pre-push", ...ran() }),
        asked: { kind: "news", why: "to fix what the pre-push hook refused", toolId: row },
      },
    ]);
    const rows = recorded(wt.id);
    expect(rows.map((e) => e.type)).toEqual(["tool-start", "tool-end"]);
    // the push runs in the worktree, so its row is the plain command
    const start = rows[0];
    expect(start?.type === "tool-start" && start.input).toEqual({
      command: expect.stringMatching(/^git push origin [0-9a-f]{40}:refs\/heads\/main$/),
      landing: true,
    });
    const end = rows[1];
    expect(end?.type === "tool-end" && end.isError).toBe(true);
    expect(end?.type === "tool-end" && end.output).toContain("tests: 1 failed\nand on stderr\n");
    expect(end?.type === "tool-end" && end.output).toContain("exit 1");
    // nothing landed: origin has nothing of it, and the work stands committed on the branch
    expect(w.state.worktree(wt.id)?.landed).toBeUndefined();
    expect((await git(origin, "log", "-1", "--format=%s", "main")).out).toBe("init");
    expect(await w.worktrees.gitStatus(wt.id)).toMatchObject({ files: [], ahead: 1 });
  });

  test("the press is the op out on the row, named step by step, with the agent's queue held only while git moves the tree", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    const agent = w.runtime.agentFor(wt.id) as unknown as FakeAgent;
    // what each frame would carry, and whether the queue was held when it went out
    const seen: Array<{ step?: string; held: boolean }> = [];
    // the same steps as a command typed in the box meets them: whether it would wait
    const waits: boolean[] = [];
    w.hub.on("worktreesChanged", () => {
      const out = w.worktrees.shippingOf(wt.id);
      const last = seen.at(-1);
      if (out && (!last || last.step !== out.step)) {
        seen.push({ step: out.step, held: agent.held });
        waits.push(!!w.worktrees.movingOf(wt.id));
      }
    });
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    sh(w.repo, "git", "commit", "-q", "--allow-empty", "-m", "main moved");
    const landing = w.worktrees.land(wt.id, "add feature");
    // one op per row: a second press meanwhile is refused, whichever tab it came from
    await expect(w.worktrees.commit(wt.id, "again")).rejects.toThrow("a land is already running here");
    expect((await landing).result.ok).toBe(true);
    // a message sent under the commit and its hooks, or while main takes the branch, reaches the
    // agent at once; one sent as the rebase rewrites the files waits for it
    expect(seen).toEqual([
      { step: undefined, held: false },
      { step: "committing", held: false },
      { step: "rebasing onto main", held: true },
      { step: "moving main onto the branch", held: false },
    ]);
    // a command typed in the box waits out the same one step and no other
    expect(waits).toEqual([false, false, true, false]);
    // over: off the frame, and the queue goes again
    expect(w.worktrees.shippingOf(wt.id)).toBeUndefined();
    expect(w.worktrees.movingOf(wt.id)).toBeUndefined();
    expect(agent.held).toBe(false);
    expect((await w.worktrees.rows()).find((r) => r.id === wt.id)?.shipping).toBeUndefined();
    // steps that passed at once left no rows behind: the transcript holds the word on the land alone
    expect(recorded(wt.id).map((e) => e.type)).toEqual(["landed"]);
  });

  test("a commit waiting on its hook leaves the agent's queue free: the chat goes on under it", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    const agent = w.runtime.agentFor(wt.id) as unknown as FakeAgent;
    // a pre-commit hook that waits for a file: the commit is the op out until the test says so
    const gate = `${w.repo}.gate`;
    const hooks = join(w.repo, ".git", "hooks");
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, "pre-commit"), `#!/bin/sh\nwhile [ ! -f "${gate}" ]; do sleep 0.05; done\n`, {
      mode: 0o755,
    });
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    const holds = agent.holds;
    const commit = w.worktrees.commit(wt.id, "add feature");
    await until(() => w.worktrees.shippingOf(wt.id)?.step === "committing");
    await settle();
    expect(agent.held).toBe(false);
    writeFileSync(gate, "");
    expect((await commit).ok).toBe(true);
    // a commit moves no file, so nothing of it held the queue
    expect(agent.holds).toBe(holds);
  });

  test("the verdict goes and the landed mark comes in one frame, so no frame reads as work unchecked", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    w.worktrees.setLanding(wt.id, { at: 1, check: "none", ready: true, subject: "add feature", fingerprint: "f" });
    // what each frame would carry of the record
    const seen: Array<{ verdict: boolean; landed: boolean }> = [];
    w.hub.on("worktreesChanged", () => {
      const r = w.state.worktree(wt.id);
      seen.push({ verdict: !!r?.landing, landed: !!r?.landed });
    });
    expect((await w.worktrees.land(wt.id)).result.ok).toBe(true);
    expect(seen.filter((f) => !f.verdict && !f.landed)).toEqual([]);
    expect(seen.at(-1)).toEqual({ verdict: false, landed: true });
  });

  test("a branch behind main is rebased first, so the landing carries no merge of main", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    sh(wt.path, "git", "add", "-A");
    sh(wt.path, "git", "commit", "-qm", "add feature");
    sh(w.repo, "git", "commit", "--allow-empty", "-qm", "main moves on");
    w.state.requireRepo(repoId).config.land = { method: "rebase" };
    const { result } = await w.worktrees.land(wt.id);
    expect(result.ok).toBe(true);
    // a fast-forward: the feature commit sits on top of main's own, and nothing merged anything
    expect(await parents()).toBe(1);
    expect(await subjects()).toEqual(["add feature", "main moves on", "init"]);
  });

  test("squash lands the branch as one commit carrying the suggested message", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    for (const n of [1, 2]) {
      writeFileSync(join(wt.path, `f${n}.txt`), "x\n");
      sh(wt.path, "git", "add", "-A");
      sh(wt.path, "git", "commit", "-qm", `step ${n}`);
    }
    w.state.requireRepo(repoId).config.land = { method: "squash" };
    w.worktrees.setLanding(wt.id, {
      at: 1,
      check: "none",
      ready: true,
      subject: "add the feature",
      body: "Two steps.",
      fingerprint: "f",
    });
    const { result } = await w.worktrees.land(wt.id);
    expect(result.ok).toBe(true);
    expect(await parents()).toBe(1);
    expect(await subjects()).toEqual(["add the feature", "init"]);
    expect((await git(w.repo, "log", "-1", "--format=%b")).out).toBe(
      "Two steps.\n\nSquashed with the branch's earlier commits:\nstep 1\nstep 2",
    );
    expect((await git(wt.path, "rev-parse", "HEAD")).out).toBe((await git(w.repo, "rev-parse", "main")).out);
    // the mark says what main received, the one squash commit, not the two steps it was made of
    expect(w.state.worktree(wt.id)?.lands).toMatchObject([{ subjects: ["add the feature"] }]);
  });

  test("a rebase that conflicts is aborted and the branch is left as it was", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "README.md"), "theirs\n");
    sh(wt.path, "git", "commit", "-qam", "theirs");
    writeFileSync(join(w.repo, "README.md"), "ours\n");
    sh(w.repo, "git", "commit", "-qam", "ours");
    w.state.worktree(wt.id)!.promptedAt = 1;
    const { result } = await w.worktrees.land(wt.id);
    expect(result.ok).toBe(false);
    expect(result.conflict).toBe("rebase");
    // nothing landed, but a hand pressed land on this row: it moves to the top of the rail like a
    // send's, where the conflict the agent is fixing is the first thing on it
    expect(w.state.worktree(wt.id)?.promptedAt).toBeGreaterThan(1);
    // resolving them is the agent's, so it is sent the turn and the composer is left alone
    expect(result.asked).toBe(true);
    expect(sent(wt.id)).toEqual([
      {
        text: fixPrompt({ kind: "conflict", base: "main", how: "rebase", step: ran() }),
        asked: { kind: "news", why: "to rebase onto main and resolve the conflicts", toolId: row },
      },
    ]);
    expect((await git(wt.path, "status", "--porcelain")).out).toBe("");
    expect(readFileSync(join(wt.path, "README.md"), "utf8")).toBe("theirs\n");
    expect((await git(wt.path, "log", "-1", "--format=%s")).out).toBe("theirs");
  });

  test("land commits with the message it is given and merges; the worktree stays, marked landed", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    w.worktrees.setLanding(wt.id, { at: 1, check: "pass", ready: true, subject: "old words", fingerprint: "f" });
    w.state.worktree(wt.id)!.promptedAt = 1;
    const { result } = await w.worktrees.land(wt.id, "add feature\n\nOne file.");
    expect(result.ok).toBe(true);
    expect(result.message).toBe("committed and merged into main");
    // the landed row goes to the top of the rail, where it reads as the next thing to archive
    expect(w.state.worktree(wt.id)?.promptedAt).toBeGreaterThan(1);
    expect(existsSync(join(w.repo, "feature.txt"))).toBe(true);
    // main moves onto the commit itself
    expect((await git(w.repo, "log", "-1", "--format=%s", "main")).out).toBe("add feature");
    expect(w.state.worktree(wt.id)).toMatchObject({ landed: true });
    expect(w.state.worktree(wt.id)?.landing).toBeUndefined();
    expect(existsSync(wt.path)).toBe(true);
  });

  test("land takes the suggested message when none is typed, and refuses with neither", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    await expect(w.worktrees.land(wt.id)).rejects.toBeInstanceOf(UserError);
    w.worktrees.setLanding(wt.id, { at: 1, check: "none", ready: true, subject: "add the feature", fingerprint: "f" });
    expect((await w.worktrees.land(wt.id)).result.ok).toBe(true);
    expect((await git(w.repo, "log", "-1", "--format=%s", "main")).out).toBe("add the feature");
  });

  test("a land mid-turn goes through on the tree the check saw, and is refused once the agent has written since", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    w.worktrees.setLanding(wt.id, {
      at: 1,
      check: "pass",
      ready: true,
      subject: "add the feature",
      fingerprint: await treeFingerprint(wt.path),
    });
    (w.runtime.agentFor(wt.id) as unknown as FakeAgent).status = "working";
    writeFileSync(join(wt.path, "half.txt"), "y\n");
    const refused = await w.worktrees.land(wt.id);
    expect(refused.result.ok).toBe(false);
    expect(refused.result.message).toContain("changed files since the check");
    // nothing was committed and the op is off the row
    expect((await git(wt.path, "status", "--porcelain")).out).toContain("feature.txt");
    expect(w.worktrees.shippingOf(wt.id)).toBeUndefined();
    rmSync(join(wt.path, "half.txt"));
    expect((await w.worktrees.land(wt.id)).result.ok).toBe(true);
    expect(existsSync(join(w.repo, "feature.txt"))).toBe(true);
    expect(existsSync(join(w.repo, "half.txt"))).toBe(false);
  });

  test("a branch switched by hand in the worktree is the row's branch: a status reads it and a land lands it", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    const born = wt.branch;
    sh(wt.path, "git", "switch", "-q", "-c", "mine");
    writeFileSync(join(wt.path, "mine.txt"), "x\n");
    sh(wt.path, "git", "add", "-A");
    sh(wt.path, "git", "commit", "-qm", "on mine");
    const tip = (await git(wt.path, "rev-parse", "HEAD")).out;
    await w.worktrees.gitStatus(wt.id);
    expect(w.state.worktree(wt.id)?.branch).toBe("mine");
    // a land takes the checkout's branch, not the one the row was born with, which is still on
    // main with nothing to land; the checkout is not reset under the switch
    const { result } = await w.worktrees.land(wt.id);
    expect(result.ok).toBe(true);
    expect((await git(w.repo, "log", "-1", "--format=%s", "main")).out).toBe("on mine");
    expect((await git(w.repo, "merge-base", "--is-ancestor", tip, "main")).ok).toBe(true);
    // a branch not toyon's keeps its history rather than restarting from main
    expect((await git(wt.path, "rev-parse", "HEAD")).out).toBe(tip);
    expect((await git(wt.path, "branch", "--show-current")).out).toBe("mine");
    expect(w.state.worktree(wt.id)).toMatchObject({ branch: "mine", landed: true });
    expect((await git(w.repo, "branch", "--list", born)).out).toContain(born);
    // detached: the record keeps its branch, and the land says so
    sh(wt.path, "git", "switch", "-q", "--detach");
    await w.worktrees.gitStatus(wt.id);
    expect(w.state.worktree(wt.id)?.branch).toBe("mine");
  });

  test("a land with a commit to make and no message asks for one at the press, and only then", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    // nothing answers: the press is refused with the field named, and the work stays uncommitted
    const err = await w.worktrees.land(wt.id).catch((e) => e);
    expect(err).toBeInstanceOf(UserError);
    expect(err.message).toBe("no commit message yet: write one in the changes panel");
    expect(w.writing.calls).toBe(1);
    expect((await git(wt.path, "status", "--porcelain")).out).not.toBe("");
    // answered, the land commits with it
    w.writing.reply = "add the feature\n\nOne file.";
    expect((await w.worktrees.land(wt.id)).result.ok).toBe(true);
    expect(w.writing.calls).toBe(2);
    expect((await git(w.repo, "log", "-1", "--format=%s%n%b", "main")).out).toBe("add the feature\nOne file.");
    // a message typed, one on the verdict, or nothing to commit: nobody is asked
    writeFileSync(join(wt.path, "typed.txt"), "x\n");
    expect((await w.worktrees.land(wt.id, "typed by hand")).result.ok).toBe(true);
    expect((await git(w.repo, "log", "-1", "--format=%s", "main")).out).toBe("typed by hand");
    writeFileSync(join(wt.path, "suggested.txt"), "x\n");
    w.state.worktree(wt.id)!.landing = {
      at: 1,
      check: "pass",
      ready: true,
      subject: "written by the verdict",
      fingerprint: await treeFingerprint(wt.path),
    };
    expect((await w.worktrees.land(wt.id)).result.ok).toBe(true);
    expect((await git(w.repo, "log", "-1", "--format=%s", "main")).out).toBe("written by the verdict");
    writeFileSync(join(wt.path, "committed.txt"), "x\n");
    expect((await w.worktrees.commit(wt.id, "committed by hand")).ok).toBe(true);
    expect((await w.worktrees.land(wt.id)).result.ok).toBe(true);
    expect(w.writing.calls).toBe(2);
  });

  test("a commit with no message asks for one at the press, as a land does", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    // nothing answers: the press is refused with the field named, and nothing is committed
    const err = await w.worktrees.commit(wt.id, "").catch((e) => e);
    expect(err).toBeInstanceOf(UserError);
    expect(err.message).toBe("no commit message yet: write one in the changes panel");
    expect(w.writing.calls).toBe(1);
    expect((await git(wt.path, "status", "--porcelain")).out).not.toBe("");
    // answered, the commit is made with it
    w.writing.reply = "add the feature\n\nOne file.";
    expect((await w.worktrees.commit(wt.id, "")).ok).toBe(true);
    expect(w.writing.calls).toBe(2);
    expect((await git(wt.path, "log", "-1", "--format=%s%n%b")).out).toBe("add the feature\nOne file.");
    // a message typed, or one on the verdict: nobody is asked
    writeFileSync(join(wt.path, "typed.txt"), "x\n");
    expect((await w.worktrees.commit(wt.id, "typed by hand")).ok).toBe(true);
    expect((await git(wt.path, "log", "-1", "--format=%s")).out).toBe("typed by hand");
    writeFileSync(join(wt.path, "suggested.txt"), "x\n");
    w.state.worktree(wt.id)!.landing = {
      at: 1,
      check: "pass",
      ready: true,
      subject: "written by the verdict",
      fingerprint: await treeFingerprint(wt.path),
    };
    expect((await w.worktrees.commit(wt.id, "")).ok).toBe(true);
    expect((await git(wt.path, "log", "-1", "--format=%s")).out).toBe("written by the verdict");
    expect(w.writing.calls).toBe(2);
  });

  test("a land on a detached HEAD is refused, and the commits it holds stay where they are", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    sh(wt.path, "git", "switch", "-q", "--detach");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    sh(wt.path, "git", "add", "-A");
    sh(wt.path, "git", "commit", "-qm", "on no branch");
    const tip = (await git(wt.path, "rev-parse", "HEAD")).out;
    const main = (await git(w.repo, "rev-parse", "main")).out;
    // the row's own branch is level with main: merging it lands nothing, and the restart after
    // would take HEAD off the commit
    const err = await w.worktrees.land(wt.id).catch((e) => e);
    expect(err).toBeInstanceOf(UserError);
    expect(err.message).toBe(`${wt.title} is detached: check out a branch in it first`);
    expect((await git(wt.path, "rev-parse", "HEAD")).out).toBe(tip);
    expect((await git(w.repo, "rev-parse", "main")).out).toBe(main);
    expect(w.state.worktree(wt.id)?.landed).toBeUndefined();
    // the refusal lets the row go: nothing is left out on it
    expect(w.worktrees.shippingOf(wt.id)).toBeUndefined();
  });

  test("land syncs main in first when the branch is behind, and a file on main in the way refuses", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    sh(w.repo, "git", "commit", "--allow-empty", "-qm", "main moves on");
    // an edit on main the branch never touches rides along; the file the branch adds, started on
    // main too and never committed, is the one thing in the landing's way
    writeFileSync(join(w.repo, "README.md"), "edited on main\n");
    writeFileSync(join(w.repo, "feature.txt"), "started on main\n");
    const refused = await w.worktrees.land(wt.id, "add feature");
    expect(refused.result.ok).toBe(false);
    expect(refused.result.message).toContain("would overwrite (feature.txt)");
    // the commit stood: the work is safer committed, and the worktree is still there to try again
    expect(w.state.worktree(wt.id)).toBeDefined();
    expect((await git(wt.path, "status", "--porcelain")).out).toBe("");
    rmSync(join(w.repo, "feature.txt"));
    const { result } = await w.worktrees.land(wt.id);
    expect(result.ok).toBe(true);
    expect((await git(w.repo, "log", "--format=%s", "-n", "4")).out.split("\n")).toContain("main moves on");
    expect(readFileSync(join(w.repo, "README.md"), "utf8")).toBe("edited on main\n");
  });

  test("a status read marks a verdict stale once the tree no longer matches it, and clears the mark when it does again", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    w.worktrees.setLanding(wt.id, {
      at: 1,
      check: "none",
      ready: true,
      subject: "add the feature",
      fingerprint: await treeFingerprint(wt.path),
    });
    await w.worktrees.gitStatus(wt.id);
    expect(w.state.worktree(wt.id)?.landing?.ready).toBe(true);
    expect(w.state.worktree(wt.id)?.landing?.stale).toBeUndefined();
    writeFileSync(join(wt.path, "feature.txt"), "x\ny\n");
    await w.worktrees.gitStatus(wt.id);
    // the words stay for the box; the word waits on the check
    expect(w.state.worktree(wt.id)?.landing).toMatchObject({ ready: true, subject: "add the feature", stale: true });
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    await w.worktrees.gitStatus(wt.id);
    expect(w.state.worktree(wt.id)?.landing?.stale).toBeUndefined();
  });

  test("a status read under a turn tells a check still out that the tree left it; at rest it says nothing", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    const agent = w.runtime.agentFor(wt.id) as unknown as FakeAgent;
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    w.worktrees.setLanding(wt.id, {
      at: 1,
      check: "pending",
      ready: false,
      fingerprint: await treeFingerprint(wt.path),
    });
    const left: string[] = [];
    w.hub.on("treeLeftCheck", (id) => left.push(id));
    agent.status = "working";
    await w.worktrees.gitStatus(wt.id);
    expect(left).toEqual([]);
    agent.status = "idle";
    writeFileSync(join(wt.path, "feature.txt"), "x\ny\n");
    await w.worktrees.gitStatus(wt.id);
    // a hand's edit under a check at rest
    expect(left).toEqual([]);
    agent.status = "working";
    writeFileSync(join(wt.path, "feature.txt"), "x\ny\nz\n");
    await w.worktrees.gitStatus(wt.id);
    expect(left).toEqual([wt.id]);
    agent.status = "idle";
  });

  test("land is refused from main, and with nothing to land", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    expect((await w.worktrees.land(wt.id)).result.ok).toBe(false);
    const main = w.state.worktrees.find((x) => x.kind === "main")!;
    await expect(w.worktrees.land(main.id)).rejects.toBeInstanceOf(UserError);
  });

  test("a conflicted sync says so and leaves the tree as it was", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "README.md"), "theirs\n");
    sh(wt.path, "git", "commit", "-qam", "theirs");
    writeFileSync(join(w.repo, "README.md"), "ours\n");
    sh(w.repo, "git", "commit", "-qam", "ours");
    const { result } = await w.worktrees.sync(wt.id);
    expect(result.ok).toBe(false);
    expect(result.conflict).toBe("rebase");
    expect(result.asked).toBe(true);
    expect(asked(wt.id)).toEqual([fixPrompt({ kind: "conflict", base: "main", how: "rebase", step: ran() })]);
    expect((await git(wt.path, "status", "--porcelain")).out).toBe("");
    expect(readFileSync(join(wt.path, "README.md"), "utf8")).toBe("theirs\n");
  });

  test("a branch that merged main to clear a conflict is merged with after, never rebased back into it", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "README.md"), "theirs\n");
    sh(wt.path, "git", "commit", "-qam", "theirs");
    writeFileSync(join(w.repo, "README.md"), "ours\n");
    sh(w.repo, "git", "commit", "-qam", "ours");
    expect((await w.worktrees.sync(wt.id)).result.conflict).toBe("rebase");
    // the conflict resolved by a merge, the way an agent may do it whatever it was asked
    expect((await git(wt.path, "merge", "main")).ok).toBe(false);
    writeFileSync(join(wt.path, "README.md"), "both\n");
    sh(wt.path, "git", "commit", "-qam", "merge main");
    writeFileSync(join(w.repo, "newer.txt"), "x\n");
    sh(w.repo, "git", "add", "newer.txt");
    sh(w.repo, "git", "commit", "-qm", "main moves again");
    const { result } = await w.worktrees.sync(wt.id);
    expect(result).toMatchObject({ ok: true });
    expect(readFileSync(join(wt.path, "README.md"), "utf8")).toBe("both\n");
    expect(existsSync(join(wt.path, "newer.txt"))).toBe(true);
    expect((await w.worktrees.gitStatus(wt.id))?.behind).toBe(0);
  });

  test("a landing by rebase refuses a branch that holds a merge, and main stays where it was", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    sh(wt.path, "git", "add", "-A");
    sh(wt.path, "git", "commit", "-qm", "add feature");
    sh(w.repo, "git", "commit", "--allow-empty", "-qm", "main moves on");
    sh(wt.path, "git", "merge", "-q", "--no-edit", "main");
    const was = (await git(w.repo, "rev-parse", "main")).out;
    w.state.requireRepo(repoId).config.land = { method: "rebase" };
    const { result } = await w.worktrees.land(wt.id);
    expect(result).toMatchObject({ ok: false, conflict: "rebase" });
    expect(result.message).toContain("merge commit");
    expect((await git(w.repo, "rev-parse", "main")).out).toBe(was);
    // one commit is still a way to land it
    w.state.requireRepo(repoId).config.land = { method: "squash" };
    expect((await w.worktrees.land(wt.id)).result.ok).toBe(true);
  });

  test("with no method on file, a branch that holds a merge lands under a merge commit instead of being refused", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    sh(wt.path, "git", "add", "-A");
    sh(wt.path, "git", "commit", "-qm", "add feature");
    sh(w.repo, "git", "commit", "--allow-empty", "-qm", "main moves on");
    sh(wt.path, "git", "merge", "-q", "--no-edit", "main");
    const tip = (await git(wt.path, "rev-parse", "HEAD")).out;
    const { result } = await w.worktrees.land(wt.id);
    expect(result.ok).toBe(true);
    // main keeps its own line: the branch, merge and all, is the side parent
    expect(await parents()).toBe(2);
    expect((await git(w.repo, "rev-parse", "main^1")).out).not.toBe(tip);
    expect((await git(w.repo, "rev-parse", "main^2")).out).toBe(tip);
    expect((await git(w.repo, "log", "-1", "--format=%s", "main^1")).out).toBe("main moves on");
    expect(w.state.worktree(wt.id)?.landed).toBe(true);
    // an adopted branch behind main takes main in by a merge, so it lands the same way
    sh(w.repo, "git", "branch", "theirs");
    const adopted = await w.worktrees.openRef(repoId, "branch", "theirs");
    writeFileSync(join(adopted.path, "theirs.txt"), "t\n");
    sh(adopted.path, "git", "add", "-A");
    sh(adopted.path, "git", "commit", "-qm", "add theirs");
    sh(w.repo, "git", "commit", "--allow-empty", "-qm", "main moves again");
    expect((await w.worktrees.land(adopted.id)).result.ok).toBe(true);
    expect(await parents()).toBe(2);
    expect((await git(w.repo, "log", "-1", "--format=%s", "main^1")).out).toBe("main moves again");
    expect(w.state.worktree(adopted.id)?.landed).toBe(true);
  });

  describe("a sync over uncommitted work", () => {
    /** a worktree one commit ahead, with an edit, a staged new file and an untracked one */
    const dirtyWorktree = async () => {
      const repoId = await registered();
      const wt = await w.worktrees.create(repoId, "feature");
      writeFileSync(join(wt.path, "mine.txt"), "committed\n");
      sh(wt.path, "git", "add", "mine.txt");
      sh(wt.path, "git", "commit", "-qm", "mine");
      writeFileSync(join(wt.path, "mine.txt"), "edited\n");
      writeFileSync(join(wt.path, "staged.txt"), "staged\n");
      sh(wt.path, "git", "add", "staged.txt");
      writeFileSync(join(wt.path, "loose.txt"), "loose\n");
      return wt;
    };
    const mainMoves = (file: string, text: string) => {
      writeFileSync(join(w.repo, file), text);
      sh(w.repo, "git", "add", file);
      sh(w.repo, "git", "commit", "-qm", `main: ${file}`);
    };
    const porcelain = async (path: string) => (await git(path, "status", "--porcelain")).out;
    const head = async (path: string) => (await git(path, "rev-parse", "HEAD")).out;
    /** nothing of the carry is left behind: not its ref, and nothing on the shared stash stack */
    const noTrace = async (path: string) => {
      expect((await git(path, "rev-parse", "-q", "--verify", CARRIED)).ok).toBe(false);
      expect((await git(path, "stash", "list")).out).toBe("");
    };

    test("the work rides across: main comes in under it and every file reads as it did", async () => {
      const wt = await dirtyWorktree();
      mainMoves("newer.txt", "x\n");
      const { result } = await w.worktrees.sync(wt.id);
      expect(result).toMatchObject({ ok: true });
      expect(existsSync(join(wt.path, "newer.txt"))).toBe(true);
      expect((await w.worktrees.gitStatus(wt.id))?.behind).toBe(0);
      expect(readFileSync(join(wt.path, "mine.txt"), "utf8")).toBe("edited\n");
      expect(readFileSync(join(wt.path, "staged.txt"), "utf8")).toBe("staged\n");
      expect(readFileSync(join(wt.path, "loose.txt"), "utf8")).toBe("loose\n");
      await noTrace(wt.path);
    });

    test("work that no longer fits over main is the agent's to resolve, named, and the branch is back where it was", async () => {
      const wt = await dirtyWorktree();
      writeFileSync(join(wt.path, "README.md"), "mine, uncommitted\n");
      const [before, was] = [await porcelain(wt.path), await head(wt.path)];
      mainMoves("README.md", "main's\n");
      const { result } = await w.worktrees.sync(wt.id);
      expect(result).toMatchObject({ ok: false, conflict: "rebase", carried: ["README.md"], asked: true });
      expect(result.message).toContain("(README.md)");
      // no step on the chat shows the clash, so the ask names the files itself
      expect(sent(wt.id)).toEqual([
        {
          text: fixPrompt({ kind: "conflict", base: "main", how: "rebase", carried: ["README.md"] }),
          asked: { kind: "news", why: "to resolve the conflicts between the uncommitted changes and main" },
        },
      ]);
      expect(sent(wt.id)[0]?.text).toContain("the conflicts are in the uncommitted changes, in README.md");
      expect(await head(wt.path)).toBe(was);
      expect(await porcelain(wt.path)).toBe(before);
      expect(readFileSync(join(wt.path, "README.md"), "utf8")).toBe("mine, uncommitted\n");
      await noTrace(wt.path);
    });

    test("a rebase that conflicts is aborted with the work put back as it was", async () => {
      const wt = await dirtyWorktree();
      const [before, was] = [await porcelain(wt.path), await head(wt.path)];
      mainMoves("mine.txt", "main's\n");
      const { result } = await w.worktrees.sync(wt.id);
      expect(result).toMatchObject({ ok: false, conflict: "rebase" });
      expect(await head(wt.path)).toBe(was);
      expect(await porcelain(wt.path)).toBe(before);
      expect(readFileSync(join(wt.path, "mine.txt"), "utf8")).toBe("edited\n");
      await noTrace(wt.path);
    });

    test("a merge staged and not committed refuses it, and the merge is still in progress after", async () => {
      const wt = await dirtyWorktree();
      mainMoves("newer.txt", "x\n");
      sh(wt.path, "git", "commit", "-qam", "mine again");
      sh(wt.path, "git", "merge", "-q", "--no-commit", "--no-ff", "main");
      const [before, was] = [await porcelain(wt.path), await head(wt.path)];
      const { result } = await w.worktrees.sync(wt.id);
      expect(result.ok).toBe(false);
      expect(result.conflict).toBeUndefined();
      expect(result.message).toContain("merge is unfinished");
      expect((await git(wt.path, "rev-parse", "-q", "--verify", "MERGE_HEAD")).ok).toBe(true);
      expect(await head(wt.path)).toBe(was);
      expect(await porcelain(wt.path)).toBe(before);
      await noTrace(wt.path);
    });

    test("an untracked file main now has refuses by name, nothing moved", async () => {
      const wt = await dirtyWorktree();
      const before = await porcelain(wt.path);
      mainMoves("loose.txt", "main's\n");
      const { result } = await w.worktrees.sync(wt.id);
      expect(result.ok).toBe(false);
      expect(result.conflict).toBeUndefined();
      expect(result.message).toContain("loose.txt");
      expect(await porcelain(wt.path)).toBe(before);
      expect(readFileSync(join(wt.path, "loose.txt"), "utf8")).toBe("loose\n");
      await noTrace(wt.path);
    });

    const queuedOn = (id: string) => w.worktrees.snapshot().rows.find((r) => r.id === id)?.syncQueued;
    const status = (agent: FakeAgent, s: FakeAgent["status"]) => {
      agent.status = s;
      w.hub.emit("agentStatus", agent.worktreeId, s);
    };

    test("a turn in flight keeps the press: the row says so, a question out is still the turn, and the sync runs once it ends", async () => {
      const wt = await dirtyWorktree();
      mainMoves("newer.txt", "x\n");
      const agent = w.runtime.agentFor(wt.id) as unknown as FakeAgent;
      status(agent, "working");
      const { result } = await w.worktrees.sync(wt.id);
      expect(result.ok).toBe(true);
      expect(result.message).toContain("once the turn ends");
      expect(existsSync(join(wt.path, "newer.txt"))).toBe(false);
      expect(queuedOn(wt.id)).toBe(true);
      // a second press while it waits changes nothing
      expect((await w.worktrees.sync(wt.id)).result.ok).toBe(true);
      expect(queuedOn(wt.id)).toBe(true);
      status(agent, "waiting");
      await settle();
      expect(existsSync(join(wt.path, "newer.txt"))).toBe(false);
      expect(queuedOn(wt.id)).toBe(true);
      status(agent, "working");
      const holds = agent.holds;
      status(agent, "idle");
      // out from inside the status dispatch, and the chat is not held for it
      expect(queuedOn(wt.id)).toBeUndefined();
      expect(agent.held).toBe(false);
      await until(() => existsSync(join(wt.path, "newer.txt")));
      await until(() => !agent.held && w.worktrees.shippingOf(wt.id) === undefined);
      // the carry held the queue, and nothing else of the sync did
      expect(agent.holds).toBeGreaterThan(holds);
      expect(readFileSync(join(wt.path, "mine.txt"), "utf8")).toBe("edited\n");
      expect(readFileSync(join(wt.path, "loose.txt"), "utf8")).toBe("loose\n");
      expect((await w.worktrees.gitStatus(wt.id))?.behind).toBe(0);
      await noTrace(wt.path);
    });

    test("a turn that starts under the sync keeps the press again, and the sync runs when that turn ends", async () => {
      const wt = await dirtyWorktree();
      mainMoves("newer.txt", "x\n");
      const agent = w.runtime.agentFor(wt.id) as unknown as FakeAgent;
      // a message sent on the op's first frame starts a turn before the carry is reached
      let started = false;
      w.hub.on("worktreesChanged", () => {
        if (started || w.worktrees.shippingOf(wt.id)?.op !== "sync-main") return;
        started = true;
        status(agent, "working");
      });
      const { result } = await w.worktrees.sync(wt.id);
      expect(started).toBe(true);
      expect(result.ok).toBe(true);
      expect(result.message).toContain("once the turn ends");
      expect(existsSync(join(wt.path, "newer.txt"))).toBe(false);
      expect(readFileSync(join(wt.path, "mine.txt"), "utf8")).toBe("edited\n");
      expect(queuedOn(wt.id)).toBe(true);
      status(agent, "idle");
      await until(() => existsSync(join(wt.path, "newer.txt")));
      await until(() => !agent.held && w.worktrees.shippingOf(wt.id) === undefined);
      expect(queuedOn(wt.id)).toBeUndefined();
      expect(readFileSync(join(wt.path, "mine.txt"), "utf8")).toBe("edited\n");
      await noTrace(wt.path);
    });

    test("a queued sync taken back runs nothing when the turn ends; a clean tree under a turn syncs at once", async () => {
      const wt = await dirtyWorktree();
      mainMoves("newer.txt", "x\n");
      const agent = w.runtime.agentFor(wt.id) as unknown as FakeAgent;
      status(agent, "working");
      await w.worktrees.sync(wt.id);
      expect(queuedOn(wt.id)).toBe(true);
      w.worktrees.unqueueSync(wt.id);
      expect(queuedOn(wt.id)).toBeUndefined();
      status(agent, "idle");
      await settle();
      expect(existsSync(join(wt.path, "newer.txt"))).toBe(false);
      expect(agent.held).toBe(false);
      // nothing uncommitted means no gap for a tool to write into
      sh(wt.path, "git", "add", "-A");
      sh(wt.path, "git", "commit", "-qm", "all of it");
      status(agent, "working");
      expect((await w.worktrees.sync(wt.id)).result.ok).toBe(true);
      expect(existsSync(join(wt.path, "newer.txt"))).toBe(true);
      expect(queuedOn(wt.id)).toBeUndefined();
    });

    test("a queued sync that fails says so on the chat as the daemon's own, and lets the queue go", async () => {
      const wt = await dirtyWorktree();
      // a file main now has that is untracked here: the one sync refusal nobody is asked to fix
      mainMoves("loose.txt", "main's\n");
      const failed: string[] = [];
      w.hub.on("failed", (_id, message) => failed.push(message));
      const agent = w.runtime.agentFor(wt.id) as unknown as FakeAgent;
      status(agent, "working");
      await w.worktrees.sync(wt.id);
      status(agent, "idle");
      await until(() => failed.length > 0);
      expect(failed[0]).toContain("(loose.txt)");
      await until(() => !agent.held);
      expect(readFileSync(join(wt.path, "loose.txt"), "utf8")).toBe("loose\n");
      await noTrace(wt.path);
    });

    test("a queued sync that conflicts is the agent's once the queue lets go, with no line of the daemon's own", async () => {
      const wt = await dirtyWorktree();
      // main moves a file the uncommitted work here changed
      writeFileSync(join(wt.path, "README.md"), "mine, uncommitted\n");
      mainMoves("README.md", "main's\n");
      const failed: string[] = [];
      w.hub.on("failed", (_id, message) => failed.push(message));
      const agent = w.runtime.agentFor(wt.id) as unknown as FakeAgent;
      status(agent, "working");
      await w.worktrees.sync(wt.id);
      status(agent, "idle");
      // written after the sync, with the queue free: sent as it is written
      await until(() => sent(wt.id).length === 1);
      expect(sent(wt.id)[0]?.asked).toMatchObject({ kind: "news" });
      expect(sent(wt.id)[0]?.text).toContain("the conflicts are in the uncommitted changes");
      expect(agent.held).toBe(false);
      await settle();
      expect(failed).toEqual([]);
      await noTrace(wt.path);
    });

    test("a commit still running when the turn ends keeps the press, and the commit's end runs the sync", async () => {
      const wt = await dirtyWorktree();
      mainMoves("newer.txt", "x\n");
      // a pre-commit hook that waits for a file: the commit is the op out until the test says so
      const gate = `${w.repo}.gate`;
      const hooks = join(w.repo, ".git", "hooks");
      mkdirSync(hooks, { recursive: true });
      writeFileSync(join(hooks, "pre-commit"), `#!/bin/sh\nwhile [ ! -f "${gate}" ]; do sleep 0.05; done\n`, {
        mode: 0o755,
      });
      const agent = w.runtime.agentFor(wt.id) as unknown as FakeAgent;
      status(agent, "working");
      await w.worktrees.sync(wt.id);
      const commit = w.worktrees.commit(wt.id, "mine, under the turn");
      await until(() => w.worktrees.shippingOf(wt.id)?.op === "commit");
      status(agent, "idle");
      expect(queuedOn(wt.id)).toBe(true);
      expect(existsSync(join(wt.path, "newer.txt"))).toBe(false);
      writeFileSync(gate, "");
      expect((await commit).ok).toBe(true);
      await until(() => existsSync(join(wt.path, "newer.txt")));
      await until(() => !agent.held && w.worktrees.shippingOf(wt.id) === undefined);
      expect(queuedOn(wt.id)).toBeUndefined();
      expect((await w.worktrees.gitStatus(wt.id))?.behind).toBe(0);
      await noTrace(wt.path);
    });

    test("archiving a row with a sync waiting drops the press rather than run it in the directory on its way out", async () => {
      const wt = await dirtyWorktree();
      mainMoves("newer.txt", "x\n");
      const failed: string[] = [];
      w.hub.on("failed", (_id, message) => failed.push(message));
      const agent = w.runtime.agentFor(wt.id) as unknown as FakeAgent;
      status(agent, "working");
      await w.worktrees.sync(wt.id);
      expect(queuedOn(wt.id)).toBe(true);
      // the stop of a real session settles the turn while the row is still on the record
      agent.close = async () => status(agent, "idle");
      await w.worktrees.archiveWorktree(wt.id);
      await settle();
      expect(failed).toEqual([]);
      expect(existsSync(wt.path)).toBe(false);
    });
  });

  test("commit with an empty message is a UserError", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    await expect(w.worktrees.commit(wt.id, "  ")).rejects.toBeInstanceOf(UserError);
  });

  // the rail's badges stand for 10s between reads; a landing op that moves the worktree's own HEAD
  // has to read them again before its frame, or the rail keeps showing the count the person just
  // acted on
  test("sync and commit refresh the badge counts at once and push a worktrees frame", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    // create's setup and procs run behind it, and runtime.start emits once the proxy is up; a frame
    // from that landing inside a sync or commit below would be counted as theirs
    await until(() => w.runtime.get(wt.id)?.proxy != null);
    // the frames an op pushes while it runs list it (its start, each step); the one that carries
    // the fresh counts is the one with the op gone, and there is one of those
    let frames = 0;
    w.hub.on("worktreesChanged", () => {
      if (!w.worktrees.shippingOf(wt.id)) frames++;
    });
    const row = async () => (await counted()).find((s) => s.id === wt.id)!;

    sh(w.repo, "git", "commit", "--allow-empty", "-m", "main moves on");
    w.worktrees.invalidateCounts();
    expect((await row()).behind).toBe(1);

    frames = 0;
    expect((await w.worktrees.sync(wt.id)).result.ok).toBe(true);
    expect(frames).toBe(1);
    expect((await row()).behind).toBe(0);
    expect((await row()).ahead).toBe(0);

    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    frames = 0;
    expect((await w.worktrees.commit(wt.id, "add feature")).ok).toBe(true);
    expect(frames).toBe(1);
    expect((await row()).ahead).toBe(1);
  });
});

describe("a verdict cleared mid-read", () => {
  test("a status read whose verdict goes while the tree is fingerprinted keeps its answer and does not throw", async () => {
    const repoId = await registered();
    const wt = await w.worktrees.create(repoId, "feature");
    writeFileSync(join(wt.path, "feature.txt"), "x\n");
    const row = w.state.worktree(wt.id)!;
    row.landing = {
      at: 1,
      check: "pass",
      ready: true,
      why: "",
      subject: "add feature",
      body: "",
      fingerprint: await treeFingerprint(wt.path),
    };
    let release = () => {};
    w.fingerprinting.gate = new Promise<void>((r) => {
      release = r;
    });
    const entered = w.fingerprinting.entered;
    const written: string[] = [];
    const stderr = spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    });
    try {
      const read = w.worktrees.gitStatus(wt.id);
      await until(() => w.fingerprinting.entered > entered);
      // a settle takes the verdict off the record while the read is between its git calls
      w.worktrees.setLanding(wt.id, undefined);
      release();
      const info = await read;
      expect(info).not.toBeNull();
      expect(info?.files.map((f) => f.path)).toEqual(["feature.txt"]);
      expect(w.state.worktree(wt.id)?.landing).toBeUndefined();
      expect(written.filter((l) => l.includes("git status failed"))).toEqual([]);
    } finally {
      stderr.mockRestore();
    }
  });
});
