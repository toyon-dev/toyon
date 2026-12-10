import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProcState, RepoInfo, WorktreeInfo } from "@toyon/shared";
import { RESTART_TOOL } from "@toyon/shared";
import { fakeAgents, fakeFactories } from "../../test/helpers/fakes.ts";
import { tmpRepo } from "../../test/helpers/tmp-repo.ts";
import type { McpToolResult } from "../agent/mcp.ts";
import { Hub } from "../core/hub.ts";
import { fireAndForget } from "../core/log.ts";
import { StateStore } from "../core/state.ts";
import { type RestartDid, RuntimeRegistry } from "../runtime/registry.ts";
import { type RestartDeps, RestartTool } from "./restart.ts";

// The `restart` tool: the agent restarts one run command of its own worktree and is told whether
// it came back. It runs here over the real registry with fake procs, so each answer is read off
// the state the restart left, the way the agent's is.

const repo: RepoInfo = {
  id: "r",
  path: "/nowhere",
  name: "x",
  defaultBranch: "main",
  config: {
    run: {
      web: "bun dev",
      api: { cmd: "bun api.ts", paths: ["server/**"], remotes: { stage: "https://api.stage.example.com" } },
      cli: { cmd: "cargo run -- demo.txt", view: "terminal" },
    },
  },
  configFile: ".toyon/settings.json",
  needsSetup: false,
  tier: { api: { paths: ["server/**"] } },
};
const row = (id: string, extra: Partial<WorktreeInfo> = {}): WorktreeInfo => ({
  id,
  repoId: "r",
  path: `/nowhere/${id}`,
  branch: `toyon/${id}`,
  kind: "worktree",
  proxyPort: 1,
  title: id,
  createdAt: 0,
  ...extra,
});

let cleanup = () => {};
afterEach(() => cleanup());

function make(
  worktrees: WorktreeInfo[] = [row("a")],
  opts: { repo?: RepoInfo; waitMs?: number; runtime?: RestartDeps["runtime"] } = {},
) {
  const t = tmpRepo();
  const state = new StateStore(t.paths, { repos: [opts.repo ?? { ...repo }], worktrees, sessions: {} });
  cleanup = () => {
    state.flushGroups();
    t.cleanup();
  };
  const hub = new Hub();
  const f = fakeFactories();
  const registry = new RuntimeRegistry({
    hub,
    state,
    paths: t.paths,
    agents: fakeAgents(t.paths.agentsDir),
    bridgeScript: () => "",
    groupAlive: () => false,
    ...f.factories,
  });
  const logs: Array<[string, string, string]> = [];
  hub.on("log", (id, proc, line) => logs.push([id, proc, line]));
  const unparked: string[] = [];
  const tool = new RestartTool({
    state,
    runtime: opts.runtime ?? registry,
    // what the service's startPreview does: the record first, then the wake
    unpark: (id) => {
      unparked.push(id);
      const wt = state.worktree(id);
      if (wt) delete wt.parked;
      fireAndForget(id, registry.wake(id), "start a parked preview");
    },
    waitMs: opts.waitMs ?? 2000,
    graceMs: 40,
    pollMs: 5,
  });
  const start = async (id: string) => {
    await registry.start(state.requireWorktree(id), state.requireRepo("r"));
    return f.procs.get(id)!;
  };
  const call = async (id: string, name: string, reason = "a new system was added"): Promise<McpToolResult> =>
    tool.call(id, { name, reason });
  /** the same call, read as a refusal */
  const refusal = async (id: string, args: unknown): Promise<string> => {
    const r = await tool.call(id, args);
    expect(r.isError).toBe(true);
    return r.text;
  };
  return { ...f, t, state, hub, registry, tool, logs, unparked, start, call, refusal };
}

const TAIL = "\nIts last output:\n```\ncompiling\nerror: no such system\n```";

describe("the restart tool", () => {
  test("describes what the worktree runs right now", () => {
    const { tool } = make([row("a"), row("o", { sources: { api: { at: { by: "hand" } } } })]);
    expect(tool.tool("a").name).toBe(RESTART_TOOL);
    expect(tool.tool("a").description).toContain("It waits up to 45 seconds");
    expect(tool.tool("a").description).toEndWith("Right now this worktree runs web, cli and reaches api on main.");
    expect(tool.tool("o").description).toEndWith("Right now this worktree runs web, api, cli.");
    const unconfirmed = make([row("a")], { repo: { ...repo, needsSetup: true } });
    expect(unconfirmed.tool.tool("a").description).toEndWith("Right now nothing runs here.");
  });

  test("restarts the one command, says why on its log, and answers once its port does", async () => {
    const { start, call, logs } = make([row("a"), row("o", { sources: { api: { at: { by: "hand" } } } })]);
    const procs = await start("a");
    const r = await call("a", "web", "  a new system\n was added ");
    expect(r.isError).toBeUndefined();
    expect(r.text).toMatch(/^web restarted and answers on its port again, after \d+\.\ds\.$/);
    expect(procs.restarts).toEqual(["web"]);
    expect(logs).toEqual([["a", "web", "restarting: the agent asked (a new system was added)"]]);
    // a shared command this worktree runs itself is its own to restart
    const owned = await start("o");
    expect((await call("o", "api")).text).toStartWith("api restarted and answers on its port again");
    expect(owned.restarts).toEqual(["api"]);
  });

  test("a command that ignored $PORT comes back with the note on where it listens", async () => {
    const { start, call } = make();
    const procs = await start("a");
    procs.fate.set("web", { detail: "ignoring $PORT: listening on :5173." });
    expect((await call("a", "web")).text).toMatch(/again, after \d+\.\ds\. ignoring \$PORT: listening on :5173\.$/);
  });

  test("cold, asleep or under changed settings, the whole set comes up and the answer says so", async () => {
    const cold = make();
    expect((await cold.call("a", "web")).text).toMatch(
      /^web is up: this worktree's commands started, and it answers on its port after \d+\.\ds\.$/,
    );
    expect(cold.procs.get("a")!.started.map((p) => p.name)).toEqual(["cli", "web"]);
    cleanup();

    const asleep = make();
    await asleep.start("a");
    await asleep.registry.sleep("a", "nobody looked");
    expect((await asleep.call("a", "web")).text).toStartWith("web is up: this worktree's commands woke, and it");
    cleanup();

    // a command the settings file has only just named starts when it is asked for by name
    const moved = make();
    await moved.start("a");
    const cfg = moved.state.requireRepo("r");
    cfg.config = { ...cfg.config, run: { ...cfg.config.run, jobs: "bun jobs.ts" } };
    expect((await moved.call("a", "jobs")).text).toStartWith(
      "jobs is up: this worktree's commands started again under the settings file as it is now, and it answers",
    );
    expect(moved.procs.get("a")!.started.map((p) => p.name)).toContain("jobs");
    expect(moved.procs.get("a")!.restarts).toEqual([]);
  });

  test("a parked worktree's preview is asked for, and the answer waits for it", async () => {
    const { call, unparked, state, procs } = make([row("a", { parked: true })]);
    expect((await call("a", "web")).text).toStartWith("web is up: this worktree's commands started");
    expect(unparked).toEqual(["a"]);
    expect(state.worktree("a")?.parked).toBeUndefined();
    expect(procs.get("a")!.restarts).toEqual([]);
  });

  test("a command that does not come back is said to be down, with what its run printed", async () => {
    const down = async (fate: Partial<ProcState>) => {
      const { start, call } = make();
      const procs = await start("a");
      procs.fate.set("web", fate);
      procs.tails.set("web", ["compiling", "error: no such system"]);
      const r = await call("a", "web");
      cleanup();
      return r;
    };
    expect(await down({ status: "crashed", exitCode: 1 })).toEqual({
      text: `web did not come back: it exited with code 1.${TAIL}`,
      isError: true,
    });
    expect(await down({ status: "crashed" })).toEqual({
      text: `web did not come back: it could not be started.${TAIL}`,
      isError: true,
    });
    expect(await down({ status: "stopped", exitCode: 0 })).toEqual({
      text: `web did not come back: it exited at once with code 0. A run command has to keep running.${TAIL}`,
      isError: true,
    });
    expect(await down({ status: "unreachable", detail: "nothing listening on :4000 after 60s." })).toEqual({
      text: `web did not come back: nothing listening on :4000 after 60s.${TAIL}`,
      isError: true,
    });
    cleanup = () => {};
  });

  test("a command still starting when the wait is up is said to be starting, not failed", async () => {
    const { start, call } = make([row("a")], { waitMs: 1000 });
    const procs = await start("a");
    procs.fate.set("web", { status: "starting" });
    procs.tails.set("web", ["compiling", "error: no such system"]);
    const began = Date.now();
    expect(await call("a", "web")).toEqual({
      text: `web restarted and has not answered on its port after 1s. It is still starting; the paragraph behind your next message says where it stands.${TAIL}`,
    });
    expect(Date.now() - began).toBeLessThan(1500);
  });

  test("a stop that ran past the usual three seconds is said apart from the start", async () => {
    const { start, call } = make([row("a")], { waitMs: 8000 });
    const procs = await start("a");
    // a command with a stopTimeout, saving its state on the way out
    procs.stopTakes.set("web", 3200);
    expect((await call("a", "web")).text).toMatch(
      /^web restarted and answers on its port again, after 3\.\ds \(3\.\ds of that was the old run stopping\)\.$/,
    );
  }, 10_000);

  test("out of time with the last run still going, the answer says stopping, not starting", async () => {
    const { start, call } = make([row("a")], { waitMs: 1000 });
    const procs = await start("a");
    procs.stopTakes.set("web", 1400);
    expect(await call("a", "web")).toEqual({
      text: "web is still stopping after 1s. Toyon starts it again once it has exited; the paragraph behind your next message says where it stands.",
    });
    await Bun.sleep(500);
  });

  test("a wake that waits for the last run to go is on its way, not down", async () => {
    const { start, call, registry } = make();
    const procs = await start("a");
    await registry.sleep("a", "nobody looked");
    procs.wakeTakes = 200;
    expect((await call("a", "web")).text).toStartWith("web is up: this worktree's commands woke, and it answers");
  });

  test("a restart that never lets go is answered at the bound all the same", async () => {
    const stuck: RestartDeps["runtime"] = {
      get: () => undefined,
      isSettingUp: () => false,
      settling: () => false,
      restartProc: () => new Promise<RestartDid>(() => {}),
    };
    const { call } = make([row("a")], { waitMs: 1000, runtime: stuck });
    expect((await call("a", "web")).text).toStartWith("web restarted and has not answered on its port after 1s.");
  });

  test("a terminal command is run again: started, or ended with its result inside the grace", async () => {
    const { start, call } = make();
    const procs = await start("a");
    expect(await call("a", "cli")).toEqual({ text: "cli started again in the terminal beside this chat." });
    expect(procs.restarts).toEqual(["cli"]);
    procs.tails.set("cli", ["compiling", "error: no such system"]);
    procs.fate.set("cli", { status: "stopped", exitCode: 2 });
    expect(await call("a", "cli")).toEqual({ text: `cli ran again and ended with exit code 2.${TAIL}` });
    procs.fate.set("cli", { status: "stopped", exitCode: 0 });
    expect(await call("a", "cli")).toEqual({ text: "cli ran again and ended with exit code 0." });
    procs.fate.set("cli", { status: "crashed" });
    expect(await call("a", "cli")).toEqual({ text: `cli did not start.${TAIL}`, isError: true });
  });

  test("a terminal run the person typed into is theirs: left running, the rerun offered", async () => {
    const { start, refusal } = make();
    const procs = await start("a");
    procs.typed.add("cli");
    expect(await refusal("a", { name: "cli", reason: "new flag" })).toBe(
      "The user has typed into cli, so that run is theirs: Toyon left it running and offered them the rerun. To see your change run now, run the command yourself with your shell tool.",
    );
    expect(procs.restarts).toEqual([]);
    expect(procs.states().find((p) => p.name === "cli")?.stale).toBe(true);
  });

  test("two calls for one command are one restart and one answer", async () => {
    const { start, tool } = make();
    const procs = await start("a");
    const one = tool.call("a", { name: "web", reason: "first" });
    const two = tool.call("a", { name: "web", reason: "second" });
    expect(two).toBe(one);
    expect((await one).text).toStartWith("web restarted and answers");
    expect(procs.restarts).toEqual(["web"]);
    // once it has answered, the next call is a restart of its own
    await tool.call("a", { name: "web", reason: "third" });
    expect(procs.restarts).toEqual(["web", "web"]);
  });

  test("refuses what is not this worktree's to restart, and says whose it is", async () => {
    const { start, refusal, registry, procs } = make([
      row("a"),
      row("m", { kind: "main" }),
      row("p", { mode: "plan" }),
      row("s", { sources: { api: { at: { remote: "stage" } } } }),
    ]);
    const a = await start("a");
    const ok = { name: "web", reason: "why" };
    expect(await refusal("a", {})).toBe("restart takes { name: string, reason: string }.");
    expect(await refusal("a", { name: "web" })).toBe("restart takes { name: string, reason: string }.");
    expect(await refusal("a", ["web"])).toBe("restart takes { name: string, reason: string }.");
    expect(await refusal("nope", ok)).toBe("unknown worktree");
    expect(await refusal("a", { name: " ", reason: "why" })).toContain("Name the command to restart");
    expect(await refusal("a", { name: "web", reason: " " })).toContain("Say why in `reason`");
    expect(await refusal("a", { name: "web", reason: "x".repeat(301) })).toBe(
      "The reason is over 300 characters; say it in a sentence.",
    );
    expect(await refusal("m", ok)).toBe(
      "This is the project's main checkout; its commands are not restarted from a chat.",
    );
    expect(await refusal("p", ok)).toBe(
      "This worktree is in plan mode; nothing here has changed for a restart to pick up. Say in the plan that web will need a restart.",
    );
    expect(await refusal("a", { name: "nope", reason: "why" })).toBe(
      'No command "nope" in .toyon/settings.json. The commands this worktree runs: web, cli.',
    );
    // main's instance serves every worktree: never restarted from one of them
    expect(await refusal("a", { name: "api", reason: "why" })).toBe(
      "api runs on main for every worktree, and this one reaches it there, so it is not restarted from here. Call the own tool with api to run it in this worktree; it starts fresh there, and restart reaches it from then on.",
    );
    expect(await refusal("s", { name: "api", reason: "why" })).toBe(
      "The page here points api at stage (https://api.stage.example.com). No api runs in this worktree to restart.",
    );
    // a take-over whose setup is still running: the record says main's, the place is held here
    registry.preparing("a", "api", "bun api.ts", "setup: uv sync");
    expect(await refusal("a", { name: "api", reason: "why" })).toBe(
      "api is still setting up here and starts when that is done; there is nothing to restart yet.",
    );
    registry.markSetup("a", true);
    expect(await refusal("a", ok)).toBe(
      "Toyon is still setting this worktree up, so nothing runs here yet. Call restart again once its setup is through.",
    );
    expect(a.restarts).toEqual([]);
    expect([...procs.keys()]).toEqual(["a"]);
  });

  test("a command the worktree's run names and nothing started is said to be absent", async () => {
    const gone: RestartDeps["runtime"] = {
      get: () => undefined,
      isSettingUp: () => false,
      settling: () => false,
      restartProc: async () => "absent",
    };
    const { refusal } = make([row("a")], { runtime: gone });
    expect(await refusal("a", { name: "web", reason: "why" })).toBe(
      "web is not running in this worktree, so there is nothing to restart.",
    );
  });

  test("in a project with no settings Toyon has taken, it refuses and starts nothing itself", async () => {
    const { refusal, procs } = make([row("a")], { repo: { ...repo, needsSetup: true } });
    expect(await refusal("a", { name: "web", reason: "the settings file is written" })).toBe(
      "This project has no settings file Toyon can read yet, so nothing runs here. Toyon starts its commands once you write one.",
    );
    expect(procs.size).toBe(0);
  });

  test("a settings file that will not read is the answer, and nothing is restarted under it", async () => {
    const { t, state, start, refusal } = make();
    const procs = await start("a");
    const own = join(t.paths.worktreesDir, "a");
    mkdirSync(join(own, ".toyon"), { recursive: true });
    writeFileSync(join(own, ".toyon/settings.json"), "{ nope");
    state.requireWorktree("a").path = own;
    const said = await refusal("a", { name: "web", reason: "why" });
    expect(said).toStartWith("The settings file will not read (.toyon/settings.json is not valid JSON");
    expect(said).toEndWith("). Fix it, then call restart again.");
    expect(procs.restarts).toEqual([]);
  });
});
