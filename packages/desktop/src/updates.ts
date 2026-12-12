// The Mac app keeping itself current. The app replaces its own bundle, which only the app can
// do, and the daemon is a separate process that outlives it: so the app fetches a newer version
// by itself, puts it in place when that interrupts nobody, and then asks the daemon, running the
// old code from files that are now the new ones, to restart.
//
// What the daemon knows is read from its /health: whether updates are turned off for the machine,
// whether a chat is replying, which version it runs, and what the version row last found out.
// Nothing here talks to the release host directly; that is the updater's (electron/updater.ts).

import { newer } from "@toyon/shared";

/** the release tooling, as much of it as this needs */
export interface UpdaterPort {
  /** the newer version the release host has, or null when the one running is the newest */
  check: () => Promise<string | null>;
  /** fetch what the last check found: it is verified as the same developer's before it is kept */
  download: () => Promise<void>;
  /** quit, replace the app with what was fetched, and open the new one */
  install: () => void;
}

/** what the daemon says, as the app reads it */
export interface DaemonView {
  /** a chat is replying, or an install is under way */
  busy: boolean;
  /** the version the daemon is running */
  version: string | null;
  /** it is this app's own daemon, started from its bundle, and not one from npm */
  own: boolean;
  /** updates are turned off for the machine, by policy or by TOYON_UPDATES=off */
  managed: boolean;
  /** a newer version the daemon's own check found, when it has */
  latest: string | null;
}

/** an install that was started: what was running and what it was going to. Kept on disk, since
 * the install ends this process. */
export interface Pending {
  from: string;
  to: string;
  at: number;
}

export interface UpdatesDeps {
  /** the version of the app that is running */
  version: string;
  /** null for a build with no Developer ID: the tooling takes a newer copy only from the
   * developer who signed the one running, so such a build stays as it is */
  updater: UpdaterPort | null;
  /** the daemon's view, or null when it does not answer */
  daemon: () => Promise<DaemonView | null>;
  /** somebody is at the window: taking it away now would interrupt them */
  attended: () => boolean;
  /** ask the daemon to restart, which it does once no chat is replying */
  restartDaemon: () => Promise<void>;
  pending: { read: () => Pending | null; write: (p: Pending | null) => void };
  now: () => number;
  log: (line: string) => void;
  /** whether a version is fetched and waiting changed: the menu offers the restart while one is */
  changed: () => void;
}

/** how long after the app starts before the first check: a launch is when the machine is busiest */
const FIRST_CHECK_MS = 2 * 60_000;
const CHECK_EVERY_MS = 6 * 60 * 60_000;
/** how long a version whose install did not take is left alone, so the app cannot quit and
 * reopen in a loop over a release that will not install */
const RETRY_AFTER_MS = 24 * 60 * 60_000;

export const UNSIGNED = "This build is not signed, so it does not update itself.";

export class AppUpdates {
  /** the version fetched and waiting to be put in place */
  private staged: string | null = null;
  private working = false;
  private lastCheck: number | null = null;
  /** the daemon's newer version last acted on, so one find is fetched once and not every tick */
  private toldOf: string | null = null;
  /** the person asked for the restart: it goes ahead as soon as no chat is replying */
  private wanted = false;
  private lastError: string | null = null;
  private readonly startedAt: number;

  constructor(private readonly d: UpdatesDeps) {
    this.startedAt = d.now();
  }

  /** the version waiting to be installed, for the menu */
  ready(): string | null {
    return this.staged;
  }

  /** Once at launch, with the daemon up. An install that took is forgotten; one that did not
   * stays on record, which is what holds that version back. Then the daemon is brought level:
   * after the app replaced itself, the daemon still runs the old code over the new files, and
   * would take minutes to notice by itself. Its own restart waits for a chat that is replying. */
  async started(): Promise<void> {
    const pending = this.d.pending.read();
    if (pending && pending.to === this.d.version) this.d.pending.write(null);
    else if (pending) this.d.log(`the update to ${pending.to} did not take; this is still ${this.d.version}`);
    const view = await this.d.daemon();
    if (view?.own && view.version !== null && view.version !== this.d.version) {
      this.d.log(`the daemon is ${view.version} and the app is ${this.d.version}: asking it to restart`);
      await this.d.restartDaemon();
    }
  }

  /** Every few seconds while the app is open: check when one is due or the daemon found
   * something, and put a fetched version in place when that interrupts nobody. */
  async tick(): Promise<void> {
    if (!this.d.updater || this.working) return;
    const view = await this.d.daemon();
    // no answer says nothing about whether updates are allowed, so nothing is done on it
    if (!view || view.managed) return;
    const now = this.d.now();
    const due =
      this.lastCheck === null ? now - this.startedAt >= FIRST_CHECK_MS : now - this.lastCheck >= CHECK_EVERY_MS;
    // the version row's "check now" lands here: the daemon found a newer one, and the app fetches it
    const told =
      view.latest !== null && view.latest !== this.toldOf && newer(view.latest, this.staged ?? this.d.version);
    if (due || told) {
      this.toldOf = view.latest;
      await this.fetch();
    }
    if (this.staged !== null && !view.busy && (this.wanted || !this.d.attended())) this.install();
  }

  /** A press on Check for Updates: ask now, and say what was found as one sentence. */
  async checkNow(): Promise<string> {
    if (!this.d.updater) return UNSIGNED;
    const view = await this.d.daemon();
    if (view?.managed) return "Updates are turned off for this Mac.";
    if (!this.working) await this.fetch();
    if (this.lastError !== null) return `Toyon could not check for a newer version: ${this.lastError}`;
    if (this.staged !== null) {
      return `Toyon ${this.staged} is downloaded. It installs when nothing is busy, or choose Restart to Update in the Toyon menu.`;
    }
    return `Toyon ${this.d.version} is the newest version.`;
  }

  /** A press on Restart to Update. Null when the restart is under way; otherwise why it waits. */
  async installNow(): Promise<string | null> {
    if (this.staged === null) return "No newer version is downloaded yet.";
    const view = await this.d.daemon();
    if (view?.busy) {
      this.wanted = true;
      return "A chat is replying. Toyon restarts to update as soon as it is done.";
    }
    this.install();
    return null;
  }

  private heldBack(version: string): boolean {
    const p = this.d.pending.read();
    return p !== null && p.to === version && p.from === this.d.version && this.d.now() - p.at < RETRY_AFTER_MS;
  }

  private async fetch(): Promise<void> {
    const updater = this.d.updater;
    if (!updater) return;
    this.working = true;
    this.lastError = null;
    try {
      const version = await updater.check();
      this.lastCheck = this.d.now();
      if (version === null || version === this.staged) return;
      if (this.heldBack(version)) {
        this.d.log(`${version} did not install within the last day: left alone for now`);
        return;
      }
      this.d.log(`downloading ${version}`);
      await updater.download();
      this.staged = version;
      this.d.changed();
    } catch (e) {
      this.lastError = (e instanceof Error ? e.message : String(e)).split("\n")[0] ?? "unknown";
      this.d.log(`update check failed: ${this.lastError}`);
    } finally {
      this.working = false;
    }
  }

  private install(): void {
    const updater = this.d.updater;
    if (!updater || this.staged === null) return;
    // written first: the install ends this process, and the next one reads how it went
    this.d.pending.write({ from: this.d.version, to: this.staged, at: this.d.now() });
    this.d.log(`installing ${this.staged}`);
    updater.install();
  }
}
