// Composition root: build every service once, wire them, start the server, handle signals.
// No logic lives here; if a line here starts making decisions it belongs in a service.

import { existsSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ArchivedWorktree,
  CHECK_TOOL,
  DAEMON_DEFAULT_PORT,
  describeDuration,
  describeManaged,
  FD_LIMIT_LOW,
  fdLimitLine,
  installMethod,
  previewsLine,
} from "@toyon/shared";
import { installOnPath } from "@toyon/shared/install-path";
import { loadManaged } from "@toyon/shared/managed-load";
import { findTailscale, tailscaleCli } from "@toyon/shared/tailscale";
import { bundleBin, placeBundle, stubbed } from "@toyon/shared/tool-path";
import pkg from "../package.json" with { type: "json" };
import { spawnAcp } from "./agent/acp/transport.ts";
import { AttachmentStore } from "./agent/attachments.ts";
import { LinuxSandbox } from "./agent/linuxSandbox.ts";
import { ToolSet, ToyonMcp } from "./agent/mcp.ts";
import type { WorkStanding } from "./agent/prompt.ts";
import { AgentReadiness } from "./agent/readiness.ts";
import { loadAgentRegistry } from "./agent/registry.ts";
import { prepareLaunch } from "./agent/sandbox.ts";
import { lacksQuickModel, makeAnswerRecapper, makeLander, makePiecesReader } from "./agent/tasks.ts";
import { transcriptPathFor } from "./agent/transcript.ts";
import { forwardTranscripts } from "./agent/transcriptForward.ts";
import { UploadStore } from "./agent/uploads.ts";
import { locateAssets, pruneAssets } from "./core/assets.ts";
import { CARRIED_ENV, carryEnv, idleSleepAssertion, idleSleepBridge, KeepAwake } from "./core/awake.ts";
import { fallbackPath, writeBin } from "./core/bin.ts";
import { cloud } from "./core/cloud.ts";
import { folderDialog } from "./core/dialog.ts";
import { FrameTickets } from "./core/frames.ts";
import { GrantCodes } from "./core/grants.ts";
import { Hub } from "./core/hub.ts";
import { IdleExit, stopAfterFrom } from "./core/idleExit.ts";
import { Knocks } from "./core/knocks.ts";
import { fireAndForget, log } from "./core/log.ts";
import { accountProbe, LoginSession, SESSION_ENV } from "./core/loginSession.ts";
import { Machine } from "./core/machine.ts";
import { limits, startLagSampler } from "./core/metrics.ts";
import { Origins } from "./core/origins.ts";
import { ensureDirs, makePaths } from "./core/paths.ts";
import { loadRemote, type PreviewGate, previewGrant, RemoteSetting } from "./core/remote.ts";
import { RemoteSwitch } from "./core/remoteSwitch.ts";
import { replacementRuns, respawn, restartable } from "./core/restart.ts";
import { Restarter } from "./core/restarter.ts";
import { SelfWatch } from "./core/self.ts";
import { loadOrCreateToken, StateStore } from "./core/state.ts";
import { Tailnet } from "./core/tailnet.ts";
import { setWatchWorker } from "./core/watch.ts";
import { DesignService } from "./design/service.ts";
import { DraftStore } from "./drafts/store.ts";
import { ExecService } from "./exec/service.ts";
import { OpenService } from "./files/open.ts";
import { FileService } from "./files/service.ts";
import { GIT, run } from "./git/exec.ts";
import { findPr, ghLogin, readPrComments, viewPr } from "./git/gh.ts";
import { reaches, remoteHead } from "./git/status.ts";
import { GithubService } from "./github/service.ts";
import { PageErrorService } from "./preview/errors.ts";
import { PressTool, pointedAt } from "./preview/press.ts";
import { ShotTool } from "./preview/shot.ts";
import { ShowTool } from "./preview/show.ts";
import { Views } from "./preview/views.ts";
import { AfterLand } from "./repos/afterLand.ts";
import { configFor } from "./repos/config.ts";
import { RepoRegistry } from "./repos/registry.ts";
import { RouteService } from "./routes/service.ts";
import { RunService } from "./runs/service.ts";
import { BridgeScript } from "./runtime/bridge-script.ts";
import { IdlePolicy } from "./runtime/idle.ts";
import { RuntimeRegistry } from "./runtime/registry.ts";
import { resolveRun } from "./runtime/run.ts";
import { FrameListener, frameHandler, frameOriginFor } from "./server/frames.ts";
import { Interest } from "./server/interest.ts";
import { startServer } from "./server/ws.ts";
import { ThemeStore } from "./themes/store.ts";
import { appSource } from "./update/app.ts";
import { npmSource, runInstall } from "./update/infra.ts";
import { readVersion } from "./update/installed.ts";
import { UpdateService } from "./update/service.ts";
import { BackendShare } from "./worktrees/backend.ts";
import { ArtifactCache } from "./worktrees/cache.ts";
import { ChatSearch } from "./worktrees/chats.ts";
import { FixService } from "./worktrees/fix.ts";
import { HandoffService } from "./worktrees/handoff.ts";
import { LandingService } from "./worktrees/landing.ts";
import { WorktreeLookup } from "./worktrees/lookup.ts";
import { OutsideSend } from "./worktrees/outside.ts";
import { OwnTool } from "./worktrees/own.ts";
import { PrService } from "./worktrees/prs.ts";
import { RefSearch } from "./worktrees/refs.ts";
import { TerminalRerun } from "./worktrees/rerun.ts";
import { RestartTool } from "./worktrees/restart.ts";
import { WorktreeService } from "./worktrees/service.ts";
import { StopTool } from "./worktrees/stop.ts";
import { ArchiveSweep, archiveAfterFrom } from "./worktrees/sweep.ts";
import { TurnService } from "./worktrees/turns.ts";
import { WatchmanWatches } from "./worktrees/watchman.ts";

// Bun exits the process on an unhandled rejection or exception. For a daemon that owns every
// dev server and agent session, staying up and logging beats taking them all down.
process.on("unhandledRejection", (e) => log.error("daemon", "unhandled rejection", e));
process.on("uncaughtException", (e) => log.error("daemon", "uncaught exception", e));

// The tools the Mac app carries, on PATH before anything is spawned: every child reads
// process.env as it starts. Nothing on an install that carries none.
placeBundle();
if (bundleBin()) {
  log.info(
    "daemon",
    `bundled tools at ${bundleBin()}, ${stubbed() ? "ahead of /usr/bin: this Mac has no developer tools" : "last on PATH"}; git is ${GIT}`,
  );
}

// the first line of every run, so a stretch of the log reads as one build: the file spans
// installs, and a stack frame's line number means nothing without the version it came from
log.info("daemon", `toyon ${pkg.version} on bun ${Bun.version}, pid ${process.pid}, ${process.argv[1]}`);

// A daemon outlives a logout from macOS, and from then on nothing it runs can look up the account,
// read the Keychain or sign a commit (core/loginSession.ts). One started in a session that has
// already ended, by a daemon replacing itself on its way out or from a terminal kept running
// through a logout, would come up just as broken, so it does not come up: nothing is listening,
// and the next start from the live session finds the port free.
const loginSession = new LoginSession({ probe: accountProbe() });
if (await loginSession.check()) {
  log.error(
    "daemon",
    `macOS cannot look up the account this daemon runs as, which is what a logout leaves behind; not starting. Open Toyon again, or run \`toyon\` in a new terminal window. If this Mac never logged out, ${SESSION_ENV}=off skips this check`,
  );
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
const {
  shellDist: SHELL_DIST,
  bridgeJs: BRIDGE_JS,
  watchWorker: WATCH_WORKER,
  sourceRoot: SOURCE_ROOT,
  packageJson: PACKAGE_JSON,
  changelog: CHANGELOG,
  docs: DOCS,
} = locateAssets(here);
// before the first watch: the repos boot with theirs
setWatchWorker(WATCH_WORKER);
// the shell keeps every build's chunks so a tab open across a rebuild can still load its own; the
// ones no tab can still be holding go here, once, where no build is part-way through writing
const pruned = pruneAssets(SHELL_DIST);
if (pruned > 0) log.debug("daemon", `pruned ${pruned} assets from builds this one has outlived`);

// before anything the policy governs: what whoever runs this machine has turned off, from a file
// the person at the keyboard cannot edit. Read once; a restart picks up a newer one.
const managed = await loadManaged();
const paths = makePaths();
ensureDirs(paths);
// stored rows in a shape this build no longer knows are rewritten before anything reads one: a
// one-time pass on the first boot after the upgrade, which the stamp spares every boot after
forwardTranscripts([paths.transcriptsDir, paths.archiveDir], join(paths.home, "transcripts-forwarded"));
const token = loadOrCreateToken(paths);
const port = Number(process.env.TOYON_PORT ?? DAEMON_DEFAULT_PORT);

// a bun for the commands started from here, on a machine with none of its own (core/bin.ts): set
// before anything is spawned, since every child takes the PATH as it stands
const binDir = join(paths.home, "bin");
if (writeBin({ dir: binDir, bun: process.execPath })) process.env.PATH = fallbackPath(process.env.PATH, binDir);

const state = new StateStore(paths);
const hub = new Hub();
const bridge = new BridgeScript(BRIDGE_JS);
// the public name: an edge's from the environment, a local front's from `toyon remote`. Live:
// `toyon remote` and the card's "turn on" change it while running, and every reader asks each time
const setting = new RemoteSetting(loadRemote(paths.remoteFile, process.env, managed.policy), hub);
// the one-time codes a shell on another machine spends to open a preview here; one set for the
// daemon's listener and every preview port, since a code is minted without knowing which will see it
const grants = new GrantCodes();
const previewGate = (): PreviewGate | null => {
  const r = setting.get();
  return r && { grant: previewGrant(token), host: r.host, redeem: (code) => grants.redeem(code) };
};
// Tailscale, as the daemon reads it and as it changes it
const tailscale = tailscaleCli();
const tailnet = new Tailnet({ ts: findTailscale() ? tailscale : null, hub });
const remoteSwitch = new RemoteSwitch({ setting, ts: tailscale, port, file: paths.remoteFile, policy: managed.policy });
// the devices asking to be let in
const knocks = new Knocks(hub);
// which origins are this daemon's own; `branded` is known once the listener is bound
const origins = new Origins({ setting, port, branded: () => branded, appPorts: () => runtime.appPorts() });
// on Linux, whether bubblewrap can start, answered before the first agent listing
const linuxSandbox = new LinuxSandbox();
await linuxSandbox.refresh();
const agents = loadAgentRegistry(paths.agentsFile, paths.agentsDir, linuxSandbox, managed.policy, paths.agentsFrom);
// a default the policy took away is nobody's choice any more: the first-run screens ask again
if (state.defaultAgent !== undefined && !agents.get(state.defaultAgent)) state.clearDefaultAgent();
// What each agent reported about itself (its login, its models), read by running it with no
// worktree behind it: in the daemon's scratch directory, prepared like any other launch, so an
// agent in toyon's sandbox is confined there too. A sign-out spawns it the same way.
const readiness = new AgentReadiness({
  infos: () => agents.infos(),
  require: (id) => agents.require(id),
  connect: async (app, spec) =>
    spawnAcp(
      app,
      agents.launch(spec, await prepareLaunch(paths.scratchDir, spec)),
      paths.scratchDir,
      `check:${spec.id}`,
    ),
  cwd: paths.scratchDir,
  options: (id, category) => state.cachedOptions(id, category),
  runs: (id, category) => state.cachedDefault(id, category),
  picks: (id) => state.picks(id),
  learned: (id, category, choices, runs) => hub.emit("optionsLearned", id, category, choices, runs),
  // whether the side questions can be put to it, so the shell says once, on its page, that the
  // commit message is the person's to write, instead of every turn under the box
  quick: (id) => {
    const spec = agents.get(id);
    return !!spec && !lacksQuickModel(spec, state);
  },
});
readiness.onChange = () => hub.emit("agentsChanged");
agents.onChange = () => {
  hub.emit("agentsChanged");
  // an agent that just landed has listed nothing yet: a throwaway session reads its models
  fireAndForget("agents", readiness.checkMissing(), "read agent models");
};
const uploads = new UploadStore(paths.uploadsDir);
const attachments = new AttachmentStore(paths.attachmentsDir, uploads);
// Toyon's own tools for the agents, at the daemon's bound port once it is listening: the literal
// loopback address, since that is what the daemon binds and what the /mcp/ route admits
let mcpPort = port;
// the services that own a tool register it below, once they exist; the server asks the set only
// when an agent calls
const tools = new ToolSet();
const mcp = new ToyonMcp({ url: (id) => `http://127.0.0.1:${mcpPort}/mcp/${id}`, version: pkg.version, tools });
// what each preview's page threw, as the shell forwards it; read behind every message
const pageErrors = new PageErrorService({ hub, known: (id) => state.worktree(id) !== undefined });
// what the machine has to build with, for the agents and for a new project's settings guess
const machine = new Machine();
const runtime: RuntimeRegistry = new RuntimeRegistry({
  hub,
  state,
  paths,
  tools: machine,
  // a package built before the manual shipped with it has none to point at
  ...(existsSync(join(DOCS, "adapters.md")) ? { docsDir: DOCS } : {}),
  // read as a message goes out, long after boot has built the watch below
  behind: (): boolean => self.get()?.restart === true,
  agents,
  managed: managed.policy,
  readiness,
  attachments,
  bridgeScript: () => bridge.get(),
  shotScript: () => bridge.shot(),
  pageErrors: (id) => pageErrors.ambient(id),
  // asked only when a turn is sent, after the service below exists
  turnStarting: (id): Promise<void> => worktrees.turnStarted(id),
  archived: (repoId): ArchivedWorktree[] => worktrees.archived(repoId),
  chatFile: (id) => worktrees.chatFile(id),
  handoffSays: (id, listId) => handoff.says(id, listId),
  pressGranted: (id, input) => presses.grant(id, input),
  agentPage: (id) => views.path(id),
  atRest: (id) => handoff.atRest(id),
  standing: (id): Promise<WorkStanding | null> => worktrees.standing(id),
  tier: (id) => worktrees.tierStanding(id),
  remote: () => setting.get(),
  gate: previewGate,
  // asked only once the policy exists: the first view comes from a socket, after boot
  shown: (id): boolean => idle.isShown(id),
  // asked only when a start is, after the service below exists
  mainLeads: (repoId): boolean => worktrees.spare.current(repoId) === null,
  mcp,
});
const drafts = new DraftStore({
  file: paths.draftsFile,
  attachmentsFile: paths.draftAttachmentsFile,
  hub,
  uploads,
});
// the setup, check and commit runs as every row carries them: one book for the three services
// that write it
const runs = new RunService({
  state,
  hub,
  // the policy is made further down, once what it wakes exists; a run asks long after
  memory: { short: () => idle.short(), eased: () => idle.eased() },
});
// typed, since the two services name each other
const exec = new ExecService({ state, runtime, moving: (id): Promise<void> | undefined => worktrees.movingOf(id) });
// what a worktree built to pass the check, kept for the next one; it publishes on the hub's
// checkPassed and restores from inside the service's setup
const cache = new ArtifactCache({ paths, state, hub });
const watches = new WatchmanWatches({ root: paths.worktreesDir });
const fix = new FixService({ state, hub, runtime });
// who is subscribed to which worktree, kept where the tree-state owner can ask; the socket layer
// fills it in
const interest = new Interest();
const worktrees = new WorktreeService({
  state,
  hub,
  runtime,
  paths,
  agents,
  drafts,
  cache,
  watch: (id, command, run) => exec.watch(id, command, run),
  command: (id, command, opts) => exec.exec(id, command, undefined, opts),
  runs,
  fix,
  pageErrors: (id) => pageErrors.ambient(id),
  interested: (id) => interest.isSubscribed(id),
  // idle and the landing service are built below; a closure is read per call, so the order does
  // not matter
  shown: (id) => idle.isShown(id),
  message: (wt): Promise<string | undefined> => landing.message(wt.id),
  messageWriting: (id): boolean => landing.writing(id),
  watches,
});
// a subscriber arriving is when a worktree's panel tier and its watcher start; the last leaving
// is when the watcher stops
interest.onFirst((id) => worktrees.tree.watch(id));
interest.onLast((id) => worktrees.tree.unwatch(id));
// a worktree whose changes touch a proc it reaches on main takes that proc over
new BackendShare({
  state,
  hub,
  runtime,
  own: (id, names, files) => worktrees.ownProcs(id, names, { by: "edit", files }),
});
// a terminal command is run again when the files under it change
new TerminalRerun({ state, hub, runtime });
// a plan's pieces across worktrees, here and in other open projects, made through the service's
// own create
const handoff = new HandoffService({
  state,
  hub,
  runtime,
  attachments,
  create: (repoId, prompt, opts) => worktrees.create(repoId, prompt, opts),
  prompted: (id) => worktrees.markPrompted(id),
  counts: (id) => worktrees.tree.counts(id),
  reader: makePiecesReader(runtime, agents, state),
  archivedTitle: (id) => worktrees.archivedTitle(id),
  // read per call, like the closures above: the registry is made further down
  project: {
    plan: (opts) => repos.planNew(opts),
    make: (opts) => repos.create({ ...opts, mode: "create", forPiece: true }),
    unmake: (id) => repos.unmake(id),
  },
});
tools.add(handoff);
// which worktrees of the project exist and what each was about, for a question asked by topic
tools.add(
  new WorktreeLookup({ state, transcriptsDir: paths.transcriptsDir, archived: (repoId) => worktrees.archived(repoId) }),
);
// a shared proc taken over ahead of the edit that would flip it, so the server is up when it lands
tools.add(new OwnTool({ state, own: (id, names) => worktrees.ownProcs(id, names, { by: "agent" }) }));
// the turn of a worktree made from a chat's piece, stopped from that chat; its row rings, since
// nobody looking at it asked
tools.add(new StopTool({ state, agentFor: (id) => runtime.agentFor(id) }));
// one run command of a worktree's own restarted when its own reload cannot pick a change up
tools.add(new RestartTool({ state, runtime, unpark: (id) => worktrees.startPreview(id) }));
// before the server: its agentStatus listener has to run ahead of the one that broadcasts the rows
const turns = new TurnService({
  state,
  hub,
  transcript: (id) => runtime.agentFor(id)?.transcript() ?? [],
  hold: (id, tag) => runtime.hold(id, tag),
  release: (id, tag) => runtime.release(id, tag),
});
const files = new FileService(state, runtime, (id) => worktrees.readable(id));
const design = new DesignService((id) => worktrees.readable(id));
const routes = new RouteService({ state, hub, readable: (id) => worktrees.readable(id) });
// after the turn service: its verdict follows the turnSettled the turn service emits
const landing = new LandingService({
  state,
  hub,
  worktrees,
  runs,
  transcript: (id) => runtime.agentFor(id)?.transcript() ?? [],
  check: (id, command, opts) => exec.exec(id, command, CHECK_TOOL, opts),
  judge: makeLander(runtime, agents, state),
  recap: makeAnswerRecapper(runtime, agents, state),
});
const refs = new RefSearch({ state });
const chats = new ChatSearch({
  state,
  live: (id) => runtime.agentFor(id)?.transcript(),
  transcriptPath: (id) => transcriptPathFor(paths.transcriptsDir, id),
  archivedChats: (repoId) => worktrees.archivedChats(repoId),
});
const prs = new PrService({
  state,
  hub,
  worktrees,
  view: viewPr,
  find: findPr,
  remoteHead,
  reaches,
  comments: readPrComments,
  login: ghLogin,
  // read on the timer's ticks, long after boot has built the exit watch below
  looking: () => idleExit.anyone(),
});
// toyon opened on its own checkout: what landing there leaves behind for the process serving it
const self = new SelfWatch(SOURCE_ROOT);
await self.start();
// the policy comes after; a land cannot arrive before boot, so the closure never runs early
const afterLand = new AfterLand({ state, hub, self, settled: () => idle.settled() });
const repos = new RepoRegistry({ state, hub, runtime, worktrees, afterLand, self, drafts, machine });
// A deploy is given its GitHub access as a token (cloud/entrypoint.sh). A sign-in there would
// keep a second one in plain text where agents read, and shadow the deploy's in git's config.
const github = new GithubService({ hub, binDir, offered: !cloud.enabled });
fireAndForget("github", github.upgrade(), "gh upgrade");
// the door for a path from outside the shell. The rest of the daemon's home (transcripts, the log,
// themes) opens as any file; what it holds in memory and writes out whole does not, since an edit
// on disk would be lost to its next save, and the credentials it holds are nobody's to edit.
const refusedPaths = [
  paths.stateFile,
  paths.draftsFile,
  paths.draftAttachmentsFile,
  paths.remoteFile,
  paths.pidFile,
  paths.tokenFile,
  paths.gitCredentialsFile,
];
const opens = new OpenService({
  state,
  hub,
  register: (path) => repos.register(path),
  found: () => worktrees.discovered(),
  refused: refusedPaths,
});
// the door for a message from outside the shell: `toyon send` in a terminal
const outside = new OutsideSend({
  state,
  register: (path) => repos.register(path),
  worktrees: {
    create: (repoId, prompt, opts) => worktrees.create(repoId, prompt, opts),
    adopt: (id, createdBy, message) => worktrees.adopt(id, createdBy, message),
    send: (id, msg) => worktrees.send(id, msg),
    discovered: () => worktrees.discovered(),
    invalidateDiscovered: () => worktrees.invalidateDiscovered(),
  },
  tell: (opened) => opens.tell(opened),
});
// rendered pages on an origin of their own: the tickets, and the listener that answers them
const frameTickets = new FrameTickets({
  worktreeRoot: (id) => worktrees.readable(id)?.path ?? null,
  grantPath: (id) => opens.granted(id),
  refused: refusedPaths,
});
const frameListener = new FrameListener({
  handler: frameHandler({
    tickets: frameTickets,
    shells: () => ({ own: [...origins.own(), ...state.trustedOrigins], learned: bridge.learnedOrigins() }),
  }),
  remote: () => setting.get(),
});
await frameListener.follow();
hub.on("remoteChanged", () => fireAndForget("frames", frameListener.follow(), "move the frame listener"));
// which worktrees run: the ones being looked at, plus what a turn or a command holds; the rest
// sleep on the clock, or sooner when the OS says memory is short
const idle = new IdlePolicy({
  runtime,
  state,
  hub,
  wake: (id) => repos.touch(id),
  warmSpare: (repoId) => repos.warm(repoId),
  unshown: () => runtime.unshown(),
});
/** how long an agent's picture waits for commands it woke to answer: a dev server's cold start */
const SHOT_WAKE_MS = 20_000;
// a picture of a worktree's preview for its agent, drawn by a tab that has Toyon open
const views = new Views();
const shots = new ShotTool({
  hub,
  known: (id) => state.worktree(id) !== undefined,
  uploads,
  still: (id) => runtime.stillOf(id),
  views,
  errors: pageErrors,
  // A turn that starts on a row nobody is looking at leaves its commands asleep, and a tab puts
  // no page up for commands that are not running: the agent's look is what brings them up.
  wake: async (id) => {
    const procs = runtime.get(id)?.procs;
    // up, or with nothing to run: the tab says which
    if (!procs?.asleep) return null;
    try {
      await runtime.wake(id);
    } catch (e) {
      return `This worktree's commands are asleep and could not be started: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (await runtime.awaitPreview(id, SHOT_WAKE_MS)) return null;
    const short = idle.short();
    return `This worktree's commands were asleep and have not come up${short ? `: ${short}` : " yet"}. Take the picture again in a moment.`;
  },
});
tools.add(shots);
// a page of the preview offered to the person, as a row they press
tools.add(new ShowTool({ known: (id) => state.worktree(id) !== undefined }));
// a press on the agent's page of that preview, made by the page in the tab that holds it. A
// machine whose policy turns it off never lists the tool, so no agent there is told it exists.
const presses = new PressTool({
  hub,
  standing: (id) => {
    const wt = state.worktree(id);
    const repo = wt && state.repo(wt.repoId);
    if (!wt || !repo) return null;
    const pointed = repo.needsSetup ? {} : resolveRun(configFor(wt, repo), wt, repo.tier ?? {}).pointed;
    return { mode: wt.mode, remotes: pointedAt(pointed, wt.sources) };
  },
  turning: (id) => runtime.busy(id),
  shots,
  views,
  errors: pageErrors,
  input: (id) => runtime.inputOf(id),
  still: (id) => runtime.stillOf(id),
});
if (managed.policy.press) tools.add(presses);
// worktrees that finished with nothing to keep go into the archive on their own, after a while
const sweep = new ArchiveSweep({
  state,
  viewed: (id) => idle.isViewed(id),
  busy: (id) => runtime.busy(id),
  drafts,
  worktrees,
  afterMs: archiveAfterFrom(process.env.TOYON_ARCHIVE_AFTER_MS),
});
const themes = new ThemeStore({ get: () => state.theme, set: (p) => state.setTheme(p) }, paths.themesDir);
themes.load();
const restarter = new Restarter({
  hub,
  state,
  runtime,
  refusal: async () => {
    const can = restartable();
    if (!can.ok) return can.reason;
    const runs = await replacementRuns();
    return runs.ok ? null : runs.reason;
  },
  // a beat later: shutdown closes the server before its first await, and the answer to whoever
  // asked (the 202 to a page, the broadcast that a restart is under way) has to leave first
  go: () => {
    setTimeout(() => fireAndForget("daemon", shutdown("restart", { respawn: true }), "restart"), 100);
  },
});
// the cloud image is replaced by a redeploy and never installed over, and a daemon run as one of
// toyon's own procs restarts from its tab, so neither has an install to compare or update
const installedPackage = cloud.enabled || process.env.TOYON_WORKTREE !== undefined ? null : PACKAGE_JSON;
const method = installMethod(installedPackage);
const update = new UpdateService({
  hub,
  state,
  running: pkg.version,
  method,
  onPath: () => (method === "npx" ? installOnPath() : "none"),
  // the daemon inherits the CLI's environment, and npx sets this when it was given a registry
  npxRegistry: process.env.npm_config_registry ?? null,
  restarter,
  installed: async () => (installedPackage ? readVersion(installedPackage) : null),
  // the Mac app replaces itself; every other install goes through npm
  source: method === "app" ? appSource(pkg.version, process.env.TOYON_APP_UNSIGNED !== "1") : npmSource(method),
  run: runInstall,
  busy: () => runtime.anyBusy(),
  // for whoever runs the machine: a company that vets what installs turns this off for everyone,
  // by policy or by the environment variable
  managedBy: !managed.policy.updates ? "policy" : process.env.TOYON_UPDATES === "off" ? "env" : null,
});
// the daemon's own stop: a window quit from the Dock leaves no terminal to stop it from, so once
// nothing has been connected or working for the window it goes on its own, and the next open
// starts one again. Never on a machine reached remotely or a deployed one, where it is the point,
// and never for a daemon someone ran in a terminal, which is theirs to stop.
const attached = process.stdin.isTTY === true || process.stdout.isTTY === true;
const stopAfter = () =>
  stopAfterFrom(process.env.TOYON_STOP_AFTER_MS, { remote: setting.get() !== null, terminal: attached });
const idleExit = new IdleExit({
  hub,
  busy: () =>
    runtime.anyBusy() ||
    repos.pending.length > 0 ||
    afterLand.anyBusy() ||
    update.get()?.installing === true ||
    update.globalInstall()?.state === "installing",
  // a beat later, for the same reason as a restart: the log line has to leave first
  exit: () => {
    setTimeout(() => fireAndForget("daemon", shutdown("idle"), "idle stop"), 100);
  },
  afterMs: stopAfter,
});

// a machine that idle-sleeps stops the turn under way and the daemon a phone is answering from
const keepAwake = new KeepAwake({
  hub,
  demand: () => runtime.demand(),
  assert: idleSleepAssertion(process.env.TOYON_KEEP_AWAKE),
  bridge: idleSleepBridge(process.env.TOYON_KEEP_AWAKE),
  carried: process.env[CARRIED_ENV] === "1",
  mode: () => state.keepAwake,
  answerable: () => setting.get() !== null,
});

// landings recorded before they kept their subjects read them now, before a client can ask: a
// one-time wait on the first boot after the upgrade, a scan that reads no git on every boot after
await worktrees.fillLandMarks();
// projects recorded before they kept the send of what left them take it from their archives, the
// same way, so the switcher does not list a project tidied before the upgrade last
worktrees.fillSentStamps();

const {
  server,
  branded,
  stop: stopServer,
} = startServer({
  port,
  token,
  shellDist: SHELL_DIST,
  changelog: CHANGELOG,
  version: pkg.version,
  noteShellOrigin: (origin) => bridge.learnShellOrigin(origin),
  onTrusted: () => refreshShellOrigins(),
  grants,
  remote: () => setting.get(),
  remoteSwitch,
  tailnet,
  session: loginSession,
  origins,
  knocks,
  onLetIn: (origin) => {
    // A knock from a page this machine served is a phone that opened the address: it holds the
    // token now, which is what the bar's offer of the address was for. A knock from a page this
    // machine did not serve is a shell elsewhere (another machine's desk, or the app installed
    // from it): its origin is answered across origins from here on, and the bar still owes the
    // person's phone the address.
    if (origin === null) state.noteLetIn();
    else {
      state.trustOrigin(origin);
      if (state.trustedOrigins.includes(origin)) refreshShellOrigins();
    }
  },
  managed,
  frames: {
    mint: (source) => frameTickets.mint(source),
    handler: frameListener.handler,
    origin: (kind) => frameOriginFor(kind, setting.get(), frameListener.origin()),
    reason: () => frameListener.reason(),
  },
  services: {
    state,
    hub,
    repos,
    worktrees,
    interest,
    turns,
    files,
    opens,
    outside,
    design,
    routes,
    runtime,
    idle,
    idleExit,
    keepAwake,
    exec,
    runs,
    refs,
    chats,
    drafts,
    prs,
    github,
    landing,
    fix,
    pageErrors,
    shots,
    presses,
    handoff,
    mcp,
    themes,
    agents,
    readiness,
    attachments,
    self,
    afterLand,
    restarter,
    update,
    folderDialog: folderDialog(),
  },
});
// the port as bound, which is the option's unless the environment picked 0 for a free one
mcpPort = server.port ?? port;

// every origin the shell can be loaded from: the injected bridge accepts commands from, and
// reports to, these only. A shell on another machine let in here frames this machine's previews
// too, so its origin is on the list from the moment it is in; a handshake alone never widens it
// (learnShellOrigin). The name turning on or off changes the list, as does a let-in.
function refreshShellOrigins() {
  bridge.setShellOrigins([...origins.own(), ...state.trustedOrigins]);
}
refreshShellOrigins();
hub.on("remoteChanged", () => {
  refreshShellOrigins();
  // what Tailscale is ready for may read differently with the name on
  fireAndForget("remote", tailnet.refresh(), "ask Tailscale");
});
// the first readiness is asked for now, not on the first hello; the `tailscale` frame carries it
// to a shell that connected before it landed
fireAndForget("remote", tailnet.start(), "ask Tailscale");

// after the bind, so a second daemon that lost the port never overwrites the first one's pid
writeFileSync(paths.pidFile, `${process.pid}\n`);

const stopLagSampler = startLagSampler();

// the open-file limit, once: Bun exposes no getrlimit, and the shell that started this daemon
// is the one whose limit it inherited. A low one is said here and by doctor, since the daemon
// cannot raise it for itself.
fireAndForget(
  "daemon",
  run("sh", ["-c", "ulimit -n"], homedir()).then((r) => {
    const n = Number.parseInt(r.out, 10);
    if (!r.ok || !Number.isFinite(n)) return;
    limits.fdLimit = n;
    if (n < FD_LIMIT_LOW) log.warn("daemon", fdLimitLine(n));
  }),
  "open-file limit",
);

// before anything spawns: what the last daemon left running goes first, so the memory and the
// ports it held are free for the first wake
await runtime.reclaimOrphans();
await repos.boot();
// after boot, which archives what went while the daemon was down: a box is kept while its worktree
// or its archive is
drafts.prune((id) => !!state.worktree(id) || worktrees.hasArchived(id));
// and an upload is kept while a box that survived names it: no message is waiting on one this early
uploads.sweep(drafts.uploadIds());
// what was being looked at before the restart comes back on its own
idle.boot();
// what the last daemon left running is still on the rows, detached, until it ends; before the
// verdicts, whose checks start again from the top
runs.boot();
// a verdict the last daemon went down in the middle of runs again
landing.boot();
// after the repos are known, so the cache of one that was removed goes with it
fireAndForget("cache", cache.sweep(), "cache sweep");
// the watches earlier daemons left on worktrees that are gone: watchman holds a file tree for each
fireAndForget("watchman", watches.sweep(), "watchman sweep");
// the adapters are fetched, not shipped: at boot the one new work starts on, so the first prompt
// waits on one download, and after a version bump every one already here. One already on disk
// installs without a change event, so the check is asked here as well.
fireAndForget(
  "agents",
  agents.installMissing(agents.defaultId(state.defaultAgent)).then(() => readiness.checkMissing()),
  "agent adapter install",
);

// register a repo passed on the command line (used by the CLI)
const repoArg = process.argv[2];
if (repoArg) {
  try {
    await repos.register(repoArg);
  } catch (e) {
    log.error("daemon", `could not register ${repoArg}`, e);
  }
}

// One line to act on: the address, or behind an edge the name. The fallback address, what the
// token grants and whether this run stops on its own are `toyon doctor`'s to say. The token itself
// is never printed: this goes to a log file that gets attached to bug reports, and the CLI that
// started this daemon prints the signed-in link to the terminal on its own.
{
  const r = setting.get();
  if (r?.front === "edge") {
    console.log(`Toyon daemon on https://${r.host}/, ${previewsLine(r)}; token read from ${paths.tokenFile}`);
  } else {
    console.log(
      `Toyon daemon on http://toyon.localhost${branded ? "" : `:${port}`}/; token read from ${paths.tokenFile}`,
    );
    if (r) console.log(`         remote: https://${r.host}/, ${previewsLine(r)}`);
  }
}
// the policy in effect, one line per file that exists, so a boot log answers "why is X off"
for (const src of managed.sources) {
  if (src.state === "absent") continue;
  const what =
    src.state === "applied"
      ? describeManaged(managed.policy).join(", ") || "nothing turned off"
      : `${src.problem}; everything it governs is off`;
  console.log(`         policy: ${src.path}: ${what}`);
}

// Wait for the dev servers to exit (SIGTERM, then SIGKILL after each one's grace) before leaving,
// so the detached process groups don't outlive the daemon and squat their ports. Bounded: a stuck
// exit can't hold the terminal hostage. The bound follows the slowest command still running: one
// that set a `stopTimeout` is saving state on its way out, and leaving before it has finished
// costs exactly what the key was set to protect.
const SHUTDOWN_MS = 5000;
let shuttingDown = false;
async function shutdown(signal: string, opts: { respawn?: boolean } = {}) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info("daemon", `${signal}: stopping dev servers`);
  idleExit.stop();
  loginSession.stop();
  // a Mac whose display is dark and whose only hold was ours sleeps in the seconds before the
  // replacement is up, so a restart hands the hold over rather than letting go
  const heldAwake = keepAwake.stop({ handoff: opts.respawn === true });
  tailnet.stop();
  // before the sockets close: what the tabs show now is what the next daemon brings back
  idle.shutdown();
  // before the agents close: a verdict mid-question stays pending for the next daemon
  landing.stop();
  runs.stopWatching();
  repos.stopWatchers();
  prs.stop();
  // a gh left waiting on its code would outlive the daemon and sign in with nobody to tell git
  github.cancel();
  sweep.stop();
  worktrees.tree.stop();
  stopLagSampler();
  stopServer();
  // the visits still waiting on their coalesced write; a clean stop should not lose them
  routes.flush();
  drafts.flush();
  // read before the stop, which takes every runtime off the books at once
  const slowest = runtime.slowestStop();
  const waitMs = Math.max(SHUTDOWN_MS, (slowest?.ms ?? 0) + 1000);
  if (slowest && waitMs > SHUTDOWN_MS) {
    log.info("daemon", `${slowest.name} in ${slowest.id} has ${describeDuration(slowest.ms)} to stop; waiting for it`);
  }
  const deadline = new Promise<void>((resolve) => setTimeout(resolve, waitMs));
  // the `!` commands too: each runs in a group of its own, which the daemon's exit would not reach
  await Promise.race([Promise.all([runtime.shutdown(), exec.stopAll()]), deadline]);
  // whatever is still alive at the deadline is what the next daemon has to reclaim
  state.flushGroups();
  // a crash leaves the file behind on purpose: `toyon stop` checks the pid is alive before trusting it
  rmSync(paths.pidFile, { force: true });
  if (opts.respawn) {
    // last, and after a beat: the replacement binds this port and does not retry, so it must not
    // be racing a listener that is still on its way down
    await Bun.sleep(250);
    log.info("daemon", "starting the replacement");
    try {
      respawn(paths.logFile, carryEnv(process.env, heldAwake));
    } catch (e) {
      // the listener is closed and the pid file gone, so a process that stayed here would be a
      // daemon nobody can reach and `toyon` would not know to start another
      log.error("daemon", "the replacement did not start; run `toyon` to start it again", e);
      process.exit(1);
    }
  }
  process.exit(0);
}
process.on("SIGINT", () => fireAndForget("daemon", shutdown("SIGINT"), "shutdown"));
process.on("SIGTERM", () => fireAndForget("daemon", shutdown("SIGTERM"), "shutdown"));

// The login session ending under a running daemon stops it, whatever it is doing and wherever it
// is reached from. A turn under way can no longer reach its agent's sign-in or sign what it
// commits, and nobody at any front can mend that; a daemon that is down is something every front
// already explains and starts again from the live session (the Mac app, `toyon`, the not-running
// page), where one that is up and broken is explained by none. The cost is the dev servers a
// phone was still looking at, which come back with the next login at this Mac. Last, since the
// stop reads everything above.
loginSession.watch(() => {
  log.warn(
    "daemon",
    "the login session this daemon was started in has ended, so nothing it runs can look up the account, read the Keychain or sign a commit; stopping. The next open starts it again",
  );
  // a beat later, as for a restart: the /health answer that found it has to leave first
  setTimeout(() => fireAndForget("daemon", shutdown("login session ended"), "session stop"), 100);
});
