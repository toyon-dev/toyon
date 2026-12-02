// Which worktrees git knows about. This is the source of truth for what *exists*; state.json stays
// the sidecar for what toyon adds on top (proxy port, agent session, title).
//
// Never enumerate `.git/worktrees/` instead: entries linger there for worktrees whose directory is
// long gone, and only git filters them out (it reports those as prunable, if at all).
// The parser is pure; the function around it shells out through git/exec.

import { availableParallelism } from "node:os";
import { log } from "../core/log.ts";
import { GIT, git, run } from "./exec.ts";
import { withLock, withRepoLock } from "./lock.ts";

export interface GitWorktree {
  /** absolute path to the worktree's directory */
  path: string;
  /** the commit HEAD points at; absent on a bare entry */
  head?: string;
  /** branch name, `refs/heads/` stripped; absent when detached or bare */
  branch?: string;
  detached: boolean;
  bare: boolean;
  /** another tool has claimed this worktree (`git worktree lock`) */
  locked: boolean;
  /** git's reason for the lock, when it gave one. Claude Code writes its session name and pid here. */
  lockReason?: string;
  /** git considers the directory gone or unusable; the value is its reason */
  prunable?: string;
}

/** `git worktree list --porcelain` → one entry per worktree.
 *
 * The format is a label per line, a blank line between records, and boolean attributes present as a
 * bare label. Records are delimited by the `worktree` label rather than by the blank line, which
 * makes the parse total: a trailing newline, a missing blank line, or an attribute a newer git
 * grows all fall out as "ignored" instead of a wrong entry. */
export function parseWorktreeList(out: string): GitWorktree[] {
  const entries: GitWorktree[] = [];
  let cur: GitWorktree | null = null;
  for (const line of out.split("\n")) {
    const sp = line.indexOf(" ");
    const label = sp < 0 ? line : line.slice(0, sp);
    const value = sp < 0 ? "" : line.slice(sp + 1);
    switch (label) {
      case "worktree":
        if (cur) entries.push(cur);
        cur = { path: unquote(value), detached: false, bare: false, locked: false };
        break;
      case "HEAD":
        if (cur) cur.head = value;
        break;
      case "branch":
        if (cur) cur.branch = value.replace(/^refs\/heads\//, "");
        break;
      case "detached":
        if (cur) cur.detached = true;
        break;
      case "bare":
        if (cur) cur.bare = true;
        break;
      case "locked":
        // `locked` alone is a lock with no reason given, which is still a lock
        if (cur) {
          cur.locked = true;
          if (value) cur.lockReason = unquote(value);
        }
        break;
      case "prunable":
        if (cur) cur.prunable = value || "prunable";
        break;
    }
  }
  if (cur) entries.push(cur);
  return entries;
}

const C_ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };

/** git quotes a path or a lock reason only when it holds unusual characters (core.quotePath), in
 * C style: a letter escape for a control character, and three octal digits for each byte of
 * anything past ASCII, so the bytes are collected first and read as UTF-8 together. The list has a
 * `-z` form that quotes nothing, but only from git 2.36, and this read has to answer on any git. */
export function unquote(s: string): string {
  if (s.length < 2 || !s.startsWith('"') || !s.endsWith('"')) return s;
  const bytes: number[] = [];
  const body = Buffer.from(s.slice(1, -1), "utf8");
  for (let i = 0; i < body.length; i++) {
    const b = body[i] as number;
    if (b !== 0x5c) {
      bytes.push(b);
      continue;
    }
    const octal = /^[0-3][0-7]{2}/.exec(body.subarray(i + 1, i + 4).toString("latin1"));
    if (octal) {
      bytes.push(Number.parseInt(octal[0], 8));
      i += 3;
      continue;
    }
    // a quote or a backslash stands for itself
    const next = String.fromCharCode(body[++i] ?? 0x5c);
    bytes.push(C_ESCAPES[next] ?? next.charCodeAt(0));
  }
  return Buffer.from(bytes).toString("utf8");
}

/** Every worktree git knows about for this repo, the main checkout included. Any worktree of the
 * repo reports the same list, so the caller may pass whichever path it has. */
export async function listWorktrees(repoPath: string): Promise<GitWorktree[]> {
  const r = await git(repoPath, "worktree", "list", "--porcelain");
  if (!r.ok || !r.out) return [];
  return parseWorktreeList(r.out);
}

/**
 * How many processes git writes a tree's files on. One wrote a 97k-file tree in 8.2s on APFS and
 * four in 4.8s; eight, and one per core, both came later than four. Git keeps a tree of under a
 * hundred files on one process whatever this says. In the environment rather than `-c`, so the
 * command still reads `reset --hard` in the log and in the spawn counts.
 */
const CHECKOUT_ENV: Record<string, string> = {
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "checkout.workers",
  GIT_CONFIG_VALUE_0: String(Math.min(4, availableParallelism())),
};

/**
 * Write the files of a worktree that `worktree add --no-checkout` registered.
 *
 * The add is the caller's, under the repo lock, which covers what is shared: the worktree list
 * and the refs. The files are this worktree's alone and are written outside that lock, so a land
 * or a branch write never waits on the checkout of a large tree. Checkouts of one repo still take
 * turns, on a key of their own: two 30k-file writes at once contend for the disk and both come
 * later. Call it outside the repo lock: the undo below takes it.
 *
 * A write that fails takes the registration with it, as a one-step add that fails does: a
 * directory git lists with half a tree in it would come back as a found worktree. A branch the
 * add made stays, since this cannot tell it from one that was already there.
 */
export async function writeAdded(repoPath: string, wtPath: string): Promise<void> {
  const r = await withLock(`checkout:${repoPath}`, () => run(GIT, ["reset", "--hard"], wtPath, CHECKOUT_ENV));
  if (r.ok) return;
  const gone = await withRepoLock(repoPath, () => git(repoPath, "worktree", "remove", "--force", wtPath));
  if (!gone.ok) log.warn("git", `a worktree whose checkout failed is still registered at ${wtPath}`, gone.err);
  throw new Error(`git reset --hard failed (${r.exit}): ${r.err}`);
}
