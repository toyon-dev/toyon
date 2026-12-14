// The Mac app's hold on the daemon: whether one answers, how to start one, and where its shell
// is. The daemon is not the app's child in any lasting sense. It is started through the CLI, which
// spawns it detached, so it outlives the window and the app, and a daemon somebody started from a
// terminal is found and used the same way.

import { join } from "node:path";
import { DAEMON_DEFAULT_PORT, DAEMON_FILES, SESSION_GONE, shellOrigins, shellUrl } from "@toyon/shared";
import { BUNDLE_BIN_ENV } from "@toyon/shared/tool-path";
import type { Build, Runtime } from "./runtime.ts";

type Env = Record<string, string | undefined>;

/** the part of the daemon's /health the app reads */
export interface Health {
  ok: boolean;
  version?: string;
  pid?: number;
  /** the daemon bound the portless name, so the shell is at it */
  branded?: boolean;
  /** how that Toyon was installed: "app" for one a Mac app started from its own bundle */
  install?: string;
  /** a chat is replying, or an install is under way */
  busy?: boolean;
  /** updates: who turned them off for the machine, and a newer version the daemon found */
  updates?: { managedBy?: string | null; latest?: string | null };
  /** set once macOS has ended the login session the daemon was started in */
  session?: typeof SESSION_GONE;
}

export interface DaemonInfra {
  /** the daemon's /health at `base`, or null when nothing answers in time; `fresh` has it read
   * its login session again before it answers */
  health: (base: string, fresh?: boolean) => Promise<Health | null>;
  /** a command run to its end: whether it exited clean, and what it printed on each stream */
  run: (file: string, args: string[], env: Env) => Promise<{ ok: boolean; stdout: string; stderr: string }>;
  /** a file's text, or null when it is not there */
  read: (file: string) => string | null;
  alive: (pid: number) => boolean;
}

/** which daemon is the app's: its home folder and its port */
export interface Place {
  home: string;
  port: number;
}

/** A build from a checkout may name a home and a port of its own. Otherwise they are read as the
 * CLI reads them, from TOYON_HOME and TOYON_PORT, so the app and the command it runs always mean
 * the same daemon; an app opened from Finder has neither set, and means the one every `toyon` on
 * the machine means. */
export function daemonPlace(build: Build, env: Env, homedir: string): Place {
  const port = Number(env.TOYON_PORT);
  return {
    home: build.dev?.home ?? env.TOYON_HOME ?? join(homedir, ".toyon"),
    port: build.dev?.port ?? (Number.isInteger(port) && port > 0 ? port : DAEMON_DEFAULT_PORT),
  };
}

/** The environment the CLI is started with. Electron's own variables stay behind: the daemon
 * hands its environment to every dev server and agent, and a project that is itself an Electron
 * app would start as a plain Node process under ELECTRON_RUN_AS_NODE, or load this app's options. */
export function cliEnv(env: Env, runtime: Runtime, place: Place, build: Build): Env {
  const out: Env = {};
  for (const [k, v] of Object.entries(env)) {
    if (k.startsWith("ELECTRON_") || k === "NODE_OPTIONS" || k === "ORIGINAL_XDG_CURRENT_DESKTOP") continue;
    out[k] = v;
  }
  if (runtime.bundleBin) out[BUNDLE_BIN_ENV] = runtime.bundleBin;
  // read by the daemon, so its version row says this copy stays as it is: the app's updater
  // takes a newer copy only from the developer who signed the one running
  if (!build.signed) out.TOYON_APP_UNSIGNED = "1";
  if (build.dev?.home) out.TOYON_HOME = place.home;
  if (build.dev?.port) out.TOYON_PORT = String(place.port);
  if (build.dev?.agentsFrom) out.TOYON_AGENTS_FROM = build.dev.agentsFrom;
  return out;
}

/** `other`: a Toyon was already running and it is not the app's own (one from npm, say), named
 * by its version; null for the app's own, started now or found */
export type Started = { ok: true; url: string; other: string | null } | { ok: false; why: string };

export class DaemonLink {
  /** where the app itself asks the daemon things: Node does not resolve *.localhost names */
  readonly base: string;
  /** the origins the window may show: the daemon's own, on its port */
  readonly shells: readonly string[];

  constructor(
    private readonly runtime: Runtime,
    private readonly place: Place,
    private readonly env: Env,
    private readonly infra: DaemonInfra,
  ) {
    this.base = `http://127.0.0.1:${place.port}`;
    this.shells = shellOrigins(place.port);
  }

  health(): Promise<Health | null> {
    return this.infra.health(this.base);
  }

  /** A daemon up and its shell's address, signed in. One that already answers is used as it is,
   * whoever started it, unless it is left over from a login session that has ended: a daemon
   * outlives a logout, and after it nothing that daemon runs can look up the account, read the
   * Keychain or sign a commit. It is asked to read its session again before it answers, since a
   * logout and a login fit between two of its own reads, and macOS opens this app again at login.
   * Otherwise the CLI is run, and its word is taken: it stops a daemon whose session is gone,
   * starts one when none is up, waits for the first answer, and prints the address. The app does
   * not ask the daemon again to make sure. Its own request can come back empty while the daemon
   * is fine (macOS holds an app's first connections while it asks the person about the local
   * network), and a second opinion that can be wrong is worse than none. */
  async ensure(): Promise<Started> {
    const running = await this.infra.health(this.base, true);
    if (running && running.session !== SESSION_GONE) {
      const token = this.infra.read(join(this.place.home, DAEMON_FILES.token))?.trim();
      if (!token) return { ok: false, why: `no token in ${this.place.home}` };
      return {
        ok: true,
        url: shellUrl(token, running.branded === true, this.place.port),
        other: running.install === "app" ? null : (running.version ?? "unknown"),
      };
    }
    // the CLI owns the log file, the detached spawn and the wait for the first answer
    const r = await this.infra.run(this.runtime.bun, [this.runtime.cli, "start", "--from-app"], this.env);
    if (!r.ok) return { ok: false, why: lastLine(r.stderr) ?? lastLine(r.stdout) ?? "Toyon did not start" };
    const url = lastLine(r.stdout);
    if (!url || !this.signedIn(url)) return { ok: false, why: "the toyon command did not say where Toyon is" };
    return { ok: true, url, other: null };
  }

  /** an address the window may load as the shell: one of this daemon's origins, with its token */
  private signedIn(url: string): boolean {
    try {
      const u = new URL(url);
      return this.shells.includes(u.origin) && /^#token=[a-f0-9]+$/.test(u.hash);
    } catch {
      return false; // not an address at all
    }
  }

  /** The daemon went down without meaning to: it writes its pid once it is up and removes the
   * file on a clean exit, so a file naming a dead process is a crash. A daemon that was stopped,
   * or is restarting itself, left no such file and is not the app's to start again. */
  crashed(): boolean {
    const pid = Number(this.infra.read(join(this.place.home, DAEMON_FILES.pid))?.trim());
    return Number.isInteger(pid) && pid > 0 && !this.infra.alive(pid);
  }
}

function lastLine(out: string): string | null {
  const lines = out.split("\n").filter((l) => l.trim() !== "");
  return lines.at(-1)?.trim() ?? null;
}
