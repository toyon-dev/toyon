// Toyon keeping itself current the way a site does: nobody is asked. Each question is asked again
// rather than remembered: what is installed (an install replaces the package's files under a
// daemon that keeps running the code it started with), what the registry has, and whether the
// machine is idle enough to restart now.
//
// Idle means no agent working, queued or holding a command, and none for a couple of minutes, so a
// restart never lands between one message and the next. Open tabs are no reason to wait: they
// reload onto the new version by themselves. The install runs right before the restart, since it
// replaces the page files those tabs load their code from.
//
// Only the registry npm is set up for is ever asked or installed from. TOYON_UPDATES=off, or the
// managed policy, turns all of it off for the machine.
//
// A copy started with npx is the one that cannot do any of this: npx runs what it was handed and
// leaves no `toyon` behind. It is offered the global install instead, through the same install.
//
// Where a newer Toyon comes from, and what puts it in place, is the source's (`UpdateSource`): npm
// for an npm or bun install, GitHub's releases for the Mac app. A source that cannot put a version
// in place itself says why (`blocked`), and the daemon then only restarts onto what it finds on
// disk: an npx copy never changes under it, and the Mac app is replaced by the app itself.

import {
  type GlobalInstall,
  globalInstallCommand,
  type InstallMethod,
  newer,
  type UpdateCheck,
  type UpdateState,
} from "@toyon/shared";
import { UserError } from "../core/errors.ts";
import type { Hub } from "../core/hub.ts";
import { fireAndForget, log } from "../core/log.ts";
import type { Restarter } from "../core/restarter.ts";
import type { StateStore } from "../core/state.ts";

const REFRESH_EVERY_MS = 60_000;
const CHECK_EVERY_MS = 6 * 60 * 60_000;
/** the first check waits out a boot, when the machine is busiest bringing worktrees back */
const FIRST_CHECK_MS = 2 * 60_000;
/** how long nothing has to have been busy before a restart: long enough that the gap between a
 * reply and the next message is not mistaken for idle */
const SETTLED_MS = 2 * 60_000;
/** how long a version whose install failed is left alone */
const RETRY_AFTER_MS = 24 * 60 * 60_000;
/** how long a version found on disk, installed by someone in a terminal, has to have read the same
 * before it counts: npm writes package.json first and the bun binary last, in a postinstall, so
 * the version is readable seconds before the install is whole */
const INSTALL_SETTLE_MS = 60_000;

/** Where a newer Toyon comes from for one kind of install, and what puts it in place. */
export interface UpdateSource {
  /** what updates come from, as npm's config or a URL names it, without asking it for anything */
  name: () => Promise<string>;
  /** the newest version it has, null when it has none or does not answer, and which source that was */
  latest: () => Promise<{ version: string | null; registry: string }>;
  /** why this install cannot put `version` in place itself, as the sentence a person reads; null
   * where it can */
  blocked: (version: string) => string | null;
  /** what a person types to install `version` by hand; null where there is nothing to type */
  command: (version: string) => string | null;
  /** put `version` in place: whether it worked, and the last line worth reading */
  install: (version: string) => Promise<{ ok: boolean; line: string }>;
  /** what a person types to restart the daemon by hand; null where there is no command to type */
  restart: string | null;
}

export interface UpdateDeps {
  hub: Hub;
  state: Pick<StateStore, "updateFailed" | "setUpdateFailed" | "globalInstallAnswered" | "answerGlobalInstall">;
  /** the version this process started as */
  running: string;
  method: InstallMethod;
  /** the install a bare `toyon` reaches: an npx start beside a global install has nothing to
   * offer. Asked again each tick while the offer stands, since the install the failed line says
   * to run by hand is done in a terminal and answers the offer the same as a press. */
  onPath: () => InstallMethod;
  /** the registry npx was given, for the global install: the machine's own may not list this version */
  npxRegistry: string | null;
  /** never check, never install, and who said so: the managed policy file, or TOYON_UPDATES=off */
  managedBy: "policy" | "env" | null;
  /** the version installed on disk; null when it cannot be read, or there is no install to read */
  installed: () => Promise<string | null>;
  source: UpdateSource;
  /** run a command to its end, for the npx start's global install: whether it worked, and the
   * last line worth reading */
  run: (command: string[]) => Promise<{ ok: boolean; line: string }>;
  restarter: Pick<Restarter, "request" | "waitingOn" | "working">;
  /** a turn, a queued prompt or a command anywhere */
  busy: () => boolean;
  /** the clock, for tests */
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => void;
  setTimeout?: (fn: () => void, ms: number) => void;
}

/** what `toyon doctor` reads about updates */
export interface UpdateStatus {
  managedBy: "policy" | "env" | null;
  /** the registry updates come from; null where nothing updates, or before the first check */
  registry: string | null;
  /** the registry the last check could not get toyon from */
  unreachable: string | null;
  latest: string | null;
}

export class UpdateService {
  /** the version on disk, when it is not the one running */
  private installed: string | null = null;
  /** the registry's newest, when it is newer than the one running */
  private latest: string | null = null;
  private unreachable: string | null = null;
  /** the registry npm is set up for, once anything has asked */
  private registryName: string | null = null;
  /** the one ask of npm for it, shared by every caller that arrives before it answers */
  private registryAsk: Promise<string> | null = null;
  /** the version last read off disk that is not yet counted, and when it was first read */
  private seen: string | null = null;
  private seenAt = 0;
  private installing = false;
  private failed: UpdateState["failed"] = null;
  /** an update is going: it installs and restarts once no chat is replying */
  private wanted = false;
  /** the last moment anything was busy. Boot counts, so nothing restarts in a daemon's first minutes. */
  private busyAt: number;
  /** what tabs were last told; they start from hello */
  private announced: string;
  /** an npx start's offer of a global install; null where there is none */
  private global: GlobalInstall | null;
  private readonly now: () => number;

  constructor(private d: UpdateDeps) {
    this.now = d.now ?? Date.now;
    this.busyAt = this.now();
    this.announced = JSON.stringify(this.get());
    this.global =
      d.method === "npx" && d.onPath() === "none" && !d.managedBy && !d.state.globalInstallAnswered
        ? { state: "offered" }
        : null;
    const every =
      d.setInterval ??
      ((fn, ms) => {
        // unref'd: a check pending must not keep a shutdown, or a test, waiting
        setInterval(fn, ms).unref?.();
      });
    const later =
      d.setTimeout ??
      ((fn, ms) => {
        setTimeout(fn, ms).unref?.();
      });
    every(() => fireAndForget("update", this.tick(), "update tick"), REFRESH_EVERY_MS);
    every(() => fireAndForget("update", this.check(), "update check"), CHECK_EVERY_MS);
    later(() => fireAndForget("update", this.check(), "update check"), FIRST_CHECK_MS);
    // a turn starting or ending is activity either way, like a command taken or let go
    d.hub.on("agentStatus", () => {
      this.busyAt = this.now();
      if (this.wanted) fireAndForget("update", this.proceed(), "update");
    });
    d.hub.on("holdsChanged", () => {
      this.busyAt = this.now();
    });
    // asked now, not at the first page: every page's hello wants the name, a cold npm takes half
    // a second or more to say it, and a boot is when that half second costs nobody anything
    fireAndForget("update", this.registry(), "npm registry");
  }

  /** once a minute: what is installed, and whether now is the moment */
  async tick(): Promise<void> {
    await this.refresh();
    await this.auto();
    this.refreshGlobal();
  }

  /** a global install done in a terminal, while the offer or its failure stood: the offer is
   * answered as if pressed, and the line says it is done */
  private refreshGlobal(): void {
    if (this.global === null || this.global.state === "installing" || this.global.state === "installed") return;
    if (this.d.onPath() === "none") return;
    this.d.state.answerGlobalInstall();
    this.setGlobal({ state: "installed" });
  }

  /** What is on disk. A version that appeared there without this daemon installing it counts once
   * it has read the same for a minute, since the install that wrote it may still be running;
   * `settled` is for the install this daemon ran itself and waited out. */
  async refresh(settled = false): Promise<void> {
    const v = await this.d.installed();
    // a read that fails is an install part-way through, not the update going away
    if (v === null) return;
    if (!settled && v !== this.d.running) {
      if (v !== this.seen) {
        this.seen = v;
        this.seenAt = this.now();
        return;
      }
      if (this.now() - this.seenAt < INSTALL_SETTLE_MS) return;
    }
    this.installed = v === this.d.running ? null : v;
    this.announce();
  }

  /** the registry updates come from, for the settings card; asked of npm once. The promise is
   * what is kept, not only its answer, so two first pages on a cold daemon share one spawn. */
  async registry(): Promise<string | null> {
    if (this.d.method === "none" || this.d.managedBy) return null;
    if (this.registryName !== null) return this.registryName;
    this.registryAsk ??= this.d.source.name();
    try {
      this.registryName = await this.registryAsk;
    } catch (e) {
      // the ask failed, not the answer: the next page asks again instead of inheriting the throw
      this.registryAsk = null;
      throw e;
    }
    return this.registryName;
  }

  /** Ask the registry. Nothing is asked when updates are off for the machine, or where this install
   * cannot update. */
  async check(): Promise<void> {
    if (this.d.method === "none" || this.d.managedBy) return;
    await this.ask();
  }

  private async ask(): Promise<UpdateCheck> {
    const answer = await this.d.source.latest();
    this.registryName = answer.registry;
    if (answer.version === null) {
      this.unreachable = answer.registry;
      return { registry: answer.registry, latest: null };
    }
    this.unreachable = null;
    this.latest = newer(answer.version, this.d.running) ? answer.version : null;
    this.announce();
    await this.auto();
    return { registry: answer.registry, latest: answer.version };
  }

  /** A press on the failed chip: try again now, without waiting for the machine to settle. */
  async updateNow(): Promise<void> {
    this.refuseManaged();
    const target = this.target();
    if (target === null) {
      // a newer one is out and this install cannot fetch it: say what does, not that all is well
      const blocked = this.latest === null ? null : this.d.source.blocked(this.latest);
      throw new UserError(blocked ?? "Toyon is up to date");
    }
    this.failed = null;
    this.wanted = true;
    await this.proceed();
  }

  /** A press on the version chip while nothing is out: ask the registry now. A newer version
   * starts installing without waiting for the machine to settle, since the person asking is at the
   * machine and one press should not need a second; a chat mid-reply is still waited out. The
   * answer goes back to whoever asked either way, since a check that finds nothing announces
   * nothing and the press would otherwise land in silence. It names the registry, because a
   * company mirror can lag the public one by releases and "newest" then means newest it lists. A
   * checkout is answered too, without the answer becoming an update: it has nothing to install,
   * and what is out is still worth knowing. */
  async checkNow(): Promise<UpdateCheck> {
    this.refuseManaged();
    if (this.d.method === "none") {
      const answer = await this.d.source.latest();
      return { registry: answer.registry, latest: answer.version };
    }
    const answer = await this.ask();
    const target = this.target();
    if (target !== null && !this.wanted) {
      this.failed = null;
      this.wanted = true;
      // not awaited: the answer leaves before the install, which the chip then follows in `update`
      fireAndForget("update", this.proceed(), "update");
    }
    return answer;
  }

  /** how this Toyon was installed, for hello: the settings card reads it under the version */
  install(): InstallMethod {
    return this.d.method;
  }

  globalInstall(): GlobalInstall | null {
    return this.global;
  }

  /** The offer pressed: install the version running, so the global copy is this one. The daemon
   * keeps running out of npx's cache until `toyon restart` from the new install moves it, which
   * the installed line says. Answered in `globalInstallChanged`; a failure keeps the offer, with
   * npm's line and the command by hand. */
  async installGlobal(): Promise<void> {
    this.refuseManaged();
    if (this.global === null || this.global.state === "installing" || this.global.state === "installed") return;
    const command = globalInstallCommand(this.d.running, this.d.npxRegistry);
    this.setGlobal({ state: "installing" });
    log.info("update", `installing globally: ${command.join(" ")}`);
    const r = await this.d.run(command);
    if (!r.ok) {
      log.warn("update", `installing globally failed: ${r.line}`);
      this.setGlobal({ state: "failed", line: r.line, command: command.join(" ") });
      return;
    }
    this.d.state.answerGlobalInstall();
    this.setGlobal({ state: "installed" });
  }

  /** the offer turned down, or its "installed" line closed: not made again on this machine */
  dismissGlobal(): void {
    // nothing offered (another install, or an older tab's press) is nothing to remember
    if (this.global === null || this.global.state === "installing") return;
    if (!this.d.state.globalInstallAnswered) this.d.state.answerGlobalInstall();
    this.setGlobal(null);
  }

  private setGlobal(next: GlobalInstall | null): void {
    this.global = next;
    this.d.hub.emit("globalInstallChanged");
  }

  get(): UpdateState | null {
    const restarting =
      this.d.restarter.waitingOn() ?? (this.wanted && !this.installing ? this.d.restarter.working() : null);
    if (
      this.installed === null &&
      this.latest === null &&
      !this.installing &&
      this.failed === null &&
      restarting === null
    ) {
      return null;
    }
    return {
      running: this.d.running,
      latest: this.latest,
      installed: this.installed,
      method: this.d.method,
      installing: this.installing,
      failed: this.failed,
      blocked: this.latest === null ? null : this.d.source.blocked(this.latest),
      restarting,
    };
  }

  status(): UpdateStatus {
    return {
      managedBy: this.d.managedBy,
      registry: this.d.method === "none" || this.d.managedBy ? null : this.registryName,
      unreachable: this.unreachable,
      latest: this.latest,
    };
  }

  /** a press where updates are off for the machine: the toast names who turned them off */
  private refuseManaged(): void {
    if (this.d.managedBy === "policy") throw new UserError("Updates are turned off by your organization's policy");
    if (this.d.managedBy === "env") throw new UserError("Updates are turned off for this machine (TOYON_UPDATES=off)");
  }

  private async auto(): Promise<void> {
    if (this.wanted || this.installing || this.d.managedBy) return;
    const target = this.target();
    if (target === null) return;
    const failed = this.d.state.updateFailed;
    if (failed?.version === target && this.now() - failed.at < RETRY_AFTER_MS) return;
    if (this.d.busy()) {
      this.busyAt = this.now();
      return;
    }
    if (this.now() - this.busyAt < SETTLED_MS) return;
    log.info("update", `nothing is busy: updating to ${target}`);
    this.wanted = true;
    await this.proceed();
  }

  /** What an update goes to: the source's newest when it is past what is installed and this
   * install can put it in place, else what is installed. Where the newest cannot be fetched from
   * here, the version already on disk is still worth restarting onto: the Mac app replaces itself
   * with one release while a later one is already out, and a daemon that waited for that later
   * one would run old code over new files until it arrived. */
  private target(): string | null {
    const ahead = this.latest !== null && (this.installed === null || newer(this.latest, this.installed));
    if (this.latest !== null && ahead && this.d.source.blocked(this.latest) === null) return this.latest;
    return this.installed;
  }

  private needsInstall(): boolean {
    const target = this.target();
    return target !== null && target !== this.installed;
  }

  /** install when there is something to install, then restart; waits while a chat is replying */
  private async proceed(): Promise<void> {
    if (!this.wanted || this.installing) return;
    if (this.d.restarter.working().length > 0) {
      this.announce();
      return;
    }
    const target = this.target();
    if (target !== null && this.needsInstall()) {
      const command = this.d.source.command(target);
      this.installing = true;
      this.announce();
      log.info("update", `installing ${target}${command ? `: ${command}` : ""}`);
      const r = await this.d.source.install(target);
      this.installing = false;
      if (!r.ok) {
        this.wanted = false;
        this.failed = { version: target, line: r.line, command };
        this.d.state.setUpdateFailed({ version: target, at: this.now() });
        log.warn("update", `installing ${target} failed: ${r.line}`);
        this.announce();
        return;
      }
      await this.refresh(true);
    }
    this.wanted = false;
    const refused = await this.d.restarter.request();
    if (refused) {
      this.failed = { version: target ?? this.d.running, line: refused, command: this.d.source.restart };
      log.warn("update", `restart refused: ${refused}`);
    }
    this.announce();
  }

  /** tell the tabs, when what they would be told has changed */
  private announce(): void {
    const key = JSON.stringify(this.get());
    if (key === this.announced) return;
    this.announced = key;
    this.d.hub.emit("updateChanged");
  }
}
