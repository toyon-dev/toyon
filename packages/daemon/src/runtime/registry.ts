// One Runtime per worktree: its agent session (from the moment the worktree exists) plus, once
// setup has run, its process group and preview proxy.

import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  ArchivedWorktree,
  Borrowed,
  LogLine,
  ManagedPolicy,
  ProcState,
  ProcView,
  Remote,
  RepoInfo,
  WorktreeInfo,
  WorktreeKind,
} from "@toyon/shared";
import {
  addressedByPort,
  DEFAULT_PERMISSION_MODE,
  LOGIN_STREAM,
  PREVIEW_PORTS,
  runStopMs,
  SHELL_STREAM,
} from "@toyon/shared";
import { shellInteractive } from "@toyon/shared/tool-path";
import { OPTION_FIELDS } from "../agent/acp/options.ts";
import { AcpSession } from "../agent/acp/session.ts";
import { spawnAcp } from "../agent/acp/transport.ts";
import type { AgentAdapter, LoginRun } from "../agent/adapter.ts";
import { AttachmentStore } from "../agent/attachments.ts";
import type { ToyonMcp } from "../agent/mcp.ts";
import { commandFolders, readCommandOrigins } from "../agent/origins.ts";
import { listDoc, ownPlanPath, planEdited, writePlanDoc, writePlanDocNow } from "../agent/planDoc.ts";
import {
  behindContext,
  machineContext,
  type PreviewStanding,
  previewContext,
  selfContext,
  standingContext,
  systemAppend,
  TERMINAL_TAIL,
  type TierStanding,
  tierContext,
  type WorkStanding,
  worktreeContext,
} from "../agent/prompt.ts";
import type { AgentReadiness } from "../agent/readiness.ts";
import type { AgentRegistry } from "../agent/registry.ts";
import { transcriptPathFor } from "../agent/transcript.ts";
import { UploadStore } from "../agent/uploads.ts";
import { cloud } from "../core/cloud.ts";
import { UserError } from "../core/errors.ts";
import type { Hub } from "../core/hub.ts";
import { fireAndForget, log } from "../core/log.ts";
import type { Machine } from "../core/machine.ts";
import type { Paths } from "../core/paths.ts";
import type { PreviewGate } from "../core/remote.ts";
import type { GroupEntry, StateStore } from "../core/state.ts";
import { DECLARED_PATH, type Declared, readDeclared } from "../preview/declared.ts";
import type { InputSource } from "../preview/input.ts";
import type { StillSource } from "../preview/still.ts";
import { configFor, settingsLines, type WorktreeConfig } from "../repos/config.ts";
import { watchConfigFile } from "../repos/watcher.ts";
import { type ForwardOpts, type ForwardTarget, type ProcForwarder, startForward } from "./forward.ts";
import { groupAlive, reclaimGroup } from "./kill.ts";
import { bootId, type PsRow, psGroups } from "./memory.ts";
import { type Orphan, orphansIn, strayAdapters, strayProcs } from "./orphans.ts";
import { type PortLease, proxyPorts } from "./ports.ts";
import { listenPreview, type PreviewListener, type ProxyTarget, startProxy, type WorktreeProxy } from "./proxy.ts";
import { type PtyHandle, type PtyOpts, PtyStream } from "./pty.ts";
import { EMPTY_RUN, type ResolvedRun, resolveRun, spawnsOf } from "./run.ts";
import { answerTimes, WorktreeProcs } from "./supervisor.ts";

export interface Runtime {
  info: WorktreeInfo;
  agent: AgentAdapter;
  /** null until start() has run (setup still in progress, or config unconfirmed) */
  procs: WorktreeProcs | null;
  /** the preview on the worktree's own port, which the shell on this machine frames; kept
   * through sleep, gone with the procs */
  proxy: WorktreeProxy | null;
  /** A second listener on the same proxy, on one of the few ports a front forwards when it
   * addresses previews by port: what another device frames. Held only while the procs are up,
   * and null while other copies hold every such port. */
  front: PreviewListener | null;
  /** the forwarded port it held last, asked for again first so the page keeps its origin on
   * another device while it can */
  lastFront: number | null;
  previewName: string | undefined;
  /** the settings the procs came up under, and the run resolved from them: what a take-over
   * starts a proc with, so a file edited under running procs cannot give one a command its
   * siblings did not start with. Gone with the procs. */
  cfg: WorktreeConfig | null;
  run: ResolvedRun | null;
  /** What the preview command said it serves for the agent (preview/declared.ts), and which run
   * of it was asked: a command is asked once each time it comes up, when a tool first needs the
   * answer. Kept while the command is down, so a program behind a page still reads as one. Gone
   * with the procs. */
  declared: { name: string; run: string; paths: Promise<Declared | null> } | null;
  /** the worktree's own settings file, watched while its procs run; main's is the repo's watcher */
  configWatch: (() => void) | null;
  /** a stop of the procs whose kills are still out. `procs` is null from the stop's first line,
   * so without this a stop in flight reads as a cold worktree, and a start beside it would bring
   * the new set up while the old one still holds its ports. */
  halt: Promise<void> | null;
  /** one per non-preview proc, by name: the fixed address its siblings and the shell reach it
   * at. Bound before any proc spawns, kept through sleep, gone with the procs. */
  forwards: Map<string, ProcForwarder>;
  /** the shared tier of the run in effect: what main runs for everyone */
  shared: Set<string>;
  /** the shared procs this worktree reaches on main rather than running; shrinks as it takes
   * them over, and is empty on main */
  borrowed: Set<string>;
  /** proc -> the remote URL its page reaches instead of main's or its own; empty on main */
  pointed: Map<string, string>;
  /** pointed procs whose files this worktree has changed since: the page is not talking to those
   * edits. Set by the flip's check, cleared by a take-over, a repoint or a stop. */
  remoteBehind: Set<string>;
  /** the size a tab last asked of each proc's stream. Kept through a restart of the procs (a
   * settings change, a take-over), since the tab stays open on the stream and does not ask again:
   * the proc that comes back is started at it. */
  sizes: Map<string, { cols: number; rows: number }>;
  /** null until a pane first opens it; survives hiding the pane, dies with the worktree */
  shell: PtyHandle | null;
  /** the agent's terminal login while it runs, and after it fails so its tab can say why */
  login: { pty: PtyHandle; run: LoginRun } | null;
}

export interface RuntimeDeps {
  hub: Hub;
  state: StateStore;
  paths: Paths;
  agents: AgentRegistry;
  /** where Toyon's manual is on this machine, for the agents to be told; absent when it is not there */
  docsDir?: string;
  /** whether this Toyon's code is older than the checkout it was started from, which is where
   * `docsDir` is read from: the manual then describes more than the process has. Never, when absent. */
  behind?: () => boolean;
  /** a worktree's agent is about to be sent a turn; awaited before the prompt goes. Absent in tests */
  turnStarting?: (worktreeId: string) => Promise<void>;
  /** what the managed policy lets an agent session offer; everything when absent (tests) */
  managed?: Pick<ManagedPolicy, "planSignIn" | "reviewer">;
  /** told what each agent session learns about its agent's credentials; absent in tests */
  readiness?: AgentReadiness;
  /** shared with the http layer that serves the images back; built from paths when absent */
  attachments?: AttachmentStore;
  bridgeScript: () => string;
  /** the renderer a preview draws its own picture with; absent in tests */
  shotScript?: () => string | null;
  /** the paragraph behind a message that says what the worktree's preview page has thrown since
   * it last loaded, read as the message goes out; absent in tests */
  pageErrors?: (worktreeId: string) => string | undefined;
  /** a project's archived worktrees, newest first, for a message that names one by its branch;
   * read as the message goes out. Absent in tests, where only open rows can be named */
  archived?: (repoId: string) => ArchivedWorktree[];
  /** where a worktree's chat is on disk, in any project, live or archived, for the sentence that
   * says a worktree this one handed work to has landed; read as the message goes out. Absent in
   * tests, where the sentence names no chat */
  chatFile?: (worktreeId: string) => string | undefined;
  /** what a yes to a plan will do with the pieces list beside it, in the agent's words
   * (HandoffService.says); absent in tests with no handoff service */
  handoffSays?: (worktreeId: string, listId: string) => string | undefined;
  /** the person said yes on a card to a press the agent asked for in ask mode (PressTool.grant);
   * absent in tests with no press tool */
  pressGranted?: (worktreeId: string, input: unknown) => void;
  /** where a worktree's agent has its own page of the preview (Views.path), for a press's card;
   * absent in tests with no press tool */
  agentPage?: (worktreeId: string) => string | undefined;
  /** whether a worktree's own work is done, so a landing elsewhere starts no turn there
   * (HandoffService.atRest); absent in tests with no handoff service */
  atRest?: (worktreeId: string) => boolean;
  /** where a worktree's work stands (its tree read now, its landed and PR marks), for the
   * paragraph behind every message; absent in tests */
  standing?: (worktreeId: string) => Promise<WorkStanding | null>;
  /** what the worktree borrows, owns and points away, for the paragraph behind every message;
   * absent in tests that have no tier */
  tier?: (worktreeId: string) => TierStanding | null;
  /** the public name a front may forward preview ports under, and the gate they check
   * (core/remote.ts), as they stand now; absent in tests, where previews answer loopback only */
  remote?: () => Remote | null;
  gate?: () => PreviewGate | null;
  /** the preview ports; the daemon's own when absent */
  ports?: PortLease;
  /** whether a tab shows this very row, a spare included: one on screen takes a forwarded port
   * when none is free and never gives its own up. Absent in tests */
  shown?: (id: string) => boolean;
  /** whether the repo's main checkout is the row new work starts from (no spare stands in for it):
   * main runs only then. One server per repo: the spare is main's running copy, and two of the
   * same code all day was the cost this saves. Absent in tests, where main runs when started. */
  mainLeads?: (repoId: string) => boolean;
  /** the boot id and the process table, for the reclaim at boot; the machine's own when absent */
  machine?: { bootId: () => Promise<string | null>; psGroups: () => Promise<PsRow[]> };
  /** kills a group another daemon left, inside the grace its command asked for when it asked;
   * the real signal when absent */
  reclaim?: (pgid: number, graceMs?: number) => Promise<void>;
  /** whether anything in a process group still answers a signal; the real check when absent */
  groupAlive?: (pgid: number) => boolean;
  /** Toyon's own tools for each worktree's agent, over MCP (agent/mcp.ts); absent in tests */
  mcp?: Pick<ToyonMcp, "open" | "close">;
  /** what the machine has to build with (core/machine.ts), for the paragraph behind a message on
   * a machine that lacks git, node or npm; absent in tests, where no such paragraph is written */
  tools?: Pick<Machine, "has" | "tools" | "stubbed">;
  /** the shell a terminal opens and its arguments; the person's login shell when absent */
  shell?: () => [file: string, args: string[]];
  /** factories, overridable so tests run without spawning anything. `onProcess` is told when the
   * agent's process group comes up or goes, so the ledger follows it. */
  makeAgent?: (
    wt: WorktreeInfo,
    deps: RuntimeDeps,
    preview: () => PreviewStanding | null,
    onProcess: () => void,
  ) => AgentAdapter;
  makeProcs?: (wt: WorktreeInfo, deps: RuntimeDeps) => WorktreeProcs;
  /** the ask of a preview command for what it serves; the real one when absent */
  readDeclared?: typeof readDeclared;
  makeForward?: (opts: ForwardOpts) => ProcForwarder;
  makeProxy?: (
    wt: WorktreeInfo,
    previewName: string | undefined,
    procs: WorktreeProcs,
    deps: RuntimeDeps,
    wake: ProxyWake,
  ) => WorktreeProxy;
  /** the listener on a forwarded port, in front of a worktree's proxy */
  makeFront?: (proxy: WorktreeProxy, port: number, deps: RuntimeDeps) => PreviewListener;
  makeTerminal?: (
    /** only the id is used, so a loose shell (no worktree record) can pass its discovered id */
    wt: { id: string },
    opts: PtyOpts,
    onData: (data: string) => void,
    onExit: (exitCode: number) => void,
  ) => PtyHandle;
}

/** the variable a proc's address is read from: `<NAME>_URL`, and `API_URL` for the one named api */
export function urlVarOf(name: string): string {
  return name === "api" ? "API_URL" : `${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_URL`;
}

/** the sibling-URL variables a proc (or a shell) gets: `<NAME>_URL` and `VITE_<NAME>_URL` per
 * non-preview proc, plus `API_URL` for the one named api. A proc with a forwarder is reached
 * there, whether or not it is up yet; one the page points at a remote is reached at that URL;
 * one with neither is reached where it runs, once it does. */
export function procUrlEnv(
  states: ProcState[],
  previewName: string | undefined,
  forwards: ReadonlyMap<string, number> = new Map(),
  remotes: ReadonlyMap<string, string> = new Map(),
): Record<string, string> {
  const env: Record<string, string> = {};
  const add = (name: string, url: string) => {
    const urlVar = `${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_URL`;
    env[urlVar] = url;
    env[`VITE_${urlVar}`] = url;
    if (name === "api") {
      env.API_URL = url;
      env.VITE_API_URL = url;
    }
  };
  for (const [name, port] of forwards) add(name, `http://127.0.0.1:${port}`);
  for (const [name, url] of remotes) add(name, url);
  for (const st of states) {
    // a terminal command answers nowhere, so it has no address to hand its siblings
    if (st.view === "terminal") continue;
    if (st.name === previewName || forwards.has(st.name) || remotes.has(st.name)) continue;
    // a proc that ignored $PORT is reachable where it actually bound, not where it was told to
    add(st.name, `http://127.0.0.1:${st.boundPort ?? st.port}`);
  }
  return env;
}

/** What every command toyon runs for a worktree can read about where it is: the id, so a project
 * can name a database or a compose project of its own, and the main checkout, so a setup step can
 * copy what git never brings over and toyon does not know to (a local SQLite file, a secrets dir).
 * On main the id is empty: main never runs setup, so nothing named for an id exists there, and
 * `app${TOYON_WORKTREE:+_$TOYON_WORKTREE}` names the base database on main and a copy's own
 * everywhere else. */
export function worktreeEnv(wt: { id: string; kind?: WorktreeKind }, repo: { path: string }): Record<string, string> {
  return { TOYON_WORKTREE: wt.kind === "main" ? "" : wt.id, TOYON_ROOT: repo.path };
}

/** a terminal's environment: the daemon's own minus PORT and the supervisor's FORCE_COLOR=0 (a
 * shell wants color and has no port), the sibling URLs, a 256-color TERM, and the worktree's own
 * variables */
export function terminalEnv(
  base: Record<string, string | undefined>,
  own: Record<string, string>,
  urls: Record<string, string>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (typeof v === "string" && k !== "PORT" && k !== "FORCE_COLOR") env[k] = v;
  }
  return { ...env, ...urls, TERM: "xterm-256color", COLORTERM: "truecolor", ...own };
}

export { DEFAULT_AGENT_ID } from "../agent/registry.ts";

/** what a proxy tells the registry about requests, and how it waits for a sleeping worktree */
export interface ProxyWake {
  onRequest: () => void;
  ready: () => Promise<ProxyTarget | null>;
}

/** How long a request to a sleeping worktree waits for its dev server before getting the
 * placeholder: past a Vite boot, short of a Next one, which falls back to the placeholder's own
 * refresh. */
const PREVIEW_WAKE_MS = 8_000;
const PREVIEW_POLL_MS = 100;
/** how long a proc a worktree takes over from main may take to answer: the supervisor's own ceiling */
const PROC_UP_MS = 60_000;

/** The agent a row with none on its record runs, stamped the first time it is used: rows from
 * before the registry existed, and a main on its first chat. With what the composer picked for new
 * worktrees of it, except on a spare: the claim stamps the task's own picks and skips a field the
 * task left empty, so a pick written here would outlive being cleared before the send. */
export function stampAgent(id: string, d: Pick<RuntimeDeps, "state" | "agents" | "hub">) {
  const w = d.state.requireWorktree(id);
  if (!w.agent) {
    w.agent = d.agents.defaultId(d.state.defaultAgent);
    if (w.kind !== "spare") Object.assign(w, d.state.fillPicks(w.agent, { model: w.model, effort: w.effort }));
    d.state.save();
    d.hub.emit("worktreesChanged");
  }
  return d.agents.require(w.agent);
}

function defaultAgent(
  wt: WorktreeInfo,
  d: RuntimeDeps,
  preview: () => PreviewStanding | null,
  onProcess: () => void,
): AgentAdapter {
  const mcp = d.mcp;
  // resolved at spawn time: a spare is stamped with the task's agent when claimed
  const spec = () => stampAgent(wt.id, d);
  const agent = new AcpSession({
    worktreeId: wt.id,
    cwd: wt.path,
    preview: () => previewContext(preview()),
    tier: () => tierContext(d.tier?.(wt.id) ?? null),
    // the live record, not `wt`: the title and branch move after the session is made
    self: () => {
      const w = d.state.worktrees.find((w) => w.id === wt.id);
      return w ? selfContext(w) : undefined;
    },
    standing: async () => standingContext((await d.standing?.(wt.id)) ?? null),
    machine: async () => {
      const m = d.tools;
      // file tests first: a machine with everything runs no version command for a paragraph
      // that would say nothing
      if (!m || (!m.stubbed() && m.has("git") && m.has("node") && m.has("npm"))) return undefined;
      return machineContext(await m.tools(), m.stubbed());
    },
    manual: () => (d.docsDir && d.behind?.() ? behindContext(d.docsDir) : undefined),
    pageErrors: () => d.pageErrors?.(wt.id),
    // the project's other worktrees, open ones first and then the archive, read as the message
    // goes out: a row made or archived since the session opened is one the message can name. The
    // archive is newest first, so a branch reused and archived twice names its latest chat. The
    // same set, in the same order, as the shell marks (chat/Mentions.tsx), so a word drawn as a
    // chip is one the agent is told about. Not summarized at all for a message with no sigil.
    mentioned: (text) =>
      !text.includes("@")
        ? []
        : worktreeContext(text, [
            ...d.state.worktrees
              .filter((w) => w.repoId === wt.repoId && w.id !== wt.id && w.kind === "worktree")
              .map((w) => ({
                branch: w.branch,
                title: w.title,
                path: w.path,
                transcript: transcriptPathFor(d.paths.transcriptsDir, w.id),
              })),
            ...(d.archived?.(wt.repoId) ?? []).map((a) => ({
              branch: a.branch,
              title: a.title,
              path: a.path,
              transcript: a.transcript,
              archived: { at: a.archivedAt, landed: a.landed, restorable: a.restorable },
            })),
          ]),
    chatOf: (id) => d.chatFile?.(id),
    onProcess,
    spec,
    connect: (app, spec, prepared) => spawnAcp(app, d.agents.launch(spec, prepared), wt.path, wt.id),
    launch: (spec) => d.agents.command(spec),
    planSignIn: () => d.managed?.planSignIn ?? true,
    reviewer: () => d.managed?.reviewer ?? true,
    reviewDir: d.paths.reviewDir,
    transcriptsDir: d.paths.transcriptsDir,
    attachments: d.attachments ?? new AttachmentStore(d.paths.attachmentsDir, new UploadStore(d.paths.uploadsDir)),
    getSessionId: () => d.state.session(wt.id),
    setSessionId: (id) => d.state.setSession(wt.id, id),
    onEvent: (event, seq) => d.hub.emit("agent", wt.id, seq, event),
    onOutput: (output) => d.hub.emit("toolOutput", wt.id, output),
    onStatus: (status) => d.hub.emit("agentStatus", wt.id, status),
    onHolding: () => d.hub.emit("agentHolding", wt.id),
    beforeTurn: async () => d.turnStarting?.(wt.id),
    onAuth: (agentId, o) => d.readiness?.observe(agentId, o),
    onLimits: (agentId, limits) => d.readiness?.observeLimits(agentId, limits),
    // read at call time, for the same reason as `spec`
    seedCommands: () => d.state.cachedCommands(d.state.requireWorktree(wt.id).agent ?? "", wt.repoId),
    onCommandsLearned: (commands) =>
      d.state.setCachedCommands(d.state.requireWorktree(wt.id).agent ?? "", wt.repoId, commands),
    // the spec at call time too: the folders depend on which agent this row runs
    commandOrigins: () => readCommandOrigins(commandFolders(spec(), wt.path)),
    // the record, read fresh: the composer changes it between turns and a plan approval sets it
    mode: () => d.state.requireWorktree(wt.id).mode ?? DEFAULT_PERMISSION_MODE,
    // the record only: the agent switched itself on the approval and reports it, so nothing is
    // pushed back at it (the service's setMode, the person's path, does push)
    setMode: (mode) => {
      if (d.state.setMode(wt.id, mode)) d.hub.emit("worktreesChanged");
    },
    // the handoff service is built after the runtime, so the hub is the seam, as it is for a landing
    onHandoff: (id, approved) => d.hub.emit("handoffDecided", wt.id, id, approved),
    // a question the hub cannot carry an answer to: read off the service at call time
    handoffSays: (id) => d.handoffSays?.(wt.id, id),
    onPressGranted: (input) => d.pressGranted?.(wt.id, input),
    agentPage: () => d.agentPage?.(wt.id),
    atRest: () => d.atRest?.(wt.id) ?? false,
    onPlanUnsplit: (markdown, planPath) => d.hub.emit("planUnsplit", wt.id, markdown, planPath),
    // the briefs as a file for the card's section; the record's own plan stays the agent's plan
    onHandoffShown: (_id, pieces) => writePlanDocNow(wt.path, listDoc(pieces)),
    onPlan: async (markdown, ownFile) => {
      const w = d.state.worktree(wt.id);
      if (w && !w.planned) {
        w.planned = true;
        d.state.save();
      }
      // the agent's own file when it kept one in the worktree; else a copy is written for an agent
      // that sent its plan as a payload, and an agent that sent no prose has nothing to write,
      // its card is the whole plan
      const own = ownFile ? ownPlanPath(wt.path, ownFile) : null;
      const path = own ?? (markdown.trim() ? await writePlanDoc(wt.path, markdown) : null);
      // the record names the file so the composer can point at it after the card is gone; the
      // record is read fresh, since the card's await may span a change to it
      const fresh = path ? d.state.worktree(wt.id) : undefined;
      if (fresh && path && fresh.plan !== path) {
        fresh.plan = path;
        d.state.save();
        d.hub.emit("worktreesChanged");
      }
      return path;
    },
    // the agent's own plan file is the plan from its first draft: the card comes after the reading
    // and the questions, and the file is there to open the whole time. A write that removed the
    // file names nothing.
    onPlanFile: (file) => {
      const path = ownPlanPath(wt.path, file);
      const w = path && existsSync(join(wt.path, path)) ? d.state.worktree(wt.id) : undefined;
      if (!w || !path || (w.plan === path && w.planned)) return;
      w.plan = path;
      w.planned = true;
      d.state.save();
      d.hub.emit("worktreesChanged");
    },
    planEdited: async (path, proposed) => planEdited(wt.path, path, proposed),
    option: (category) => d.state.requireWorktree(wt.id)[OPTION_FIELDS[category]],
    // kept per agent, not per worktree, by the worktree service: the picker on a worktree whose
    // session has not opened yet shows what this agent offered last time
    onOptionsLearned: (category, choices, runs) =>
      d.hub.emit("optionsLearned", d.state.requireWorktree(wt.id).agent ?? "", category, choices, runs),
    // the chat's choice becomes the record's, so the picker shows what runs and the next turn
    // keeps it rather than putting the picker's old value back
    onOptionChanged: (category, value) => {
      const w = d.state.requireWorktree(wt.id);
      const field = OPTION_FIELDS[category];
      if ((w[field] ?? "") === value) return;
      // empty is the agent's own choice: the field goes, as the empty option's set does
      if (value) w[field] = value;
      else delete w[field];
      d.state.save();
      d.hub.emit("worktreesChanged");
    },
    ...(mcp ? { mcp: { open: () => mcp.open(wt.id), close: () => mcp.close(wt.id) } } : {}),
    ...(d.docsDir ? { systemAppend: () => systemAppend(d.docsDir) } : {}),
  });
  agent.onQueueChange = () => d.hub.emit("queue", wt.id, agent.queueItems);
  agent.onCommandsChange = (commands) => d.hub.emit("agentCommands", wt.id, commands);
  return agent;
}

function defaultProcs(wt: WorktreeInfo, d: RuntimeDeps): WorktreeProcs {
  const answered = answerTimes((line) => log.info(wt.id, line));
  return new WorktreeProcs(
    wt.path,
    (p) => {
      answered(p);
      d.hub.emit("proc", wt.id, p);
    },
    (proc, line) => d.hub.emit("log", wt.id, proc, line),
    (proc, data) => d.hub.emit("termData", wt.id, proc, data),
    (proc, code) => d.hub.emit("termExit", wt.id, proc, code),
  );
}

function defaultTerminal(
  _wt: { id: string },
  opts: PtyOpts,
  onData: (data: string) => void,
  onExit: (exitCode: number) => void,
): PtyHandle {
  return new PtyStream(opts, onData, onExit);
}

function defaultProxy(
  wt: WorktreeInfo,
  previewName: string | undefined,
  procs: WorktreeProcs,
  d: RuntimeDeps,
  wake: ProxyWake,
) {
  return startProxy({
    port: wt.proxyPort,
    // Where a front forwards a fixed few ports, this one is none of them: it serves the shell on
    // this machine and nothing else, and on an edge an unforwarded port open to the network would
    // answer whoever found it.
    hostname: (d.ports ?? proxyPorts).ranged() ? "127.0.0.1" : cloud.bindHost,
    remote: () => d.remote?.() ?? null,
    gate: () => d.gate?.() ?? null,
    bridgeScript: d.bridgeScript,
    shotScript: d.shotScript,
    getTarget: () => previewTargetOf(procs, previewName),
    onRequest: wake.onRequest,
    ready: wake.ready,
  });
}

function defaultFront(proxy: WorktreeProxy, port: number, d: RuntimeDeps): PreviewListener {
  return listenPreview(proxy.handler, {
    port,
    hostname: cloud.bindHost,
    remote: () => d.remote?.() ?? null,
    gate: () => d.gate?.() ?? null,
  });
}

/** the proc the preview shows: the one named, or the first for a backend-only repo */
function previewProcOf(procs: WorktreeProcs, previewName: string | undefined): ProcState | undefined {
  return procs.states().find((p) => p.name === previewName) ?? procs.states()[0];
}

/** where a proc answers once it does (at the port it actually bound when that differs from the
 * one it was given); null while it is starting or asleep, so a proxy or a forwarder waits for it
 * rather than dialing a port nothing is on yet */
/** a proc worth waiting for: spawned and not answering yet, its own setup still running, or its
 * last run still stopping ahead of the next */
const onItsWay = (s: ProcState["status"]): boolean => s === "starting" || s === "preparing" || s === "stopping";

function targetOf(st: ProcState | undefined): ForwardTarget | null {
  // a terminal command is running with nothing on its port: there is nowhere to dial
  if (st?.status !== "running" || st.view === "terminal") return null;
  return { port: st.boundPort ?? st.port, host: st.host ?? "127.0.0.1" };
}

/** a target's host as a URL writes it */
const hostOf = (target: ForwardTarget): string => (target.host.includes(":") ? `[${target.host}]` : target.host);

/** the terminal command a run's centre shows, with whether Toyon runs it again; null for a page
 * or a run with nothing in it */
function centreTerminal(run: ResolvedRun): { command: string; reruns: boolean } | null {
  const name = run.preview;
  if (name === undefined || !run.terminal.includes(name)) return null;
  return { command: run.procs[name]!, reruns: run.rerun.includes(name) };
}

/** where the proxy forwards: the preview proc */
function previewTargetOf(procs: WorktreeProcs, previewName: string | undefined): ProxyTarget | null {
  return targetOf(previewProcOf(procs, previewName));
}

/** the forwarder port per proc that has one, for the URL variables; `except` is the proc being
 * started, which gets no address of its own */
function forwardPorts(forwards: ReadonlyMap<string, ProcForwarder>, except?: string): Map<string, number> {
  const ports = new Map<string, number>();
  for (const [name, f] of forwards) if (name !== except) ports.set(name, f.port);
  return ports;
}

/** what a restart asked for by name came to */
export type RestartDid =
  /** the one proc, under the run the set came up with */
  | "restarted"
  /** nothing ran here, or a start was already under way: the set is up fresh */
  | "started"
  /** asleep: the set woke */
  | "woke"
  /** the run changed since the procs came up: the set came back under the settings as they are */
  | "resettled"
  /** a terminal command a person typed into: marked stale and left running */
  | "held"
  /** the proc's own setup is still running */
  | "preparing"
  /** the worktree's setup is still running */
  | "setup"
  /** not among this worktree's procs */
  | "absent";

/** the worktree among `ids` a tab showed longest ago; a spare, never shown, goes first */
export function oldestViewed(ids: string[], state: Pick<StateStore, "worktree">): WorktreeInfo | undefined {
  return ids
    .map((id) => state.worktree(id))
    .filter((w): w is WorktreeInfo => w !== undefined)
    .sort((a, b) => (a.viewedAt ?? 0) - (b.viewedAt ?? 0))[0];
}

export class RuntimeRegistry {
  private runtimes = new Map<string, Runtime>();
  /** Shells opened at a discovered worktree's path: a pty, and nothing else around it. There is no
   * Runtime here because there is nothing to run — no procs, no proxy, no agent — and no record to
   * hang one off. Keyed by the discovered id, which is derived from the path, so the same
   * directory keeps its shell across every re-derivation of the list. */
  private looseShells = new Map<string, PtyHandle>();
  /** Outstanding work per worktree, by tag: a turn, a command. A held worktree never sleeps,
   * whether or not anyone is looking at it. */
  private holds = new Map<string, Set<string>>();
  /** worktrees whose deps and setup are still being made: a wake meanwhile would start procs on a
   * half-built tree, and `setupAndStart` starts them itself when it is done */
  private settingUp = new Set<string>();
  /** worktrees whose start() is between its first proc spawn and its proxy */
  private starting = new Set<string>();
  /** runtimes stop() has taken out of `runtimes` and is still killing: the ledger keeps their
   * groups until the kills are through, or a daemon dying mid-stop would have nothing to reclaim */
  private stopping = new Map<string, Runtime>();
  /** the daemon is on its way out: every runtime is being stopped, and nothing starts again. A
   * turn that ends as its agent closes reads as activity (the idle policy brings a watched
   * worktree's preview up when its turn settles), and dev servers spawned from here on would
   * outlive the process that owns them */
  private down = false;
  /** groups other services run on a worktree and ask the ledger to carry (noteGroup), by pgid */
  private extraGroups = new Map<string, Map<number, string>>();

  constructor(private deps: RuntimeDeps) {
    // a proc came up or went (a crash, a restart, a wake); an exit while asleep or stopped says
    // nothing here, and the sleep and stop paths record after their kills instead
    deps.hub.on("proc", (id) => this.recordGroups(id));
    // a front that addresses previews by port has each one declared to it: the range is pinned
    // before any proxy starts, and follows the name while running
    this.ports.setRange(this.rangeFor());
    deps.hub.on("remoteChanged", () => this.remoteChanged());
  }

  /** the fixed range the public name's front forwards, or null for none */
  private rangeFor(): { from: number; to: number } | null {
    const r = this.deps.remote?.() ?? null;
    return r && addressedByPort(r.previews) ? PREVIEW_PORTS : null;
  }

  hold(id: string, tag: string): void {
    let tags = this.holds.get(id);
    if (!tags) {
      tags = new Set();
      this.holds.set(id, tags);
    }
    tags.add(tag);
    this.deps.hub.emit("holdsChanged", id, tags.size);
  }

  release(id: string, tag: string): void {
    const tags = this.holds.get(id);
    if (!tags?.delete(tag)) return;
    if (tags.size === 0) this.holds.delete(id);
    this.deps.hub.emit("holdsChanged", id, tags.size);
  }

  holdCount(id: string): number {
    return this.holds.get(id)?.size ?? 0;
  }

  /** A group of another service's (a `!` command's shell) goes in the worktree's ledger entry
   * beside the procs, so a daemon killed under it leaves something the next one reclaims. Live
   * only while `forgetGroup` has not been called for it; a rebuild from the procs keeps it. */
  noteGroup(id: string, name: string, pgid: number): void {
    let groups = this.extraGroups.get(id);
    if (!groups) {
      groups = new Map();
      this.extraGroups.set(id, groups);
    }
    groups.set(pgid, name);
    this.recordGroups(id);
  }

  forgetGroup(id: string, pgid: number): void {
    const groups = this.extraGroups.get(id);
    if (!groups?.delete(pgid)) return;
    if (groups.size === 0) this.extraGroups.delete(id);
    this.recordGroups(id);
  }

  /** Work someone is waiting on: an agent mid-turn or stopped on an error, a message of the
   * person's still owed a turn (queued, steered or refused), a command the agent sent to the
   * background or a wakeup it booked, or a turn or command holding the worktree. What idle sleep,
   * an automatic update and an archive of a worktree's own accord all leave alone. A card open for
   * a person is not work: the shell brings an expired card back and the answer goes as a message,
   * so a waiting row is as free to sleep, stop or archive as an idle one. */
  busy(id: string): boolean {
    const agent = this.agentFor(id);
    if (agent && ((agent.status !== "idle" && agent.status !== "waiting") || agent.unsettled || agent.holding > 0))
      return true;
    return this.holdCount(id) > 0;
  }

  /** the card nobody answered closes and the agent's process goes; nothing happens to a row that
   * carries no card, so the idle clock calls this on every row it puts to sleep */
  async lapse(id: string, why: string): Promise<void> {
    const agent = this.agentFor(id);
    if (agent?.status === "waiting") await agent.lapse(why);
  }

  /** whether any worktree is busy */
  anyBusy(): boolean {
    for (const id of this.runtimes.keys()) if (this.busy(id)) return true;
    for (const id of this.holds.keys()) if (this.busy(id)) return true;
    return false;
  }

  /** What the machine itself is needed for: something running on its own (a turn, a command), a
   * card that only a person can move, or nothing. Narrower than `busy`: an agent in error or one
   * with a message still queued is owed something, but nothing is running that sleep would stop.
   * An idle agent with a command in the background or a wakeup booked is working: the command runs
   * under its process, and the wakeup is a turn the machine has to be up for. */
  demand(): "working" | "waiting" | null {
    if (this.holds.size > 0) return "working";
    let waiting = false;
    for (const rt of this.runtimes.values()) {
      if (rt.agent.status === "working" || rt.agent.holding > 0) return "working";
      if (rt.agent.status === "waiting") waiting = true;
    }
    return waiting ? "waiting" : null;
  }

  /** every loopback port a worktree's app answers on: each preview, each proc where it listens,
   * and each proc's fixed address. What is served there is the app's, never Toyon's. */
  appPorts(): Set<number> {
    const ports = new Set<number>();
    for (const wt of this.deps.state.worktrees) ports.add(wt.proxyPort);
    for (const rt of this.runtimes.values()) {
      if (rt.proxy) ports.add(rt.proxy.port);
      if (rt.front) ports.add(rt.front.port);
      for (const f of rt.forwards.values()) ports.add(f.port);
      for (const st of rt.procs?.states() ?? []) {
        ports.add(st.port);
        if (st.boundPort !== undefined) ports.add(st.boundPort);
      }
    }
    return ports;
  }

  markSetup(id: string, on: boolean): void {
    if (on) this.settingUp.add(id);
    else this.settingUp.delete(id);
  }

  /** Bring the worktree's procs up: respawn them if asleep, start them if cold, nothing if they
   * are up or its setup is still running. Every edge that needs a worktree running comes here. */
  async wake(id: string): Promise<void> {
    const wt = this.deps.state.worktree(id);
    if (!wt || this.down) return;
    const rt = this.runtimes.get(id);
    if (rt?.procs) {
      if (!rt.procs.asleep) {
        // up, and perhaps with no forwarded port: a tab opening it is when it takes one
        if (this.seekFront(rt, wt)) this.deps.hub.emit("worktreesChanged");
        return;
      }
      rt.procs.wake();
      // its forwarded port went back when it slept; the rows frame carries the one it gets now
      this.seekFront(rt, wt);
      log.info(id, "awake");
      this.deps.hub.emit("worktreesChanged");
      return;
    }
    if (this.settingUp.has(id)) return;
    // a spare comes up at the end of its own warm-up, never from a look at it: the plus is on
    // screen the whole time, and before the warm-up marks it there is no directory to run in
    if (wt.kind === "spare" && wt.phase !== undefined && wt.phase !== "ready") return;
    const repo = this.deps.state.repos.find((r) => r.id === wt.repoId);
    if (repo) await this.start(wt, repo);
  }

  /** Stop the worktree's procs and nothing else: the proxy, its port, the agent, the shell and
   * the login all stay, so its URL and its terminal are unchanged when it wakes. The one
   * exception is a port a front forwards: there are a handful, so an asleep copy gives its own
   * back for one that is up. `why` is the reason in the person's words ("nobody looked for 2 h");
   * it lands on each proc for the boot line, and in the log. */
  async sleep(id: string, why: string): Promise<void> {
    const rt = this.runtimes.get(id);
    if (!rt?.procs || rt.procs.asleep) return;
    log.info(id, `asleep: ${why}`);
    this.closeFront(id, rt);
    await rt.procs.sleep(why);
    this.recordGroups(id);
    this.fillFronts();
    this.deps.hub.emit("worktreesChanged");
  }

  private get ports(): PortLease {
    return this.deps.ports ?? proxyPorts;
  }

  /** The public name changed while copies run. Every proxy stays on its own port, so nothing on
   * this machine moves. A front that forwards a fixed few ports gets a listener on one for each
   * copy that is up, as far as they go, and the rows frame carries each port to the shell; with
   * the name gone those listeners go. The new name and gate reach a proxy through its getters
   * either way. */
  remoteChanged(): void {
    this.ports.setRange(this.rangeFor());
    if (this.ports.ranged()) this.fillFronts();
    else for (const [id, rt] of this.runtimes) this.closeFront(id, rt);
    this.deps.hub.emit("worktreesChanged");
  }

  /** the preview target once its proc answers, or null when nothing is coming: no procs, a proc
   * that crashed, stopped or never answered, or the deadline */
  async awaitPreview(id: string, ms: number): Promise<ProxyTarget | null> {
    const deadline = Date.now() + ms;
    for (;;) {
      const rt = this.runtimes.get(id);
      if (!rt?.procs) return null;
      const st = previewProcOf(rt.procs, rt.previewName);
      if (st?.status === "running") return previewTargetOf(rt.procs, rt.previewName);
      // no proc yet while start() is still spawning them counts as starting, and so does a place
      // held while the proc's own setup runs
      const coming = st ? onItsWay(st.status) : this.starting.has(id);
      if (!coming || Date.now() >= deadline) return null;
      await Bun.sleep(PREVIEW_POLL_MS);
    }
  }

  /** how many worktrees have procs up, and how many have them asleep, for /health */
  tiers(): { awake: number; asleep: number } {
    let awake = 0;
    let asleep = 0;
    for (const rt of this.runtimes.values()) {
      if (!rt.procs) continue;
      if (rt.procs.asleep) asleep++;
      else awake++;
    }
    return { awake, asleep };
  }

  /** the worktrees whose procs are up, with each one's live process groups, for a cost sample */
  awake(): Array<{ id: string; pgids: number[] }> {
    const out: Array<{ id: string; pgids: number[] }> = [];
    for (const [id, rt] of this.runtimes) {
      if (rt.procs && !rt.procs.asleep) out.push({ id, pgids: rt.procs.pgids() });
    }
    return out;
  }

  isAsleep(id: string): boolean {
    return this.runtimes.get(id)?.procs?.asleep ?? false;
  }

  /** A shell at a path toyon does not run. Same contract as openTerminal's shell branch: spawned
   * on the first open and after it exits, resized before snapshotting so a TUI's redraw lands as
   * live data rather than inside the snapshot. */
  openLooseShell(id: string, cwd: string, cols: number, rows: number): { snapshot: string; alive: boolean } {
    let term = this.looseShells.get(id);
    if (!term?.alive) {
      const [file, args] = (this.deps.shell ?? shellInteractive)();
      const opts: PtyOpts = {
        cwd,
        // a discovered worktree has no repo record, so no TOYON_ROOT to give it
        env: { ...terminalEnv(process.env, { TOYON_WORKTREE: id }, {}), PWD: cwd },
        cols,
        rows,
        file,
        args,
      };
      try {
        term = (this.deps.makeTerminal ?? defaultTerminal)(
          { id },
          opts,
          (data) => this.deps.hub.emit("termData", id, SHELL_STREAM, data),
          (code) => {
            this.deps.hub.emit("termExit", id, SHELL_STREAM, code);
            this.recordGroups(id);
          },
        );
      } catch (e) {
        throw new UserError(`could not start a shell: ${e instanceof Error ? e.message : String(e)}`);
      }
      this.looseShells.set(id, term);
      this.recordGroups(id);
    } else if (term.cols !== cols || term.rows !== rows) {
      term.resize(cols, rows);
    }
    return { snapshot: term.snapshot(), alive: term.alive };
  }

  looseShell(id: string): PtyHandle | undefined {
    return this.looseShells.get(id);
  }

  /** Kill shells whose directory is no longer a discovered worktree: it was taken over, removed,
   * or the repo was forgotten. Called after every derivation, so the set is the current truth. */
  pruneLooseShells(keep: Set<string>): void {
    for (const [id, term] of this.looseShells) {
      if (keep.has(id)) continue;
      this.looseShells.delete(id);
      fireAndForget(id, Promise.resolve(term.kill()), "loose shell cleanup");
      this.recordGroups(id);
    }
  }

  get(id: string): Runtime | undefined {
    return this.runtimes.get(id);
  }

  /** worktrees with procs up. Spares are left out to match the worktree count the shell shows;
   * `info` is the live state record, so a claimed spare counts from the moment its kind changes. */
  runningCount(): number {
    let n = 0;
    for (const rt of this.runtimes.values()) if (rt.procs && rt.info.kind !== "spare") n++;
    return n;
  }

  agentFor(id: string): AgentAdapter | undefined {
    return this.runtimes.get(id)?.agent;
  }

  /** the chat as the worktree's agent holds it, an agent being stopped included: what it says on
   * its way out is on disk only once its close ends. Undefined with no agent either way. */
  transcriptOf(id: string): ReturnType<AgentAdapter["transcript"]> | undefined {
    return (this.runtimes.get(id) ?? this.stopping.get(id))?.agent.transcript();
  }

  /** The agent exists from the moment the worktree does; procs come later. A runtime still being
   * stopped answers for its worktree until the stop is through: its session has the end of its
   * turn in memory and not yet on disk, and a second session over the same file would read the
   * turn as left open and write that end again, under seq numbers the first is still using. */
  ensureAgent(wt: WorktreeInfo): Runtime {
    const existing = this.runtimes.get(wt.id) ?? this.stopping.get(wt.id);
    if (existing) return existing;
    const rt: Runtime = {
      info: wt,
      agent: (this.deps.makeAgent ?? defaultAgent)(
        wt,
        this.deps,
        () => this.previewStanding(wt.id),
        () => this.recordGroups(wt.id),
      ),
      procs: null,
      proxy: null,
      front: null,
      lastFront: null,
      previewName: undefined,
      cfg: null,
      run: null,
      declared: null,
      configWatch: null,
      halt: null,
      forwards: new Map(),
      shared: new Set(),
      borrowed: new Set(),
      pointed: new Map(),
      remoteBehind: new Set(),
      sizes: new Map(),
      shell: null,
      login: null,
    };
    this.runtimes.set(wt.id, rt);
    return rt;
  }

  /** Start the worktree's procs and proxy under its settings (its own file, else the repo's),
   * resolved to the worktree's run; no-op if already running. Main is two tiers: the shared one (`from: "trunk"`) it
   * runs whatever stands in for it, once for every worktree of the repo, and its page and proxy
   * only as the lead (setup unconfirmed, an empty project, a warm-up that failed), which keeps the
   * setup pane and the first-run preview working. A main that ran the shared tier alone and leads
   * now gets its page. A worktree runs everything but what it borrows. */
  async start(wt: WorktreeInfo, repo: RepoInfo): Promise<void> {
    const record = this.deps.state.worktree(wt.id);
    if (!record) return; // removed while setup was running
    // nothing comes up under a stop: not while this worktree's runtime is being taken down (its
    // agent closing ends a turn, and that end wakes a watched preview), not once the daemon is going
    if (this.down || this.stopping.has(wt.id)) return;
    const rt = this.ensureAgent(wt);
    // parked: every edge that wakes a worktree ends here, and none of them is someone asking for
    // this one's preview
    if (record.parked) return;
    // unconfirmed detection: no procs until the user confirms the setup pane
    const cfg = configFor(wt, repo);
    const run = repo.needsSetup ? EMPTY_RUN : resolveRun(cfg, wt, repo.tier ?? {});
    const leads = wt.kind !== "main" || !this.deps.mainLeads || this.deps.mainLeads(wt.repoId);
    if (rt.procs) {
      if (leads && wt.kind === "main" && !rt.proxy) await this.startPage(rt, wt, repo, run);
      return;
    }
    if (!leads && run.shared.length === 0) return;
    // setup's own start says nothing: the setup runner said it, where the setup lines are
    if (!this.settingUp.has(wt.id))
      for (const line of settingsLines(cfg, repo)) this.deps.hub.emit("log", wt.id, "setup", line);

    // before a command starts: a shell frames a row at the port it names once one of its commands
    // answers, which is before the proxy opens
    if (leads) this.ownPort(wt.id);

    const procs = (this.deps.makeProcs ?? defaultProcs)(wt, this.deps);
    rt.procs = procs;
    rt.cfg = cfg;
    rt.run = run;
    rt.previewName = leads ? run.preview : undefined;
    rt.shared = new Set(run.shared);
    rt.borrowed = new Set(run.borrowed);
    rt.pointed = new Map(Object.entries(run.pointed));
    rt.remoteBehind.clear();
    const spawn = leads ? spawnsOf(run) : run.shared;
    await this.bringUp(rt, wt, repo, run, spawn);

    const live = this.deps.state.worktree(wt.id);
    if (!live || this.runtimes.get(wt.id) !== rt) {
      // removed while the procs were starting: don't leave them running
      this.stopForwards(rt);
      await procs.stopAll();
      return;
    }
    if (leads) this.openProxy(rt, live);
    this.deps.hub.emit("worktreesChanged");
    // armed once the start is whole, since a stop under a start in flight would leave it opening
    // a proxy on procs that are gone; a write during the spawns is caught by the look that follows
    if (wt.kind !== "main") {
      rt.configWatch = this.watchConfig(rt, wt);
      this.settingsChanged(rt, wt.id);
    }
  }

  /** whether the worktree's procs would come up differently now: its settings or the trunk moved
   * under it. False while nothing runs. What the repo's reload asks before restarting a row. */
  runChanged(wt: WorktreeInfo, repo: RepoInfo): boolean {
    const now = this.runOf(wt.id);
    if (!now) return false;
    const next = repo.needsSetup ? EMPTY_RUN : resolveRun(configFor(wt, repo), wt, repo.tier ?? {});
    return JSON.stringify(next) !== JSON.stringify(now);
  }

  /** main's page beside the shared tier it already runs: the spare that stood in for it is gone */
  private async startPage(rt: Runtime, wt: WorktreeInfo, repo: RepoInfo, run: ResolvedRun): Promise<void> {
    const procs = rt.procs!;
    rt.previewName = run.preview;
    const up = new Set(procs.states().map((p) => p.name));
    this.ownPort(wt.id);
    await this.bringUp(
      rt,
      wt,
      repo,
      run,
      spawnsOf(run).filter((n) => !up.has(n)),
    );
    const live = this.deps.state.worktree(wt.id);
    if (!live || this.runtimes.get(wt.id) !== rt) return;
    this.openProxy(rt, live);
    this.deps.hub.emit("worktreesChanged");
  }

  /** The worktree's own settings file, while its procs run: a checkout, a rebase or an edit that
   * changes it brings the procs back under the new one, the way the repo's watcher does for
   * main's. A write that leaves the config as it was (a touch, a checkout that kept the file)
   * changes nothing, and a file that will not read keeps the procs as they are, since it is
   * mid-edit more often than not. An asleep worktree only goes cold, so idle sleep is not undone:
   * the next look starts it under the new file. */
  private watchConfig(rt: Runtime, { id, path }: WorktreeInfo): (() => void) | null {
    if (!existsSync(path)) return null;
    return watchConfigFile(path, () => this.settingsChanged(rt, id));
  }

  /** the look at the worktree's file the watcher takes, and the start takes once for the spawns */
  private settingsChanged(rt: Runtime, id: string): void {
    if (this.runtimes.get(id) !== rt || !rt.procs || !rt.cfg || this.starting.has(id)) return;
    const wt = this.deps.state.worktree(id);
    const repo = wt && this.deps.state.repos.find((r) => r.id === wt.repoId);
    if (!wt || !repo) return;
    const next = configFor(wt, repo);
    if (next.reason) {
      this.deps.hub.emit("log", id, "setup", `${next.reason}; keeping the procs as they are`);
      return;
    }
    if (JSON.stringify(next.config) === JSON.stringify(rt.cfg.config)) return;
    log.info(id, `${next.file} changed: restarting`);
    const restart = rt.procs.asleep ? this.stopProcs(id) : this.stopProcs(id).then(() => this.wake(id));
    fireAndForget(id, restart, "settings restart");
  }

  /** Spawn `spawn` of the run's procs, the preview last, with a forwarder in front of every
   * non-preview proc the worktree runs or borrows, bound before anything spawns, so every proc's
   * env names its siblings at addresses that hold for the worktree's life: a proc that restarts on
   * another port, or sleeps and wakes, or runs on main until this worktree takes it over, is
   * reached at the same place, and nothing has to respawn for it. */
  private async bringUp(
    rt: Runtime,
    wt: WorktreeInfo,
    repo: RepoInfo,
    run: ResolvedRun,
    spawn: string[],
  ): Promise<void> {
    const procs = rt.procs!;
    const previewName = rt.previewName;
    const how = (name: string) => ({
      ...(run.terminal.includes(name) ? { view: "terminal" as const } : {}),
      size: rt.sizes.get(name),
      stopMs: run.stopMs[name],
    });
    for (const name of [...spawn, ...rt.borrowed]) {
      // a terminal command answers on no port, so there is nothing for a forwarder to reach
      if (name === previewName || run.terminal.includes(name) || rt.forwards.has(name)) continue;
      rt.forwards.set(name, this.openForward(wt, procs, name));
    }
    this.starting.add(wt.id);
    try {
      for (const name of spawn) {
        if (name !== previewName) await procs.start(name, run.procs[name]!, this.envFor(rt, wt, repo, name), how(name));
      }
      if (previewName && spawn.includes(previewName)) {
        await procs.start(
          previewName,
          run.procs[previewName]!,
          this.envFor(rt, wt, repo, previewName),
          how(previewName),
        );
      }
    } finally {
      this.starting.delete(wt.id);
    }
  }

  /** Every proc gets its siblings' addresses, the forwarder's for one that has one and the remote
   * URL for one the page points away, and the proc itself gets no address of its own. The
   * worktree's own variables ride along. */
  private envFor(rt: Runtime, wt: WorktreeInfo, repo: RepoInfo, name: string): Record<string, string> {
    return {
      ...procUrlEnv(rt.procs?.states() ?? [], rt.previewName, forwardPorts(rt.forwards, name), rt.pointed),
      ...worktreeEnv(wt, repo),
    };
  }

  /** the id of the repo's main checkout, whose shared tier a worktree borrows */
  private mainIdOf(repoId: string): string | undefined {
    return this.deps.state.worktrees.find((w) => w.repoId === repoId && w.kind === "main")?.id;
  }

  /** whether the worktree reaches any of the shared tier on main rather than running it */
  borrows(id: string): boolean {
    return (this.runtimes.get(id)?.borrowed.size ?? 0) > 0;
  }

  /** the run the worktree's procs came up under, with what it borrows as it stands now (a
   * take-over shrinks it); undefined while nothing runs */
  runOf(id: string): ResolvedRun | undefined {
    const rt = this.runtimes.get(id);
    return rt?.run ? { ...rt.run, borrowed: [...rt.borrowed] } : undefined;
  }

  /** whether the worktree's page points any proc at a remote */
  points(id: string): boolean {
    return (this.runtimes.get(id)?.pointed.size ?? 0) > 0;
  }

  /** whether the worktree has a live proc of that name, pending or spawned */
  runs(id: string, name: string): boolean {
    return (
      this.runtimes
        .get(id)
        ?.procs?.states()
        .some((p) => p.name === name) ?? false
    );
  }

  /** the pointed procs whose files the worktree has changed since: what the chip warns about */
  remoteBehind(id: string): string[] {
    return [...(this.runtimes.get(id)?.remoteBehind ?? [])];
  }

  /** the flip's reading of the pointed procs, replacing the last; a row fact, so a change is a frame */
  markRemoteBehind(id: string, names: string[]): void {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    const next = new Set(names.filter((n) => rt.pointed.has(n)));
    if (next.size === rt.remoteBehind.size && [...next].every((n) => rt.remoteBehind.has(n))) return;
    rt.remoteBehind = next;
    this.deps.hub.emit("worktreesChanged");
  }

  /** what the worktree borrows, each with main's state of it: "cold" while main has not started
   * its tier, so a copy's row can say that main's api is down rather than hide the proc */
  borrowedStates(id: string): Borrowed[] {
    const rt = this.runtimes.get(id);
    if (!rt || rt.borrowed.size === 0) return [];
    const mainId = this.mainIdOf(rt.info.repoId);
    const states = mainId ? (this.runtimes.get(mainId)?.procs?.states() ?? []) : [];
    return [...rt.borrowed].map((name) => {
      const st = states.find((p) => p.name === name);
      return st ? { name, status: st.status, ...(st.detail ? { detail: st.detail } : {}) } : { name, status: "cold" };
    });
  }

  /** The named borrowed proc is about to be set up here before it runs: it takes its place among
   * the worktree's procs as `preparing` with `detail` saying which setup step, so its tab, the row
   * and the chip can say why it is not up, while its forwarder keeps reaching main's until `own()`
   * spawns into the place this made. A second call on the same name only moves the detail. */
  preparing(id: string, name: string, command: string, detail: string): void {
    const rt = this.runtimes.get(id);
    if (!rt?.procs) return;
    rt.procs.pending(name, command, detail);
    this.deps.hub.emit("worktreesChanged");
  }

  /** a setup step's output for a pending proc: its tab and the log ring */
  setupOutput(id: string, name: string, data: string): void {
    this.runtimes.get(id)?.procs?.setupOutput(name, data);
  }

  /** the pending place goes: the setup failed and the proc stays main's */
  async unprepare(id: string, name: string): Promise<void> {
    const rt = this.runtimes.get(id);
    if (!rt?.procs) return;
    await rt.procs.drop(name);
    this.deps.hub.emit("worktreesChanged");
  }

  /** The forwarder in front of one proc: it dials the proc where it answers, waits while the proc
   * is starting or the worktree is waking, and a connection while asleep is the wake. A borrowed
   * proc is main's until the worktree runs one of its own, from which moment only its own counts,
   * so a crash of its own reads as a crash and never as main's page. */
  private openForward(wt: WorktreeInfo, procs: WorktreeProcs, name: string): ProcForwarder {
    // a place held for the proc while its setup runs is not its own yet: main's keeps answering
    const own = () => {
      const o = procs.states().find((p) => p.name === name);
      return o?.status === "preparing" ? undefined : o;
    };
    const trunk = () => {
      if (!this.runtimes.get(wt.id)?.borrowed.has(name)) return undefined;
      const mainId = this.mainIdOf(wt.repoId);
      return mainId
        ? this.runtimes
            .get(mainId)
            ?.procs?.states()
            .find((p) => p.name === name)
        : undefined;
    };
    // no preparing here: own() has already turned a held place into main's, and main never holds one.
    // A run still stopping ahead of its next start is as much on its way as one that has spawned.
    const waiting = (st: ProcState | undefined) =>
      st?.status === "starting" || st?.status === "stopping" || st?.status === "asleep";
    return (this.deps.makeForward ?? startForward)({
      port: 0,
      target: () => {
        const o = own();
        return o ? targetOf(o) : targetOf(trunk());
      },
      coming: () => {
        const o = own();
        if (o) return waiting(o);
        if (this.starting.has(wt.id)) return true;
        if (!this.runtimes.get(wt.id)?.borrowed.has(name)) return false;
        const t = trunk();
        if (t) return waiting(t);
        // main cold, or coming up: its shared tier is on its way once it is woken
        const mainId = this.mainIdOf(wt.repoId);
        return mainId !== undefined && !this.runtimes.get(mainId)?.procs?.states().length;
      },
      onConnect: () => {
        this.deps.hub.emit("forwardConnect", wt.id, name);
        fireAndForget(wt.id, this.wake(wt.id), "wake on connect");
        if (!own() && this.runtimes.get(wt.id)?.borrowed.has(name)) {
          const mainId = this.mainIdOf(wt.repoId);
          if (mainId) fireAndForget(mainId, this.wake(mainId), "wake the trunk for a borrower");
        }
      },
    });
  }

  private stopForwards(rt: Runtime) {
    for (const f of rt.forwards.values()) f.stop();
    rt.forwards.clear();
  }

  /** Main's page and proxy go and its shared tier stays: the spare is the trunk's running page
   * from here, and what it and every worktree borrow is what main keeps running. With nothing
   * shared, main is left as if never started. */
  async stopPage(id: string): Promise<void> {
    const rt = this.runtimes.get(id);
    if (!rt?.procs) return;
    this.closeFront(id, rt);
    rt.proxy?.stop();
    rt.proxy = null;
    rt.previewName = undefined;
    for (const st of rt.procs.states()) {
      if (rt.shared.has(st.name)) continue;
      rt.forwards.get(st.name)?.stop();
      rt.forwards.delete(st.name);
      await rt.procs.drop(st.name);
    }
    if (rt.procs.states().length === 0) {
      this.stopForwards(rt);
      await rt.procs.stopAll();
      rt.procs = null;
    }
    this.fillFronts();
    this.deps.hub.emit("worktreesChanged");
  }

  /** the named proc once it answers on its port, or null when nothing is coming */
  async awaitProc(id: string, name: string, ms: number): Promise<ForwardTarget | null> {
    const deadline = Date.now() + ms;
    for (;;) {
      const st = this.runtimes
        .get(id)
        ?.procs?.states()
        .find((p) => p.name === name);
      if (st?.status === "running") return targetOf(st);
      if (!st || !onItsWay(st.status) || Date.now() >= deadline) return null;
      await Bun.sleep(PREVIEW_POLL_MS);
    }
  }

  /** The worktree runs the named shared procs itself from here: each starts beside its siblings
   * with the env a first start gives, and its forwarder turns to it once it answers, cutting the
   * pairs on main's so the page reconnects. `owns` on the record is the caller's to persist first,
   * so a crashed flip recovers through the post-turn restart every proc has. */
  async own(id: string, names: string[]): Promise<void> {
    const rt = this.runtimes.get(id);
    const wt = this.deps.state.worktree(id);
    if (!rt?.procs || !rt.run || !wt) return;
    const run = rt.run;
    const started: string[] = [];
    for (const name of names) {
      if (!rt.borrowed.has(name) || !run.procs[name]) continue;
      rt.borrowed.delete(name);
      rt.remoteBehind.delete(name);
      await rt.procs.start(name, run.procs[name]!, this.envFor(rt, wt, this.deps.state.requireRepo(wt.repoId), name), {
        stopMs: run.stopMs[name],
      });
      started.push(name);
    }
    if (started.length === 0) return;
    log.info(id, `owns ${started.join(", ")}`);
    this.deps.hub.emit("worktreesChanged");
    for (const name of started) {
      await this.awaitProc(id, name, PROC_UP_MS);
      rt.forwards.get(name)?.retarget();
    }
  }

  /** the shared procs the worktree ran itself go, and main's are reached again */
  async share(id: string): Promise<void> {
    const rt = this.runtimes.get(id);
    const wt = this.deps.state.worktree(id);
    if (!rt?.procs || !rt.run || !wt) return;
    const run = rt.run;
    for (const name of run.borrowed) {
      if (rt.borrowed.has(name)) continue;
      rt.borrowed.add(name);
      await rt.procs.drop(name);
      rt.forwards.get(name)?.retarget();
    }
    this.deps.hub.emit("worktreesChanged");
  }

  /** The record names the port its proxy will listen on, and the shells are told, ahead of the
   * proxy itself. A record from when a copy's one port was its range port still names that one,
   * where another copy's forwarded listener may answer by now. */
  private ownPort(id: string): void {
    const live = this.deps.state.worktree(id);
    if (!live) return;
    const port = this.ports.own(live.proxyPort);
    if (port === live.proxyPort) return;
    live.proxyPort = port;
    this.deps.state.save();
    this.deps.hub.emit("worktreesChanged");
  }

  /** The worktree's proxy on its own port, and a listener on a forwarded port beside it when a
   * front forwards a fixed few and one is to be had. A record from when a copy's one port was its
   * range port gets a port of its own here, and the rows frame sent once the proxy is up carries
   * it to the shell. */
  private openProxy(rt: Runtime, live: WorktreeInfo) {
    const port = this.ports.own(live.proxyPort);
    if (port !== live.proxyPort) {
      live.proxyPort = port;
      this.deps.state.save();
    }
    const procs = rt.procs!;
    rt.proxy = (this.deps.makeProxy ?? defaultProxy)(live, rt.previewName, procs, this.deps, {
      // a request is someone using the preview: the worktree wakes for it, and the policy that
      // decides when it sleeps hears about it
      onRequest: () => {
        this.deps.hub.emit("previewRequest", live.id);
        fireAndForget(live.id, this.wake(live.id), "wake on request");
      },
      ready: () => this.awaitPreview(live.id, PREVIEW_WAKE_MS),
    });
    this.seekFront(rt, live);
  }

  /** the forwarded port each worktree holds while its listener there is up */
  private leased = new Map<string, number>();

  /** A forwarded port for a copy that is up without one, when there is one to be had. Whether a
   * rows frame is owed is the caller's to say: true when the copy got one. */
  private seekFront(rt: Runtime, wt: WorktreeInfo): boolean {
    if (!rt.proxy || rt.front || !rt.procs || rt.procs.asleep) return false;
    const port = this.leaseFront(wt, rt.lastFront);
    return port !== null && this.openFront(rt, wt.id, port);
  }

  /** One of the few ports a front forwards, or null: with no such front, and when other copies
   * hold them all and this one is on no screen. A copy with none still runs: its commands, its
   * proxy on its own port and its agent's tools need no forwarded port, and only the view from
   * another device waits. A copy a tab shows is being waited for, so it takes the port of one
   * that no tab shows: one whose agent is at rest before one mid-turn, and among those the one
   * looked at longest ago, a spare first. The copy it is taken from keeps running. Synchronous,
   * so two copies coming up at once never take the same port. */
  private leaseFront(wt: WorktreeInfo, last: number | null): number | null {
    if (!this.ports.ranged()) return null;
    let port = this.ports.lease(last);
    if (port === null && this.deps.shown?.(wt.id)) {
      const holders = [...this.leased.keys()].filter((id) => id !== wt.id && !this.deps.shown?.(id));
      const resting = holders.filter((id) => !this.busy(id));
      const from = oldestViewed(resting.length > 0 ? resting : holders, this.deps.state);
      const rt = from && this.runtimes.get(from.id);
      if (from && rt) {
        log.info(from.id, `its forwarded preview port went to ${wt.title || wt.branch}`);
        this.closeFront(from.id, rt);
        port = this.ports.lease(last);
      }
    }
    if (port !== null) this.leased.set(wt.id, port);
    return port;
  }

  /** the listener on a port just leased. A port something else bound since the lease is given
   * back, and the copy goes on without one: nothing it runs depends on it. */
  private openFront(rt: Runtime, id: string, port: number): boolean {
    try {
      rt.front = (this.deps.makeFront ?? defaultFront)(rt.proxy!, port, this.deps);
      rt.lastFront = port;
      return true;
    } catch (e) {
      log.warn(id, `could not listen on forwarded preview port ${port}`, e);
      this.returnLease(id);
      return false;
    }
  }

  private closeFront(id: string, rt: Runtime) {
    rt.front?.stop();
    rt.front = null;
    this.returnLease(id);
  }

  /** Forwarded ports that came free go to the copies that are up without one: one a tab shows
   * first, then the one looked at last. Sends the rows frame itself when any got one. */
  private fillFronts(): void {
    if (!this.ports.ranged()) return;
    const waiting = [...this.runtimes]
      .filter(([, rt]) => rt.proxy && !rt.front && rt.procs && !rt.procs.asleep)
      .flatMap(([id, rt]) => {
        const wt = this.deps.state.worktree(id);
        return wt ? [{ wt, rt, shown: this.deps.shown?.(id) ?? false }] : [];
      })
      .sort((a, b) => Number(b.shown) - Number(a.shown) || (b.wt.viewedAt ?? 0) - (a.wt.viewedAt ?? 0));
    let opened = false;
    for (const { wt, rt } of waiting) {
      const port = this.ports.lease(rt.lastFront);
      if (port === null) break;
      this.leased.set(wt.id, port);
      if (this.openFront(rt, wt.id, port)) opened = true;
    }
    if (opened) this.deps.hub.emit("worktreesChanged");
  }

  private returnLease(id: string) {
    const port = this.leased.get(id);
    if (port === undefined) return;
    this.leased.delete(id);
    this.ports.release(port);
  }

  /** A row left a screen. A copy a tab shows that is up without a forwarded port takes one if it
   * now can: the row that held the last one against it is on no screen any more. */
  unshown(): void {
    if (!this.ports.ranged()) return;
    let got = false;
    for (const [id, rt] of this.runtimes) {
      if (rt.front || !this.deps.shown?.(id)) continue;
      const wt = this.deps.state.worktree(id);
      if (wt && this.seekFront(rt, wt)) got = true;
    }
    if (got) this.deps.hub.emit("worktreesChanged");
  }

  /** the port a front forwards the worktree's preview on, while it holds one */
  frontOf(id: string): number | undefined {
    return this.runtimes.get(id)?.front?.port;
  }

  /** stop procs and proxy but keep the agent (config confirmed → restart under the new config) */
  async stopProcs(id: string): Promise<void> {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    const { procs, proxy } = rt;
    this.closeFront(id, rt);
    rt.procs = null;
    rt.proxy = null;
    rt.cfg = null;
    rt.run = null;
    rt.declared = null;
    rt.configWatch?.();
    rt.configWatch = null;
    rt.pointed.clear();
    rt.remoteBehind.clear();
    proxy?.stop();
    this.stopForwards(rt);
    this.fillFronts();
    if (procs) {
      const halt = procs.stopAll().finally(() => {
        if (rt.halt === halt) rt.halt = null;
      });
      rt.halt = halt;
      await halt;
    }
    this.recordGroups(id);
  }

  /** whether the worktree's setup is still running: nothing starts here until it is through */
  isSettingUp(id: string): boolean {
    return this.settingUp.has(id);
  }

  /** whether the worktree's procs are between two states: a stop whose kills are out, or a start
   * still spawning. A proc missing meanwhile is on its way, not gone. */
  settling(id: string): boolean {
    return !!this.runtimes.get(id)?.halt || this.starting.has(id);
  }

  /** Restart one proc of the worktree's own because someone asked for it by name: the agent,
   * through its tool. `said` is the line for the proc's log, why it is going down. Mostly that is
   * the supervisor's restart of the one proc. It is the whole set instead where one proc alone
   * would be wrong: nothing runs yet or the worktree is asleep (one proc up alone is a worktree
   * half awake), or the run its settings resolve to has changed since the procs came up (one proc
   * restarted alone keeps the command line it was spawned with, so the set comes back under the
   * settings as they are, which is what the file's watcher does a moment later anyway). A start or
   * a stop already under way is waited out first and never doubled. Says which happened; what the
   * proc came to afterwards is the caller's to watch. */
  async restartProc(id: string, name: string, said: string): Promise<RestartDid> {
    if (this.settingUp.has(id)) return "setup";
    let joined = false;
    for (;;) {
      const halt = this.runtimes.get(id)?.halt;
      if (halt) {
        // a kill that failed is the stop's own to report; what matters here is that it is over
        await halt.catch(() => {});
      } else if (this.starting.has(id)) {
        joined = true;
        await Bun.sleep(PREVIEW_POLL_MS);
      } else break;
    }
    const wt = this.deps.state.worktree(id);
    const repo = wt && this.deps.state.repos.find((r) => r.id === wt.repoId);
    if (!wt || !repo) return "absent";
    const say = () => this.deps.hub.emit("log", id, name, said);
    const whole = async (did: RestartDid, bring: () => Promise<void>): Promise<RestartDid> => {
      say();
      await bring();
      return this.runs(id, name) ? did : "absent";
    };
    const rt = this.runtimes.get(id);
    if (!rt?.procs) return whole("started", () => this.wake(id));
    // a file that will not read keeps the procs as they are, as the watcher does
    if (!configFor(wt, repo).reason && this.runChanged(wt, repo)) {
      return whole("resettled", () => this.stopProcs(id).then(() => this.wake(id)));
    }
    if (rt.procs.asleep) return whole("woke", () => this.wake(id));
    const st = rt.procs.states().find((p) => p.name === name);
    if (!st) return "absent";
    if (st.status === "preparing") return "preparing";
    // the start waited out above spawned it a moment ago: that run is the fresh one
    if (joined) return "started";
    if (rt.procs.inHand(name)) {
      rt.procs.rerun(name);
      return "held";
    }
    say();
    await rt.procs.restart(name);
    return "restarted";
  }

  /** stop everything for a worktree and forget it */
  async stop(id: string): Promise<void> {
    this.holds.delete(id);
    this.settingUp.delete(id);
    const rt = this.runtimes.get(id);
    if (!rt) return;
    this.runtimes.delete(id);
    this.stopping.set(id, rt);
    rt.configWatch?.();
    rt.configWatch = null;
    this.closeFront(id, rt);
    rt.proxy?.stop();
    this.stopForwards(rt);
    this.fillFronts();
    const login = rt.login;
    rt.login = null;
    try {
      await Promise.all([rt.agent.close(), rt.procs?.stopAll(), rt.shell?.kill(), login?.pty.kill()]);
    } finally {
      if (this.stopping.get(id) === rt) this.stopping.delete(id);
      this.recordGroups(id);
    }
  }

  /** one of the worktree's streams: its shell (spawned on the first open or after it exited) or a
   * proc, which the supervisor already has running. What a fresh tab needs to paint. Resizes
   * before snapshotting: a TUI redraws on SIGWINCH and that redraw arrives as live data after the
   * snapshot, so the tab ends up showing the current screen. */
  openTerminal(id: string, stream: string, cols: number, rows: number): { snapshot: string; alive: boolean } {
    if (stream === LOGIN_STREAM) return this.openLoginStream(id, cols, rows);
    if (stream !== SHELL_STREAM) return this.openProcStream(id, stream, cols, rows);
    const wt = this.deps.state.requireWorktree(id);
    const rt = this.ensureAgent(wt);
    let term = rt.shell;
    if (!term?.alive) {
      // PWD keeps zsh/bash on the path as toyon spells it rather than a resolved one
      const cwd = wt.path;
      const [file, args] = (this.deps.shell ?? shellInteractive)();
      const opts: PtyOpts = {
        cwd,
        env: { ...this.shellEnv(wt), PWD: cwd },
        cols,
        rows,
        file,
        args,
      };
      try {
        term = (this.deps.makeTerminal ?? defaultTerminal)(
          wt,
          opts,
          (data) => this.deps.hub.emit("termData", wt.id, SHELL_STREAM, data),
          (code) => {
            this.deps.hub.emit("termExit", wt.id, SHELL_STREAM, code);
            this.recordGroups(wt.id);
          },
        );
      } catch (e) {
        throw new UserError(`could not start a shell: ${e instanceof Error ? e.message : String(e)}`);
      }
      rt.shell = term;
      this.recordGroups(wt.id);
    } else if (term.cols !== cols || term.rows !== rows) {
      term.resize(cols, rows);
    }
    return { snapshot: term.snapshot(), alive: term.alive };
  }

  /** Run the agent's terminal login as the worktree's login stream. A process of its own rather
   * than a line typed into the shell, so its exit is known: a clean one tells the agent it is logged
   * in, which closes the card and sends the refused message again, and any other leaves the tab
   * showing why. It starts before a pane opens, and the tab replays what it printed. A second
   * start replaces the first. */
  startLogin(id: string, run: LoginRun): void {
    const wt = this.deps.state.requireWorktree(id);
    const rt = this.ensureAgent(wt);
    const prev = rt.login;
    rt.login = null;
    if (prev) fireAndForget(id, Promise.resolve(prev.pty.kill()), "replace the agent login");
    const cwd = wt.path;
    let pty: PtyHandle;
    try {
      pty = (this.deps.makeTerminal ?? defaultTerminal)(
        wt,
        {
          cwd,
          env: { ...this.shellEnv(wt), ...run.env, PWD: cwd },
          cols: 100,
          rows: 30,
          file: run.command,
          args: run.args,
        },
        (data) => this.deps.hub.emit("termData", id, LOGIN_STREAM, data),
        (code) => {
          this.deps.hub.emit("termExit", id, LOGIN_STREAM, code);
          this.recordGroups(id);
          // a login that was replaced, or whose worktree went away, says nothing about credentials
          if (rt.login?.pty !== pty) return;
          if (code === 0) {
            rt.login = null;
            rt.agent.loggedIn();
          }
          this.deps.hub.emit("worktreesChanged");
        },
      );
    } catch (e) {
      throw new UserError(`could not start the login: ${e instanceof Error ? e.message : String(e)}`);
    }
    rt.login = { pty, run };
    this.recordGroups(id);
    this.deps.hub.emit("worktreesChanged");
  }

  /** the login tab attaches to the login running, or to the one that failed */
  private openLoginStream(id: string, cols: number, rows: number): { snapshot: string; alive: boolean } {
    const pty = this.runtimes.get(id)?.login?.pty;
    if (!pty) return { snapshot: "", alive: false };
    if (pty.cols !== cols || pty.rows !== rows) pty.resize(cols, rows);
    return { snapshot: pty.snapshot(), alive: pty.alive };
  }

  /** a proc's stream: the supervisor owns it, so a tab only attaches to what is already there */
  private openProcStream(id: string, stream: string, cols: number, rows: number): { snapshot: string; alive: boolean } {
    const rt = this.runtimes.get(id);
    rt?.sizes.set(stream, { cols, rows });
    return rt?.procs?.attach(stream, cols, rows) ?? { snapshot: "", alive: false };
  }

  /** The proc the worktree's centre shows and how, once its run is resolved; undefined before
   * that (setup still running, parked, stopped), when the repo's settings are the answer. Kept
   * through sleep, since the run is. */
  previewOf(id: string): { proc: string; view: ProcView } | undefined {
    const rt = this.runtimes.get(id);
    if (!rt?.run || rt.previewName === undefined) return undefined;
    return { proc: rt.previewName, view: rt.run.terminal.includes(rt.previewName) ? "terminal" : "page" };
  }

  /** Where the preview command's own still is: null when the command declares none, `down` when
   * it declares one and is not answering on its port (asleep, starting, crashed). Only the
   * preview's: it is the command whose page the picture stands for. */
  stillOf(id: string): Promise<StillSource | "down" | null> {
    return this.ownPath(id, "still");
  }

  /** Where the preview command takes input for its own program: as `stillOf`, and of the same
   * command, whose screen the point was read off. Null for a command with no still, since a
   * press there is made on a page. */
  inputOf(id: string): Promise<InputSource | "down" | null> {
    return this.ownPath(id, "input");
  }

  private async ownPath(id: string, which: "still" | "input"): Promise<StillSource | "down" | null> {
    const rt = this.runtimes.get(id);
    const name = rt?.previewName;
    if (!rt || name === undefined) return null;
    const st = rt.procs?.states().find((p) => p.name === name);
    const declared = await this.declaredBy(rt, name, st);
    const path = declared[which];
    if (declared.still === undefined || path === undefined) return null;
    const target = targetOf(st);
    if (!target) return "down";
    return { name, path, url: `http://${hostOf(target)}:${target.port}${path}`, port: target.port };
  }

  /** What the preview command declares, asked of the run that is answering now and kept for as
   * long as that run is up. A command that is down is not asked: what its last run said stands,
   * so the answer is that a program behind a page is down and not that it is a web page. The same
   * holds for a run that does not answer, which is asked again by the next call: a command that
   * builds first may be listening before it can say anything. */
  private async declaredBy(rt: Runtime, name: string, st: ProcState | undefined): Promise<Declared> {
    const had = rt.declared?.name === name ? rt.declared : null;
    const target = targetOf(st);
    if (!st || !target) return (await had?.paths) ?? {};
    // a restart is a new process, and may be a new build of the adapter
    const run = `${st.pid ?? ""}:${target.port}`;
    if (had?.run === run) return (await had.paths) ?? {};
    const asked = {
      name,
      run,
      paths: (this.deps.readDeclared ?? readDeclared)({
        name,
        url: `http://${hostOf(target)}:${target.port}${DECLARED_PATH}`,
        port: target.port,
      }),
    };
    rt.declared = asked;
    const paths = await asked.paths;
    if (paths !== null) return paths;
    if (rt.declared === asked) rt.declared = had;
    return (await had?.paths) ?? {};
  }

  /** the terminal commands the worktree runs that Toyon runs again when the files change, as
   * they stand; none while it is asleep or nothing runs */
  rerunnable(id: string): ProcState[] {
    const rt = this.runtimes.get(id);
    if (!rt?.procs || !rt.run || rt.procs.asleep) return [];
    const names = rt.run.rerun;
    return rt.procs.states().filter((p) => names.includes(p.name));
  }

  /** the files changed under a terminal command: see `WorktreeProcs.rerun` */
  rerun(id: string, name: string): "rerun" | "stale" | null {
    return this.runtimes.get(id)?.procs?.rerun(name) ?? null;
  }

  /** what a shell run on the worktree's behalf sees: the daemon's environment plus the sibling
   * URLs of whatever procs are up. The shell tab and a `!` command from the composer get the
   * same one, so `curl $API_URL` means the same thing typed in either. */
  shellEnv(wt: WorktreeInfo): Record<string, string> {
    const rt = this.runtimes.get(wt.id);
    const repo = this.deps.state.requireRepo(wt.repoId);
    return terminalEnv(
      process.env,
      worktreeEnv(wt, repo),
      procUrlEnv(rt?.procs?.states() ?? [], rt?.previewName, forwardPorts(rt?.forwards ?? new Map()), rt?.pointed),
    );
  }

  terminalInput(id: string, stream: string, data: string) {
    const rt = this.runtimes.get(id);
    if (stream === LOGIN_STREAM) return rt?.login?.pty.write(data);
    if (stream !== SHELL_STREAM) return rt?.procs?.write(stream, data);
    // a keystroke that lands after the shell exited (or before a pane opened one) is not an error
    if (!rt?.shell?.alive) return log.debug("terminal", `input for ${id} with no live shell dropped`);
    rt.shell.write(data);
  }

  terminalResize(id: string, stream: string, cols: number, rows: number) {
    const rt = this.runtimes.get(id);
    if (stream === SHELL_STREAM) rt?.shell?.resize(cols, rows);
    else if (stream === LOGIN_STREAM) rt?.login?.pty.resize(cols, rows);
    else {
      rt?.sizes.set(stream, { cols, rows });
      rt?.procs?.resize(stream, cols, rows);
    }
  }

  /** restart a stream: a proc goes back under supervision, the shell dies and the tab reopens it,
   * and the login runs again */
  async restartStream(id: string, stream: string): Promise<void> {
    const rt = this.runtimes.get(id);
    if (stream === LOGIN_STREAM) {
      if (rt?.login) this.startLogin(id, rt.login.run);
    } else if (stream === SHELL_STREAM) await rt?.shell?.kill();
    // asleep, the restart someone asked for in a proc's tab is the wake of the whole set
    else if (rt?.procs?.asleep) await this.wake(id);
    else await rt?.procs?.restart(stream);
  }

  recentLogs(id: string): LogLine[] {
    return this.runtimes.get(id)?.procs?.recentLogs() ?? [];
  }

  /** the preview proc only once it answers on its port — for fetching served source (vite-offset) */
  previewTarget(id: string): ProxyTarget | null {
    const rt = this.runtimes.get(id);
    return rt?.procs ? previewTargetOf(rt.procs, rt.previewName) : null;
  }

  /** where the preview stands, for the block the agent reads with every message: its status and
   * the address it answers (or will answer) at, "setup" while the tree is still being made, null
   * when there is nothing to run here or nothing confirmed yet */
  previewStanding(id: string): PreviewStanding | null {
    const wt = this.deps.state.worktree(id);
    // nothing runs yet on a parked worktree or one being set up, so what its centre will show is
    // read off its settings
    const coming = (): ResolvedRun | null => {
      const repo = wt && this.deps.state.repos.find((r) => r.id === wt.repoId);
      return repo && !repo.needsSetup ? resolveRun(configFor(wt, repo), wt, repo.tier ?? {}) : null;
    };
    const ahead = (status: "parked" | "setup", run: ResolvedRun | null): PreviewStanding => {
      const terminal = run && centreTerminal(run);
      return { status, ...(terminal ? { terminal } : {}) };
    };
    if (wt?.parked) {
      const run = coming();
      return run?.preview ? ahead("parked", run) : null;
    }
    if (this.settingUp.has(id)) return ahead("setup", coming());
    const rt = this.runtimes.get(id);
    if (!rt?.procs) return null;
    const st = previewProcOf(rt.procs, rt.previewName);
    if (!st) return null;
    if (st.view === "terminal") {
      const failed = st.status === "stopped" && !!st.exitCode;
      const tail = failed ? rt.procs.runTail(st.name, TERMINAL_TAIL) : [];
      return {
        status: st.status,
        ...(st.detail ? { detail: st.detail } : {}),
        terminal: {
          command: st.command,
          reruns: rt.run?.rerun.includes(st.name) ?? false,
          ...(st.exitCode != null ? { exitCode: st.exitCode } : {}),
          ...(st.stale ? { stale: true as const } : {}),
          ...(tail.length > 0 ? { tail } : {}),
        },
      };
    }
    // a proc that ignored $PORT answers where it bound; a server on ::1 alone needs the brackets
    const host = st.host ?? "127.0.0.1";
    const url = `http://${host.includes(":") ? `[${host}]` : host}:${st.boundPort ?? st.port}`;
    // up with no forwarded port while a front forwards a fixed few: the agent is told before a
    // picture a tab on another device could not draw tells it
    const unforwarded = this.ports.ranged() && rt.proxy && !rt.front && !rt.procs.asleep;
    return {
      status: st.status,
      url,
      ...(st.detail ? { detail: st.detail } : {}),
      ...(unforwarded ? { unforwarded: this.ports.label() } : {}),
    };
  }

  /** The ledger entry for a worktree, rebuilt from what is live: each proc's pty, the adapter,
   * the shell, the login, or a found worktree's loose shell. Live ptys only, never `ProcState.pid`,
   * which a crash leaves set. An entry keeps its first `startedAt` across rebuilds; the reclaim
   * matches a leader's start against it. A group whose handle has gone while something in it still
   * answers stays on the books: this daemon has nothing left to kill it with, and the next one
   * reads the ledger. */
  private recordGroups(id: string) {
    const rt = this.runtimes.get(id) ?? this.stopping.get(id);
    const live: Array<{ name: string; pgid: number }> = [];
    if (rt) {
      for (const g of rt.procs?.groups() ?? []) live.push(g);
      if (rt.agent.pgid !== null) {
        const agentId = this.deps.state.worktree(id)?.agent ?? this.deps.agents.defaultId(this.deps.state.defaultAgent);
        live.push({ name: `agent:${agentId}`, pgid: rt.agent.pgid });
      }
      if (rt.shell?.alive) live.push({ name: "shell", pgid: rt.shell.pid });
      if (rt.login?.pty.alive) live.push({ name: "login", pgid: rt.login.pty.pid });
    }
    const loose = this.looseShells.get(id);
    if (loose?.alive) live.push({ name: "shell", pgid: loose.pid });
    for (const [pgid, name] of this.extraGroups.get(id) ?? []) live.push({ name, pgid });
    const before = new Map(this.deps.state.groups(id).map((g) => [g.pgid, g]));
    const now = Date.now();
    const next: GroupEntry[] = live.map((g) => ({ ...g, startedAt: before.get(g.pgid)?.startedAt ?? now }));
    const alive = this.deps.groupAlive ?? groupAlive;
    for (const [pgid, g] of before) {
      if (!live.some((l) => l.pgid === pgid) && alive(pgid)) next.push(g);
    }
    this.deps.state.setGroups(id, next);
  }

  /** Kill what the last daemon left running: the groups its ledger names that are still up with
   * no daemon over them, any adapter reparented to init, and anything reparented to init that runs
   * from a worktree directory no record names (the ledger can lose a group to a crash before its
   * write, or to a daemon from before it was kept). Before anything is spawned, so the memory and
   * the ports come back before the first wake takes them. Then the ledger starts over under this
   * boot. */
  async reclaimOrphans(): Promise<void> {
    const machine = this.deps.machine ?? { bootId, psGroups };
    const [boot, rows] = await Promise.all([machine.bootId(), machine.psGroups()]);
    const state = this.deps.state;
    const found: Orphan[] = orphansIn(state.allGroups(), rows, boot, state.bootAt, Date.now());
    const seen = new Set(found.map((o) => o.pgid));
    for (const row of strayAdapters(rows, this.deps.paths.agentsDir)) {
      if (seen.has(row.pgid)) continue;
      seen.add(row.pgid);
      found.push({ worktreeId: "daemon", pgid: row.pgid, name: "adapter" });
    }
    const livePaths = new Set(state.worktrees.map((w) => w.path));
    for (const o of strayProcs(rows, this.deps.paths.worktreesDir, livePaths)) {
      if (seen.has(o.pgid)) continue;
      seen.add(o.pgid);
      found.push(o);
    }
    const reclaim = this.deps.reclaim ?? reclaimGroup;
    await Promise.all(
      found.map(async (o) => {
        await reclaim(o.pgid, this.stopMsOf(o.worktreeId, o.name));
        log.info(o.worktreeId, `reclaimed ${o.name} group ${o.pgid} left by the last daemon`);
      }),
    );
    state.clearGroups();
    state.setBootAt(boot);
  }

  /** How long the named command of a worktree has asked for to stop, as its settings stand now;
   * undefined for the default, and for anything that is not a run command (a shell, an agent). A
   * group the last daemon left is a run nobody told to stop: it gets the time a stop would have
   * given it, or reclaiming it would cut off the save the key was set for. */
  private stopMsOf(worktreeId: string, name: string): number | undefined {
    const wt = this.deps.state.worktree(worktreeId);
    const repo = wt && this.deps.state.repos.find((r) => r.id === wt.repoId);
    if (!wt || !repo || repo.needsSetup) return undefined;
    const entry = configFor(wt, repo).config.run[name];
    return entry === undefined ? undefined : runStopMs(entry);
  }

  /** the running command a stop of everything would wait longest for, and how long that is: what
   * a shutdown has to allow before it gives up on its children */
  slowestStop(): { id: string; name: string; ms: number } | undefined {
    let slowest: { id: string; name: string; ms: number } | undefined;
    for (const [id, rt] of this.runtimes) {
      const s = rt.procs?.slowestStop();
      if (s && s.ms > (slowest?.ms ?? 0)) slowest = { id, ...s };
    }
    return slowest;
  }

  async shutdown(): Promise<void> {
    this.down = true;
    this.pruneLooseShells(new Set());
    await Promise.all([...this.runtimes.keys()].map((id) => this.stop(id)));
  }
}
