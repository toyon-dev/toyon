// What a prompt says about the worktree it is talking to, or the main it is about to branch from:
// a worktree that has fallen behind main gets told so where the next message is typed, and a main
// nobody has pulled today hands a new worktree stale code.

import type { TrunkStatus } from "@toyon/shared";

/** how far a worktree trails its default branch; null when it does not. Terse on purpose: it
 * sits under the composer on every message, so "4 behind main" and no more. */
export function behindNote(defaultBranch: string, behind: number | undefined): string | null {
  const n = behind ?? 0;
  if (n === 0) return null;
  return `${n} behind ${defaultBranch}`;
}

/** a clock time for "as of", hours and minutes on the local clock: the day is never in
 * question, and a count against origin is only as old as the fetch that read it */
export function hhmm(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** How far main trails origin as of the last fetch: what a new worktree would start without. The
 * trunk follows origin on its own, so a count that stands says why it stood: an uncommitted file
 * on main that the pull would overwrite holds it where it is (the pull's own refusal names it,
 * and the come-along check is the way to clear main from here), a git lock file stands in the
 * checkout (the pull's refusal names that too), or its history diverged, which is a terminal's job. A fetch that failed comes ahead of any count, since "0 behind" means
 * nothing while origin cannot be reached. The clock in it is when origin last answered and
 * is worded as that, since the failure came some time after it. */
export function originNote(
  defaultBranch: string,
  trunk: Pick<TrunkStatus, "behind" | "dirty" | "stale" | "fetchedAt" | "fetchFailed">,
): string | null {
  if (trunk.fetchFailed) {
    const lead = trunk.fetchedAt ? `origin last answered ${hhmm(trunk.fetchedAt)}` : "could not reach origin";
    return `${lead}: ${trunk.fetchFailed}`;
  }
  const n = trunk.behind ?? 0;
  if (n === 0) return null;
  if (trunk.stale === "diverged") return `${defaultBranch} has diverged from origin`;
  if (trunk.stale === "dirty" && trunk.dirty > 0) {
    return `${n} behind origin; an uncommitted file on ${defaultBranch} is in the pull's way`;
  }
  if (trunk.stale === "locked") return `${n} behind origin; a git lock on ${defaultBranch} is in the pull's way`;
  return `${n} behind origin`;
}

/** whether the pull is worth offering beside the note: not on a history a fast-forward cannot take */
export function canPull(trunk: Pick<TrunkStatus, "stale">): boolean {
  return trunk.stale !== "diverged";
}

/** what main's uncommitted files mean for a command main runs for every worktree: it runs on them
 * too, so a copy's page may be talking to code that is on no branch yet */
export function dirtyNote(dirty: number, name: string): string {
  return `main has ${dirty} uncommitted ${dirty === 1 ? "file" : "files"}; ${name} runs on them too`;
}
