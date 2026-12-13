// Repos: registration, config confirmation, default-branch watchers, and boot (bring every
// persisted repo and worktree back up).

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  baseIsRemote,
  type ConfigFileKind,
  canArchive,
  configSibling,
  isLocalConfigFile,
  landPolicy,
  type PendingRepo,
  type RepoInfo,
  runFrom,
  type ToyonConfig,
  type WorktreeInfo,
} from "@toyon/shared";
import { UserError } from "../core/errors.ts";
import type { Hub } from "../core/hub.ts";
import { fireAndForget, log } from "../core/log.ts";
import type { Machine } from "../core/machine.ts";
import { defaultGitIdentity, type Person, personReader } from "../core/person.ts";
import type { SelfWatch } from "../core/self.ts";
import type { StateStore } from "../core/state.ts";
import type { DraftStore } from "../drafts/store.ts";
import { resolveBase } from "../git/base.ts";
import { excludeFromGit, unexcludeFromGit } from "../git/exclude.ts";
import { defaultBranch, git, isGitRepo, repoRoot } from "../git/exec.ts";
import { githubRepoUrl } from "../git/forge.ts";
import { isTracked, statusFiles, treeEmpty } from "../git/status.ts";
import { allocateProxyPort, releasePort, reservePort } from "../runtime/ports.ts";
import type { RuntimeRegistry } from "../runtime/registry.ts";
import { resolveRun, spawnsOf } from "../runtime/run.ts";
import { shortId } from "../worktrees/naming.ts";
import type { WorktreeService } from "../worktrees/service.ts";
import type { AfterLand } from "./afterLand.ts";
import { expandTilde } from "./browse.ts";
import { configFor, configTarget, configText, detectConfig, detectServices, readConfigFile, tierOf } from "./config.ts";
import {
  type CreateOpts,
  cloneInto,
  createRepoDir,
  type GitIdentity,
  hasGitIdentity,
  initRepoInPlace,
  isInside,
  type Plan,
  planInPlace,
  planProject,
  readGitIdentity,
  setGitIdentity,
  unmakeProject,
} from "./create.ts";
import { watchConfigFile, watchDefaultBranch, watchWorktreeDir } from "./watcher.ts";

/** What `origin` says of a repo: whether `pr` has anywhere to push, and the repo's page on GitHub
 * when that is where it points. Read once at register and boot, since remotes rarely change. */
export async function readOrigin(repo: RepoInfo): Promise<void> {
  const origin = await git(repo.path, "remote", "get-url", "origin");
  repo.remote = origin.ok;
  const page = origin.ok ? githubRepoUrl(origin.out) : null;
  if (page) repo.github = page;
  else delete repo.github;
}

export interface RepoRegistryDeps {
  state: StateStore;
  hub: Hub;
  runtime: RuntimeRegistry;
  worktrees: WorktreeService;
  /** the repo's own catch-up commands, started when its default branch moves */
  afterLand: AfterLand;
  /** whether that branch moving left the running daemon behind (core/self.ts) */
  self: SelfWatch;
  /** the unsent text in composer boxes: a forgotten project takes its main's with it */
  drafts?: Pick<DraftStore, "drop">;
  /** what the machine has to run a project with (core/machine.ts); absent in tests, where a
   * guess is npm's as it is on any machine that has npm */
  machine?: Pick<Machine, "has">;
  /** who the daemon runs as (core/person.ts): the name and address a project made here is
   * labelled with when git has none */
  person?: () => Promise<Person>;
}

/** git's progress redraws many times a second; the pane only has to look alive */
const IMPORT_TICK_MS = 250;
/** enough scrollback to see what git is doing, not a transcript */
const IMPORT_LINES = 40;

export class RepoRegistry {
  private watchers = new Map<string, () => void>();
  private imports = new Map<string, { pending: PendingRepo; abort: AbortController }>();
  /** repos whose worktrees have been started this daemon run; the rest are cold */
  private warmed = new Set<string>();
  /** whether git can commit without asking, for hello. Kept, since hello goes out on every page
   * load; a create reads it again, being the one thing in here that changes it. */
  private identity: Promise<boolean> | null = null;
  private person: () => Promise<Person>;

  /** the runner a guess falls back to with no lockfile to go by: bun only where npm is missing
   * and bun is not, which is a Mac running on what the Mac app carries */
  private fallbackRunner(): "npm" | "bun" {
    const m = this.d.machine;
    return m && !m.has("npm") && m.has("bun") ? "bun" : "npm";
  }

  constructor(private d: RepoRegistryDeps) {
    this.person = d.person ?? personReader();
    // A scaffold lands during a turn, and the repo it landed in was registered while empty, so
    // the guess it carries is stale. turn-end is already an edge, and it fires before the status
    // flips to idle, so the fresh guess reaches the shell before the frame that ends the busy state.
    // A settings file does not wait for it: the call that wrote one has ended by its tool-end, and
    // the turn that scaffolded the project can then look at its own preview.
    d.hub.on("agent", (worktreeId, _seq, event) => {
      if (event.type === "turn-end") this.redetect(worktreeId);
      else if (event.type === "tool-end") this.takeSettings(worktreeId);
    });
  }

  /** Recover the persisted state, reserve every port, and watch every repo. Nothing runs yet: a
   * daemon that starts a dev server for every worktree of every registered repo the moment it
   * comes up is fifteen vite processes on a laptop whose owner wanted one. A worktree starts when
   * something looks at it (`touch`), and a repo's spare comes up once the first one has (`warm`). */
  async boot(): Promise<void> {
    const { state } = this.d;
    // a worktree whose directory or project went while the daemon was down leaves the way a remove
    // would have taken it, rather than leaving its transcript behind with nothing pointing at it
    const gone = state.worktrees.filter((wt) => !existsSync(wt.path) || !state.repos.some((r) => r.id === wt.repoId));
    for (const wt of gone) await this.d.worktrees.forgetGone(wt);
    // the settings may have been edited or moved while the daemon was down, and so may the remotes
    for (const repo of state.repos) {
      this.placeConfig(repo);
      this.applyConfigFile(repo, false);
      // a record from before the field, or a tree that moved while the daemon was down
      if (!repo.needsSetup) this.settleTier(repo, repo.path);
      await readOrigin(repo);
      await this.settleBase(repo);
    }
    this.tierOnce();
    for (const wt of state.worktrees) reservePort(wt.proxyPort);
    state.save();
    for (const repo of state.repos) {
      this.startWatcher(repo);
      this.d.worktrees.spare.adopt(repo.id);
    }
    const cold = state.worktrees.filter((w) => w.kind !== "spare").length;
    if (cold > 0) log.info("daemon", `${cold} worktrees across ${state.repos.length} repos start when opened`);
  }

  /** The repo is in use: its spare is made, or brought back up, once per daemon run. The other
   * worktrees are left alone; each starts when it is looked at. */
  warm(repoId: string): void {
    if (this.warmed.has(repoId) || !this.d.state.repo(repoId)) return;
    this.warmed.add(repoId);
    this.d.worktrees.spare.warm(repoId);
  }

  /** a worktree is being looked at, or needed: it comes up if cold or asleep. Silent for an id
   * with no record (a found worktree, an archived one): there is nothing to run there. */
  touch(worktreeId: string): void {
    if (!this.d.state.worktree(worktreeId)) return;
    fireAndForget(worktreeId, this.d.runtime.wake(worktreeId), "start on open");
  }

  /** Make a project and open it. The containment check lives here rather than in `create.ts`
   * because it is the only part that needs daemon state: see `refuseIfManaged`. */
  async create(opts: CreateOpts & { identity?: Partial<GitIdentity>; forPiece?: true }): Promise<RepoInfo> {
    const inPlace = opts.mode === "init";
    const { dir } = inPlace ? planInPlace(opts) : planProject(opts);
    this.refuseIfManaged(dir);
    try {
      // after the plan, so a refused name or place writes nothing to the person's git config
      if (opts.identity) await setGitIdentity(opts.identity);
      // what was typed is in the config by now, so the account's own fills only what was left blank
      const fallback = defaultGitIdentity(await this.person());
      const path = await (inPlace ? initRepoInPlace(opts, fallback) : createRepoDir(opts, fallback));
      return await this.register(path, inPlace ? "git" : "folder", opts.forPiece);
    } finally {
      this.identity = null;
    }
  }

  /** The folder a new project would be, with nothing made: every refusal `create` would give for
   * the same name and place, in the same words. For a project that is proposed before it is made.
   * Not whether git has a name and email to commit with: that is only knowable inside the
   * repository, so it is `create`'s to find. */
  async planNew(opts: { parent: string; name: string }): Promise<string> {
    const { dir } = planProject(opts);
    this.refuseIfManaged(dir);
    return dir;
  }

  gitIdentity(): Promise<boolean> {
    this.identity ??= hasGitIdentity(homedir());
    return this.identity;
  }

  /** The name and email git holds outside any project, which are the ones the shell's panel
   * changes. Read each time: a terminal changes them too, and the panel is opened to see them. */
  heldIdentity(): Promise<GitIdentity> {
    return readGitIdentity(homedir());
  }

  /** the name the first-run page greets, when the account has one */
  async personName(): Promise<string | null> {
    return (await this.person()).name;
  }

  /** A name and email set from the shell with no project being made, for every later change.
   * Every open shell hears of it, since each one decides from this whether to greet. */
  async setIdentity(identity: GitIdentity): Promise<void> {
    await setGitIdentity(identity);
    this.identity = null;
    this.d.hub.emit("gitIdentityChanged");
  }

  /** Take back a project made here, for the way back from its first-run screen to the new-project
   * page. Only one still exactly as it was made: every sign of use is read again from disk and git
   * rather than trusted from a record, since what a wrong answer here deletes is the person's work. */
  async unmake(repoId: string): Promise<void> {
    const repo = this.d.state.requireRepo(repoId);
    const { made } = repo;
    if (!made) throw new UserError(`${repo.name} was opened, not made here, so Toyon will not remove it`);
    const used = await this.usedSign(repo);
    if (used) throw new UserError(`${used}, so it can't be renamed or moved from here`);
    await this.forget(repoId);
    await unmakeProject(repo.path, made);
  }

  /** the first sign that a project has been used since it was made, as the words that say so */
  private async usedSign(repo: RepoInfo): Promise<string | null> {
    const mine = this.d.state.worktrees.filter((w) => w.repoId === repo.id);
    const main = mine.find((w) => w.kind === "main");
    if (!main || mine.length > 1) return `${repo.name} has worktrees now`;
    // a worktree that was archived left its work on a ref here, and no record above to say so
    if ((await git(repo.path, "for-each-ref", "--count=1", "refs/toyon/archive/")).out) {
      return `${repo.name} has archived work`;
    }
    if (!repo.needsSetup) return `${repo.name} is set up now`;
    if (main.promptedAt || main.lastTurn) return `${repo.name} has a chat now`;
    // an adapter writes its settings here on its first spawn, which is excluded from git's view
    if (existsSync(join(repo.path, ".claude"))) return `an agent has already run in ${repo.name}`;
    if ((await statusFiles(repo.path)).length > 0 || !(await treeEmpty(repo.path))) {
      return `${repo.name} has files in it now`;
    }
    if ((await git(repo.path, "rev-list", "--count", "HEAD")).out !== "1") return `${repo.name} has commits now`;
    return null;
  }

  /** A project nested inside a repo or worktree toyon already manages is the thing to prevent, and
   * only these records can answer that. A blanket `isGitRepo(parent)` would be wrong: a home
   * directory that is itself a dotfiles repo is an ordinary setup, and making a project under it
   * is fine. The other way round is refused too: an init in place of a folder that holds managed
   * projects (`~/Projects` itself) would commit every one of them into a repo of its own. */
  private refuseIfManaged(dir: string): void {
    const records = [...this.d.state.repos, ...this.d.state.worktrees];
    if (records.some((r) => isInside(dir, r.path))) {
      throw new UserError(`${dir} is inside a project Toyon already manages`);
    }
    if (records.some((r) => isInside(r.path, dir))) {
      throw new UserError(`${dir} holds projects Toyon already manages`);
    }
  }

  /** clones in flight, oldest first */
  get pending(): PendingRepo[] {
    return [...this.imports.values()].map((i) => i.pending).sort((a, b) => a.startedAt - b.startedAt);
  }

  /**
   * Start a clone and hand back the record for it. Unlike every other way a project arrives, this
   * one takes long enough that the person needs to see it happening, so it becomes a thing the
   * daemon holds rather than a promise the calling socket waits on: every tab sees it, a reload
   * does not lose it, and it can be stopped.
   */
  startImport(opts: { parent: string; name: string; url: string; branch?: string }): PendingRepo {
    // validated before anything is announced, so a bad name or a typo'd parent is still a plain
    // error on the socket that asked rather than a pending row that fails a moment later
    const plan = planProject(opts);
    this.refuseIfManaged(plan.dir);
    if (this.pending.some((p) => p.name === opts.name && p.parent === plan.parent)) {
      throw new UserError(`${opts.name} is already being cloned`);
    }
    const pending: PendingRepo = {
      id: shortId(),
      name: opts.name.trim(),
      parent: plan.parent,
      url: opts.url,
      ...(opts.branch ? { branch: opts.branch } : {}),
      startedAt: Date.now(),
      lines: [],
    };
    const abort = new AbortController();
    this.imports.set(pending.id, { pending, abort });
    this.d.hub.emit("pendingChanged");
    fireAndForget(pending.id, this.runImport(pending, plan, abort.signal), "clone");
    return pending;
  }

  /** stop a clone that is still running, or dismiss one that failed */
  cancelImport(id: string): void {
    const entry = this.imports.get(id);
    if (!entry) throw new UserError("that import is already finished");
    entry.abort.abort(); // kills git; cloneInto then removes the half-made directory
    this.imports.delete(id);
    this.d.hub.emit("pendingChanged");
  }

  private async runImport(pending: PendingRepo, plan: Plan, signal: AbortSignal): Promise<void> {
    let last = 0;
    const tick = (force: boolean) => {
      if (!force && Date.now() - last < IMPORT_TICK_MS) return;
      last = Date.now();
      this.d.hub.emit("pendingChanged");
    };
    try {
      await cloneInto(plan, pending.name, pending.url, {
        branch: pending.branch,
        signal,
        onLine: (line) => {
          pending.lines.push(line);
          if (pending.lines.length > IMPORT_LINES) pending.lines.shift();
          tick(false);
        },
      });
      if (signal.aborted) return; // cancelImport already dropped it and cloneInto cleaned up
      this.imports.delete(pending.id);
      this.d.hub.emit("pendingChanged");
      await this.register(plan.dir);
    } catch (e) {
      if (signal.aborted) return;
      // the record stays, carrying the reason: a passing line would be gone before someone who walked away
      // from a long clone came back to it. `cancel-import` is how they dismiss it.
      pending.error = e instanceof Error ? e.message : String(e);
      tick(true);
    }
  }

  async register(rawPath: string, made?: RepoInfo["made"], forPiece?: true): Promise<RepoInfo> {
    // typed into the project picker: "~/x" is how people write paths, and a shell never expanded it
    const path = expandTilde(rawPath);
    if (!existsSync(path)) throw new UserError(`${path} does not exist`);
    if (!(await isGitRepo(path))) throw new UserError(`${path} is not a git repository`);
    const root = await repoRoot(path);
    const existing = this.d.state.repos.find((r) => r.path === root);
    if (existing) {
      // `toyon` in a repo you already opened: this is the project you are about to look at
      this.warm(existing.id);
      return existing;
    }

    const detected = detectConfig(root, this.fallbackRunner());
    const repo: RepoInfo = {
      id: shortId(),
      path: root,
      name: basename(root),
      defaultBranch: await defaultBranch(root),
      config: detected.config,
      configFile: configTarget(root, !!made),
      needsSetup: detected.needsSetup,
      guess: detected.from,
      assumed: detected.assumed,
      services: detectServices(root),
      tier: tierOf(detected.config, root),
      ...(made ? { made } : {}),
      ...(forPiece ? { forPiece } : {}),
    };
    await readOrigin(repo);
    await this.settleBase(repo);
    this.d.state.addRepo(repo);

    // the repo's own checkout is the "main" pseudo-worktree
    const main: WorktreeInfo = {
      id: shortId(),
      repoId: repo.id,
      path: root,
      branch: repo.defaultBranch,
      kind: "main",
      proxyPort: await allocateProxyPort(),
      // titled by repo so multi-repo lists don't show identical "main" rows
      title: repo.name,
      createdAt: Date.now(),
      // known before the first frame goes out: a project made from the picker opens greenfield
      empty: (await statusFiles(root)).length === 0 && (await treeEmpty(root)),
    };
    this.d.state.addWorktree(main);
    this.warmed.add(repo.id);
    // main's procs do not start here: the spare is the trunk's running copy, and main runs only
    // while it is the row new work starts from (see RuntimeRegistry.start), which a look at it
    // brings up. The record and its port stay, since the setup pane and a first run need them.
    this.startWatcher(repo);
    fireAndForget(repo.id, this.d.worktrees.spare.ensure(repo.id), "spare warm-up");
    this.d.hub.emit("reposChanged");
    this.d.hub.emit("worktreesChanged");
    return repo;
  }

  /** drop a repo from the daemon: its main runtime and spare stop, their records go, the checkout
   * stays untouched. Task worktrees are the person's work in progress, so they are archived first,
   * chats and work kept, and the archive lists them again when the project is opened again. */
  async forget(repoId: string): Promise<void> {
    this.d.state.requireRepo(repoId);
    const mine = this.d.state.worktrees.filter((w) => w.repoId === repoId);
    this.stopWatcher(repoId);
    for (const wt of mine.filter((w) => canArchive(w))) await this.d.worktrees.archiveWorktree(wt.id);
    for (const wt of mine.filter((w) => w.kind === "spare")) await this.d.worktrees.discardWorktree(wt.id);
    for (const wt of mine.filter((w) => w.kind === "main")) {
      await this.d.runtime.stop(wt.id);
      this.d.state.removeWorktree(wt.id);
      // main's chat has nowhere to come back to: opening the project again makes a new main
      this.d.worktrees.deleteChat(wt.id);
      releasePort(wt.proxyPort);
      this.d.drafts?.drop(wt.id);
    }
    this.d.state.removeRepo(repoId);
    this.d.hub.emit("reposChanged");
    this.d.hub.emit("worktreesChanged");
  }

  async confirmConfig(repoId: string, config: ToyonConfig, kind: ConfigFileKind) {
    const repo = this.d.state.requireRepo(repoId);
    const current = readConfigFile(repo.path);
    // settings in two places is the person's to settle; a save that picked one would hide it
    if (current && !current.ok && current.conflict) throw new UserError(current.reason);
    // the pane's answer to committed or kept local, in the place the settings already are. A save
    // that keeps the file a save already goes to changes nothing else: a local file beside a
    // shared one stays the difference, whoever wrote the shared one. A choice that moves the
    // settings takes the file it left with it, so "kept local" leaves nothing for git to list and
    // "committed" leaves no override beside the file everyone gets; the one file never taken is a
    // shared one the team has committed, which is theirs to keep and ours to differ from.
    const was = configTarget(repo.path, !!repo.made);
    const rel = configSibling(was, kind);
    const moved = rel !== was && existsSync(join(repo.path, was));
    if (moved && !(kind === "local" && (await isTracked(repo.path, was)))) {
      try {
        rmSync(join(repo.path, was));
      } catch (e) {
        log.warn(repoId, `could not remove ${was}`, e);
      }
      if (isLocalConfigFile(was)) await unexcludeFromGit(repo.path, was);
    }
    // before the write, so no status pass in between lists one person's file as a change
    if (isLocalConfigFile(rel)) await excludeFromGit(repo.path, rel);
    const file = join(repo.path, rel);
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, configText(repo.path, rel, config));
    } catch (e) {
      log.warn(repoId, `could not write ${rel}`, e);
    }
    this.placeConfig(repo);
    // what the files say now, so the watcher's reload of this same write finds nothing new
    const back = readConfigFile(repo.path);
    repo.config = back?.ok ? back.config : config;
    repo.needsSetup = false;
    repo.guess = undefined;
    repo.assumed = undefined;
    this.settleTier(repo, repo.path);
    this.d.state.save();
    fireAndForget(repoId, this.refreshBase(repo), "base refresh");
    // (re)start procs for this repo's worktrees — spares included, or a spare warmed under the old
    // config would be handed to the next task with stale procs; agents stay. Every worktree, cold
    // ones too: the person is sitting in front of this repo's setup pane. Main only when it is
    // running, since it runs only as the lead and the spare below takes over from it.
    this.warmed.add(repoId);
    // main first: what the others borrow from it is then the earliest to answer again
    const rows = this.d.state.worktrees.filter(
      (w) => w.repoId === repoId && (w.kind !== "main" || this.d.runtime.get(w.id)?.procs),
    );
    rows.sort((a, b) => Number(b.kind === "main") - Number(a.kind === "main"));
    for (const wt of rows) {
      fireAndForget(
        wt.id,
        this.d.runtime.stopProcs(wt.id).then(() => this.d.runtime.start(wt, repo)),
        "runtime restart",
      );
    }
    fireAndForget(repoId, this.d.worktrees.spare.ensure(repoId), "spare warm-up");
    this.d.hub.emit("reposChanged");
    this.d.hub.emit("worktreesChanged");
  }

  /** A settings file changed on disk (an editor, the agent, a checkout): take it as the config.
   * Profiles are file-only, so without this a JSON edit would be invisible until the repo was
   * re-registered. A broken file keeps the last good config and says so in the main worktree's log. */
  reloadConfig(repoId: string) {
    const repo = this.d.state.requireRepo(repoId);
    const moved = this.placeConfig(repo);
    if (!this.applyConfigFile(repo, true)) {
      if (moved) {
        this.d.state.save();
        this.d.hub.emit("reposChanged");
      }
      return;
    }
    // only what is running comes back under the new file, and only where the file reaches it: a
    // worktree on a file of its own runs on; a cold worktree stays cold and reads the file when
    // it is opened
    for (const wt of this.d.state.worktrees.filter((w) => w.repoId === repoId && this.d.runtime.runChanged(w, repo))) {
      fireAndForget(
        wt.id,
        this.d.runtime.stopProcs(wt.id).then(() => this.d.runtime.start(wt, repo)),
        "runtime restart",
      );
    }
    if (this.warmed.has(repoId)) fireAndForget(repoId, this.d.worktrees.spare.ensure(repoId), "spare warm-up");
    // the route may have moved with the file, and the base with it
    fireAndForget(repoId, this.refreshBase(repo), "base refresh");
    this.d.hub.emit("reposChanged");
    this.d.hub.emit("worktreesChanged");
  }

  /** the base written on the record from the route and main's upstream as they are now; true
   * when it moved. Quiet: the callers say what follows. */
  private async settleBase(repo: RepoInfo): Promise<boolean> {
    const base = await resolveBase(repo.path, repo.defaultBranch, landPolicy(repo.config).land);
    const next = base === repo.defaultBranch ? undefined : base;
    if (repo.base === next) return false;
    if (next) repo.base = next;
    else delete repo.base;
    return true;
  }

  /** The base resolved again, after the route or main's upstream may have changed, and when it
   * moved, everything measured against it moves with it in one frame: every row's counts, the
   * spare (reset onto the new base), and the shell's word for it. The one writer of `base`. */
  async refreshBase(repo: RepoInfo): Promise<void> {
    const moved = await this.settleBase(repo);
    // main moved: a folder a command names may be there now, and the tier with it
    const tiered = !repo.needsSetup && this.settleTier(repo, repo.path);
    if (!moved && !tiered) return;
    this.d.state.save();
    if (!moved) {
      this.d.hub.emit("reposChanged");
      this.d.hub.emit("worktreesChanged");
      return;
    }
    this.d.worktrees.invalidateCounts();
    this.d.hub.emit("reposChanged");
    this.d.hub.emit("repoTick", repo.id);
    fireAndForget(repo.id, this.d.worktrees.spare.refresh(repo.id), "spare refresh");
  }

  /** An unconfirmed repo takes a settings file its agent wrote once the call that wrote it has
   * ended: main's like any hand-written one, else the one in the worktree the agent runs in. The
   * file is the agent saying what runs, and it is told to write it last, so it does not wait for
   * the turn to end the way the guess does. One that will not read yet is mid-edit and changes
   * nothing. A command that comes up before the scaffold can run it crashes, and a proc that
   * crashed under a turn is restarted when the turn ends. Never a confirmed repo: its file is the
   * config, and only the watchers replace it. True when a file was taken. */
  private takeSettings(worktreeId: string): boolean {
    const wt = this.d.state.worktree(worktreeId);
    const repo = wt && this.d.state.repo(wt.repoId);
    if (!wt || !repo?.needsSetup) return false;
    if (readConfigFile(repo.path)?.ok) {
      this.reloadConfig(repo.id);
      return true;
    }
    return wt.path !== repo.path && this.adoptConfig(repo, wt);
  }

  /** An unconfirmed repo re-reads its guess after every agent turn: the agent may have scaffolded
   * something detection recognises, in which case the setup pane comes back prefilled. A settings
   * file comes first, for one that no call's end saw: a background command wrote it, or it came
   * with the branch and the turn called no tool. Never a confirmed repo. The guess is never
   * confirmed here either; the person does that. It waits for the turn to end because a scaffold
   * is half written before then, and a guess read from half of one is wrong. Detection is a few
   * existsSync calls on the worktree the turn ran in, which is where the scaffold is. */
  private redetect(worktreeId: string) {
    if (this.takeSettings(worktreeId)) return;
    const wt = this.d.state.worktree(worktreeId);
    const repo = wt && this.d.state.repo(wt.repoId);
    if (!wt || !repo?.needsSetup) return;
    const detected = detectConfig(wt.path, this.fallbackRunner());
    const services = detectServices(wt.path);
    const same =
      JSON.stringify(detected.config) === JSON.stringify(repo.config) &&
      detected.from === repo.guess &&
      detected.assumed === repo.assumed &&
      JSON.stringify(services) === JSON.stringify(repo.services);
    if (same) return;
    // a front end scaffolded beside the build file ends the assumption, and the setup pane comes back
    repo.config = detected.config;
    repo.guess = detected.from;
    repo.assumed = detected.assumed;
    repo.services = services;
    this.settleTier(repo, wt.path);
    this.d.state.save();
    this.d.hub.emit("reposChanged");
  }

  /** Before sharing was the default (0.23), a copy ran every proc the file did not mark the
   * trunk's itself, against state of its own: a database its setup made, a port its page knows.
   * Borrowing main's now would hide that state, and a later flip's setup would collide with what
   * is already there. So, once, every copy from before keeps running what it ran: the procs the
   * tier now shares and the file did not mark `from: "trunk"` become its own, as if pressed for,
   * and every proc it spawns counts as prepared. */
  private tierOnce(): void {
    const { state } = this.d;
    if (state.tiered) return;
    for (const wt of state.worktrees) {
      if (wt.kind === "main" || wt.kind === "spare") continue;
      const repo = state.repo(wt.repoId);
      if (!repo || repo.needsSetup) continue;
      for (const name of Object.keys(repo.tier ?? {})) {
        if (runFrom(repo.config.run[name] ?? "") === "trunk" || wt.sources?.[name]?.at) continue;
        wt.sources = { ...wt.sources, [name]: { ...wt.sources?.[name], at: { by: "hand" } } };
      }
      for (const name of spawnsOf(resolveRun(configFor(wt, repo), wt, repo.tier ?? {}))) {
        wt.sources = { ...wt.sources, [name]: { ...wt.sources?.[name], prepared: true } };
      }
    }
    state.markTiered();
  }

  /** The shared tier as the settings and the tree now decide it, read against `root`: main's tree,
   * or the worktree a scaffold is in. A name that went unshared to shared is given to every live
   * copy already running it, so nothing a copy runs is yanked onto main's by a folder that landed.
   * True when the tier changed. */
  private settleTier(repo: RepoInfo, root: string): boolean {
    const before = repo.tier ?? {};
    const after = tierOf(repo.config, root);
    repo.tier = after;
    if (JSON.stringify(before) === JSON.stringify(after)) return false;
    const fresh = Object.keys(after).filter((n) => before[n] === undefined);
    if (fresh.length > 0) {
      for (const wt of this.d.state.worktrees) {
        if (wt.repoId !== repo.id || wt.kind === "main") continue;
        for (const name of fresh) {
          if (this.d.runtime.runs(wt.id, name)) {
            wt.sources = { ...wt.sources, [name]: { ...wt.sources?.[name], at: { by: "hand" } } };
          }
        }
      }
    }
    return true;
  }

  /** A new project's first turn runs in a worktree, so the settings file it writes is there and
   * not on main until the worktree lands. It is the repo's config from now, or the worktree that
   * was just scaffolded would have no preview until it had landed. Only that worktree restarts:
   * main and any other worktree have none of the scaffold its commands run, and a cold one reads
   * the config when it is opened. The main watcher keeps it, since a file that is not there
   * changes nothing, and landing brings the same file. True when a valid file was taken.
   *
   * The worktree was made before the file was, so its birth ran the setup of a guess or of
   * nothing, and the file's `setup` and its commands' own have never run in it: they run here,
   * ahead of the start, the way a worktree made under the file would have run them. Once for the
   * copy, since the file is taken once: the project is confirmed in the same save, and no later
   * turn end comes back here. */
  private adoptConfig(repo: RepoInfo, wt: WorktreeInfo): boolean {
    const file = readConfigFile(wt.path);
    if (!file?.ok) return false;
    repo.config = file.config;
    repo.needsSetup = false;
    repo.guess = undefined;
    repo.assumed = undefined;
    this.settleTier(repo, wt.path);
    this.d.state.save();
    fireAndForget(wt.id, this.d.worktrees.setupAndStart(wt, repo, repo.path, { restart: true }), "setup + start");
    fireAndForget(repo.id, this.refreshBase(repo), "base refresh");
    this.d.hub.emit("reposChanged");
    this.d.hub.emit("worktreesChanged");
    return true;
  }

  /** Which file a save writes, read again from disk: a file moved between the root and .toyon/, or
   * a local one written by hand or by the agent, changes it. A local file is kept out of git
   * whoever wrote it. True when the answer changed. */
  private placeConfig(repo: RepoInfo): boolean {
    const rel = configTarget(repo.path, !!repo.made);
    if (isLocalConfigFile(rel) && existsSync(join(repo.path, rel))) {
      fireAndForget(repo.id, excludeFromGit(repo.path, rel), "exclude local settings");
    }
    if (repo.configFile === rel) return false;
    repo.configFile = rel;
    return true;
  }

  /** read the files into the repo record; true when the config actually changed */
  private applyConfigFile(repo: RepoInfo, announce: boolean): boolean {
    const file = readConfigFile(repo.path);
    if (!file) return false; // deleted or never written: keep what we have
    if (!file.ok) {
      log.warn(repo.id, file.reason);
      if (announce) this.tellMain(repo, `${file.reason}; keeping the previous config`);
      return false;
    }
    // before the sameness check: a misspelt key changes nothing, which is exactly when it needs saying
    if (file.ignored) {
      const line = `ignoring ${file.ignored.join(", ")}, which Toyon does not know`;
      log.warn(repo.id, line);
      if (announce) this.tellMain(repo, line);
    }
    const same = !repo.needsSetup && JSON.stringify(repo.config) === JSON.stringify(file.config);
    if (same) return false;
    repo.config = file.config;
    repo.needsSetup = false;
    repo.guess = undefined;
    repo.assumed = undefined;
    this.settleTier(repo, repo.path);
    this.d.state.save();
    return true;
  }

  /** a line in the main worktree's log pane, where a person editing the settings is looking */
  private tellMain(repo: RepoInfo, line: string) {
    const main = this.d.state.worktrees.find((w) => w.repoId === repo.id && w.kind === "main");
    if (main) this.d.hub.emit("log", main.id, "config", line);
  }

  private async checkSelf(repo: RepoInfo): Promise<void> {
    if (await this.d.self.check(repo)) this.d.hub.emit("selfChanged");
  }

  private startWatcher(repo: RepoInfo) {
    if (this.watchers.has(repo.id)) return;
    const stopRef = watchDefaultBranch(repo.path, repo.defaultBranch, (which) => {
      if (which === "upstream") {
        // origin's main moved, or the upstream appeared with a first fetch: the base may have
        // moved with it, and where the base is origin's main every row counts against it now.
        // Under a local base only the trunk's own note changes. Never afterLand: nothing arrived
        // in the checkout.
        fireAndForget(repo.id, this.upstreamMoved(repo), "upstream moved");
        return;
      }
      this.d.worktrees.invalidateCounts();
      this.d.hub.emit("repoTick", repo.id);
      fireAndForget(repo.id, this.d.worktrees.spare.refresh(repo.id), "spare refresh");
      // work arrived on the branch: say whether the daemon serving this very page is one of the
      // things now out of date, then catch the main checkout up to it. Both read the repo as it is
      // now, so this covers a pull and a land from another window as well as a land from here.
      // The check goes first because the build reports itself onto the self state, and a build
      // that starts before the state exists reports into nothing: the shell would offer a rebuild
      // through the whole of a rebuild already running.
      fireAndForget(
        repo.id,
        this.checkSelf(repo).then(() => this.d.afterLand.run(repo.id)),
        "self check",
      );
    });
    const stopCfg = watchConfigFile(repo.path, () => this.reloadConfig(repo.id));
    // someone added or removed a worktree outside toyon: what git knows and what we last read
    // have diverged, and the rail's discovered section is what goes stale
    const stopWt = watchWorktreeDir(repo.path, () => {
      this.d.worktrees.invalidateDiscovered();
      this.d.hub.emit("worktreesChanged");
    });
    this.watchers.set(repo.id, () => {
      stopRef();
      stopCfg();
      stopWt();
    });
  }

  private async upstreamMoved(repo: RepoInfo): Promise<void> {
    if (await this.settleBase(repo)) {
      this.d.state.save();
      this.d.hub.emit("reposChanged");
    }
    this.d.worktrees.invalidateCounts();
    if (!baseIsRemote(repo)) {
      this.d.hub.emit("worktreesChanged");
      return;
    }
    this.d.hub.emit("repoTick", repo.id);
    fireAndForget(repo.id, this.d.worktrees.spare.refresh(repo.id), "spare refresh");
  }

  private stopWatcher(repoId: string) {
    this.watchers.get(repoId)?.();
    this.watchers.delete(repoId);
  }

  stopWatchers() {
    for (const stop of this.watchers.values()) stop();
    this.watchers.clear();
  }
}
