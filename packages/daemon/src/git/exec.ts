// git process wrapper + repo-level queries, async on Bun.spawn so git never blocks the event loop.

import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { describeDuration } from "@toyon/shared";
import { gitBinary } from "@toyon/shared/tool-path";
import { fireAndForget, log } from "../core/log.ts";
import { lastGit, noteSpawn } from "../core/metrics.ts";
import { killChild, killGroup } from "../runtime/kill.ts";

/** the files that pin what an install produces, in every ecosystem toyon has met */
export const LOCKFILES = [
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "uv.lock",
  "poetry.lock",
  "requirements.txt",
  "Cargo.lock",
];

/** The lockfiles a tree installs from, as paths under `dir`: the root's own, in the order above,
 * then the ones git tracks in its folders, sorted. A package in a subfolder (`web/yarn.lock`
 * beside an api) pins its install as surely as one at the root. The root's are read off the disk
 * whether tracked or not; a folder's has to be tracked, since nothing else says which of a tree's
 * directories are its own, and one inside a `node_modules` is a dependency's. */
export async function lockfiles(dir: string): Promise<string[]> {
  const root = LOCKFILES.filter((f) => existsSync(join(dir, f)));
  const r = await gitRaw(dir, "ls-files", "-z", "--", ...LOCKFILES.map((f) => `:(glob)**/${f}`));
  // not a repo, or no tree yet: the root's own are all there is to read
  if (!r.ok) return root;
  const nested = nulSplit(r.out)
    .filter((f) => f.includes("/") && !f.split("/").includes("node_modules") && existsSync(join(dir, f)))
    .sort();
  return [...root, ...nested];
}

/** Combined hash of the tree's lockfiles: what a spare's deps and a kept cache were built from,
 * so either is made again only when this changes. The root's go in by content alone and a
 * folder's by its path too, since the same lockfile moved to another package is another install. */
export async function lockfileHash(dir: string, files?: string[]): Promise<string> {
  const h = createHash("sha1");
  for (const f of files ?? (await lockfiles(dir))) {
    try {
      const body = readFileSync(join(dir, f));
      if (f.includes("/")) h.update(`\0${f}\0`);
      h.update(body);
    } catch {
      // gone since it was listed: not part of the hash
    }
  }
  return h.digest("hex");
}

/** the git binary, resolved once: the real one and not macOS's shim, the bundled one where the
 * machine has none */
export const GIT: string = gitBinary();

/**
 * Env for a git command that talks to a remote, so it fails instead of waiting for a human.
 * `stdin: "ignore"` is not enough on its own: git opens `/dev/tty` directly for a credential
 * prompt and ssh blocks on a passphrase the same way, so a clone of a URL the machine has no
 * credential for would hang a daemon process nobody can see, with the shell still saying "cloning".
 *
 * Host keys are deliberately not auto-accepted. `StrictHostKeyChecking=accept-new` would make a
 * first-ever ssh clone work, at the cost of the daemon silently trusting a key on the person's
 * behalf. Failing with ssh's own "host key verification failed" is the honest outcome: they can
 * clone once in a terminal, or use https.
 */
export const NO_PROMPT: Record<string, string> = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "",
  SSH_ASKPASS: "",
  GIT_SSH_COMMAND: "ssh -o BatchMode=yes",
};

/**
 * Env every spawn gets. `GIT_OPTIONAL_LOCKS=0`: a read such as `git status` opportunistically
 * refreshes stale stat data and writes the index back through `.git/index.lock`. The daemon reads
 * the main checkout's status every few seconds, so a `git pull` typed in a terminal at that moment
 * failed with "Unable to create index.lock: File exists". With the switch, a read never takes the lock.
 */
const SPAWN_ENV: Record<string, string> = { GIT_OPTIONAL_LOCKS: "0" };

/**
 * Env for the one read that may take the lock. A status that never writes the index never saves
 * what it worked out: the refreshed stat data, the untracked cache, the fsmonitor token. On a
 * large tree the next read then pays for all of it again, and a checkout nobody types `git status`
 * in pays every time. The caller decides which read this is, and keeps it rare.
 */
export const SAVES_INDEX: Record<string, string> = { GIT_OPTIONAL_LOCKS: "1" };

/**
 * The environment a spawn starts from: the daemon's own with messages pinned to English. Landing
 * reads git's stderr for what went wrong ("CONFLICT", "would be overwritten", "stale info"), and a
 * translated git says none of those words, so a conflicted merge was never aborted. Only the
 * message category is pinned: `LC_ALL=C` would also take UTF-8 from every hook git runs, and a
 * hook in Ruby or Python then fails on the first accented byte it reads. `LC_ALL` outranks
 * `LC_MESSAGES`, so one the person set is handed down as `LANG`, where it still names the other
 * categories; `LANGUAGE` goes because gettext reads it ahead of both.
 */
export function spawnEnv(
  base: Record<string, string | undefined> = process.env,
  ...over: Array<Record<string, string> | undefined>
): Record<string, string | undefined> {
  const { LC_ALL: all, LANGUAGE: _language, ...rest } = base;
  return Object.assign(rest, all ? { LANG: all } : {}, { LC_MESSAGES: "C" }, SPAWN_ENV, ...over);
}

/** the records of a `-z` read. Read those with `gitRaw`: without `-z` git quotes and escapes a
 * path that holds anything past ASCII, and a trim would eat a first name's leading space. */
export function nulSplit(out: string): string[] {
  return out.split("\0").filter(Boolean);
}

export interface GitResult {
  ok: boolean;
  out: string;
  err: string;
  /** exit status, or the signal name when the process was killed (status null) */
  exit: number | string | null;
}

/** No plain command runs longer than this. A git call that never returns (a pipe a
 * descriptor-starved daemon left open, a hook waiting on nobody) would otherwise hold its caller
 * for good, and through a landing op the repo lock with it, with nothing in the log to say so: a
 * poll's landing stood as the shining word on two rows for a day. A command with a longer run of
 * its own (an install) names its ceiling. */
export const RUN_CEILING_MS = 10 * 60_000;

/** run a command to completion without blocking the event loop (a proxy request or agent stream
 * keeps flowing while git works). A spawn failure (cwd gone, binary missing) is a result, not a throw.
 * `env` is merged over the daemon's own, for the few commands that must be told not to ask. A
 * command still running at the ceiling is ended and comes back with `exit: "timeout"`, said in
 * the log, since its caller has no way to tell a hang from a slow repo. Ended is SIGTERM, with
 * SIGKILL only for one still there `graceMs` later (the default grace when unnamed): a git that
 * holds `index.lock` removes it on the first and leaves it for good on the second. */
export async function run(
  cmd: string,
  args: string[],
  cwd: string,
  env?: Record<string, string>,
  opts: { timeoutMs?: number; graceMs?: number } = {},
): Promise<GitResult & { rawOut: string }> {
  const started = Date.now();
  const ceiling = opts.timeoutMs ?? RUN_CEILING_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (cmd === GIT) noteSpawn(args);
  try {
    // env is always passed explicitly rather than left to Bun's default: that default is a snapshot
    // taken at startup, so a variable set later in the process lifetime would not reach git
    const p = Bun.spawn([cmd, ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      env: spawnEnv(process.env, env),
    });
    const done = (async () => {
      const [rawOut, err, status] = await Promise.all([
        new Response(p.stdout).text(),
        new Response(p.stderr).text(),
        p.exited,
      ]);
      const exit = p.signalCode ?? status;
      return { ok: status === 0, out: rawOut.trim(), rawOut, err: err.trim(), exit };
    })();
    const atCeiling = new Promise<"ceiling">((resolve) => {
      timer = setTimeout(() => resolve("ceiling"), ceiling);
    });
    const first = await Promise.race([done, atCeiling]);
    if (first !== "ceiling") return first;
    const what = `${cmd === GIT ? "git" : cmd} ${args.slice(0, 3).join(" ")}`;
    const msg = `gave up after ${describeDuration(ceiling)}`;
    log.warn("git", `${what} ${msg} in ${cwd}`);
    // The wait is for the process's exit and not for `done`, whose pipes a hook child of the ended
    // git may hold open until it is finished on its own. The exit is worth the grace it can take:
    // the caller's next git command in this checkout finds the lock released, and not a git still
    // on its way out holding it. From here the answer is the timeout, whichever settles first.
    const sig = await killChild(p, p.exited, opts.graceMs);
    // the one end that can leave a lock file behind, so the log names it
    if (sig === "SIGKILL") log.warn("git", `${what} did not exit on SIGTERM and was killed in ${cwd}`);
    return { ok: false, out: "", rawOut: "", err: msg, exit: "timeout" };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, out: "", rawOut: "", err: msg, exit: msg };
  } finally {
    if (timer) clearTimeout(timer);
    if (cmd === GIT) {
      lastGit.cmd = `git ${args.slice(0, 3).join(" ")}`;
      lastGit.ms = Date.now() - started;
      lastGit.at = Date.now();
    }
  }
}

/**
 * Like `run`, but for a command worth watching: stderr is reported line by line as it arrives, and
 * an abort signal kills the process. `run` buffers both pipes to completion and never exposes the
 * child, which is right for the hundreds of sub-second git calls and useless for a clone that can
 * run for minutes and that someone may want to stop.
 *
 * Progress is split on `\r` as well as `\n`: git redraws a counter in place, so a whole clone's
 * progress is one `\n`-terminated line and reading by newline alone reports nothing until the end.
 */
export async function runLive(
  cmd: string,
  args: string[],
  cwd: string,
  opts: { env?: Record<string, string>; onLine?: (line: string) => void; signal?: AbortSignal } = {},
): Promise<GitResult> {
  const started = Date.now();
  try {
    const p = Bun.spawn([cmd, ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      env: spawnEnv(process.env, opts.env),
    });
    const stop = () => p.kill();
    opts.signal?.addEventListener("abort", stop, { once: true });
    const err: string[] = [];
    const pump = async () => {
      const dec = new TextDecoder();
      const reader = (p.stderr as ReadableStream<Uint8Array>).getReader();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split(/[\r\n]/);
        buf = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.trim();
          if (!line) continue;
          err.push(line);
          opts.onLine?.(line);
        }
      }
      const last = buf.trim();
      if (last) {
        err.push(last);
        opts.onLine?.(last);
      }
    };
    const [out, , status] = await Promise.all([new Response(p.stdout).text(), pump(), p.exited]);
    opts.signal?.removeEventListener("abort", stop);
    const exit = p.signalCode ?? status;
    return { ok: status === 0 && !opts.signal?.aborted, out: out.trim(), err: err.join("\n"), exit };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, out: "", err: msg, exit: msg };
  } finally {
    if (cmd === GIT) {
      lastGit.cmd = `git ${args.slice(0, 3).join(" ")}`;
      lastGit.ms = Date.now() - started;
      lastGit.at = Date.now();
    }
  }
}

/**
 * Like `run`, for a command whose output is rows and whose reader may have seen enough: a grep
 * over a large tree, where the first page of hits is the answer and every match after it is
 * work nobody reads. Each `\n`-terminated row goes to `onRow` as it arrives, and the command is
 * killed the moment `onRow` returns false or `signal` aborts, so the cost is the page and not the
 * tree. `run` buffers the whole pipe first, which on a repo of tens of thousands of files is tens
 * of megabytes per keystroke.
 *
 * A row longer than `rowMax` is handed over cut at that length and the rest of it is dropped
 * unread, so a minified bundle's one line never sits in memory whole.
 */
export async function runRows(
  cmd: string,
  args: string[],
  cwd: string,
  opts: { onRow: (row: string) => boolean | undefined; rowMax?: number; signal?: AbortSignal },
): Promise<GitResult & { stopped: boolean }> {
  const started = Date.now();
  const rowMax = opts.rowMax ?? 8192;
  let stopped = false;
  try {
    const p = Bun.spawn([cmd, ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      env: spawnEnv(),
    });
    const reader = (p.stdout as ReadableStream<Uint8Array>).getReader();
    const stop = () => {
      stopped = true;
      p.kill();
      // the reader is mid-read on a pipe the child no longer writes; cancelling it is what ends
      // the loop below, and a cancel on a reader already released is nothing to report
      reader.cancel().catch(() => {});
    };
    if (opts.signal?.aborted) stop();
    else opts.signal?.addEventListener("abort", stop, { once: true });
    const pump = async () => {
      const dec = new TextDecoder();
      let buf = "";
      // the tail of a row already cut at rowMax: dropped up to its newline
      let skipping = false;
      while (!stopped) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        while (!stopped) {
          const nl = buf.indexOf("\n");
          if (nl < 0) {
            if (skipping) buf = "";
            else if (buf.length > rowMax) {
              const keep = buf.slice(0, rowMax);
              buf = "";
              skipping = true;
              if (opts.onRow(keep) === false) stop();
            }
            break;
          }
          const row = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (skipping) {
            skipping = false;
            continue;
          }
          if (row && opts.onRow(row.length > rowMax ? row.slice(0, rowMax) : row) === false) stop();
        }
      }
      if (!stopped && buf && !skipping) opts.onRow(buf);
    };
    const [, err, status] = await Promise.all([pump(), new Response(p.stderr).text(), p.exited]);
    opts.signal?.removeEventListener("abort", stop);
    const exit = p.signalCode ?? status;
    return { ok: status === 0 || stopped, out: "", err: err.trim(), exit, stopped };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, out: "", err: msg, exit: msg, stopped };
  } finally {
    if (cmd === GIT) {
      lastGit.cmd = `git ${args.slice(0, 3).join(" ")}`;
      lastGit.ms = Date.now() - started;
      lastGit.at = Date.now();
    }
  }
}

/** what a watched command left: the two pipes apart, as `run` gives them, and together in
 * arrival order, which is as close to what a terminal showed as two pipes allow. A command
 * killed at its ceiling (`exit: "timeout"`) carries the ceiling, so the message can say it, and one
 * whose hooks were watched carries the hook that exited non-zero, which is what refused it. */
export type Watched = GitResult & { text: string; ceilingMs?: number; hook?: string };

/** a trace2 event as git writes it to the fd it was given: the two fields the hook watch reads */
interface Trace2Event {
  event?: string;
  sid?: string;
  child_class?: string;
  child_id?: number;
  hook_name?: string;
  code?: number;
}

/** Which hook git is in, read off its own trace: git says when it starts a child and what class
 * it is, and a hook's name comes with it. `sid` nests with a slash for a git run by a hook (a
 * `git diff` inside pre-commit), whose own children are not this command's hooks. `onHook` gets
 * the name as the hook starts and `undefined` as it ends; anything on the pipe that is not a
 * line of JSON is skipped, since the pipe is git's to write and a hook's stray write to fd 3
 * is not an error here. Returns the read of which hook exited non-zero, for when git has. */
function watchHooks(stream: Readable | null, onHook: (hook: string | undefined) => void): () => string | undefined {
  let failed: string | undefined;
  if (!stream) return () => failed;
  const dec = new TextDecoder();
  let buf = "";
  const open = new Map<number, string>();
  stream.on("data", (b: Buffer) => {
    buf += dec.decode(b, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      let ev: Trace2Event;
      try {
        ev = JSON.parse(line);
      } catch {
        continue; // not one of git's lines
      }
      if (typeof ev.sid !== "string" || ev.sid.includes("/") || typeof ev.child_id !== "number") continue;
      if (ev.event === "child_start" && ev.child_class === "hook" && ev.hook_name) {
        open.set(ev.child_id, ev.hook_name);
        onHook(ev.hook_name);
      } else if (ev.event === "child_exit" && open.has(ev.child_id)) {
        if (ev.code) failed = open.get(ev.child_id);
        open.delete(ev.child_id);
        onHook(open.size > 0 ? [...open.values()].pop() : undefined);
      }
    }
  });
  return () => failed;
}

/**
 * Like `run`, for a command whose output someone may be reading while it runs: a git step that
 * runs hooks (a commit, a push), where a hook's test run prints for minutes. Both pipes are read
 * as they arrive and each chunk goes to `onText` in order; `runLive` reports stderr line by line
 * for a counter git redraws in place, which is a different reading. A command still running at
 * `timeoutMs` is killed and comes back with `exit: "timeout"`, so a hook that waits on something
 * nobody can answer cannot hold its caller forever; an abort on `signal` kills it the same way
 * and comes back with the signal's name, for a stop pressed on its row.
 *
 * A node spawn, detached: git runs a hook as a child in its own group, and a signal to git alone
 * left the hook's test suite running, holding the pipes and the row open until it was done on its
 * own. Killing the group ends the suite with git.
 *
 * `onSpawn` gets the child's pid, which is its group, and the kill a stop presses. `onHook` asks
 * for git's own trace on a fourth pipe (GIT_TRACE2_EVENT names the fd), which is how the wait on
 * a commit can say which hook it is in: nothing on stdout or stderr says so.
 */
export function runWatched(
  cmd: string,
  args: string[],
  cwd: string,
  opts: {
    env?: Record<string, string>;
    onText?: (text: string) => void;
    timeoutMs?: number;
    signal?: AbortSignal;
    onSpawn?: (pid: number, kill: () => void) => void;
    onHook?: (hook: string | undefined) => void;
  } = {},
): Promise<Watched> {
  const started = Date.now();
  return new Promise<Watched>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    let stop: (() => void) | undefined;
    let settled = false;
    const settle = (r: Watched) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (stop) opts.signal?.removeEventListener("abort", stop);
      if (cmd === GIT) {
        lastGit.cmd = `git ${args.slice(0, 3).join(" ")}`;
        lastGit.ms = Date.now() - started;
        lastGit.at = Date.now();
      }
      resolve(r);
    };
    const failed = (msg: string) => settle({ ok: false, out: "", err: msg, exit: msg, text: msg });
    let child: ChildProcess;
    try {
      child = spawn(cmd, args, {
        cwd,
        stdio: opts.onHook ? ["ignore", "pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
        detached: true,
        env: spawnEnv(process.env, opts.env, opts.onHook ? { GIT_TRACE2_EVENT: "3" } : undefined),
      });
    } catch (e) {
      failed(e instanceof Error ? e.message : String(e));
      return;
    }
    child.on("error", (e) => failed(e.message));
    const exited = new Promise<void>((r) => child.once("exit", () => r()));
    const kill = () => {
      if (child.pid) fireAndForget("git", killGroup(child.pid, exited), `stopping ${cmd} ${args[0] ?? ""}`);
    };
    if (child.pid) opts.onSpawn?.(child.pid, kill);
    const failedHook = opts.onHook ? watchHooks(child.stdio[3] as Readable | null, opts.onHook) : undefined;
    if (opts.timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, opts.timeoutMs);
    }
    if (opts.signal) {
      stop = kill;
      if (opts.signal.aborted) kill();
      else opts.signal.addEventListener("abort", stop, { once: true });
    }
    let text = "";
    const out: string[] = [];
    const err: string[] = [];
    const read = (stream: Readable | null, into: string[]) => {
      const dec = new TextDecoder();
      stream?.on("data", (b: Buffer) => {
        const chunk = dec.decode(b, { stream: true });
        into.push(chunk);
        text += chunk;
        opts.onText?.(chunk);
      });
    };
    read(child.stdout, out);
    read(child.stderr, err);
    // close, not exit: the pipes stay open until the last child of the group lets go of them
    child.on("close", (code, signal) => {
      const exit = timedOut ? "timeout" : (signal ?? code);
      settle({
        ok: code === 0 && !timedOut,
        out: out.join("").trim(),
        err: err.join("").trim(),
        exit,
        text,
        ...(timedOut && opts.timeoutMs ? { ceilingMs: opts.timeoutMs } : {}),
        ...(failedHook?.() ? { hook: failedHook() } : {}),
      });
    });
  });
}

export async function git(cwd: string, ...args: string[]): Promise<GitResult> {
  const { rawOut: _raw, ...r } = await run(GIT, args, cwd);
  return r;
}

/** like git() but stdout untrimmed — porcelain lines for unstaged changes start with a significant space */
export async function gitRaw(cwd: string, ...args: string[]): Promise<GitResult> {
  const { rawOut, ...r } = await run(GIT, args, cwd);
  return { ...r, out: rawOut };
}

export async function gitOrThrow(cwd: string, ...args: string[]): Promise<string> {
  const r = await git(cwd, ...args);
  if (!r.ok) throw new Error(`git ${args.join(" ")} failed (${r.exit}): ${r.err}`);
  return r.out;
}

export async function isGitRepo(path: string): Promise<boolean> {
  return (await git(path, "rev-parse", "--is-inside-work-tree")).out === "true";
}

export function repoRoot(path: string): Promise<string> {
  return gitOrThrow(path, "rev-parse", "--show-toplevel");
}

export async function defaultBranch(path: string): Promise<string> {
  const head = await git(path, "symbolic-ref", "--short", "refs/remotes/origin/HEAD");
  if (head.ok && head.out) return head.out.replace(/^origin\//, "");
  for (const b of ["main", "master"]) {
    if ((await git(path, "show-ref", "--verify", `refs/heads/${b}`)).ok) return b;
  }
  return gitOrThrow(path, "branch", "--show-current");
}
