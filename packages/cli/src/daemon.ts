// What every verb needs to know about the daemon on this machine: where its home is, whether it
// answers, what its token is, and how to start one. Read from the environment once, here.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  DAEMON_DEFAULT_PORT,
  DAEMON_FILES,
  type InstallMethod,
  newer,
  shellOrigins as originsFor,
  type RemoteView,
  type TailscaleReadiness,
  shellUrl as urlFor,
} from "@toyon/shared";
import { openLog } from "@toyon/shared/logfile";
import pkg from "../package.json" with { type: "json" };
import { daemonEntry, restartCmd } from "./layout.ts";
import { launcherEnv } from "./loginEnv.ts";

export const port = Number(process.env.TOYON_PORT ?? DAEMON_DEFAULT_PORT);
export const base = `http://127.0.0.1:${port}`;
export const home = process.env.TOYON_HOME ?? join(homedir(), ".toyon");
export const tokenFile = join(home, DAEMON_FILES.token);
export const pidFile = join(home, DAEMON_FILES.pid);
export const logFile = join(home, DAEMON_FILES.log);
export const remoteFile = join(home, DAEMON_FILES.remote);

export interface Health {
  ok: boolean;
  version?: string;
  pid?: number;
  branded?: boolean;
  /** the public name as the daemon holds it now; null when remote access is off */
  remote?: RemoteView | null;
  /** whether Tailscale on that machine could hold a name, and what is missing if not */
  tailscale?: TailscaleReadiness;
  lag?: { last: number; max: number; maxCause: string | null; over: number };
  /** the soft open-file limit the daemon runs under; absent until read */
  fdLimit?: number;
  worktrees?: { total: number; running: number };
  /** updates turned off for the machine and by whom, the registry they come from, or one the
   * daemon could not get toyon from */
  updates?: {
    managedBy: "policy" | "env" | null;
    registry: string | null;
    unreachable: string | null;
    latest: string | null;
  };
  /** each agent adapter's version on disk beside the one the daemon pins, and why the last install
   * did not land */
  agents?: { id: string; installed: string | null; pinned: string; error?: string; held?: true }[];
  /** the managed policy the daemon booted under: where it came from, and a hash of it */
  managed?: { source: string | null; hash: string | null };
  /** how the running daemon was installed */
  install?: InstallMethod;
  /** a chat is replying or an install is under way */
  busy?: boolean;
}

/** null when nothing answers on the port within a second */
export async function health(): Promise<Health | null> {
  try {
    const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1000) });
    if (!r.ok) return null;
    return (await r.json()) as Health;
  } catch {
    return null;
  }
}

/** A request to the running daemon behind its token: `path` under its base, a JSON body when one
 * is given. Null when the daemon did not answer at all, which the verbs read as "not running". */
export async function daemonFetch(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Response | null> {
  const token = readToken();
  if (!token) return null;
  try {
    return await fetch(`${base}${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    return null;
  }
}

export function readToken(): string | null {
  if (!existsSync(tokenFile)) return null;
  const t = readFileSync(tokenFile, "utf8").trim();
  return t === "" ? null : t;
}

/** the pid the daemon wrote, or null when there is no file or it does not parse */
export function readPid(): number | null {
  if (!existsSync(pidFile)) return null;
  const n = Number(readFileSync(pidFile, "utf8").trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** `launcher`: this start came from the Mac app, which macOS starts with its own bare environment
 * and not the person's. A terminal start already has theirs. */
export interface StartOptions {
  launcher?: boolean;
}

/** spawns a detached daemon logging to the log file and waits for it to answer; false on timeout */
export async function startDaemon(opts: StartOptions = {}): Promise<boolean> {
  // the daemon makes its home on boot, but its log is opened here first: on a machine's very
  // first `npx toyon` nothing has made the directory yet
  mkdirSync(home, { recursive: true });
  const logFd = openLog(logFile);
  // Everything the daemon runs inherits this environment: dev servers, agents, the terminal pane.
  // Started from the Dock it would be launchd's, with no Homebrew or nvm on PATH, so the person's
  // login shell is asked for theirs first.
  // What it could not get goes in the daemon's log: the app that asked reads nothing the CLI
  // prints unless the start fails, and the log is where a missing tool is looked into later.
  const env = opts.launcher
    ? await launcherEnv(process.env, undefined, (line) => writeSync(logFd, `${line}\n`))
    : { ...process.env };
  // the bun running this CLI, not whatever `bun` is on PATH: under npx that is the bundled one
  const child = spawn(process.execPath, ["run", daemonEntry], {
    detached: true,
    stdio: ["ignore", logFd, logFd],
    env,
  });
  child.on("error", (e) => console.error(`could not start bun: ${e.message}`));
  child.unref();
  for (let i = 0; i < 40; i++) {
    if (await health()) return true;
    await Bun.sleep(250);
  }
  return (await health()) !== null;
}

/** A running daemon older than this CLI: an install landed and nothing restarted it. One too old to
 * report its version is older too. A newer daemon is not one a restart from here should replace. */
export function behind(daemonVersion: string | undefined): boolean {
  return daemonVersion === undefined || newer(pkg.version, daemonVersion);
}

export interface Daemon {
  token: string;
  /** the shell's address: the portless branded host when the daemon bound it, else the port */
  url: string;
  /** the public name the daemon started with; null when remote access is off */
  remote: RemoteView | null;
}

/** a daemon up, with its token and address in hand, or null with the reason already printed */
export async function ensureDaemon(opts: StartOptions = {}): Promise<Daemon | null> {
  let running = await health();
  if (!running) {
    console.log("starting Toyon daemon…");
    running = (await startDaemon(opts)) ? await health() : null;
    if (!running) {
      console.error(`daemon failed to start; \`toyon logs\` shows why (${logFile})`);
      return null;
    }
  } else if (behind(running.version)) {
    // what opens is served by the running daemon, so say it is not the one installed
    console.log(`toyon: the running daemon is ${running.version ?? "older"}; \`${restartCmd}\` starts ${pkg.version}`);
  }
  const token = readToken();
  if (!token) {
    console.error("daemon token missing; `toyon doctor` says where it looked");
    return null;
  }
  return { token, url: shellUrl(token, running.branded === true), remote: running.remote ?? null };
}

/** a request to the daemon behind the token */
export function post(route: string, token: string, body: unknown): Promise<Response> {
  return fetch(`${base}${route}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** the shell's two origins on this machine's port. An installed app carries whichever one it was
 * installed from. */
export const shellOrigins = originsFor(port);

/** the shell's address: the portless branded host when the daemon bound it, else the port */
export function shellUrl(token: string, branded: boolean): string {
  return urlFor(token, branded, port);
}

/** The line that says where the shell is. A person at a terminal gets the signed-in link, to paste
 * into a browser; stdout that is a file gets the bare address and where the token is read from,
 * since the Dock helper's launcher log is such a file and a token in a log outlives the link. */
export function shellLine(url: string, tty = process.stdout.isTTY === true): string {
  return tty ? `toyon: ${url}` : `toyon: ${url.replace(/#token=.*$/, "")}; token read from ${tokenFile}`;
}
