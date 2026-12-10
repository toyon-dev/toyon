// The `restart` tool: the agent restarts one run command of its own worktree and is told whether
// it came back. A hot reload patches a running process and cannot patch everything (startup code,
// a new system, a changed config, the server's own source), and the agent is the one who knows
// which of its changes was that kind. It is the restart the person presses in the proc's menu,
// plus the answer a person reads off the preview: the port answers again, or it does not and here
// is what the run printed. Hence no card (a restart loses nothing a press does not bring back) and
// no note beside the call's own row, which already names the command and the reason. It refuses
// in plan mode, where the agent has changed nothing a reload could have missed. It never reaches
// main's instance of a shared command: that one serves every worktree, and `own` is how this one
// gets an instance it may restart. In a project whose settings nobody has confirmed it refuses
// too: when an agent-written settings file first takes effect is not this tool's to move.

import type { ProcState, RepoInfo, WorktreeInfo } from "@toyon/shared";
import { RESTART_TOOL, remoteOf, streamKey } from "@toyon/shared";
import type { McpTool, McpToolResult, ToolProvider } from "../agent/mcp.ts";
import { fireAndForget, took } from "../core/log.ts";
import type { StateStore } from "../core/state.ts";
import { configFor } from "../repos/config.ts";
import { KILL_GRACE_MS } from "../runtime/kill.ts";
import type { RestartDid, RuntimeRegistry } from "../runtime/registry.ts";
import { resolveRun, spawnsOf } from "../runtime/run.ts";

/** How long the whole call may take: under the minute the daemon gives a tool call, and under the
 * minute an adapter gives one before it stops listening. A command still starting then is said to
 * be still starting; the paragraph behind the agent's next message carries where it got to. */
export const RESTART_WAIT_MS = 45_000;
/** How long a terminal command is watched after it starts. It is `running` from its spawn, so a
 * run that fails at once would otherwise be reported as started. */
export const TERMINAL_GRACE_MS = 2_000;
const POLL_MS = 100;
/** a sentence for the call's row, not an account of the work */
export const REASON_MAX = 300;
const TAIL_LINES = 20;
const TAIL_WIDTH = 240;

export interface RestartDeps {
  state: StateStore;
  runtime: Pick<RuntimeRegistry, "get" | "restartProc" | "isSettingUp" | "settling">;
  /** a parked worktree's preview is asked for */
  unpark: (worktreeId: string) => void;
  /** the bounds, shortened by the tests */
  waitMs?: number;
  graceMs?: number;
  pollMs?: number;
}

const SHAPE = "restart takes { name: string, reason: string }.";

const refused = (text: string): McpToolResult => ({ text, isError: true });
const list = (names: string[]) => names.join(", ");

export class RestartTool implements ToolProvider {
  /** the calls still out, by worktree and command: a second call for the same command gets the
   * first one's answer, so two calls are one restart and one account of it */
  private flights = new Map<string, Promise<McpToolResult>>();

  constructor(private d: RestartDeps) {}

  tool(worktreeId: string): McpTool {
    const wt = this.d.state.worktree(worktreeId);
    const repo = wt && this.d.state.repo(wt.repoId);
    const run = wt && repo && !repo.needsSetup ? resolveRun(configFor(wt, repo), wt, repo.tier ?? {}) : null;
    const here = run ? spawnsOf(run) : [];
    const away = run?.borrowed ?? [];
    const now =
      here.length === 0 && away.length === 0
        ? "Right now nothing runs here."
        : here.length === 0
          ? `Right now this worktree runs nothing of its own and reaches ${list(away)} on main.`
          : away.length === 0
            ? `Right now this worktree runs ${list(here)}.`
            : `Right now this worktree runs ${list(here)} and reaches ${list(away)} on main.`;
    return {
      name: RESTART_TOOL,
      description: `Restart one run command of this worktree, by its name in the settings file, when a change needs it to start again: startup code, a new system, a changed config, anything the command's own reload does not pick up. Not after every edit: a dev server reloads the files it watches, and Toyon runs a terminal command again when your turn ends. It waits up to ${Math.round(RESTART_WAIT_MS / 1000)} seconds and says whether the command came back, with its last output when it did not. A command this worktree reaches on main is not restarted from here: call own first. ${now}`,
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "The command, by its name in the settings file." },
          reason: {
            type: "string",
            description: `Why it needs a restart, in a sentence of at most ${REASON_MAX} characters: the user reads it on this call's row.`,
          },
        },
        required: ["name", "reason"],
        additionalProperties: false,
      },
    };
  }

  call(worktreeId: string, args: unknown): Promise<McpToolResult> | McpToolResult {
    const a = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : null;
    if (!a || typeof a.name !== "string" || typeof a.reason !== "string") return refused(SHAPE);
    const wt = this.d.state.worktree(worktreeId);
    const repo = wt && this.d.state.repo(wt.repoId);
    if (!wt || !repo) return refused("unknown worktree");
    const name = a.name.trim();
    if (!name) return refused("Name the command to restart, as the settings file names it.");
    const reason = a.reason.replace(/\s+/g, " ").trim();
    if (!reason) return refused("Say why in `reason`: the user reads it on this call's row.");
    if (reason.length > REASON_MAX) {
      return refused(`The reason is over ${REASON_MAX} characters; say it in a sentence.`);
    }
    if (wt.kind === "main") {
      return refused("This is the project's main checkout; its commands are not restarted from a chat.");
    }
    if (wt.mode === "plan") {
      return refused(
        `This worktree is in plan mode; nothing here has changed for a restart to pick up. Say in the plan that ${name} will need a restart.`,
      );
    }
    if (this.d.runtime.isSettingUp(wt.id)) return refused(SETTING_UP);
    if (repo.needsSetup) {
      return refused(
        "This project has no settings file Toyon can read yet, so nothing runs here. Toyon starts its commands once you write one.",
      );
    }
    const key = streamKey(wt.id, name);
    const out = this.flights.get(key);
    if (out) return out;
    const flight = this.restart(wt, repo, name, reason).finally(() => this.flights.delete(key));
    this.flights.set(key, flight);
    return flight;
  }

  private async restart(wt: WorktreeInfo, repo: RepoInfo, name: string, reason: string): Promise<McpToolResult> {
    const cfg = configFor(wt, repo);
    if (cfg.reason) {
      return refused(`The settings file will not read (${cfg.reason}). Fix it, then call restart again.`);
    }
    const run = resolveRun(cfg, wt, repo.tier ?? {});
    if (!(name in run.procs)) {
      return refused(
        `No command "${name}" in ${cfg.file}. The commands this worktree runs: ${list(spawnsOf(run)) || "none"}.`,
      );
    }
    if (name in run.pointed) {
      return refused(
        `The page here points ${name} at ${remoteOf(wt.sources?.[name]?.at)} (${run.pointed[name]}). No ${name} runs in this worktree to restart.`,
      );
    }
    if (run.borrowed.includes(name)) {
      // a take-over whose setup is still running: the record says main's until it is through
      if (this.stateOf(wt.id, name)?.status === "preparing") return refused(preparing(name));
      return refused(
        `${name} runs on main for every worktree, and this one reaches it there, so it is not restarted from here. Call the own tool with ${name} to run it in this worktree; it starts fresh there, and restart reaches it from then on.`,
      );
    }
    if (wt.parked) this.d.unpark(wt.id);
    const waitMs = this.d.waitMs ?? RESTART_WAIT_MS;
    const began = Date.now();
    const asked = this.d.runtime.restartProc(wt.id, name, `restarting: the agent asked (${reason})`);
    const did = await Promise.race([asked, Bun.sleep(waitMs).then(() => null)]);
    if (did === null) {
      // still behind a stop or a start that has not let go; it goes on, and says so if it fails
      fireAndForget(wt.id, asked, "restart asked by the agent");
      return { text: this.slow(wt.id, name, "restarted", waitMs) };
    }
    switch (did) {
      case "setup":
        return refused(SETTING_UP);
      case "preparing":
        return refused(preparing(name));
      case "absent":
        return refused(absent(name));
      case "held":
        return refused(
          `The user has typed into ${name}, so that run is theirs: Toyon left it running and offered them the rerun. To see your change run now, run the command yourself with your shell tool.`,
        );
      default:
        // for a restart of the one command, the call came back when its last run was gone and the
        // next one spawned: the time so far is what the stop took
        return this.settle(wt.id, name, did, began, began + waitMs, did === "restarted" ? Date.now() - began : 0);
    }
  }

  /** watch the command until it is up, down or out of time, and say which */
  private async settle(
    id: string,
    name: string,
    did: Exclude<RestartDid, "setup" | "preparing" | "absent" | "held">,
    began: number,
    deadline: number,
    stopMs: number,
  ): Promise<McpToolResult> {
    const graceMs = this.d.graceMs ?? TERMINAL_GRACE_MS;
    const pollMs = this.d.pollMs ?? POLL_MS;
    const verb = did === "restarted" ? "restarted" : "started";
    let graceEnds: number | undefined;
    for (;;) {
      const st = this.stateOf(id, name);
      const now = Date.now();
      if (!st) {
        // the set is being brought back under it (a settings change read meanwhile): on its way
        if (!this.d.runtime.settling(id)) return refused(absent(name));
      } else if (st.view === "terminal") {
        if (st.status !== "running") return this.ranOnce(id, st);
        graceEnds ??= now + graceMs;
        if (now >= graceEnds) return { text: `${name} started again in the terminal beside this chat.` };
      } else if (st.status === "running") {
        return { text: up(st, did, now - began, stopMs) };
      } else if (st.status !== "starting" && st.status !== "preparing" && st.status !== "stopping") {
        // (stopping is on its way too: a wake on the heels of a sleep spawns once the last run has gone)
        return refused(`${down(st)}${this.tail(id, name)}`);
      }
      if (now >= deadline) return { text: this.slow(id, name, verb, deadline - began) };
      await Bun.sleep(pollMs);
    }
  }

  /** a terminal command whose run ended inside the grace: its result, or that it never started */
  private ranOnce(id: string, st: ProcState): McpToolResult {
    if (st.status === "crashed") return refused(`${st.name} did not start.${this.tail(id, st.name)}`);
    if (st.status !== "stopped" || st.exitCode == null) return refused(down(st));
    const failed = st.exitCode !== 0;
    return {
      text: `${st.name} ran again and ended with exit code ${st.exitCode}.${failed ? this.tail(id, st.name) : ""}`,
    };
  }

  private slow(id: string, name: string, verb: string, waitedMs: number): string {
    // out of time with the last run still on its way out: nothing has started that could answer
    if (this.stateOf(id, name)?.status === "stopping") {
      return `${name} is still stopping after ${Math.round(waitedMs / 1000)}s. Toyon starts it again once it has exited; the paragraph behind your next message says where it stands.`;
    }
    return `${name} ${verb} and has not answered on its port after ${Math.round(waitedMs / 1000)}s. It is still starting; the paragraph behind your next message says where it stands.${this.tail(id, name)}`;
  }

  private stateOf(id: string, name: string): ProcState | undefined {
    return this.d.runtime
      .get(id)
      ?.procs?.states()
      .find((p) => p.name === name);
  }

  /** the last lines of the command's current run, as a block under the answer; nothing when it
   * printed nothing */
  private tail(id: string, name: string): string {
    const lines = this.d.runtime.get(id)?.procs?.runTail(name, TAIL_LINES) ?? [];
    if (lines.length === 0) return "";
    return `\nIts last output:\n\`\`\`\n${lines.map((l) => l.slice(0, TAIL_WIDTH)).join("\n")}\n\`\`\``;
  }
}

const SETTING_UP =
  "Toyon is still setting this worktree up, so nothing runs here yet. Call restart again once its setup is through.";

const preparing = (name: string) =>
  `${name} is still setting up here and starts when that is done; there is nothing to restart yet.`;

const absent = (name: string) => `${name} is not running in this worktree, so there is nothing to restart.`;

/** a page command that answers on its port: how it got there, and how long that took. A stop that
 * ran past the usual grace is said apart: it is most of the wait for a command that saves its
 * state on the way out, and the agent would otherwise read a slow start into it. */
function up(st: ProcState, did: RestartDid, ms: number, stopMs = 0): string {
  const after = took(ms);
  // a proc that ignored $PORT carries the note on where it is listening instead
  const note = st.detail ? ` ${st.detail}` : "";
  if (did === "restarted") {
    const stop = stopMs > KILL_GRACE_MS ? ` (${took(stopMs)} of that was the old run stopping)` : "";
    return `${st.name} restarted and answers on its port again, after ${after}${stop}.${note}`;
  }
  const how =
    did === "woke" ? "woke" : did === "resettled" ? "started again under the settings file as it is now" : "started";
  return `${st.name} is up: this worktree's commands ${how}, and it answers on its port after ${after}.${note}`;
}

/** a page command that did not come back, by how it ended */
function down(st: ProcState): string {
  if (st.status === "crashed") {
    return st.exitCode == null
      ? `${st.name} did not come back: it could not be started.`
      : `${st.name} did not come back: it exited with code ${st.exitCode}.`;
  }
  if (st.status === "stopped") {
    return `${st.name} did not come back: it exited at once with code ${st.exitCode ?? 0}. A run command has to keep running.`;
  }
  if (st.status === "unreachable" && st.detail) return `${st.name} did not come back: ${st.detail}`;
  return `${st.name} did not come back: it is ${st.status}${st.detail ? ` (${st.detail})` : ""}.`;
}
