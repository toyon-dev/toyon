// The environment a daemon started by the Mac app runs in. macOS starts an app with launchd's
// environment: PATH is /usr/bin:/bin:/usr/sbin:/sbin, and nothing a shell profile sets is there.
// The daemon hands its environment to every dev server, agent and terminal pane, so a project
// whose node comes from Homebrew or nvm would not start. The person's login shell is asked for
// its environment once, here, before the daemon is spawned.

import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, join } from "node:path";

type Env = Record<string, string | undefined>;

/** printed around the environment, because a profile prints banners of its own before and after */
const MARK = "__TOYON_ENV__";
/** a profile that takes longer than this is waiting on something (a prompt, a network mount) */
const WAIT_MS = 5000;
/** what the shell's own run set, which says nothing about the person's setup */
const DROP = new Set(["PWD", "OLDPWD", "SHLVL", "_"]);

/** How to ask a shell for its environment, or null for one whose flags are not known. zsh, bash
 * and fish read the interactive profile too (`-i`), which is where nvm and the like put
 * themselves; the plain POSIX shells have no such file. */
export function shellArgs(shell: string): string[] | null {
  const script = `printf '${MARK}'; /usr/bin/env -0; printf '${MARK}'`;
  switch (basename(shell)) {
    case "zsh":
    case "bash":
    case "fish":
      return ["-ilc", script];
    case "sh":
    case "dash":
    case "ksh":
      return ["-lc", script];
    default:
      return null;
  }
}

/** the environment between the two marks, or null when the output holds no such stretch. Entries
 * are NUL-separated, since a value may hold a newline. */
export function parseLoginEnv(out: string): Record<string, string> | null {
  const from = out.indexOf(MARK);
  const to = out.lastIndexOf(MARK);
  if (from === -1 || to <= from) return null;
  const env: Record<string, string> = {};
  for (const entry of out.slice(from + MARK.length, to).split("\0")) {
    const eq = entry.indexOf("=");
    if (eq <= 0) continue;
    const key = entry.slice(0, eq);
    if (DROP.has(key) || key.startsWith("TERM")) continue;
    env[key] = entry.slice(eq + 1);
  }
  return Object.keys(env).length > 0 ? env : null;
}

export interface PathSources {
  /** the lines of a file, or none when it cannot be read */
  lines: (file: string) => string[];
  /** the file names in a directory, or none */
  list: (dir: string) => string[];
  exists: (path: string) => boolean;
  home: string;
}

const realSources = (): PathSources => ({
  lines: (file) => {
    try {
      return readFileSync(file, "utf8").split("\n");
    } catch {
      return []; // a missing file adds nothing to the path
    }
  },
  list: (dir) => {
    try {
      return readdirSync(dir).sort();
    } catch {
      return []; // no such directory on this machine
    }
  },
  exists: existsSync,
  home: homedir(),
});

/** A PATH for when the shell could not be asked: what was there, what macOS itself lists for every
 * shell (/etc/paths and /etc/paths.d), then the places a package manager puts tools, where they
 * exist. Each entry once, in that order. */
export function fallbackPath(current: string, src: PathSources = realSources()): string {
  const system = [
    ...src.lines("/etc/paths"),
    ...src.list("/etc/paths.d").flatMap((f) => src.lines(join("/etc/paths.d", f))),
  ];
  const known = [
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    join(src.home, ".local", "bin"),
    join(src.home, ".bun", "bin"),
    join(src.home, ".cargo", "bin"),
    join(src.home, ".volta", "bin"),
  ].filter(src.exists);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of [...current.split(":"), ...system, ...known]) {
    const d = dir.trim();
    if (d === "" || seen.has(d)) continue;
    seen.add(d);
    out.push(d);
  }
  return out.join(":");
}

/** The base environment with the login shell's laid over it. Which daemon this is (its home and
 * its port) is never taken from the profile: the CLI that asked has already decided both from its
 * own environment, and a daemon started somewhere else would be one it waits on and never finds.
 * The rest of the app's own TOYON_* settings win over the profile's too. */
export function mergeLoginEnv(base: Env, captured: Record<string, string>): Env {
  const ours = Object.fromEntries(Object.entries(base).filter(([k]) => k.startsWith("TOYON_")));
  const { TOYON_HOME: _home, TOYON_PORT: _port, ...theirs } = captured;
  return { ...base, ...theirs, ...ours };
}

/** what a shell printed when asked for its environment, or null when it did not answer in time */
export type AskShell = (shell: string, args: string[], env: Env) => Promise<string | null>;

/** both marks are in: the environment is whole, whatever else the shell goes on to do */
const answered = (out: string): boolean => out.indexOf(MARK) !== out.lastIndexOf(MARK);

const askShell: AskShell = (shell, args, env) =>
  new Promise((done) => {
    // detached, so the whole group can be stopped: a profile may have started children of its own
    const child = spawn(shell, args, { detached: true, stdio: ["ignore", "pipe", "ignore"], env });
    // decoded as a stream: a character split across two reads is still one character
    child.stdout.setEncoding("utf8");
    let out = "";
    let settled = false;
    const finish = (answer: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // the group is already gone
      }
      done(answer);
    };
    const timer = setTimeout(() => finish(answered(out) ? out : null), WAIT_MS);
    // The answer is taken as soon as it is whole, not when the pipe closes: a profile that left a
    // process running in the background keeps the pipe open long after the shell has printed.
    child.stdout.on("data", (chunk: string) => {
      out += chunk;
      if (answered(out)) finish(out);
    });
    child.on("error", () => finish(null));
    child.on("close", () => finish(out));
  });

/** The environment to start a daemon with from the Mac app: the person's login shell's, or the
 * base with a wider PATH when the shell cannot be asked. `say` gets one line when it could not. */
export async function launcherEnv(
  base: Env,
  ask: AskShell = askShell,
  say: (line: string) => void = (line) => console.error(line),
  src?: PathSources,
): Promise<Env> {
  // The environment names the shell when macOS started the app; the account does otherwise. Only
  // a path counts: with neither to go on, the runtime answers "unknown" for the account's shell,
  // and zsh is what a Mac account has unless somebody changed it.
  const shell = [base.SHELL, userInfo().shell].find((s) => s?.startsWith("/")) ?? "/bin/zsh";
  const args = shellArgs(shell);
  const fallback = (why: string): Env => {
    say(`toyon: ${why}, so Toyon starts with the system's PATH and the usual tool folders`);
    return { ...base, PATH: fallbackPath(base.PATH ?? "", src) };
  };
  if (!args) return fallback(`${shell} is not a shell Toyon knows how to ask for its environment`);
  // a profile that checks this can skip what is slow or asks a question
  const out = await ask(shell, args, { ...base, TOYON_RESOLVING_ENV: "1" });
  if (out === null) return fallback(`${shell} did not answer within ${WAIT_MS / 1000} seconds`);
  const captured = parseLoginEnv(out);
  if (!captured) return fallback(`${shell} printed no environment`);
  delete captured.TOYON_RESOLVING_ENV;
  return mergeLoginEnv(base, captured);
}
