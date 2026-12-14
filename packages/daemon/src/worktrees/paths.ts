import { basename, dirname, join, resolve } from "node:path";
import { canonical, within } from "../agent/bounds.ts";
import { UserError } from "../core/errors.ts";

/**
 * Resolve a client-supplied relative path to an absolute path that is guaranteed to sit inside
 * the worktree. Symlink-safe: both sides are canonicalised on their deepest existing ancestor, so
 * a link inside the tree that points elsewhere is rejected (same rule the agent sandbox uses).
 * Every daemon handler that touches the filesystem with a path from a message goes through here.
 */
export function resolveInside(worktreePath: string, rel: string, opts: { allowRoot?: boolean } = {}): string {
  if (typeof rel !== "string" || rel.includes("\0")) throw new UserError("invalid path");
  const root = canonical(resolve(worktreePath));
  const target = canonical(resolve(worktreePath, rel));
  if (target === root) {
    if (opts.allowRoot) return target;
    throw new UserError("path escapes worktree");
  }
  if (!within(target, root)) throw new UserError("path escapes worktree");
  return target;
}

/**
 * The entry a client path names, bounded as `resolveInside` bounds it but with its last name left
 * unfollowed: where a link sits, never where it leads. For what acts on the entry itself: git,
 * which keeps a link as the path it names and reads nothing through it, and a removal, which
 * takes the link and leaves what it points at. Opening a file still goes through `resolveInside`.
 */
export function resolveEntry(worktreePath: string, rel: string): string {
  if (typeof rel !== "string" || rel.includes("\0")) throw new UserError("invalid path");
  const root = canonical(resolve(worktreePath));
  const named = resolve(worktreePath, rel);
  const target = join(canonical(dirname(named)), basename(named));
  if (target === root || !within(target, root)) throw new UserError("path escapes worktree");
  return target;
}
